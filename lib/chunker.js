// Structure-aware chunking.
//  - Python: split at class / def boundaries (top level and methods), so a
//    chunk is usually one function with its docstring.
//  - reStructuredText / Markdown: split at headings, and keep the heading
//    breadcrumb ("Configuration Handling > Instance Folders") as the title.
// Pieces are then merged up to TARGET chars and long pieces are split on blank
// lines, so every chunk has a line range that a citation can point to.

export const TARGET = 1800; // soft max chars per chunk
const MIN = 300; // pieces smaller than this get merged with a neighbour

/** @typedef {{path:string,start:number,end:number,title:string,text:string,kind:string}} Chunk */

export function chunkFile(path, content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let pieces;
  if (path.endsWith(".py")) pieces = splitPython(lines);
  else if (path.endsWith(".rst")) pieces = splitHeadings(lines, rstHeadingAt);
  else if (path.endsWith(".md")) pieces = splitHeadings(lines, mdHeadingAt);
  else pieces = [{ start: 0, end: lines.length, title: "" }];

  const sized = [];
  for (const p of pieces) sized.push(...splitLong(lines, p));
  const merged = mergeSmall(lines, sized);

  const kind = path.endsWith(".py") ? "code" : "docs";
  return merged
    .map((p) => {
      const text = lines.slice(p.start, p.end).join("\n").trim();
      let title = p.title || path.split("/").pop();
      // Sphinx API directives (".. py:data:: SECRET_KEY") name what a docs
      // chunk is about even when no heading falls inside it.
      const names = [
        ...text.matchAll(/^\.\. (?:py:)?(?:data|function|class|method|attribute|decorator):: ([\w.]+)/gm),
      ].map((m) => m[1]);
      if (names.length) title += ` (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""})`;
      // start/end are 1-based and inclusive
      return { path, start: p.start + 1, end: p.end, title, text, kind };
    })
    .filter((c) => c.text.length > 0);
}

// ---------- Python ----------
const PY_DEF = /^( {0,4})(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/;

function splitPython(lines) {
  const out = [];
  let cur = { start: 0, title: "module", cls: null };
  let currentClass = null;
  for (let i = 0; i < lines.length; i++) {
    const m = PY_DEF.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const name = m[3];
    if (indent === 0) currentClass = name;
    // include decorators directly above the def
    let s = i;
    while (s > 0 && /^\s*@/.test(lines[s - 1])) s--;
    if (s > cur.start) out.push({ ...cur, end: s });
    const title =
      indent === 0 ? `${m[2]} ${name}` : currentClass ? `${currentClass}.${name}` : name;
    cur = { start: s, title };
  }
  out.push({ ...cur, end: lines.length });
  return out;
}

// ---------- Headings ----------
const RST_UNDERLINE = /^([=\-~^"'`#*+.:_])\1{2,}\s*$/;

function rstHeadingAt(lines, i) {
  // Title line followed by an underline at least as long; optional overline.
  const t = lines[i];
  const u = lines[i + 1];
  if (!t || !u || !t.trim() || /^\s/.test(t)) return null;
  if (!RST_UNDERLINE.test(u) || u.trim().length < t.trim().length) return null;
  if (RST_UNDERLINE.test(t)) return null;
  return { text: t.trim(), level: u[0], skip: 2 };
}

function mdHeadingAt(lines, i) {
  const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
  if (!m) return null;
  return { text: m[2].trim(), level: m[1].length, skip: 1 };
}

function splitHeadings(lines, headingAt) {
  const out = [];
  const levels = []; // order of first appearance defines depth (rst style)
  const crumbs = [];
  let cur = { start: 0, title: "" };
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) inFence = !inFence;
    if (inFence) continue;
    const h = headingAt(lines, i);
    if (!h) continue;
    if (i > cur.start) out.push({ ...cur, end: i });
    let depth = levels.indexOf(h.level);
    if (depth === -1) {
      levels.push(h.level);
      depth = levels.length - 1;
    }
    crumbs.length = depth;
    crumbs[depth] = h.text;
    cur = { start: i, title: crumbs.filter(Boolean).join(" > ") };
    i += h.skip - 1;
  }
  out.push({ ...cur, end: lines.length });
  return out;
}

// ---------- Sizing ----------
function size(lines, s, e) {
  let n = 0;
  for (let i = s; i < e; i++) n += lines[i].length + 1;
  return n;
}

function splitLong(lines, p) {
  if (size(lines, p.start, p.end) <= TARGET) return [p];
  const out = [];
  let s = p.start;
  let acc = 0;
  let lastBlank = -1;
  for (let i = p.start; i < p.end; i++) {
    acc += lines[i].length + 1;
    if (!lines[i].trim()) lastBlank = i;
    if (acc > TARGET) {
      const cut = lastBlank > s + 3 ? lastBlank + 1 : i + 1;
      out.push({ start: s, end: cut, title: p.title });
      s = cut;
      i = cut - 1;
      acc = 0;
      lastBlank = -1;
    }
  }
  if (s < p.end) out.push({ start: s, end: p.end, title: p.title });
  return out;
}

function mergeSmall(lines, pieces) {
  const out = [];
  for (const p of pieces) {
    const prev = out[out.length - 1];
    const pSize = size(lines, p.start, p.end);
    if (prev && pSize < MIN && size(lines, prev.start, prev.end) + pSize <= TARGET) {
      prev.end = p.end;
    } else if (prev && size(lines, prev.start, prev.end) < MIN && size(lines, prev.start, p.end) <= TARGET) {
      prev.end = p.end;
      prev.title = p.title || prev.title;
    } else {
      out.push({ ...p });
    }
  }
  return out;
}

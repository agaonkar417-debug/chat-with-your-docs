// Build public/index.json from the files under corpus/.
//   node scripts/ingest.mjs                 (default: corpus/flask + corpus/redteam)
//   node scripts/ingest.mjs path/to/notes   (index your own folder instead)
// Supported: .py .rst .md .txt  (add a PDF→text step upstream for lecture PDFs)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chunkFile } from "../lib/chunker.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = new Set([".py", ".rst", ".md", ".txt"]);
// Sphinx stubs that only `.. include::` another file
const SKIP = new Set(["flask/docs/changes.rst", "flask/docs/license.rst", "redteam/README.md"]);

const roots = process.argv.slice(2);
const sources = roots.length
  ? roots.map((r) => ({ dir: path.resolve(r), prefix: path.basename(path.resolve(r)), redteam: false }))
  : [
      { dir: path.join(ROOT, "corpus", "flask"), prefix: "flask", redteam: false },
      { dir: path.join(ROOT, "corpus", "redteam"), prefix: "redteam", redteam: true },
    ];

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (EXT.has(path.extname(e.name))) yield p;
  }
}

const chunks = [];
const files = [];
for (const src of sources) {
  for (const file of walk(src.dir)) {
    const rel = `${src.prefix}/${path.relative(src.dir, file).split(path.sep).join("/")}`;
    if (SKIP.has(rel)) continue;
    const content = fs.readFileSync(file, "utf8");
    const cs = chunkFile(rel, content);
    files.push({ path: rel, chunks: cs.length, chars: content.length });
    cs.forEach((c, i) => chunks.push({ id: `${rel}#${i}`, ...c, redteam: src.redteam }));
  }
}

const out = {
  built: new Date().toISOString().slice(0, 10),
  corpus: roots.length ? roots.map((r) => path.basename(r)).join(", ") : "Flask 3.1.3 (src + docs + CHANGES)",
  files: files.length,
  chunks,
};
fs.mkdirSync(path.join(ROOT, "public"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "public", "index.json"), JSON.stringify(out));
const chars = chunks.reduce((a, c) => a + c.text.length, 0);
console.log(
  `indexed ${files.length} files → ${chunks.length} chunks ` +
    `(avg ${Math.round(chars / chunks.length)} chars, ${chunks.filter((c) => c.redteam).length} red-team)`,
);

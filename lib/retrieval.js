// Lexical retrieval: BM25 with a code-aware tokenizer and field boosts.
// Runs unchanged in the browser and in Node (the evals import this file),
// so the numbers in EVAL_REPORT.md are for exactly the code that is deployed.

const STOP = new Set(
  ("a an and are as at be by can do does for from how i if in into is it its " +
    "me my of on or so that the their then there these this to use used using " +
    "what when where which who why will with you your should would could").split(" "),
);

/** Light suffix stripping: "requests"→"request", "registered"→"register". */
export function stem(t) {
  if (t.length <= 4) return t;
  if (t.endsWith("ies") && t.length > 5) return t.slice(0, -3) + "y";
  if (t.endsWith("ing") && t.length > 6) return t.slice(0, -3);
  if (t.endsWith("ed") && t.length > 5) return t.slice(0, -2);
  if (t.endsWith("es") && /(sses|xes|ches|shes)$/.test(t)) return t.slice(0, -2);
  if (t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us")) return t.slice(0, -1);
  return t;
}

/** Baseline tokenizer: lowercase alphanumeric runs. */
export function tokenizePlain(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) || [];
}

/**
 * Code-aware tokenizer. "send_from_directory" yields the whole identifier
 * plus "send", "from", "directory"; "MethodView" yields "methodview",
 * "method", "view". Stopwords dropped, light stemming applied.
 */
export function tokenizeCode(text) {
  const out = [];
  // version numbers ("3.1.0") as single tokens, so changelog lookups work
  for (const v of text.match(/\b\d+(?:\.\d+)+\b/g) || []) out.push(v);
  const idents = text.match(/[A-Za-z_][A-Za-z0-9_]*|[0-9]+/g) || [];
  for (const raw of idents) {
    const whole = raw.toLowerCase().replace(/^_+|_+$/g, "");
    if (!whole) continue;
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .split(/[_\s]+/)
      .map((p) => p.toLowerCase())
      .filter(Boolean);
    if (parts.length > 1) {
      out.push(whole);
      for (const p of parts) if (!STOP.has(p) && p.length > 1) out.push(stem(p));
    } else if (!STOP.has(whole) && whole.length > 1) {
      out.push(stem(whole));
    }
  }
  return out;
}

export const VARIANTS = {
  // body text only, naive tokenizer
  plain: { tokenize: tokenizePlain, titleBoost: 0, pathBoost: 0 },
  // code-aware tokenizer, body only
  code: { tokenize: tokenizeCode, titleBoost: 0, pathBoost: 0 },
  // code-aware tokenizer + heading/function-name and file-path fields (default)
  fields: { tokenize: tokenizeCode, titleBoost: 3, pathBoost: 2 },
};

function docTokens(chunk, v) {
  const toks = v.tokenize(chunk.text);
  for (let r = 0; r < v.titleBoost; r++) toks.push(...v.tokenize(chunk.title));
  if (v.pathBoost) {
    const p = chunk.path.replace(/\.(py|rst|md|txt)$/, "").replace(/[/.\-]/g, " ");
    for (let r = 0; r < v.pathBoost; r++) toks.push(...v.tokenize(p));
  }
  return toks;
}

export class BM25Index {
  /**
   * @param {Array<{id:string,path:string,title:string,text:string}>} chunks
   * @param {{variant?: keyof VARIANTS, k1?: number, b?: number}} [opts]
   */
  constructor(chunks, opts = {}) {
    this.v = VARIANTS[opts.variant || "fields"];
    this.k1 = opts.k1 ?? 1.2;
    this.b = opts.b ?? 0.75;
    this.chunks = chunks;
    this.tf = [];
    this.len = [];
    this.df = new Map();
    for (const c of chunks) {
      const counts = new Map();
      const toks = docTokens(c, this.v);
      for (const t of toks) counts.set(t, (counts.get(t) || 0) + 1);
      this.tf.push(counts);
      this.len.push(toks.length);
      for (const t of counts.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
    }
    this.N = chunks.length;
    this.avgLen = this.len.reduce((a, b) => a + b, 0) / Math.max(1, this.N);
  }

  idf(t) {
    const n = this.df.get(t) || 0;
    return Math.log(1 + (this.N - n + 0.5) / (n + 0.5));
  }

  /**
   * @param {string} query
   * @param {{k?: number, filter?: (chunk:any)=>boolean}} [opts]
   * @returns {Array<{chunk:any, score:number, rank:number}>}
   */
  search(query, opts = {}) {
    const k = opts.k ?? 8;
    const qt = [...new Set(this.v.tokenize(query))];
    const scored = [];
    for (let i = 0; i < this.N; i++) {
      if (opts.filter && !opts.filter(this.chunks[i])) continue;
      const tf = this.tf[i];
      let s = 0;
      for (const t of qt) {
        const f = tf.get(t);
        if (!f) continue;
        const norm = this.k1 * (1 - this.b + (this.b * this.len[i]) / this.avgLen);
        s += this.idf(t) * ((f * (this.k1 + 1)) / (f + norm));
      }
      if (s > 0) scored.push({ chunk: this.chunks[i], score: s });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k).map((h, i) => ({ ...h, rank: i + 1 }));
  }
}

/**
 * Reciprocal-rank fusion of several BM25 views of the same chunks. The plain
 * view is good at exact phrasing (best Hit@1); the field-boosted code view is
 * good at identifiers and headings (best recall). RRF keeps both.
 */
export class FusionIndex {
  constructor(chunks, { variants = ["plain", "fields"], k = 60 } = {}) {
    this.chunks = chunks;
    this.k = k;
    this.views = variants.map((variant) => new BM25Index(chunks, { variant }));
  }

  search(query, opts = {}) {
    const k = opts.k ?? 8;
    const depth = Math.max(50, k * 5);
    const fused = new Map();
    for (const view of this.views) {
      for (const h of view.search(query, { k: depth, filter: opts.filter })) {
        const prev = fused.get(h.chunk.id) || { chunk: h.chunk, score: 0, bm25: 0 };
        prev.score += 1 / (this.k + h.rank);
        prev.bm25 = Math.max(prev.bm25, h.score);
        fused.set(h.chunk.id, prev);
      }
    }
    return [...fused.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map((h, i) => ({ chunk: h.chunk, score: h.bm25, fused: h.score, rank: i + 1 }));
  }
}

export const RETRIEVERS = ["plain", "code", "fields", "fusion"];
export const DEFAULT_RETRIEVER = "fusion";

/** @param {string} [name] one of RETRIEVERS */
export function createIndex(chunks, name = DEFAULT_RETRIEVER) {
  return name === "fusion" ? new FusionIndex(chunks) : new BM25Index(chunks, { variant: name });
}

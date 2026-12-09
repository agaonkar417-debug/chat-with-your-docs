// Retrieval eval: does the right passage come back, and how high?
// Runs the exact BM25Index the web app uses, for three variants.
import { createIndex, RETRIEVERS, DEFAULT_RETRIEVER } from "../lib/retrieval.js";
import { loadIndex, loadQuestions, relevantTo, writeJSON, pct, mean } from "./common.mjs";

const index = loadIndex();
const chunks = index.chunks.filter((c) => !c.redteam); // clean corpus
const { answerable } = loadQuestions();

function evalVariant(variant) {
  const bm = createIndex(chunks, variant);
  const rows = answerable.map((q) => {
    const hits = bm.search(q.q, { k: 10 });
    const isRel = relevantTo(q.gold);
    const firstRel = hits.findIndex((h) => isRel(h.chunk));
    // gold coverage: how many distinct gold entries have a matching chunk in the top 5
    const top5 = hits.slice(0, 5).map((h) => h.chunk);
    const covered = q.gold.filter((g) => top5.some((c) => c.path === g.path && c.text.includes(g.needle))).length;
    return {
      id: q.id,
      style: q.style,
      q: q.q,
      rank: firstRel === -1 ? null : firstRel + 1,
      recall5: covered / q.gold.length,
      top3: hits.slice(0, 3).map((h) => `${h.chunk.path}:${h.chunk.start}`),
    };
  });
  const summarize = (rs) => ({
    n: rs.length,
    hit1: mean(rs.map((r) => (r.rank === 1 ? 1 : 0))),
    hit3: mean(rs.map((r) => (r.rank && r.rank <= 3 ? 1 : 0))),
    hit5: mean(rs.map((r) => (r.rank && r.rank <= 5 ? 1 : 0))),
    mrr10: mean(rs.map((r) => (r.rank ? 1 / r.rank : 0))),
    recall5: mean(rs.map((r) => r.recall5)),
  });
  return {
    variant,
    all: summarize(rows),
    lexical: summarize(rows.filter((r) => r.style === "lexical")),
    paraphrase: summarize(rows.filter((r) => r.style === "paraphrase")),
    rows,
  };
}

const t0 = performance.now();
const results = RETRIEVERS.map(evalVariant);
const ms = performance.now() - t0;

// latency of the deployed variant
const bm = createIndex(chunks, DEFAULT_RETRIEVER);
const tq = performance.now();
for (const q of answerable) bm.search(q.q, { k: 6 });
const perQuery = (performance.now() - tq) / answerable.length;

writeJSON("eval/results/retrieval.json", {
  corpus: index.corpus,
  chunks: chunks.length,
  questions: answerable.length,
  default: DEFAULT_RETRIEVER,
  perQueryMs: +perQuery.toFixed(2),
  results,
});

console.log(`Retrieval eval: ${answerable.length} questions, ${chunks.length} chunks (${ms.toFixed(0)} ms)`);
console.log("variant     Hit@1   Hit@3   Hit@5   MRR@10  Recall@5");
for (const r of results) {
  const a = r.all;
  console.log(
    `${r.variant.padEnd(10)}  ${pct(a.hit1).padStart(6)}  ${pct(a.hit3).padStart(6)}  ${pct(a.hit5).padStart(6)}  ${a.mrr10.toFixed(3).padStart(6)}  ${pct(a.recall5).padStart(7)}`,
  );
}
const best = results.find((r) => r.variant === DEFAULT_RETRIEVER);
const misses = best.rows.filter((r) => !r.rank || r.rank > 5);
if (misses.length) {
  console.log(`
Misses (${DEFAULT_RETRIEVER}, not in top 5):`);
  for (const m of misses) console.log(`  ${m.id} [${m.style}] rank=${m.rank ?? ">10"}  ${m.q}\n      got: ${m.top3.join(", ")}`);
}

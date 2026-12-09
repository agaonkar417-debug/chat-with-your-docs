import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const readJSON = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
export const writeJSON = (p, v) => {
  fs.mkdirSync(path.dirname(path.join(ROOT, p)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, p), JSON.stringify(v, null, 2) + "\n");
};
export const loadIndex = () => readJSON("public/index.json");
export const loadQuestions = () => readJSON("eval/questions.json");

/** Is this chunk relevant to the gold list? */
export const relevantTo = (gold) => (chunk) =>
  gold.some((g) => chunk.path === g.path && chunk.text.includes(g.needle));

export const pct = (x) => `${(100 * x).toFixed(1)}%`;
export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

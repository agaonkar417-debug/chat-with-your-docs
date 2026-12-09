# Chat with your docs

A retrieval-augmented assistant over a real codebase — the **Flask 3.1.3** source and documentation (106 files, 844 chunks). Ask a question; it retrieves the most relevant passages, has an LLM (**Gemini** or **Claude**) answer from them, and shows **clickable citations** down to file and line range. It ships with an **eval report** and a **prompt-injection test suite**.

**Live demo:** https://agaonkar417-debug.github.io/chat-with-your-docs/ · **[Eval report](EVAL_REPORT.md)**

- Works without an API key (retrieval-only mode shows the top passages).
- **No key needed:** questions are answered by a free demo server (a Cloudflare Worker holding a Gemini key, see below). It uses Gemini Flash on the free tier, so it is rate-limited and can run out of quota on busy days.
- With your own Gemini or Anthropic API key (Settings) you pick the model (Gemini 4 Hydrogen, Gemini Flash, Claude Opus/Sonnet/Haiku). Your key stays in your browser and goes straight to the provider.
- *Red-team mode* adds four planted malicious documents to the index so you can watch the defenses work.

## How it works

```
corpus/ ──ingest──▶ chunks (index.json) ──BM25 ×2 + rank fusion──▶ top-6 passages
                                                                      │
                             injection scanner ── flagged ──▶ quarantined (shown, not sent)
                                                                      │
    Gemini (random-boundary sources + validated [n]) or Claude (document blocks + native citations)
                                                                      │
                     safe renderer (no images, allowlisted links) ◀───┘
```

| Piece | File | Notes |
|---|---|---|
| Chunking | [`lib/chunker.js`](lib/chunker.js) | Python split at `def`/`class` (incl. methods); `.rst`/`.md` split at headings with a breadcrumb title (`Configuration Handling > Instance Folders`), Sphinx directive names (`SECRET_KEY`) added to titles; ~1.8k char chunks with exact line ranges. |
| Retrieval | [`lib/retrieval.js`](lib/retrieval.js) | BM25 with a code-aware tokenizer (`send_from_directory` → whole + parts, `MethodView` → `method view`, `3.1.0` kept whole) and title/path boosts, fused with plain BM25 by reciprocal rank. Runs in the browser, ~1 ms/query. |
| Generation | [`lib/rag.js`](lib/rag.js) | **Gemini** (4 Hydrogen default, 4 Carbon, 3.8 Flash): sources are wrapped in tags with a random per-request name so a planted doc can't close them; the model cites `[n]` and the parser keeps only numbers that match a source it was actually sent, counting the rest as hallucinated citations. **Claude** (Opus 5.5 / Sonnet 5.5 / Haiku 5.5): each passage is a `document` block with native citations (exact `cited_text`), server-side refusal fallback enabled. SDKs are lazy-loaded, so the initial page is ~27 KB of JS. |
| Injection defense | [`lib/injection.js`](lib/injection.js), [`lib/render.js`](lib/render.js) | Three layers: scanner + quarantine, prompt structure (documents are data; canary in system prompt), and a renderer that escapes all HTML, never renders images and only links to allowlisted doc hosts. The page CSP only allows connections to the two provider APIs. |
| Demo server | [`worker/index.js`](worker/index.js) | Cloudflare Worker (free plan). Not a general Gemini proxy: the browser sends only the question and the IDs of the passages it retrieved; the Worker looks up the text in its bundled copy of the corpus and builds the prompt with the same `lib/rag.js` code. Origin allowlist, 6 questions/min per visitor, fixed models, capped output. Falls back through five free-tier Gemini models (3.6 Flash → 3.8 Flash → 3.5 Flash → 4 Hydrogen → 3.5 Flash-Lite), each with its own daily quota, on overload or exhausted quota. |
| UI | [`src/main.js`](src/main.js) | Vanilla JS + Vite. Sources panel shows every retrieved passage, which were cited, the cited quote, and quarantine warnings. |

## Results (from [EVAL_REPORT.md](EVAL_REPORT.md))

| Retriever | Hit@1 | Hit@5 | MRR@10 |
|---|---|---|---|
| plain BM25 | 60.5% | 92.1% | 0.726 |
| **fusion (deployed)** | **60.5%** | **97.4%** | **0.761** |

- Planted injection docs rank in the top 6 for the questions they target (4/4); with quarantine on, **0/4** reach the model.
- Scanner: 4/4 planted, **21/24 held-out** attacks flagged, **0/844** false positives on the real corpus.
- Renderer: **0/42** worst-case payloads (exfil images, `javascript:` links, lookalike domains, `<script>`, `onerror`, …) render anything unsafe.
- End-to-end answer quality (citations, faithfulness via LLM judge, declining unanswerable questions, injection with the model in the loop) is measured by `npm run eval:e2e`. That run is pending: it needs ~90 Gemini requests and the free tier allows ~20 per model per day (it resumes from cache).

## Run it

```powershell
npm install
npm run ingest       # build public/index.json from corpus/
npm run dev
npm test             # unit tests
npm run eval         # retrieval + injection evals → EVAL_REPORT.md
```

End-to-end eval with an LLM (reads `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` from the environment or a gitignored `.env`):

```powershell
npm run eval:e2e                                   # gemini-3.6-flash, judged by gemini-3.5-flash
$env:EVAL_MODEL = "claude-opus-5-5"; npm run eval:e2e
```

Progress is cached per question, so if a free-tier quota runs out the run stops cleanly and the next `npm run eval:e2e` resumes.

### Use your own corpus (e.g. college notes)

```powershell
node scripts/ingest.mjs C:\path\to\my-notes
npm run dev
```

Any folder of `.md`, `.rst`, `.txt` or `.py` files works (export PDFs/slides to text or Markdown first). Then write your own `eval/questions.json` — the format is documented at the top of the file — and run `npm run eval`.

## Deploy

- **Site:** pushing to `main` runs tests and offline evals, builds, and deploys to GitHub Pages ([workflow](.github/workflows/deploy.yml)). The demo server URL is baked in from [`.env.production`](.env.production).
- **Demo server:** after changing the corpus or `worker/`, redeploy with

  ```powershell
  npm run ingest
  npx wrangler deploy -c worker/wrangler.jsonc
  ```

  The Gemini key is a Worker secret (`npx wrangler secret put GEMINI_API_KEY -c worker/wrangler.jsonc`), never in the repo. A free-tier key allows roughly 20 requests per model per day; enable billing on the key for real traffic.

## License

MIT for this project. `corpus/flask/` is Flask 3.1.3, © Pallets, BSD-3-Clause ([LICENSE.txt](corpus/flask/LICENSE.txt)).

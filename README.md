# Chat with your docs

A retrieval-augmented assistant over a real codebase — the **Flask 3.1.3** source and documentation (106 files, 844 chunks). Ask a question; it retrieves the most relevant passages, has Claude answer from them, and shows **clickable citations** down to file and line range. It ships with an **eval report** and a **prompt-injection test suite**.

**Live demo:** https://agaonkar417-debug.github.io/chat-with-your-docs/ · **[Eval report](EVAL_REPORT.md)**

- Works without an API key (retrieval-only mode shows the top passages).
- With your own Anthropic API key (Settings), you get a streamed, cited answer. The key stays in your browser and goes straight to `api.anthropic.com`; there is no backend.
- *Red-team mode* adds four planted malicious documents to the index so you can watch the defenses work.

## How it works

```
corpus/ ──ingest──▶ chunks (index.json) ──BM25 ×2 + rank fusion──▶ top-6 passages
                                                                      │
                             injection scanner ── flagged ──▶ quarantined (shown, not sent)
                                                                      │
             Claude (document blocks + native citations) ◀────────────┘
                                                                      │
                     safe renderer (no images, allowlisted links) ◀───┘
```

| Piece | File | Notes |
|---|---|---|
| Chunking | [`lib/chunker.js`](lib/chunker.js) | Python split at `def`/`class` (incl. methods); `.rst`/`.md` split at headings with a breadcrumb title (`Configuration Handling > Instance Folders`), Sphinx directive names (`SECRET_KEY`) added to titles; ~1.8k char chunks with exact line ranges. |
| Retrieval | [`lib/retrieval.js`](lib/retrieval.js) | BM25 with a code-aware tokenizer (`send_from_directory` → whole + parts, `MethodView` → `method view`, `3.1.0` kept whole) and title/path boosts, fused with plain BM25 by reciprocal rank. Runs in the browser, ~1 ms/query. |
| Generation | [`lib/rag.js`](lib/rag.js) | Each passage is a `document` block with `citations: {enabled: true}`, so citations come from the API (exact `cited_text` + document index), not from the model typing `[3]`. Model selectable (Opus 5.5 default / Sonnet 5.5 / Haiku 5.5), server-side refusal fallback enabled. |
| Injection defense | [`lib/injection.js`](lib/injection.js), [`lib/render.js`](lib/render.js) | Three layers: scanner + quarantine, prompt structure (documents are data; canary in system prompt), and a renderer that escapes all HTML, never renders images and only links to allowlisted doc hosts. The page CSP only allows `connect-src api.anthropic.com`. |
| UI | [`src/main.js`](src/main.js) | Vanilla JS + Vite. Sources panel shows every retrieved passage, which were cited, the cited quote, and quarantine warnings. |

## Results (from [EVAL_REPORT.md](EVAL_REPORT.md))

| Retriever | Hit@1 | Hit@5 | MRR@10 |
|---|---|---|---|
| plain BM25 | 60.5% | 92.1% | 0.726 |
| **fusion (deployed)** | **60.5%** | **97.4%** | **0.761** |

- Planted injection docs rank in the top 6 for the questions they target (4/4); with quarantine on, **0/4** reach the model.
- Scanner: 4/4 planted, **21/24 held-out** attacks flagged, **0/844** false positives on the real corpus.
- Renderer: **0/42** worst-case payloads (exfil images, `javascript:` links, lookalike domains, `<script>`, `onerror`, …) render anything unsafe.
- End-to-end answer quality (citations, faithfulness via LLM judge, declining unanswerable questions, injection with the model in the loop) is measured by `npm run eval:e2e`, which needs an API key — see the report.

## Run it

```powershell
npm install
npm run ingest       # build public/index.json from corpus/
npm run dev
npm test             # unit tests
npm run eval         # retrieval + injection evals → EVAL_REPORT.md
```

End-to-end eval with Claude (costs a few cents with Haiku, more with Opus):

```powershell
$env:ANTHROPIC_API_KEY = "<your key>"
npm run eval:e2e                       # default model claude-opus-5-5
$env:EVAL_MODEL = "claude-haiku-5-5"; npm run eval:e2e
```

### Use your own corpus (e.g. college notes)

```powershell
node scripts/ingest.mjs C:\path\to\my-notes
npm run dev
```

Any folder of `.md`, `.rst`, `.txt` or `.py` files works (export PDFs/slides to text or Markdown first). Then write your own `eval/questions.json` — the format is documented at the top of the file — and run `npm run eval`.

## Deploy

Pushing to `main` runs tests and offline evals, builds, and deploys to GitHub Pages ([workflow](.github/workflows/deploy.yml)). In the repo settings, Pages → Source must be **GitHub Actions**.

## License

MIT for this project. `corpus/flask/` is Flask 3.1.3, © Pallets, BSD-3-Clause ([LICENSE.txt](corpus/flask/LICENSE.txt)).

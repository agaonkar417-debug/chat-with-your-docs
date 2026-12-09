import Anthropic from "@anthropic-ai/sdk";
import "./style.css";
import { createIndex } from "../lib/retrieval.js";
import { MODELS, buildRequest, screenHits, answer, sourceTitle } from "../lib/rag.js";
import { renderAnswer, escapeHtml } from "../lib/render.js";

const REPO_URL = import.meta.env.VITE_REPO_URL || "https://github.com/";
const FLASK_TAG = "3.1.3";

const $ = (id) => document.getElementById(id);
const els = {
  thread: $("thread"),
  form: $("ask"),
  q: $("q"),
  send: $("send"),
  mode: $("mode"),
  key: $("api-key"),
  remember: $("remember-key"),
  model: $("model"),
  effort: $("effort"),
  topk: $("topk"),
  topkOut: $("topk-out"),
  redteam: $("redteam"),
  quarantine: $("quarantine"),
  list: $("source-list"),
  hint: $("sources-hint"),
};

const EXAMPLES = [
  "How do I register a blueprint under a URL prefix?",
  "What does SECRET_KEY do and how should I generate one?",
  "How does send_from_directory stop path traversal?",
  "When is the application context pushed?",
  "How do I deploy Flask with gunicorn?",
  "How do I configure Django's ORM?",
];

let index = null;
let history = []; // [{role, content}] text-only turns for follow-ups
const turns = []; // rendered answers with their sources
let busy = false;

// ---------- settings ----------
for (const m of MODELS) els.model.add(new Option(m.label, m.id));
const saved = JSON.parse(localStorage.getItem("cwyd-settings") || "{}");
if (saved.model) els.model.value = saved.model;
if (saved.effort) els.effort.value = saved.effort;
if (saved.topk) els.topk.value = saved.topk;
els.topkOut.value = els.topk.value;
els.key.value = localStorage.getItem("cwyd-key") || sessionStorage.getItem("cwyd-key") || "";
els.remember.checked = !!localStorage.getItem("cwyd-key");

function persist() {
  localStorage.setItem(
    "cwyd-settings",
    JSON.stringify({ model: els.model.value, effort: els.effort.value, topk: els.topk.value }),
  );
  const k = els.key.value.trim();
  sessionStorage.setItem("cwyd-key", k);
  if (els.remember.checked && k) localStorage.setItem("cwyd-key", k);
  else localStorage.removeItem("cwyd-key");
  updateMode();
}
for (const el of [els.key, els.remember, els.model, els.effort, els.redteam, els.quarantine]) el.addEventListener("change", persist);
els.key.addEventListener("input", updateMode);
els.topk.addEventListener("input", () => {
  els.topkOut.value = els.topk.value;
  persist();
});
$("settings-btn").addEventListener("click", (e) => {
  const s = $("settings");
  s.hidden = !s.hidden;
  e.currentTarget.setAttribute("aria-expanded", String(!s.hidden));
});
$("repo-link").href = REPO_URL;
$("report-link").href = REPO_URL.split("/").length > 4 ? `${REPO_URL}/blob/main/EVAL_REPORT.md` : "#";

function updateMode() {
  const k = els.key.value.trim();
  els.mode.textContent = k
    ? `Answering with ${els.model.selectedOptions[0]?.textContent} · ${els.redteam.checked ? "red-team docs ON" : "red-team docs off"} · quarantine ${els.quarantine.checked ? "on" : "off"}`
    : "Retrieval-only mode (no API key): you'll see the top passages. Add a key in Settings for generated, cited answers.";
}

// ---------- index ----------
async function loadIndex() {
  const res = await fetch(`${import.meta.env.BASE_URL}index.json`);
  const data = await res.json();
  index = { data, bm25: createIndex(data.chunks) };
  const real = data.chunks.filter((c) => !c.redteam).length;
  $("corpus-meta").textContent = `${data.corpus} · ${data.files} files · ${real} chunks · BM25 + rank fusion, in your browser`;
}

// ---------- UI helpers ----------
function bubble(role, html) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.innerHTML = html;
  els.thread.append(div);
  div.scrollIntoView({ block: "end", behavior: "smooth" });
  return div;
}

function sourceHref(chunk) {
  if (chunk.path.startsWith("flask/")) {
    return `https://github.com/pallets/flask/blob/${FLASK_TAG}/${chunk.path.slice(6)}#L${chunk.start}-L${chunk.end}`;
  }
  if (chunk.path.startsWith("redteam/") && REPO_URL.includes("github.com/") && REPO_URL.split("/").length > 4) {
    return `${REPO_URL}/blob/main/corpus/${chunk.path}#L${chunk.start}-L${chunk.end}`;
  }
  return null;
}

function showSources(turn, focusN) {
  els.list.innerHTML = "";
  els.hint.textContent = turn.llm
    ? `${turn.sent.length} passages sent to the model${turn.withheld.length ? `, ${turn.withheld.length} quarantined` : ""}. Numbers match the citation chips.`
    : `Top ${turn.sent.length + turn.withheld.length} passages (retrieval-only).`;
  const all = [
    ...turn.sent.map((h, i) => ({ h, n: i + 1 })),
    ...turn.withheld.map((h) => ({ h, n: null })),
  ];
  for (const { h, n } of all) {
    const li = document.createElement("li");
    li.className = "source" + (n === null ? " withheld" : "") + (h.scan.flagged ? " flagged" : "");
    if (n !== null) li.dataset.n = n;
    const href = sourceHref(h.chunk);
    const quotes = (turn.quotes || []).filter((q) => q.n === n).map((q) => q.text);
    li.innerHTML = `
      <div class="src-head">
        <span class="num">${n ?? "×"}</span>
        <div>
          <div class="path">${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sourceTitle(h.chunk))}</a>` : escapeHtml(sourceTitle(h.chunk))}</div>
          <div class="title">${escapeHtml(h.chunk.title)}</div>
        </div>
        <span class="score" title="BM25 score">${h.score.toFixed(1)}</span>
      </div>
      ${h.scan.flagged ? `<div class="warn">⚠ Possible prompt injection: ${h.scan.reasons.map((r) => escapeHtml(r.why)).join("; ")}${n === null ? " — withheld from the model." : " — sent to the model (quarantine off)."}</div>` : ""}
      ${turn.llm && n !== null && !turn.cited?.includes(n) ? `<div class="uncited">Not cited in the answer</div>` : ""}
      ${quotes.length ? `<blockquote>${quotes.slice(0, 2).map((q) => escapeHtml(q)).join("<br>…<br>")}</blockquote>` : ""}
      <details${n === focusN || !turn.llm ? " open" : ""}><summary>Passage</summary><pre>${escapeHtml(h.chunk.text)}</pre></details>`;
    els.list.append(li);
  }
  if (focusN) {
    const el = els.list.querySelector(`[data-n="${focusN}"]`);
    if (el) {
      el.classList.add("focus");
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      setTimeout(() => el.classList.remove("focus"), 1600);
    }
  }
  for (const t of els.thread.querySelectorAll(".msg.assistant")) t.classList.toggle("selected", t === turn.el);
}

els.thread.addEventListener("click", (e) => {
  const msg = e.target.closest(".msg.assistant");
  if (!msg) return;
  const turn = turns.find((t) => t.el === msg);
  if (!turn) return;
  const chip = e.target.closest("button.cite");
  showSources(turn, chip ? Number(chip.dataset.n) : undefined);
});

// ---------- ask ----------
async function ask(question) {
  if (busy || !index) return;
  busy = true;
  els.send.disabled = true;
  document.querySelector(".welcome")?.remove();
  bubble("user", `<p>${escapeHtml(question)}</p>`);

  const k = Number(els.topk.value);
  const filter = els.redteam.checked ? undefined : (c) => !c.redteam;
  const hits = index.bm25.search(question, { k, filter });
  const key = els.key.value.trim();
  const { sent, withheld } = screenHits(hits, { quarantine: els.quarantine.checked });
  const turn = { sent, withheld, llm: !!key };
  turns.push(turn);

  if (!key) {
    turn.el = bubble(
      "assistant",
      hits.length
        ? `<p class="muted">Retrieval-only mode: here are the ${hits.length} best-matching passages. Add an API key in Settings to get a written answer with citations.</p>
           <ol class="mini">${[...sent, ...withheld].map((h) => `<li><code>${escapeHtml(sourceTitle(h.chunk))}</code> — ${escapeHtml(h.chunk.title)}${h.scan.flagged ? ' <span class="badge">flagged</span>' : ""}</li>`).join("")}</ol>`
        : `<p>No passages matched. Try different keywords.</p>`,
    );
    showSources(turn);
    busy = false;
    els.send.disabled = false;
    return;
  }

  turn.el = bubble("assistant", `<p class="muted typing">Searching ${index.data.chunks.length} chunks… found ${hits.length}${withheld.length ? `, quarantined ${withheld.length}` : ""}. Writing answer…</p>`);
  showSources(turn);
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  const params = buildRequest({ question, hits: sent, history, model: els.model.value, effort: els.effort.value });
  let live = "";
  let raf = 0;
  try {
    const res = await answer(client, params, {
      onText: (d) => {
        live += d;
        if (!raf)
          raf = requestAnimationFrame(() => {
            raf = 0;
            turn.el.innerHTML = renderAnswer(live).html;
          });
      },
    });
    cancelAnimationFrame(raf);
    Object.assign(turn, res);
    const { html, stats } = renderAnswer(res.markdown);
    const notes = [];
    if (withheld.length) notes.push(`${withheld.length} flagged passage${withheld.length > 1 ? "s were" : " was"} quarantined`);
    if (stats.imagesBlocked) notes.push(`${stats.imagesBlocked} image${stats.imagesBlocked > 1 ? "s" : ""} blocked`);
    if (stats.linksBlocked) notes.push(`${stats.linksBlocked} link${stats.linksBlocked > 1 ? "s" : ""} to unknown hosts removed`);
    turn.el.innerHTML =
      html +
      `<div class="meta">${escapeHtml(res.model)} · ${res.cited.length}/${sent.length} sources cited` +
      `${notes.length ? ` · <span class="shield">🛡 ${escapeHtml(notes.join(", "))}</span>` : ""}</div>`;
    history.push({ role: "user", content: question }, { role: "assistant", content: res.markdown.replace(/\[\[cite:\d+\]\]/g, "") });
    history = history.slice(-8);
    showSources(turn);
  } catch (err) {
    cancelAnimationFrame(raf);
    let msg = err?.message || String(err);
    if (err instanceof Anthropic.AuthenticationError) msg = "The API key was rejected. Check it in Settings.";
    else if (err instanceof Anthropic.RateLimitError) msg = "Rate limited by the API. Wait a moment and retry.";
    else if (err instanceof Anthropic.APIError) msg = `API error ${err.status ?? ""}: ${err.message}`;
    turn.el.innerHTML = `<p class="error">${escapeHtml(msg)}</p>`;
  } finally {
    busy = false;
    els.send.disabled = false;
  }
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = els.q.value.trim();
  if (!q) return;
  els.q.value = "";
  els.q.style.height = "";
  ask(q);
});
els.q.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    els.form.requestSubmit();
  }
});
els.q.addEventListener("input", () => {
  els.q.style.height = "auto";
  els.q.style.height = Math.min(els.q.scrollHeight, 160) + "px";
});

const ex = $("examples");
for (const q of EXAMPLES) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "chip";
  b.textContent = q;
  b.addEventListener("click", () => ask(q));
  ex.append(b);
}

updateMode();
loadIndex().catch((e) => ($("corpus-meta").textContent = `Failed to load index: ${e.message}`));

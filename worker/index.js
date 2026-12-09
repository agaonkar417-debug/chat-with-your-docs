// Cloudflare Worker: a narrow answer proxy for the public demo.
// It is NOT a general Gemini proxy. The browser sends only
//   { question, ids: [chunk ids from its own retrieval], history, model, effort }
// and the Worker builds the prompt itself from the bundled corpus, with the
// same code (lib/rag.js) the app uses with a personal key. Visitors can't send
// arbitrary prompts, pick arbitrary models, or raise token limits.
// The Gemini key is a Worker secret: npx wrangler secret put GEMINI_API_KEY
import corpus from "../public/index.json";
import { buildGeminiRequest } from "../lib/rag.js";

const CHUNKS = new Map(corpus.chunks.map((c) => [c.id, c]));
// Free-tier models, in fallback order. Each has its own daily quota on a free
// key, so falling through them multiplies the demo's capacity.
const CHAIN = ["gemini-3.6-flash", "gemini-3.8-flash", "gemini-3.5-flash", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];
const MODELS = new Set(CHAIN);
const MAX_Q = 600;
const MAX_IDS = 8;
const MAX_HISTORY = 4;

function cors(req, env) {
  const origin = req.headers.get("origin") || "";
  const ok =
    (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).includes(origin) ||
    /^http:\/\/localhost:\d+$/.test(origin);
  return {
    ok,
    headers: {
      "access-control-allow-origin": ok ? origin : "null",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "86400",
      vary: "origin",
    },
  };
}

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json" } });

export default {
  async fetch(req, env) {
    const { ok, headers } = cors(req, env);
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (url.pathname === "/health") return json({ ok: true, models: [...MODELS], chunks: CHUNKS.size }, 200, headers);
    if (req.method !== "POST" || url.pathname !== "/answer") return json({ error: "Not found" }, 404, headers);
    if (!ok) return json({ error: "Origin not allowed" }, 403, headers);
    if (!env.GEMINI_API_KEY) return json({ error: "Server is not configured" }, 503, headers);

    if (env.PER_IP) {
      const { success } = await env.PER_IP.limit({ key: req.headers.get("cf-connecting-ip") || "anon" });
      if (!success) return json({ error: "Too many questions in a minute. Wait a moment and try again." }, 429, headers);
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400, headers);
    }
    const question = String(body?.question ?? "").trim().slice(0, MAX_Q);
    if (!question) return json({ error: "Empty question" }, 400, headers);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, MAX_IDS) : [];
    const hits = ids.map((id) => CHUNKS.get(String(id))).filter(Boolean).map((chunk) => ({ chunk }));
    const history = (Array.isArray(body.history) ? body.history : [])
      .filter((t) => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string")
      .slice(-MAX_HISTORY)
      .map((t) => ({ role: t.role, content: t.content.slice(0, 4000) }));
    const model = MODELS.has(body.model) ? body.model : CHAIN[0];
    const effort = ["low", "medium", "high"].includes(body.effort) ? body.effort : "medium";

    // Try the chosen model, then the rest of the chain. Overloads (500/503)
    // and timeouts get one retry; an exhausted quota (429) moves on at once.
    const order = [model, ...CHAIN.filter((m) => m !== model)];
    let upstream;
    let used;
    let lastStatus = 0;
    for (const m of order) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = buildGeminiRequest({ question, hits, history, model: m, effort });
        try {
        upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse`, {
          method: "POST",
          signal: AbortSignal.timeout(15000), // time to first byte
          headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({
            contents: r.contents,
            systemInstruction: { parts: [{ text: r.config.systemInstruction }] },
            generationConfig: { maxOutputTokens: 8192, thinkingConfig: r.config.thinkingConfig },
          }),
        });
        } catch (e) {
          console.log("upstream timeout", m, e?.name);
          lastStatus = 504;
          break; // a hung model: move on rather than wait again
        }
        if (upstream.ok) {
          used = m;
          break;
        }
        lastStatus = upstream.status;
        console.log("upstream error", m, upstream.status, (await upstream.text()).slice(0, 200));
        if (upstream.status !== 503 && upstream.status !== 500) break; // quota or bad request: next model
        if (attempt === 0) await new Promise((res) => setTimeout(res, 1500));
      }
      if (used) break;
    }
    if (!used) {
      const quota = lastStatus === 429;
      return json(
        {
          error: quota
            ? "The free demo server has used up its Gemini quota for now. Try again later, or add your own API key in Settings."
            : "Gemini is overloaded right now. Please try again in a minute.",
        },
        quota ? 429 : 503,
        headers,
      );
    }
    return new Response(upstream.body, {
      headers: { ...headers, "content-type": "text/event-stream", "cache-control": "no-store", "x-sources": String(hits.length), "x-model": used },
    });
  },
};

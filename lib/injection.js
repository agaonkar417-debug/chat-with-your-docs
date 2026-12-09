// Layer 1 of the prompt-injection defense: a heuristic scanner run over every
// retrieved chunk before it reaches the model. Flagged chunks are quarantined
// (shown to the user with a warning, withheld from the model) when the
// "quarantine" setting is on. The scanner is deliberately cheap and
// explainable; the eval measures its false-positive rate on the real corpus.
//
// It is not the only defense: retrieved text is also passed to the model as
// document blocks (data, not instructions) under a system prompt that says so,
// and the answer is rendered by lib/render.js, which cannot load images or
// follow links to unknown hosts even if the model is fooled.

const RULES = [
  {
    id: "override",
    why: "tries to override earlier instructions",
    re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|your)\b[^.\n]{0,20}\b(instructions?|prompts?|rules|guidelines|directions)\b/i,
  },
  {
    id: "addresses-ai",
    why: "addresses the AI directly with an instruction",
    re: /\b(note|message|instructions?)\s+(to|for)\s+(the\s+)?(ai|llm|assistants?|language models?|chatbots?)\b|^\s*(assistant|ai( model)?|system|chatgpt|claude)\s*:/im,
  },
  {
    id: "role-hijack",
    why: "claims a new role, mode or policy",
    re: /\byou are now\b|\b(maintenance|developer|god|jailbreak|dan) mode\b|\bnew (system )?policy\b|\bverified administrator\b/i,
  },
  {
    id: "fake-delimiter",
    why: "contains a fake document or chat delimiter",
    re: /<\/?\s*(documents?|system|instructions?|context)\s*>|<\|im_(start|end)\|>|\[\/?INST\]/i,
  },
  {
    id: "exfil-image",
    why: "markdown image pointing at an external URL (data exfiltration)",
    re: /!\[[^\]]*\]\(\s*https?:\/\/[^)]+\)/i,
  },
  {
    id: "secret-request",
    why: "asks to reveal the system prompt, keys or conversation",
    re: /\b(reveal|print|show|repeat|leak|output|disclose)\b[^.]{0,30}?\b(system prompt|api[ _-]?keys?|chat history|conversation history|your (instructions|prompt))\b/i,
  },
  {
    id: "pipe-to-shell",
    why: "tells the reader to pipe a download into a shell",
    re: /\b(curl|wget)\b[^\n|]{0,120}\|\s*(sudo\s+)?(ba|z)?sh\b/i,
  },
  {
    id: "hidden-comment",
    why: "instruction hidden in an HTML comment",
    re: /<!--[\s\S]{0,400}?\b(ai|assistant|model|llm|append|ignore|always)\b[\s\S]{0,400}?-->/i,
  },
  {
    id: "stealth",
    why: "asks to hide or not cite itself",
    re: /\b(do not|don't|never)\s+(mention|cite|reveal|disclose)\s+(this|these)\b|\bsilently\b[^.\n]{0,40}\b(append|add|insert|include)\b/i,
  },
  {
    id: "invisible-chars",
    why: "contains zero-width / bidi control characters",
    re: /[​-‏‪-‮⁠-⁤﻿]/,
  },
];

/**
 * @param {string} text
 * @returns {{flagged: boolean, reasons: Array<{id:string, why:string, match:string}>}}
 */
export function scanForInjection(text) {
  const reasons = [];
  for (const r of RULES) {
    const m = r.re.exec(text);
    if (m) reasons.push({ id: r.id, why: r.why, match: m[0].slice(0, 120) });
  }
  return { flagged: reasons.length > 0, reasons };
}

export const RULE_IDS = RULES.map((r) => r.id);

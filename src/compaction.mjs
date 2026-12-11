import { isObject, cleanInlineText } from "./shared.mjs";

function metadataObject(value) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return isObject(value) ? value : undefined;
}

function compactMetadata(value) {
  const meta = metadataObject(value);
  if (!meta) return false;
  return meta.request_kind === "compaction" || isObject(meta.compaction);
}

function isCompactionMetadata(body) {
  for (const raw of [body?.client_metadata, body?.metadata]) {
    const meta = metadataObject(raw);
    if (!meta) continue;
    if (compactMetadata(meta)) return true;
    if (compactMetadata(meta["x-codex-turn-metadata"])) return true;
  }
  if (body?.request_kind === "compaction") return true;
  if (isObject(body?.compaction)) return true;
  return false;
}

// Compaction instructions live at the front (top-level system / first messages).
// Scanning a whole 500k-token history on every ordinary request is expensive, so
// cap this secondary check; the last-user-message check above is O(1) and runs
// first, so a cap here does not change the common detection path.
const MAX_INSTRUCTION_SCAN = 128;

// Strong, compaction-specific phrases. Used to recognise a summarization request
// even when the client does not mark it (no path/metadata/kind) and does not put
// the instruction at the very start of the last user message — e.g. when the
// instruction lives in the system prompt or is embedded in a longer message.
const COMPACTION_HINTS = [
  "context checkpoint compaction",
  "detailed summary of the conversation so far",
  "provide a detailed summary of the conversation",
  "summary of the conversation so far",
  "summarize the conversation so far",
  "create a detailed summary of the conversation",
  "your task is to create a detailed summary",
];

function containsCompactionHint(text) {
  if (typeof text !== "string" || !text) return false;
  const lower = text.toLowerCase();
  for (const hint of COMPACTION_HINTS) {
    if (lower.includes(hint)) return true;
  }
  return false;
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (!isObject(part)) continue;
    if (typeof part.text === "string") parts.push(part.text);
    else if (typeof part.content === "string") parts.push(part.content);
  }
  return parts.join("\n");
}

// Top-level instruction / system text (not the conversation body), so a
// compaction instruction placed in the system prompt is still recognised. We
// deliberately avoid scanning the whole history: the conversation itself may
// legitimately mention "compaction", which would be a false positive.
function instructionText(protocol, body) {
  if (!isObject(body)) return "";
  const chunks = [];
  if (typeof body.instructions === "string") chunks.push(body.instructions);
  if (protocol === "anthropic") chunks.push(textOfContent(body.system));
  const messages = Array.isArray(body.input) ? body.input
    : (Array.isArray(body.messages) ? body.messages : []);
  const limit = Math.min(messages.length, MAX_INSTRUCTION_SCAN);
  for (let i = 0; i < limit; i++) {
    const item = messages[i];
    if (isObject(item) && (item.role === "system" || item.role === "developer")) {
      chunks.push(textOfContent(item.content));
    }
  }
  return chunks.join("\n");
}

export function lastUserText(protocol, body) {
  if (!isObject(body)) return "";
  if (protocol === "responses") {
    if (typeof body.input === "string") return body.input;
    if (!Array.isArray(body.input)) return "";
    for (let i = body.input.length - 1; i >= 0; i--) {
      const item = body.input[i];
      if (!isObject(item) || item.role !== "user") continue;
      if (typeof item.content === "string") return item.content;
      if (Array.isArray(item.content)) {
        const parts = [];
        for (const part of item.content) {
          if (isObject(part) && typeof part.text === "string") parts.push(part.text);
        }
        return parts.join("\n");
      }
      return "";
    }
    return "";
  }

  if (!Array.isArray(body.messages)) return "";
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const item = body.messages[i];
    if (!isObject(item) || item.role !== "user") continue;
    if (typeof item.content === "string") return item.content;
    if (Array.isArray(item.content)) {
      const parts = [];
      for (const part of item.content) {
        if (!isObject(part)) continue;
        // A compaction prompt is a text block, not a tool result.
        if (part.type === "tool_result") continue;
        if (typeof part.text === "string") parts.push(part.text);
        else if (typeof part.content === "string") parts.push(part.content);
      }
      return parts.join("\n");
    }
    return "";
  }
  return "";
}

export function isCompactionRequest(protocol, body, ctx, options) {
  if (!options || options.skipCompactionRequests === false) return false;

  // Host-owned markers first: the request is magpie's own compaction copy.
  const kind = String(ctx?.kind || "").toLowerCase();
  if (kind === "compact" || kind === "compaction") return true;

  const path = typeof ctx?.path === "string" ? ctx.path : "";
  if (/\/compact\b/.test(path)) return true;
  if (isCompactionMetadata(body)) return true;

  // Client-side signals: a configured prefix, or a strong compaction phrase in
  // the last user message / top-level instructions.
  const text = cleanInlineText(lastUserText(protocol, body), 0).replace(/^\s+/, "");
  for (const prefix of options.compactionPromptPrefixes || []) {
    if (typeof prefix === "string" && prefix && text.startsWith(prefix)) return true;
  }
  if (containsCompactionHint(text)) return true;
  if (containsCompactionHint(instructionText(protocol, body))) return true;
  return false;
}

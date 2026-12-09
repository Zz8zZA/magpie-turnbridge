// Shared, runtime-free helpers. No Node/Bun APIs: this code runs on moejs.

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asString(value) {
  return typeof value === "string" ? value : "";
}

export function clampInt(value, fallback, min, max) {
  const n = typeof value === "number" ? Math.trunc(value) : parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function safeJsonParse(raw, maxLength) {
  if (typeof raw !== "string" || !raw) return null;
  if (maxLength && raw.length > maxLength) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Keep the head and the tail, so long tool output still shows both ends.
export function truncate(text, maxLength) {
  if (typeof text !== "string") return "";
  if (!maxLength || maxLength <= 0 || text.length <= maxLength) return text;
  const head = Math.max(20, Math.floor(maxLength * 0.72));
  const tail = Math.max(20, maxLength - head - 24);
  return text.slice(0, head) + " ...[略]... " + text.slice(text.length - tail);
}

export function oneLine(text, maxLength) {
  return truncate(String(text || "").replace(/\s+/g, " ").trim(), maxLength);
}

// Strip client-injected noise that has no value in a folded summary.
export function cleanInlineText(value, maxLength) {
  if (typeof value !== "string" || value.length === 0) return "";
  if (value.startsWith("data:image/") || value.startsWith("data:application/")) return "[binary-data]";
  let out = value;
  if (out.indexOf("<environment_context>") >= 0) {
    out = out.replace(/<environment_context>[\s\S]*?<\/environment_context>/g, "");
  }
  if (out.indexOf("<system-reminder>") >= 0) {
    out = out.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  }
  if (out.indexOf("<codex_apps_client_time_context>") >= 0) {
    out = out.replace(/<codex_apps_client_time_context>[\s\S]*?<\/codex_apps_client_time_context>/g, "");
  }
  out = out.trim();
  if (!out) return "";
  return truncate(out, maxLength);
}

// Extract the human-visible text of a content value across protocols.
// - Responses: input_text / output_text / text / refusal
// - Chat: text / image_url
// - Anthropic: text / thinking / tool_result content / image
export function textFromContent(content, maxLength) {
  if (typeof content === "string") return cleanInlineText(content, maxLength);
  if (!Array.isArray(content)) return "";
  const chunks = [];
  let images = 0;
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part || typeof part !== "object") continue;
    const type = part.type;
    if (type === "input_image" || type === "image" || type === "image_url") {
      images++;
      continue;
    }
    if (typeof part.text === "string" && part.thought !== true) {
      const text = cleanInlineText(part.text, maxLength);
      if (text) chunks.push(text);
      continue;
    }
    if (typeof part.thinking === "string") {
      const text = cleanInlineText(part.thinking, maxLength);
      if (text) chunks.push(text);
      continue;
    }
    if (typeof part.content === "string") {
      const text = cleanInlineText(part.content, maxLength);
      if (text) chunks.push(text);
    }
  }
  if (images > 0) chunks.push("[附带 " + images + " 张图片]");
  const joined = chunks.join("\n").trim();
  return maxLength ? cleanInlineText(joined, maxLength) : joined;
}

export function contentHasImage(content) {
  if (!Array.isArray(content)) return false;
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part || typeof part !== "object") continue;
    if (part.type === "input_image" || part.type === "image" || part.type === "image_url") return true;
  }
  return false;
}

export function isPlainUserContent(content) {
  if (typeof content === "string") return true;
  if (!Array.isArray(content)) return false;
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part || typeof part !== "object") return false;
    const type = part.type;
    if (type !== "text" && type !== "input_text" && type !== "output_text") return false;
  }
  return true;
}

export function logLine(prefix, message) {
  if (typeof console !== "undefined" && typeof console.log === "function") {
    console.log("[" + prefix + "] " + message);
  }
}
// Protocol detection: ctx.protocol first, body shape as a fallback.
// Supported in v0.1: responses, chat, anthropic. Gemini is passed through.

export function detectProtocol(body, ctx) {
  const label = String(ctx?.protocol || "").toLowerCase();
  if (label.includes("responses")) return "responses";
  if (label.includes("anthropic") || label.includes("messages")) return "anthropic";
  if (label.includes("chat") || label.includes("completions")) return "chat";
  if (label.includes("gemini") || label.includes("generatecontent")) return "gemini";

  if (Array.isArray(body?.contents)) return "gemini";
  if (Array.isArray(body?.input) || typeof body?.input === "string") return "responses";
  if (Array.isArray(body?.messages)) {
    return body?.system !== undefined ? "anthropic" : "chat";
  }
  return null;
}

export function supportsFold(protocol) {
  return protocol === "responses" || protocol === "chat" || protocol === "anthropic";
}
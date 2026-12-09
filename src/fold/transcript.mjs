import { argsText } from "../events.mjs";

const OPEN_TAG = "<conversation-transcript>";
const CLOSE_TAG = "</conversation-transcript>";
const INTRO = "The following is a verbatim transcript of earlier turns of this conversation. It is preserved as text so the session can continue under the provider's turn limit. Continue from the most recent messages after this transcript.";

function lineFor(event) {
  if (!event || typeof event !== "object") return "";
  switch (event.kind) {
    case "user":
      return "[User] " + (event.text || "(empty)");
    case "assistant":
      return "[Assistant] " + (event.text || "(empty)");
    case "system":
      return "[System] " + (event.text || "(empty)");
    case "developer":
      return "[Developer] " + (event.text || "(empty)");
    case "reasoning":
      return "[Reasoning] " + (event.text || "(empty)");
    case "agent":
      return "[Subagent " + (event.author || "subagent") + "] " + (event.text || "(empty)");
    case "tool_call":
      return "[Tool call name=" + (event.name || "tool") + " id=" + (event.id || "") + "] " +
        (argsText(event.args) || "(no arguments)");
    case "tool_result":
      return "[Tool result id=" + (event.id || "") + "] " + (event.output || "(no output)");
    case "image":
      return "[Image] " + (event.text || "");
    default:
      return "[" + (event.type || "unknown") + "] " + (event.text || "");
  }
}

export function buildTranscript(events, meta, options) {
  const chunks = [OPEN_TAG, INTRO];
  for (const event of events) {
    const line = lineFor(event);
    if (line) chunks.push(line);
  }
  chunks.push(CLOSE_TAG);
  let text = chunks.join("\n");

  const maxChars = options.maxTranscriptChars || 0;
  if (maxChars > 0 && text.length > maxChars) {
    const close = "\n...[transcript truncated]...\n" + CLOSE_TAG;
    text = text.slice(0, Math.max(0, maxChars - close.length)) + close;
  }
  return text;
}
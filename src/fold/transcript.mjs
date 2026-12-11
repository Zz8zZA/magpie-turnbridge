import { truncate } from "../shared.mjs";
import { argsText } from "../events.mjs";

// The transcript deliberately has no closing tag: every epoch appends lines,
// so keeping only an opening marker makes the previous epoch's text a strict
// prefix of the next one. That lets the provider's prefix cache reuse the whole
// earlier fold instead of stopping a few tokens short.
const OPEN_TAG = "<conversation-transcript>";
const INTRO = "The following is a verbatim transcript of earlier turns of this conversation. It is preserved as text so the session can continue under the provider's turn limit. Continue from the most recent messages after this transcript.";
const OMIT = "\n...[earlier transcript omitted]...\n";

function lineFor(event, options) {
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
        (truncate(argsText(event.args), options.maxTranscriptToolArgs || 0) || "(no arguments)");
    case "tool_result":
      return "[Tool result id=" + (event.id || "") + "] " +
        (truncate(event.output || "", options.maxTranscriptToolOutput || 0) || "(no output)");
    case "image":
      return "[Image] " + (event.text || "");
    default:
      return "[" + (event.type || "unknown") + "] " + (event.text || "");
  }
}

// The default keeps the opening lines (original goal / early context) and, with
// most of the budget, the newest folded lines, which bridge into the raw recent
// tail. "head" is the old (semantically backwards) behaviour; "tail" keeps only
// the most recent lines. Truncating the head means the prefix cache can only
// reuse what comes before the omitted marker, so a cap always costs some cache.
function truncateTranscript(text, maxChars, mode) {
  if (!maxChars || maxChars <= 0 || text.length <= maxChars) return text;
  if (mode === "head") return text.slice(0, maxChars);
  if (mode === "tail") {
    const budget = maxChars - OMIT.length;
    if (budget <= 0) return text.slice(text.length - maxChars);
    return OMIT + text.slice(text.length - budget);
  }
  const budget = maxChars - OMIT.length;
  if (budget <= 0) return text.slice(0, maxChars);
  const headLen = Math.floor(budget * 0.35);
  const tailLen = budget - headLen;
  return text.slice(0, headLen) + OMIT + text.slice(text.length - tailLen);
}

export function buildTranscript(events, meta, options) {
  const chunks = [OPEN_TAG, INTRO];
  for (const event of events) {
    const line = lineFor(event, options);
    if (line) chunks.push(line);
  }
  const text = chunks.join("\n");
  return truncateTranscript(text, options.maxTranscriptChars || 0, options.transcriptTruncate || "headTail");
}

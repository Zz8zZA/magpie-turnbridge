import { isObject, isPlainUserContent, textFromContent } from "../shared.mjs";
import { segmentTurns, hasAnthropicToolResult } from "../count.mjs";
import { computeCut } from "../cut.mjs";
import { buildFoldedText } from "../fold/index.mjs";
import { validateAnthropic } from "../validate.mjs";

function isSystemOrDeveloper(item) {
  return isObject(item) && (item.role === "system" || item.role === "developer");
}

function cloneMessage(message) {
  const copy = Object.assign({}, message);
  if (Array.isArray(message.content)) copy.content = message.content.slice();
  return copy;
}

function appendUserText(messages, text) {
  const last = messages.length > 0 ? messages[messages.length - 1] : null;
  if (last && last.role === "user") {
    // A tool_result user message must start with its tool_result blocks; do not
    // prepend a text block to it. This should not happen at a turn boundary.
    if (hasAnthropicToolResult(last)) return false;
    const copy = cloneMessage(last);
    if (typeof copy.content === "string") {
      copy.content = [{ type: "text", text: copy.content + "\n\n" + text }];
    } else if (Array.isArray(copy.content)) {
      copy.content = copy.content.concat([{ type: "text", text }]);
    } else {
      copy.content = [{ type: "text", text }];
    }
    messages[messages.length - 1] = copy;
    return true;
  }
  messages.push({ role: "user", content: [{ type: "text", text }] });
  return true;
}

function mergeConsecutiveUsers(messages) {
  const merged = [];
  for (const message of messages) {
    const previous = merged.length > 0 ? merged[merged.length - 1] : null;
    if (previous && previous.role === "user" && isObject(message) && message.role === "user" &&
      !hasAnthropicToolResult(previous) && !hasAnthropicToolResult(message) &&
      isPlainUserContent(previous.content) && isPlainUserContent(message.content)) {
      const copy = cloneMessage(previous);
      const left = Array.isArray(copy.content) ? copy.content.slice() : [];
      if (!Array.isArray(copy.content)) {
        if (typeof copy.content === "string") left.push({ type: "text", text: copy.content });
      }
      if (typeof message.content === "string") {
        left.push({ type: "text", text: message.content });
      } else if (Array.isArray(message.content)) {
        for (const block of message.content) left.push(block);
      }
      copy.content = left;
      merged[merged.length - 1] = copy;
      continue;
    }
    merged.push(message);
  }
  return merged;
}

function alternationValid(messages) {
  let lastRole = "";
  for (const message of messages) {
    if (!isObject(message)) continue;
    const role = message.role;
    if (role !== "user" && role !== "assistant") continue;
    if (role === lastRole) return false;
    lastRole = role;
  }
  return true;
}

export function rebuildAnthropic(body, options, out) {
  const history = body.messages;
  if (!Array.isArray(history) || history.length === 0) return undefined;

  const { turns, firstModelIdx, runs } = segmentTurns("anthropic", history);
  if (out) { out.protocol = "anthropic"; out.mode = options.foldMode; out.runs = runs; }
  if (firstModelIdx < 0 || runs < options.maxRuns) return undefined;

  const cut = computeCut(runs, options);
  if (!cut) return undefined;
  const cutTurns = Math.min(cut.cutTurns, runs - 1);
  if (out) { out.epoch = cut.epoch; out.cutTurns = cutTurns; }
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1;
  if (!(rawCutIdx > firstModelIdx && rawCutIdx < history.length)) return undefined;

  const prefix = history.slice(0, firstModelIdx).map(cloneMessage);
  const folded = history.slice(firstModelIdx, rawCutIdx);
  const tail = history.slice(rawCutIdx);

  const preserved = [];
  const foldedForText = [];
  for (const item of folded) {
    if (isSystemOrDeveloper(item)) preserved.push(item);
    else foldedForText.push(item);
  }

  const meta = { mode: options.foldMode, epoch: cut.epoch, cutTurns, runs };
  const text = buildFoldedText("anthropic", foldedForText, meta, options);
  if (!text) return undefined;
  if (out) out.text = text;

  // Anthropic requires user/assistant alternation. The prefix before the first
  // assistant is a user message, so append the folded text to it rather than
  // inserting a second consecutive user message. DSH's in-history system
  // messages are kept after the folded text and before the recent turns.
  const nextMessages = prefix;
  if (!appendUserText(nextMessages, text)) return undefined;
  for (const item of preserved) nextMessages.push(item);
  for (const item of tail) nextMessages.push(item);

  const merged = mergeConsecutiveUsers(nextMessages);
  const after = segmentTurns("anthropic", merged).runs;
  if (out) out.after = after;

  if (after <= 0 || after >= runs || after > options.maxRuns) return undefined;
  if (!alternationValid(merged)) return undefined;
  if (!validateAnthropic(merged)) return undefined;

  return Object.assign({}, body, { messages: merged });
}
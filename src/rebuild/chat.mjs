import { isObject, isPlainUserContent, textFromContent } from "../shared.mjs";
import { segmentTurns } from "../count.mjs";
import { computeCut } from "../cut.mjs";
import { buildFoldedText } from "../fold/index.mjs";
import { validateChat } from "../validate.mjs";

function isSystemOrDeveloper(item) {
  return isObject(item) && (item.role === "system" || item.role === "developer");
}

function removeOrphanToolMessages(folded, tail) {
  const ids = new Set();
  const names = new Set();
  for (const item of folded) {
    if (!isObject(item) || item.role !== "assistant") continue;
    if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (isObject(call) && typeof call.id === "string" && call.id) ids.add(call.id);
      }
    }
    if (isObject(item.function_call) && typeof item.function_call.name === "string") {
      names.add(item.function_call.name);
    }
  }
  if (ids.size === 0 && names.size === 0) return tail;
  const kept = [];
  for (const item of tail) {
    if (isObject(item) && item.role === "tool" &&
      typeof item.tool_call_id === "string" && ids.has(item.tool_call_id)) {
      folded.push(item);
      continue;
    }
    if (isObject(item) && item.role === "function" &&
      typeof item.name === "string" && names.has(item.name)) {
      folded.push(item);
      continue;
    }
    kept.push(item);
  }
  return kept;
}

function mergeConsecutiveUsers(messages, foldIndex) {
  const merged = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    const previous = merged.length > 0 ? merged[merged.length - 1] : null;
    // Never merge the initial prefix into the folded message: that would change
    // the bytes before the first model item and throw away its cache prefix.
    if (i > foldIndex && previous && previous.role === "user" && isObject(message) &&
      message.role === "user" && isPlainUserContent(previous.content) &&
      isPlainUserContent(message.content)) {
      const left = typeof previous.content === "string" ? previous.content : textFromContent(previous.content, 0);
      const right = typeof message.content === "string" ? message.content : textFromContent(message.content, 0);
      merged[merged.length - 1] = Object.assign({}, previous, { content: left + "\n\n" + right });
      continue;
    }
    merged.push(message);
  }
  return merged;
}

export function rebuildChat(body, options) {
  const history = body.messages;
  if (!Array.isArray(history) || history.length === 0) return undefined;

  const { turns, firstModelIdx, runs } = segmentTurns("chat", history);
  if (firstModelIdx < 0 || runs < options.maxRuns) return undefined;

  const cut = computeCut(runs, options);
  if (!cut) return undefined;
  const cutTurns = Math.min(cut.cutTurns, runs - 1);
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1;
  if (!(rawCutIdx > firstModelIdx && rawCutIdx < history.length)) return undefined;

  const prefix = history.slice(0, firstModelIdx);
  const folded = history.slice(firstModelIdx, rawCutIdx);
  const tail = removeOrphanToolMessages(folded, history.slice(rawCutIdx));

  const preserved = [];
  const foldedForText = [];
  for (const item of folded) {
    if (isSystemOrDeveloper(item)) preserved.push(item);
    else foldedForText.push(item);
  }

  const meta = { mode: options.foldMode, epoch: cut.epoch, cutTurns, runs };
  const text = buildFoldedText("chat", foldedForText, meta, options);
  if (!text) return undefined;

  const foldedMessage = { role: "user", content: text };
  const foldIndex = prefix.length + preserved.length;
  const nextMessages = mergeConsecutiveUsers(
    prefix.concat(preserved, [foldedMessage], tail), foldIndex
  );
  const after = segmentTurns("chat", nextMessages).runs;

  if (after <= 0 || after >= runs || after > options.maxRuns) return undefined;
  if (!validateChat(nextMessages)) return undefined;

  const nextBody = Object.assign({}, body, { messages: nextMessages });
  if (options.foldMode === "handoff" && options.rotateCacheKeyOnHandoff &&
    typeof nextBody.prompt_cache_key === "string" && nextBody.prompt_cache_key) {
    nextBody.prompt_cache_key = nextBody.prompt_cache_key + "-tf" + cut.epoch;
  }
  return nextBody;
}
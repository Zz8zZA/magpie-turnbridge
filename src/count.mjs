import { isObject } from "./shared.mjs";

// A "run" is one contiguous block of model items. Any other item breaks it.
// The counter is deliberately conservative: an unknown item is treated as a
// breaker, so we may fold a little earlier, never later.

export function isResponsesModelItem(item) {
  if (!isObject(item)) return false;
  if (item.role === "assistant") return true;
  if (item.type === "reasoning") return true;
  if (typeof item.type === "string" && item.type.endsWith("_call")) return true;
  return false;
}

export function isResponsesToolResult(item) {
  if (!isObject(item)) return false;
  return typeof item.type === "string" && item.type.endsWith("_output");
}

export function isChatModelItem(item) {
  return isObject(item) && item.role === "assistant";
}

export function isChatToolResult(item) {
  if (!isObject(item)) return false;
  return item.role === "tool" || item.role === "function";
}

export function hasAnthropicToolResult(item) {
  if (!isObject(item) || item.role !== "user") return false;
  if (!Array.isArray(item.content)) return false;
  for (const part of item.content) {
    if (isObject(part) && part.type === "tool_result") return true;
  }
  return false;
}

export function isAnthropicModelItem(item) {
  return isObject(item) && item.role === "assistant";
}

export function isAnthropicToolResult(item) {
  return hasAnthropicToolResult(item);
}

export function isModelItem(protocol, item) {
  if (protocol === "responses") return isResponsesModelItem(item);
  if (protocol === "chat") return isChatModelItem(item);
  if (protocol === "anthropic") return isAnthropicModelItem(item);
  return false;
}

export function isToolResult(protocol, item) {
  if (protocol === "responses") return isResponsesToolResult(item);
  if (protocol === "chat") return isChatToolResult(item);
  if (protocol === "anthropic") return isAnthropicToolResult(item);
  return false;
}

export function historyOf(protocol, body) {
  if (!isObject(body)) return null;
  if (protocol === "responses") return Array.isArray(body.input) ? body.input : null;
  if (protocol === "chat" || protocol === "anthropic") {
    return Array.isArray(body.messages) ? body.messages : null;
  }
  return null;
}

export function countRuns(protocol, history) {
  if (!Array.isArray(history)) return 0;
  let runs = 0;
  let inRun = false;
  for (const item of history) {
    if (isModelItem(protocol, item)) {
      if (!inRun) runs++;
      inRun = true;
    } else {
      inRun = false;
    }
  }
  return runs;
}

// Segment history into model turns. A turn is one model block plus the tool
// results that follow it, up to the next model block.
export function segmentTurns(protocol, history) {
  const turns = [];
  let firstModelIdx = -1;
  if (!Array.isArray(history)) return { turns, firstModelIdx, runs: 0 };

  let i = 0;
  while (i < history.length) {
    if (!isModelItem(protocol, history[i])) {
      i++;
      continue;
    }
    if (firstModelIdx < 0) firstModelIdx = i;
    const modelStart = i;
    while (i < history.length && isModelItem(protocol, history[i])) i++;
    const modelEnd = i - 1;

    let afterToolsEnd = modelEnd;
    let j = i;
    while (j < history.length && !isModelItem(protocol, history[j])) {
      if (isToolResult(protocol, history[j])) afterToolsEnd = j;
      j++;
    }
    turns.push({ modelStart, modelEnd, afterToolsEnd });
    i = j;
  }
  return { turns, firstModelIdx, runs: turns.length };
}
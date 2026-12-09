import { isObject } from "./shared.mjs";

function isCallType(type) {
  return typeof type === "string" && type.endsWith("_call");
}

function isOutputType(type) {
  return typeof type === "string" && type.endsWith("_output");
}

export function validateResponses(history) {
  if (!Array.isArray(history)) return false;
  const calls = new Set();
  for (const item of history) {
    if (!isObject(item)) continue;
    if (isCallType(item.type) && typeof item.call_id === "string" && item.call_id) {
      calls.add(item.call_id);
    } else if (isOutputType(item.type)) {
      const id = typeof item.call_id === "string" ? item.call_id : "";
      if (id && !calls.has(id)) return false;
    }
  }
  return true;
}

export function validateChat(history) {
  if (!Array.isArray(history)) return false;
  const calls = new Set();
  for (const item of history) {
    if (!isObject(item)) continue;
    if (item.role === "assistant" && Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (isObject(call) && typeof call.id === "string" && call.id) calls.add(call.id);
      }
    }
    if (item.role === "tool") {
      const id = typeof item.tool_call_id === "string" ? item.tool_call_id : "";
      if (id && !calls.has(id)) return false;
    }
  }
  return true;
}

function anthropicBlocks(item, role) {
  if (!isObject(item) || item.role !== role) return [];
  return Array.isArray(item.content) ? item.content : [];
}

export function validateAnthropic(history) {
  if (!Array.isArray(history)) return false;
  const uses = new Set();
  for (const item of history) {
    for (const block of anthropicBlocks(item, "assistant")) {
      if (!isObject(block)) continue;
      if ((block.type === "tool_use" || block.type === "server_tool_use") &&
        typeof block.id === "string" && block.id) {
        uses.add(block.id);
      }
    }
    for (const block of anthropicBlocks(item, "user")) {
      if (!isObject(block) || block.type !== "tool_result") continue;
      const id = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
      if (id && !uses.has(id)) return false;
    }
  }
  return true;
}
import { isObject, textFromContent, oneLine } from "./shared.mjs";

function outputText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return textFromContent(value, 0);
  if (isObject(value)) {
    if (typeof value.output === "string") return value.output;
    if (typeof value.text === "string") return value.text;
    if (typeof value.content === "string") return value.content;
    if (Array.isArray(value.content)) return textFromContent(value.content, 0);
  }
  return "";
}

function argsText(value) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function pushContentEvents(events, role, content) {
  if (typeof content === "string") {
    events.push({ kind: role, text: content });
    return;
  }
  if (!Array.isArray(content)) return;
  let textBuffer = [];
  const flushText = () => {
    if (textBuffer.length === 0) return;
    const text = textBuffer.join("\n").trim();
    textBuffer = [];
    if (text) events.push({ kind: role, text });
  };
  for (const part of content) {
    if (!isObject(part)) continue;
    const type = part.type;
    if (type === "input_image" || type === "image" || type === "image_url") {
      flushText();
      events.push({ kind: "image", text: "[Image]" });
      continue;
    }
    if (typeof part.text === "string" && part.thought !== true) {
      textBuffer.push(part.text);
      continue;
    }
    if (typeof part.thinking === "string") {
      flushText();
      events.push({ kind: "reasoning", text: part.thinking });
      continue;
    }
    if (type === "refusal" && typeof part.refusal === "string") {
      textBuffer.push(part.refusal);
      continue;
    }
    if (typeof part.content === "string") {
      textBuffer.push(part.content);
    }
  }
  flushText();
}

function responsesEvents(history, events) {
  for (const item of history) {
    if (!isObject(item)) continue;
    const type = item.type;
    const role = item.role;

    if (type === "reasoning") {
      let text = "";
      if (Array.isArray(item.summary)) {
        const parts = [];
        for (const part of item.summary) {
          if (isObject(part) && typeof part.text === "string") parts.push(part.text);
        }
        text = parts.join("\n");
      }
      if (!text && Array.isArray(item.content)) text = textFromContent(item.content, 0);
      events.push({ kind: "reasoning", text });
      continue;
    }

    if (typeof type === "string" && type.endsWith("_call")) {
      events.push({
        kind: "tool_call",
        name: typeof item.name === "string" ? item.name : type,
        id: typeof item.call_id === "string" ? item.call_id
          : (typeof item.id === "string" ? item.id : ""),
        args: item.arguments ?? item.input ?? item.action ?? item.code ?? item.query ?? "",
      });
      continue;
    }

    if (typeof type === "string" && type.endsWith("_output")) {
      events.push({
        kind: "tool_result",
        id: typeof item.call_id === "string" ? item.call_id
          : (typeof item.tool_call_id === "string" ? item.tool_call_id : ""),
        output: outputText(item.output ?? item.content ?? item.text),
      });
      continue;
    }

    if (type === "agent_message") {
      events.push({
        kind: "agent",
        author: typeof item.author === "string" ? item.author : "subagent",
        text: textFromContent(item.content, 0),
      });
      continue;
    }

    if (type === "item_reference") {
      events.push({ kind: "unknown", type: "item_reference", text: "" });
      continue;
    }

    if (role === "user" || role === "system" || role === "developer" || role === "assistant") {
      pushContentEvents(events, role, item.content);
      continue;
    }

    if (typeof type === "string" || typeof role === "string") {
      events.push({
        kind: "unknown",
        type: typeof type === "string" ? type : String(role || "unknown"),
        text: textFromContent(item.content, 0),
      });
    }
  }
}

function chatEvents(history, events) {
  for (const item of history) {
    if (!isObject(item)) continue;
    const role = item.role;
    if (role === "user" || role === "system" || role === "developer" || role === "assistant") {
      pushContentEvents(events, role, item.content);
      if (role === "assistant" && Array.isArray(item.tool_calls)) {
        for (const call of item.tool_calls) {
          if (!isObject(call)) continue;
          const fn = isObject(call.function) ? call.function : {};
          events.push({
            kind: "tool_call",
            name: typeof fn.name === "string" ? fn.name
              : (typeof call.name === "string" ? call.name : "tool"),
            id: typeof call.id === "string" ? call.id : "",
            args: fn.arguments ?? call.arguments ?? "",
          });
        }
      }
      if (role === "assistant" && isObject(item.function_call)) {
        events.push({
          kind: "tool_call",
          name: typeof item.function_call.name === "string" ? item.function_call.name : "function",
          id: typeof item.function_call.id === "string" ? item.function_call.id : "",
          args: item.function_call.arguments ?? "",
        });
      }
      continue;
    }
    if (role === "tool") {
      events.push({
        kind: "tool_result",
        id: typeof item.tool_call_id === "string" ? item.tool_call_id : "",
        output: outputText(item.content),
      });
      continue;
    }
    if (role === "function") {
      events.push({
        kind: "tool_result",
        id: typeof item.name === "string" ? item.name : "",
        output: outputText(item.content),
      });
      continue;
    }
    events.push({ kind: "unknown", type: String(role || "unknown"), text: textFromContent(item.content, 0) });
  }
}

function anthropicEvents(history, events) {
  for (const item of history) {
    if (!isObject(item)) continue;
    const role = item.role;
    const content = item.content;

    if (role === "user") {
      if (typeof content === "string") {
        events.push({ kind: "user", text: content });
        continue;
      }
      if (!Array.isArray(content)) continue;
      let textBuffer = [];
      const flushText = () => {
        if (textBuffer.length === 0) return;
        const text = textBuffer.join("\n").trim();
        textBuffer = [];
        if (text) events.push({ kind: "user", text });
      };
      for (const part of content) {
        if (!isObject(part)) continue;
        const type = part.type;
        if (type === "tool_result") {
          flushText();
          events.push({
            kind: "tool_result",
            id: typeof part.tool_use_id === "string" ? part.tool_use_id : "",
            output: outputText(part.content),
          });
          continue;
        }
        if (type === "image" || type === "document") {
          flushText();
          events.push({ kind: "image", text: type === "image" ? "[Image]" : "[Document]" });
          continue;
        }
        if (typeof part.text === "string") textBuffer.push(part.text);
        else if (typeof part.content === "string") textBuffer.push(part.content);
      }
      flushText();
      continue;
    }

    if (role === "assistant") {
      if (typeof content === "string") {
        events.push({ kind: "assistant", text: content });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!isObject(part)) continue;
        const type = part.type;
        if (type === "tool_use" || type === "server_tool_use") {
          events.push({
            kind: "tool_call",
            name: typeof part.name === "string" ? part.name : type,
            id: typeof part.id === "string" ? part.id : "",
            args: part.input ?? part.arguments ?? "",
          });
          continue;
        }
        if (type === "thinking" || type === "redacted_thinking") {
          events.push({
            kind: "reasoning",
            text: typeof part.thinking === "string" ? part.thinking
              : (typeof part.text === "string" ? part.text : ""),
          });
          continue;
        }
        if (typeof part.text === "string") {
          events.push({ kind: "assistant", text: part.text });
          continue;
        }
        if (typeof part.content === "string") {
          events.push({ kind: "assistant", text: part.content });
        }
      }
      continue;
    }

    if (role === "system" || role === "developer") {
      if (typeof content === "string") {
        events.push({ kind: role, text: content });
        continue;
      }
      if (!Array.isArray(content)) continue;
      const chunks = [];
      for (const part of content) {
        if (!isObject(part)) continue;
        if (typeof part.text === "string") {
          chunks.push(part.text);
          continue;
        }
        if (part.type === "tool_addition" || part.type === "tool_removal") {
          chunks.push(oneLine(JSON.stringify(part), 2000));
          continue;
        }
        if (typeof part.content === "string") chunks.push(part.content);
      }
      events.push({ kind: role, text: chunks.join("\n") });
      continue;
    }

    events.push({ kind: "unknown", type: String(role || "unknown"), text: textFromContent(content, 0) });
  }
}

export function buildEvents(protocol, history) {
  const events = [];
  if (!Array.isArray(history)) return events;
  if (protocol === "responses") responsesEvents(history, events);
  else if (protocol === "chat") chatEvents(history, events);
  else if (protocol === "anthropic") anthropicEvents(history, events);
  return events;
}

export function buildToolOutputMap(events) {
  const map = new Map();
  for (const event of events) {
    if (event.kind !== "tool_result") continue;
    const id = event.id;
    if (!id) continue;
    const previous = map.get(id);
    const text = event.output || "";
    map.set(id, previous ? previous + "\n" + text : text);
  }
  return map;
}

export { argsText };
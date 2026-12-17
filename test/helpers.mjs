import { normalizeOptions } from "../src/options.mjs";

export function options(overrides) {
  const raw = Object.assign({}, overrides || {});
  const normalized = normalizeOptions(raw);
  const mode = raw.foldMode || Object.keys(normalized.modeConfigs).find((key) => normalized.modeConfigs[key].enabled) || "digest";
  return Object.assign({}, normalized, normalized.modeConfigs[mode], { foldMode: mode });
}

export function context(protocol, overrides) {
  const origin = {
    responses: "https://relay.example.com",
    chat: "https://relay.example.com",
    anthropic: "https://relay.example.com",
  }[protocol] || "https://relay.example.com";
  const path = {
    responses: "/v1/responses",
    chat: "/v1/chat/completions",
    anthropic: "/v1/messages",
  }[protocol] || "/v1/responses";
  return Object.assign({
    protocol,
    path,
    model: "fixture",
    stream: false,
    provider: { id: "example-relay", name: "示例中转", origin },
    options: {},
  }, overrides || {});
}

export function responsesHistory(turns, options) {
  const opts = options || {};
  const input = [{ role: "user", content: [{ type: "input_text", text: "Initial task" }] }];
  for (let i = 0; i < turns; i++) {
    input.push({
      role: "assistant",
      content: [{ type: "output_text", text: "step " + i }],
    });
    if (opts.plain) {
      input.push({ role: "user", content: [{ type: "input_text", text: "continue " + i }] });
      continue;
    }
    const id = "call_" + i;
    input.push({
      type: "function_call",
      name: opts.toolName || "exec_command",
      arguments: JSON.stringify({ cmd: "echo " + i, file_path: "src/file" + i + ".js" }),
      call_id: id,
    });
    input.push({ type: "function_call_output", call_id: id, output: "ok " + i });
  }
  if (opts.finalUser !== false) {
    input.push({ role: "user", content: [{ type: "input_text", text: "Continue the task" }] });
  }
  return input;
}

export function chatHistory(turns, options) {
  const opts = options || {};
  const messages = [
    { role: "system", content: "system prompt" },
    { role: "user", content: "Initial task" },
  ];
  for (let i = 0; i < turns; i++) {
    const id = "call_" + i;
    messages.push({
      role: "assistant",
      content: "step " + i,
      tool_calls: [{
        id,
        type: "function",
        function: {
          name: opts.toolName || "exec_command",
          arguments: JSON.stringify({ cmd: "echo " + i, file_path: "src/file" + i + ".js" }),
        },
      }],
    });
    messages.push({ role: "tool", tool_call_id: id, content: "ok " + i });
  }
  if (opts.finalUser !== false) messages.push({ role: "user", content: "Continue the task" });
  return messages;
}

export function anthropicHistory(turns, options) {
  const opts = options || {};
  const messages = [{ role: "user", content: [{ type: "text", text: "Initial task" }] }];
  for (let i = 0; i < turns; i++) {
    const id = "toolu_" + i;
    messages.push({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "thinking " + i },
        { type: "text", text: "step " + i },
        { type: "tool_use", id, name: "Bash", input: { command: "echo " + i, file_path: "src/file" + i + ".js" } },
      ],
    });
    messages.push({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok " + i }],
    });
  }
  if (opts.finalUser !== false) {
    // Anthropic requires alternation: merge the follow-up prompt into the last
    // user message that carries the final tool_result.
    const last = messages[messages.length - 1];
    last.content = last.content.concat([{ type: "text", text: "Continue the task" }]);
  }
  return messages;
}
import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { countRuns } from "../src/count.mjs";
import { validateResponses, validateChat, validateAnthropic } from "../src/validate.mjs";
import { context, options } from "./helpers.mjs";

function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function responsesFixture(seed, runs) {
  const random = lcg(seed);
  const input = [{ role: "user", content: [{ type: "input_text", text: "task" }] }];
  for (let i = 0; i < runs; i++) {
    if (random() < 0.3) input.push({ type: "reasoning", summary: [{ type: "summary_text", text: "reason " + i }] });
    input.push({ role: "assistant", content: [{ type: "output_text", text: "answer " + i }] });
    const calls = random() < 0.5 ? 1 : 2;
    for (let c = 0; c < calls; c++) {
      input.push({ type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "echo " + i }), call_id: "c" + i + "_" + c });
    }
    for (let c = 0; c < calls; c++) {
      input.push({ type: "function_call_output", call_id: "c" + i + "_" + c, output: "ok " + i + "_" + c });
    }
    if (random() < 0.15) input.push({ role: "user", content: [{ type: "input_text", text: "note " + i }] });
  }
  return input;
}

function chatFixture(seed, runs) {
  const random = lcg(seed);
  const messages = [{ role: "system", content: "sys" }, { role: "user", content: "task" }];
  for (let i = 0; i < runs; i++) {
    messages.push({
      role: "assistant",
      content: "answer " + i,
      tool_calls: [{ id: "c" + i, type: "function", function: { name: "exec_command", arguments: JSON.stringify({ cmd: "echo " + i }) } }],
    });
    messages.push({ role: "tool", tool_call_id: "c" + i, content: "ok " + i });
    if (random() < 0.15) messages.push({ role: "user", content: "note " + i });
  }
  return messages;
}

function anthropicFixture(seed, runs) {
  const random = lcg(seed);
  const messages = [{ role: "user", content: [{ type: "text", text: "task" }] }];
  for (let i = 0; i < runs; i++) {
    messages.push({
      role: "assistant",
      content: [
        { type: "text", text: "answer " + i },
        { type: "tool_use", id: "u" + i, name: "Bash", input: { command: "echo " + i } },
      ],
    });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "u" + i, content: "ok " + i }] });
    if (random() < 0.1) {
      messages.push({ role: "system", content: [{ type: "tool_addition", tools: [{ name: "Bash" }] }] });
    }
  }
  return messages;
}

test("randomized Responses histories always reduce below the limit", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const runs = 85 + Math.floor(lcg(seed)() * 60);
    const input = responsesFixture(seed, runs);
    const original = input.slice();
    const out = onProvider({ model: "m", input, store: false }, context("responses", { options: options({}) }));
    assert.ok(out, "seed " + seed);
    assert.deepEqual(input, original, "original mutated");
    assert.ok(countRuns("responses", out.input) < runs, "seed " + seed);
    assert.equal(validateResponses(out.input), true, "seed " + seed);
  }
});

test("randomized Chat histories always reduce below the limit", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const runs = 85 + Math.floor(lcg(seed + 100)() * 60);
    const messages = chatFixture(seed, runs);
    const original = messages.slice();
    const out = onProvider({ model: "m", messages }, context("chat", { options: options({}) }));
    assert.ok(out, "seed " + seed);
    assert.deepEqual(messages, original, "original mutated");
    assert.ok(countRuns("chat", out.messages) < runs, "seed " + seed);
    assert.equal(validateChat(out.messages), true, "seed " + seed);
  }
});

test("randomized Anthropic histories always reduce below the limit", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const runs = 85 + Math.floor(lcg(seed + 200)() * 60);
    const messages = anthropicFixture(seed, runs);
    const original = messages.slice();
    const out = onProvider({ model: "m", system: "sys", messages }, context("anthropic", { options: options({}) }));
    assert.ok(out, "seed " + seed);
    assert.deepEqual(messages, original, "original mutated");
    assert.ok(countRuns("anthropic", out.messages) < runs, "seed " + seed);
    assert.equal(validateAnthropic(out.messages), true, "seed " + seed);
  }
});
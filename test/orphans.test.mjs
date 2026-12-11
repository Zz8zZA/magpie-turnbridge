import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { validateResponses, validateChat } from "../src/validate.mjs";
import { responsesHistory, chatHistory, context, options } from "./helpers.mjs";

function responsesFold(runs, mutate) {
  const input = responsesHistory(runs);
  mutate(input);
  return onProvider({ model: "m", input }, context("responses", {
    options: options({ foldMode: "transcript" }),
  }));
}

function moveCallZeroOutputToEnd(input) {
  // index 3 is call_0's function_call_output; move it past the cut.
  const orphan = input.splice(3, 1)[0];
  input.push(orphan);
}

test("a late Responses tool output is rehomed next to its call", () => {
  const out = responsesFold(100, moveCallZeroOutputToEnd);
  assert.ok(out);
  assert.equal(validateResponses(out.input), true);
  assert.equal(out.input.some((item) => item.type === "function_call_output" && item.call_id === "call_0"), false);

  const text = out.input[1].content[0].text;
  const call = text.indexOf("[Tool call name=exec_command id=call_0]");
  const result = text.indexOf("[Tool result id=call_0] ok 0");
  assert.ok(call >= 0);
  assert.ok(result > call, "the result should follow its call in the transcript");
});

test("rehoming keeps the Responses transcript append-only across epochs", () => {
  const text = (runs) => {
    const out = responsesFold(runs, moveCallZeroOutputToEnd);
    assert.ok(out);
    return out.input[1].content[0].text;
  };
  assert.ok(text(140).startsWith(text(139)));
});

test("a late Chat tool message is rehomed next to its call", () => {
  const messages = chatHistory(100);
  const at = messages.findIndex((m) => m.role === "tool" && m.tool_call_id === "call_0");
  assert.ok(at > 0);
  const orphan = messages.splice(at, 1)[0];
  messages.push(orphan);

  const out = onProvider({ model: "m", messages }, context("chat", {
    options: options({ foldMode: "transcript" }),
  }));
  assert.ok(out);
  assert.equal(validateChat(out.messages), true);
  assert.equal(out.messages.some((m) => m.role === "tool" && m.tool_call_id === "call_0"), false);

  const folded = out.messages.find((m) => m.role === "user" && typeof m.content === "string" &&
    m.content.includes("<conversation-transcript>"));
  assert.ok(folded);
  const call = folded.content.indexOf("[Tool call name=exec_command id=call_0]");
  const result = folded.content.indexOf("[Tool result id=call_0] ok 0");
  assert.ok(call >= 0);
  assert.ok(result > call, "the result should follow its call in the transcript");
});

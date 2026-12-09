import assert from "node:assert/strict";
import test from "node:test";
import { countRuns, segmentTurns } from "../src/count.mjs";
import { responsesHistory, chatHistory, anthropicHistory } from "./helpers.mjs";

test("responses counts one run per contiguous model block", () => {
  assert.equal(countRuns("responses", responsesHistory(100)), 100);
  assert.equal(countRuns("responses", responsesHistory(99)), 99);

  const oneBlock = [];
  for (let i = 0; i < 300; i++) {
    oneBlock.push({ role: "assistant", content: [{ type: "output_text", text: "x" }] });
  }
  assert.equal(countRuns("responses", oneBlock), 1);

  const users = [];
  for (let i = 0; i < 101; i++) users.push({ role: "user", content: [{ type: "input_text", text: "x" }] });
  assert.equal(countRuns("responses", users), 0);
});

test("responses tool call and output pairs count as separate runs when separated", () => {
  const input = [
    { type: "function_call", call_id: "a", name: "t", arguments: "{}" },
    { type: "function_call", call_id: "b", name: "t", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: "ok" },
    { type: "function_call_output", call_id: "b", output: "ok" },
    { type: "function_call", call_id: "c", name: "t", arguments: "{}" },
  ];
  // a+b are one block, outputs break, c is a second block.
  assert.equal(countRuns("responses", input), 2);
  const { turns, firstModelIdx } = segmentTurns("responses", input);
  assert.equal(firstModelIdx, 0);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].afterToolsEnd, 3);
});

test("chat and anthropic count assistant blocks", () => {
  assert.equal(countRuns("chat", chatHistory(100)), 100);
  assert.equal(countRuns("anthropic", anthropicHistory(100)), 100);

  const assistants = [];
  for (let i = 0; i < 300; i++) assistants.push({ role: "assistant", content: "x" });
  assert.equal(countRuns("chat", assistants), 1);
  assert.equal(countRuns("anthropic", assistants), 1);
});

test("segmentTurns leaves the initial user prefix before the first model item", () => {
  const history = chatHistory(3);
  const { turns, firstModelIdx } = segmentTurns("chat", history);
  assert.equal(firstModelIdx, 2);
  assert.equal(turns.length, 3);
});
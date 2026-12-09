import assert from "node:assert/strict";
import test from "node:test";
import { isCompactionRequest } from "../src/compaction.mjs";
import { options } from "./helpers.mjs";

const opts = options({});

test("compaction is detected from the path", () => {
  const body = { input: [] };
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses/compact" }, opts), true);
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses" }, opts), false);
});

test("compaction is detected from flat and nested metadata", () => {
  const body = { input: [], client_metadata: { request_kind: "compaction" } };
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses" }, opts), true);

  const nested = {
    input: [],
    metadata: { "x-codex-turn-metadata": JSON.stringify({ request_kind: "compaction" }) },
  };
  assert.equal(isCompactionRequest("responses", nested, { path: "/v1/responses" }, opts), true);

  const objectMeta = { input: [], metadata: { compaction: { at: 1 } } };
  assert.equal(isCompactionRequest("responses", objectMeta, { path: "/v1/responses" }, opts), true);
});

test("only the last user prompt is checked against compaction prompts", () => {
  const oldPrompt = "You are performing a CONTEXT CHECKPOINT COMPACTION.";
  const body = {
    input: [
      { role: "user", content: [{ type: "input_text", text: oldPrompt }] },
      { role: "assistant", content: [{ type: "output_text", text: "done" }] },
      { role: "user", content: [{ type: "input_text", text: "normal follow-up" }] },
    ],
  };
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses" }, opts), false);

  const last = {
    input: [
      { role: "assistant", content: [{ type: "output_text", text: "done" }] },
      { role: "user", content: [{ type: "input_text", text: "  " + oldPrompt + " More text" }] },
    ],
  };
  assert.equal(isCompactionRequest("responses", last, { path: "/v1/responses" }, opts), true);
});

test("chat and anthropic compaction prompts are detected", () => {
  const chat = {
    messages: [
      { role: "user", content: "task" },
      { role: "assistant", content: "done" },
      { role: "user", content: "Your task is to create a detailed summary of the conversation so far, then continue." },
    ],
  };
  assert.equal(isCompactionRequest("chat", chat, { path: "/v1/chat/completions" }, opts), true);

  const anthropic = {
    system: "sys",
    messages: [
      { role: "user", content: [{ type: "text", text: "task" }] },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
      { role: "user", content: [{ type: "text", text: "You are performing a CONTEXT CHECKPOINT COMPACTION." }] },
    ],
  };
  assert.equal(isCompactionRequest("anthropic", anthropic, { path: "/v1/messages" }, opts), true);
});

test("the switch can turn compaction detection off", () => {
  const body = { input: [], client_metadata: { request_kind: "compaction" } };
  const off = options({ skipCompactionRequests: false });
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses" }, off), false);
});

test("compaction is detected from a host-owned ctx.kind", () => {
  const body = { input: [] };
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses", kind: "compact" }, opts), true);
  assert.equal(isCompactionRequest("responses", body, { path: "/v1/responses", kind: "compaction" }, opts), true);
});

test("compaction is detected from a phrase in the system prompt / instructions", () => {
  const anthropic = {
    system: "Please produce a detailed summary of the conversation so far.",
    messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
  };
  assert.equal(isCompactionRequest("anthropic", anthropic, { path: "/v1/messages" }, opts), true);

  const chat = {
    messages: [
      { role: "system", content: "Your task is to create a detailed summary of the conversation so far." },
      { role: "user", content: "go" },
    ],
  };
  assert.equal(isCompactionRequest("chat", chat, { path: "/v1/chat/completions" }, opts), true);

  const responses = {
    instructions: "Summarize the conversation so far, keeping code details.",
    input: [{ role: "user", content: [{ type: "input_text", text: "go" }] }],
  };
  assert.equal(isCompactionRequest("responses", responses, { path: "/v1/responses" }, opts), true);
});

test("a compaction phrase embedded in the last user message is detected", () => {
  const chat = {
    messages: [{
      role: "user",
      content: "Before we continue, create a detailed summary of the conversation so far, then keep working.",
    }],
  };
  assert.equal(isCompactionRequest("chat", chat, { path: "/v1/chat/completions" }, opts), true);
});

test("ordinary conversation is not mistaken for compaction", () => {
  const body = {
    messages: [
      { role: "system", content: "You are a coding assistant." },
      { role: "user", content: "fix the login timeout bug" },
    ],
  };
  assert.equal(isCompactionRequest("chat", body, { path: "/v1/chat/completions" }, opts), false);
});
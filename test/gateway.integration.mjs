// End-to-end check of the installed middleware in a disposable, portable
// Magpie. Every provider points at the local fixture below; no credentials or
// user configuration are read or written.
//
// Run with: npm run test:gateway
// Skipped when a Magpie binary cannot be found.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { countRuns } from "../src/count.mjs";

const pluginDir = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const model = "fixture";
const message = "当前会话模型已回复 100 轮，达到上限。";

function findBinary() {
  if (process.env.MAGPIE_TEST_BINARY) return process.env.MAGPIE_TEST_BINARY;
  const lookup = spawnSync(process.platform === "win32" ? "where.exe" : "which", ["magpie"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (lookup.status !== 0) return "";
  const lines = (lookup.stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    if (process.platform !== "win32") return line;
    if (/\.exe$/i.test(line)) return line;
    const exe = line.replace(/\.(com|cmd|bat)$/i, ".exe");
    if (exe !== line) {
      try {
        if (existsSync(exe)) return exe;
      } catch { /* ignore */ }
    }
  }
  return lines[0] || "";
}

// The plugin's page service runs on Bun. Reuse a Bun already on this machine
// (through MAGPIE_BUN) so an isolated profile never has to download one.
function findBun() {
  if (process.env.MAGPIE_TEST_BUN) return process.env.MAGPIE_TEST_BUN;
  const roots = [
    path.join(os.homedir(), ".cache", "magpie", "bun"),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "magpie", "bun") : "",
  ];
  for (const root of roots) {
    if (!root) continue;
    let names = [];
    try { names = readdirSync(root); } catch { continue; }
    for (const name of names.sort().reverse()) {
      for (const exe of ["magpie-bun.exe", "bun.exe", "bun"]) {
        const candidate = path.join(root, name, exe);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return "";
}

function run(binary, args, env, cwd, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env,
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Magpie CLI timed out: " + args.slice(0, 3).join(" ")));
    }, timeoutMs);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error("Magpie CLI exited " + code + ": " + args.slice(0, 3).join(" ") + "\n" + output.slice(-4000)));
      else resolve(output);
    });
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + server.address().port));
  });
}

function responsesBody(requestModel) {
  return {
    id: "resp_fixture",
    object: "response",
    created_at: 1,
    status: "completed",
    model: requestModel || model,
    error: null,
    output: [{
      id: "msg_fixture",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "ok", annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  };
}

function chatBody(requestModel) {
  return {
    id: "chatcmpl_fixture",
    object: "chat.completion",
    created: 1,
    model: requestModel || model,
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  };
}

function anthropicBody(requestModel) {
  return {
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    model: requestModel || model,
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 2 },
  };
}

function errorBody() {
  return { error: { type: "invalid_request_error", code: "session_turn_limit_exceeded", message, param: null } };
}

function buildResponsesInput(turns) {
  const input = [{ role: "user", content: [{ type: "input_text", text: "Initial task" }] }];
  for (let i = 0; i < turns; i++) {
    input.push({ role: "assistant", content: [{ type: "output_text", text: "step " + i }] });
    input.push({
      type: "function_call",
      name: "exec_command",
      arguments: JSON.stringify({ cmd: "echo " + i }),
      call_id: "call_" + i,
    });
    input.push({ type: "function_call_output", call_id: "call_" + i, output: "ok " + i });
  }
  input.push({ role: "user", content: [{ type: "input_text", text: "Continue the task" }] });
  return input;
}

function buildChatMessages(turns) {
  const messages = [
    { role: "system", content: "You are a fixture assistant." },
    { role: "user", content: "Initial task" },
  ];
  for (let i = 0; i < turns; i++) {
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_" + i, type: "function", function: { name: "exec_command", arguments: JSON.stringify({ cmd: "echo " + i }) } }],
    });
    messages.push({ role: "tool", tool_call_id: "call_" + i, content: "ok " + i });
  }
  messages.push({ role: "user", content: "Continue the task" });
  return messages;
}

function buildAnthropicMessages(turns) {
  const messages = [{ role: "user", content: [{ type: "text", text: "Initial task" }] }];
  for (let i = 0; i < turns; i++) {
    messages.push({
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_" + i, name: "exec_command", input: { cmd: "echo " + i } }],
    });
    messages.push({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_" + i, content: "ok " + i }],
    });
  }
  messages.push({ role: "user", content: [{ type: "text", text: "Continue the task" }] });
  if (turns > 0) {
    // Anthropic requires strict user/assistant alternation, so the next user
    // text shares the message that carries the last tool_result.
    messages.pop();
    const last = messages[messages.length - 1];
    last.content = last.content.concat([{ type: "text", text: "Continue the task" }]);
  }
  return messages;
}

function protocolOf(pathname) {
  if (pathname.endsWith("/chat/completions")) return "chat";
  if (pathname.endsWith("/messages")) return "anthropic";
  return "responses";
}

function foldRecordsIn(output) {
  const marker = "[magpie-turn-fold] ";
  const records = [];
  for (const line of output.split(/\r?\n/)) {
    const at = line.indexOf(marker);
    if (at < 0) continue;
    const body = line.slice(at + marker.length).trim();
    if (!body.startsWith("{")) continue;
    try {
      records.push(JSON.parse(body));
    } catch { /* not a record */ }
  }
  return records;
}

test("installed Magpie folds every supported protocol before the 100-run fixture rejects", { timeout: 180_000 }, async (t) => {
  const installedBinary = findBinary();
  if (!installedBinary) {
    t.skip("no Magpie binary found; set MAGPIE_TEST_BINARY");
    return;
  }
  try {
    await access(installedBinary);
  } catch {
    t.skip("Magpie binary is not readable: " + installedBinary);
    return;
  }

  const temporaryParent = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temporaryParent, "magpie-turn-fold-test-"));
  const portable = path.join(directory, "portable");
  const profile = path.join(directory, "profile");
  await mkdir(path.join(portable, "data"), { recursive: true });
  await mkdir(profile, { recursive: true });
  const binary = path.join(portable, process.platform === "win32" ? "magpie.exe" : "magpie");
  await copyFile(installedBinary, binary);
  await writeFile(path.join(portable, ".portable"), "");

  const calls = [];
  const upstream = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url && req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model", owned_by: "fixture" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", code: "fixture_bad_json", message: "bad json" } }));
      return;
    }
    const protocol = protocolOf(req.url || "");
    const history = protocol === "responses" ? body.input : body.messages;
    const runs = countRuns(protocol, history);
    calls.push({ path: req.url, protocol, runs, body });
    if (runs >= 100) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify(errorBody()));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const reply = protocol === "chat" ? chatBody(body.model)
      : protocol === "anthropic" ? anthropicBody(body.model) : responsesBody(body.model);
    res.end(JSON.stringify(reply));
  });

  let gateway;
  let gatewayOutput = "";
  t.after(async () => {
    if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
      const closed = once(gateway, "close");
      gateway.kill();
      await Promise.race([closed, delay(5000)]);
    }
    upstream.closeAllConnections();
    if (upstream.listening) await new Promise((resolve) => upstream.close(resolve));
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved).toLowerCase(), temporaryParent.toLowerCase());
    assert.ok(path.basename(resolved).startsWith("magpie-turn-fold-test-"));
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const upstreamOrigin = await listen(upstream);
  const reservation = http.createServer();
  const gatewayOrigin = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("MAGPIE_")));
  Object.assign(env, {
    USERPROFILE: profile,
    APPDATA: path.join(profile, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(profile, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(profile, ".config"),
    XDG_CACHE_HOME: path.join(profile, ".cache"),
    XDG_STATE_HOME: path.join(profile, ".state"),
    MAGPIE_NO_ACCOUNTS: "1",
    MAGPIE_TEST_SANDBOX: profile,
    MAGPIE_ADDR: gatewayOrigin.slice("http://".length),
  });
  const bun = findBun();
  if (bun) env.MAGPIE_BUN = bun;
  const cli = (...args) => run(binary, args, env, portable);

  const pluginInstallOutput = await cli("plugin", "add", pluginDir);
  const pluginListingAfterInstall = await cli("plugin", "list", "--json");
  const installedPluginState = JSON.parse(pluginListingAfterInstall);
  assert.ok((installedPluginState.plugins || []).some((entry) => path.resolve(entry.spec) === pluginDir),
    "local plugin install was not registered:\\n" + pluginInstallOutput + "\\n" + pluginListingAfterInstall);
  await cli("provider", "add", "example-responses", "id=example-responses", "responses=" + upstreamOrigin + "/v1",
    "key=fixture-local-only", "models=" + model, "list=off", "errors=pass", "patience=off",
    "socket=off", "codex=as-sent");
  await cli("provider", "add", "example-relay", "id=example-relay", "url=" + upstreamOrigin + "/v1",
    "key=fixture-local-only-chat", "models=" + model, "list=off", "errors=pass", "patience=off",
    "socket=off");
  await cli("provider", "add", "example-anthropic", "id=example-anthropic", "anthropic=" + upstreamOrigin,
    "key=fixture-local-only-anthropic", "models=" + model, "list=off", "errors=pass", "patience=off",
    "socket=off");
  await cli("provider", "add", "example-multi", "id=example-multi", "responses=" + upstreamOrigin + "/v1",
    "key=fixture-local-only-example-multi", "models=" + model, "list=off", "errors=pass", "patience=off",
    "socket=off");
  await cli("provider", "add", "other", "id=other", "responses=" + upstreamOrigin + "/v1",
    "key=fixture-local-only-other", "models=" + model, "list=off", "errors=pass", "patience=off",
    "socket=off", "codex=as-sent");

  // Give the plugin's local records service a free port and a sample log, so an
  // isolated `serve` can never collide with a real Magpie using the default 3479.
  const webReservation = http.createServer();
  const webOrigin = await listen(webReservation);
  await new Promise((resolve) => webReservation.close(resolve));
  env.MAGPIE_WEB_KEY = "fixture-private-web-key-only";
  const recordReservation = http.createServer();
  const recordOrigin = await listen(recordReservation);
  const recordPort = Number(new URL(recordOrigin).port);
  await new Promise((resolve) => recordReservation.close(resolve));
  const recordLog = path.join(directory, "record-sample.log");
  await writeFile(recordLog, [
    '2026/12/08 10:00:01 plugin: [magpie-turn-fold] {"event":"fold","protocol":"responses","provider":"example-responses","mode":"digest","before":100,"after":45,"epoch":1,"cut":55}',
  ].join("\n"));
  await cli("plugin", "options", pluginDir, JSON.stringify({
    recordPort,
    recordLog,
    modeConfigs: {
      digest: { enabled: true, matchAll: false,
        providers: ["example-responses", "example-relay", "example-anthropic", "example-multi"],
        origins: [], models: [], maxRuns: 85, keepRecentRuns: 30 },
      transcript: { enabled: false, providers: [], origins: [], models: [], maxRuns: 85, keepRecentRuns: 30 },
      handoff: { enabled: false, providers: [], origins: [], models: [], maxRuns: 85, handoffKeepRuns: 12 },
      warn: { enabled: false, providers: [], origins: [], models: [], maxRuns: 85 },
    },
  }));

  gateway = spawn(binary, ["serve", "--web=" + new URL(webOrigin).host], { env, cwd: portable, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  gateway.stdout.on("data", (chunk) => { gatewayOutput = (gatewayOutput + chunk).slice(-20000); });
  gateway.stderr.on("data", (chunk) => { gatewayOutput = (gatewayOutput + chunk).slice(-20000); });
  gateway.on("error", (error) => { gatewayOutput += "\n" + error.message; });

  let ready = false;
  for (let i = 0; i < 120; i++) {
    assert.equal(gateway.exitCode, null, "isolated Magpie exited before becoming ready:\n" + gatewayOutput);
    try {
      const health = await fetch(gatewayOrigin + "/v1/models", { signal: AbortSignal.timeout(1000) });
      if (health.ok) { ready = true; break; }
    } catch { /* not ready yet */ }
    await delay(200);
  }
  assert.ok(ready, "isolated Magpie did not become ready:\n" + gatewayOutput);

  async function send(pathname, body, headers) {
    const before = calls.length;
    const response = await fetch(gatewayOrigin + pathname, {
      method: "POST",
      headers: Object.assign({ "content-type": "application/json" }, headers || {}),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    assert.equal(calls.length, before + 1, "fixture must be reached exactly once: " + text + "\n" + gatewayOutput);
    return { response, text, received: calls[calls.length - 1] };
  }

  async function request(provider, turns, extra) {
    return send("/v1/responses", Object.assign({
      model: provider + "/" + model,
      input: buildResponsesInput(turns),
      store: false,
      stream: false,
      max_output_tokens: 32,
    }, extra || {}), { "user-agent": "codex_cli_rs/0.99.0" });
  }

  async function chatRequest(provider, turns) {
    return send("/v1/chat/completions", {
      model: provider + "/" + model,
      messages: buildChatMessages(turns),
      stream: false,
      max_tokens: 32,
    }, { "user-agent": "opencode/1.0" });
  }

  async function anthropicRequest(provider, turns) {
    return send("/v1/messages", {
      model: provider + "/" + model,
      max_tokens: 64,
      messages: buildAnthropicMessages(turns),
    }, { "user-agent": "claude-cli/2.0", "anthropic-version": "2023-06-01", "x-api-key": "fixture" });
  }

  function sawFolded(protocolName, body) {
    const history = protocolName === "responses" ? body.input : body.messages;
    const texts = [];
    for (const item of history || []) {
      if (typeof item.content === "string") texts.push(item.content);
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part && typeof part.text === "string") texts.push(part.text);
          if (part && typeof part.content === "string") texts.push(part.content);
        }
      }
    }
    return texts.some((text) => text.includes("<magpie-turn-fold "));
  }

  await t.test("below the configured threshold the request is untouched", async () => {
    const { response, received } = await request("example-responses", 84);
    assert.equal(response.status, 200);
    assert.equal(received.runs, 84);
    assert.equal(sawFolded("responses", received.body), false);
  });

  await t.test("the configured threshold folds before the upstream limit", async () => {
    const { response, received } = await request("example-responses", 85);
    assert.equal(response.status, 200);
    assert.ok(received.runs < 85, "upstream saw " + received.runs + " runs");
  });

  await t.test("99 runs are folded and still accepted upstream", async () => {
    const { response, received } = await request("example-responses", 99);
    assert.equal(response.status, 200);
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
  });

  await t.test("100 runs are folded before the upstream sees them", async () => {
    const { response, received } = await request("example-responses", 100);
    assert.equal(response.status, 200);
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
    assert.ok(sawFolded("responses", received.body), "folded checkpoint not found upstream");
  });

  await t.test("Chat Completions below the threshold is untouched", async () => {
    const { response, received } = await chatRequest("example-relay", 84);
    assert.equal(response.status, 200);
    assert.equal(received.protocol, "chat");
    assert.equal(received.runs, 84);
  });

  await t.test("Chat Completions at the upstream limit is folded", async () => {
    const { response, received } = await chatRequest("example-relay", 100);
    assert.equal(response.status, 200);
    assert.equal(received.protocol, "chat");
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
    assert.ok(sawFolded("chat", received.body), "folded checkpoint not found upstream");
  });

  await t.test("Anthropic Messages below the threshold is untouched", async () => {
    const { response, received } = await anthropicRequest("example-anthropic", 84);
    assert.equal(response.status, 200);
    assert.equal(received.protocol, "anthropic");
    assert.equal(received.runs, 84);
  });

  await t.test("Anthropic Messages at the upstream limit is folded", async () => {
    const { response, text, received } = await anthropicRequest("example-anthropic", 100);
    assert.equal(response.status, 200, text + "\n" + gatewayOutput);
    assert.equal(received.protocol, "anthropic");
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
    assert.ok(sawFolded("anthropic", received.body), "folded checkpoint not found upstream");
  });

  await t.test("multi-provider Responses history is folded at 100 runs", async () => {
    const { response, text, received } = await request("example-multi", 100);
    assert.equal(response.status, 200, text + "\n" + gatewayOutput);
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
    assert.ok(sawFolded("responses", received.body));
  });

  await t.test("Claude Messages converted to multi-provider Responses are folded", async () => {
    const { response, text, received } = await anthropicRequest("example-multi", 100);
    assert.equal(received.protocol, "responses");
    assert.equal(response.status, 200, text + "\n" + gatewayOutput);
    assert.ok(received.runs < 100, "upstream saw " + received.runs + " runs");
    assert.ok(sawFolded("responses", received.body));
  });

  await t.test("a session already past 100 runs recovers", async () => {
    const { response, received } = await request("example-responses", 105);
    assert.equal(response.status, 200);
    assert.ok(received.runs < 100);
  });

  await t.test("an unrelated provider is untouched and still hits the limit", async () => {
    const { response, text, received } = await request("other", 100);
    assert.equal(response.status, 400);
    assert.equal(received.runs, 100);
    assert.match(text, /session_turn_limit_exceeded/);
  });

  await t.test("a compaction request passes through", async () => {
    const { response, received } = await request("example-responses", 100, {
      client_metadata: { "x-codex-turn-metadata": JSON.stringify({ request_kind: "compaction" }) },
    });
    assert.equal(response.status, 400);
    assert.equal(received.runs, 100);
  });

  await t.test("fold records are written to the gateway log", () => {
    const records = foldRecordsIn(gatewayOutput).filter((record) => record.event === "fold");
    assert.ok(records.length >= 4, "fold records: " + records.length + "\n" + gatewayOutput);
    const responses = records.find((record) => record.protocol === "responses" && record.before === 100);
    assert.ok(responses, "no responses fold record");
    assert.equal(responses.provider, "example-responses");
    assert.equal(responses.mode, "digest");
    assert.ok(responses.after < 100);
    assert.ok(responses.epoch >= 1);
    assert.ok(responses.cut >= 1);
    assert.ok(records.some((record) => record.protocol === "chat" && record.after < 100));
    assert.ok(records.some((record) => record.protocol === "anthropic" && record.after < 100));
  });

  await t.test("the middleware loaded in the real engine without errors", async () => {
    const listing = await cli("plugin", "list", "--json");
    const state = JSON.parse(listing);
    assert.ok(Object.keys(state.middleware || {}).some((spec) => path.resolve(spec) === pluginDir));
    assert.match(listing, /"hooks"\s*:\s*\[\s*"onRequest"\s*,\s*"onProvider"\s*\]/);
    assert.doesNotMatch(listing, /"failures"\s*:\s*[1-9]/);
  });

  await t.test("the plugin's local records service starts and serves the fold log", async () => {
    const base = "http://127.0.0.1:" + recordPort + "/";
    let health = 0;
    for (let i = 0; i < 100; i++) {
      try {
        const response = await fetch(base + "health", { signal: AbortSignal.timeout(1000) });
        if (response.ok) { health = response.status; break; }
      } catch { /* the host may still be starting */ }
      await delay(100);
    }
    assert.equal(health, 200, "records service did not start under `magpie serve`:\n" + gatewayOutput);
    const page = await fetch(base + "records?last=20", { signal: AbortSignal.timeout(3000) });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /example-responses/);
    assert.match(html, /100 → 45/);
  });

  await t.test("Magpie web exposes the plugin's same-origin records service", async () => {
    const signedIn = await fetch(webOrigin + "/?k=" + env.MAGPIE_WEB_KEY, { redirect: "manual" });
    const cookie = signedIn.headers.getSetCookie().map((part) => part.split(";")[0]).join("; ");
    const response = await fetch(webOrigin + "/api/plugin-pages", { headers: { cookie } });
    const text = await response.text();
    assert.equal(response.status, 200, text + "\n" + gatewayOutput);
    const pages = JSON.parse(text);
    const page = pages.find((item) => item.name === "magpie-turn-fold");
    assert.ok(page, "plugin page not registered");
    assert.equal(page.service, "_magpie/service/");
    const base = new URL(page.service, new URL(page.url, webOrigin));
    const json = await fetch(new URL("records.json", base), { headers: { cookie } });
    assert.equal(json.status, 200, await json.clone().text());
    assert.equal((await json.json()).records[0].provider, "example-responses");
    const script = await fetch(new URL("records.js?cb=__fixture", base), { headers: { cookie } });
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.match(await script.text(), /try\{__fixture\([\s\S]*example-responses/);
    const html = await fetch(new URL(page.url, webOrigin), { headers: { cookie } });
    assert.equal(html.status, 200);
    const pageHtml = await html.text();
    assert.doesNotMatch(pageHtml, /records-data\.js|npm run folds|<details/);
  });
});
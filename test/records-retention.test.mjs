import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pruneLogFile, pruneLogText, retentionCutoff, shouldRemoveLine } from "../src/records-retention.mjs";
import host from "../turn-fold.host.mjs";

const DAY = 24 * 60 * 60 * 1000;

function stamp(at) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function foldLine(at, provider = "p", event = "fold") {
  return `${stamp(at)} middleware x [info]: [magpie-turn-fold] {"event":"${event}","provider":"${provider}","before":100,"after":45}`;
}

function unrelatedLine(at, text = "unrelated line") {
  return `${stamp(at)} middleware x [info]: ${text}`;
}

async function reservePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function controlToken(port) {
  const html = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
  const token = /window\.__TURN_FOLD_TOKEN__="([a-f0-9]{48})"/.exec(html)?.[1];
  assert.ok(token, "the records page carries a control token");
  return token;
}

function postJson(port, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1", port, path: "/records/prune", method: "POST",
      headers: { "content-type": "application/json", ...headers },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

test("pruneLogText removes only old marked records and keeps every other line", () => {
  const now = Date.now();
  const text = [
    foldLine(now - 40 * DAY, "old-record") + "\r\n",
    foldLine(now - 1 * DAY, "recent-record") + "\r\n",
    unrelatedLine(now - 40 * DAY, "unrelated but equally old") + "\r\n",
    `${stamp(now - 40 * DAY)} middleware x [info]: [magpie-turn-fold] chat example-relay 85 -> 30 runs (mode=digest)\r\n`,
    foldLine(now - 2 * DAY, "skipped-record", "skipped"),
  ].join("");
  const result = pruneLogText(text, { cutoffMs: retentionCutoff(30, now) });
  assert.equal(result.removed, 2);
  assert.ok(result.text.includes("recent-record"));
  assert.ok(result.text.includes("skipped-record"));
  assert.ok(result.text.includes("unrelated but equally old"));
  assert.ok(!result.text.includes("old-record"));
  assert.ok(!result.text.includes("example-relay 85 -> 30"));
  assert.ok(result.text.endsWith('"after":45}'), "a final line without a newline is preserved");
});

test("pruneLogText with all=true removes every record line but no other line", () => {
  const now = Date.now();
  const text = [
    foldLine(now - 1 * DAY) + "\n",
    foldLine(now - 40 * DAY, "p", "skipped") + "\n",
    unrelatedLine(now) + "\n",
  ].join("");
  const result = pruneLogText(text, { all: true });
  assert.equal(result.removed, 2);
  assert.equal(result.text, unrelatedLine(now) + "\n");
});

test("record lines without a parseable timestamp are kept", () => {
  const now = Date.now();
  const line = "no timestamp here [magpie-turn-fold] {\"event\":\"fold\"}\n";
  const result = pruneLogText(line, { cutoffMs: now });
  assert.equal(result.removed, 0);
  assert.equal(result.text, line);
  assert.equal(shouldRemoveLine(line, { cutoffMs: now }), false);
});

test("pruneLogFile rewrites the log in place and reports what it freed", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-retention-file-"));
  const log = path.join(directory, "app.log");
  const now = Date.now();
  const kept = unrelatedLine(now) + "\n" + foldLine(now - 2 * DAY, "recent") + "\n";
  await writeFile(log, foldLine(now - 45 * DAY, "old") + "\n" + kept);
  try {
    const before = await readFile(log, "utf8");
    const result = await pruneLogFile(log, { cutoffMs: retentionCutoff(30, now) });
    assert.equal(result.removed, 1);
    assert.ok(result.freed > 0);
    assert.equal(result.bytesBefore, Buffer.byteLength(before));
    const after = await readFile(log, "utf8");
    assert.equal(after, kept);
    assert.equal(result.bytesAfter, Buffer.byteLength(after));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pruneLogFile does not touch a log with nothing to remove", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-retention-noop-"));
  const log = path.join(directory, "app.log");
  const now = Date.now();
  const text = unrelatedLine(now) + "\n" + foldLine(now - 1 * DAY) + "\n";
  await writeFile(log, text);
  try {
    const result = await pruneLogFile(log, { cutoffMs: retentionCutoff(30, now) });
    assert.deepEqual({ removed: result.removed, freed: result.freed }, { removed: 0, freed: 0 });
    assert.equal(await readFile(log, "utf8"), text);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the service deletes old records on demand and keeps recent ones", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-retention-api-"));
  const log = path.join(directory, "app.log");
  const now = Date.now();
  const old = foldLine(now - 40 * DAY, "old-provider");
  const recent = foldLine(now - 1 * DAY, "recent-provider");
  const unrelated = unrelatedLine(now - 40 * DAY, "do not remove me");
  await writeFile(log, [old, recent, unrelated].join("\n") + "\n");
  try {
    // recordRetentionDays 0 disables automatic passes so the test controls the
    // only deletion that happens.
    await host.server(null, {
      recordPort: port,
      recordLog: log,
      recordCli: false,
      recordRetentionDays: 0,
      pluginsFile: path.join(directory, "plugins.json"),
    });
    const token = await controlToken(port);
    const auth = { "x-turn-fold-token": token };

    // The page token is required before the handler looks at the body at all.
    const untokened = await postJson(port, JSON.stringify({ all: true }));
    assert.equal(untokened.status, 403);
    const missing = await fetch(`http://127.0.0.1:${port}/records/prune`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: "{}",
    });
    assert.equal(missing.status, 400);

    // Deleting edits Magpie's log, so foreign page origins and simple
    // (non-JSON) posts must not reach the handler even with a leaked token.
    const foreign = await postJson(port, JSON.stringify({ all: true }), { origin: "https://evil.example", ...auth });
    assert.equal(foreign.status, 403);
    const simple = await postJson(port, JSON.stringify({ all: true }), { "content-type": "text/plain", ...auth });
    assert.equal(simple.status, 415);
    const sandboxed = await postJson(port, JSON.stringify({ all: true }), { origin: "null", ...auth });
    assert.equal(sandboxed.status, 200, "Magpie's opaque-origin sandbox may delete");
    assert.equal(JSON.parse(sandboxed.body).removed, 2);

    // Restore the log for the remaining assertions.
    await writeFile(log, [old, recent, unrelated].join("\n") + "\n");

    const pruned = await fetch(`http://127.0.0.1:${port}/records/prune`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ olderThanDays: 30 }),
    });
    assert.equal(pruned.status, 200);
    const result = await pruned.json();
    assert.equal(result.ok, true);
    assert.equal(result.removed, 1);
    assert.ok(result.freed > 0);

    const text = await readFile(log, "utf8");
    assert.ok(!text.includes("old-provider"));
    assert.ok(text.includes("recent-provider"));
    assert.ok(text.includes("do not remove me"));

    const records = await fetch(`http://127.0.0.1:${port}/records.json`).then((r) => r.json());
    assert.deepEqual(records.records.map((r) => r.provider), ["recent-provider"]);

    const cleared = await fetch(`http://127.0.0.1:${port}/records/prune`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ all: true }),
    }).then((r) => r.json());
    assert.equal(cleared.removed, 1);
    assert.equal(await readFile(log, "utf8"), unrelated + "\n");
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("automatic retention removes expired records when records are read", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-retention-auto-"));
  const log = path.join(directory, "app.log");
  const now = Date.now();
  await writeFile(log, [
    foldLine(now - 5 * DAY, "expired-provider"),
    foldLine(now - 1 * DAY, "kept-provider"),
    unrelatedLine(now - 5 * DAY, "still here"),
  ].join("\n") + "\n");
  try {
    await host.server(null, {
      recordPort: port,
      recordLog: log,
      recordCli: false,
      recordRetentionDays: 3,
      pluginsFile: path.join(directory, "plugins.json"),
    });
    const records = await fetch(`http://127.0.0.1:${port}/records.json`).then((r) => r.json());
    assert.deepEqual(records.records.map((r) => r.provider), ["kept-provider"]);
    const text = await readFile(log, "utf8");
    assert.ok(!text.includes("expired-provider"));
    assert.ok(text.includes("still here"));
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});
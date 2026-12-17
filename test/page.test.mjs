import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { renderRecordsPage } from "../src/records-page.mjs";
import host from "../turn-fold.host.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pageDir = path.join(root, "page");

function statusWithHost(port, pathname, host_) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: pathname, headers: { host: host_ } }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode));
    });
    request.once("error", reject);
    request.end();
  });
}

async function reservePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("the launcher loads Magpie's bridge before its own script", async () => {
  const html = await readFile(path.join(pageDir, "index.html"), "utf8");
  assert.ok(html.indexOf("_magpie/bridge.js") >= 0);
  assert.ok(html.indexOf("boot.js") > html.indexOf("_magpie/bridge.js"));
});

test("the package exposes a local service, one page, and no panels", async () => {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  assert.deepEqual(pkg.magpie.permissions, ["providers:list"]);
  assert.equal(pkg.magpie.page.file, "page/index.html");
  assert.equal(pkg.magpie.panels, undefined);
  assert.deepEqual(pkg.magpie.page.service, { port: 3479, option: "recordPort" });
  assert.equal(pkg.magpie.options.recordPort, 3479);
  assert.equal(pkg.magpie.options.recordRetentionDays, 30);
  assert.equal(pkg.magpie.options.recordRefreshSeconds, undefined);
  const hostSource = await readFile(path.join(root, "turn-fold.host.mjs"), "utf8");
  // The host writes settings to plugins.json, but must never bake record
  // snapshots to disk (records are read live from the Magpie log).
  assert.doesNotMatch(hostSource, /syncBakedRecords|dataTimer|bakeIntervalMs/);
});

test("the records page lists folds, skips, controls and a settings link", () => {
  const html = renderRecordsPage({
    records: [
      { time: "2026/12/08 10:00:01", event: "fold", protocol: "responses", provider: "example-responses", mode: "digest", before: 100, after: 45, epoch: 1, cut: 55 },
      { time: "2026/12/08 10:00:02", event: "skipped", provider: "<x>", reason: "invalid & alternation" },
    ],
    logPath: "C:\\logs\\app.log",
    now: "2026/12/08 10:01:00",
  });
  assert.match(html, /自动处理记录/);
  assert.match(html, /100 → 45/);
  assert.match(html, /skipped/);
  assert.match(html, /invalid &amp; alternation/);
  assert.match(html, /&lt;x&gt;/);
  assert.match(html, /href="settings"/);
  for (const id of ["f-hours", "f-provider", "f-event", "f-sort", "f-pagesize", "f-refresh", "f-seconds", "records-btn", "f-prune", "prune-btn", "retention-hint", "page-prev", "page-next"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /value="24" selected/);
  assert.match(html, /setTimeout/);
  assert.doesNotMatch(html, /history\.back|location\.assign|records-data/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script), "inline records script must parse");
});

test("the settings page is self-contained and talks only to config.json", async () => {
  const html = await readFile(path.join(pageDir, "settings.html"), "utf8");
  assert.match(html, /id="save-btn"/);
  assert.match(html, /id="enabled-toggle"/);
  for (const id of ["record-port", "record-retention-days", "max-transcript-tool-output", "max-transcript-tool-args", "transcript-truncate", "cache-key-affinity"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  const modeScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const id of ["digest", "transcript", "handoff", "warn"]) assert.ok(modeScript.includes(id));
  for (const key of ["max-runs", "keep-recent", "handoff-keep", "providers", "origins", "models"]) assert.ok(modeScript.includes(key));
  for (const id of ["rules-mode", "rules-list", "add-rule", "legacy-scope", "providers-input"]) assert.doesNotMatch(html, new RegExp('id="' + id + '"'));
  assert.match(html, /config\.json/);
  assert.match(html, /providers\.json/);
  assert.match(html, /href="records"/);
  assert.doesNotMatch(html, /_magpie\/bridge\.js|magpie\.options|wails\.localhost/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script), "inline settings script must parse");
});

test("the records payload cannot close its inline script", () => {
  const html = renderRecordsPage({ records: [{ provider: '</script><script>alert("x")</script>' }], now: "now" });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /\\u003c\/script>/);
  assert.equal((html.match(/<script>/g) || []).length, 1);
});

test("the local service serves records, the settings page and reads config", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-records-test-"));
  const log = path.join(directory, "app.log");
  await writeFile(log, [
    '2026/12/08 10:00:01 middleware x [info]: [magpie-turn-fold] {"event":"fold","protocol":"responses","provider":"example-responses","mode":"digest","before":100,"after":45,"epoch":1,"cut":55}',
  ].join("\n"));
  try {
    const started = await host.server(null, { recordPort: port, recordLog: log, recordCli: false, pluginsFile: path.join(directory, "plugins.json") });
    assert.deepEqual(started, {});
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);

    const page = await fetch(`http://127.0.0.1:${port}/records`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /example-responses/);
    assert.match(html, /100 → 45/);
    assert.match(html, /href="settings"/);

    const settings = await fetch(`http://127.0.0.1:${port}/settings`);
    assert.equal(settings.status, 200);
    const settingsHtml = await settings.text();
    assert.match(settingsHtml, /id="save-btn"/);
    const token = /window\.__TURN_FOLD_TOKEN__="([a-f0-9]{48})"/.exec(settingsHtml)?.[1];
    assert.ok(token, "the served settings page carries a control token");

    const providers = await fetch(`http://127.0.0.1:${port}/providers.json`).then((r) => r.json());
    assert.ok(Array.isArray(providers.providers));

    const config = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json());
    assert.equal(config.config.modeConfigs.digest.maxRuns, 85);
    assert.equal(config.config.recordPort, port);

    const refused = await fetch(`http://127.0.0.1:${port}/config.json`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ foldMode: "handoff" }),
    });
    assert.equal(refused.status, 403, "a config write needs the page token");

    const saved = await fetch(`http://127.0.0.1:${port}/config.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-turn-fold-token": token },
      body: JSON.stringify({ modeConfigs: {
        digest: { enabled: false },
        handoff: { enabled: true, maxRuns: 90, handoffKeepRuns: 20, providers: ["p1"], origins: [], models: [] },
      } }),
    }).then((r) => r.json());
    assert.equal(saved.config.modeConfigs.handoff.maxRuns, 90);
    assert.deepEqual(saved.config.modeConfigs.handoff.providers, ["p1"]);
    assert.equal(saved.config.foldMode, undefined);
    const reread = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json());
    assert.equal(reread.config.modeConfigs.handoff.maxRuns, 90);

    const jsonp = await fetch(`http://127.0.0.1:${port}/records.json?cb=cbFn`);
    assert.equal(jsonp.headers.get("access-control-allow-origin"), "*");
    const js = await jsonp.text();
    assert.match(js, /^try\{cbFn\(/);
    const plain = await fetch(`http://127.0.0.1:${port}/records.json`);
    assert.match(plain.headers.get("content-type"), /application\/json/);
    const data = await plain.json();
    assert.equal(data.records[0].provider, "example-responses");

    const invalid = await fetch(`http://127.0.0.1:${port}/records.js?cb=alert%281%29`);
    assert.equal(invalid.status, 400);
    assert.equal(await statusWithHost(port, "/records", "evil.test"), 403);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the local service retries while its port is briefly held", { timeout: 15_000 }, async () => {
  const blocker = http.createServer();
  blocker.listen(0, "127.0.0.1");
  await new Promise((resolve) => blocker.once("listening", resolve));
  const port = blocker.address().port;

  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-records-retry-"));
  const log = path.join(directory, "app.log");
  await writeFile(log, "");
  setTimeout(() => blocker.close(), 600);
  try {
    const started = await host.server(null, { recordPort: port, recordLog: log, recordCli: false, pluginsFile: path.join(directory, "plugins.json") });
    assert.deepEqual(started, {});
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("new log records appear without rewriting snapshots or restarting the service", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-records-live-"));
  const log = path.join(directory, "app.log");
  await writeFile(log, "");
  try {
    await host.server(null, { recordPort: port, recordLog: log, recordCli: false, pluginsFile: path.join(directory, "plugins.json") });
    const before = await fetch(`http://127.0.0.1:${port}/records.json`).then((r) => r.json());
    assert.deepEqual(before.records, []);
    await writeFile(log, '2026/12/08 10:00:01 middleware x [info]: [magpie-turn-fold] {"event":"fold","provider":"live-provider","before":100,"after":45}');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const after = await fetch(`http://127.0.0.1:${port}/records.json`).then((r) => r.json());
    assert.equal(after.records[0].provider, "live-provider");
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the folds helper reads structured and legacy records", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-folds-test-"));
  try {
    const file = path.join(directory, "app.log");
    await writeFile(file, [
      '2026/12/08 10:00:01 middleware x [info]: [magpie-turn-fold] {"event":"fold","protocol":"responses","provider":"example-responses","mode":"digest","before":100,"after":45,"epoch":1,"cut":55}',
      '2026/12/08 10:00:02 middleware x [info]: [magpie-turn-fold] {"event":"skipped","provider":"example-responses","reason":"invalid alternation"}',
      "2026/12/08 10:00:03 middleware x [info]: [magpie-turn-fold] chat example-relay 85 -> 30 runs (mode=digest)",
      "2026/12/08 10:00:04 unrelated line",
    ].join("\n"));
    const run = spawnSync(process.execPath, [path.join(root, "scripts", "folds.mjs"), "--path", file, "--json"], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const records = JSON.parse(run.stdout);
    assert.equal(records.length, 3);
    assert.equal(records[0].protocol, "responses");
    assert.equal(records[0].before, 100);
    assert.equal(records[0].after, 45);
    assert.equal(records[1].event, "skipped");
    assert.equal(records[2].protocol, "chat");
    assert.equal(records[2].mode, "digest");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

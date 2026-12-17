import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import host from "../turn-fold.host.mjs";

async function reservePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function controlToken(port) {
  const html = await fetch(`http://127.0.0.1:${port}/settings`).then((r) => r.text());
  const token = /window\.__TURN_FOLD_TOKEN__="([a-f0-9]{48})"/.exec(html)?.[1];
  assert.ok(token, "the settings page carries a control token");
  return token;
}

test("saving writes this plugin's options into plugins.json", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-save-test-"));
  const log = path.join(directory, "app.log");
  const plugins = path.join(directory, "plugins.json");
  await writeFile(log, "");
  await writeFile(plugins, JSON.stringify({
    plugins: [
      { spec: "/example/plugins/magpie-turn-fold", options: { maxRuns: 85, foldMode: "digest", enabled: true } },
      { spec: "some-other-plugin", options: { foo: 1 } },
    ],
  }, null, 2));
  try {
    await host.server(null, { recordPort: port, recordLog: log, pluginsFile: plugins });
    const token = await controlToken(port);

    const before = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json());
    assert.equal(before.config.maxRuns, 85);
    assert.equal(before.config.foldMode, "digest");

    const saved = await fetch(`http://127.0.0.1:${port}/config.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-turn-fold-token": token },
      body: JSON.stringify({ foldMode: "warn", maxRuns: 70, keepRecentRuns: 20, providers: ["example-responses"], origins: [] }),
    }).then((r) => r.json());
    assert.equal(saved.config.foldMode, "warn");
    assert.equal(saved.config.maxRuns, 70);
    assert.equal(saved.persisted, true);

    // The write must land in plugins.json and leave other plugins untouched.
    const file = JSON.parse(await readFile(plugins, "utf8"));
    const entry = file.plugins.find((p) => /magpie-turn-fold/.test(p.spec));
    assert.equal(entry.options.maxRuns, 70);
    assert.equal(entry.options.foldMode, "warn");
    assert.deepEqual(entry.options.providers, ["example-responses"]);
    assert.equal(entry.options.enabled, true, "unspecified options are preserved");
    assert.equal(file.plugins.find((p) => p.spec === "some-other-plugin").options.foo, 1);

    // Reading back reflects the saved values (ctx.options reads the same file).
    const reread = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json());
    assert.equal(reread.config.maxRuns, 70);
    assert.equal(reread.config.foldMode, "warn");

    // Rule-only edits must persist, retain order and preserve null versus [].
    const rules = [
      { name: "转写", enabled: true, foldMode: "transcript", matchAll: false,
        providers: ["example-relay"], origins: [], models: ["gpt-a"] },
      { name: "提醒", enabled: false, foldMode: "warn", matchAll: true,
        providers: [], origins: [], models: [] },
    ];
    for (const value of [rules, [], null]) {
      const response = await fetch(`http://127.0.0.1:${port}/config.json`, {
        method: "POST", headers: { "content-type": "application/json", "x-turn-fold-token": token },
        body: JSON.stringify({ ...reread.config, rules: value }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).config.rules, value);
      const disk = JSON.parse(await readFile(plugins, "utf8"));
      assert.deepEqual(disk.plugins.find((p) => /magpie-turn-fold/.test(p.spec)).options.rules, value);
      const loaded = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json());
      assert.deepEqual(loaded.config.rules, value);
    }
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the control token survives a host restart so an open page can save again", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-token-restart-"));
  const plugins = path.join(directory, "plugins.json");
  await writeFile(plugins, JSON.stringify({ plugins: [
    { spec: "/example/plugins/magpie-turn-fold", options: { maxRuns: 85, foldMode: "digest", enabled: true } },
  ] }));
  let port = await reservePort();
  try {
    await host.server(null, { recordPort: port, pluginsFile: plugins });
    const first = await controlToken(port);
    host.close();

    port = await reservePort();
    await host.server(null, { recordPort: port, pluginsFile: plugins });
    const second = await controlToken(port);
    assert.equal(second, first, "the persisted token is reused after a restart");

    // The token from before the restart still authorizes the new host.
    const saved = await fetch(`http://127.0.0.1:${port}/config.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-turn-fold-token": first },
      body: JSON.stringify({ maxRuns: 76 }),
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).persisted, true);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("first save recognizes the TurnBridge GitHub spec without existing options", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-turnbridge-save-"));
  const plugins = path.join(directory, "plugins.json");
  const spec = "github:Zz8zZA/magpie-turnbridge";
  await writeFile(plugins, JSON.stringify({ plugins: [
    { spec: "some-other-plugin", options: { maxRuns: 42 } },
    { spec },
  ] }));
  try {
    await host.server(null, { recordPort: port, pluginsFile: plugins });
    const token = await controlToken(port);
    const response = await fetch(`http://127.0.0.1:${port}/config.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-turn-fold-token": token },
      body: JSON.stringify({ foldMode: "warn", maxRuns: 75 }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).persisted, true);
    const file = JSON.parse(await readFile(plugins, "utf8"));
    assert.equal(file.plugins.find((entry) => entry.spec === spec).options.maxRuns, 75);
    assert.equal(file.plugins.find((entry) => entry.spec === spec).options.foldMode, "warn");
    assert.equal(file.plugins[0].options.maxRuns, 42, "do not write another plugin's options");
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

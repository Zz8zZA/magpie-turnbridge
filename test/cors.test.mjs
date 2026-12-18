import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

// Node http.request lets us set Origin/Preflight headers verbatim, which fetch
// may treat as forbidden.
function request(port, { method = "GET", path: p = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

// Magpie renders plugin service pages inside a sandboxed frame whose origin is
// opaque ("null"). Under the old `connect-src 'self'`, every fetch to the
// loopback service was silently blocked there, so settings could not load or
// save. These assertions pin the transport that makes the page work.
test("settings page is reachable from a null-origin sandbox (CSP + CORS + preflight)", async () => {
  const port = await reservePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), "magpie-cors-test-"));
  const log = path.join(directory, "app.log");
  const plugins = path.join(directory, "plugins.json");
  await writeFile(log, "");
  await writeFile(plugins, JSON.stringify({ plugins: [
    { spec: "/example/plugins/magpie-turn-fold", options: { maxRuns: 85, foldMode: "digest", enabled: true } },
  ] }, null, 2));
  try {
    await host.server(null, { recordPort: port, recordLog: log, pluginsFile: plugins });
    const origin = `http://127.0.0.1:${port}`;

    // 1) The served HTML must allow the explicit loopback origin in connect-src
    //    (naming the origin, not just 'self', is what reaches an opaque frame).
    const page = await request(port, { path: "/settings" });
    assert.equal(page.status, 200);
    const token = /window\.__TURN_FOLD_TOKEN__="([a-f0-9]{48})"/.exec(page.body)?.[1];
    assert.ok(token, "the settings page carries a control token");
    const csp = page.headers["content-security-policy"] || "";
    const connect = /connect-src([^;]*)/.exec(csp)?.[1] || "";
    assert.match(connect, new RegExp(`http://127\\.0\\.0\\.1:${port}`), "connect-src lists loopback origin");
    assert.match(connect, new RegExp(`http://localhost:${port}`), "connect-src lists localhost origin");
    const script = /script-src([^;]*)/.exec(csp)?.[1] || "";
    assert.match(script, new RegExp(`http://127\\.0\\.0\\.1:${port}`), "script-src lists loopback origin");
    assert.doesNotMatch(csp, /frame-ancestors/i, "avoid Linux Magpie's wildcard frame policy rejection");

    // 2) A JSON POST preflight must be answered for the null origin with POST
    //    and content-type allowed, or the browser never sends the real request.
    const pre = await request(port, {
      method: "OPTIONS",
      path: "/config.json",
      headers: {
        Origin: "null",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers["access-control-allow-origin"], "null");
    assert.match(pre.headers["access-control-allow-methods"] || "", /POST/);
    assert.match(pre.headers["access-control-allow-headers"] || "", /content-type/i);
    assert.match(pre.headers["access-control-allow-headers"] || "", /x-turn-fold-token/i);

    // 3) The actual cross-origin read/write responses must be readable (ACAO).
    const got = await request(port, { path: "/config.json", headers: { Origin: "null" } });
    assert.equal(got.status, 200);
    assert.ok(got.headers["access-control-allow-origin"], "GET carries ACAO");

    // A write from a page that never received the token is refused.
    const unauthenticated = await request(port, {
      method: "POST",
      path: "/config.json",
      headers: { Origin: "null", "content-type": "application/json" },
      body: JSON.stringify({ maxRuns: 72 }),
    });
    assert.equal(unauthenticated.status, 403);

    const posted = await request(port, {
      method: "POST",
      path: "/config.json",
      headers: { Origin: "null", "content-type": "application/json", "x-turn-fold-token": token },
      body: JSON.stringify({ maxRuns: 72 }),
    });
    assert.equal(posted.status, 200);
    assert.ok(posted.headers["access-control-allow-origin"], "POST carries ACAO");
    assert.equal(JSON.parse(posted.body).persisted, true);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

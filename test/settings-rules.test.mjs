import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile(new URL("../page/settings.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test("settings expose four fixed mode cards without legacy or manual rule management", () => {
  for (const mode of ["digest", "transcript", "handoff", "warn"]) {
    assert.ok(html.includes('id="mode-' + mode + '"') || script.includes('"' + mode + '"'));
  }
  for (const legacy of ["rules-mode", "rules-panel", "rules-list", "add-rule", "legacy-scope", "providers-input"]) {
    assert.doesNotMatch(html, new RegExp('id="' + legacy + '"'));
  }
  assert.match(script, /knownProviders/);
  assert.match(script, /draft\.providers/);
  assert.match(script, /modeConfigs/);
  assert.doesNotMatch(script, /innerHTML|https?:\/\//);
});

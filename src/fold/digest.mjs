import { cleanInlineText, oneLine, safeJsonParse, isObject } from "../shared.mjs";
import { argsText, buildToolOutputMap } from "../events.mjs";

export const DIGEST_PROFILE = {
  user: 1200,
  assistant: 700,
  reasoning: 350,
  toolArgs: 400,
  toolOutput: 300,
  command: 160,
  files: 80,
  subagents: 12,
  checkpoints: 16,
  commands: 25,
  tools: 25,
  maxChars: 18000,
};

export const HANDOFF_PROFILE = {
  user: 900,
  assistant: 600,
  reasoning: 250,
  toolArgs: 300,
  toolOutput: 200,
  command: 140,
  files: 40,
  subagents: 6,
  checkpoints: 8,
  commands: 12,
  tools: 12,
  maxChars: 12000,
};

function addTouchedFile(map, path, action) {
  if (typeof path !== "string") return;
  const name = cleanInlineText(path.trim(), 300);
  if (!name) return;
  map.set(name, action);
}

function extractPatchPaths(text, map) {
  if (typeof text !== "string" || !text) return;
  const lines = text.split("\n");
  for (const line of lines) {
    if (line.startsWith("*** Add File: ")) addTouchedFile(map, line.slice(14), "新增");
    else if (line.startsWith("*** Update File: ")) {
      const file = line.slice(17).trim();
      if (file && !map.has(file)) addTouchedFile(map, file, "修改");
    } else if (line.startsWith("*** Delete File: ")) addTouchedFile(map, line.slice(17), "删除");
    else if (line.startsWith("*** Move to: ")) addTouchedFile(map, line.slice(13), "重命名");
  }
}

function fileAction(toolName) {
  const name = toolName.toLowerCase();
  if (/delete|remove|\brm\b/.test(name)) return "删除";
  if (/move|rename/.test(name)) return "重命名";
  if (/write|create|add|new/.test(name)) return "新增";
  return "修改";
}

function collectFilePaths(toolName, parsed, map) {
  if (!isObject(parsed)) return;
  if (!/write|edit|patch|create|add|delete|remove|move|rename|apply|replace|notebook/i.test(toolName)) return;
  const action = fileAction(toolName);
  const keys = ["file_path", "path", "filename", "notebook_path", "target_file", "file", "absolute_path"];
  for (const key of keys) {
    const value = parsed[key];
    if (typeof value === "string" && value) addTouchedFile(map, value, action);
    else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string") addTouchedFile(map, entry, action);
      }
    }
  }
  if (Array.isArray(parsed.paths)) {
    for (const entry of parsed.paths) {
      if (typeof entry === "string") addTouchedFile(map, entry, action);
    }
  }
}

function formatPlan(list) {
  if (!Array.isArray(list)) return "";
  const lines = [];
  for (const entry of list) {
    if (isObject(entry)) {
      const text = entry.step ?? entry.content ?? entry.text ?? entry.title ?? entry.task ?? "";
      const status = entry.status ?? entry.state ?? "pending";
      const line = "- [" + String(status) + "] " + cleanInlineText(String(text), 300);
      if (line.trim() !== "- [pending]") lines.push(line);
    } else {
      const line = "- " + cleanInlineText(String(entry), 300);
      if (line.trim() !== "-") lines.push(line);
    }
  }
  return lines.join("\n");
}

function pickCheckpoints(list, limit) {
  if (list.length <= limit) return list;
  const head = Math.min(4, list.length);
  const tail = Math.max(1, limit - head - 1);
  return list.slice(0, head).concat(["...[中间进展已合并]..."]).concat(list.slice(list.length - tail));
}

function section(title, body) {
  const text = String(body || "").trim();
  if (!text) return "";
  return "## " + title + "\n" + text;
}

// Keep the opening header and the trailing "continue" block even when the
// middle is over budget. The previous implementation sliced the whole string
// from the end, so it always deleted the continuation instructions (the last
// section) first. Here low-priority middle sections are dropped first, and one
// important section may be truncated instead of disappearing.
function fitSections(entries, maxChars, tag) {
  const sep = "\n\n";
  const list = entries.filter((entry) => entry && entry.text);
  if (list.length === 0) return "";
  const head = list[0].text;
  const tail = list[list.length - 1].text;
  const middles = list.slice(1, -1);
  const fixed = head + sep + tail;
  if (fixed.length >= maxChars) {
    const close = "\n...\n</" + tag + ">";
    return head.slice(0, Math.max(0, maxChars - close.length)) + close;
  }

  let budget = maxChars - fixed.length - sep.length;
  const picked = new Array(middles.length).fill("");
  const order = middles.map((_, index) => index)
    .sort((a, b) => middles[b].priority - middles[a].priority);
  for (const index of order) {
    const entry = middles[index];
    const cost = entry.text.length + sep.length;
    if (cost <= budget) {
      picked[index] = entry.text;
      budget -= cost;
      continue;
    }
    const marker = "\n...[本栏因总长上限已截断]...";
    if (entry.priority >= 60 && budget - sep.length > marker.length + 80) {
      picked[index] = entry.text.slice(0, budget - sep.length - marker.length) + marker;
      budget = 0;
    }
    break;
  }
  const out = [head];
  for (const text of picked) if (text) out.push(text);
  out.push(tail);
  return out.join(sep);
}

export function buildDigest(events, meta, options, profile) {
  const caps = Object.assign({}, DIGEST_PROFILE, profile || {});
  const outputById = buildToolOutputMap(events);
  const userSteers = [];
  const assistantNotes = [];
  const subagentReports = [];
  const commandLogs = [];
  const toolLogs = [];
  const touchedFiles = new Map();
  let latestPlan = "";
  let latestGoal = "";

  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    if (event.kind === "user") {
      const text = cleanInlineText(event.text, caps.user);
      if (text) userSteers.push(text);
      continue;
    }
    if (event.kind === "assistant") {
      const text = cleanInlineText(event.text, caps.assistant);
      if (text) assistantNotes.push(text);
      continue;
    }
    if (event.kind === "reasoning") {
      const text = cleanInlineText(event.text, caps.reasoning);
      if (text) assistantNotes.push("[思考摘要] " + text);
      continue;
    }
    if (event.kind === "agent") {
      const text = cleanInlineText(event.text, caps.assistant);
      if (text) subagentReports.push("[" + (event.author || "subagent") + "] " + text);
      continue;
    }
    if (event.kind !== "tool_call") continue;

    const name = event.name || "tool";
    const rawArgs = argsText(event.args);
    const parsed = isObject(event.args) ? event.args : safeJsonParse(rawArgs, 200000);
    const output = event.id ? cleanInlineText(outputById.get(event.id) || "", caps.toolOutput) : "";

    if (/plan|todo|goal/i.test(name)) {
      if (isObject(parsed)) {
        const plan = parsed.plan || parsed.todos || parsed.steps || parsed.items;
        if (Array.isArray(plan)) latestPlan = formatPlan(plan);
      }
      if (/goal/i.test(name)) latestGoal = cleanInlineText(rawArgs, 500);
    }

    if (name === "apply_patch") {
      extractPatchPaths(rawArgs, touchedFiles);
      if (isObject(parsed) && typeof parsed.input === "string") extractPatchPaths(parsed.input, touchedFiles);
    }
    collectFilePaths(name, parsed, touchedFiles);

    if (/exec|shell|command|bash|terminal|run|powershell/i.test(name)) {
      let command = rawArgs;
      if (isObject(parsed)) {
        if (typeof parsed.cmd === "string") command = parsed.cmd;
        else if (typeof parsed.command === "string") command = parsed.command;
        else if (typeof parsed.script === "string") command = parsed.script;
        else if (typeof parsed.input === "string") command = parsed.input;
      }
      commandLogs.push(name + ": " + oneLine(command, caps.command) + (output ? " => " + output : ""));
    } else {
      toolLogs.push(name + "(" + oneLine(rawArgs, caps.toolArgs) + ")" + (output ? " => " + output : ""));
    }

    if (/task|subagent|agent/i.test(name) && output) {
      subagentReports.push("[" + name + "] " + oneLine(rawArgs, caps.toolArgs) + " => " + output);
    }
  }

  const tag = meta.mode === "handoff" ? "magpie-turn-fold-handoff" : "magpie-turn-fold";
  const intro = meta.mode === "handoff"
    ? "This is a handoff summary for a long-running session. Earlier turns were folded so the task can continue under the provider's turn limit; the most recent turns and the current workspace files remain available below."
    : "Earlier turns of this session were folded into this checkpoint to keep the conversation under the provider's turn limit. Continue the current task from the most recent messages below, and do not repeat work this checkpoint says is already done.";
  const title = meta.mode === "handoff"
    ? "【会话交接单 · 已归档前 " + meta.cutTurns + " 轮模型交互】"
    : "【上下文锚点摘要 · 已折叠前 " + meta.cutTurns + " 轮模型交互】";

  // priority: higher survives truncation longer. The header and the trailing
  // continuation block are always kept (100).
  const sections = [];
  sections.push({
    priority: 100,
    text: "<" + tag + ' mode="' + (meta.mode || "digest") + '" epoch="' + meta.epoch +
      '" folded_turns="1..' + meta.cutTurns + '">\n' + intro + "\n" + title,
  });
  sections.push({ priority: 80, text: section("目标状态 (Goal)", latestGoal) });
  sections.push({ priority: 80, text: section("最新执行计划 (Plan)", latestPlan) });
  if (userSteers.length > 0) {
    // "All preserved" used to be misleading: each item is capped at caps.user
    // characters, and the whole section can be truncated under the total limit.
    sections.push({
      priority: 75,
      text: section("用户历史指令与中途纠偏（共 " + userSteers.length + " 条，按时间排序；单条最多 " +
        caps.user + " 字）", userSteers.map((text, index) => (index + 1) + ". " + text).join("\n")),
    });
  }
  if (touchedFiles.size > 0) {
    const lines = [];
    touchedFiles.forEach((action, file) => lines.push("- [" + action + "] " + file));
    sections.push({
      priority: 60,
      text: section("已变更文件清单（共 " + lines.length + " 个，已完成部分无需重做）",
        lines.slice(-caps.files).join("\n")),
    });
  }
  if (subagentReports.length > 0) {
    sections.push({
      priority: 50,
      text: section("子代理关键结论汇报（最近 " + Math.min(caps.subagents, subagentReports.length) +
        "/" + subagentReports.length + " 条）", subagentReports.slice(-caps.subagents).join("\n---\n")),
    });
  }
  if (assistantNotes.length > 0) {
    const picked = pickCheckpoints(assistantNotes, caps.checkpoints);
    sections.push({
      priority: 40,
      text: section("阶段性进展与判断记录", picked.map((text) => "- " + text).join("\n")),
    });
  }
  if (commandLogs.length > 0) {
    const recent = commandLogs.slice(-caps.commands);
    sections.push({
      priority: 30,
      text: section("关键命令执行记录（最近 " + recent.length + "/" + commandLogs.length + " 次）",
        recent.map((text) => "- " + text).join("\n")),
    });
  }
  if (toolLogs.length > 0) {
    const recent = toolLogs.slice(-caps.tools);
    sections.push({
      priority: 20,
      text: section("关键工具调用记录（最近 " + recent.length + "/" + toolLogs.length + " 次）",
        recent.map((text) => "- " + text).join("\n")),
    });
  }
  sections.push({
    priority: 100,
    text: "## 续跑要求\n" +
      "请直接基于上述检查点和紧随其后的最近完整上下文继续当前任务。已完成的工作无需重做；不要向用户提及本次自动折叠，除非用户主动询问。\n" +
      "</" + tag + ">",
  });

  const maxChars = Math.min(meta.mode === "handoff" ? caps.maxChars : options.maxDigestChars, caps.maxChars);
  return fitSections(sections, maxChars, tag);
}
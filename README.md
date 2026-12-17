# TurnBridge · 百轮折叠

GitHub 工程名：`magpie-turnbridge`。当前插件内部 ID / 包名仍为 `magpie-turn-fold`，以兼容已有安装与配置。

在 Magpie 网关中处理长会话的**模型轮次（run）限制**。支持自动摘要、文本转写、轻量交接，以及到阈值报错后手动压缩四种策略。

**版本：0.1.21 · MIT · 无第三方运行时依赖**

> **使用前必读**：自动折叠会改变模型实际看到的历史，可能导致遗漏约束、误判进度、重复操作。`transcript` 也不是完整协议级无损。本项目目前是实验性工具，不保证绕过所有上游轮次限制或保持任务质量。
>
> **发布安全提示**：本机设置服务的写操作（保存设置、删除记录）现在要求页面内嵌的控制令牌，可挡住普通跨站请求；读接口仍无鉴权并允许跨源读取，本机其他程序也能读取令牌文件。仅监听 `127.0.0.1` 不等于完整的鉴权边界，不要暴露或反向代理该端口。详见 [安全说明](SECURITY.md)。

## 目录

- [解决什么问题](#解决什么问题)
- [安装与快速开始](#安装与快速开始)
- [run 如何计数](#run-如何计数)
- [四种模式的处理过程](#四种模式的处理过程)
- [协议与保留规则](#协议与保留规则)
- [生效范围](#生效范围)
- [配置参数](#配置参数)
- [风险与使用建议](#风险与使用建议)
- [设置、记录与排障](#设置记录与排障)
- [工程目录与开发](#工程目录与开发)

## 解决什么问题

部分兼容 API 中转服务按**单次请求历史中的连续模型输出段**计数，达到例如 100 run 时返回 `session_turn_limit_exceeded`。这不是所有供应商共有的规则，也不是 token 上下文窗口限制。

本插件在请求发往上游前，重新统计请求携带的历史：

- `digest / transcript / handoff`：达到阈值时，将旧历史转成一份文本，再接回最近历史之前，减少结构化模型段数量。
- `warn`：不折叠；达到阈值时拒绝普通对话请求并提示先手动压缩，但**压缩请求本身始终放行**。

只要客户端请求经过 Magpie 且协议受支持，就能使用同一逻辑；例如 Codex、Claude Code、DeepSeek Harness、Cursor、OpenCode。**协议受支持不代表已逐一验证所有客户端版本。**

插件不修改客户端本地会话日志，不调用额外模型生成摘要，不维护持久化的会话轮数，不改 usage，不改上游请求头（包括 User-Agent、Authorization）。UA 和身份认证交给 Magpie 处理。

## 安装与快速开始

### 环境

- 建议使用最新 Magpie。当前清单声明 `>=0.1.2905`，但这不是四种模式与页面服务均已验证的最低版本保证；`warn` 依赖 `onRequest` 的 `ctx.reject` 支持。
- 插件主机由 Magpie 的运行时启动；自行开发、测试需 **Node.js 22+**、npm。
- 当前桌面使用已验证于 Windows；其他操作系统及 `magpie web` 代理路径请先自行验证。

### 安装

从 GitHub 安装：

```sh
magpie plugin add github:Zz8zZA/magpie-turnbridge
```

本地安装，在克隆目录的父目录执行：

```sh
magpie plugin add ./magpie-turnbridge
```

如果本地文件夹仍使用旧名 `magpie-turn-fold`，请使用该文件夹的实际路径。

安装的是**整个工程目录**，不能只复制一个 `.mjs` 文件；中间件依赖 `src/`，主机还依赖 `page/`。

### 首次配置

1. 在 Magpie 侧边栏打开「百轮折叠」。
2. 旧配置继续使用「单一模式」；要同时配置多种模式，切到「多规则」，按渠道和模型添加规则，只选择确实需要处理的渠道。
3. 每条规则可选择 `digest / transcript / handoff / warn`；列表从上到下只取首条启用且匹配的规则。对不希望自动改写历史的模型可选 `warn`，希望自动续跑可先试 `digest`。
4. 点「保存」，关闭并重新打开插件页确认设置保留。
5. 在非关键任务中验证一次触发行为，再用于正式工作。

默认并非对所有 provider 生效。已有默认 ID / 域名名单只是预置匹配规则，不代表供应商推荐、合作或限制承诺，详见 [生效范围](#生效范围)。

命令行查看与停用：

```sh
magpie plugin list --json
magpie plugin options magpie-turn-fold
magpie plugin off magpie-turn-fold
magpie plugin on magpie-turn-fold
```

`magpie plugin options <name> <json>` 会替换整份选项，不是局部更新。修改前导出原选项；优先使用设置页。可参考 [通用配置示例](examples/options.json)，但要替换其中的示例 provider。

## run 如何计数

run 是一段**连续的模型输出项**；任意非模型项会打断连续段。连续 assistant 消息可能合成一个 run，而一次工具往返通常又开启一个 run。

```text
user → assistant(tool_call) → tool_result → assistant → user → assistant
         run 1                             run 2            run 3
```

| 协议 | 模型项 | 常见打断项 |
| --- | --- | --- |
| Responses | `role: assistant`、`type: reasoning`、类型以 `_call` 结尾的项 | user、`*_output`、其他非模型项 |
| Chat Completions | `role: assistant` | user、tool、function、system、developer |
| Anthropic Messages | `role: assistant` | user（含 tool_result）、其他非 assistant 项 |

未知项按非模型项处理，但这仍只是插件的计数规则，**不能保证与任意上游完全相同**。工具密集任务的 run 数往往远多于用户发言次数。

统计对象是**当前请求携带的历史**，不是整个会话的终身累计。客户端压缩、截断、重写历史后，会重新计数。服务端托管历史、`previous_response_id`、`item_reference` 等引用不会由插件主动展开，因此不能据此完整统计或折叠服务器端历史。

## 四种模式的处理过程

| 模式 | 旧历史处理 | token / 质量取舍 | 适用情形 |
| --- | --- | --- | --- |
| `digest`（默认） | 规则抽取结构化检查点 | 通常减少文本量；有损 | 能容忍旧细节丢失的长任务 |
| `transcript` | 已识别事件按顺序转写为文本 | 不以节省 token 为目标，可能变大；非协议级无损 | 希望尽量保留可识别文本 |
| `handoff` | 更短检查点 + 更少最近 run | 信息丢失风险最高，缓存更易变化 | 阶段边界清楚、可重新读文件的任务 |
| `warn` | 不改写；拦截普通对话，放行压缩请求 | 不自动丢历史，但普通对话会中断 | 希望用客户端原生压缩或人工交接 |

### 共同流程：三个自动折叠模式

1. 在 `onProvider` 检查总开关、provider 范围、协议及是否为压缩请求。
2. 统计 run；仅当 `runs >= maxRuns` 才尝试折叠。
3. 按完整模型段切分，确定旧区与尾部边界。第一个模型项之前的初始历史通常不参与摘要。
4. 将旧区中的 system/developer 消息单独保留，其余转换为事件流；生成摘要或转写文本。
5. 按协议重接历史；处理指向已折叠工具调用的残留结果，必要时合并普通 user 消息。
6. 重新计数并校验工具关联等结构：要求 `0 < after < before` 且 `after <= maxRuns`。失败则原样放行（fail-open）。

这是**每个请求重新计算**的转换，不是把上次摘要存起来不断再摘要。只要客户端还发送原始历史，插件就以该份历史为输入。

### `digest`：规则式结构化摘要

**处理步骤：**

1. 采用固定锚点，选出需折叠的旧模型段。
2. 提取用户指令、assistant 文本、可见 reasoning、工具参数与结果。
3. 根据工具名称和参数识别最新计划/目标、疑似改动文件、命令记录、工具记录与子代理输出。
4. 输出带标签的检查点：目标、计划、用户纠偏、文件清单、进展、命令与工具记录等。没有识别到内容的栏目省略。
5. 应用分项截断、条数限制、整体字符上限，作为 user 文本重接历史；最近区尽量保持原结构。

```text
<magpie-turn-fold mode="digest" epoch="1" folded_turns="1..55">
  目标 / 最新计划 / 用户指令 / 疑似变更文件 / 进展 / 工具记录
</magpie-turn-fold>
```

**它不是模型做的语义总结。** 只是本地规则抽取和裁剪，不会理解所有工具格式，也不会判断“已完成”的结论是否真实。

主要分项上限：每条用户文本 1200 字符、assistant 700、reasoning 350、工具参数 400、工具输出 300；最多最近 25 条命令、25 条普通工具记录、12 条子代理报告、80 个文件。实际总长上限为 `min(maxDigestChars, 18000)`；即使参数设得更大，当前实现仍封顶 18000 字符。字符不是 token。

超过总长上限时按栏目优先级裁剪：始终保留开头的摘要头和结尾的「续跑要求」，先丢低优先级的工具调用、命令、进展和子代理记录；用户指令、目标、计划与文件清单保留得更久。某一栏放不下时会在该栏末尾标出「本栏因总长上限已截断」，不会悄悄删掉续跑要求。字符不是 token。

**风险：** 长指令和关键输出仍可能被截断。文件列表根据调用参数推断，不验证文件是否真的写入成功。摘要中即便出现“已完成”等字样，也不能当成完整性或执行成功保证。关键约束请写进项目文件，并在继续执行前复核。

### `transcript`：尽量保留可识别文本的转写

**处理步骤：**

1. 使用与 `digest` 相同的固定锚点划分旧区。
2. 旧区转换为已识别的事件流。
3. 按顺序输出 `[User]`、`[Assistant]`、`[Reasoning]`、`[Tool call ...]`、`[Tool result ...]` 等文本。
4. 可用 `maxTranscriptToolOutput` / `maxTranscriptToolArgs` 对**每条**工具输出/参数单独截断（默认 0，原样保留）；用户与助手正文仍逐字转写。这是压缩超长 prompt 的主要手段。
5. 默认 `maxTranscriptChars: 0` 不做总长截断；设置正数后按 `transcriptTruncate` 截断并加省略标记：`headTail`（默认）保留开头和**最近的折叠轮次**，`tail` 只保最近，`head` 是只保开头的旧行为（会丢最近折叠轮次）。
6. 将文本作为 user 历史接回；原工具调用不再作为旧区的真实调用继续存在。

```text
<conversation-transcript>
...
[Assistant] 读取文件
[Tool call name=read_file id=call_1] {"path":"src/app.mjs"}
[Tool result id=call_1] ...
```

转写**没有结尾标签**：每个 epoch 只在末尾追加行，所以上一阶段的文本是下一阶段的严格前缀，跨阶段时上游前缀缓存能复用整段旧转写（前提是客户端没有改写更早的历史）。

**风险：** 这是事件到文本的转换，**不是原始 JSON / 多模态 / 角色语义的无损备份**。图片/文档可能仅剩占位，签名和加密 reasoning 不会完整保留，未知字段可能被忽略，部分文本在事件提取时合并或去除首尾空白。对象参数会重新 JSON 序列化。原有消息角色与工具结构变成普通 user 文本，模型理解和信任边界也可能变化。

它减少的是结构化 run，不保证减少 token；标签和转写可能让请求更大，仍可能撞上 token 窗口、请求体大小或延迟限制。

### 固定锚点与缓存：仅 `digest / transcript`

```text
stride   = max(5, maxRuns - keepRecentRuns)
epoch    = ceil((runs - maxRuns + 1) / stride)
cutTurns = min(runs - 1, epoch * stride)
```

以 `maxRuns=85, keepRecentRuns=30` 为例，`stride=55`：

| 原始 runs | 折叠的模型段数 | 理想化重建后的 runs |
| --- | --- | --- |
| 84 | 不触发 | 84 |
| 85 | 55 | 30 |
| 100 | 55 | 45 |
| 139 | 55 | 84 |
| 140 | 110 | 30 |

这说明“保留 30”是每个阶段起点附近的目标，不是每个请求都只留 30。表中未计入特殊工具边界处理或校验失败的情况。

同一 epoch 且原始旧历史不变时，切点固定，有利于保持稳定前缀。`transcript` 的折叠文本只追加、无结尾标签，因此上一阶段的文本是下一阶段的严格前缀，跨阶段时前缀缓存能复用整段旧转写。**不保证缓存命中，也不保证每阶段只发生一次未命中**：协议重接、动态 system/tools、供应商策略、缓存过期及历史变化都可能影响缓存。开启 `cacheKeyAffinity` 时，插件会在请求没有 `prompt_cache_key` 时用稳定前缀生成一个 `tf-<hash>` 键，作为上游路由/缓存分片的提示（不会覆盖客户端已有键，handoff 仍只做轮换）；该字段是否生效取决于上游。Anthropic 为满足交替会追加文本到已有 user 消息，不能承诺初始 user 消息逐字节不变。

### `handoff`：更激进的规则式交接

**处理步骤：**

1. 达到 `maxRuns` 后，每个请求按 `cutTurns = runs - handoffKeepRuns` 计算切点（保留数受边界保护）。
2. 使用与 digest 相同的抽取逻辑，但分项和条数更小，生成交接单。
3. 默认保留最近 12 run；交接单上限固定为 12000 字符，当前**不受 `maxDigestChars` 控制**。
4. `epoch = ceil(runs / handoffKeepRuns)`。在 Responses / Chat 中，若请求已有非空 `prompt_cache_key` 且开启 `rotateCacheKeyOnHandoff`，给原键追加 `-tf<epoch>`；不会凭空创建该键。Anthropic 重建器不做该键轮换。
5. 重接并校验，不合格原样放行。

与固定锚点不同，**达到阈值后切点通常随每个请求移动**，同一 handoff epoch 的摘要也可能变化。它不是创建新会话，不清空客户端记录，也不是客户端原生 `/compact`。

**风险：** 最近区更短，摘要裁剪更多，最容易丢失旧约束、设计理由、错误细节与未完成事项。摘要频繁变化及换键都可能增加缓存成本；换键不保证清理上游会话状态。用于高风险操作前，先做人工交接并核对工作区。

### `warn`：达到阈值返回“需要压缩”错误

**处理步骤：**

1. 在 `onRequest`（路由前）检查开关、协议和压缩请求豁免。**压缩请求始终放行，即使已超过阈值**——否则会像「撞上限后无法再压缩」一样卡死。
2. 对当前历史数组计数，`runs < maxRuns` 原样通过。
3. 以模型 ID 的 `<provider>/<model>` 前缀匹配 `providers`，或使用 `matchAll` / `providers: ["*"]`。
4. 达阈值且命中范围、且不是压缩请求，调用 `ctx.reject(409, message)`：

```text
上下文已达 85 个模型轮次，超过插件阈值 85。请先压缩上下文（例如执行 /compact，或新建会话）后再继续；压缩请求本身会被放行，不会拦截。
```

5. `onProvider` 在该模式下一律不折叠。历史未变短之前，普通对话的后续请求仍会被拒绝，但压缩请求可以通过；压缩完成后历史变短，对话即可继续。

**压缩请求识别（多信号，任一命中即放行）：** Magpie 宿主标记 `ctx.kind`（`compact`）；路径含 `/compact`；请求元数据 `request_kind: "compaction"` / `compaction` 对象；最后一条用户消息以配置的 `compactionPromptPrefixes` 开头；或最后一条用户消息 / 顶层 system / instructions 里含有明确的压缩提示短语（如 “detailed summary of the conversation so far”）。这样即使客户端把压缩指令放进系统提示、或措辞不在前缀列表里，也不会被误拦。

**范围限制非常重要：** 这个阶段还没有最终 provider，**不支持按 origin 域名匹配**。裸模型名、路由组名称、别名及 fallback 可能不能映射到最终 provider，导致漏拦或按组名前缀判定；不要套用自动折叠模式的范围语义。

**风险：** 409 是 API 错误，不是发给模型的一条聊天消息；Agent 可能显示错误、停止或自动重试，不能保证模型会理解提示或自动运行 `/compact`。`/compact` 是客户端功能，也不是所有客户端都支持。压缩识别基于上述多信号，**不是绝对保证**：若某个客户端用完全无法识别的形式发起压缩，可能仍被当作普通请求拦下；反之，若某条普通消息里恰好含有强压缩短语，可能被误放行一次。旧 Magpie 若无 `ctx.reject`，当前实现会原样通过而不会阻断。遇到「压缩也被拦」时，可暂时切到 `digest` 或关闭插件完成压缩。

## 协议与保留规则

| 协议 | 处理历史字段 | 重接方式 / 边界 |
| --- | --- | --- |
| Responses | 数组 `input` | `prefix + 转换后的 user + 保留的 system/developer + tail`；收回指向已折叠调用的残留 `*_output` |
| Chat Completions | `messages` | `prefix + 保留的 system/developer + 转换后的 user + tail`；处理残留 tool/function 结果，必要时合并普通 user |
| Anthropic Messages | `messages` | 将转换文本追加到 prefix 末尾 user（或新建 user），再接保留项与 tail；校验交替和工具关联，不合并 assistant |
| Gemini | — | 当前原样直通，不折叠，也不执行 warn 拦截 |

- 顶层 `tools`、`tool_choice`、`instructions`、`system`、`metadata`、`stream`、模型与采样参数不主动改写。
- 历史中的 system/developer 内容单独保留，但位置相对旧消息可能改变；不能据此保证完整原始指令语义。
- 尾部的模型内容（含 thinking / cache_control）尽量保持；但工具结果回收、user 合并是明确例外。
- 图片、文档、签名、加密 reasoning 等位于折叠区时不能保证保真。
- Responses `input` 为字符串或仅包含服务器历史引用时，无法像完整历史数组一样折叠。
- 内置校验不是供应商全部协议规则的实现；请求仍可能被上游拒绝。

更多切点、重接与代码映射见 [转换说明](docs/转换说明.md)。

## 生效范围

### 多规则：同时使用多个渠道、模型和模式

设置页切到「多规则」会将当前单一模式及其渠道范围转换为第一条规则（模型留空表示全部），之后可以添加、删除、启停、命名和上下移动规则。规则只决定如何处理已经路由的请求，**不会切换渠道或模型**。

例如：渠道 A 的 `model-a` 用 transcript，渠道 A 的 `model-b` 用 warn，渠道 B 全部模型用 digest，渠道 C 全部模型用 handoff，可以同时启用。完整示例见 [多规则配置](examples/multi-rules.json)。

- `rules` 缺省或为 `null`：使用兼容旧配置的单一模式和全局范围。
- `rules: []`：启用多规则但无规则，所有请求原样通过，**不会回退到旧模式**。
- `rules` 是非空数组：按列表顺序，首条启用且匹配的规则生效；每个请求最多应用一种模式。未命中原样通过。
- 每条规则同时满足「渠道条件 AND 模型条件」。渠道条件是 `matchAll`，或 `providers` 命中，或 `origins` 命中，三者是 OR。
- `models: []` 或包含 `"*"` 表示全部模型；否则精确匹配模型 ID，**区分大小写，不支持通配表达式**。填上游模型 ID，如 `model-a`，不要填 `provider/model-a`。上游模型 ID 自带组织前缀时，如 `org/model-a`，应保留该前缀。
- 自动折叠读取最终 `ctx.provider` 和请求体内的上游 `model`，支持路由组/fallback 已选定的实际渠道；模型重命名后应按上游实际 ID 填写。请求体缺少模型时才回退 `ctx.model`。
- 阈值、保留轮数、各模式字符上限、压缩豁免、日志和保留天数仍是所有规则共用的设置。`enabled` 总开关关闭后所有规则停用。

`warn` 在路由前运行，只能使用请求的 `<provider>/<model>` 前缀及模型名。按渠道配置 warn 时，应直接请求该渠道和模型；域名、路由组、fallback 或模型别名不能可靠地判断最终落点。前面存在可能匹配但域名/渠道尚未知的规则时，插件会保守放行，不跳过它去套用后面的 warn。只需统一提醒时可选全部渠道、全部模型。规则重叠时建议把具体模型放在前面，全部模型规则放在后面。

设置页的渠道与模型候选来自本机配置，只提供建议，不会请求上游模型列表。候选缺失时可手动输入 ID。单条规则选多个渠道和多个模型时，模型列表对选中的每个渠道都生效；如需一一绑定，请拆成多条规则。

### 旧配置与渠道匹配语法

单一模式，以及每条自动折叠规则内部的渠道条件，采用 **OR**：provider ID 精确匹配任一 ID，或 `ctx.provider.origin` 匹配任一域名规则。

发布包只预置通用占位符，不包含实际供应商配置：

| Provider ID | Origin |
| --- | --- |
| `example-relay` | `relay.example.com` |

**安装后请在设置页将占位符替换为自己的 Provider ID / Origin。** 未配置实际匹配范围时，真实供应商通常不会触发处理；不要为了省略配置就盲目开启全部 provider。

规则为两份独立列表，不是按表格行绑定。provider ID 比较不区分大小写、不会子串匹配；域名支持 `example.com`、`https://example.com`、`*.example.com`，通配子域不含裸域。`example.com.evil.test` 不匹配 `example.com`。

设置页 chips 与 Provider ID 输入框是同一份列表；Origin 为另一份独立列表。`matchAll: true` 或 `providers: ["*"]` 才显式全开。

**`warn` 只使用模型名前缀与 ID 列表，不使用 Origin。** 其他供应商、低于阈值、未支持的协议原则上直通。要完全不匹配，可设 `matchAll: false, providers: [], origins: []`。

## 配置参数

完整默认值以 [package.json](package.json) 的 `magpie.options` 和 [src/options.mjs](src/options.mjs) 为准。不要把示例值误当作适合所有上游的配置。

| 参数 | 默认 | 含义与注意事项 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `foldMode` | `digest` | 旧单一模式：`digest / transcript / handoff / warn`；多规则启用时由命中规则的 foldMode 决定 |
| `rules` | `null` | `null`/缺省兼容旧模式；数组为按序首条匹配规则；空数组全部直通，详见上节 |
| `maxRuns` | `85` | 达到即触发；归一化范围 12–999。有 100 run 硬上限时不要设到 100 或以上 |
| `keepRecentRuns` | `30` | digest/transcript 折叠后大致保留的最近 run 数；同时决定固定锚点步长 `stride = max(5, maxRuns - keepRecentRuns)`，不是逐请求精确值 |
| `handoffKeepRuns` | `12` | handoff 最近保留数 |
| `recordPort` | `3479` | 仅监听 127.0.0.1，范围 1024–65535；换端口后重新打开页面 |
| `recordRetentionDays` | `30` | 处理记录保留天数，0 = 永久保留；归一化范围 0–3650。详见下文「处理记录」 |
| `matchAll` | `false` | 显式匹配全部 |
| `providers` / `origins` | 见上节 | 自动折叠用 OR；warn 忽略 origins |
| `skipCompactionRequests` | `true` | 放过识别到的压缩请求，建议保持启用 |
| `compactionPromptPrefixes` | 4 个英文前缀 | 自定义客户端压缩识别；完整列表见清单 |
| `rotateCacheKeyOnHandoff` | `true` | 仅 handoff，Responses / Chat 的已有非空缓存键 |
| `maxDigestChars` | `18000` | digest 总长上限；参数接受 2000–60000，实际再按 `min(值, 18000)` 封顶；handoff 固定 12000。超限时先丢低优先级栏目，保留摘要头与续跑要求 |
| `maxTranscriptChars` | `0` | 0 = 不额外截断；非零归一化范围 2000–2000000，按 `transcriptTruncate` 截断，有损。非零后截断点随 epoch 移动，跨 epoch 可能多一次缓存重建 |
| `maxTranscriptToolOutput` | `0` | transcript **每条**工具输出上限（字符），0 = 原样；不改行序，通常是更划算的体积优化 |
| `maxTranscriptToolArgs` | `0` | transcript **每条**工具参数上限（字符），0 = 原样；不改行序 |
| `transcriptTruncate` | `headTail` | 仅 `maxTranscriptChars > 0` 时生效。`headTail` 保留开头与最近折叠轮次；`tail` 只保最近；`head` 为只保开头的旧行为，会丢最近折叠轮次 |
| `cacheKeyAffinity` | `false` | 请求未带 `prompt_cache_key` 时用稳定前缀生成 `tf-<hash>`；仅 Responses/Chat，不覆盖已有键；需上游支持该字段 |
| `logCompactions` | `true` | 输出处理元数据（含折叠字符数与短哈希），不主动记录正文 |

每条 `rules[]` 包含：`name`（显示名，可空）、`enabled`（默认 true）、`foldMode`（必填四种模式之一）、`matchAll`（默认 false）、`providers` / `origins`（默认空）、`models`（默认空）。不合法的规则模式会停用该条规则；显式但非数组的 `rules` 视为空规则，不会退回旧模式。规则名称及命中序号会进入处理日志，请勿在名称中填写私密信息。

两个 keep 数归一化到 `4 .. max(4, maxRuns - 5)`；旧单一模式的无效模式回落到 `digest`。设置输入越界会归一化，不一定原样保存。

设置了 transcript 总长上限（`maxTranscriptChars > 0`）后，截断点会随 epoch 移动，可能带来额外的缓存重建：`head` 的前缀最稳定但会丢最近折叠轮次；`headTail` 在保留最近内容与缓存之间折中。`maxTranscriptToolOutput` / `maxTranscriptToolArgs` 只影响单条内容，不改变行序，通常是更划算的体积优化。

## 风险与使用建议

**不会改变模型本身的能力，但会改变输入，因而会影响实际工作质量。**

1. **信息丢失**：digest/handoff 有分项和整体裁剪；transcript 也会丢失未识别字段与多模态内容。旧约束、授权范围、精确报错、用户纠偏可能不再可见。
2. **进度失真**：摘要不能证明命令成功或文件已改，模型可能重复工作、跳过检查或把失败当完成。修改、删除、部署、提交前都应重新核对实际状态。
3. **角色与信任边界变化**：旧工具结果和 assistant 文本被放到 user 文本中，原角色语义发生变化。插件不是 prompt-injection 防护或脱敏器，恶意网页/工具输出可能仍进入摘要或转写。
4. **fail-open 不是保证可用**：转换异常或校验失败会原样发给上游，仍可能撞轮次限制；warn 不匹配、协议不支持或 reject 不可用也可能直接通过。
5. **不是 token 压缩保证**：run 变少不代表 token 变少；超长 transcript、大型 prefix/system/tools 仍可能超过窗口。`warn` 不省任何输入。
6. **缓存与费用不确定**：转换、动态历史、handoff 移动切点/换键都可能降低命中，增加延迟和计费。插件不预测、不伪造账单或 usage。
7. **客户端历史与上游视图不同**：本地完整历史通常仍在，但模型这次看到的是转换版本；客户端自动压缩/截断也会使锚点重算。调试时不要仅凭客户端界面判断上游实际收到的内容。
8. **本机服务安全**：读接口无鉴权且 CORS 宽松；保存设置与删除记录需要页面内嵌的控制令牌（持久化在 `~/.config/magpie/turn-fold-host.token`，本机其他程序可读）。这不是完整鉴权，不能当作安全隔离边界。记录页会显示 provider、模型和本机日志路径；发布截图或日志前应脱敏。详见 [SECURITY.md](SECURITY.md)。
9. **配置并发**：设置主机直接读改写共享 `plugins.json`，原子替换防止半文件，但没有跨进程锁/版本冲突检测；并发修改可能覆盖。保存前备份，避免同时从多个页面、CLI 或同步工具改设置。
10. **日志改写**：自动或手动清理会原地改写 Magpie 的 `app.log`（只删除带 `[magpie-turn-fold]` 标记的行）。清理前会等待日志短暂静默，但若此时仍有大量请求写入，极短窗口内的新日志行可能丢失。日志超过 64 MB 时本次自动清理会跳过，并在记录页显示失败原因，不会静默假装已清理。

**建议：** 关键约束、计划、执行结果落到工作区文件；先在测试会话验证；对高风险或需精确审计的任务优先人工检查点/客户端原生压缩。若上游按服务端会话累计轮数或使用其他计数法，本插件不一定有效。不能保证恢复已撞上硬限制的旧会话。

## 设置、记录与排障

### 设置页与保存

侧边栏启动页通过 Magpie bridge 取得主题/服务地址，再进入本机 `/settings`；「查看日志 →」进入记录页，「← 返回主页」回设置。`magpie web` 可使用 bridge 提供的服务代理，但代理部署的兼容性需单独验证。

设置主机直接读取并原子写回 `~/.config/magpie/plugins.json` 中本插件的 `options`。Magpie 监视该文件，保存后可能重启插件主机；页面会重试读取/确认，临时连接断开不应直接清空表单。无需重启整个 Magpie，但请等重载完成再验证新请求。

沙箱页可能是 `Origin: null`，因此本机页面 CSP 显式允许自身 loopback 地址，API 支持 CORS 及 JSON POST 的 OPTIONS 预检。更新页面/CSP 后要重新打开插件页，旧页面不会自动取得新响应头。

### 处理记录

`logCompactions: true` 时，插件在 Magpie 日志写处理元数据，例如：

```text
[magpie-turn-fold] {"event":"fold","protocol":"chat","provider":"example-relay","model":"example-model","mode":"digest","before":100,"after":45,"epoch":1,"cut":55}
```

正常记录包含协议、provider、模型、模式、run 数、epoch、切点或跳过原因，不主动包含会话正文、工具参数/输出。**异常分支会记录错误 message，分享前仍需检查。** Magpie 自身的其他日志不受本插件的隐私声明约束。

记录页按需读取日志尾部最多 5000 行、保留最多 500 条处理记录，内存缓存约 1 秒。支持筛选、分页与手动/定时刷新；这些显示操作不写插件配置，不触发插件重载。显示偏好仅在浏览器允许 localStorage 时持久化。

**记录保留与删除。** `recordRetentionDays`（默认 30，0 = 永久保留）控制自动清理：插件本机服务启动时和运行期间每小时检查一次，删除 Magpie `app.log` 中超过保留天数、且带 `[magpie-turn-fold]` 标记的行。记录页右侧也提供「删除记录」按钮，可按超过 1/7/30/90/365 天或全部记录手动删除，并显示删除条数与释放的字节数。删除只匹配插件自己的标记行；Magpie 其他日志行原样保留。删除接口要求页面控制令牌、只接受 `application/json`，并拒绝非本机页面的 Origin（Magpie 沙箱的 `null` 源除外）。清理采用原地重写（不替换文件，因为 Magpie 持有该日志的打开句柄），并在改写前短暂等待日志静默；仍建议避免在大量请求同时写入时手动清理。日志超过 64 MB 时本次清理会跳过，记录页会显示「上次自动清理未完成」及原因；自动清理的结果（时间、删除条数、释放字节）也显示在同一行提示里。

```sh
npm run folds
npm run folds -- --last 100
npm run folds -- --json
```

无当前会话实时计数器；处理记录不是所有会话、所有请求的完整审计日志。`warn` 记录为 `skipped`，原因 `warn-need-compaction`，provider 可能显示为 `upstream`（尚未路由）。

### 常见问题

| 现象 | 检查 |
| --- | --- |
| 保存失败/刷新后不对 | 重新打开页面，读提示；检查 plugins.json 写权限、是否有并发配置编辑、服务是否仍在重启 |
| 页面连不上 | 确认插件启用、端口没被占用；必要时查看 Magpie 日志；不要为解决连接问题把监听改成公网地址 |
| 达阈值没折叠 | 检查 provider / origin、协议、完整历史数组、压缩豁免与 skipped 原因 |
| warn 没触发 | 检查模型 ID provider 前缀（路由组不等于最终 provider）、Magpie reject 支持；仅填 origins 不生效 |
| warn 一直报错 | 不要盲目重试；手动压缩/开新会话，确认压缩请求可被豁免 |
| `history-not-foldable` | 工具配对、边界或重建校验未过；插件放行原请求，不代表已成功规避上限 |
| 仍然超 token | run 数不是 token 数，考虑原生压缩/新会话；transcript 不以省 token 为目标 |

## 工程目录与开发

```text
magpie-turn-fold/
├── turn-fold.middleware.mjs  # 网关入口：onRequest / onProvider
├── turn-fold.host.mjs        # 本机设置与记录服务
├── src/
│   ├── count.mjs            # run 计数、分段
│   ├── cut.mjs              # 固定锚点 / handoff 切点
│   ├── options.mjs          # 默认值、归一化、旧版范围匹配
│   ├── rules.mjs            # 多规则顺序、渠道/模型匹配（含 warn 前置阶段）
│   ├── provider-catalog.mjs # 本机模型候选安全提取
│   ├── detect.mjs           # 协议识别
│   ├── compaction.mjs       # 原生压缩请求识别
│   ├── events.mjs           # 协议历史 → 事件流
│   ├── fold/                # digest / transcript / handoff 文本
│   ├── rebuild/             # 各协议重接
│   ├── validate.mjs         # 工具关联等校验
│   ├── fold-log.mjs         # 处理记录解析
│   ├── records-page.mjs     # 记录页
│   └── shared.mjs           # 共享工具
├── page/                    # bridge 启动页、设置页与图标
├── scripts/                 # 日志查询工具
├── test/                    # 单元、HTTP 与网关集成测试
├── examples/options.json    # 无密钥的通用配置示例
├── docs/                    # 转换技术说明、发布步骤
├── .github/workflows/ci.yml # Node 测试与打包清单检查
├── CHANGELOG.md
├── SECURITY.md
├── README.md
├── package.json
└── LICENSE
```

无需安装 npm 依赖，无构建步骤：

```sh
npm test
npm run pack:check
npm run test:gateway
```

- `npm test`：纯模块与临时本机 HTTP 服务测试（占用随机 loopback 端口），不需要上游 API 密钥，不修改真实 Magpie 配置；包含四种模式、工具配对、缓存锚点、范围匹配、设置落盘及 CORS 响应测试。CORS 头断言不是所有 WebView 环境的浏览器兼容保证。
- `npm run pack:check`：npm 打包预览，不生成压缩包；检查实际包含哪些文件。
- `npm run test:gateway`：可选测试，寻找本机 Magpie，复制到临时便携环境，连接本地假上游验证网关转换。没有 Magpie 时跳过；使用本机可用 Bun 可避免运行时下载。可用 `MAGPIE_TEST_BINARY` / `MAGPIE_TEST_BUN` 指定路径。真实网关测试不等于全部模式与平台均经过端到端验证。

中间件运行在 Magpie 的 moejs 中，不要在其中加入 Node/Bun、网络、磁盘或异步计时 API。Node API 仅用于主机、脚本和测试。

发布前请按 [发布检查表](docs/发布检查.md) 检查私密信息、测试和打包内容。本文档及 `.github` 不在 npm 运行时必要路径中；包内保留 README、技术文档、示例与测试以便审查。

## 许可

[MIT](LICENSE)。按原样提供，不对模型输出、任务质量、供应商接受请求或费用作保证。

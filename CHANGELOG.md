# 更新记录

本文件从当前发布候选版本开始记录。不追溯编造未维护版本的变更历史。

## 0.1.20

### 安全

- `/config.json` 的 POST 和 `/records/prune` 现在要求页面控制令牌（`x-turn-fold-token`），挡住其他网页直接改写插件设置或删除日志的跨站请求。令牌每安装生成一次，保存在 `~/.config/magpie/turn-fold-host.token`，由 host 注入设置页/记录页 HTML；保存设置触发的 host 重启不会让已打开页面失效。读接口仍无鉴权，令牌不是用户认证。
- `/config.json` 的 POST 另外要求 `application/json`；`/records/prune` 原有的 Origin 与 content-type 检查保留。

### 修复与行为

- digest 超过总长上限时不再从整段尾部裁剪（那会先删掉「续跑要求」）。现在按栏目优先级丢弃低优先级内容，始终保留摘要头与「续跑要求」；某一栏放不下时标注「本栏因总长上限已截断」。
- 用户指令栏标题不再写「全部保留」，改为注明条数与单条字符上限，与实际裁剪行为一致。
- 自动清理失败（如日志超过 64 MB）不再静默跳过：结果和错误写入 `/config.json` 的 `retention`，记录页显示上次自动清理时间、删除条数或失败原因。
- 自动清理改为执行后再记录结果（并用 in-flight 标记防止并发重复执行），不再先写时间戳后执行。

### 文档

- README 参数表补充 `keepRecentRuns`、`maxDigestChars`、`maxTranscriptChars`、`maxTranscriptToolOutput`、`maxTranscriptToolArgs`、`transcriptTruncate` 的实际行为、单位与缓存影响；同步更新安全说明和日志清理说明。

## 0.1.19

### 功能

- transcript 新增 `maxTranscriptToolOutput` / `maxTranscriptToolArgs`：按条截断工具输出/参数（默认 0 = 原样），在保留用户与助手正文逐字转写的同时显著缩小 prompt。
- 新增 `transcriptTruncate`（默认 `headTail`，可选 `tail` / `head`）：修复 `maxTranscriptChars` 只保头、把最近折叠轮次丢掉的问题；默认保留开头与最近折叠轮次。
- 新增 `cacheKeyAffinity`（默认关闭）：请求未带 `prompt_cache_key` 时，用稳定前缀生成 `tf-<hash>`，作为上游路由/缓存分片的提示；不覆盖客户端已有键，handoff 仍只做轮换。
- 折叠日志新增 `foldChars` 与 `foldHash`，同一 epoch 内哈希恒定，便于区分插件文本变化与上游缓存未命中。
- 设置页「高级」新增以上选项。

### 修复与性能

- transcript 去掉结尾 `</conversation-transcript>`，折叠文本严格追加：上一阶段的文本是下一阶段的严格前缀，跨 epoch 可复用整段旧转写。
- 重建函数回传 run 数、epoch、切点与折叠文本，middleware 不再为日志重复做全量 `segmentTurns` 扫描。
- 迟到的工具结果（调用在折叠区、结果在保留区）改为紧跟其调用插入折叠文本，不再追加到折叠区末尾；避免跨 epoch 顺序漂移和折叠文本前缀变化。
- 压缩请求识别对 system/developer 的扫描限制在前 128 条，避免超长历史在每个普通请求上全量扫描。

## 0.1.18

### 功能

- 新增 `recordRetentionDays`（默认 30 天，0 = 永久保留）：本机服务在启动时和运行期间每小时自动删除 Magpie 日志里超过保留期限的折叠记录行，节省日志占用。
- 记录页新增「删除记录」按钮：可按超过 1/7/30/90/365 天或全部记录手动删除，二次点击确认，完成后显示删除条数和释放的字节数。
- 设置页「高级」新增记录保留天数字段。

### 说明

- 清理只删除带 `[magpie-turn-fold]` 标记的日志行，Magpie 其他日志原样保留；因 Magpie 持有日志打开句柄，清理采用原地重写，并在改写前短暂等待日志静默。超过 64 MB 的日志会跳过清理。

## 0.1.17

### 修复

- warn 模式：达到阈值时**放行压缩请求**，只拦截普通对话。之前压缩请求也可能被 409 拦下，导致到达阈值后无法手动压缩（正撞上插件本要规避的上限问题）。
- 压缩识别改为多信号：`ctx.kind`、路径、元数据、配置前缀，以及最后一条用户消息 / 顶层 system / instructions 中的压缩短语，覆盖压缩指令不在前缀位置的客户端。

## 0.1.16

### 功能

- 支持 digest、transcript、handoff 三种历史转换策略。
- 支持 warn：在路由前达到阈值时返回需要手动压缩的 409；按模型 ID 的 provider 前缀匹配范围。
- 提供本机设置页与处理记录页，支持范围选择、记录筛选、分页及刷新。

### 修复

- 设置主机直接原子写入插件选项，避免调用会重启自身的保存命令。
- 页面在主机重载期间重试读取与保存确认，避免读取失败就重置表单。
- 补充不透明源沙箱访问 loopback 所需的显式 CSP 地址和 CORS / OPTIONS 响应。

### 发布准备

- 按实际实现重写模式、截断、缓存、作用范围与风险说明，明确 transcript 非协议级无损。
- 增加通用配置示例、忽略规则、编辑器约定、CI 及发布检查表。
- 明确披露当前本机服务无鉴权、CORS 宽松及共享配置并发写入风险；这些风险尚未修复。

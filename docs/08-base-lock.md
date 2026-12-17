# Harness 基座锁定与升级核验

当前基线为 DeepSeek Harness `dsh-v0.2.2-rc.5`（developer preview）。必须按精确 commit 复现，不跟随浮动分支或 tag 自动更新。

## 锁定锚点

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/deepseek-ai/deepseek-harness.git` |
| tag | `dsh-v0.2.2-rc.5` |
| commit | `9c2670d3bce5275e0d1610272958121af87787bb` |
| 核验日期 | `2026-12-05` |
| Node | `>=24.9.0` |
| 上游包管理器 | `pnpm@11.28.5` |

机器事实源是 [UPSTREAM.lock.json](../lwb/UPSTREAM.lock.json)。锁定便于审查和回滚，不代表上游已稳定。首次安装使用[快速开始](quickstart.md)。

## 复现与升级门禁

在独立升级分支选择精确上游 commit，先在干净临时 checkout 安装和构建。同步 lock、DSH peer 依赖及 LWB 适配代码；vendor 不得留下业务源码改动。忽略的旧构建产物应重新生成，不能以改源码兼容它们。

在项目根目录执行：

```sh
npm run setup
npm run upstream:check
npm test
npm run test:integration
```

`setup` 获取并构建锁定版本；上游安装、构建使用 `CI=true corepack pnpm install --frozen-lockfile` 与 `CI=true corepack pnpm run build`。clone 过慢时可精确 fetch tag，在专用临时 checkout 清除可再生文件后构建；不要在含未保存文件的用户 checkout 清理。

`upstream:check` 核验源码、lock、声明、UI 导出和构建。自动测试覆盖 Profile、包工作区和卸载等；集成测试用临时数据根启动真实 Host，验收加载、卸载、重载和重启恢复。通过后仍需 Web / Desktop UI 回归：普通对话、工作区、归档、附件、官方面板、包内会话及反复加载。

必须复核的版本接缝：

- Loader 组与异步释放、浏览器 `modules.entries.sync()`、Profile 组合、当前 Config / 设置接口。0.2.2 同步 Cordis Core 4.1.0、Loader 1.1.0、Include 1.1.0：`EntryTree.write()` 改为 `commit()`，LWB 未调用写接口；`EntryGroup.create()` 仍返回 entry id，`remove()` 改为先反注册再释放。
- `ui-workspace` 座位、owner props 顺序、`shell.overlay` children 归属、cwd 投影与 sidebar 变量。
- `ui-plugin-manager` 的 `sidebar.panellist` / `main` 配对、AppFrame 默认对话和 layout 方法。
- 官方右栏可见性、`main.conversation` 优先级覆盖、`uiSession.adapter.current` 与独立 composer。
- Desktop 内存入口策略的精确 `needsWelcome` 谓词和调用点。0.2.2 把该函数从 `main.ts` 移到 `welcome-api.ts`，构建后必须重新核对谓词与调用次数。
- 桌面未签名打包：上游 `electron-builder-config.mjs` 的 unsigned 分支与 `prepare-dsh.ts` 的签名准备块。上游自 0.2.1 起原生支持未签名构建，适配器只应保留 LWB 自己的便携包差异；替换文本失配必须失败，不能静默跳过。
- 能力包 AI 执行接缝：`subagents.startActivation`、`Agent.followup` / `whenIdle` / `cancel`、`AgentRegistry.create` / `get`、`SessionController.create` / `selectModel` / `prompt`，以及 `dsh-tools` / `dsh-llm` / `dsh-typert-protocol` 的导出。详见下一节。
- 包内会话的模型选择：**0.2.2 把 `agent/request` 标为已弃用，并硬性拒绝在该瀑布里改 provider / model / 推理强度**——步骤开始前已由 `agent/pre-step` 快照了选择，请求与它不一致就直接关掉该回合（`agent/request proposed "…" after step preparation fixed "…"; use agent.model.select() before step preparation`）。LWB 的包内会话因此改走公开的 `Agent.model.select()` 记录本会话的路由：它写 `model/selection` 而不改部署默认，正好补上 `SessionController.selectModel` 做不到的那一半（后者会顺手保存普通对话的全局默认）。受限会话（`tools: 'none'`，一个模型下一盘棋、答一道题）如果没记录选择，会静默跟随 profile 的默认模型；`agent/request` 现在只调 controls（输出上限、工具集）。
- `llm-pi-ai` 配置档案：0.2.2 升级到 pi-ai 1.3.0，默认输出上限从 32,768 变为 128,000、默认上下文从 262,144 变为 1,000,000。LWB 只继承流空闲超时和图片预算；**请求输出预算交给 ATS**（默认 131,072、基础冻结 32,768、实际结算，见[账号与模型服务](40-lwb-account-model-and-media-services.md)），客户端不声明 `defaultMaxTokens` / `max_tokens`，也不随上游默认值移动。
- Session 投影：0.2.2 的 `SessionProjectionUpdate` 从单键帧改为 `changes[]`，`SessionController.projections()` 的读取形状不变；LWB 只读取基线值，不消费控制流帧。
- Schedule：0.2.2 改成宿主级任务管理器。`create(request, actorSessionId?, signal?)` 接收带类型的 `timing` 与显式 `target`；按 Session 绑定的 `list` / `delete` / `update` 已移除，改由 `catalog()` / `view({ id })` / `edit({ id, action, patch })` / `history({ id, limit })` 按 id 寻址。LWB 的包级 `schedule` 门面保持「绑定本包 Session」的契约，在内部完成 target 与 ownership 映射。


### 能力包 AI 执行接缝

`npm run upstream:check` 现在会 import 锁定版本的 built 模块并检查下表；任何一项改名都会在升级门禁失败，而不是等到用户点“生成”才报错。

| 能力包用法 | 依赖的 DSH 表面 | 检查方式 |
|---|---|---|
| 结构化生成 | `SubagentRuntime.startActivation()`（0.2.1+；0.2.2 起 spec 字段扁平）或 `start()`（0.1.x） | built prototype |
| 多轮创作 / 修复 | `Agent.followup()` / `whenIdle()` / `cancel()` | `dsh-agent` 的 `runtime-types.d.ts` |
| 多轮会话事件 | `Session.seq` + `ctx.on('session/event')`；`Session` 不再有 `.events` | built prototype + 带抛错 getter 的 pack fake |
| 消息来源 | `source.kind` 必须是生产者自有 kind；v4 拒绝 `plugin`，LWB 用 `lwb` | v4 row admission 双向自检 |
| 包内会话 | `AgentRegistry.create/get`、`SessionController.create/selectModel/prompt` | built prototype |
| 包内会话的模型 | `Agent.model.select()` / `current()`（不改部署默认） | built `AgentModel` 行为自检 + `agent/request` 路由守卫 canary |
| 结构化 schema / 工具 | `dsh-tools.assertObjectJsonSchema` / `defineTool` | built export |
| 流式投影 / 消息 | `dsh-llm.createUserMessage` / `expandAssistantStream` | built export |
| 包网关 | `dsh-typert-protocol.Remote` / `TypertRemoteService`（由 `pack-sdk/gateway.mjs` 独占，能力包不直接 import） | built export |

官方迁移说明（锁定版本内）：

- [subagent activation 选项](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/upgrade-guide/v0.2.1-rc.2/subagent-activation-options/guide.zh.md)：`SubagentActivationSpec` 直接接受 `prompt` / `parent` / 执行设置，嵌套的 `request` 已移除；已有任务对象时用 `...task` 展开，`label` / `signal` 放在展开之后。
- [subagent activation 迁移](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/upgrade-guide/v0.2.1-alpha.1/subagent-activations/guide.zh.md)：`ctx.subagents.start()` / `startContinuable()` → `startActivation()`，并显式选择 `delivery`；`result` 在清理后结算，先检查 `stopReason`，再用 `dispose()` 处理取消和清理失败。
- [subagent preset 组装](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/upgrade-guide/v0.2.1-alpha.1/subagent-preset-composition/guide.zh.md)：`persona` / `toolFilter` 已从 `SubagentStartRequest` 移除；需要这两项的调用方改用 `agentPreset`。

**2026-10-19 事故记录**：DSH 0.2.1-rc.2 把 `subagents.start(name, request)` 换成 `startActivation(spec)`，并让本地 Activation 在首轮 idle 后自然结算并 dispose 子代理。口播包仍调用旧方法，守卫把“方法不存在”误报成“当前环境不提供子代理执行接缝”，所有生成在约 40ms 内失败。修复把差异收敛在 `lwb/pack-sdk/dsh-execution.mjs`：

- 结构化生成走 `startActivation`（`delivery: 'caller'`，不向父会话注入完成通知），同时保留 0.1.x `start` 分支；
- 多轮视频创作不再使用子代理，而是在 `scope.withAgent()` 创建的 LWB 自有根 Agent 上执行 `followup` / `whenIdle`，因此修复轮和 max-token 续写仍发生在同一会话；
- `assertDshExecution` 在能力包加载时检查接缝，失败信息包含缺失的方法名和升级提示，不再等到生成时；
- `upstream:check` 增加上述 built 方法面断言，单测改为 mock LWB 执行契约而不是某个 DSH 版本的服务形状。

**同日第二个断点**：上述修复让视频导演成功启动后，多轮执行器又读 `agent.session.events.length`，而 DSH 0.2.1 的 `Session` 已不再暴露 `.events`，视频创作在 `directing` 阶段、第一次模型请求之前直接抛 `Cannot read properties of undefined (reading 'length')`。修复为：用 `agent.session.seq` 做轮次 boundary，用已经注册的 `ctx.on('session/event')` 捕获 `turn/end` / `assistant/message`，不再回读 Session 历史；单测的假 `Session` 改成 0.2.1 形状（只有 `seq`，读取 `events` 直接抛错），防止同类问题再次被宽松 fake 掩盖。`Session.snapshotEvents()` / `ownEvents()` 今天仍可用，但已标记为“禁止新增调用”，不作为修复方向。

**同日第三个断点**：`Session.events` 修好后，视频导演的首个 `followup` 又被 Session format v4 拒绝：`format v4 message requires a producer-owned source kind`。旧代码把插件提示写成 `source: { kind: 'plugin', plugin: packId }`，而 v4 明确拒绝 catch-all 的 `plugin` kind，要求每个生产者使用自有 kind。修复：LWB 使用 `source: { kind: 'lwb' }`；`upstream:check` 用真实的 `assertV4RowAdmission` 双向自检（`lwb` 必须通过、`plugin` 必须被拒绝），单测断言 followup 的 source kind 为 `lwb`。三条断点都属于同一类问题：**不能拿旧版 DSH 的对象/消息形状去 fake 新版宿主**。

**同日第四个问题（provider 内容审核，不是 API 断点）**：「内容安排 → 立即执行」在选题阶段收到 Bailian `data_inspection_failed`；原因是选题 prompt 把 423 条、17 个来源的原始信号全部送入，其中热榜/日报条目触发百炼输入审核。这类错误重试同一批信号不会改变结果。`runTopicGeneration` 现在在首次命中该错误后按固定阶梯降级：**首次保持全部来源的全量最新信号**；之后按 AI 日报、社交热榜优先逐个移除来源，保留来源仍发全量信号；最多移除 8 个来源，再做一次不带渠道信号的诊断；每次尝试记录来源、信号数、子会话与错误，全部失败时提示调整账号定位/角度/历史候选或更换模型。非内容审核错误不重试。见[口播指南](spoken-video.md)。（该阶梯在 2026-12-14 移除「AI 内容日报」后少掉第一档，现从社交热榜开始；其余行为不变。）

**2026-12-05 升级记录（0.2.1-rc.2 → 0.2.2-rc.5）**：上游 10 个发布版本、约 7 周跨度。运行接缝的破坏面比 0.2.1 那次小，但**不是改版本号即可完成**：

- **Activation spec 扁平化**：0.2.2 的 `SubagentActivationSpec` 把 `prompt` / `parent` / `agentOptions` / `outputSchema` 从 `request` 上移到顶层。`lwb/pack-sdk/dsh-execution.mjs` 改为 `...request` 展开，`label` / `signal` / `delivery` 保持显式；口播执行器单测同步改为断言顶层字段。不改会在第一次结构化生成时失败，而方法存在性守卫不会提前报错。
- **Node 门槛**：0.2.2 要求 Node `>=24.9.0`。根 `engines`、lock、文档统一为 `>=24.9.0`；本机与构建使用 Node 24.22.3（直接对齐 0.2.3-alpha 的 24.22.3，少一次迁移）。
- **依赖同步**：Cordis 4.0.5 → 4.1.0、Loader 1.0.6 → 1.1.0、Include 1.0.10 → 1.1.0、Schemastery 3.18.5 → 3.19.0、pi-ai 1.1.0 → 1.3.0；bundle / pack-sdk / 口播包的 peer 全部对齐 `0.2.2-rc.5`。
- **输出上限交给 ATS**：pi-ai 1.3.0 把默认输出上限抬到 128,000、默认上下文抬到 1,000,000。LWB 不再在 profile 里固定 32,768；请求不声明 `max_tokens`，由 ATS 默认 131,072，预冻结按 32,768 基础预算、结算按实际用量。
- **侧栏座位契约**：0.2.2 的 Workspace browser 通过 `sidebar.workspaces` 的 seat-level `useSectionScroller` hook 绑定列表滚动，而该 hook 的声明平时由 `ui-sidebar` 提供。LWB 停用 `ui-sidebar` 并自己声明座位，因此必须同时提供 `inject.hooks.sectionScroller` 与 render 的 `hookContext`；缺任一项会让整个侧栏 region 以 `useSectionScroller is not a function` 崩溃。`upstream:check` 已加入这一对配对的静态门禁。
- **已验证未变**：13 项 UI 座位 / owner props / 主面板 / cwd 投影检查全部通过；未签名打包的 13 条上游断言全部通过；Loader `builtins.group`、`group.create/remove`、`clientModules.graph()` 形状、Session `seq` / `session/event`、v4 消息来源规则、`tools.register/restrict`、`Agent.followup/whenIdle/cancel`、`SessionController.create/selectModel/prompt`、`dsh-llm` / `dsh-typert-protocol` 关键导出均保留。
- **构建后复核**：`needsWelcome` 已从 `main.ts` 移到 `welcome-api.ts`，`upstream:check` 与桌面入口策略按 built `main.js` 重新核对；新增的侧栏 terminal 行在 LWB 停用官方 `ui-sidebar` 后不出现，属于产品取舍，不是加载错误。

**2026-12-05 端到端验收**：Web 真实 Host 在临时数据根加载全部 4 个能力包，逐个打开 8 个口播菜单及模型测评 / 鱼池 / 竞技台主页面，账号登录、场景任务模型选择、普通对话（LWB 模型适配器）与结构化账号定位生成（`startActivation` 扁平 spec + `structured_output` 工具）均通过；卸载 / 重新加载 / 重启恢复与数据保留通过；浏览器控制台零错误。`npm test` 985 项（979 通过、6 跳过、0 失败），`npm run test:integration` 真实 Host 验收通过，`upstream:check` 通过；桌面打包只执行了配置计划（`package:plan`），未产出安装包。

升级时除 `npm run upstream:check`，还要跑 `npm test` 和 `npm run test:integration`；打包后按[开发入门](develop-a-pack.md#3-加入真实业务能力)的 AI 任务清单，至少各跑一次结构化生成与多轮创作（最低成本模型或 stub 均可）。

失败时修正当前 LWB 接缝，不静默打补丁或回退旧 API。架构见[总体架构](01-architecture.md)，UI 约定见[能力包契约](12-capability-packs.md)。付费模型/媒体、计费和签名发行需单独验收；历史测试数量不代表当前结果。

## 数据与回滚

更新前停止 Host，备份完整 `lwb/local/` 及环境变量指定的其他状态目录。回滚恢复匹配的代码、上游构建和数据副本；只回退 Git commit 不回退数据格式。

普通附件在 `DSH_HOME/attachments/`，业务产物在包工作区 `data/`，无旧 `.lwb/uploads/` 回退。见[运行数据目录](31-runtime-data-layout.md)。过去升级记录从[历史摘要](history.md)追溯，Desktop 发行边界见[双端说明](37-desktop-parity.md)。
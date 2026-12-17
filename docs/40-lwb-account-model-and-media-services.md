# LWB 账号、文本模型与场景服务接入

本文维护当前 LWB 账号、文本模型及媒体服务契约。清单与会员包接入见[能力包契约](12-capability-packs.md)。DSH 账号与 LWB 账号独立，登录 LWB 不是启动工作台的前置条件。公开核心与能力包不包含 ATS 私有供应商凭据、价格或计费实现。

## 产品行为

- 基础对话继续使用 DSH 原生模型选择器。登录 LWB 后新增「LWB 模型服务」来源，客户端展示 ATS 目录返回的六个真实模型（千问 3.8 Max / 千问 3.8 Flash / DeepSeek V4.1 Flash / GLM 5.3 / Kimi K3 / MiniMax M3）；只有服务端确认可用的模型进入可选模型列表。
- 设置增加「场景任务默认模型」。默认「跟随 DSH 默认模型」，也可指定独立模型，包括官方、自定义和 LWB 来源。独立选择覆盖各场景包的文本任务、视频 Agent、子任务和定时任务，不改写 DSH 对话的默认模型。
- 「场景任务默认模型」的候选按路由标注凭据可用性（未配置凭据 / 凭据状态未知），**只提示不禁止**：可以先保存尚未配置凭据的模型再补齐配置。若生效路由可证伪缺凭据，定时任务表单会给出警告，轮次开始前直接失败并写明路由与凭据引用，不再空跑到选题阶段。账号、设备或 OAuth 认证的路由不标注。
- 新任务捕获模型选择，进行中的任务和其子任务不随设置变更切换模型。配音、字幕、封面生图服务仍在各自模块选择，不受文本模型设置控制。
- 配音字幕的「连接配置」和发布的「封面生图配置」都显示「LWB 账号 / 百炼」页签，每次打开先展示 LWB 账号。浏览页签不会覆盖已保存的服务来源，需要点击使用/保存才切换。
- 新安装默认服务来源为 LWB。已保存的百炼来源及密钥继续有效。百炼页签保留手动 API Key，并提示当前默认地址适用于中国内地华北 2（北京）地域；其他地域密钥不能直接套用当前地址。
- 登录后显示邮箱、可用积分、会员等级及服务状态，支持跳转购买积分/会员；未登录时可跳转设置登录。经该入口返回场景页，保留当前组件和未提交草稿。会员购买列表只包含 ATS 允许下单的付费套餐。注册默认的 `free`、`trial` 以及月费为 0 的套餐是账号身份和配额，不进入购买卡片，也不提供支付宝支付。付费套餐从付款日起算一个自然月；已有付费套餐未到期时，续费从该到期日顺延。注册时写入的长期 free 记录不参与顺延，也不覆盖已生效的付费套餐。
- LWB 账号卡片始终显示一条说明：不登录 LWB 账号也能使用工作台（对话、DSH 系统设置、自带凭据 BYOK 均不需要登录），LWB 账号主要用于加载部分场景能力包以及使用这些能力包对应的语音服务和图片服务。登录始终可选，不是启动前置条件。
- 账号状态在前台每 15 秒及重新聚焦时同步，媒体任务结束、付款成功后额外刷新。网络失败显示错误而不伪造退出；刷新令牌被拒绝时清除登录。付款成功的那次读取不复用付款前已在途的刷新，避免把付款前的积分快照当作到账结果。
- 订单横幅由 ATS 的 `terminal` / `shouldRefreshAccount` 决定收尾：`terminal` 为真即停止轮询并按状态展示结果，`shouldRefreshAccount` 为真才重新读取账号；缺少这两个字段的旧 ATS 回落到按状态名判断。待支付每 2.5 秒轮询一次，预算 12 分钟（Host 收银台页面有效期 10 分钟，超出后横幅转为「查询超时」并保留手动检查）。支付成功后横幅 8 秒自动消失，成功态按钮为「完成」，其余状态为「清除订单」；「清除订单」只收起横幅，不刷新账号、不取消订单。

## 模型与上线前提

公开客户端直接使用 ATS 目录里的真实模型 ID，不再有档位别名或服务端模型映射。

**这份清单由 ATS 下发，客户端没有模型白名单。** 选择器读的是 `/api/v2/lwb/catalog`，ATS 侧改数据（新增/下架/隐藏模型）后，工作台下次读取目录即生效，不需要发客户端；客户端只按目录里的 `available`、`contextWindow`、`maxOutputTokens`、`supportsVision`、`supportsTools` 渲染与路由。

当前 ATS 目录写入的可见集合（按 ATS `sortOrder`）：

| 客户端 ID | 上下文窗口 | 最大输出 | 输入模态 |
| --- | --- | --- | --- |
| `qwen4-max` | 1,000,000 | 131,072 | 文本 + 图片 |
| `qwen3.8-max` | 1,000,000 | 131,072 | 文本 + 图片 |
| `qwen3.8-flash` | 1,000,000 | 131,072 | 文本 + 图片 |
| `deepseek-v4.1-flash` | 1,000,000 | 393,216 | 文本 + 图片 |
| `glm-5.4` | 1,048,576 | 131,072 | 纯文本 |
| `kimi-k3.1-pro` | 1,000,000 | 1,048,576 | 文本 + 图片 |
| `MiniMax/MiniMax-M4` | 1,048,576 | 131,072 | 文本 + 图片 |

`maxOutputTokens` 与 `contextWindow` 由 ATS 按官方能力口径下发，客户端原样展示。**请求的 `max_tokens` 由 ATS 统一补**：客户端不传时，ATS 默认填 131,072，再按模型自身上限和静态上下文规模夹取（不再用字符估算的 prompt 去减）；显式传入的值也会被夹到 131,072。ATS 的预冻结只按 32,768 的基础输出预算计算（prompt 估算把图片按固定 token 预算计，不按 base64 字符数放大），结算按实际用量，超出「冻结 + 可用余额」的部分记为 `shortfall_points`，不会把账户扣成负数。LWB 客户端因此不再在模型信息里声明请求默认 `defaultMaxTokens`，也不在请求里填 `max_tokens`；profile 的 `defaultMaxTokens` 只作为目录缺失时的能力回退。

可用模型要求模型启用、有生效计价记录、支持流式和工具调用。封面默认模型由 ATS 的 `LWB_COVER_MODEL` 管理（代码默认 `qwen-image-3.0`）；客户端不能指定 LWB 封面的真实模型。

先部署 ATS 接口与迁移，再发布客户端。旧 ATS 缺少目录接口时，账号仍可登录/购买，服务面板明确提示更新 ATS。历史接口可用性核查见[历史摘要](history.md)，不替代真实生成与计费验收。

## 服务端契约版本

客户端只调用 ATS 的 v2 契约：路径常量集中在 `lwb/pack-sdk/ats-endpoints.mjs`，主机传输层（`lwb/dsh-bundle/ats-client.mjs`）把原生能力的 `{ requestId, code, message, data }` 统一包络拆成 `data` 后再交给能力包，能力包永远不面对线格式。三类失败有各自的产品化文案，不再把服务端的英文原文透给用户：

| 服务端回答 | 客户端行为 |
| --- | --- |
| `404`（v2 路径不存在） | 「LWB 服务端版本过旧（缺少 v2 接口），请先升级 ATS 服务。」 |
| `410`（旧命名空间已下线） | 「LWB 服务端已下线旧接口，请更新客户端与服务端版本。」 |
| `402`（积分不足） | 「LWB 积分不足，请购买积分后重试。」并为调用方保留 ATS 的 `code` |

LWB 账号与全部能力调用只走 `/api/v2/**`；桌面更新仍走 ATS 保留的 `/api/desktop/*` 生命周期通道。`/api/lwb/*` 旧引导通道保留为过渡别名，工作台不再依赖它。

**模型目录由 ATS 数据驱动（2026-12-14 起）**：ATS 的 `offering_models.lwb_visible`（默认可见）决定一个对话模型是否进入工作台目录，管理接口 `PATCH /api/admin/models/{id}` 传 `lwbVisible` 即可切换，价格页也会显示「LWB 可见/隐藏」。客户端不缓存白名单；登录后读取目录，选择器与「场景任务默认模型」同时更新。ATS 目录里不满足「启用 + 有生效价格 + 流式 + 工具调用」的模型会带 `reason` 返回但不会被展示；把模型行本身禁用则会连同公开 API 一起下线。「场景任务默认模型」卡片只解释服务状态的缺口（服务暂未开放、计价未配置）——模型自身缺工具调用或流式能力时，工作台永远无法把它用作场景任务，因此不再列出来占用版面（2026-12-14 起，按目录里的 `supportsTools` 判断，不做文案匹配）。

**模型白名单口径（2026-12-07 确认）**：旧 `/api/lwb/v1/chat/completions` 曾在服务端把模型锁死到目录里的 6 个；v2 公开对话 `POST /api/v2/chat/completions` 不再有这层限制，同一把托管 Key 可以调用全部 11 个文本 offering。产品决定接受这个差异：Key 属于登录用户本人、花的是用户自己的积分，客户端仍只展示并路由目录返回的 6 个模型，服务端不再额外加 Key 级白名单。

**旧档位迁移**：`lwb-fast` / `lwb-balanced` / `lwb-ultimate` 已废弃。启动时 `prepareLwbProfile` 会把 profile 补丁层的 `agent-default-model` 与 `settings/task-model.json` 里的旧档位改写为新模型（分别映射到 `qwen3.8-flash` 与 `deepseek-v4.1-flash`），幂等且只改写 provider 为 `lwb` 的条目。历史会话日志也记录了旧档位，但它们是拼接的 zstd 多帧、Node 的 zlib 只解第一帧，因此不改写；打开这类历史会话需要重新选择一次模型。

## 运行时边界

```text
Web / 官方 Desktop → 同一 LWB client 和场景包
  ├─ 基础对话 → DSH LlmAdapter → LWB 模型 → ATS 原生计费代理
  ├─ 场景文本 → 场景默认模型 → DSH Agent / Subagent
  └─ 媒体 → 包作用域 account.open(service) → ATS 任务服务
```

DSH 源码保持原样。LWB 通过官方公开的 LlmAdapter、PiAiAdapter、Loader 和账户/模型事件扩展，原有动态注册、加载、卸载及包工作区保留。公开代码只维护这一份；服务端模型映射、凭据和计费实现位于 ATS 私有仓库。

Host 私有凭据库保存两个独立条目：`lwb-ats-session`（登录会话）和 `lwb-ats-service`（服务 API Key）。ATS 为 LWB 创建或复用名为「LWB 客户端」的 Key，与 Fu-Claw 独立；依然受账号套餐的 API Key 数量上限约束，不额外提高配额。

浏览器只能读取账号、目录、服务状态。场景包得到的服务句柄仅包含 `userId` 和受限 `request`；按 manifest 的 `requiredServices` 和服务路径白名单调用，不接触 JWT、服务 Key 或上游百炼 Key。注销、切换账号、卸载包会取消对应本地调用。已提交云端任务可能已产生费用，本地取消不保证远端撤单/退款。

媒体任务在提交时记录 `lwbUserId`；排队执行时校验所属账号，自动字幕沿用配音任务的账号。跨账号不能继续扣费。付费 POST 不自动重试；服务 Key 被拒绝后清除缓存，由下一次显式调用重新获取。下载签名音频/图片时不附带 ATS Authorization。

开发阶段不迁移旧 `scitiger` 手工云端 Key；现在的云端方式统一是 `lwb` 账号。百炼 BYOK 和独立配置的 legacy 媒体服务保留。

## ATS 接口

| 接口 | 认证 | 用途 |
| --- | --- | --- |
| `GET /api/v2/lwb/catalog` | ATS JWT | 模型/媒体服务可用性、最低积分 |
| `POST /api/v2/lwb/bootstrap` | ATS JWT | 创建或复用 LWB 专用服务 Key，仅 Host 使用 |
| `POST /api/v2/chat/completions` | API Key | OpenAI 兼容对话，进入 ProxyService 计费/流式处理 |
| `POST /api/v2/lwb/cover-images` | API Key | 服务端确定模型，同步返回图片（裸响应，不套 v2 包络） |
| `POST /api/v2/audio/speech` | API Key | 创建配音异步任务，`202` 返回 `{ jobId }` |
| `POST /api/v2/audio/transcriptions` | API Key | 创建字幕异步任务，`202` 返回 `{ jobId }` |
| `GET/POST /api/v2/voices`、`DELETE /api/v2/voices/{id}` | API Key | 账号音色库：列出平台与自有音色、用参考音频复刻、删除释放配额 |
| `POST /api/v2/media/audio-uploads` | API Key | 上传临时音频，返回 `{ assetId, expiresAt }` |
| `GET /api/v2/jobs/{jobId}` | API Key | 统一的异步任务查询（tts / subtitle / image_edit / video_generation） |
| `POST /api/v2/web/search` / `fetch` | API Key | 联网搜索与抓取（非 DeepSeek 账号模型的会话使用） |

音频、字幕与上传都走 `/api/v2`；异步任务只有一个查询入口 `GET /api/v2/jobs/{jobId}`，状态词为 `queued` / `running` / `succeeded` / `failed` / `canceled`，配音结果显示在 `result.audio_url`，字幕分段在 `result.subtitle_segments`。

`/api/lwb/catalog`、`/api/lwb/bootstrap`、`/api/lwb/cover-images` 三个旧路径在 ATS 侧仍作为过渡别名存在，工作台不再调用。`status().entitlements` 仍为 `null`，尚无独立的逐包权益端点。能力包要启用会员校验，在 manifest 声明 `access: { account: 'lwb', membershipRequired: true }`：Host 读取 ATS 会员套餐、状态与到期时间，在加载及业务请求时拒绝不符合条件的账号。当前五个随包能力包都没有声明它。会员状态短暂缓存，账号变化或刷新会失效；客户端菜单只显示结果，不是权限事实源。会员与服务购买不授予公开源码的商业使用权。

## 验证与维护

```sh
npm test
npm run test:integration
node lwb/upgrade/account-smoke.mjs
node lwb/upgrade/account-smoke.mjs --desktop
node lwb/upgrade/account-smoke.mjs --catalog-unavailable
node lwb/upgrade/account-smoke.mjs --desktop --catalog-unavailable
```

账号集成验收使用临时产品目录和本地假 ATS，真实启动 DSH Web 或官方 Desktop。它验证登录/退出、模型注册、独立场景模型、凭据不外泄及百炼设置保留。桌面验收需先具备官方构建产物，等同 `start:desktop` 前提。

`--serve` 可保留临时环境用于人工页面验收，终端输出临时 `qa.json` 路径；测试账号 `qa@example.test`，测试密码 `local-only-test`。按 Ctrl+C 停止并清理。假服务只提供验收响应，不代理生产请求。

另有本地 HTTP SSE 测试验证官方适配器的文本流和工具调用协议；它不代表生产供应商实际调用已验证。生产发布后仍需受控验收模型对话、工具调用、音频、字幕、图片和计费结算。

## 已登录但场景服务不可用

登录、积分和会员接口可用，不代表 LWB 新增的服务目录已发布。若设置页显示账号信息，同时提示更新 ATS，检查 `GET /api/v2/lwb/catalog` 是否可用。接口缺失时需要部署 ATS 的 LWB 接口，重复登录不能解决。

配音页和封面页必须分别表达登录状态与服务状态：已登录时显示服务端错误或维护原因，不再统一提示重新登录或配置 API Key。账号错误及服务错误变化会触发连接状态刷新。配音服务选择仅从当前可用来源中选择，已保存的首选来源不可用时不会阻止另一个可用来源，也不会因此改写已保存偏好。

正常状态使用「已就绪」及「LWB 服务已就绪」提示，说明调用服务按实际用量扣除积分；配置页同时展示当前默认服务及确认切换的操作说明。设置页引导前往「场景能力包」查看和管理，不再显示等待服务端接入的占位文案。此文案不代表独立的逐包权益端点已经实现。

`--catalog-unavailable` 模拟登录、会员、积分正常但目录接口缺失的情况，验证 Web 和官方 Desktop 保留登录状态并返回明确的服务错误。

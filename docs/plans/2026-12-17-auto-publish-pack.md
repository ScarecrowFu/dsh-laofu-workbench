# 多平台自动发布 · 场景能力包

实施方案 v1（只做设计，不落码）。日期：2026-12-17。

## 0. 一句话

把 `~/Documents/03_自媒体/自动发布` 里那套「素材契约 + 真人节奏浏览器脚本 + 平台踩坑知识」，
收成一个新的能力包 `auto-publish`：**在发布前把一件作品体检干净、在到点时替用户把视频传上去并设好定时**，
发布这一步本身仍然是用户点的那一下。

它不是「第七个发布脚本」，而是把现有 11.5k 行脚本从「agent 读文档、临时决定调哪个脚本」，
重排成「工作台里一条可预演、可续跑、留证据的发布任务」。

## 1. 被接入的东西到底是什么

### 1.1 资产盘点

`/Users/alanfu/Documents/03_自媒体/自动发布/.workbuddy/skills/multi-platform-publish/`

| 资产 | 规模 | 实质 |
|---|---|---|
| `scripts/*_publish.js` | 8 477 行 / 6 个平台 | 用类 Playwright API 驱动创作者后台的确定性流程 |
| `scripts/publish_*.py` | 3 121 行 | 参数解析 + 日期换算 + 平台约束校验 + 把 `publish.json` 注入 JS + 调 `ego-browser` |
| `scripts/prepare.py` | 836 行 | 从 EP 目录启发式抽出标题/简介/标签，按像素比例给封面分类，产出 `publish.json` |
| `SKILL.md` | 1 006 行 / 40 条铁律 | 平台行为契约 + 失败判定 + 续跑语义 |
| `references/*.md` | 3 592 行 / 6 份 | 每个平台的 DOM 对照、步骤、踩坑、验收信号 |

### 1.2 现在的运行模型

```
人 / agent
  └─ 读 SKILL.md 与 references
      └─ python3 publish_<平台>.py <EP目录> [--schedule] [--space]
          └─ 读 publish.json → 注入 __INPUT__ → 拼出整段 JS
              └─ ego-browser nodejs（stdin 传脚本）
                  └─ taskSpace() 打开用户已登录的浏览器 → 逐步 STAGE → FAILED_AT / DONE
```

三个隐含前提，决定了接入方式：

1. **执行是确定性的，决策是人的**。脚本里没有一次 LLM 调用；判断都在 40 条铁律和 `--dry-run` 里。
2. **知识耦合在 DOM 上**。`selectArea-*`、`span.topic`、`xhs-publish-btn` 这类选择器是平台私有事实，
   平台改版即失效——这部分不是「代码」，是**会腐化的资产**。
3. **一次发布跨几十分钟**。800MB 片子传到 26% 不能算完（铁律 18），上传超时要靠 `--space` 续跑。

### 1.3 六个平台的差异（从 SKILL.md §8 抽出，会成为包内数据）

| | YouTube | 抖音 | B站 | 视频号 | 小红书 | 快手 |
|---|---|---|---|---|---|---|
| 封面 | 16:9 | 4:3 + 3:4 | 4:3 | 3:4 + 4:3 | 3:4 | 3:4 |
| 标题上限 | 100 | 30 | 80 | 无标题框（短标题 10） | 20（实测 23） | 无标题框 |
| 正文上限 | 5000 | 1000 | 2000 | 1000 | 1000 | 500（含标题+话题） |
| 标签 | 简介内 `#` | ≤5，描述内联 | ≤10，**词库校验** | 逐字 type + 空格 | 真实话题 chip | ≤4，超了 HTTP 仍 200 |
| 归档 | 播放列表 | 合集（严格匹配） | 合集（分区必选） | 合集 + 课程链接 | 合集 | 合集（审核中不入） |
| 定时窗口 | 3 个月 | 2h ~ 14 天 | 5min ~ 15 天 | 脚本按 30min ~ 30 天 | 10min ~ 14 天 | 同左 |
| 定时粒度 | 分钟 | 分钟 | **5 分钟** | 分钟 | 1 分钟 | 分钟 |
| 特有步骤 | 可见性 | 双封面 | 分区 + 带货商品（跨域 iframe） | 两层原创弹窗 + **再点一次发表** | canvas 按钮 + 裁剪比例 | toast 才是真失败信号 |

## 2. 工作台这边已经有的接缝

不需要新造底座，下面每一条都是既有实现：

| 需要的能力 | 现成入口 | 出处 |
|---|---|---|
| 包身份与市场 | `lwb-pack.json` + `registerLwbPack` | `lwb/pack-sdk/index.mjs` |
| 专属工作区 | `ctx.lwbPackServices.forPack(id).context().workspacePath` | `lwb/dsh-bundle/pack-services.mjs` |
| 页面 ↔ 后台 | `LwbPackGateway` + `declareRemotes` + `ui.api('autoPublish')` | `lwb/pack-sdk/gateway.mjs` |
| 长任务推送 | `declareRemote(..., { mode: 'stream' })`（先例 `followExecution`） | `lwb/packs/spoken-video/gateway.mjs:117` |
| 浏览器探测与登录 | `scope.browser.status()`（ego 是否可用 / profile 列表）/ `.open()` | `lwb/dsh-bundle/pack-browser.mjs` |
| 浏览器执行（本方案用） | 自起 `ego-browser nodejs [--session] [--timeout-ms]`，脚本经 stdin 传入 | 现有 skill 的做法，原样保留 |
| 浏览器执行（降级备用） | `node pack-browser.mjs run --dir <dir> <script.mjs>`，脚本里直接有 `page/context/browser` | 同上 `runScript` |
| 断点续跑的原型 | ego 的 space + Page label 跨 round 稳定，`task.tabs()` 能看到还开着的页 | `ego-browser skill`「Continuing across rounds」 |
| 本地定时 | `scope.schedule.create/list/update/delete`（DSH 持久任务，冷会话可恢复） | `pack-services.mjs:329` |
| 包内 agent | `scope.withAgent(...)` + `createDshExecutor(..., true)` | `lwb/pack-sdk/dsh-execution.mjs` |
| 模型面工具 | `ctx.tools.register(defineTool(...))` | `spoken-video-media-tools.mjs` |
| 账号/登录 UI 先例 | yuchi `BrowserCard`：ego profile 选择 + 「打开她的浏览器」登录 | `lwb/packs/yuchi/client.js:3356` |

**两个关键发现**：

1. `pack-browser.mjs` 的注释回答了「为什么是脚本而不是 browser-use 预设」——attach 模式被会话长期独占，
   两个任务第二个没浏览器。这正好对上发布场景（一个账号同一时刻只能有一个发布），
   也说明**不要用 agent 点网页当主执行器**。它同时提供了 ego 探测/登录入口，和一条 CDP 降级通道。
2. 现有 skill 的 ego 脚本是**自起进程、stdin 传脚本**，没有经过 `pack-browser.mjs`。
   v1 沿用这条路径（登录态和环境都已经被验证过），`pack-browser.mjs` 只取探测与登录，不取执行。

## 3. 六个必须做的判断

### J1 包边界：这是发布执行器，不是内容生成器

`spoken-video` 已经有「发布」菜单，产出标题 / 文案 / 描述 / 标签 / 横竖封面提示词。
新包**不得**再做一套文案生成与封面生成，否则两个包的发布资料会各说一套。

- 新包消费：`spoken-video` 项目的产物（成片 + 封面 + 文案），或外部 EP 目录，或手工填一张契约。
- 新包负责：按平台约束改写与校验、上传、设归档、设定时、留证据、失败归因。
- 未来反向：`spoken-video` 的「发布资料」页加一个「去发布」按钮，跳到本包并带上 projectId。

### J2 执行引擎：确定性脚本为主，agent 只做三件事

| 谁 | 干什么 | 理由 |
|---|---|---|
| 脚本（driver） | 上传、填表、设封面、设归档、设定时、核验 | 20 分钟的流程不能靠模型逐步决策：慢、贵、不可复现 |
| 结构化 agent | 每个平台的文案适配（限长、话题数、词库内替换、标题标点） | 这是语言问题，不是 DOM 问题 |
| 结构化 agent | 失败归因：读 STAGE 日志 + 截图 + 平台知识 → 「原因 / 下一步 / 能不能续跑」 | 40 条铁律本来就是给人看的诊断规则 |
| 包内会话（可选） | 平台改版后的「探索模式」：agent 在浏览器会话里试新选择器，成功后写回驱动 | 只在脚本失效时用，不是日常路径 |

**不做**：让 agent 逐字点网页来完成一次完整发布。upload 阶段它会在第 200 步丢掉上下文。

### J3 浏览器通道：以 ego lite 为主，Chrome 只作降级

> v0 判断修正：上一版写「默认用包自己的 Chrome profile」，是错的。现有脚本跑在 ego 上，
> 换通道不是换一个参数，是作废一批已验证的事实。

|  | ego lite（现状） | 包自己的 Chrome profile |
|---|---|---|
| 登录态 | 用户已经登录好了，零迁移 | 六个后台各登录一次；Google / 抖音 / 小红书对新设备可能加验证 |
| 设备信任 | 用户日常浏览器，风控最不敏感 | 全新指纹 + 首次就传视频，风控信号明显 |
| API | ego 自己的 API：`task` / space / `page.cdp` / `keyboard.paste` / `mouse.wheel(…,{label})` / `page.events()` | playwright-core，名字像但不是同一套 |
| 视口 | 坐标是以 ego 窗口实测的（1920×1140，`innerHeight` ≈ 876） | 要重新标定窗口尺寸 |
| 单轮时长 | **10 分钟上限**（`--timeout-ms` 最大 600000） | 无上限 |
| 续跑 | space + Page label 跨 round 稳定；官方明确不要跨 round 存 `targetId` | attach 到已开页面 |

**v1 只做 ego。** 三个理由都是事实，不是省事：

1. `ego-browser skill` 原话是 **“This is not Playwright.”** `keyboard.paste()`（原生剪贴板 + 还原）、
   `page.events()`、`mouse.wheel(..., { label })`、`task.handOff()`、space/label 语义，Playwright 里没有对应物。
   移植不是 200 行垫片，是重写调用面再逐条重测。
2. 8.5k 行脚本沉淀的是**在 ego 窗口里验证过的事实**：视口 876、上传完成信号、shadow DOM 穿透、iframe 坐标。
   换环境等于把这些事实全部作废——真正的成本是回归，不是代码。
3. 换 profile = 新设备。抖音、小红书、Google 对新设备登录 + 首次上传的处置是验证码或限流，
   代价由用户的账号承担，不是我们能兜的。

Chrome 通道降为**降级路径**：`browserStatus().ego.available === false` 的机器（没装 ego）先引导安装
（yuchi 已有同款 `EGO_SITE` 引导）；真要支持 CDP，按「重新验证 6 条流程」立项，不假装零成本。

**10 分钟上限**不绕，改成执行模型（§4.4）：每一轮是一个可中断的状态机步骤，浏览器侧的上传不随脚本退出而停。

### J4 契约：`work.json` 是内层，`publish.json` 保持可导入导出

现有 6 个平台的脚本都只读 `publish.json`，用户目录里也已经有这些文件。
新包内部用 `work.json`（多平台、带版权/修订/状态），但：

- 导入：`publish.json` / `发布资料.md` / EP 目录 → `work.json`（解析规则从 `prepare.py` 移植）
- 导出：`work.json` → `publish.json`，可继续用命令行脚本发（灰度期两条路并行）

这样迁移期间旧脚本不废，用户也不用一次性搬完所有 EP。

### J5 定时：平台侧定时才是真的，本地定时只负责「提前传上去」

发布能不能准时发生，不取决于我们，取决于平台：

```
用户选 12-20 19:30
  ├─ 本地：19:00 起跑（可配提前量），上传 + 填表 + 设平台定时 → 平台显示「已排定」
  └─ 平台：19:30 自己发（工作台关着也发）
```

所以：

- **平台侧定时是主路径**，每个平台窗口不同（见 §1.3），超窗必须在预检就拒绝，不能等到上传完才失败。
- **本地定时是补位**：`scope.schedule` 是 DSH 持久任务，冷会话能恢复；但机器关机就错过 →
  启动时检测「错过的排期」，给「补发到现在 / 放弃 / 改期」三选一，不静默吞掉。
- 定时任务失败（上传超时）时，平台侧尚未设置 → 明确标「未排定」，不假装成功
  （铁律 9、铁律 37 都是这个坑）。

### J6 知识：`references/` 拆两层，不进系统提示

1 006 行的 `SKILL.md` 塞进提示词，既贵又会被后续对话冲淡。拆成：

| 层 | 内容 | 谁读 |
|---|---|---|
| **约束**（`platforms/*.json`） | 标题/正文/标签上限、定时窗口与粒度、封面比例、必填项、词库、归档名清单 | 校验器（纯代码，可在发布前拦截） |
| **知识**（`knowledge/*.md`） | 40 条铁律按平台重排 + DOM 对照 + 失败判定表 | 只在「诊断」时由 executor 按平台取用 |
| **代码注释** | 每个选择器旁边一句「为什么是这个节点」 | 维护者 |

约束进代码，知识进检索，注释留原地。三层不同步也不会互相骗。

### J7 运行时：不保留 Python（与 account-review 的选择相反）

同一批接入里，`account-review` 明确保留 Python。这个包不跟：

| | account-review（保留） | auto-publish（Node 化） |
|---|---|---|
| Python 规模 | 6,030 行，其中 4,300 行是 f-string 报告 | 3,121 行，全是包装：argparse / 日期换算 / 上限校验 / 字符串注入 |
| 重写代价 | 等于重做报告资产 | 每个函数都是确定性的，可以写成测试 |
| 跑的频率 | 每周一次 | 每天 |
| 结论 | 保留 | 重写 |

三条理由：

1. **发布是每天的路，不能多一个"你机器上没有"的失败点。** macOS 上 `python3` 可能是
   未装命令行工具时的空壳；Windows 上根本没有。为了一个参数解析器把主链路压上去，不划算。
2. **Python 层没有不可替代的资产。** 它不做统计、不做排版，只做「把 JSON 拼进脚本」和
   「把上限检查一遍」——这两件事在 Node 里更短，而且能和页面共用同一份 `constraints.mjs`。
3. **两个包的失败面应该分开。** 复盘以后真要把 Python 打进产品（或要求用户装），
   也不该让发布跟着一起坏。

代价是 3,121 行 Python 要过一遍。其中 `prepare.py` 的启发式解析是唯一有风险的（§8.2 用 6 个真实目录回归它）。

## 4. 方案

### 4.1 身份

```json
{
  "schemaVersion": 1,
  "id": "auto-publish",
  "packageName": "@scitiger-ai/lwb-auto-publish",
  "name": "多平台自动发布",
  "version": "0.1.0",
  "description": "把一条成片和它的封面、文案，按各平台规则传到 YouTube、抖音、B站、视频号、小红书、快手，支持定时与断点续跑。",
  "market": { "category": "内容分发", "order": 10, "icon": "发", "features": [ ... ] },
  "menus": [
    { "id": "works",    "label": "作品",   "glyph": "作", "tone": "violet" },
    { "id": "publish",  "label": "发布",   "glyph": "发", "tone": "red" },
    { "id": "schedule", "label": "日历",   "glyph": "历", "tone": "blue" },
    { "id": "accounts", "label": "账号",   "glyph": "号", "tone": "green" },
    { "id": "records",  "label": "记录",   "glyph": "记", "tone": "orange" }
  ]
}
```

`license` 用 `PolyForm-Noncommercial-1.0.0`，两个 edition 都登记，`git add` 后才进打包——
照 `docs/13-pack-release.md` 的公开包清单逐条做。

### 4.2 数据模型

```
pack-state/workspaces/auto-publish/
├── works/<workId>/work.json        # 作品：一个成片 + 各平台契约
├── works/<workId>/media/           # 导入模式下复制进来的海报帧/校验缓存（可选）
├── runs/<runId>/run.json           # 一次发布：平台、阶段、结果、URL
├── runs/<runId>/log.ndjson         # STAGE 事件流（时间戳 + 阶段 + 详情）
├── runs/<runId>/shots/*.png        # 关键步骤截图（证据，也是诊断输入）
├── accounts.json                   # 每平台：ego profile、登录探测结果、默认归档
├── platforms.json                  # 平台约束覆盖（内置默认 + 用户改词库/合集名）
├── schedules.json                  # 本地提前量与已错过的排期
└── knowledge/<platform>.md         # 从 references 迁入的诊断知识
```

`work.json` 草案：

```jsonc
{
  "id": "uuid", "revision": 3, "createdAt": "…", "updatedAt": "…",
  "episode": "EP01", "title": "那把钥匙，还能锁多久",
  "source": { "kind": "directory", "path": "/…/EP01", "importedAt": "…" }
          // 或 { "kind": "spoken-video", "projectId": "…", "revision": 7 }
          // 或 { "kind": "manual" }
  "video": { "path": "…/成品/film.mp4", "bytes": 846813442, "durationSec": 720, "width": 1920, "height": 1080 },
  "covers": { "16:9": "…png", "4:3": "…png", "3:4": "…png" },
  "copy": {
    "base": { "title": "…", "description": "…", "tags": ["…"], "hashtags": ["#…"] },
    "platforms": {
      "douyin": { "title": "…（≤30）", "description": "…", "hashtags": ["#… ×5"], "overrides": {} }
    }
  },
  "targets": {
    "douyin": { "enabled": true, "collection": "闲谈AI知识点", "cover": "3:4", "visibility": "public" }
  },
  "checks": { "passed": false, "at": "…", "issues": [ { "platform": "douyin", "code": "TITLE_TOO_LONG", "fix": "…" } ] }
}
```

`run.json` 草案：

```jsonc
{
  "id": "uuid", "workId": "…", "workRevision": 3, "platform": "douyin",
  "mode": "now" | "scheduled", "scheduledFor": "2026-12-20T19:30:00+08:00",
  "status": "queued" | "running" | "succeeded" | "failed" | "cancelled",
  "step": "upload" | "form" | "covers" | "collection" | "schedule" | "submit" | "verify",
  "round": { "n": 3, "spaceId": 85, "label": "p1", "startedAt": "…", "deadlineHit": false },
  "result": { "url": "…", "videoId": "…", "platformState": "已排定 2026-12-20 19:30", "verifiedAt": "…" },
  "failure": { "at": "covers", "message": "…", "diagnosis": "…", "resumable": true }
}
```

### 4.3 页面：一条主线，五个问题

先立三条产品判断，页面是它们的产物：

1. **首页是「发布」，不是「作品」。** 用户每天打开问的是「今天发什么、发到哪了」，
   不是「我有哪些作品」。作品库是库房，发布页是出库口。
2. **核心单元是「一期 × 六平台」的一张矩阵。** 用户脑子里是「这期发了没」，
   不是「抖音任务 #37 成功」。六个平台是同一件事的六个收件人，不该散成六个任务。
3. **每个页面只回答一个问题。** 答不了的问题不该出现在这一页——这是克制页面数量的唯一办法。

| 页 | 回答的问题 | 打开频率 |
|---|---|---|
| 发布 | 现在有什么要我处理？ | 每天 |
| 作品 | 这期素材齐不齐、文案对不对？ | 每期一次 |
| 日历 | 什么时候发哪期？ | 每周 |
| 记录 | 上次到底发成没有？证据在哪？ | 出问题时 / 复盘 |
| 账号 | 六个后台的登录和默认档位对不对？ | 每月 |

#### 发布（首页）

首屏四块，**第一块永远是「待你处理」，而且最多一条**：

```
┌ 待你处理 ───────────────────────────────────────┐
│ 抖音 · EP12 传到 67% 断了（已等 14 分钟）          │
│ 视频还在那个页面里，续上就行                        │
│                        [ 看现场 ]   [ 续跑 ]      │
└─────────────────────────────────────────────────┘
┌ 进行中 ─────────────────────────────────────────┐
│ 视频号  ▓▓▓▓▓▓▓░░░  上传 78% · 第 2 轮 · 6 分钟   │
└─────────────────────────────────────────────────┘
┌ 今天要发 ───────────────────────────────────────┐
│ EP12 那把钥匙，还能锁多久        19:30 已排定 4/6 │
│ 抖音 ✓ · 视频号 ✓ · B站 ✓ · 小红书 ✓ · 快手 待选合集 │
│                              [ 继续 ]            │
└─────────────────────────────────────────────────┘
┌ 已发 ───────────────────────────────────────────┐
│ YouTube 私享 12:04 · 抖音 12:11 · 视频号 19:30    │
└─────────────────────────────────────────────────┘
```

设计要点：

- **一行一个平台，不并排六列。** overlay 宽度约 900–1100px，六列会挤成图标墙，
  而且平台名比图标重要（用户要确认的是"发到哪个号"，不是"哪个 logo"）。
- **状态用人话**：不是 `failed`，是「卡在封面这步」；不是 `running`，是「第 2 轮 · 6 分钟」。
  用户要知道的是"还要多久、要不要我动手"。
- **失败行必须带一个主按钮**：`续跑`，外加 `看现场` 和 `放弃`。
  `看现场` = 最后一次截图 + 那个 ego 页面还开着，用户可以直接在浏览器里接手——
  这是这个包相对命令行最大的体验差别：**现场不会因为脚本退出而消失**。
- **不给「一键发六平台」**。至少前三次不给（见「渐进放手」）。

#### 确认页：一整屏，不是弹窗

发布不可逆，所以这是用户唯一一次能拦住错误的机会。用整屏检查单，把**将要填进去的每个值**摆出来：

```
┌ 确认发布 ────────────────────────────────────────────┐
│ EP12 · 那把钥匙，还能锁多久                            │
│ 定时：2026-12-20 19:30（平台侧排定）                    │
├──────────────────────────────────────────────────────┤
│ ☑ 抖音     封面 3:4 + 4:3 · 合集「闲谈AI知识点」        │
│            标题 28/30 字 · 话题 5/5 · 挂在 19:30        │
│ ☑ 视频号   封面 3:4 + 4:3 · 合集「Agent实战AI编程」      │
│            正文 986/1000 · 短标题「别做错得很工整」      │
│ ☐ B站      没选分区，不能发                            │
│ ☐ 小红书   缺 3:4 封面，不能发                         │
├──────────────────────────────────────────────────────┤
│ 默认私享，发出去之后你在平台里随时能改公开              │
│        [ 预演（跑完不提交） ]    [ 确认发布 2 个平台 ]  │
└──────────────────────────────────────────────────────┘
```

三个细节决定它好不好用：

1. **分数式计数**（`28/30`、`986/1000`、`5/5`）。用户一眼就知道"还在不在限内"，
   不用去查平台规则——这一行省掉的就是 `references/*.md` 里那堆上限表。
2. **不能发的平台不是灰掉，而是写清楚原因**（「没选分区」而不是「不可用」）。
   灰掉的按钮不教任何东西。
3. **默认私享写在按钮上方**，不是藏在设置里。用户要改成公开，需要在作品页显式选。

#### 作品

列表用封面缩略图 + 标题 + 六个小圆点（每平台就绪度：灰=未选、黄=有问题、绿=可发）。
点进去是详情：左边素材预览（视频首帧 + 三张封面），右边按平台分 tab 的契约。

这一页真正的价值是**体检清单**，每条 issue 都带动作，不是只报错：

| 体检发现 | 页面给的动作 |
|---|---|
| 缺 3:4 封面 | 「从 16:9 裁一张」（带实时裁剪预览，默认 3:4 而不是 4:3） |
| 抖音标题 34 字 | 「缩短」（给 3 个候选，逐个显示字数） |
| B站标签里 2 个不在词库 | 标黄，给同义替换建议；不替换也能发，但要用户确认 |
| 定时 20:00，抖音要提前 2 小时 | 直接说「最早 22:00」，并给一个「改成 22:00」按钮 |
| 视频 846MB，预计上传 18 分钟 | 提前说清楚，不让用户在进度条前等半小时才发现 |

这一页不生成文案、不生成封面——那是 spoken-video 的事，这里只做「接住并检查」。

#### 日历

周视图，每格是「这期 × 平台」的小色块。**必须区分两件事**：实心 = 平台已排定（到点会自己发），
空心 = 只是本地计划（到点前得有人把片子传上去）。这个区别不写清楚，用户会以为万无一失。

空态不是空白，是「下一条空档：12-19 20:00，可以排一期」。

#### 记录

一行一次发布（作品 × 平台 × 时间），点开是时间轴（STAGE + 每个阶段的截图）、平台链接、
诊断结论。两个特殊标记必须显眼：

- **「平台说成功，作品数没涨」** —— 红标。这是这套脚本最贵的教训（快手铁律 33）。
- **「没排定」** —— 黄标。上传成功但定时没设上，等于白传。

支持「导出这次发布的证据包」（截图 + run.json + 日志），用户去平台申诉或自己复盘时能用。

#### 账号

六行，每行四件东西：平台名、用哪个 ego profile、登录状态、最近一次成功发布时间。
下面是**账号级默认值**（播放列表 / 合集 / 分区 / 带货商品 / 课程），
因为这些东西一个月才变一次，不该每期都问。

一个「全部检查」按钮 = 依次打开六个后台首页做只读探测，不点任何东西。
没装 ego 时整页只做一件事：给安装引导（不引导去开 Chrome，见 J3）。

#### 首次使用的十五分钟

第一次打开这个包的人，应该在不发布任何东西的情况下建立信任：

1. 导入一期（选目录）→ 看到解析出的标题、三张封面、六平台就绪度；
2. 体检 → 看到 5 个问题，其中 3 个能一键修；
3. 点「预演」→ 真的打开浏览器跑一遍，停在提交前，留下 12 张截图；
4. 看完截图，用户自己决定要不要真发。

**第 3 步是这个包的"试用版"**：它不产生任何外部动作，但证明了所有能力。

#### 交互原则

1. **失败必须给下一步。** 任何红色状态都要带一个可点的动作，不允许只有一句 error。
2. **证据先于结论。** 说"发布成功"必须同时有平台侧的回读结果和截图；没有就说「未核实」。
3. **不假装。** 本地计划 ≠ 已排定，已排定 ≠ 已发布，已发布 ≠ 已过审。三个阶段各有各的词。
4. **渐进放手。** 前三次每条都人工确认；同一系列连发三次无失败后，才允许「定时全自动」开关出现。
5. **不做数据看板。** 播放量、涨粉、评论是另一个产品。这个包只对"发出去、发对了"负责。

### 4.4 执行链

```
页面 ui.api('autoPublish')('start', { workId, platforms, mode })
  └─ Gateway（scope.request 包住，进 pack 生命周期）
      └─ PublishQueue：按平台串行，写 run.json(queued)
          └─ scope.background(runOne(runId))
              ├─ Preflight：约束校验 + 素材存在 + 定时窗口（纯本地，不开浏览器）
              └─ RoundLoop（每一轮 = 一次 ego-browser nodejs，≤10 分钟）
                  ├─ 第 1 轮：createTaskSpace → driver.run 到「上传已发起」→ 打印 RESUME_AT
                  ├─ 第 2..n 轮：useTaskSpace → 接着等上传完成（每轮最多等 8 分钟）
                  ├─ 上传完成后一轮：表单 / 封面 / 归档 / 定时 / 提交 / 核验
                  └─ 每轮都 append 到 log.ndjson，并 stream 到页面时间线
```

三个细节：

1. **一轮 = 一个状态机步骤，不是一个页面流程**。`ego-browser nodejs --timeout-ms 600000` 是硬上限，
   800MB 的片子在 67% 就会撞上它。做法不是绕开，是**在脚本里按步骤设截止时间**：
   每步前后看剩余预算，不够就在安全点打印 `CHECKPOINT <step> <spaceId>` 正常退出；
   Host 看到 `CHECKPOINT` 就隔几秒再起一轮，用 `useTaskSpace(spaceId)` + `--resume-at <step>` 接着走。
   浏览器里的上传不会因为脚本退出而停（这正是现在 `--space` 能续跑的原因），所以"轮"可以停，
   "上传"不会。
2. **续跑靠 space 和 label，不靠 targetId**。ego 文档明确「不要跨 round 存 `page.targetId`」，
   但 space 名、Page label、页面里的状态都还在。`detectStep(page)` 是第二道保险：
   即使 Host 记错了步骤，驱动也能从页面现状重新判断停在哪。
3. **证据**。每个 stage 结束存一张截图（`page.screenshot({ path })`，ego 自己落盘）。
   发布失败时，日志 + 截图 + run.json 一起喂给诊断 executor。

### 4.5 平台驱动接口

```js
// drivers/douyin.mjs
export const platform = 'douyin'
export const constraints = { titleMax: 30, descMax: 1000, hashtagMax: 5, covers: ['4:3', '3:4'],
                             schedule: { minLeadMin: 120, maxDays: 14, granularityMin: 1 } }

/** 只读探测，不点任何东西 */
export async function loginProbe(page) { /* → { loggedIn, url, hint } */ }

/** 续跑判断：页面停在哪一步 */
export async function detectStep(page) { /* → 'upload' | 'form' | 'covers' | … */ }

/** 主流程，每步都 stage + shot */
export async function run({ page, work, settings, stage, shot, signal }) { … }
```

六个驱动加起来约 8 000 行——**不是重写，是把现有 6 个 JS 的主体搬过来，把 `taskSpace` 收进
`browser/session.mjs`，把 `console.log` 换成 `stage()`，把硬编码的 `INPUT` 换成 `work`**。
因为仍然跑在 ego 上，`page.*` 的每一行都不用改语义——这是"只做 ego"最实际的回报。

移植映射：

| 现在 | 包内 |
|---|---|
| `scripts/yt_publish.js` … `ks_publish.js` | `drivers/youtube.mjs` … `drivers/kuaishou.mjs` |
| `scripts/publish_*.py` 的参数解析 / 日期 / 校验 | `platforms/constraints.mjs` + `schedule/parse.mjs` |
| `scripts/prepare.py` | `importer/episode.mjs`（`发布资料.md` 解析 + 封面比例分类） |
| `__INPUT__` 注入（ego 脚本读不到环境变量，只能写进脚本文本） | 生成 `round-input.mjs`（`export default {…}`）再拼进脚本头，仍用注入，但由代码生成、不再手拼字符串 |
| `console.log("STAGE x")` | `stage('x', data)` → ndjson |
| `FAILED_AT <阶段>` + `spaceId` | `run.failure.{at,message}` + `run.round.spaceId` + `CHECKPOINT` 协议 |
| `--dry-run` | 页面上的「预检」（不需要开浏览器，纯校验） |
| `--no-submit` | 「预演」开关（跑完全流程，停在提交前） |
| `references/*.md` | `knowledge/*.md`（诊断用）+ `platforms/*.json`（校验用） |

### 4.6 平台约束表进代码

`platforms/constraints.mjs` 导出 §1.3 那张表 + 每个平台的词库：

```js
export const PLATFORMS = {
  bilibili: {
    titleMax: 80, descMax: 2000, tagMax: 10,
    covers: ['4:3'],
    schedule: { minLeadMin: 5, maxDays: 15, granularityMin: 5 },
    required: ['zone'],                       // 分区必选
    libraries: { zones: […30 个一级分区], seasons: … , goods: … },
    failureSignals: ['FAILED_AT 添加标签'],     // 词库外的词静默失败
  },
  …
}
```

`check(work)` 返回 `issues[]`，页面「体检」和发布前 Preflight 用同一份——**一处定义，两处使用**。

### 4.7 登录与账号

| 平台 | 探测方式（不点任何东西） | 未登录时 |
|---|---|---|
| YouTube | 打开 studio 频道页，`ytcp-*` 主界面存在 | 引导打开登录窗口，等用户扫码 |
| 抖音 | 打开 creator home，无 `login` 重定向且上传入口存在 | 同上 |
| B站 | 打开投稿页，无账号选择弹层 | 同上 |
| 视频号 | 打开 post/list，`wujie-app.shadowRoot` 非空 | 同上（特别注意这是唯一必须在 shadowRoot 里探的） |
| 小红书 | 打开 creator home，`.publish-video` 存在 | 同上 |
| 快手 | 打开 publish 页，无 react-joyride 引导层挡住 | 同上 |

探测失败**不猜**，直接给「去登录」，登录完成后点「我已登录」重探（yuchi 已有同款交互）。

### 4.8 失败与续跑

`FAILED_AT` 是现有脚本最好的设计，保留并结构化：

| 现状 | 结构化后 | 用户看到 |
|---|---|---|
| `FAILED_AT 设置 3:4 封面` + 空间号 | `failure.at='covers'`, `resumable=true` | 「封面这步没点动（大概率是视频还没传完）· 续跑」 |
| `报「合集没选上」` | `failure.at='collection'`, `resumable=true` | 「合集下拉比可视区高，已内置滚动重试仍失败 · 手动点一次后续跑」 |
| 快手 toast「话题超过上限」 | `failure.at='submit'`, `resumable=false`, `platformSaid='内容发布失败…'` | 「平台没创建作品：话题 4 个是硬上限」 |
| 跳转成功但列表没涨 | `status='failed'`, `failure.at='verify'` | 红标：「平台说成功但作品数没变」 |

诊断 executor 的输入只有三样：`run.json` + `log.ndjson` 尾部 + 截图 + 该平台的知识页。输出固定四段：
原因 / 依据（引用哪条铁律）/ 下一步 / 能不能续跑。**诊断失败不能阻塞续跑**（诊断是建议，不是闸门）。

### 4.9 不可逆动作的护栏（发布是这个包唯一的不可逆动作）

1. **预检不过，不给发布按钮**（缺封面、标题超长、定时超窗、未登录）。
2. **二次确认**带具体数字：哪个平台、什么标题、几张封面、定时几点、归档进哪个。
3. **默认私享/不公开列出**（YouTube `unlisted`、其他平台不勾公开），改成公开必须显式勾。
   ——这是现有 SKILL.md 铁律 3，产品里要变成默认值而不是提示词。
4. **预演模式**：跑完全流程、停在提交前，产出截图证据。新账号/新平台第一次必走。
5. **一账号一并发**：同平台队列串行，避免两个窗口抢同一个后台。

### 4.10 agent 的三处接入

| 位置 | 形态 | 输入 | 输出 |
|---|---|---|---|
| 文案适配 | `createDshExecutor(..., true)`，schema 化 | 基础文案 + 平台约束 + 账号定位 | 每平台可发的 title/desc/tags |
| 失败诊断 | 同上 | run.json + 日志 + 截图 + 知识页 | 原因/下一步/可续跑 |
| 改版探索（v2） | 包内会话 + `preset: 'browser'`，只给浏览器工具 | 「B站标签输入框没了，找出新的」 | 新的选择器 + 一段可粘贴的补丁建议 |

第三项刻意留到 v2：它需要人和它一起看，且有把账号点坏的风险。

## 5. 里程碑

人日为单人估算；平台驱动在 P1 之后可以并行。

| 阶段 | 交付 | 人日 | 验收 |
|---|---|---|---|
| **P0 骨架** | manifest + 5 页空壳 + store + gateway + settings + `platforms/constraints.mjs` + 「作品/体检」全链路（纯本地，不发布） | 6–8 | 新建作品 → 导入 EP → 体检出问题清单 → 改 → 通过；`npm run pack:test` 绿 |
| **P1 执行内核 + YouTube** | ego 通道（`createTaskSpace`/`useTaskSpace`）、RoundLoop + `CHECKPOINT` 协议、ndjson 日志流、截图、run.json、预检、二次确认、续跑 | 8–10 | 真实发一条 YouTube（先 unlisted），中途 kill 后能续跑成功 |
| **P2 抖音** | 双封面、话题候选、上传完成判定、合集、定时滚轮 | 5–7 | 840MB 片子一次成功；断网重连续跑成功 |
| **P3 B站 + 视频号** | 分区/词库标签/带货 iframe/CDP；shadowRoot、两层原创弹窗、二次发表 | 8–10 | 两平台各一条真发 + 一条定时 |
| **P4 小红书 + 快手** | canvas 按钮、裁剪比例、真实话题；描述截断、toast 判定、审核中不入合集 | 6–8 | 各一条真发；失败场景能给出正确诊断 |
| **P5 排期** | 平台侧定时 + 本地提前量 + 错过补偿 + 日历 | 5–7 | 关机一晚后启动，能看到「错过 1 条」并补发 |
| **P6 诊断与文案** | 两个 executor + 知识库迁入 + 诊断四段式 | 4–6 | 人为制造 5 种失败，诊断命中 ≥4 |
| **P7 发行** | 文档、巡检、打包、`git add`、editions、许可证 | 4–6 | `npm test`、`package:plan` 两 edition 通过 |

合计 46–62 人日。**MVP = P0 + P1 + P5 的一半**（约 16–20 人日，3–4 周）就能出「一个平台能用」的版本。

### 5.1 P0 的三个 spike（先验证，再铺页面）

骨架里最不确定的三件事，各用一天验证，做不出来就不要往 P1 走：

| # | spike | 验证什么 | 失败的话 |
|---|---|---|---|
| 1 | **ego 轮次续跑** | 起一轮上传、`CHECKPOINT` 退出、第二轮 `useTaskSpace` 接上，上传是否照常完成；`--timeout-ms` 到点是被杀还是能自行退出 | 改成"上传阶段单独一个短轮 + host 侧轮询页面状态"，不依赖脚本内的等待 |
| 2 | **脚本注入** | 在不拼字符串的前提下把 `work.json` 送进 ego（生成 `round-input.mjs` 再拼进脚本头），中文引号/换行/emoji 不破坏脚本 | 退回 base64 + `JSON.parse`，仍然由代码生成 |
| 3 | **约束准确率** | 用 `06-AI 知识点/EP01` 这类真实目录回放导入，对比 `prepare.py` 的 `publish.json` | 差异项写进 §8.2 的允许清单，或先只支持"手工填契约"，把解析推迟 |

## 6. 风险

| # | 风险 | 概率 | 后果 | 缓解 |
|---|---|---|---|---|
| 1 | 平台 DOM 改版 | 高（月度级） | 整条流程失效 | 选择器集中在 `drivers/`；用保存的 HTML fixture 做单测；失败诊断指向具体一步；预留「探索模式」 |
| 2 | 大文件上传撞 10 分钟单轮上限 | 高（必然） | 白传、重复草稿 | 轮次化 + `CHECKPOINT`（§4.4）；上传阶段单独预算；续跑仍在同一个 space |
| 3 | 登录态过期（扫码/2FA） | 高 | 卡在登录页 | 事前探测 + 「去登录」；不存密码；失败即停不重试 |
| 4 | 桌面包读不到用户目录（TCC/沙箱） | 中 | 导入 EP 失败 | 导入制（复制进工作区）或首次授权引导；文档写清 |
| 5 | Python 依赖 | 中 | 产品环境跑不起来 | 全部 Node 化（本方案已包含）；不再分发 `.py` |
| 6 | 风控判定为脚本 | 中 | 账号受限 | 保留真人节奏（真实鼠标事件 + 随机延迟）、单账号串行、不改 UA/指纹 |
| 7 | 误发 / 发错账号 | 低 | 不可逆 | 预检 + 二次确认 + 默认私享 + 账号显式展示 |
| 8 | 文案不合规（超长/词库外/话题数） | 中 | 静默失败或限流 | 约束校验前置到「体检」，不留给脚本运行期 |
| 9 | 维护成本（11.5k 行 + 4.9k 行文档） | 高 | 半年后没人敢改 | 只搬在跑的路径（删 `.bak`）；一个平台一个驱动；知识页按平台拆；fixture 测试 |
| 10 | 两个包抢「发布」这件事 | 中 | 用户困惑 | J1：spoken-video 只产资料，本包只做发布；文案生成单一出口 |
| 11 | ego 是第三方二进制（`ego-browser upgrade` 会自己升） | 中 | 某天 `page.*` 语义变了，全部流程受影响 | 加载时探测版本并记录；不在运行时自动升级；把用到的 API 面写进 `browser/ego-api.md`，升级时按它回归 |
| 12 | 用户没装 ego | 中 | 整个包不可用 | 账号页显式引导安装（yuchi 同款）；`browserStatus()` 为 false 时禁用发布并说明 |

## 7. 开工前需要拍板的五件事

1. **MVP 平台**：先 YouTube（管道最短、最容易验证续跑）还是先抖音（最苛刻、跑通即证明能力）？
   建议 YouTube 打通管道、抖音第二个验证难度。
2. **通道**：v1 只做 ego（已定，见 J3），Chrome 降级何时做？
   建议这一版不做；等真的出现「用户拒绝装 ego」再立项，且按重新验证 6 条流程估。
3. **素材来源**：只支持 EP 目录导入，还是一开始就做 spoken-video 直通？建议先目录（把解析打磨准），直通放 P2。
4. **发布护栏**：默认私享是否可接受？如果用户希望「一条龙发公开」，护栏强度要另行定。
5. **知识库归属**：`references/` 是复制进包内维护，还是保留在原目录做外部知识源？建议复制进包，原目录冻结为历史。

## 8. 迁移与验收

### 8.1 导入现有资产

| 输入 | 规则 |
|---|---|
| EP 目录 | **只引用，不搬动**。`work.json` 存绝对路径；文件后来被移走时，作品页显示「素材丢失：video」而不是静默失败 |
| `publish.json` | 可导入；同一 EP 目录（按路径 + 视频大小 + mtime 判定）重复导入落到**同一个 work**，不产生副本 |
| `发布资料.md` | 解析规则从 `prepare.py` 移植（标题分平台、简介分段、标签白名单、封面表格）；解析结果是草稿，必须过一次体检才算「可发」 |
| 反向导出 | 保留 `work.json → publish.json`，灰度期命令行脚本仍然能发同一期 |

**账号级白名单不内置。** 现有脚本把作者自己的播放列表、合集、分区、带货商品、课程名写死在代码和 SKILL.md 里。
这些是**用户数据**，一律进 `accounts.json`，代码只提供空默认值和「从下拉里读到的候选」。
否则第二个用户装上去，发布页会提示他去选「Agent X Vibe coding 实战课」。

### 8.2 一致性验收（最重要）

导入功能唯一要过的门：**用现有的 `publish.json` 回放，逐字段对比**。

```
对 6 个真实 EP 目录：
  运行导入 → 比对 title / description / tags / hashtags / covers / zone / season / collection / shortTitle
要求：每一处差异都能解释，并且列在允许清单里
```

允许清单（写进测试）：

- 全角 / 半角标点归一化；
- 首尾空白与连续空行折叠；
- 章节时间码（`00:00`）保留原样，不改写；
- 平台截断（抖音 30 字、视频号短标题 10 字）只发生在「改写」动作里，导入不动原文。

### 8.3 灰度双跑

- 第一版**不删旧脚本**，也不改原目录；包内导出 `publish.json` 之后，命令行照旧能发。
- 连续 5 次真实发布、6 个平台都覆盖过、没有回归，才建议把旧路径标为「历史」。
- 灰度期内两边同时跑同一期会造成重复发布——**同一期只允许一边发**，UI 上明确写。

## 9. 测试

真实平台不能进 CI，所以测试分四层，前三层自动、第四层手动：

| 层 | 测什么 | 怎么测 |
|---|---|---|
| 单元 | 约束校验、日期与窗口换算、导入解析 | 表驱动边界值（每平台上限 ±1）；`Asia/Shanghai` 跨天、B 站 5 分钟对齐、抖音 2h 起 |
| DOM fixture | 每个平台关键步骤的选择器还能不能选中 | 把关键页面的 HTML 存进 `test/fixtures/<platform>/<step>.html`，选择器函数对 fixture 跑，断言"命中且唯一" |
| 假浏览器 | 驱动主流程、stage 顺序、预检拦截、续跑恢复点 | 一个 stub `page`（记录 `evaluate/click/setInputFiles` 调用序列），跑 driver，断言事件序列 |
| 真机冒烟（手动） | 六个后台的登录态、只读探测、一次预演（不提交） | 每次改版或每周一次，结果记在 `knowledge/<platform>.md` 的"最近验证"一行 |

门禁（缺一不可）：

```bash
node scripts/check-syntax.mjs
npm run pack:test        # 至少 manifest + constraints + importer + 一个 driver 的 fixture 测试
npm test
npm run package:plan -- --edition community
```

**fixture 是这套东西唯一的防腐剂**：没有它，平台一改版就只能靠人肉发现；
有了它，至少能在"打开浏览器之前"知道是哪一步的选择器先死了。

## 10. 代码落点

```
lwb/packs/auto-publish/
  lwb-pack.json                 # 清单、五个菜单、market
  package.json                  # license / exports / dsh.client
  index.mjs                     # 注册、scope、服务装配、effect
  gateway.mjs                   # RPC 转发 + 流式日志，不写业务
  client.js                     # 五个页面（h()，不引构建链）
  auto-publish-paths.mjs        # 工作区内的路径与边界检查
  auto-publish-store.mjs        # works / accounts / platforms（writeJsonAtomic + SerialQueue）
  auto-publish-constraints.mjs  # 平台约束、词库、失败信号（页面与后端共用）
  auto-publish-importer.mjs     # EP 目录 / 发布资料.md / publish.json
  auto-publish-runs.mjs         # 队列、轮次、CHECKPOINT、失败结构
  auto-publish-browser.mjs      # ego 进程：注入、stdin、stderr 合并、超时与 kill
  auto-publish-diagnose.mjs     # 失败归因（executor）
  auto-publish-copy.mjs         # 文案适配（executor）
  drivers/
    helpers.mjs                 # 拟人点击、运行时坐标、等待、回读
    youtube.mjs douyin.mjs bilibili.mjs wechat.mjs xiaohongshu.mjs kuaishou.mjs
  knowledge/                    # 从 references/ 迁入的诊断知识（按平台一份）
  test/                         # *.test.mjs + fixtures/
```

前端不引构建链：页面组件用宿主 `h()`，和 `spoken-video` / `yuchi` 一致；
对话框与遮罩用 `require('@scitiger-ai/lwb-dsh-bundle').ui.useDialog/useOverlay`。

### 10.1 命名

| 项 | 值 |
|---|---|
| pack id | `auto-publish` |
| package name | `@scitiger-ai/lwb-auto-publish` |
| 显示名 | 多平台自动发布 |
| 菜单 id | `works` / `publish` / `schedule` / `accounts` / `records` |
| 菜单文案 | 作品 / 发布 / 日历 / 账号 / 记录 |
| 市场分类 | 内容分发（order 10） |
| 市场图标 | 发（`publish`） |

## 11. 分支与工作区

- 基线：`main` 上的 docs 提交（2026-12-17）。
- 开发分支：`feat/auto-publish`。
- 工作区：`../.worktrees/auto-publish`（与 `account-review`、`review-film` 同目录）。
- 所有实现、测试、包文档在本分支完成；`main` 只接评审后的合并。

### 11.1 工作区起步

worktree 里三样不进 Git 的东西要手动链上（缺一样测试就红）：

```bash
git worktree add ../.worktrees/auto-publish -b feat/auto-publish main
ln -s "$PWD/node_modules"                    ../.worktrees/auto-publish/node_modules
mkdir -p ../.worktrees/auto-publish/vendor
ln -s "$PWD/vendor/deepseek-harness"         ../.worktrees/auto-publish/vendor/deepseek-harness
mkdir -p ../.worktrees/auto-publish/lwb/dsh-bundle/node_modules
for s in @deepseek-ai @earendil-works; do
  ln -s "$PWD/lwb/dsh-bundle/node_modules/$s" "../.worktrees/auto-publish/lwb/dsh-bundle/node_modules/$s"
done
cd ../.worktrees/auto-publish && npm run prepare:packs
```

`lwb/dsh-bundle/node_modules` **不要整目录做软链**：`.gitignore` 里的 `node_modules/` 带斜杠，
匹配不到软链本身，worktree 会多出一个未跟踪项。做一个真实目录、只把 scope 链进去。

两个已知差异，都不是本包代码的问题：

- 漏了 `lwb/dsh-bundle/node_modules` 时，任何 import `@deepseek-ai/dsh-llm` 的测试会报
  `ERR_MODULE_NOT_FOUND`，位置在 `pack-services.mjs`——看起来像包坏了，其实是链没建。
- `ai-arena/test/client-bundle-fresh.test.mjs` 在 worktree 里会红：esbuild 把 `node_modules`
  的真实路径写进产物注释，worktree 里它是软链，重建结果与提交的 `client.js` 不同。
  主仓库不受影响；跑全量前先知道这条，别去重跑 `arena:build` 污染分支。
- `lwb/desktop/unsigned-policy.test.mjs` 的一条在 worktree 里会红：unsigned-loader 用
  `LWB_DESKTOP_UNSIGNED_DSH_ROOT` 拼的 URL 去比 `import.meta.url`，而 symlink 的 vendor
  被 Node 解析成主仓库真实路径，匹配不上 → 适配没生效 → 走 unsigned 分支时仍去要求 policy 源站。
  主仓库里 vendor 是真目录，所以是绿的。解决要么给 worktree 复制一份 vendor（4.9GB），
  要么设 `LWB_DESKTOP_UNSIGNED_DSH_ROOT` 为真实路径；本条与 auto-publish 无关。

## 12. 不在本期范围

- 已发作品的二次编辑（抖音 `?mid=` 改稿、B站改定时）——铁律 8e/12 有路径，但属于 v2。
- 评论/数据回收（播放量、涨粉）——那是 `account-review` 的事，两个包不重叠。
- 除六个平台外的新平台（`references/new-platform.md` 里那套结构保留，照此扩展）。
- 多账号矩阵 / 团队协作 / 云端发布。云端发布是另一件事：把浏览器搬上服务器，登录态与风控模型全部不同。
- Chrome / CDP 通道（见 J3，等真的出现"用户拒绝装 ego"再立项）。

---

## 附录 A：40 条铁律的归属

迁移时最容易丢的不是代码，是这 40 条。逐条定归属，写代码时照着落：

| 铁律 | 内容 | 归属 | 落点 |
|---|---|---|---|
| 1、2、29 | 真人鼠标事件；坐标运行时算；小控件不用屏幕绝对坐标 | 代码 | `drivers/helpers.mjs` 的 `clickAt` / `clickEl` / `clickLabel` |
| 3、4 | 不可逆动作默认私享；说了才定时 | 产品 | 契约默认值 + 确认页（§4.3） |
| 5 | 用用户的登录态；要人时交还控制 | 产品 + 代码 | 账号页 `loginProbe`；失败即停，不重试 |
| 6、7、9 | 播放列表 / 合集必须显式且一字不差；重跑不清空已有设置 | 预检 + 代码 | `constraints` 白名单校验 + 账号默认值 |
| 8、8b | 抖音双封面；标题带标点、话题写满 5 | 预检 + 驱动 | `constraints.douyin` + `drivers/douyin` |
| 8c、18 | "上传完成"不能看页面文案；三条信号同时成立 | 代码 | 统一的 `assertUploadDone()`，两个平台共用 |
| 8d | 话题退化会吞掉前一个话题 | 代码 | `drivers/douyin` 按缓冲区字数退格 + 回读 `data-mention` |
| 8e | 改已发作品要滚到底再提交 | 代码（v2） | 本期不做，注释保留 |
| 8f、26、28 | `prepare.py` 会覆盖；ego 的日志走 stderr；ESM 不能顶层 require | 执行内核 | `auto-publish-browser.mjs` 合并 stdout+stderr；注入由代码生成 |
| 10、11 | B站预填 3 个标签；词库外静默失败 | 代码 + 预检 | 先删后填；逐词核对 chip 数；词库来自 `constraints` |
| 12、37 | 定时/审核状态是两阶段渲染，别提前判失败 | 代码 | `verify` 只认平台接口或编辑页的值，不认列表标签 |
| 13、14、15、19 | 视频号 shadowRoot；两张封面入口不同；话题逐字 + 空格；列表不显示标题 | 代码 | `drivers/wechat`，四件事分别有注释 |
| 16、17 | 视频号没有标题框（标题进正文第一行）；原创弹窗关完要再点一次发表 | 代码 | `buildWechatDesc()` + 提交后二次点击 |
| 20 | 收尾 `keep: []`；失败默认保留现场 | 代码 | `taskspace.finish` 策略；失败时保留并给「看现场」 |
| 21 | B站带货弹窗是跨域 iframe，只能走 CDP | 代码 | `page.cdp` + 手写轮询（不能用 `waitFor`） |
| 22、31、38 | 滚动容器不是 window（`.publish-page` / `.el-main`）；页面自己弹遮挡物 | 代码 | 每步开头 `scrollTop = 0`；`dismissBlockers()` |
| 23、24、25、27、30、32 | 小红书：新建话题陷阱、`unchecked` 骗正则、canvas 按钮、裁剪默认 4:3、原创两步、按钮异步渲染 | 代码 | `drivers/xiaohongshu`，每条一个断言 |
| 33、39 | 快手 HTTP 200 但作品不创建；toast 才是真相；上传后确认框会吞点击 | 代码 | `submit()` 同时等跳转和失败 toast；`dismissBlockers` |
| 34、35、36 | 快手无标题框；封面向导默认原始比例；审核中不进合集 | 代码 + 预检 | 描述拼接 + 比例断言 + 合集窗口提示 |
| 决策类（各节末尾的"不要…"） | 例如"不要重开新 space 逃问题"、"不要重试同一个标签" | 知识 | `knowledge/*.md`，只在诊断时取用 |

## 附录 B：与 `account-review` 的边界

两个包同时施工，都在 `03_自媒体` 那片数据上，都用 ego，必须提前划清：

| 维度 | auto-publish | account-review |
|---|---|---|
| 动作方向 | 写（发出去） | 读（采回来） |
| 频率 | 每天 | 每周 |
| 浏览器 | 用户的 ego profile，会留下登录态页面 | 同一 profile，只读 |
| space 命名 | `publish:<platform>:<episode>` | `review:<platform>:<l0/l1/l2>` |
| 数据目录 | 自己的专属工作区 | 自己的专属工作区 |
| 共享的东西 | 平台清单、账号列表的"平台"概念；不共享任务队列、不共享 run | 同左 |

两条硬约束：

1. **同一 ego profile 同时只能有一个"写"任务**（发布串行）；复盘是读，可以并行，但要避开同一 space 名。
2. **发布在前、复盘在后**：复盘要统计的作品，必须是发布已经核验过的；否则会出现"平台有作品、我们没记录"。

## 附录 C：页面状态与文案

状态词一律用人的语言，四个阶段不许混：

| 机器状态 | 页面文案 | 可用动作 |
|---|---|---|
| `queued` | 排队中（排在第 2 位） | 取消 |
| `running` | 第 N 轮 · 上传 78% · 已用 6 分钟 | 取消、看现场 |
| `checkpoint` | 暂停了一下，正在续上 | 取消、看现场 |
| `succeeded` + 已核实 | 已排定 12-20 19:30 / 已发布 | 打开链接 |
| `succeeded` + 未核实 | 发出去了，但还没在列表里看到 | 去核对 |
| `failed`（可续跑） | 卡在封面这步 · 视频还在页面里 | 续跑、看现场、放弃 |
| `failed`（不可续跑） | 平台没创建作品：话题超过 4 个 | 改完再来 |
| 本地计划 | 计划 19:00 上传（还没传） | 现在开始、改期 |
| 错过 | 错过了 19:00，机器当时关着 | 补发、改期、放弃 |

---

## 13. 实现落地记录（v0.1.0）

状态：P0 已实现并测试；P1 的执行内核已落地，六个驱动沿用原脚本。P2–P7 待做。

### 13.1 已落地

| 文件 | 内容 |
|---|---|
| `lwb-pack.json` / `package.json` | 清单、五个菜单（发布 / 作品 / 日历 / 账号 / 记录）、公开许可 |
| `index.mjs` | scope、store、run store、engine、网关、注册 |
| `gateway.mjs` | 18 个 RPC：works / accounts / runs / browserStatus |
| `auto-publish-constraints.mjs` | 六个平台的约束、B站分区、体检 `checkWork`、定时校验 |
| `auto-publish-importer.mjs` | EP 目录扫描、PNG/JPEG 尺寸、封面分类、`发布资料.md` 分平台解析、publish.json 往返 |
| `auto-publish-store.mjs` | 作品与账号存储：版本冲突、SerialQueue、默认值 |
| `auto-publish-drivers.mjs` | 驱动表、`buildDriverInput`、`withInput`、阶段文案 |
| `auto-publish-browser.mjs` | 一轮 = 一个 `ego-browser nodejs` 进程；stdin 传脚本；合并 stdout+stderr；超时/取消 |
| `auto-publish-runs.mjs` | run 记录、协议解析、`PublishEngine` 轮次循环与状态机 |
| `drivers/*.js` | 六个原脚本逐字复制，保留一个 `const INPUT = __INPUT__;` 注入点 |
| `client.js` | 五个页面 + 确认页 + run 详情 |
| `test/*.test.mjs` | 58 个测试（manifest 5 / constraints 14 / importer 8 / store 9 / runs 15 / drivers 7） |

### 13.2 与设计稿的差异

- **work.json 采用 publish.json 的扁平结构**，不是 §4.2 草稿里的 `copy.base / copy.platforms` 嵌套。
  原因：驱动与旧 CLI 都读扁平结构；round-trip 零转换。平台级覆盖放 `platforms.<平台>.title/.description`。
- **驱动不重写**：`drivers/*.js` 是原脚本的逐字拷贝，没有改成「每步一个函数」的状态机。
  续跑靠脚本自己的页面状态检测 + 同一 `spaceId`；`CHECKPOINT` 协议留在解析器里但没有驱动会发。
- **没有 CHECKPOINT 主动让路**：一轮由宿主按 `roundMs`（8 分钟）终止，结束为 `checkpoint`，下一轮换新进程回来。
- **默认私享只写进 YouTube 的默认可见性**（`accounts.defaults.youtube.visibility = private`）；
  其他平台的 `visibility` 字段是平台的，不是本包能设的。
- **`data/works/<id>.json`**（一文件一作品），不是 §4.2 的 `works/<id>/work.json` 目录。
- 没有实现 `scope.schedule` 的本地定时：日历页只写平台侧定时（写入 work 的 `schedule` 字段）；
  本地提前量与「错过补偿」属 P5。
- 没有 `checkpoint` 的自动继续计时器：目前一轮到点后在同一 `drive()` 循环里立即续下一轮。

### 13.3 真实工作台里测出的问题（已修）

在 worktree 的工作台里加载这个包，用 ego 打开它跑了一遍页面，抓到两个只看代码看不见的错：

| 现象 | 根因 | 修法 |
|---|---|---|
| 「账号」页整页变成 “Capability page is temporarily unavailable” | 平台卡片那行多了一个 `)`，把 `map` 回调提前闭合，后面 `platform === 'youtube'` 落在回调外 → `ReferenceError: platform is not defined`。括号总数仍然平衡，所以 `--check` 不报 | 去掉多余的 `)`；这条写进了测试关注点（页面渲染只能靠真机验） |
| 确认页所有按钮点不动（`<div> intercepts pointer events`） | 遮罩是 `position:absolute`、面板没有定位；同一层里定位元素盖在静态元素上，遮罩整块压在面板上 | `.ap-modal { position:relative; z-index:1 }`、`.ap-backdrop { z-index:0 }` |

顺带改掉两处会误导读数的地方：快手在确认页只显示合计 500 字（不再并列一个「正文 / 500」）；
日历写入越界时不再把平台名说两遍。

### 13.4 视觉返工（第一版被判定「没有设计感」）

第一版是能用的，但不像工作台的一部分：自造了按钮/卡片/输入框，字号只有 14px 一档，
平台只有文字没有身份，空状态是一块虚线框，而且**暗色主题下会花**（primary 按钮写死了 `#fff`）。
按宿主的设计语言重做了一版：

| 维度 | 之前 | 现在 |
|---|---|---|
| 页头 | `h1` 22px + 一行说明，下边一条线 | 眉题（12px/字距 .14em）+ 24px 标题 + 一句目的 + 右侧动作，和宿主能力页同节奏 |
| 首页信息 | 直接四段列表 | 先四个数字（待处理 / 进行中 / 待发 / 已发出），再是列表 |
| 行 | 纯文字 + 同色 pill | 平台标记（字母 + 专属色相）+ 状态徽章 + 人话阶段 + 左侧 3px 紧急度色条 |
| 作品就绪度 | 六个一样的灰 pill | 六个状态圆点，绿/红/蓝/灰 |
| 组件 | 自造 `.ap-btn/.ap-input` | 宿主 `.lwb-primary-button` / `.lwb-plain-button` / `.lwb-input` / `.lwb-card`，主题与交互自动跟随 |
| 空状态 | 虚线框一句话 | 字形 + 说明 + 一个能填满它的动作 |
| 确认页 | 一段段文字 | 网格：标记 · 名称 · 状态 · 右对齐计数（`24/30`、`267/1000`、描述合计 `358/500`），阻塞原因写在行内 |
| 平台页签 | 显示空值、计数 0/20 与体检矛盾 | 基础文案作为占位符，计数数「平台实际会收到的那份」 |
| 页面宽度 | `max-width:1180px; margin:0 auto`，1920 屏两侧各留 260px 空白 | `width:100%; max-width:none; margin:0`，横向留白交宿主；内容左边缘与 `spoken-video` 一致（实测都是 324px） |

### 13.5 已知缺口 / 下一步（按验收顺序）

1. **真实平台跑一遍**：本轮只做了离线测试；六个驱动的 INPUT 组装、spaceId 解析（`{"spaceId":…}` / `SPACE` /
   `TaskSpace` 三种格式）需真机验证一次。
2. **重试策略**：`FAILED_AT` 现在一律记 failed + resumable；「等待超时」这类应自动续轮，尚未分类。
3. **本地定时与提前量**：`calendar` 页面只写平台侧排期；`scope.schedule` 未接。
4. **登录探测**：账号页只显示 ego 安装与身份，未实现只读 `loginProbe`；登录状态靠驱动自己报 `NEED_LOGIN`。
5. **Driver fixture 测试**：未提交 HTML fixture；选择器正确性目前只依赖原脚本已验证。
6. **诊断 / 文案 executor**：未实现（§4.10）。

---

## 14. 产品方向修正（2026-12-17 下午）

第一版做出来能被评审否掉，原因不是实现，是模型错了。三条：

1. **把作者的工作流当成了产品语言。** 「导入 EP 目录」是作者剪片流程里的约定；新用户不知道 EP 是什么、
   目录里该放什么。更本质：`publish.json` 在原始 skill 里是**机器内部契约**，我把它升级成 `work.json`
   还做成了界面的中心对象（作品库）——**把契约暴露给了用户**。
2. **五个页面把机器的活派给了人。** 导入 → 体检 → 六个平台改文案 → 选归档 → 设时间 → 确认 → 发布，
   十几个决策。其中大部分是规则不是选择：标题超没超 30 字、话题够不够 5 个、封面比例对不对。
3. **擅自跟口播包耦合。** 文档写了「从 spoken-video 直通」，数据模型里有 `source.kind = 'spoken-video'`，
   违反「每个包独立加载卸载」的原则。

### 14.1 新的产品模型

一条视频、一份文案、一张封面 → 选平台和时间 → 开始发布 → 卡住才找人。人只做三件事：给素材、确认一次、
处理登录/异常。**一份文案自动适配六个平台，用户只看差异。**

菜单从 5 个收到 2 个（发布 / 账号）：作品库删掉（任务就是作品）、日历删掉（时间是一个字段）、
记录删掉（任务列表就是历史）。

### 14.2 代码结构的变化

| 之前 | 现在 |
|---|---|
| `works/<id>.json`（作品 = 契约） | `tasks/<id>.json`（任务 = 用户语言），`contractOf(task)` 派生出驱动读的扁平契约 |
| 五页：发布/作品/日历/账号/记录 | 两页：发布（新建 + 编辑 + 适配 + 执行）/ 账号 |
| `importEpisode` 是主入口 | `fillFromFolder` 是辅助入口（从已有文件夹填表），主入口是表单 |
| 无 Agent | `auto-publish-adapt.mjs`：规则适配 + 模型适配（tool-less 会话，输出仍被规则夹一遍） |
| 六个平台各自设时间 | 一个共享时间 + `<details>` 里按平台覆盖 |

`constraints` / `drivers` / `runs` 的规则与驱动没有动 —— 它们读的一直是扁平契约，
所以这次换模型只改了入口和存储，没有重新验证 40 条铁律。

### 14.3 仍然缺的

- 系统文件选择器（宿主还没给能力包这个接缝，现在是粘贴路径 + 文件夹填充）。
- 「Agent 监工」：现在适配用了模型，但执行仍是确定性脚本；脚本卡住时的页面级自救还没做。
- 预演四平台、驱动整段脚本、模型适配未在真实模型路由上验证（隔离实例里没配模型，走的是规则兜底）。

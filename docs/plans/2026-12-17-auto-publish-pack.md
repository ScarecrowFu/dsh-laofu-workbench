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
    { "id": "schedule", "label": "排期",   "glyph": "排", "tone": "blue" },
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

### 4.3 五个页面各自解决什么

| 页面 | 主操作 | 关键状态 | 不做 |
|---|---|---|---|
| **作品** | 导入（目录 / 口播项目 / 手工）、编辑 per-platform 契约、**体检** | 缺哪个比例的封面、标题超长、话题数不足、词库里没有的词、定时超窗 | 不生成文案、不生成封面（交给 spoken-video） |
| **发布** | 选平台 → 预检 → 二次确认 → 执行；进行中时间线；失败后「续跑」 | 每个平台一张卡：待发 / 进行中（阶段 + 已用时长）/ 已发 / 失败（阶段 + 诊断 + 是否可续跑） | 不并发发同一平台（队列串行，按平台加锁） |
| **排期** | 一条作品的多平台定时表 + 日历；提前量与「错过了」提示 | 每个平台窗口独立校验（B 站 5 分钟一跳、抖音 2h 起）；到点前状态 | 不假装「本地定时 = 已发布」 |
| **账号** | 每平台选 ego profile、「打开登录页」、默认归档/分区/商品/合集 | 没装 ego → 装 ego 引导（不去开 Chrome）；未登录 → 只显示「去登录」 | 不保存密码、不碰 cookie |
| **记录** | 历史 run：结果、平台链接、阶段耗时、截图、日志；失败的诊断 | 「平台说成功但列表没涨」这类反例单独标红 | 不修改平台侧已发内容（改稿是 v2） |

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

## 8. 不在本期范围

- 已发作品的二次编辑（抖音 `?mid=` 改稿、B站改定时）——铁律 8e/12 有路径，但属于 v2。
- 评论/数据回收（播放量、涨粉）。
- 除六个平台外的新平台（`references/new-platform.md` 里那套结构保留，照此扩展）。
- 多账号矩阵 / 团队协作 / 云端发布。云端发布是另一件事：把浏览器搬上服务器，登录态与风控模型全部不同。

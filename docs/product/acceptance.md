# 验收约定

按每条旅程记录输入、结果、人工操作次数和剩余风险。状态以实测记录为准。

> 本文件按时间追加：早期小节里的“仍未完成 / 仍未验证”只代表当时的边界；后续已经补上的进展见更晚的小节。当前结论以 [HANDOVER.md](HANDOVER.md) 的结构化「当前状态」与本文件最新小节为准。

1. 无素材、无模型、无账号的新用户可建立内容，无示例污染。
2. 重复适配、修改文字、切回立即、禁用平台、账号变化及文件丢失都不能沿用错误版本。
3. 模拟超时、未核实、错账号、历史成功后重试、取消整批、服务中断。误报成功、重复投稿、错误可见性均为阻断。
4. 只读回放真实历史数据，校验特定平台专稿、章节、证据和统计范围，不改原件。自造样本不作为平台实测证据。
5. 完整测试、集成、桌面构建计划及实际安装分开记录。逐项核实真实服务费用、浏览器身份、素材和目标。无授权不投递、不扣费、不覆盖旧库。

## 首轮验收记录

- 在独立临时数据根用真实 Host 进行七包加载、卸载、重载、重启。使用同一条测试灵感新建口播选题和测评制片，确认目标记录和两条交接关系在重启后可查。
- Chrome 端以咖啡主题为例，实际输入、保存、刷新、新建口播与制片、导入 2 秒测试视频、三画幅裁切、按抖音适配。1380×880 与 390×844 检查首页，窄屏内容宽度与可用宽度一致。未点击上传预演或提交。截图在本机 .tooling/ui，仅使用合成测试素材。
- 在历史两期真实目录做只读回放。选择的成片与已有记录一致，抖音专稿按导入规则保留。两期分别有 5、1 项平台字数校验未通过，需人工修改或解锁适配。没有修改原件。
- 模型策划用模拟事件验证结构、可选动作限制及明确接受后才保存。未调用付费模型。制片按句分镜支持 7 章 124 句的离线校验，未渲染完整历史片。实际进行了口播包短片 Remotion 技术验收，创作与独立审片使用测试替身。
- 两个 edition 的构建计划通过。macOS arm64 社区版完成本机构建，桌面包通过 7 个包的运行时加载及升级准备检查。使用项目锁定的 Electron 44.7.0 缓存，并按依赖内置校验表验证 SHA-256。应用已做临时签名，未公证。隔离启动后已收到窗口显示标记。

最终复跑使用 Node 24.22.3 和本机 Chrome。npm test 中宿主与 SDK、桌面测试 433 项通过，七包测试 1,235 项通过，合计 1,668 项通过，无跳过。npm run test:integration 通过。

## 安全发布补强验收 · 2026-12-17

在隔离临时数据根、合成素材与模拟驱动/身份记录上复跑（`e310a41`）：

- `npm test`（Node 24.22.3，本机 Chrome）：宿主与 SDK、桌面 433 项，七包 1,406 项，合计 1,839 项通过，零失败、零跳过。`npm run test:integration` 通过（原生鉴权、七包加载/卸载/重载、数据保留与启动恢复、真实 Host 工具目录中 auto-publish 工具注册/卸载/重载，以及 `0012dcc` 的真实会话脚本化模型验收）。其中 `auto-publish` 241 项，包含指令解析 34 项、身份 37 项、回执 32 项、跨任务防重 8 项、提交边界 5 项、批次 6 项、网关安全链路 6 项、普通对话只读/准备工具 5 项、提交前驱动守卫 4 项、延迟回执只读复查 12 项、回执台账索引 4 项、后台只读复查 3 项；`account-review` 50 项（其中回执对账 10 项）。
- Chrome 端到端烟测使用独立产品根和合成素材，未联网。在 1380×880 与 390×844 下：账号页可填写并显示预期平台账号、实际账号与核实时间；发布列表显示各平台实际账号和最近核实；确认页显示实际账号、检测时间、证据来源，并在发现旧投递时要求原因和再次确认；回执页显示平台回读来源、已发布状态、附加项和“更新回执”表单。页面无运行时错误，窄屏 `scrollWidth` 与视口一致。
- `auto-publish` 离线链路覆盖：提交前账号由甲切为乙时驱动不启动并记录 `IDENTITY_MISMATCH`；同一成片复制到新任务、不同路径/标题时按内容 SHA-256 与核实身份识别旧投递，未核实记录必须先在平台核实并更新回执，已验证记录需填写原因和确认才可再发；不同账号、不同内容、预演和安全失败不误拦。点击提交前以同步写入保存 `possibleSubmission` 和提交时间，重启后进入待核实，不进自动重试；提交前的安全中断恢复为带原窗口的失败记录。批次在失败平台停下，后续平台保持未开始；服务重启不会自动启动未开始平台。
- 回执与附加项分离：目标时间或脚本退出码不再单独证明已排期/已公开；平台确认排期必须有平台回读的具体时间；审核中、已公开、已提交未公开、已过目标时间待核实和平台未找到分别显示。商品、课程、合集、原创声明缺失只报告为附加项并给补挂入口，不把主作品降为未提交，也不建议重投整条作品。人工回执必须带来源和时间；`not_found` 必须再次确认并填写说明，才解除防重阻断。
- 锁定专稿与基础文案/视频变更会列出差异；确认前未逐项确认则不能开始，未锁定平台重新适配。合法的一步指令可填好抖音立即、B站明晚 19:45、排除平台和不带货/不挂课；完全不提时间时保留原 Skill 的立即默认，并仅在确认页明示；出现时间线索却缺日期/时刻/配对不明确时保持阻断，不静默改成立即。
- 普通对话注册了 `auto_publish_list`、`auto_publish_inspect`、`auto_publish_prepare_draft` 三个模型工具：查任务/回执、看单条详情和按一句话准备草稿；没有提交、上传、确认账号或更新人工回执的工具入口。`d8cf861` 用真实 Host 的 `lwbPacks/toolCatalog` 与验收断言确认这三个工具全量加载后存在、卸载后消失、重载后恢复；另有 3 个真实 DSH 会话用本地脚本化模型端点验证工具可见/调用/返回（见「真实会话中的工具调用」），但模型输出是脚本、不是真实模型推理。工作室的“发到……”也改用同一套候选选择规则，“刚才那条”只有最近一条严格更新时才自动选中，同名或并列时让人选。

**未验证**：没有执行任何真实公开投稿、扣费或发布；只进行过一次经用户单次授权的 B站合成预演（真实上传+填表，停在提交前；见下）。B站、抖音、快手与小红书的延迟回执只读复查已实测（见下），视频号与 YouTube 尚无只读复查；抖音/小红书/快手的真实上传后守卫、任何平台真实提交时错账号的线上阻断、六平台生产投递仍未验收。此处“已核实”指平台页面或人工回执的风险控制流程通过，不是对真实平台的验收结论。

## 真实账号只读探测实测 · 2026-12-17 21:17

在用户明确授权后，用本机默认 ego 档案和不含生产数据的隔离产品根，经真实应用的 `autoPublish/checkIdentity` 对六个平台做只读探测；没有上传、填表、点击发布/提交、改价或扣费。探测只打开创作者后台页面读取可见账号候选；B 站另用一次同源 `GET /x/web-interface/nav` 读取当前登录账号状态；结束后关闭任务空间。

- **抖音、B 站、小红书、快手**：读到当前创作者账号，与隔离配置中的预期账号一致，`identityGate` 返回 `verified`（含检查时间、平台页面证据和账号稳定键）。据此校准了抖音 `name-*` 页头昵称、小红书 `name-box` 顶栏昵称、快手 `user-info-name` 和 B 站账号状态 GET；登录页 URL 识别也补上了 `.html`。Vite/测试中的昵称与账号 ID 不写入本文档。
- **视频号**：实际跳到 `channels.weixin.qq.com/login.html`，正确返回 `login_required`（“登录已失效”），未沿用旧授权，也不伪造已核实。
- **YouTube**：本机访问 `studio.youtube.com` / `www.youtube.com` 连接被重置（独立 `curl` 同样失败），且隔离账号未填频道地址；`checkIdentity` 返回 `unavailable` 并指出缺少 `channelUrl`。本次没有验证 YouTube 真实页面选择器。
- **提交前驱动守卫干跑（637a150）**：用和驱动完全相同的 `__lwbGuardIdentity` 代码，在默认 ego 档案上以只读方式打开新页面核对：抖音、B站、小红书、快手全部 `GUARD_OK`（约 3.7–8.4 秒）；把抖音预期改成错误账号时，在点击提交前报“提交前账号不一致……已停在提交前”。新开页关闭后，原页面仍保持原 URL 与内容。干跑没有上传、填写或提交。
- 仍**未验证**：真实提交和公开；视频号需用户重新登录后再测（驱动守卫暂未覆盖）；YouTube 需恢复网络并配置频道地址（驱动守卫暂未覆盖）；视频号/YouTube 的延迟只读复查和六平台生产投递。B站预演与 B站/抖音/快手/小红书只读复查见下两节；此处 `verified` 只证明当前平台页面账号读回一致，不等于真实投稿验收。

## 受控 B站预演实测 · 2026-12-17 21:27

用户明确授权后，在隔离产品根（真实 Host）用合成 `sample.mp4` 与合成 4:3 封面做一次 B站产品自带预演，验证“真实上传之后、最终提交之前”的账号守卫路径（`fce6f39` 起）：

- `previewTask(mode=rehearsal)` → `startTask`；Host 先按已核实身份复核，驱动上传视频、完成标题/分区/标签/简介/封面等步骤后执行 `__lwbGuardIdentity`，再走 `NO_SUBMIT` 停止。整次约 47 秒。
- 运行记录：批次 `completed`，平台项 `rehearsed`；`possibleSubmission=false`、`result.dryRun=true`、`result.published=false`；驱动阶段没有 `submit`，最后为“提交稿件”的核对步骤。平台侧未提交、未公开、无费用。
- 运行日志含 `IDENTITY_GUARD {"ok":true,"platform":"bilibili",...}`，证明守卫在真实上传和填表之后实际执行；预演完成后表单页仍可用，未破坏原页面。这是首次在真实上传后的完整预演路径验证守卫，而不是只读干跑。
- 本次**没有**点击真实提交，也没有验证“真实提交时账号在最后时刻被换走”的线上阻断（其逻辑已由只读错账号干跑验证）；B站预演可能留下平台草稿。其他平台的真实上传后守卫、视频号/YouTube 仍未验证。

## B站、抖音、快手与小红书延迟只读回执复查 · 2026-12-17 22:05

`0b87f07` 增加了按需的 B站延迟复查；`30f0595` 接到抖音；`a76eca4` 接到快手；`e784cdc` 再接到小红书。组件是 `auto-publish-recheck.mjs`、网关 `recheckReceipt`、驱动 `verifyOnly` 和回执页「重新查平台」。单条与任务页批量是人工触发的路径；后台定时复查是默认关闭的可选项（见「后台只读复查」）。都不是重试，不进入投稿页、不上传、不填表、不点提交。

- **真实列表只读校准**：以默认 ego 档案、隔离数据根运行 `verifyOnly`，对 B站内容管理页里一张**已存在的真实卡片**做只读匹配（不创建新作品）：标题+提交窗口命中 `matchedBy=title-window`，读到 BV 号、`pubdate.is-success` 对应的“已发布”状态和作品链接，`unverified=false`；换成合成预演标题（平台上没有提交）时 `matchedBy=null`、`unverified=true`。没有把同名旧稿或未提交的预演当成成功。
- **UI + RPC 端到端（隔离 scratch，种子运行）**：在临时隔离根植入一条待核实运行，标题/提交窗口指向上述真实卡片（种子运行不是产品投递）。在 1380×880 的真实界面点击「重新查平台」，经网关只读核对后，回执从 `unverified` 变为 `published`，`lastVerify.ok=true`，`possibleSubmission` 保持 `true`，运行数不变（没有新建 run）。390×844 下无横向溢出、无 pageerror；截图与日志在 `.tooling/recheck-e2e`。
- **抖音只读复查**：抖音作品管理卡片没有 BV 那样的稳定作品 ID；`verifyManaged` 用原运行的标题 + 提交窗口匹配 `article.creator-work-card`，返回列表卡片文本，交给既有抖音回执分类器（能识别审核中/未通过/定时等词）。真实默认档案只读校准：对 12 月 14 日已存在卡片命中 `matchedBy=title-window`、`unverified=false`，换成没有提交的合成预演标题则未命中、`unverified=true`。隔离 scratch 种子运行经 `recheckReceipt` 实测：`unverified` 变为 `submitted`（`已提交，未公开`），`lastVerify.ok=true`、`possibleSubmission` 保持、运行数 2→2。**抖音列表没有读到稳定的公开状态文本，所以这条只确认“列表里已有该卡片”，不能当作已公开，也不应把 `submitted` 标签读成平台明确说未公开**；仍需人工按需确认公开或继续复查。没有验证抖音真实提交后的全链路。
- **快手只读复查**：快手作品管理卡片明确给出 `status`（`已发布` / `待发布` / 审核中 / 未通过）与 `date`（已发布为具体时间，待发布为「定时发布: …」）；`verifyManaged` 仍用原运行标题+提交窗口匹配 `.video-item`，把 `{status,date,total}` 交给既有快手分类器。真实默认档案只读校准：12 月 16 日的已发布卡片命中 `title-window`，`status=已发布`，分类为 `published`；12 月 22 日的定时卡片命中同一窗口，`status=待发布`、`date=定时发布: 2026-12-22 19:45`，分类为 `scheduled` 并读到平台排期时间；换成未提交的合成预演标题未命中、`unverified=true`。隔离 scratch 种子运行经 `recheckReceipt` 实测：`unverified → published`、`lastVerify.ok=true`、`possibleSubmission` 保持、运行数 2→2，约 8.8 秒。没有稳定作品 ID，窗口不匹配/多张同名仍待核实；没有验证真实提交后的全链路。
- **小红书只读复查**：笔记卡片的 `data-impression.noteTarget.value.noteId` 提供稳定 NOTE ID；`verifyManaged` 优先按原运行保存的 noteId 匹配，旧运行没有 ID 时按原运行标题+提交窗口匹配；随后只读切换「已发布 / 审核中 / 未通过」筛选标签，确认该 noteId 所在状态页，把对应 `statusTag` 交给既有小红书分类器。初始 `verifyManage` / `result` 现在也会保存 `noteId` 为 `workId`。真实默认档案只读校准：用标题+窗口命中 `title-window`、`tabStatus=已发布`、分类为 `published`；用已保存 noteId 命中 `workId`、`tabStatus=已发布`、分类为 `published`；未提交的合成标题未命中、`unverified=true`。隔离 scratch 种子运行经 `recheckReceipt` 实测：`unverified → published`、`lastVerify.ok=true`、`matchedBy=workId`、workId 保留、运行数 2→2，约 10.6 秒。只验证了读已有卡片与只读筛选，未验证刚提交后的全链路、定时/审核中等状态的真实切换，也没有验证视频号/YouTube。
- **任务页批量复查（bc33689）**：任务页「这次发布」标题旁出现「复查待核实（N）」，调用网关 `recheckPending`：只选当前可以复查的待核实/已提交/审核中/已排期运行，按最新顺序每次最多复查 8 条，串行调用只读复查；单条失败不阻断其余，返回每条结果、失败数和剩余数，不新建 run。同一 run 的并发复查由 `ReceiptRechecker` 的 in-flight 锁拒绝，避免两边同时写回执。隔离 scratch 的 UI 实测（种子 B站运行）：1380×880 点「复查待核实（1）」后出现「已只读复查 1 条待核实回执」，回执 `unverified → published`，`lastVerify.ok=true`，运行数 2→2，按钮消失；390×844 无横向溢出、无 pageerror。批量仍只读，不上传、不提交。
- **安全边界**：复查前检查账号记录（过期记录可由本次实时守卫重新核对；不匹配、登录失效、档案不符会在打开页面前被拦）；驱动里仍执行实时账号守卫；只允许 B站/抖音/快手/小红书、且只对 `unverified/submitted/reviewing/scheduled` 状态显示按钮；人工已确认的 `not_found`/`rejected` 不被列表复查覆盖；列表没有卡片、窗口不匹配、noteId 找不到或多张同名卡落在窗口内都保留待核实，不自动重投、不把失败写成成功。没有真实提交路径的复查验证，也没有验证其他平台；后台定时见下一节。

## 回执台账索引 · M7 起步 · 2026-12-17 22:35

`45388b7` 新增 `auto-publish-review-index.mjs` 与网关 `receiptWorkIndex`，为后续“回执接账号复盘”提供可下载、可检查的对账线索，但**还没有写入或合并到账号复盘**：

- 输出 `schema: lwb.receipt-work-index/1`；只纳入 `published/scheduled/reviewing/submitted` 回执，不纳入预演、待核实或失败记录。每行含 `runId/taskId/platform/title/state/label/evidence/source/observedAt/workId/url/scheduledFor/contentSha256/account/lastVerify/readyForReview`；`count/readyForReview/missingIds/withWorkId/withUrl/countsByPlatform/skippedRehearsal` 汇总。没有作品 ID 或链接的行标记为未就绪；不导出原视频路径、完整指令或密码。
- 任务页「这次发布」旁新增「导出回执台账」；点击调用 `receiptWorkIndex`（只读、不写任务或旧库），下载 `lwb-receipt-work-index-<task>.json`。隔离 scratch 的 UI 实测（已公开 B站种子运行）：导出 1 条、`readyForReview=1`、`missingIds=0`，提示“这只是对账线索，不会改写账号复盘”，无 pageerror。
- `auto_publish_list`/`auto_publish_inspect` 的紧凑运行摘要也补上 `workId` 与 `lastVerify`，普通对话可引用平台作品 ID 和最近一次只读复查结果。
- **当时未完成**：没有与账号复盘的 `统一作品表`/`内容映射.csv` 自动匹配，也没有跨平台/切片低置信确认、统计回写或用户确认界面；没有改动旧库或任何账号复盘文件。M7 的“回执→复盘”仍需单独接入。下一步 `5831d70` 已补上只读对账（见下），但统计回写与确认仍未做。

## 回执 ↔ 账号复盘只读对账 · 2026-12-17 22:40

`5831d70` 在账号复盘加了「发布回执对账」只读卡片：从 `autoPublish/receiptWorkIndex` 取回执，由 `accountReview/receiptCrossCheck` 与账号复盘自己的 `数据/契约/内容映射.csv` 对照。它不写 `内容映射.csv`、不重算统计、不改旧库。

- 匹配规则：只把平台作品 ID 与 `平台作品ID` 完全一致的行标为 `exact`（`matchMethod=workId`）；没有 ID 或 ID 没对上时，用标题归一化相似度（去话题/标点）+ 30 天内时间窗口给出最多 3 个 `candidate`，必须人工确认；`reviewPlatform` 映射为 B站→`bili`、抖音→`douyin`，其他平台标为 `unsupported`；无候选标 `unmatched`。输出 `lwb.receipt-review-crosscheck/1`，含 `counts`、`mappingRows`、每行 `contentId`、`matchedWorkId`、`matchedTitle`、`similarity`、`timeDeltaDays`、`candidates` 与只读说明。
- 测试与 UI：在隔离 scratch 根写入 3 行 `内容映射.csv`（B站 BV 精确命中、抖音同名候选、无关行），同时有已公开 B站回执与已提交抖音回执；RPC 与真实界面「开始只读对账」都得到 `回执 2 条：精确 1 · 候选 1 · 未对上 0 · 不参与 0`，界面分别标「ID 精确匹配」「标题/时间候选（待确认）」；1380×880 与 390×844 均无 pageerror、窄屏无横向溢出。真实回执来自 `.tooling/recheck-e2e` 和 `.tooling/recheck-douyin-e2e` 的种子/只读复查结果，映射是合成 scratch 数据；没有真实投稿。
- **仍未完成**：**候选不会自动写入映射**，没有确认/拒绝界面，没有切片/一对多结构处理，没有把匹配结果写回契约或报告统计，也没有在真实用户复盘项目上验证；目前只是“可以看见并对上线索”，不是自动归因。`exact` 只表示 ID 对上（仍可能因快照过期而缺失），`candidate` 不能当结论。

## 回执对账的人工确认（不改映射）· 2026-12-17 22:55

`212e552` 在只读对账上增加人工确认：候选可以点「确认 <内容ID>」或「撤销确认」，结果保存到账号复盘自己的 `state/receipt-links.json`（0600），页面显示「人工已确认（标题/时间）」和 `已确认 N`。**它仍不写 `内容映射.csv`、不重算报告统计**；确认只是人的判断记录，不把 candidate 升级为 exact。

- `confirmReceiptLink` 只接受当前 `内容映射.csv` 里存在的内容ID+平台；`clear: true` 撤销；没有改变 `内容映射.csv`，测试对确认前后文件内容逐字比较相同。`receiptCrossCheck` 读取该状态并返回 `humanConfirmed/confirmedAt/confirmedContentId` 与 `counts.confirmed`；`exact` 仍然只由作品 ID 相同产生。
- 隔离 scratch UI 实测：先得到「回执 2 条：精确 1 · 候选 1」，点击「确认 20261214_douyin_receipt」后变为「已确认 1」「人工已确认」；RPC 复核 `confirmed=1, exact=1`，`内容映射.csv` hash 未变，`state/receipt-links.json` 写入 1 条；再点「撤销确认」恢复 `已确认 0`、状态文件清空 1 条；390×844 无横向溢出、无 pageerror。没有真实投稿。
- **仍未完成**：确认仍不进入报告统计，没有把人工确认写回 `内容映射.csv` 或任何报告契约，没有切片/一对多，未在真实复盘项目上验证；判断可下载/导入为 JSON（见下），但还没有应用到映射或统计的路径。因此 M7 只能算“可对账、可记人工判断”，不是完整自动归因。

## 候选排除与人工判断导出 · 2026-12-17 23:05

`61f5a1e` 让候选人工判断多了一条“都不是”：候选行可点「都不对，排除」，记录在同一个 `state/receipt-links.json`（`decision: "rejected"`），显示「人工已排除（候选都不对）」并可撤销；不会改变 `内容映射.csv`、报告、旧库或统计，也不把 candidate 变成 exact。

- 对账输出新增 `humanRejected` 与 `counts.rejected`；`confirmReceiptLink` 接受 `action:'reject'`，`clear:true` 可撤销排除。页面有判断时出现「下载人工判断」，导出 `schema: lwb.receipt-review-decisions/1` JSON（runId/平台/标题/decision/contentId/候选列表/decidedAt），供下一步人工合并或工具导入，**目前没有自动应用**。
- 隔离 scratch UI 实测：点击「都不对，排除」→ 页面显示「人工已排除」「已排除 1」，RPC 复核 `rejected=1, confirmed=0`；`state/receipt-links.json` 写入 `decision=rejected`，`内容映射.csv` 逐字未变；点「撤销排除」后 `已排除 0`、状态文件清空；390×844 无溢出、无 pageerror。
- **仍未完成**：判断导出只是 JSON 文件，没有导入/应用到映射或统计的路径，也没有切片/一对多和真实复盘项目验证。M7 仍只完成“对账 + 人工判断记录”，不是自动归因或完整闭环。

## 人工判断的导入（仍只写状态）· 2026-12-17 23:40

`65b7255` 补上导出文件的人工判断导入：账号复盘首页「发布回执对账」里的「导入人工判断」可选 `lwb.receipt-review-decisions/1` JSON，网关 `importReceiptDecisions` 校验 schema/平台/`内容ID` 是否仍在当前 `内容映射.csv`，把有效的 `confirmed`/`rejected` 合并到 `state/receipt-links.json`，无效条目跳过并返回错误摘要。仍不写 `内容映射.csv`、不改报告统计，也不把 candidate 升为 exact。

- 测试：导出文件含 1 条确认、1 条排除、1 条不存在的 `内容ID`，导入返回 `imported=2, skipped=1`，确认后对账显示 `confirmed=1`，`内容映射.csv` 逐字未变；错误 schema 会被拒绝。
- 隔离 scratch 的真实 UI 实测：点「开始只读对账」后，用文件选择器导入 1 条确认 JSON，页面显示「已导入人工判断：1 条」，对账行变为「人工已确认」「已确认 1」；状态文件 `decision=confirmed`，映射文件未变，390×844 无溢出、无 pageerror。
- **仍未完成**：导入只恢复人工判断状态，没有应用到 `内容映射.csv`、统计或报告；没有冲突合并 UI/版本号/撤销栈；切片与一对多、真实复盘项目验证仍未做。


## 后台只读复查（默认关闭）· 2026-12-17 23:20

`539ff68` 增加可选的 `AutoRecheckScheduler`：默认 `accounts.prefs.autoRecheck=false`，在「账号」页「后台只读复查（可选）」勾选并保存后才生效。开启后工作台进程运行期间第一次约 45 秒、之后每约 5 分钟 tick 一次；每次最多 2 条，串行调用与「重新查平台」相同的只读 `ReceiptRechecker`；`unverified/submitted/reviewing` 需完成超过 10 分钟，`scheduled` 要等平台目标时间过 2 分钟才查；发布进行中（`engine.batch` 或任一 active run）或已有复查在跑时跳过。不上传、不填表、不提交、不新建 run。

- 纯选择逻辑与 tick 测试通过：默认关闭；最近已完成/刚复查/进行中/预演/已公开/不支持的平台不选；到期排期才选；每次最多 2 条；某条失败不阻断其余；发布进行中或 `inFlight` 非空时跳过；尝试时间防止反复查同一条。
- 隔离 scratch 实际开启 `autoRecheck=true` 后的端到端验证：加载 auto-publish 后约 46.6 秒后台 tick 自动查到到期的抖音 seed run，未点击任何复查按钮即写入 `lastVerify`（`ok=true`、`state=submitted`），运行数仍 3、未新建 run，`possibleSubmission` 保持；账号页复选框按预置值显示已勾选，取消并保存后 `accounts.prefs.autoRecheck=false`。1380 视口无 pageerror（该测试未做窄屏检查）。
- **边界**：后台只在工作台进程运行且该偏好开启时工作；对 `scheduled` 的“平台目标时间”解析失败则不自动查；没有通知/推送；没有验证真实提交后的后台全链路（仅种子运行与真实只读驱动）；后台结果仍只是只读回执证据，不能当已公开以外的结论（抖音仍是 submitted）。
- **状态可见（fbbcdc0）**：网关 `recheckSchedulerStatus` 返回 enabled/busy/lastResult/config，账号页开关下方显示「自动复查状态：当前关闭 / 已开启，等待首次自动复查 / 上次时间检查 N 条（成功 M）」并在保存后刷新。隔离 scratch UI 实测：初始关闭 → 勾选保存显示已开启 → 取消保存恢复关闭，RPC enabled 同步变化，390×844 无溢出、无 pageerror；未等待新的 tick（前一轮已做真实 tick 验证）。
- **状态自动刷新（f35e5d6）**：开关开启且页面可见时账号页每 20 秒重读一次 scheduler 状态，后台 tick 后无需刷新页面就能看到上次结果。真实 scratch UI：预置 `autoRecheck=true` 并清掉到期抖音 run 的 lastVerify，打开账号页先见「已开启，等待首次自动复查」，约 **60.9 秒**后（不刷新页面）变为「已开启 · 上次 12/17 23:33 检查 1 条（成功 1）」，无 pageerror；随后取消勾选并保存恢复「当前关闭」。


## 真实 Host 工具目录确认 · 2026-12-17 23:55

`d8cf861` 给宿主网关加只读 `lwbPacks/toolCatalog`（读取当前 Host 的 `ctx.tools.definitions()`，仅返回工具名与截断描述），并在 `npm run test:integration` 的真实 Host 验收里断言：加载所有包后 `auto_publish_list`、`auto_publish_inspect`、`auto_publish_prepare_draft` 三个工具确实出现在普通 Agent 可见的全局工具目录中；全部卸载后消失；重新加载后恢复。验收同时覆盖原生鉴权、七包生命周期、数据保留与启动恢复。没有改动工具权限，也没有在模型会话里实际调用。


## 切片与多候选提示 · 2026-12-17 00:15

`8964384` 补上回执对账里的切片信息和多候选提示：精确匹配会带出映射的 `切片` 字段；候选里保留每条候选的切片标记，首页显示「· 切片」并在确认按钮上标「（切片）」。如果前两条候选相似度差距小于 0.05，结果会标 `candidateAmbiguous=true`、`confidence`，界面显示「多个候选（请人工选择）」，说明请人工逐一确认而不是自动采用第一条。

- 测试：两条标题相同、时间相近且都标切片的抖音作品 → `candidates` 2 条、`candidateAmbiguous=true`；B站精确行带 `slice='是'` 并在说明里提示切片。另在隔离 scratch 把一条抖音映射复制为切片行，真实 UI 出现「多个候选（请人工选择）」、两个确认按钮（其中一个「（切片）」）和「都不对，排除」；390×844 无横向溢出、无 pageerror。
- **仍未完成**：这只是把已有映射的切片信息显示出来并在多候选时避免默选；没有做新的跨平台/一对多地图构建或自动归因，候选仍必须人工确认。人工判断也仍只写状态文件，未进入 `内容映射.csv`、统计或报告。


## 真实会话中的工具调用（脚本化模型端点）· 2026-12-17 00:45

用 DSH 自带的 `llm-mock-server` 在 `127.0.0.1:18080` 起本地 Messages 兼容端点，以 `DEEPSEEK_BASE_URL`/`DEEPSEEK_API_KEY=mock-key` 启动隔离 Host；通过真实 `session/create` → `session/selectModel` → `session/prompt` 创建 3 个普通会话（provider `deepseek-official`，model `deepseek-flash`），以 `session/page` 读取持久事件。请求的 `tools` 数组包含 `auto_publish_list`、`auto_publish_inspect`、`auto_publish_prepare_draft`（共 39 个工具）；每个会话都出现真实 `tool/call` 与 `tool/result` 事件。**模型端是脚本化 mock，不是真实 DeepSeek 推理，也没有验证模型的理解/措辞质量。**

- `auto_publish_list({})`：工具返回 `count=1, total=1, tasks=1`（scratch 中 1 条合成任务），并把任务/回执摘要回给模型；随后 mock 成功响应给出结束文本。
- `auto_publish_inspect({taskId: <scratch task>})`：工具返回 `status=ok`、task 与 3 条 runs 的详细回执；没有提交、没有改回执。
- `auto_publish_prepare_draft({instruction: "发到B站，立即发布"})`：scratch 工作室没有可发布成片，真实工具返回 `status=no_video`、0 个候选，未创建草稿、未提交；该失败结果被模型正确接收。成功准备草稿的路径仍只由既有单测/工作室后端测试覆盖。
- **自动化（0012dcc、f81aeda）**：`lwb/upgrade/session-smoke.mjs`，`npm run test:session` 可独立运行，也已接入 `npm run test:integration`。脚本在全新临时产品根启动隔离 Host 与随机端口 mock，加载 auto-publish，经真实 `session/create`→`selectModel`→`prompt` 断言：首请求向模型提供 35 个工具（含三个 auto-publish 工具）、会话出现 `auto_publish_list` 的 tool/call 与 tool/result、全新根返回 `count=0,total=0,tasks=[]` 与 hint、最后收到脚本化的成功文本。`f81aeda` 又加载 spoken-video、用 `SpokenVideoProjectStore` 在临时根推进一条合成已质检成片（1 KB 占位 mp4），重启同端口 mock 发出 `auto_publish_prepare_draft` 调用并断言：studio 出现该 video 候选；工具返回 `draft_ready`、video.from=spoken-video、B站对应，创建 1 条未提交草稿（tasks 0→1、runs=0、batch=null，仍有缺 4:3 封面 blocker）；没有新建 run/上传/提交。`a9fb762` 再启动第三个会话调用 `auto_publish_inspect({taskId})`，返回 `status=ok`、draft task 与 0 条 runs；tasks/runs 数量保持不变，inspector 未创建或删除任务。
- **仍未验证**：真实模型 provider 的会话质量、模型是否会在自然提示下选择正确工具、真实多轮工具选择；真实成片（非合成占位）的成功草稿生成；没有真实公开投稿或扣费。手工 3 会话数据都在 `.tooling/model-session-e2e` 隔离根，模型服务已关闭。


## 对账对照 CSV 导出 · 2026-12-17 00:30

`20ed58e` 在 `receiptCrossCheck` 结果里加入 `evidenceCsv`，账号复盘页可「下载对账对照 CSV」：列为回执运行ID、平台、回执标题、回执状态、作品ID、对账状态、复盘内容ID、复盘标题、匹配方式、相似度、时间差天数、人工判断、确认时间。带 UTF-8 BOM，字段按 CSV 规则引用；人工确认行使用确认的候选内容与标题。它只是把同一份只读对账结果变成表格，**仍不写 `内容映射.csv`、报告或统计**，也不包含原视频路径或内容摘要。

- 测试：CSV 表头 13 列，包含精确行与候选行，人工确认行显示「人工已确认」和确认时间，且不包含原视频路径或 sha256 字样。
- 隔离 scratch 的 Chrome UI 实测：点「下载对账对照 CSV」实际下载 `lwb-receipt-review-evidence.csv`（2 行、663 bytes），表头/两种对账状态正确，无 pageerror。
- **仍未完成**：CSV 只是供人工带入复盘的证据表，没有自动回写映射/统计；多候选/切片信息仍以界面和 JSON 为准，CSV 只有当前匹配结果。


## 390px 页面巡检与报告入口修正 · 2026-12-17 00:55

对隔离 scratch 的 6 个主要页面做了 390×844 巡检：账号复盘「复盘 / 数据 / 报告 / 选题」、多平台自动发布「发布 / 账号」。逐页读取 `documentElement.scrollWidth` 与 `innerWidth`，均相等（390），无 pageerror；1380 宽导航后才切窄屏逐页量。账号复盘的「设置」与全局 DSH 设置侧栏同名，本次巡检没有用同名 aria-label 强行点它，未声称覆盖。

巡检同时修正了账号复盘首页的一处过期文案（`726c7c2`）：没有报告时原来写「报告生成在 P1 接入」，现在改为「还没有报告。到「报告」里可以生成一份首次账号体检。」并加「去报告」按钮；真实 scratch UI 点击后进入报告页并看到「生成首次体检」，390×844 无溢出、无 pageerror。未生成或改写任何报告，只打开入口。


## 真实会话成功准备发布草稿（合成成片）· 2026-12-17 01:15

在隔离 `.tooling/model-session-draft` 根里，用 `SpokenVideoProjectStore` 创建了一条**合成**已质检成片「发布草稿会话样片（合成）」（completedStages 到 `qc`/`packaging`，1 KB 占位 mp4；不是真实视频），再启动 mock LLM 与隔离 Host。加载 auto-publish、spoken-video 后，`lwbPacks/studio` 出现 `type=video`、状态「成片已质检」的一条成片；此时 auto-publish overview 为 tasks=3、runs=0。

- 真实 `session/create`→`selectModel`→`prompt` 的普通会话被脚本化模型端点引导调用 `auto_publish_prepare_draft`，参数为 `{"instruction":"把《发布草稿会话样片（合成）》发到B站，立即发布"}`。
- 工具返回 `status=draft_ready`，video 来源为 spoken-video 的该合成样片，创建了 B站、立即提交的发布草稿（`batch=null`，blockers 提示「B站 缺 4:3 封面」）；overview 变为 tasks=4、runs=0。**没有新建 run、没有上传、没有提交**，草稿仍需人在页面补封面/确认。
- 这验证了“工作室成片 → 普通会话工具 → 发布草稿”的跨包路径，也补齐了上一节 `prepare_draft` 在空工作室 `no_video` 之外的成功分支。**模型仍是脚本化 mock，不是真实模型判断**；样片是合成占位文件，不能用于真实发布；没有验证自然语言提示下模型是否自觉选对工具。


## 对账结果不再静默截断 · 2026-12-17 01:35

`8b32187` 修正回执对账 UI：原来只渲染前 24 条结果，超过 24 条虽计入汇总却无法人工确认；现在渲染全部返回结果。后端的 300 条上限也显式化：`receiptLimit=300`、`truncated` 标记；超过 300 条时页面汇总会注明「只对账前 300 条」。

- 测试：305 条回执 → `counts.receipts=300`、`results.length=300`、`truncated=true`、`receiptLimit=300`；30 条回执 → `results.length=30`（不是 24）、`truncated=false`。
- 本轮没有用 30 条以上的真实回执做 UI 截图（builder 测试与 UI 代码同一字段），没有改 CSV/判断/映射写入路径。
- 全量测试曾因 spoken-video 的媒体主机并行时序出现 1 个与本改动无关的偶发失败（两次：`媒体主机在任务完成前已重启`）；`spoken-video-media.test.mjs` 单独 55 项通过、`node --test --test-concurrency=2 lwb/packs/*/test/*.test.mjs` 1,409 项通过，第三次 `npm test` 完整通过。


## 清空人工判断 · 2026-12-17 01:50

`ceb9b7f` 增加 `clearReceiptLinks` 与页面「清空人工判断」：只在确认对话框后清空账号复盘 `state/receipt-links.json` 中的全部确认/排除记录，返回 cleared 数量；不改映射、报告、旧库或统计。仍可重新对账、重新确认或导入判断 JSON。

- 测试与 UI：gateway 测试先确认再排除，再清空 → `cleared=1, total=0`，随后对账的 `confirmed/rejected` 均为 0；隔离 scratch UI 实测先有 1 条确认（已确认 1）→ 点「清空人工判断」→ 对话框点「清空」→「已清空人工判断：1 条」「已确认 0」；状态文件 links 为空、`内容映射.csv` 逐字未变；390×844 无溢出、无 pageerror。
- 新增用户指南 [receipt-reconciliation.md](receipt-reconciliation.md)，把台账 → 对账状态 → 确认/排除/清空 → 导出/导入/CSV → 限制写在一处；指南明确仍未自动应用。
- **仍未完成**：清空与人工判断都局限在账号复盘 state；没有自动应用/统计回写，也没有真实复盘项目验证。


## 两个阻塞平台的只读复查 · 2026-12-17 23:45

用默认 ego 档案对视频号、YouTube 重跑了只读 `checkIdentity` 探测（脚本 `.tooling/identity-real/probe.mjs`，只读）：**视频号**仍为 `login_required`（URL 在登录页，0 个候选）；**YouTube**仍为 `unavailable`（`ERR_CONNECTION_RESET`）。与 `ed0a128` 时状态一致；没有新的真实账号/真实网络证据，也没有做任何提交或上传。下一步需要用户重新登录视频号、恢复 YouTube 网络并配置频道地址；详见 [NEXT_REAL_CHECKS.md](NEXT_REAL_CHECKS.md)。


## 本地预览桌面包重建 · 2026-12-17 23:41

用本地缓存的 Electron 44.7.0（本机 `127.0.0.1:4290` 静态镜像）执行 `npm run package:desktop:dir -- --unsigned`，成功把包含后续改动的 community macOS arm64 预览应用重建到 `.tooling/artifacts/community/mac-arm64/mac-arm64/LaoFuWorkbench.app`（主可执行文件时间 23:41:28）。打包流程报告 `Packaged pack acceptance passed: disabled/enabled upgrade links, 7 load/unload/restore lifecycle(s), 7 host imports, browser graph and persistent account.`，随后完成 ad-hoc 签名（未公证），没有发布产物。构建日志在 `.tooling/desktop4.log`；没有因此修改任何跟踪文件。

- 第二次重建（2026-12-18 00:03）：`42233c3` 与 `6041471`（六平台身份守卫、抖音 no-submit 及三平台真实预演相关代码）之后再次运行同一构建命令，结果同样 `Packaged pack acceptance passed`，主可执行时间 00:03:18。第三次重建（2026-12-18 00:13）：`f73eeae`（视频号/YouTube 只读复查）之后再做同一构建，打包验收同样通过，主可执行时间 00:13:39。第四次重建（2026-12-18 01:23，`8e22ac5` 之后、含 M5 冻结与 derived cover、sharp 产品依赖、M6 事实回查与 M7 应用反馈）：`Packaged pack acceptance passed`，主可执行时间 01:23:45；重启后应用保留了真实首次复盘数据、277 行双平台映射和 LWB 登录状态。第五次重建（2026-12-18 01:30，`2d079ef` 后）：再次通过打包验收，主可执行时间 01:30:42；重启后保留 LWB 登录、277 行映射与复盘数据，应用显示新 M7 对账说明与 `277 行` 映射。第六次重建（2026-12-18 01:48，`6e3d926` 后，含 M3 交接恢复与 M6 AI 语义选镜）：`Packaged pack acceptance passed`，主可执行时间 01:48:29；重启后进入工作室，显示 LWB 场景模型生成并保存的 3 条计划。第七次重建（2026-12-18 01:58，`68d6eba` 后，加工作室 pending 提示/清除）：再次通过打包验收，主可执行时间 01:58:08；随后应用进程已重新启动（桌面进入锁屏，无法做 UI 重验）。以下边界仍适用。
- 边界：这两次都是目录构建 + 打包验收；没有重新打开 Electron 窗口做 UI 冒烟，也没有把该构建当成正式发行；正式签名/公证和 Windows/Intel 仍不在本轮范围。


## 六平台真实只读账号探测补齐 · 2026-12-17 23:50

用户恢复视频号登录与 YouTube 网络后，重新运行默认 ego 档案的只读 `checkIdentity`。首次探测显示视频号在登录后的内容管理页、YouTube 在频道页，但账号候选提取还读不到昵称；只读校准发现：

- 视频号账号名在侧边栏底部 `.account-info`（不在顶部 420px 候选区），校准 probes 后读取 1 个候选；
- YouTube 账号名在左侧 `#entity-label-container`（“我的频道”之后一行），频道稳定 ID 从 URL `/channel/UC…` 取得，校准后读取 8 个候选与 `accountKey`。

在隔离 `.tooling/identity-real/home` 设置预期账号与 YouTube 频道地址后，`autoPublish/checkIdentity` 对视频号、YouTube 都返回 `verified`；此前抖音、B站、小红书、快手已验证，至此六平台只读账号探测全部通过（只在隔离 profile 与本机日志中；文档不记录昵称、账号 ID、频道 ID）。账号探测仍只读。`6041471` 把驱动内提交前账号守卫扩到六平台：视频号在侧栏 `.account-info` 读账号，YouTube 在 `#entity-label-container` 读频道名并用 `/channel/UC…` 作为稳定 ID（无频道地址时不武装）。真实只读守卫干跑：两个平台正确账号均 `GUARD_OK`，换成错误预期均 `GUARD_FAIL`（被阻断）；未执行提交。视频号 / YouTube 的只读回执复查（`verifyOnly`）仍未接入。

## 三平台真实预演（不提交）· 2026-12-17 23:52

用户明确授权抖音、小红书、快手“只预演、不发布”。在隔离 `.tooling/identity-real/home` 用同一份合成视频 `.tooling/ui/sample.mp4` 与合成封面，逐平台创建任务、adapt、预览 `mode=rehearsal` 并启动；三个 `previewTask` 都 ready、identity 为 verified。

- **抖音**：原先没有 `--no-submit` 开关（`rehearsalSupported` false）。本轮在 `douyin.js` 提交前守卫之后加入 `NO_SUBMIT` 分支并开启 `DRIVERS.douyin.rehearsal`（`42233c3`）。真实预演最终 `run.status=rehearsed`、`stage=immediate_publish`、`possibleSubmission=false`、`receipt.state=rehearsed`、`result.published=false`、`dryRun=true`、`noSubmit=true`；日志 `IDENTITY_GUARD ok:true`，未执行 `clickPublish`。
- **小红书**：`status=rehearsed`、`stage=提交`（驱动在该阶段先读校验快照后因 `noSubmit` 返回，不点发布）、`possibleSubmission=false`、`receipt.state=rehearsed`、`result.published=false`、`dryRun=true`；`IDENTITY_GUARD ok:true`。
- **快手**：`status=rehearsed`、`stage=preflight`、`possibleSubmission=false`、`receipt.state=rehearsed`、`result.noSubmit=true`；`IDENTITY_GUARD ok:true`。
- 三个批次均完成、无失败；三条运行都没有进入提交边界（`possibleSubmission=false`，没有新作品）。没有真实公开发布。样本是合成视频；真实账号只读探测与预览数据均在隔离根。

## 真实 DeepSeek 模型调用 · 2026-12-17 23:55

用户明确允许真实模型调用后，用本机 DSH 凭据的隔离副本启动 Host（不把凭据写入仓库或文档）：

- **普通对话工具**：真实 `deepseek-official/deepseek-flash` 会话收到自然提示“请查一下现在有哪些发布任务和回执……只读查看，不要修改任何东西，不要上传或提交”。模型自行发出两个工具调用：`auto_publish_list({})` → `auto_publish_inspect({taskId})`；最终用中文总结任务/回执、`needsVerification` 和“只读/未提交”的边界。没有调用任何写工具，没有上传或提交。
- **工作室 AI 策划**：真实 `studioSuggest` 调用返回结构化 `summary` 与 3 条 `ideas`（日期、标题、note），`choice=null`；只输出建议，没有保存或执行。
- 这是首次真实模型推理验证（一条普通会话 + 一条策划提示）；不代表多轮/全部场景/措辞质量已覆盖。未统计或披露实际调用费用；凭据仅在隔离 scratch root。


## 视频号 / YouTube 只读回执复查 · 2026-12-18 00:07

`f73eeae` 把 `RECHECK_PLATFORMS` 扩到六平台，并为视频号、YouTube 驱动加入 `verifyOnly` 分支（先 `__lwbGuardIdentity`，只打开内容列表/频道内容页，不进入上传页）：

- **视频号**：用现有真实作品标题作为 key，读 200 条内容管理列表，命中卡片（`matchedBy=标题`，`card=true`、`unverified=false`、`guardOk=true`），没有写操作；列表卡片只有「已声明原创」等文字、没有稳定公开状态，`classifyReceipt` 保守得到 `submitted`。定时证据仍只来自 `将于…发表`（`scheduledLabel`）。
- **YouTube**：用现有真实作品标题匹配内容页卡片，从链接取 `videoId/URL`，从卡片 aria-label 读取可见性「公开」→ `visibility=public`，`matchedBy=title`、`unverified=false`、`guardOk=true`；`classifyReceipt` 得到 `published`。没有写操作。
- 两个平台都不改回执页/数据库，只输出 `VERIFY` 供 rechecker 使用；`auto-publish` 自动复查测试与 UI `canRecheck` 平台列表已包含这两个平台。
- **边界**：本轮是真实页面的 driver-level 只读验证 + 分类校验，没有为视频号/YouTube 构造一条 receipt 后从 `recheckReceipt` UI 走完整链路；YouTube 目前按标题前 12 字匹配，未加窗口/多候选歧义标记，视频号列表没有稳定公开状态；两者真实提交后的复查仍待真实提交授权。


## 视频号 / YouTube 回执端到端只读复查 · 2026-12-18 00:14

`f73eeae` 的两个 `verifyOnly` 驱动，进一步通过真实 `autoPublish/recheckReceipt` 网关调用验证：在隔离 `.tooling/identity-real/home` 预置两条**合成的待核实运行**（`possibleSubmission=true`，标题取各自真实页面里已有的作品，未做真实提交），调用真的 rechecker → 驱动 guard → 真实内容页 → `classifyReceipt` → `runs.update`。

- **视频号**：`recheckReceipt` 返回 `status=submitted`、`lastVerify.ok=true`、`matchedBy=标题`、`ambiguous=false`；回执保持「已提交，未公开」，没有把无法确认公开的列表卡当作已公开。列表共 200 条。
- **YouTube**：`recheckReceipt` 返回 `status=succeeded` / `receipt.state=published`、`workId`、`visibility=public`、`lastVerify.ok=true`、`matchedBy=title`；分类为「已发布」。
- 两条均为只读；没有上传/提交。两个待核实 seed run 是合成的（没有作为真实投稿证据），未通过浏览器点击 UI 按钮，但走的是 UI `重新查平台` 使用的同一 `recheckReceipt` RPC 与驱动。
- **边界**：YouTube 标题匹配还没有窗口/多候选歧义保护；视频号列表没有稳定公开状态；真实提交后由平台产生的回执全链路仍未验证。

## 最终形态收口 · M4 复查加固、M5 交接冻结、M6 逐句回查、M7 应用反馈 · 2026-12-18 01:18

**M4 复查加固（8be1410、05ee9e5）**
- 视频号、YouTube 的 `verifyOnly` 现在都按原运行的 `verifyWindow` 过窗口：先读取每张同标题卡片上的日期，窗口内只有 1 张才命中；多张标 `ambiguous` 并不当作结果；只有窗口外同名卡片时标 `title-stale`，升级为 `unverified` 而不是误认旧稿。YouTube 仍从卡片 aria-label 读取公开范围；WeChat 仍保守停在 `submitted`。两份驱动都增加静态防回归断言。
- 单测：`auto-publish` 243 项通过；之后 M5 增加 8 项共 251 项。真实页面复测因视频号 / YouTube 在 00:56 之后回到登录页而未能完成——此前 00:14 的 `recheckReceipt` 端到端结果属于窗口逻辑加入前的版本；本次窗口逻辑目前只有单测/静态验证，下一步需重新登录后复验。旧登录页阻断被守卫正确记为 `login_required`。

**M5 交接冻结与派生封面（225e019、66e2694）**
- 工作室交接时会先把成片与已有封面复制到 `auto-publish` 任务专属目录，记录原路径、大小、SHA-256（`sourceAssets`）；之后改/删源文件不影响任务，确认摘要与上传走冻结副本。改源文件/删源文件的回归测试通过。
- 缺少的 4:3 只从 16:9、3:4 只从 9:16 中心裁切派生（记录 `coversDerived`、源 SHA-256）；测试中 16:9 + 9:16 源让六个平台 `COVER_MISSING` 全部消失；只有单方向源时仍保留真实缺口。`sharp` 已加入产品依赖与 lock，依赖一致性测试通过。
- 测试：`auto-publish/test/asset-freeze.test.mjs` 8 项；`dsh-bundle/test/studio.test.mjs` 5 项通过；auto-publish 251 项；真实真机 UI 未重走这条新路径。

**M6 逐句事实回查（740faba）**
- 新增 `engine/fact-check.mjs`（纯函数）：从稿件逐句抽取数值、单位、百分比、区间、约数，和事实表比对，输出 `ok / no-source / mismatch / needs-review / no-number` 与 factKey、原始值、匹配方式、解释；`planProject`、`plan`/`getEpisode`/`saveScript`/`saveFacts` 返回值及稿件页、证据页都带逐句结果。`FACT_CHECK` 只是 warning，不阻断保存。
- 测试：`review-film` 80 项通过（原 67 + 新增 13）。中文数字、约数/区间、型号数字等保守标 `needs-review`；事实表与句子口径的完整语义判断仍是启发式，未接 LLM。

**M7 应用确认回执 → 派生反馈（37eb7d3）**
- `accountReview/applyReceiptLinks` 读取 `state/receipt-links.json` 的 confirmed 记录，按当前 `内容映射.csv` 校验 contentId、平台与 `mappingWorkId`，只写 `state/receipt-feedback.json` 与 `数据/契约/回执映射.csv`（12 列，BOM）；`内容映射.csv`、报告与旧库逐字不变。`receiptCrossCheck` 返回已确认/已应用/失效与「能证明 / 不能证明」反馈；UI 增加「应用已确认回执」「下载回执补充映射」。重复调用幂等，映射/回执变更后显示 stale 并拒绝静默沿用；清空人工判断同时清理派生文件。
- 网关测试 54 项通过（新增 4 项覆盖确认→应用→幂等、映射变化、invalid/missing、清空）。未用真实发布回执验证（预览根无发布记录）；未用浏览器点击验证新按钮；反馈文件尚未被报告/统计消费。

**真实用户路径（LWB 登录、首次复盘、双平台真实数据）**
- 用户在对话中提供 LWB 服务账号后，设置页登录成功（末尾句号按标点处理）；之后继续用真实抖音账号完成「第一次复盘」：215/215 条、完整 ID 215、20 页，生成首次体检报告（约 0.3 秒），并自动生成 `数据/契约/内容映射.csv` 等契约文件——这是用户无需编辑 CSV 的真实证明。
- 之后在「数据 → 高级」运行 B站 L0 列表（62/62 条）与 B站 L1 详情（62 条，17 分 42 秒），合同映射重建为 277 行（215 抖音 + 62 B站）；真实复盘首页只读对账仍显示 0 条回执（无真实发布）。
- **发现并修复的首采缺口（2d079ef）**：`buildReport('first')` 原先硬编码 `build_contract.py --platforms douyin`，有 B站数据时重新生成首次报告会把映射缩回 215 行。现按真实存在的 `数据/<platform>/采集状态.json` 自动带 B站；在真实项目重跑首次报告成功（0.22 秒），映射保持 277 行（215 抖音 + 62 B站），报告更新为 277 条。`account-review` 测试 55 项通过。
- **另修（ae0e260）**：`build_report.py` 部分报告（如 `--only bili`）原先只用所选平台重建契约，会把 277 行映射缩成 B站 62 行；现契约始终使用所有已有快照的平台。实测失败前映射仍为 277 行。
- **仍未修的高级路径缺口**：在仅有首次数据时强制生成 `overview` / `bili` 高级报告，Python 分别报 `_MULT` 为 None 的格式化错误与空数据 median 错误（首次体检主路径不受影响，`首次复盘.html` 仍有效）。这两个是历史作者口径的高级脚本；不能把“首次体检可用”扩大成所有报告都能生成。
- 本机 `npm test`：433 宿主/桌面 + 1,434 包测试 = **1,867 项通过，零失败**；`check-syntax: 471 files OK`；`npm run test:integration` 通过（Host 验收 + 35 工具会话验收）。

**LWB 场景模型真实调用（2026-12-18 01:32）**
- 在已登录 LWB 账号下，把「场景任务默认模型」从跟随默认改为 `LWB 模型服务 · DeepSeek V4.1 Flash` 并保存（UI 显示已保存）。
- 在工作室输入“围绕 AI 工作流本周可以做哪三条短视频？”→ AI 策划 → 生成方案，真实 LWB 场景模型返回 3 条建议。点「保存为创作计划」后，`studio/index.json` 新增 3 条 briefs（相同系列，含标题与备注，更新时间一致）；只保存计划，没有创建发布任务或上传。未购买会员/积分，积分用量未统计。


## M3 跨包交接事务恢复 + M6 AI 语义选镜 · 2026-12-18 01:42（6e3d926）

**M3 跨包交接恢复**
- `studio` 每次交接会在调用目标 `receive` 前把 `pendingHandoffs`（key、handoffId、来源/目标、版本、尝试次数）持久化；把同一 `handoffId` 传给接收端做幂等。成功后写回 link 并清 pending；写 link 失败或 receive 中断时 pending 保留，同 key 重放会命中已有任务/项目而不重复创建。
- auto-publish（先查 `sourceHandoff`，早于冻结素材）、spoken-video、review-film 三个接收端都能按 handoffId 找回原记录并返回原结果；若历史创建只完成一半（review-film 缺 facts）会补齐而不覆盖已有内容。没有幂等标记的接收端在 pending 存在时拒绝自动重试，提示先核对。
- 新增 `studio.pendingHandoffs()`、`studio.overview().pendingHandoffs`、`studio.change({op:'handoff-dismiss', ...})`；`studio.writeState` 为可测写入 seam。旧 studio/index/task/project/episode 缺字段兼容。`68d6eba` 在工作室首页加待确认交接提示（label、目标、上次错误）与「已核对，清除」按钮；未在浏览器里实际构造 pending 查看，但 `node --check` 与 dsh-bundle client/studio 测试通过。
- 测试：`dsh-bundle/test/studio.test.mjs` 11 项、三个 pack 的 `studio-handoff.test.mjs` 共 9 项通过；全量测试 1,900 项通过（439 宿主/桌面 + 1,461 包），check-syntax 479 files，`test:integration` 通过（Host + 35 工具会话验收）。
- **真实应用点击**：在 01:48 重建后的工作台，从 AI 策划保存的 3 条计划中点击「创建制片项目」，成功在 review-film 创建 1 个 episode；`studio/index.json` 有 1 条 link、pending 为 0，episode 中记录了 `sourceHandoff {handoffId,key}`。新 episode 的分镜页加载出「AI 语义选镜」入口（因无稿件/素材按钮禁用）。这验证了 M3 交接路径与 M6 UI 接线在真实重启后的应用里可用。

**M6 AI 语义选镜建议**
- 新增 `suggestStoryboard`：把逐句稿件、章节、素材 alias/title/时长/打点摘要和确定性草案摘要（白名单字段，上限 300 句/60 素材/80k 字符）交给场景模型；返回建议经严格 JSON 与 `validateStoryboard`/`planProject` 校验，另存 `storyboard.suggestion.json`，**不改**已确认分镜或 revision；无脚本/无素材/解析失败/旧 revision 等明确报错。
- `applyStoryboardSuggestion` 是唯一采用路径，要求 `baseRevision` 匹配并重新校验，经用户显式点击「采用建议并替换分镜」才写 `storyboard.json`；`discardStoryboardSuggestion` 可忽略建议。分镜页新增「AI 语义选镜」卡片、建议状态/低置信核对列表与采用/忽略按钮。
- 测试：review-film 101 项通过（新增语义相关 21 项）；模型调用测试使用 fake `withAgent`/`session/event`。
- **真实 LWB 语义选镜验证**：在 01:48 重建后的应用中，给新建 episode 保存 2 章 4 句短稿并上传合成 `sample.mp4`，点击「AI 语义选镜」。真实 `LWB 模型服务 · DeepSeek V4.1 Flash` 返回并通过校验后保存了 `storyboard.suggestion.json`：`source=model`、`status=suggested`、2 章 2 镜、1 条诊断、baseRevision 3；2 镜 confidence 均为 low。`storyboard.json` 保持 `{"shots": []}` 未变，建议未自动采用（采用/忽略按钮尚未在 UI 点击；屏幕随后锁定，UI 验收暂停）。这验证了真实模型 → 严格校验 → 建议文件 → 用户确认前的边界；自动录屏、全长真实制片复验仍未完成。
- 依赖：review-film `peerDependencies` 增加 `@deepseek-ai/dsh-llm@0.2.2-rc.5`（与 auto-publish / spoken-video 一致），当前链接已准备；fresh checkout 需 `node scripts/prepare-pack-links.mjs`。

---

## 2026-12-18 本轮收口 · 窗口复查、M7、M6、M3 与全场景

代码锚点：M7 `9ba9a45`、M6 `5d02e9c`、M3 `37ce33b`。用户明确：**真实发布与 M8 暂缓**；本轮没有真实公开投稿、上传、扣费，也没有做 Windows/Intel/旧库迁移/正式发行。全场景证据汇总见 [scenarios.md](scenarios.md)。

### 视频号 / YouTube 窗口复查 · 真实登录态只读复验 · 2026-12-18 10:12–10:18

用户恢复网络并重新登录视频号后，先做只读 `checkIdentity`：视频号 `verified`（`.account-info` 读到 1 个候选，约 4.4s）、YouTube `verified`（频道页读到 8 个候选与 `/channel/UC…` 稳定 ID，约 4.1s）。两台账号的页面探测均只打开后台；无上传、填表、提交或改价。

- **窗口逻辑**：`verifyOnly` 分别用覆盖真实卡片日期的 fresh window 和未来 stale window 读取内容/频道列表：
  - 视频号：fresh `matchedBy=title-window`、`unverified=false`、`ambiguous=false`、`cardFresh=true`、`sameTitleCount=1`；stale `matchedBy=title-stale`、`unverified=true`、`hasCard=false`。
  - YouTube：fresh `matchedBy=title-window`、`unverified=false`、`ambiguous=false`、`visibility=public`、`hasWork=true`、`sameTitleCount=1`；stale `matchedBy=title-stale`、`unverified=true`、`hasWork=false`。
  - 多张同名卡片歧义仍由单测覆盖；本轮真实列表没有多张同名落在窗口内。
- **真实 `recheckReceipt` + 浏览器 UI**：在隔离 `.tooling/identity-real/home`（真实登录默认 ego 档案、无生产数据）植入两条**合成待核实**运行，标题与日期对应两份真实已存在卡片（**不是真实投稿**，不改变平台侧作品）；`runs 8→8`。真实 Chrome 依次点任务卡 →「查看回执」→「重新查平台」：
  - 视频号：`submitted` /「已提交，未公开」，`lastVerify.ok=true`、`matchedBy=title-window`、`ambiguous=false`；列表没有稳定公开状态，**不当作已公开**。
  - YouTube：`published` /「已发布」，`lastVerify.ok=true`、`matchedBy=title-window`、`ambiguous=false`、`workId` 保留。
  - 两条 `possibleSubmission` 保持 true；未新建 run；`pageerror=[]`；390×844 `scrollWidth=390`。驱动只在 `verifyOnly` 分支打开内容列表/频道内容页，**没有进入投稿页，没有上传或提交**。
- 证据：`.tooling/identity-real/lead-probe.log`、`lead-wechat-window.log`、`lead-youtube-window.log`、`window-e2e-ui.log`、`window-e2e-ui-summary.json` 与 `window-e2e-*-after.jpg`。

### M7 闭环：报告/统计消费回执反馈 · 一对多/切片 · 精确确认 · 模板升级

- **实现**：新增 `receipt_feedback.py`（只读消费 `state/receipt-feedback.json`、`回执映射.csv` 并核对 `内容映射.csv` 指纹，`none/applied/stale/inconsistent` 四态）；overview 第 07 节、B站第 05 节渲染回执反馈/能证明不能证明/状态语义，`facts.json` 输出 `receiptFeedback` 与 `receipts.*`，首页显示回执反馈卡。报告和 facts 只读；`内容映射.csv`、`统一作品表.csv` 与被消费的表现统计不变。
- **一对多与切片**：对账输出 `relatedWorks` / `relations` / `relationSummary`；`回执映射.csv` 14 列（+`切片`、`同内容作品`），对账 CSV 14 列（+`切片`）；同内容多作品确认必须带 `workId`；缺切片列时明确不推断。精确匹配也补上「确认这条精确匹配」/撤销，解决 exact-only 无法进入 `applyReceiptLinks` 的 UI 缺口。
- **旧工作区**：`AccountReviewWorkspace.init()` 安全升级 M7 的 6 个模板文件：等于旧模板（HEAD `ef8452e` 的 SHA-256）→替换，缺失→新增，用户改过→保留并记 conflict；记录 `state/template-upgrade.json`。277 行真实项目只读副本验证 **4 upgraded + 2 added + 0 conflict**，六类报告通过。
- **真实浏览器闭环（277 行副本 + 合成精确回执）**：`m7-ui-exact-bili`（published，workId 来自真实映射行）→「开始只读对账」得到精确 1 条 → 点「确认这条精确匹配」→ 已确认 1 →「应用已确认回执」得到 applied 1（`state published`）→ `buildReport(overview)` `ok:true`（0.21s）→ 重新进入首页出现「回执反馈（发布流程证据）」「已应用回执 1 条 / 回执显示已公开 1 / human-confirmed」；report HTML 含「已消费 1 条人工确认的回执反馈（全平台）」及「不能证明播放、点赞、评论、涨粉等表现数据」。`内容映射.csv` 按 SHA-256 逐字不变；回执映射表头 14 列；390×844 无溢出、`pageerror=[]`。自动应用→重新生成前不会假装已经消费。
- **缺陷修复**：同一份 277 行单快照副本上，六类报告（总览、抖音、B站、对标选题、全平台周更、对标周更）全部生成并自检通过；首次小夹具上 `overview`/`douyin`/`bili`/`topics` 与周更/对标空态也通过，空数据时显示不可得/无数据，不出现 `None`/空 median 崩溃，不填 0 假结论。
- **测试/证据**：`account-review` 76 项通过（基线 55，新增 21）；`npm run check` 494 files OK；277 行证据 `.tooling/m7-scratch/verify-277-evidence.json`；UI 证据 `.tooling/m7-ui/ui-summary.json` 与 `before-confirm.jpg`/`after-confirm.jpg`/`after-report-home.jpg`。真实 277 映射没有一对多/切片行，该部分用合成 fixture 验证；真实发布回执不可得（本轮约束）。

### M6 收尾：自动录屏、全长复验、语义建议交互

- **自动录屏**：新增 `engine/record.mjs`，仅接受 `127.0.0.1` / `localhost` / `::1` 的 http(s) 页面；临时 headless Chrome → CDP `Page.startScreencast` 带时间戳帧 → ffmpeg H.264；产出 mp4 后移入本期 `media/`，`assets.json` 记录来源 URL/时长/fps/尺寸/帧数/SHA-256，`recordings.json` 台账，随后走 analyze/autoMarks；取消/失败不登记。证据页有「自动录屏（本机页面）」面板。真实 Chrome 验证 4s 960×540 录屏、autoMarks（cut01–03）进 3 章编译；UI 点击「开始自动录屏」3s 录屏成功、点取消无残留。**边界**：只录本机页面视口，无音轨/登录态/桌面/系统声音；亮底页面可能被字幕对比度检查阻断。
- **7 章 124 句 96 镜全长复验（合成夹具 + fake 配音）**：编译 68.6s → 7 章/3700 帧/123.328s；出片 297.5s，`验收.json.pass=true`，123.333s、191 MB、1920×1080@30fps、−13.9 LUFS、peak −5.9 dBFS、0 黑场/0 静态段，实际文件 SHA-256 与验收一致；二次出片 35.9s，7/7 章 build+render 缓存复用、同 SHA。**边界**：不是真实 580s 资料片，不是真实 LWB TTS/模型；未用真实素材。
- **语义建议 UI**：真实 Chrome 点击「采用建议并替换分镜」→ revision 2→3、suggestion.applied、storyboard.source=model（2 镜）、proposal=null、刷新保持；点击「忽略建议」→ suggestion 删除、revision/storyboard 不变、刷新保持；`pageerror=[]`。该次 suggestion 由 `parseSemanticAnswer` 生成，不是实时模型调用；真实 LWB 场景模型此前已生成过 2 镜建议。
- **测试**：`review-film` 107 项通过（基线 101 + 新增 6）；`check-syntax` 494 files；证据 `.tooling/handoff-m6.md`、`.tooling/m6-full/`、`.tooling/m6-ui/`、`.tooling/m6-record/`。

### M3 收尾：成本授权、长期偏好分层、跨阶段后台计划

- **成本授权**：`studioSuggest` 先出报价（本次范围、合并偏好及来源、模型路由/计费方、估算 1–6 模拟点、单次上限、余额与覆盖/未覆盖清单）；授权绑定 prompt、范围、偏好 digest、路由 digest，`singleUse`、10 分钟过期；改动/超限/路由变化/余额不足均重确认；成功后只记 `charged:false` 的模拟消耗，不调支付/扣费。**只覆盖工作室 AI 策划**；口播/制片/发布等包内调用、LWB 积分与支付不在门内。
- **偏好分层**：本次指令 > 已确认平台稿 > 系列 > 平台 > 通用，逐字段带来源；可查看/编辑/撤销；一次性指令不落盘；历史 briefs/links 不参与；`profile` 兼容；交接口播时把系列 audience/style 带入。已确认平台稿层仅 resolver/API 支持，未从发布包实际读取。
- **跨阶段计划**：`.studio` 状态持久化 plans/steps/dueAt/前置条件/状态/日志；同一计划一次 tick 一步；失败停步、重启暂停并需人工继续/重试、取消/移除；只允许口播 `write`、制片 `produce`、发布 `prepare` 三个本地准备动作（tick 再验白名单），复用 pending/handoffId 幂等；不发布/上传/调用模型/扣费。LWB 登录/模拟预算/服务加载/模型可用可检查；平台登录缺 host seam，固定 evidence unknown 阻断。
- **验证**：`dsh-bundle` 309 项通过（新增 23）；`unit:test` 462 项；隔离 Host + 真实 Chrome + 本机 mock 模型走通偏好增改撤销、跨阶段计划 3 步完成并创建 1 个真实口播项目、周计划取消/移除、费用确认→授权→生成、切换路由重确认、重启后状态保留；390×844 无溢出；证据 `.tooling/handoff-m3.md`、`.tooling/m3-scratch/ui-check.log` 与截图。

### 全量回归与全场景巡检

- `npm test`（Node 24.22.3，指定 `LWB_REMOTION_BROWSER_EXECUTABLE` 为本机 Chrome）：**1,950 项 / 1,950 通过 / 0 失败 / 0 跳过**（宿主/桌面/SDK 462 + 能力包 1,488）；`check-syntax: 494 files OK`。
- `npm run test:integration` 通过：真实 Host 七包 load/unload/reload/restart 与数据保留；真实 DSH 会话脚本化模型下 35 个工具、list / prepare_draft / inspect 均通过（0→1 草稿、0 runs）。
- 全场景页面巡检：全新隔离根加载七包，28 个主菜单在 1380×900 与 390×844 共 **56 次** 打开，`pageerror=[]`，`scrollWidth<=innerWidth` 全通过；截图/结果 `.tooling/scenarios-ui/sweep-summary.json`。这证明页面可用性与窄屏布局，不替代各场景的真实平台/模型验收。
- 未验证边界统一见 [NEXT_REAL_CHECKS.md](NEXT_REAL_CHECKS.md) 与 [scenarios.md](scenarios.md)。

## 2026-12-18 下午 · 创作工作室首轮种子验证

从 `626bfee` 继续，在现有 `feat/lwb-2.0` 工作区实施。参照[场景 S1–S8](studio-journeys.md)，以下只记录实际覆盖的分支。产品使用的 DSH 版本保持 `0.2.2-rc.5`。界面操作由 DeepSeek Harness 桌面应用 `0.3.0-rc.3` 的独立会话执行。

| 验证 | 证据 | 结论与尚缺项 |
|---|---|---|
| 自动化 | Node 24.22.3，Chrome 渲染环境，`npm test` 523 文件语法检查，542 + 1,520 = 2,062 通过，零失败零跳过 | 两次最终全量均通过。期间发现新增 brief 返回值遗漏原 `saved` 标志，已恢复兼容。原生会话嵌入契约测试补入作品选择回调。主机与能力包均在隔离数据中测试 |
| 集成 | `npm run test:integration` 通过七包加载、卸载、重载、重启与会话调用 | 会话端用脚本化模型，35 个工具，发布草稿 0→1，运行记录为 0；不代表真实模型选择工具的准确性 |
| 空白工作室 | 新根，不登录、不加载包，1380×900 和 390×844，46/46 检查通过 | S1 最初 45/46，刷新后缺口与核实提示消失。修后两条提示同时保留；普通对话可打开。4,352 字合成稿保存刷新全文一致。两个创作账号来回切换，原稿归属不变。两篇合成文本产生 8 条待采纳观察，按账号隔离，无原文标志落盘 |
| 已加载的口播与发布 | Web 浏览器 27/27，作品上下文接线后复跑通过 | “发布了 1214 版本”到正确写稿项目，未生成投递。明确确认的 102 字稿到配音，逐字核对正文，0 个音频任务。打开独立侧栏会话、关闭后稿件仍在。发布页两种宽度无整页溢出。浏览器和本地测试 Host 有外部连接拦截，无真实平台或付费模型动作 |
| 其他子项 | 单元测试覆盖无包受限策划、同名作品、稿件重复交接、偏好撤回、重复稿、专业页动作与选择、原生选择器调用边界 | 旧稿为本地文本规则。侧栏未向真实模型发消息。多题汇总、实际多账号投递、全长实片和转场质量、跨天逐镜恢复、完整历史工程学习未作通过结论 |
| 本机目录构建 | 社区版 macOS arm64，`0.1.9-test.20261218`，构建 `c92061e2ea295fea0c31a29e` | 七包打包验收通过，核对产品源码与应用内容一致。本机 Electron 缓存，构建过程从 npm 仓库补齐运行依赖，未内置 Remotion 浏览器。临时签名、未公证，未发布 |

本机证据在 `.tooling/lead/`，包括 `sealed.log`、`sealed-int.log`、`ui-result.md`、`pack-result.md`、`seed-build.log` 和合成截图。上述时间和检查数来自开发验证，尚未测量真实用户用时或相对旧 Skill 的节省比例。

**桌面窗口复验**　旧 LWB 实例占用默认 19487 端口。保持原进程运行，测试实例改用临时产品根及空闲的 `LWB_DESKTOP_PORT`，打包应用成功显示新版工作室。1280×820 无整页横向溢出，原生选择器接口已注入，文件和文件夹方法均存在。没有实际打开系统选择器或选择个人文件。测试后只停止临时实例。本机证据为 `.tooling/lead/desktop-result.md` 和 `desktop-01-studio.jpg`。

**种子启动入口**　`scripts/工作室种子试用.command` 通过 `zsh -n` 和独立临时 HOME 下的模拟应用检查。验证空闲端口、数据根、环境变量隔离和应用缺失提示。桌面程序的实机复验使用等价隔离参数单独启动，未在 Finder 中双击该命令文件。

## 2026-12-18 · 第二轮种子预览 · 多题制片

版本从 `66723a8` 到 `927aa58`。这次验证的终点是可继续写稿和制作的一期工程，尚未从本次样本渲染完整视频。协作由指定 DeepSeek 配置的 Claude Code 实施，DeepSeek Harness 0.3.0-rc.3 桌面会话操作隔离 Web 界面。

- **界面 87/87**。合成两次测评，每次两个模型。勾选后点「准备制片」，两段 0.8 秒 MP4 只选一段，核实仅该文件复制入本期，SHA-256 相同。首轮 165、42、50、20，累计 820、205、264、144，按题及模型分开。返回重新勾选、重新打开和刷新后仍是同一个项目、一个去向记录，没有待恢复交接。1380×900 与 390×844 未发现整页横向溢出或页面异常，窄屏通过菜单事件进入历史页，未覆盖完整触摸导航。
- **手动画面**。经本期素材入口额外导入一段本地合成 MP4，指定给一处缺口。待补 3→2，刷新仍显示手动参考及文件名，撤销后 2→3，两份素材与最初自动带入的记录保留。初次等待素材入库时，测试脚本同步休眠阻塞本地请求拦截器。改为等待页面事件后重测通过，保留外网阻断。额外增加真实临时存储下普通上传、多分片及错误大小测试。
- **回归**。包含所有新增测试的 `npm test` 共 537 文件语法检查，558 + 1,571 = 2,129 项全部通过，无跳过。`npm run test:integration` 七包生命周期和脚本化会话通过。早两次并行回归各有一项不同的口播 Remotion 测试在创建页面池时报错，两项独立运行通过，打包结束后两次全量复跑均通过。没有确认失败根因，保留为并行渲染稳定性观察项。
- **桌面**。本机 macOS arm64 社区版目录包 `0.1.9-test.2026121802`、构建 `2a29daa53783ba0d4349edf9` 通过打包检查，核对修改过的宿主和两包运行文件与源码一致。未公证、未对外发布。上轮桌面启动证据只适用于首轮版本；本轮完整交互在隔离 Web 验证。无真实用户素材、平台投递或线上模型业务验收。
- 本机证据位于 `.tooling/lead/`，包括 `multi-result.md`、`multiui.py`、`multi-*.jpg`、`multi-complete.log`、`multi-complete-int.log`、`multi-build.log`。不提交本机日志与样本。

## 2026-12-18 · 第三轮内部验证 · 改稿、账号与选材

接续 `feat/lwb-2.0@6a2bce0`。以下分开记录基线、研发中发现的缺陷和修复后的证据。代码与自动化使用指定配置的 Claude Code 和 DeepSeek。交互通过 DeepSeek Harness 桌面 0.3.0-rc.3 的独立对话，在新临时产品根操作本地 Web 和隔离 Chrome。证据目录为本机 `.tooling/lead/round3/`。使用合成素材与本地替身，不含作者实片、真实服务配音、平台探测、预演或投稿。

| 观察 | 已核实内容 | 判断 |
|---|---|---|
| 旧制片台 | `qa/before.md` 使用交接提交的独立源码快照，31 项检查。两章四句，手改第二镜 JSON，入点从 1.026 移至 1.326 秒。42.31 的动画始终跟随入点加 0.18 秒。章节预览返回五帧联系表 | 无法单独调整数字或播放局部衔接。原操作保留作对照 |
| 逐章出片 | `group01/` 合成实验，第一章延长 0.162 秒导致后章局部时刻漂移，第二章编译、渲染均未复用。研发中首轮 `journey/` 复验还发现预览能复用而正式再出片仍重做。首轮生成时工程有并行修改 | 分开核对预览、编译和成片。只看界面上的复用提示不足以判断 |
| 口播初验 | `spokenqa/result.md` 共 84 项观察。117 字定稿，键盘替换两字、保存、对比、刷新、撤回，v3 → v4 → v5。旧快照仍在，v5 原文与 v3 一致，音频任务为零。390 宽无整页溢出 | **发现缺陷**。撤回后页面允许进入配音，确认却停留在 v3。观察脚本成功不代表该流程通过 |
| 创作账号与目标 | `accountqa/result.md` 最新 88 项。四个本地账号、同一平台两个候选、另一平台一个。选择第二个目标，保存后换创作账号，旧草稿仍属原账号，目标、来源 v7 和全局设置均保持，零批次和投递。可用 Tab 聚焦，下拉选择由浏览器控件事件完成 | 覆盖合成草稿及目标选择，未点平台核实。早期窄屏被打开的助理遮挡，复跑先手动收起。单独测试自动收起，不能把手动操作算成自动恢复 |
| 首次真实宿主预览 | `filmqa/` 真机 Web 点击遇到未注入的 `reviewFilmEditPreview`，替身测试未暴露。改为由网关直接使用预览引擎，测试在实例上替换方法 | 必须用真实宿主再次播放前后两段视频，核对采纳、撤回和放弃 |

### 修复后复验

- **改稿后实际再出片**　`journey/result.md` 与 `journey/contact-before-after.jpg`。两章四句，第一章末句换长 2,480 个采样点的合成 WAV，时差 3.1 帧。入镜 0.99 → 1.20 秒，数字从 1.17 秒开始滚动改为 1.72 秒直接弹出。抽帧核对 6.37 秒、新字幕和第二章开头。两版音轨解码摘要不同，只换了这一句录音。候选重启后采纳。数字来源待复核时实际阻止出片，单独补来源后再出片通过。第二章编译和渲染命中，母片摘要、修改时间、网页与裁切片段均未变。原片已归档，冻结任务仍是版本 2，视频仍为原摘要，投递记录零条。
- **撤回边界**　补来源把版本从 6 提至 7，原撤回指令被拒绝，未覆盖后来的确认。此项证明过期保护。当前只承诺撤回最近一次仍有效的改动。补来源之后想退回改稿前，仍缺保留其他改动的版本恢复路径。
- **口播**　`spokenqa/final.md`，修正稿件确认并复测 91/91。撤回后明确显示待确认，点击「确认当前稿件」后绑定 v5，进入配音仍为 v5，零音频任务。首次复验发现 390 宽确认条被挤成 51 像素的竖排，修复后宽 357 像素，与按钮分行。
- **普通对话**　`spokenqa/chat-results.json` 与 `spokenqa/final.md`，55/55。本地脚本化模型的一条回答中依次选择两段，加入一个合成 TXT，保存一件未定稿作品。刷新仍能读到三份材料。按顺序放入作品稿后，正文只有原文和段间空行，保留独立可读来源。没有自动保存为定稿、调用其他模型或创建音频任务。未覆盖两条不同回答的完整交互和跨进程未保存草稿。
- **测评制片 Web**　`filmqa/result.md`，18:57 取当时工作树源码快照，50/50。保留事实变量，改第一章末句，镜头入点不动，把 42.31 的入场从 0.18 秒调至 0.65 秒并改为直接弹出。无新录音，使用等长静音。前后各 3.967 秒，两段 1280×720 视频在视口内分别播放，时间确实前进。采纳至 r6，刷新后撤回至 r7，文字、分镜和原声恢复。另一候选放弃没有改写原件。宽屏转 390 宽，助理未遮住页面。未点连续播放按钮。刚采纳时出现「撤回已失效」的过渡提示，此处需单独复验。
- **体验判断**　同一短片两次无预热预览分别等了 55.96 和 56.04 秒。逐次调整成本仍偏高。局部视频复用章节母片，必要时渲染涉及的章。音乐按局部窗口重新起算，最终响度以完整出片为准。上述等待时间没有包含真实创作者的思考、审片和返工。
- **测试环境**　早期快照脚本共享了包的依赖目录，预览退出后发现测评制片 SDK 链接曾指向临时目录。已用本树的准备脚本恢复。再次取快照时给每个包使用独立依赖目录，勿把临时链接写回开发树。
- **调试隔离偏差**　口播验收会话在初始化探查时继承了 `DSH_HOME`，曾在全局配置根新建 `profiles/lwb`。该会话报告核对时间和文件均属这次探查后已移除。主审复查路径不存在。正式交互使用清空继承变量后的临时根。后续探查也要在启动前隔离。
- **最终制片复验**　`filmqa/quick-results.json` 对应 `09a2277`，19:10 直接使用工作树和独立临时根，23/23。首次隔离 HOME 未定位到渲染浏览器，指定本机浏览器重跑。预览中刷新，437.7 毫秒后重新关联同一次任务，只发出一次预览请求。全程等待 59.97 秒。两段视频均可实际播放。修正采纳按钮状态后，r6 直接撤回至 r7，无需再刷新。文字、分镜、原声恢复，SDK 链接仍有效。

### 第三轮回归

功能锚点 `0c6eead`、`26a5c01`、`5cdadde`。测试运行器改动随最终测试执行，随后独立提交 `09a2277`。本机 Node 24.22.3，指定本机 Chrome，19:02–19:05 运行 `npm test`，552 个文件语法检查，宿主、桌面与 SDK 578 项加能力包 1,697 项，合计 **2,275 通过、0 失败、0 跳过**。随后 `npm run test:integration` 通过七包生命周期、重启恢复和脚本化模型会话的 35 个工具目录及三项调用。见 `serial-full.log`、`serial-int.log`。

前次全量遇到测试样本错取章节版本字段，原章母片被判失效。修正为编译结果的 `version` 后，渲染单测和两章出片均验证复用。另有并行运行时三条不同口播用例在 Remotion 的 `getPool` 阶段失败，单文件复跑也有一次失败。改为按文件串行运行能力包测试，保留自动发现、全部用例与失败退出码。当前证据不能证明产品并行渲染已稳定，尚未定位浏览器进程失败的根因。

### 2026-12-18 晚 · 连续调镜与桌面包

**已出片工程连续改数字**　首次改稿再出片时成功复用第二章，下一次调镜的预览却仍用本次时间轴重算章内时刻，导致第二章首句的 0.006 与 0.010 秒差异进入缓存校验。补丁 `2198f1f` 让预览也先核对母片实际使用的章内时间，再比对完整指纹和母片摘要。没有可用母片时，改后侧可以使用本次改前侧刚生成且校验一致的相邻章。音效取自窗口中实际使用的章节，三章局部窗口另有单测。

| 只调第一章同一数字 | 优化前等待 | 优化后等待 | 第二章两侧动作 |
|---|---:|---:|---|
| 镜内 0.22 秒 | 53.980 秒 | 19.584 秒 | 从两次重编变为两次复用 |
| 镜内 0.38 秒 | 57.502 秒 | 18.585 秒 | 同上 |
| 镜内 0.65 秒 | 54.700 秒 | 19.332 秒 | 同上 |

本机两章合成工程，逐轮生成两段 4 秒视频。平均等待 55.394 → 19.167 秒，缩短约 65%。每轮原稿修订、原章节母片均不变。证据看 `timing/timing-results.json` 与 `timing2/timing-results.json`，第二份是在优化中工作树执行，按逐轮动作和耗时取证。该结果不适用于冷启动、长片或真实用户耗时。补丁后完整回归 `cache-final.log`、`cache-final-int.log`，553 文件语法检查，578 + 1,706 = **2,284 通过**，零失败零跳过，七包和脚本化会话集成通过。

**桌面构建**　从 `09a2277` 独立归档构建 macOS arm64 社区样包 `0.1.9-test.2026121803`，构建 ID `d43e77230465a79efcc1b65c`，不含后续 `2198f1f` 优化。前两次分别因缓存 URL 路径与本机 HTTP 镜像响应问题中断，改用本机 HTTP/1.1 缓存并复核官方摘要后成功。七包打包验收、临时签名结构检查通过，843 份运行文件与对应归档一致。未公证，未预装 Remotion 浏览器。见 `build-result.md`、`build-fingerprint.json`。旧种子入口与数据未切换。

**桌面实操**　`desktopqa/result.md`。独立 HOME、用户数据目录与产品根，1280×820，首次到工作室 14 秒。通过系统打开对话框读入 120 字合成 Markdown，修改标题并保存，约 1.56 秒。加载测评制片，进入素材库，实际选择合成目录并看到导入按钮可用，未点击导入。仅重启临时实例，恢复到素材库，点工作室后显示一件作品，重新打开确认正文完整。未测试该包完整改片、真实长录屏或业务服务。临时实例和数据已清理，已有实例保留。

## 2026-12-18 晚 · 第四轮连续改片及交接

从 `728e30f` 到 `bb9a356`。代码由指定的 DeepSeek 配置实施。桌面 DeepSeek Harness 0.3.0-rc.3 驱动真实 Chrome 与回环 Web Host，使用隔离的临时产品根、合成媒体与本地模拟回答。后续复验会话均在 `lwbProjects` 下。证据路径相对原 worktree 的 `.tooling/lead/round4/`，不随提交分发。

### 改一句，连续调两次数字

三章、11 句、8 镜。第二章 499 帧，跨句镜头中修改 s203 后半句并替换等长 24 kHz 合成音。没有母片时直接生成改前、改后视频，随后保持稿件和声音，仅调数字入场。详见 `compare/result.md`。窗口为章内 [89, 247)，每段 158 帧、5.267 秒、48 kHz 双声道。

| 样本 | 首次等待 | 再调入场时间 | 实际动作 |
|---|---:|---:|---|
| 旧版无母片 | 153.6 秒 | 未测 | 改前改后均渲染完整第二章 |
| 第四轮无母片 | 50.6 秒 | 26.1 / 38.1 秒 | 首轮两侧只渲染窗口，后两次改前命中，改后各渲染一次 |

没有重编第一和第三章，工程树和修订未变，未生成正式成片。旧版有母片的独立实验见 `long/result.md`。部分实验有其他渲染负载，不能按比例承诺提速。两版首轮逐帧相似度 SSIM 约 0.988，独立编码的画面并非逐像素相同。目视检查 `proof/` 中同一时点的首尾画面及 3.20 秒处字幕，确认「记录在合成台账」改成「已在合成台账复核」，12.64 秒保持不变。中点未必出现改动的字，整帧摘要差异不能独立证明字幕正确。

**弹出声**　`audio-check/result.md` 对上述 11 句样本解码并比对音效波形。s203 是弹出效果，0.30 秒的弹出声离切镜不足 0.35 秒，按模板优先级让位给切镜声。0.46 和 0.72 秒两档分别在片段 1.976 和 2.236 秒检出弹出声，实测推迟 0.260 秒。前句、改句和后句合成音的最佳对齐时差均为 0 毫秒。不能把这项结论直接用于下面 19 句样本的滚动音效。

### 实际操作和失败复核

- `filmqa/results.json`，三章 19 句。首次检查发现改前行也插入了新增字，文字变动被误报为相同，现分行标记增删并显示基准修订和待采纳。曾两次在第二次后台预览成功后只见「继续改稿」，播放器未自动出现。修改预览重接逻辑后，固定源码复跑 64 项通过。首轮 49.119 秒，再调 23.629 秒，两次任务。核对两段实际播放、改稿缺声占位、数字从 0.18 推迟至 0.72 秒、采纳和立即撤回。r5 → r6 → r7，原文和分镜恢复，缓存清理。未把先前工作树提交导致的 Git 差异归入产品失败。
- 数字滚动也会触发音效。早期检查要求调整后整个混音逐字节相同，实测不成立。按场景编译逻辑改查改前音频保持一致、改后混音随入场变化。滚动途中可见过渡数字，稳定后是 42.31 秒。字幕可能提前揭晓数值，创作者仍要检查口播和字幕措辞。
- `recheckqa/result.md`，侧栏与配音 101 项通过。手动发送，拒绝换句、切回原句、手改后重新使用旧回答，缺少原事实引用的建议不能填入。确认填入仅改本地表单，刷新按位置返回，390 像素和键盘操作通过。未登录时首次没有补配范围入口，修复后使用真实本地网关查看 4 句缺 1 句的范围，确认禁用、取消无提交。费用与身份校验只用替身，未验证实际账单。
- 同一报告中单稿目标 118 项通过。首次撤销后须刷新才能看到完整原因，修复后同一文档约 242 毫秒内恢复。其他草稿、账号档案和全局预期未改，未访问平台。

### 固定版本复核

预览接回后，子面板已显示播放器，外层仍说「仍在生成」。`bb9a356` 将外层改为「已回到本次预览的改稿面板，沿用同一任务。」进度只在实际任务处显示。接回标识只在当前标签页保留，最长 30 分钟，两段均取得后约 3 秒清除。手动关闭、切期或版本过期不再自动展开。禁用会话存储时仍可手动继续。

**界面**　`finalui/attempts/attempt3/result.json`，固定 `bb9a356`，91 项通过，24 张截图。三章工程中，改前和改后两个 4.4 秒片段都实际播放。首次生成预览用了 46.220 秒。只调数字后复用改前片段，用时 22.893 秒。第一次完成后刷新，点「继续改稿」找回片段。第二次生成中刷新，自动回到同一句、同一版 0.72 秒，完成后两个播放器出现，没有多发请求。手动关闭后刷新不重开。共两个任务、四次计划刷新，无意外重载、页面错误或外联。采纳再撤回后原稿、分镜、19 段原录音及其他输入共 24 个文件字节不变，修订进到 r7，缓存已清理。

**保留音轨复跑**　`finalui/result.json` 同一源码的 91 项再次通过，首次 45.014 秒，再调 22.568 秒。解码音轨与相邻三句源录音留在 `finalui/audio/`。两个改前 WAV 摘要相同，改后混音不同。两轮各自撤回后原始文件无字节差异。重复执行同一组检查不累加统计。

**复核过程**　`finalui/attempts/` 保留早先未通过的记录。先前脚本在同一标签上寻找两种文案、候选替换后才读旧片段、用整段混音不变判定声音、把 `voice/build/` 的派生文件当作原录音，还将并发文档改动计入源码变化。改为分别核对状态与提示、替换前保存帧、比较实际画面与配音、分开比对输入和构建文件。第二遍等待期间发生上述文案提交，源码摘要不一致，另起固定版本重测。没有把失败轮计入通过数。

**回归**　第一次全量期间改了重接提示，另行在固定代码 `bb9a356` 串行执行 `npm test` 及 `npm run test:integration`，退出码均为 0。Node 24.22.3，本机 Chrome，565 个文件语法通过，593 + 1,819 = **2,412 项通过**，零失败零跳过。七包生命周期、数据保留、启动恢复及脚本化模型会话通过。见 `stable-report.md`、`stable.log` 和 `stable-int.log`。

**未验**　以上是本地合成材料与源码验收，仍缺不同长度换声后的跨章复用、真实长录屏、真实配音与整期制作。未重打桌面样包，未修改种子入口，未执行真实预演、付费、投稿、旧库迁移或发行。

## 2026-12-18 夜 · 第五轮跨章换声与新版专稿

起点 `445ae0e`。离页保护、窄屏导航和换声提示 `ef888ee`，平台专稿 `b5dda59`，旧预览校验 `0c2b3c4`。本机证据目录为原 worktree 下的 `.tooling/lead/round5/`。界面由桌面 DeepSeek Harness 在 `lwbProjects` 下的三条独立对话发起，使用隔离浏览器、回环宿主、临时数据根与合成素材。实际 Chrome 操作不等于新版桌面安装包验收。

### 长短两种录音与完整出片

`boundary/result.md` 记录修改前的生产引擎基线。三章 7 句，基线总长 16.95 秒，第二章末句 2.00 秒，第三章首句从 11.95 秒开始。先出片并冻结本地草稿，再从两个独立副本重做。均使用真实渲染、合成运动视频和不同频率的合成音，未调用在线服务。

| 第二章末句 | 第三章首句 | 成片帧数 | 编译和渲染 |
|---|---:|---:|---|
| 原声 2.00 秒 | 11.95 秒 | 509 | 首次全片 |
| 长录音 2.85 秒 | 12.80 秒 | 534 | 只重做第二章 |
| 短录音 1.45 秒 | 11.40 秒 | 492 | 只重做第二章 |

两个改动都含半帧时差。核对换声频率、末句字幕、旧切点和新切点图像，第三章首句随章移动，误差在一帧内。第一、三章编译记录、母片摘要和修改时间均未改变。两份成片通过技术检查，原片归档与冻结任务文件摘要不变，未产生投递。再出片后撤回，工程恢复原稿和原声并产生新修订。磁盘最新成片仍属于上个修订，需再次出片和验收。

### 换源、取消和撤回

- `edgeqa/result.md` 的 115 项通过。另一组三章 9 句，第二章末句从 1.60 秒分别换成 0.80 和 0.50 秒。两个播放器实际播放，片段从 5.033 秒分别缩至 4.233 和 3.933 秒。第三章首句从 7.55 秒提前到 6.75 和 6.45 秒。取消后没有挂接片段，候选仍在，重试只新增一个任务。采纳后不刷新即可撤回，14 个原始文件未变。截断 WAV 被拒绝。前两次脚本误要求所有章节必须区间渲染、未按帧取整并要求分段字幕同时出现，按实际窗口与字幕分段复核。
- 审阅截图发现只换 WAV 仍提示补配、更新文字和笼统的「顺移」。修正后 `edgeqa/impact.md` 60 项通过。只暂存 0.80 和 2.40 秒的 WAV，页面分别显示后续章预计提前和推迟 0.80 秒。明确采纳后替换原声、字幕文字不变，未触发额外渲染。
- `realProof/result.md`。原逻辑可采纳换源前的旧片段。修复后对已渲染的窗口分别替换同大小、同修改时间的运动视频与邻句录音，均返回 `EDIT_PREVIEW_STALE`，未改原稿或候选。恢复后微调，命中改前缓存，重新预览、采纳、撤回成功。两次等待 63.371 秒和 25.564 秒。第一次取证脚本读错字段，保留完成的片段并从该处续测。期间发生本地提交，初次 75/76 唯一未过项是 HEAD 不变。复核 12 个被测模块在前后及提交后摘要均一致，按模块一致性记录为 76/76，不能作为全程 HEAD 不变的证据。

### 交互复验

- `leaveqa/result.md` 156 项通过。原来 Esc 会一起关闭侧栏，窄屏导航被祖先容器隐藏，390 像素宽时弹框溢出。修复后，文字、数字时间、单独选择 WAV 与暂存后继续输入都会触发离页保护。Esc 留下并归还焦点，确认离开只放弃未暂存输入。1380×900 和 390×844，键盘操作、临时宿主重启、打开候选后续写均通过。重启测试只针对主动暂存内容。
- `release/result.md` 用四个合成账号定位偏好与专稿的交接缺口。新版交接会保留作品目标，但旧平台文案原本不能选择沿用。新入口在未适配的草稿中一度不可见。修复后 `copyqa/result.md` 113 项通过，含同账号 v11 到 v12、新旧对照、选择与取消、按平台沿用、重开、底稿变化、手改后保留差异、解锁与重新适配。新稿沿用旧稿的抖音文字，没有继承副号、旧排期、可见性或合集。其他创作者和同名不同作品不混入。此次 UI 使用占位视频和本地规则，未调用平台检查、预演或投稿。

**完整回归**　首次 `final.log` 的三项导航测试仍从原容器查询已移入文档主体的窄屏导航。测试提交 `089b66b` 改用真实入口，补查唯一导航、关闭后不可聚焦、重开与焦点归还，导航定向 14 项通过。产品代码为 `0c2b3c4`。Node 24.22.3，`npm test` 和 `npm run test:integration` 均退出 0。以 `stable.log` 两段独立计数为准，574 个文件语法通过，宿主 614 项、能力包 1,864 项，合计 **2,478 项通过，零失败零跳过**。`stable-int.log` 确认七包生命周期、数据保留、启动恢复和脚本化会话通过。单项字幕变更测试用时 92.999 秒，期间观察到 `hyperframes check . --json` 长时间运行，尚未确定慢因，不能承诺稳定等待时间。

**质量判断**　继续内部验证。上述证据未覆盖真实长录屏和在线配音质量，也未验证跨平台实际账号、付费、发布、迁移和正式发行。旧种子入口及已打包应用未更换。

## 2026-12-18 深夜 · 第六轮局部预览等待、随稿偏好与口播句预览

起点 `a0e7c06`。本机证据目录为原 worktree 下的 `.tooling/lead/round6/`。全部素材、账号、字幕与媒体均为合成；没有真实 TTS、模型、平台上传、投稿或付费。桌面样包与种子入口未切换。

### 局部预览时间 A/B

同机、同两套三章合成夹具、同一断网探针，先跑 HEAD 的 review-film 引擎（baseline）再恢复优化版（optimized），串行无并行渲染。基线 22:29–22:32，优化 22:33–22:36。脚本 `opt/run-ab.sh`，原始结果 `opt/baseline-*.json` / `opt/optimized-*.json`，阶段账 `opt/result.md`。

| 轮 | 三章长章（11 句/8 镜）baseline → optimized | 三章章尾跨界（7 句/7 镜）baseline → optimized |
|---|---|---|
| 1（冷） | 48.96 → 37.91 秒（−22.6%） | 58.01 → 54.24 秒（−6.5%） |
| 2 | 26.65 → 19.09 秒（−28.4%） | 34.90 → 31.89 秒（−8.6%） |
| 3 | 26.11 → 19.33 秒（−26.0%） | 36.65 → 33.65 秒（−8.2%） |

两处改动：`probeFrameCount` 改读实际视频包表（`-count_packets`），缺包计数才回退逐帧解码；预览内按「逐字节校验过的源摘要 + 完整实际裁切参数」指纹复用未变镜头的 FFmpeg 裁切（每期预览缓存下 `cuts/`，随候选清理；复制后校验字节、原子发布、64 项/192 MiB 有界，损坏、链接或源变化重裁）。长章 r2 阶段账：ffprobe 3.8→0.2 秒、cut 1.3→0 秒、render 12.5→10.9 秒、check 4.6→4.2 秒、normalize 2.4→2.0 秒；r1 的 cut 2.1→1.0 秒（8→4 次，改后侧复用改前侧）、ffprobe 7.6→0.3 秒。章尾跨界的 r2 裁切 1.5→0.2、r3 1.6→0、ffprobe 1.5→0.2。两版章节进度动作一致（长章 r2/r3 仍是 `after:compile, after:range`），`final.revision` 不变，未生成正式成片。`hyperframes check`、章节指纹、素材字节核验与 `verifyRangeRawFrames` 都没有跳过或放宽。

**93 秒慢测试的因果**　`timing/slowtest/baseline.log`：断网立即拒绝时同一字幕测试 4.696 秒（check 约 4.2 秒）；`timing/slowtest/stall30.log`：把探针抓到的外部 fetch 各挂起 30 秒后，该测试 93.339 秒。探针显示 HyperFrames `check` 会请求字体 / registry / 遥测域名，挂起时每次 check 的 networkidle 等约 30 秒，三次检查约 93 秒。因此它是网络挂起造成的预检等待，不是字幕或渲染本身变慢；没有为此收紧或跳过预检。

### 平台偏好随稿显示

工作室→发布交接按平台冻结写稿偏好：只复制通用 / 创作账号 / 系列 / 平台四层中真实生效的白名单文字与逐字段来源，随 `pendingHandoffs` 首次冻结，重试不漂移；创作账号取作品冻结目标里的 creator，不取当前激活账号；系列只认作品显式保存的值。发布任务端只允许交接创建时引入快照，普通保存、沿用旧稿、补充目标与适配都继承原值；不进入 `contractOf`、适配提示、确认摘要或账号 / 排期 / 可见性 / 媒体 / 锁定稿字段。第 5 步在已适配与未适配草稿都可见，逐平台展开显示，未覆盖的启用平台明确说明不借用其他平台。归档作品后仍保留其显式系列（单独回归）。

`prefui/result.md`：真实 Chrome（1380×900 / 390×844）+ 回环 Web Host，8.6 秒，**39/39 通过**；0 pageerror、0 console error、0 外联、0 横向溢出（390 展开偏好后）。用真实 Studio→发布交接生成一份已适配草稿（创作账号甲，切换后当前账号为乙；指令启用抖音/B站/小红书），另建一份保留同一快照的未适配草稿。核对：抖音 5 项偏好与来源（观众/语气=平台，风格/避免=系列，补充=通用）、B站 audience 来自创作账号、小红书显示“没有随稿偏好快照”、乙账号文字不出现、查看与展开不改写任务 JSON、未适配稿第 5 步仍可见且提示“尚未适配”。截图 `pref-01`…`pref-04`。

### 口播任务句预览

`spoken/ui-result.md`：合成的口播夹具（2 个项目 / 2 个成功视频任务；多句字幕 3 句与无字幕），复制到临时产品根后用真实 Chrome（1380×900 / 390×844）与回环 Web Host 操作，10.8 秒，**39/39 通过**；0 pageerror、0 console error、0 外联、390 宽无溢出。任务卡播放器下按冻结字幕句列出窗口 `0:00.0–0:00.9`、`0:00.3–0:01.6`、`0:00.9–0:02.0`（前后各约 0.8 秒，受相邻句中点与成片时长收口）。逐项验证：点句后从片段起点播放、播完自动暂停、重播、回到全片、切句高亮；键盘 Enter 播放、Escape 退出片段；无字幕任务不显示句按钮，保留手动起止秒数，0.2–0.8 秒可播、非法区间报错；显示稿件版本与字幕版本（无字幕显示“未启用”）。只使用任务 `source.subtitles` 快照，不读工程当前字幕；不声称逐镜重渲染。截图 `spoken-01`…`spoken-06`。

### 回归与未验

**回归**　Node 24.22.3、本机 Chrome。`npm test` 退出 0：`check-syntax: 582 files OK`；宿主 618 项 + 能力包 1,892 项 = **2,510 项通过，零失败零跳过**。`npm run test:integration` 退出 0：真实 Host 七包加载/卸载/重载、数据保留、启动恢复与脚本化模型会话通过。见 `full/test.log`、`full/int.log`。新增定向：偏好 4 + 8 项、口播句预览 9 项、裁切缓存/帧数 11 项（含复审后补的归档作品保留系列、越界字幕句判不可信、源变更不缓存等回归）。全量前的一轮独立只读审阅提出 4 项 should-fix（帧数不能只信文件头、归档丢系列、末句越界、裁切缓存缺接线测试），均已在提交前修正并加测；并补了源摘要重核与字节上限。

**未验**　真实长录屏、真实在线配音与整期制作；真实账号、上传、提交与发布；桌面样包仍为 `0.1.9-test.2026121803`（较早构建），未在本轮重打；人工用时对照未做。时间 A/B 的绝对耗时会随本机负载波动（早前同组曾为 51.7 / 27.1 / 27.6 秒），只适合同一时段串行对照。口播只按字幕句定位，不保证逐镜精确对齐；预览复用只在单期串行预览下验证。

## 2026-12-18 深夜 · 第七轮桌面样包重建与实机烟雾

起点 `ed5c2b5`（第六轮文档提交）。将 `git archive` 出的 1,293 文件源码快照（归档摘要 `e30f613f…`，临时快照提交 `0997c224…`）放在隔离根中，复用 vendor / 依赖 clone 与本机 Electron checksum 缓存，用 Node 24.22.3 执行 `npm run package:desktop -- --edition community --unsigned --dir`（`LWB_DESKTOP_BUILD_NUMBER=2026121804`，不预热 Remotion 浏览器）。第一次误用 PATH 中的 Node 22 启动后立即取消，未留下产物；换回 Node 24 重新构建成功。

### 构建产物与指纹

- `.tooling/lead/round7/build/LaoFuWorkbench.app`：`0.1.9-test.2026121804`，`build.json.id=7d640a5c2db96c1fd0c78d60`，约 1.5G。
- `build-fingerprint.json`：`pass=true`，848 个源码文件 `missing=0 / extra=0 / changed=0`（清单 SHA-256 `8db295d8…`）；`package.json`、`package-lock.json` 与快照逐字节一致；无随包符号链接。
- 打包验收：`Packaged pack acceptance passed: disabled/enabled upgrade links, 7 load/unload/restore lifecycle(s), 7 host imports, browser graph and persistent account.`
- `codesign --verify --deep --strict` 通过（ad-hoc unsigned，未公证）。构建过程对原 worktree/vendor/既有种子输出只读；快照完成后清理。证据：`round7/build.log`、`round7/build-result.md`、`round7/build-fingerprint.json`。

### 种子入口

`.tooling/artifacts/community/mac-arm64/mac-arm64/LaoFuWorkbench.app` 已用 `ditto` 从本轮构建替换，`build.json` 现为 `0.1.9-test.2026121804`；旧 `0.1.9-test.2026121802` 备份在 `.tooling/lead/seed2-backup-2026121802/`。`scripts/工作室种子试用.command` 未改路径。检查时 `~/Library/Application Support/LaoFuWorkbench-Studio-Seed` 不存在，因此没有读/写/迁移任何旧种子数据。未运行种子启动器本身（它使用持久数据根）。

### 实机烟雾（打包应用 + CDP）

`round7/desktopqa/`：独立临时 `HOME`、`LWB_PRODUCT_HOME`、`--user-data-dir`、临时端口、拒绝代理与 host-resolver 规则；`NODE_OPTIONS` 的 envguard 在首启与新进程都写出 `guard.loaded`；只操作本轮 pid（79763 → 80025），未碰既有实例（92622）。经 CDP 连接真实打包窗口（`dsh-app://app/`）：

- `smoke.py` **9/9 通过**（23:00:03 启动、23:00:17 进入工作室，约 14 秒）：空白工作室显示“今天想做什么”；`textarea[aria-label="工作室指令"]` 输入“桌面复验 · 晨间咖啡…”→「继续」→“这条想法已保存为作品”→`product-home/studio/index.json` 有 1 条作品且标题一致→刷新后仍可见→可打开“场景能力包”目录；无 pageerror。截图 `desktop-01`…`desktop-03`。
- `restart.py` 只停本轮实例并用同一组临时目录重启；重启后应用恢复上次停留的“场景能力包”页（不是默认回工作室）。`smoke_after.py` 经左侧“工作室”返回，**3/3 通过**：上次页恢复、作品仍在、仍是 `dsh-app://`。截图 `desktop-04`。截图与结果：`smoke-result.json`、`smoke-after-result.json`。
- 隔离：`proxy-attempts.log` 只有本地就绪连接；无模型、上传、身份探测或发布。测试实例和代理已停止。

### 未验

系统原生文件/目录选择器、完整生产链路、中断恢复、窄屏与键盘操作、两次并行渲染波动、人工用时对照在本轮桌面烟雾中未覆盖；`restart.py` 自带的旧标题等待因应用恢复到能力包页而超时（是测试断言过时，重连后经导航验证通过，未改产品）。真实长录屏、真实在线配音、真实投稿与付费仍未验证。

## 2026-12-18 深夜 · 第八轮发布草稿未保存保护

起点 `c5194e7`。此前离页保护只在测评制片改稿；auto-publish 的发布草稿（平台专稿文字、开关、时间、可见性、封面与视频）虽用 `formDirty` 判断有无修改，却没有登记宿主离页检查，点「返回列表」还会直接 `setOpenId(null)` 丢掉输入。改动只在 `lwb/packs/auto-publish/client.js`：

- `TaskView` 用与保存按钮同一个 `formSignature` 脏基线登记宿主 `leaveGuard`，并加 `beforeunload`；只有未保存的本地输入才拦。文案说明已保存草稿、锁定专稿、回执与发布记录会保留。
- 「返回列表」在有未保存输入时先弹出页内确认（继续编辑 / 放弃修改并返回列表）；保存后离开不再询问；放弃不写任务 JSON。

`leaveqa/result.md`：隔离临时产品根 + 真实 Chrome（1380×900 / 390×844）+ 回环 Web Host，**24/24 通过**；0 pageerror、0 console error、0 外联；390 宽确认框 `scrollWidth=390` 无横向溢出。实测：打开已适配的合成发布草稿→改抖音平台专稿标题→点左栏「工作室」出现宿主对话框（标题、说明、继续编辑/放弃）→取消后输入仍在→「返回列表」出现页内确认→窄屏检查→继续编辑仍保留→再次返回并确认放弃→回到列表且任务 JSON 哈希未变→重开恢复已保存标题→修改并保存→返回不再询问且任务 JSON 更新。截图 `leave-01-host-dialog-1380.jpg`、`leave-02-back-confirm-390.jpg`、`leave-03-back-to-list-1380.jpg`。

**回归**　Node 24.22.3、本机 Chrome。`npm test` 退出 0：`check-syntax: 583 files OK`；宿主 618 项 + 能力包 1,896 项 = **2,514 项通过，零失败零跳过**。`npm run test:integration` 退出 0（真实 Host 七包生命周期、数据保留、启动恢复与脚本化模型会话）。新增 `client-leave-guard.test.mjs` 4 项；`client-work-item.test.mjs` 的 PublishPage 签名断言同步。见 `round8/full/test.log`、`round8/full/int.log`。

**未验**　auto-publish 账号页、口播脚本、复盘等其它表单还没有离页保护；刷新/关闭只有原生 `beforeunload` 提示，本轮没有在自动化中真正关窗；种子样包 `0.1.9-test.2026121804` 早于本轮，不含这次改动。

## 2026-12-18 深夜 · 第九轮样包更新至第八轮

起点 `4e931e0`（第八轮文档提交，含发布草稿未保存保护）。从该提交 `git archive` 隔离重建 Apple Silicon community 样包：

- `.tooling/lead/round9/build/LaoFuWorkbench.app`：`0.1.9-test.2026121805`，`build.json.id=1ab51d32465c78c94d3f3e0b`，约 1.5G。848 个源码文件 `missing=0 / extra=0 / changed=0`，`build-fingerprint.json` `pass=true`，打包验收通过，`codesign --verify --deep --strict` 通过（ad-hoc unsigned）。日志 `round9/build.log`、`round9/build-result.md`。
- 种子入口 `.tooling/artifacts/.../LaoFuWorkbench.app` 切到 1805；上一个 1804 备份在 `.tooling/lead/seed3-backup-2026121804/`。种子数据根仍不存在，无旧数据迁移。
- 在同一套全新临时 HOME / 产品根 / 用户数据下重复实机 CDP 烟雾：`round9/desktopqa/` 9/9（空白工作室、保存 1 条作品、刷新保留、打开场景能力包）与重启后 3/3（恢复上次页、经导航回工作室、作品仍在）通过；0 pageerror，无模型/上传/身份探测。截图 `desktop-01`…`desktop-04`。`restart.py` 仍按旧假设等待默认回工作室而超时，`smoke_after.py` 重连并经导航验证通过（未改产品）。
- 本轮未新增产品代码；证据表明 1805 含第六至八轮改动。未验项同第七轮：原生文件/目录选择器、完整生产、中断恢复、窄屏键盘、并行渲染波动、人工用时对照；真实长录屏/配音/发布仍未验。

## 2026-12-18 深夜 · 第十轮口播写稿未保存保护

起点 `34bae3b`（第九轮文档）。口播「写稿」的编辑抽屉此前只在切换稿件或关闭抽屉时用页内 `ask` 询问；宿主路由切换没有离页检查，浏览器刷新/关闭也没有提示。本轮在 `lwb/packs/spoken-video/client.js` 补上：

- `ScriptPage` 用已有 `dirty`（`body !== savedScript`）登记宿主 `leaveGuard`，并加只在 dirty 时拦截的 `beforeunload`；询问说明已保存稿件版本与下游产物会保留，提示先「继续编辑」→「保存」。
- 原有切换稿件、关闭抽屉的页内确认保持不变；保存后离开不再询问。

`round10/result.md`：隔离临时产品根（复制口播合成夹具，并补一条 topic 产物让写稿页列出既有项目）＋真实 Chrome（1380×900）＋回环 Web Host，**18/18 通过**；0 pageerror、0 console error、0 外联。实测：写稿页→打开稿件抽屉→正文追加一句→出现「未保存」→触发左栏「工作室」导航→宿主对话框（标题/已保存保留说明/继续编辑）→继续编辑后文字仍在→保存后正文写入稿件产物→再次离开不再询问并回到工作室。**因为写稿抽屉是模态、遮罩挡住左栏，真实指针点不到导航**，这一步用同一个导航按钮的 click 事件派发来检验宿主路由检查；这是本轮交互验收的限制。

**回归**　Node 24.22.3、本机 Chrome。`npm test` 退出 0：`check-syntax: 584 files OK`；宿主 618 项 + 能力包 1,900 项 = **2,518 项通过，零失败零跳过**。`npm run test:integration` 退出 0。新增 `client-script-leave-guard.test.mjs` 4 项；`client-work-item.test.mjs` 的 ScriptPage 签名断言同步。见 `round10/full/test.log`、`round10/full/int.log`。

**未验**　auto-publish 账号页、复盘、测评等其它表单仍未接离页保护；刷新/关闭尚未在自动化中真正关窗；种子样包 `0.1.9-test.2026121805` 早于本轮，不含这次改动。

## 2026-12-18 深夜 · 第十一轮最终种子包（覆盖第一至十轮）

起点 `7fbc651`（第十轮文档提交，产品代码 `cc2c5db`）。隔离重建 Apple Silicon community 样包：

- `.tooling/lead/round11/build/LaoFuWorkbench.app`：`0.1.9-test.2026121806`，`build.json.id=681b67f8d5129acf68d9dc0b`，约 1.5G。848 个源码文件 `missing=0 / extra=0 / changed=0`，`build-fingerprint.json` `pass=true`，打包验收通过，`codesign --verify --deep --strict` 通过（ad-hoc unsigned）。见 `round11/build.log`、`round11/build-result.md`。
- 种子入口 `.tooling/artifacts/.../LaoFuWorkbench.app` 切到 1806；1805 备份在 `.tooling/lead/seed4-backup-2026121805/`（此前 1804 → `seed3-backup-2026121804/`，1802 → `seed2-backup-2026121802/`）。种子数据根仍不存在，无旧数据迁移。
- 全新临时 HOME / 产品根 / 用户数据下再次通过实机 CDP 烟雾 9/9（空白工作室→保存 1 条作品→刷新保留→场景能力包）与重启后 3/3（恢复上次页→导航回工作室→作品仍在）；0 pageerror、无外联。见 `round11/desktopqa/`。
- 本轮未新增产品代码。未验项同前：原生文件/目录选择器、完整生产、中断恢复、窄屏键盘、并行渲染波动、人工用时对照；真实长录屏/配音/投稿与付费未验。

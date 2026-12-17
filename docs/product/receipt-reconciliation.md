# 发布回执 ↔ 账号复盘对账（M7）

这份指南只讲「多平台自动发布」和「账号复盘」之间的对账。对账本身只读；人工确认后可以显式「应用已确认回执」，生成两份**派生**结果（`state/receipt-feedback.json` 与 `数据/契约/回执映射.csv`）。整个过程不改 `内容映射.csv`、不重算报告或统计，也不触达任何平台。

## 开始前

- 在「能力包」里加载 **多平台自动发布** 与 **账号复盘**。
- 账号复盘需要已经有账号数据，并至少生成过一次报告，让 `数据/契约/内容映射.csv` 存在；没有这份映射时，对账卡片会提示先生成报告。
- 发布侧需要已有回执：只有 `published` / `scheduled` / `reviewing` / `submitted` 会进入台账；预演、待核实、失败不会进入。
- 对账只对比 **B站**（`bilibili` → 复盘 `bili`）和 **抖音**（`douyin`）；小红书、快手、视频号、YouTube 的回执会显示为「该平台不参与复盘」。

## 1. 取得回执台账

- 在自动发布任务页点「导出回执台账」，或在代码里调用只读 `autoPublish/receiptWorkIndex`。
- 结构为 `lwb.receipt-work-index/1`，含 `workId / url / platform / state / contentSha256 / account / lastVerify / readyForReview` 等；不包含原视频路径、完整指令或凭据。
- 这是对账的输入，也可以单独下载保存。

## 2. 在账号复盘首页对账

1. 打开「账号复盘 → 复盘」。
2. 在「发布回执对账」点「开始只读对账」。页面会调用 `autoPublish/receiptWorkIndex`，再把回执交给 `accountReview/receiptCrossCheck` 与当前 `内容映射.csv` 对照。
3. 也可以直接调用只读 RPC `accountReview/receiptCrossCheck`，传入 `{ receipts: [...] }`。

### 结果怎么看

| 状态 | 含义 | 是否自动写入 |
|---|---|---|
| `exact` | 平台作品 ID 与映射的 `平台作品ID` 完全一致；B站通常是 BV，抖音只在映射里有 ID 时可能成立 | 否；只是显示匹配 |
| `candidate` | 没有 ID 或 ID 未对上，用归一化标题相似度 + 30 天内时间窗口给出最多 3 个候选 | 否；必须人工确认 |
| `unmatched` | 没有找到可用候选 | 否 |
| `unsupported` | 该平台不在账号复盘当前支持范围 | 否 |

- 标题比较会去掉话题、标点和空白并转小写；候选的 `similarity`、`timeDeltaDays`、`slice`、`matchMethod` 会同时返回。
- 前两条候选相似度差小于 `0.05` 时标 `candidateAmbiguous=true`，界面显示「多个候选（请人工选择）」，请不要自动选第一条。
- 映射里 `切片=是` 的行会显示「切片」标记。
- 每次最多传入 300 条回执：`receiptLimit=300`、`truncated=true` 时会明确提示只对账了前 300 条；界面会显示返回的全部结果，不再在前 24 条静默截断。

## 3. 人工确认、排除与撤销

- 候选行可点「确认 <内容ID>」；若候选来自切片，按钮会带「（切片）」。
- 候选行可点「都不对，排除」；已确认或已排除后可以撤销。
- 「清空人工判断」会先弹出确认；它只清空账号复盘自己的 `state/receipt-links.json`，不改映射、报告或旧库。
- 所有判断只写账号复盘 state。候选即使被确认，仍是 `candidate`（带 `humanConfirmed`），不会变成 `exact`。
- 确认会校验：该 `内容ID + 平台` 必须仍在当前 `内容映射.csv` 里；映射重新生成后，找不到对应候选的旧判断会被忽略。

## 4. 导出与重新导入

- **下载人工判断**：导出 `lwb.receipt-review-decisions/1` JSON，含 `runId / platform / title / decision / contentId / candidates / decidedAt`。
- **导入人工判断**：选择之前下载的同结构 JSON。会校验 schema、平台、确认行的 `内容ID` 是否仍在当前映射；有效条目合并，无效条目跳过并报告数量；同一个 `runId` 以新导入为准。
- **下载对账对照 CSV**：导出当前全部结果（含未对上/不参与），13 列：
  回执运行ID、平台、回执标题、回执状态、作品ID、对账状态、复盘内容ID、复盘标题、匹配方式、相似度、时间差天数、人工判断、确认时间。
  带 UTF-8 BOM，便于用表格软件打开；人工确认的行使用确认候选的内容与标题。
- 导入和 CSV 都**不会**写 `内容映射.csv`、统计或报告。

## 5. 应用已确认回执（派生结果）

1. 对账后确认需要的候选（或排除不对的）。确认只是人工判断，不会自动应用到复盘。
2. 点「应用已确认回执」。应用会重新读取当前 `内容映射.csv`，逐条校验确认记录当时的 `内容ID + 平台 + 平台作品ID`；一致的进入 `applied`，不一致的进入 `invalid` 并在页面列出原因。
3. 产物只有两份：
   - `<账号复盘工作区>/state/receipt-feedback.json`：记录应用时间、映射指纹、applied / invalid、回执状态，以及逐条「能证明 / 不能证明」的反馈建议；
   - `数据/契约/回执映射.csv`：12 列（内容ID、平台、平台作品ID、标题、回执运行ID、回执状态、状态说明、确认时间、应用时间、回执标题、回执作品ID、来源），带 UTF-8 BOM。
4. 「下载回执补充映射」下载的就是后一份 CSV；`内容映射.csv` 原文件保持逐字不变。
5. 重复点应用是幂等的；映射重新生成或回执状态变化后，页面会显示「已过期」并要求重新应用，不会静默沿用旧结果。清空人工判断会同时移除这两份派生结果。

**边界**：反馈建议只用「人工确认 + 回执状态」作证据，不推算播放/互动等表现；报告与统计目前还不消费 `receipt-feedback.json`，也没有新的一对多或切片地图构建。应用不会把候选变成 `exact`。

## 当前限制

- 已在真实账号复盘项目上跑过首次采集和报告，但真实项目暂无发布回执，因此回执对账与应用仍用隔离 scratch 的合成映射/回执验证。
- 30 天窗口、标题相似度阈值和候选排序是启发式；切片、同名视频或改名作品可能需要人工判断。
- 不构建新的跨平台/一对多映射；不处理视频号、YouTube、小红书、快手的映射。
- 人工判断存在账号复盘 state，显式应用后另有两份派生结果；报告、统计、旧库和 `内容映射.csv` 仍不消费这些状态。
- 回执状态来自发布侧证据：抖音的 `submitted` 只表示列表中已有卡片，不是已公开；详见 [验收记录](acceptance.md) 与 [自动发布说明](../auto-publish.md)。

## 相关入口与文件

- 网关：`accountReview/receiptCrossCheck`、`confirmReceiptLink`、`importReceiptDecisions`、`clearReceiptLinks`、`applyReceiptLinks`、`receiptFeedback`；发布侧 `autoPublish/receiptWorkIndex`、`recheckPending`、`recheckReceipt`。
- 状态/派生文件：`<账号复盘工作区>/state/receipt-links.json`、`state/receipt-feedback.json`（0600）；`数据/契约/回执映射.csv`；`内容映射.csv` 保持只读。
- 浏览器入口：账号复盘首页「发布回执对账」；自动发布任务页「导出回执台账」「复查待核实」。
- 验收证据：[acceptance.md](acceptance.md) 的「回执台账索引」到「对账结果不再静默截断」各节。

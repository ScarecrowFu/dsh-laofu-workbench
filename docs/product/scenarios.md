# 全场景验收矩阵

**创作工作室第二轮**　多题制片的 S3.1–S3.6 详见[场景脚本](studio-journeys.md)。Web 87 项覆盖主要路径、手动补画面和重试；同名、过期、损坏、异常和边界由自动化覆盖。实际账号、真实长片和正式发行独立验收。

本页记录原集成预览的验收基线。围绕工作室实际使用新增的 S1–S8 以及后续试用方法见[创作旅程](studio-journeys.md)，旧巡检结果不自动计入。

截至 2026-12-18。这里把 [README](README.md) 的验收旅程、七个场景包和 2026-12-18 收口项放在一张表里，区分**自动测试**、**隔离浏览器实测**、**真实账号只读实测**与**未验证**。

用户 2026-12-18 的边界仍然有效：**真实发布与 M8 暂缓**；真实提交、换号阻断、提交后全链路、Windows/Intel、旧库迁移、正式发行不在本轮完成项内。现阶段没有真实公开投稿或扣费。

## 验收旅程

| 旅程 | 目前可做到 | 证据与边界 |
|---|---|---|
| 新用户一个想法 → 可修改内容草稿 | 工作室只填标题即可保存、编辑、归档；零必填系列/编号/目录/账号，首次为空根 | `dsh-bundle/test/studio.test.mjs`（真实 Host 交接、重启）、`lwb/upgrade/smoke.mjs`（仅标题创建一个 brief 后交接）、M3 浏览器验收；`npm test` 全通过。没有真实新手用户研究 |
| 已有成片 → 一句话准备多平台 | 工作室候选选择、分平台时间/排除/否定、真实账号校验、确认页、防重与提交前守卫均接通；明确确认前不发布 | `auto-publish/test/intent.test.mjs`、`studio-release.test.mjs`、`gateway-safety.test.mjs`、`assistant-tools.test.mjs`；`session-smoke.mjs` 用脚本化模型走 `prepare_draft`；真实 DeepSeek 已验证自然提示下 list→inspect，未验证自然提示下 prepare_draft |
| 口播成片 → 多平台分发 | 过检成片从工作室交接，发布侧冻结视频/封面并记录 SHA-256，派生缺失同方向画幅；锁定稿和变更需确认 | `auto-publish/test/asset-freeze.test.mjs`、`studio-handoff.test.mjs`、`dsh-bundle/test/studio.test.mjs`；跨方向封面仍需手选，本轮未重走新流程真机 UI |
| 模型测评 → 证据充分的测评片 | 首轮/累计分开、事实与逐句回查、96 镜规模、逐句 fake 配音、逐章渲染、技术验收与归档；AI 语义选镜建议需显式采用或忽略 | `review-film/test/*`（107 项）、`dsh-bundle/test/studio.test.mjs` 的 measurement snapshot 用例；`.tooling/m6-full` 7 章 124 句 96 镜出片验收通过（123.33s、−13.9 LUFS，fake 配音/合成素材）；真实 580s 资料片和真实 LWB 配音本轮未重跑 |
| 账号复盘 → 下一期主题 | 真实抖音 215 条、B站 62 条与 277 行映射；首次/高级报告；缺口→选题→口播 handoff；回执对账、确认/应用、报告与 facts 消费；一对多/切片地图 | 真实产品根只读副本 + 合成回执：`account-review` 76 项、六类报告在 277 行和单快照夹具上通过、M7 浏览器确认/应用/生成报告闭环；真实发布回执不可得（合成），真实映射没有切片行（合成夹具） |
| 一周计划 → 后台执行与中断恢复 | 工作室一周/跨阶段计划持久化步骤/截止/前置条件；只执行检查、提醒和本地准备交接；失败停步、重启暂停、人工重试/取消/移除；发布侧批次失败停批、重启不自动续跑 | `dsh-bundle/test/studio-m3-plans.test.mjs`、`studio-m3-cost.test.mjs`、`studio-m3-preferences.test.mjs`、`.tooling/m3-scratch/ui-check.mjs`；`auto-publish/test/batches.test.mjs`、`run-boundary.test.mjs`。平台登录自动检查缺失、无系统通知，计划依赖工作台在运行 |
| 单次模型对比、竞技或鱼池 → 独立使用 | 七个包可单独加载/卸载/重载，数据保留；不要求先建内容项目；工作室只是汇总入口 | 真实 Host `lwb/upgrade/smoke.mjs` 七包生命周期与重启恢复；各包测试；七包 28 个主菜单在 1380×900/390×844 共 56 次打开无 pageerror、无横向溢出（`.tooling/scenarios-ui/sweep.mjs`）。未逐一跑真实长时任务 |

## 本轮新增能力的落地检查

| 能力 | 验收结果 |
|---|---|
| M7 报告/统计消费回执反馈 | `receipt-feedback.json` 四态（none/applied/stale/inconsistent）；overview/B站报告与 `facts.receiptFeedback` 消费；`submitted/scheduled` 不当已公开；不改 `内容映射.csv`、不进入表现统计 |
| M7 一对多/切片 | `relatedWorks`/`relations`/切片列进入对账、报告与 facts；同一内容多条作品必须带 `workId` 确认；真实 277 映射无切片行，用合成 fixture 验证 |
| M7 既有工作区 | 旧模板自动安全升级（4 upgraded + 2 added，0 conflict），用户改过的文件不覆盖；真实 277 副本上 `state/template-upgrade.json` 与六类报告通过 |
| M7 精确匹配 UI | 精确行有「确认这条精确匹配」；在真实 Chrome 里以 277 行副本 + 合成精确回执完成确认→应用→重新生成→首页反馈卡；390 无溢出 |
| 高级报告缺陷 | 首次单快照下 overview/douyin/bili/topics 及周更/对标空态均可生成并显示不可得；277 行副本六类报告全部通过自检 |
| M6 自动录屏 | 仅 `127.0.0.1`/`localhost` 页面视口，Chrome CDP screencast → ffmpeg H.264，无音轨；录完进本期 `media/`、`assets.json` `origin`、`recordings.json` 与 autoMarks；真实 Chrome 录制/UI 点击/取消/失败清理有证据；**不是**桌面、系统声音或登录态录屏 |
| M6 全长与语义点击 | 7 章 124 句 96 镜合成夹具出片通过；二次出片全章缓存复用；语义建议采用/忽略真实浏览器点击并刷新持久化；建议由 `parseSemanticAnswer` 生成（非本轮真实模型调用） |
| M3 成本授权 | 工作室 `studioSuggest` 前展示范围/路由/计费方/估算上限/覆盖清单；单次授权绑定 prompt/偏好/路由，变更或超预算需重确认；模拟点 `charged:false`；**只覆盖该入口**，其他包内模型/付费入口未接 |
| M3 偏好分层 | 本次指令 > 已确认平台稿 > 系列 > 平台 > 通用，逐字段来源可见；通用/平台/系列可增删改；一次性指令不落盘；已确认平台稿层只有解析/API，未从发布包实际读取 |
| M3 跨阶段后台计划 | 一周/跨阶段模板；到期/前置条件/失败停步/重启暂停/人工重试/取消/移除；只允许口播 write、制片 produce、发布 prepare 三个本地准备动作，tick 再验白名单；无系统通知 |
| 视频号/YouTube 窗口复查 | 用户恢复登录/网络后两平台 `verified`；fresh 命中 `title-window`、stale 判 `title-stale`；真实浏览器点「重新查平台」：视频号 `submitted`、YouTube `published`，runs 8→8，未进投稿页 |

## 验证命令与结果

```sh
export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"
export LWB_REMOTION_BROWSER_EXECUTABLE='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
npm test                       # 1,950 tests / 1,950 pass / 0 fail / 0 skipped
npm run test:integration       # real Host 7 packs + session smoke passed
```

- 全量测试：宿主/桌面/SDK 462 项 + 能力包 1,488 项 = **1,950 项通过**；`check-syntax: 494 files OK`。
- `account-review` 76 项、`review-film` 107 项、`dsh-bundle` 309 项（均含本轮新增）。
- 隔离浏览器验收：M7 277 行副本闭环、M6 语义采用/忽略与自动录屏 UI、M3 成本/偏好/后台计划 UI、视频号/YouTube 窗口复查 UI、七包 28 菜单×2 宽度巡检。
- 未验证边界见 [NEXT_REAL_CHECKS.md](NEXT_REAL_CHECKS.md)；更细的日志/截图在本机 `.tooling/`（不随 Git）。

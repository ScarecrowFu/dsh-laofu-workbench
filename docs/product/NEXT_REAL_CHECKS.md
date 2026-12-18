# 下一轮真实平台与模型验证清单

**交接更新**　当前研发顺序见[开发台账顶部](status.md)，第二轮预览证据见[验收记录末节](acceptance.md)。下面 11:10 的数字只描述当时的验收。本轮接手先做第 01 组的合成样本，真实条件见第 08–10 组，暂缓项不启动。

截至 2026-12-18 11:10。用户明确边界：**真实发布与 M8 暂缓**；等产品真的做出了视频、真的决定发布时，再走真实发布；M8 等产品真的可用后再做。当前没有真实公开投稿、扣费或生产发布。

## 本轮已完成 / 复验

- **视频号 / YouTube 窗口复查**：用户恢复登录和网络后，两平台只读 `checkIdentity` 均 `verified`；真实 `verifyOnly` 的 fresh 窗口命中 `title-window`、stale 窗口判 `title-stale`/`unverified`；真实 UI 点「重新查平台」：视频号保守 `submitted`、YouTube `published`，两平台 runs 8→8、`possibleSubmission` 保持、未进入上传/投稿页。
- **M7 闭环**：报告与 `facts.json` 消费已应用回执反馈；一对多/切片地图与精确匹配确认进入 UI；277 行真实映射只读副本 + 合成回执完成「确认→应用→重新生成→反馈卡」真实浏览器闭环；`内容映射.csv` 未改；旧模板自动安全升级（4 upgraded + 2 added）验证通过。
- **已知缺陷**：首次单快照下 `overview` / `douyin` / `bili` / `topics` 与周更/对标空态均可生成并显示不可得；277 行副本六类报告通过自检。
- **M6**：自动录屏（本机 loopback 页面视口，CDP → H.264）；7 章 124 句 96 镜合成全长复验出片/验收通过（123.33s，fake 配音），二次出片 35.9s；语义建议采用/忽略真实浏览器点击通过。
- **M3**：工作室 AI 策划费用确认/单次授权（模拟点）；五层长期偏好；跨阶段后台计划及重启恢复；隔离真实 Host + Chrome + 本地 mock 模型验收通过。
- **验证**：`npm test` 1,950 项全部通过（0 fail / 0 skip，带 Chrome 渲染环境）；`npm run test:integration` 通过；七包 28 主菜单×2 宽度 56 次页面巡检无 pageerror、无横向溢出。

## 仍需完成 / 复验

1. **真实发布（暂缓）**：真实提交、提交时换号线上阻断、提交后全链路、六平台生产投递。需要用户真实发布时再授权，不能用预演/只读结果代替。
2. **M8（暂缓）**：Windows、Intel、旧库迁移、正式签名发行。
3. **真实回执与真实项目**：目前没有真实发布回执；M7 消费/应用是 277 行真实映射副本 + 合成回执。真实回执产生后，需在真实项目上再走确认→应用→重新生成并确认回执状态与报告一致。
4. **M6 真实条件**：全长是合成夹具 + fake 正弦 WAV，不是真实 580 秒资料片或真实 LWB TTS；语义建议采用/忽略的 UI 点击已验，但该次建议由 `parseSemanticAnswer` 生成（真实 LWB 模型仅此前验证过生成 2 镜建议）。自动录屏仅支持本机页面视口，不含登录态、系统声音或桌面；亮底页面可能被字幕对比度检查拦下。
5. **M3 边界**：成本门只覆盖工作室 `studioSuggest`，口播写稿/配音/媒体、测评制片、发布适配等包内模型或付费入口未接通用成本门；「已确认平台稿」层有解析/API 但未从发布包实际读取；平台登录自动检查缺 host seam（固定 unknown 并阻断）；无系统通知，计划依赖工作台运行。
6. **真实模型**：真实 DeepSeek 会话已验证自然提示下 list→inspect；prepare_draft 成功路径仍主要是脚本化模型会话。多轮、全部场景与费用统计仍未覆盖；本轮 M3 费用是模拟点，不是实际账单/用量。
7. **真实桌面包**：已更新本机社区预览版至 `0.1.9-test.2026121802`，01:58 旧进程不自动更新。见[下午验收](acceptance.md)和[接续说明](HANDOVER.md)。真实复盘工作区仍需下次加载 pack 时触发模板自动升级；若用户改过模板文件会列 conflict。

## 当前验证命令

```sh
export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"
export LWB_REMOTION_BROWSER_EXECUTABLE='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

npm test                       # 1,950 tests / 1,950 pass / 0 fail / 0 skipped
npm run test:integration       # real Host 7 packs + scripted-model session smoke
node lwb/upgrade/smoke.mjs     # 七包 load/unload/reload/restart + studio handoff
```

隔离实测脚本/日志（本机、不随 Git）：`.tooling/identity-real/window-e2e-ui.mjs`、`.tooling/m7-ui/ui.mjs`、`.tooling/m3-scratch/ui-check.mjs`、`.tooling/m6-ui/*`、`.tooling/m6-full/*`、`.tooling/scenarios-ui/sweep.mjs`。

## 不要做的事

- 未明确授权时，不进行真实上传、公开投稿、扣费、覆盖旧库或改写 `内容映射.csv`。
- 不把脚本化模型响应当成真实模型推理结果；不把模拟点当实际费用。
- 不把 `submitted`（特别是抖音/视频号列表卡片）当作已公开；不把 `exact` 当作长期有效。
- 不把只读探测/预演结果扩大成六平台生产可用；不在文档写实际昵称、账号 ID、真实作品标题或链接。

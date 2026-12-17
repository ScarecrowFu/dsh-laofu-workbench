# 下一轮真实平台与模型验证清单

截至 2026-12-17 23:55，用户已经恢复视频号登录、YouTube 网络，并授权真实模型调用及抖音/小红书/快手“只预演、不发布”。本轮已完成的真实验收见 [acceptance.md](acceptance.md) 的「六平台真实只读账号探测补齐」「三平台真实预演」「真实 DeepSeek 模型调用」三节。

## 本轮已补齐

- 六平台真实只读账号探测：视频号、YouTube 校准后 `checkIdentity` 均 `verified`（此前四平台已验证）。
- 抖音、小红书、快手真实预演：上传并填表后在提交前停下，`rehearsed`、`possibleSubmission=false`，`IDENTITY_GUARD ok:true`，没有发布。
- 真实 DeepSeek 会话：模型自行调用 `auto_publish_list` 与 `auto_publish_inspect` 并正确总结；`studioSuggest` 返回 3 条结构化选题。
- 视频号 / YouTube `verifyOnly`：`f73eeae` 扩到六平台并真实读卡——视频号命中列表卡片、保守 `submitted`；YouTube 命中频道内容页、读到 `public`，分类 `published`；均为 driver-level，尚未走 receipt UI 端到端。

## 仍需用户确认/操作的步骤

1. **视频号 / YouTube 复查边界**：账号探测、六平台提交前守卫与两个平台的 `verifyOnly` 已接入；合成待核实 receipt 走真实 `recheckReceipt` 端到端已通过（视频号 `submitted`，YouTube `published`），但未走浏览器 UI 点击。YouTube 标题匹配仍无窗口/歧义标记，视频号列表无稳定公开状态；真实提交后的平台回执全链路仍未验证。
2. **真实提交与账号切换阻断**：三平台预演已停提交前；真实提交时的线上阻断、提交后全链路仍未验证，需要另行明确授权真实发布/提交。
3. **M7 真实账号复盘项目**：导入真实项目、生成 `内容映射.csv` 后跑一次只读回执对账；人工判断写回映射/统计的规则待确认。当前判断只存在 `state/receipt-links.json`，CSV/JSON 可下载。
4. **M7 未完成的闭环**：对账证据未自动应用到映射、报告或统计；没有新的一对多/切片地图构建，也没有真实项目验证。
5. **真实模型覆盖**：已完成一条普通会话与一条策划提示，多轮/全部场景/费用仍未统计；后续用真实模型时按实际用量计费。


## 当前验证命令

```sh
# 全量单测 + 语法 + 资料/包检查（约 1,839 项；media 测试在并行负载下偶发时序波动）
npm test

# 真实 Host 验收 + 真实 DSH 会话的脚本化模型工具验收
npm run test:integration

# 只跑真实会话工具验收（35 个工具；list / prepare_draft 成功 / inspect）
npm run test:session

# 默认 ego 档案的只读账号探测（只读，不提交）
node .tooling/identity-real/probe.mjs wechat youtube
```

验证记录见 [acceptance.md](acceptance.md) 与 [HANDOVER.md](HANDOVER.md)；回执对账的使用见 [receipt-reconciliation.md](receipt-reconciliation.md)。

## 不要做的事

- 不在未明确授权时进行真实上传、公开投稿、扣费、覆盖旧库或改写 `内容映射.csv`。
- 不把脚本化模型响应当成真实模型推理结果。
- 不把 `submitted`（特别是抖音列表卡片）当作已公开；不把 `exact` 当作长期有效。
- 不把只读探测成功扩大解释成六平台生产可用；也不要在文档写实际昵称、账号 ID、真实作品标题或链接。

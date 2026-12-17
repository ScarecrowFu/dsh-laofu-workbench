# 下一轮真实平台与模型验证清单

截至 2026-12-18 01:20。用户明确授权：不真实发布视频，其余继续开发与验收；不再逐项请求用户确认。详见 [acceptance.md](acceptance.md) 的最新「最终形态收口」小节。

## 已在本轮验证

- LWB 账号已登录；第一次复盘（抖音 215/215 条）、首次体检报告、内容映射自动生成。
- B站 L0（62/62）与 L1（62 条详情）采集；合并契约映射 277 行（抖音 215 + B站 62）。
- 六平台只读身份、六平台提交前守卫（真实只读干跑）；抖音/小红书/快手真实预演与 B站合成预演，全部停在提交前、未发布。
- 视频号 / YouTube `verifyOnly` 与合成 receipt 的 `recheckReceipt` 端到端（旧逻辑）在 00:14 通过；真实 DeepSeek 会话（list+inspect）与 `studioSuggest`。
- M4 窗口/歧义保护（`8be1410`、`05ee9e5`）；M5 交接冻结与派生封面（`225e019`、`66e2694`）；M6 逐句事实回查（`740faba`）；M7 应用已确认回执/派生反馈（`37eb7d3`）。
- 全量测试 1,900 项通过（439 + 1,461）、`check-syntax` 479 files、`test:integration` 通过；M3 交接 pending/idempotency 与 M6 AI 语义选镜建议已加（`6e3d926`）；语义选镜已用真实 LWB 场景模型生成 2 镜建议（未采用）。

## 仍需完成 / 复验

1. **视频号 / YouTube 登录态**：00:56 之后两平台回到登录页（`login_required`），本轮新增的窗口/歧义逻辑尚需重新登录后真实复验；视频号/YouTube 复查 UI 点击也未走。
2. **真实提交与换号阻断、提交后全链路**：受“不真实发布”约束未验证；六平台生产投递也未验证。不能把预演/只读结果当作真实提交验收。
3. **M7**：应用反馈只在单测（54 项 account-review）通过；没有真实发布回执，未走浏览器 UI 点击，报告/统计尚未消费 `receipt-feedback.json`；一对多/切片地图仍未重建。
4. **M6**：逐句事实回查与 AI 语义选镜建议已做；语义选镜已用真实 LWB 场景模型验证（2 镜建议，未采用）；自动录屏、全长真实制片复验、语义建议 UI 采用/忽略的点击仍未完成。
5. **M3**：交接 pending/idempotency 恢复已做并有测试；成本授权、长期偏好分层、真正跨阶段的后台计划仍未完成。
6. **M8**：Windows、Intel、旧库迁移、正式签名发行未完成。
7. **高级报告**：仅有首次单快照数据时强制 `overview` / `bili` 报告，Python 报 `_MULT` 为 None 或空 median 错误；首次体检主路径不受影响。
8. **真实模型**：真实会话与策划各一次通过；多轮、全部场景、费用统计未覆盖。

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

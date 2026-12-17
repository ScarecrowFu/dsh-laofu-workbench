# 下一轮真实平台与模型验证清单

截至 2026-12-17 23:45，离线、隔离 scratch 内的安全发布、回执复查、回执对账、普通对话工具与文档都已有验证记录。剩下的是**必须由真实账号、真实模型或明确授权**才能完成的验收；未完成前不要把 LWB 2.0 当作已通过生产验证。

## 刚复查过的两个阻塞平台

`node .tooling/identity-real/probe.mjs wechat youtube`（默认 ego 档案，只读；本机结果，不写进仓库）：

- **视频号**：`login_required`，URL 指向 `channels.weixin.qq.com/login.html`；账号候选人 0。
- **YouTube**：`unavailable`，`page.goto failed: net::ERR_CONNECTION_RESET`，仍需恢复本机网络并配置频道地址。

这两个状态与 `ed0a128` 六平台探测时一致，之后没有用真实登录或真实网络做过其他验证。该命令只读，不提交、不上传。

## 需要用户确认/操作的步骤

1. **视频号重新登录**：在默认 ego 档案登录创作者后台后，先重跑只读 `checkIdentity`；若拿到实际账号并 `verified`，再校准其作品管理页与状态证据，之后才实现/接入视频号 `verifyOnly` 和只读回执复查。当前视频号没有 `verifyOnly`。
2. **YouTube 网络与频道地址**：恢复 `studio.youtube.com` 可访问、在「账号」里配置频道地址后，重跑只读 `checkIdentity`；再校准频道内容页和 `verifyOnly`。当前 YouTube 只有宿主级账号复核，没有只读复查。
3. **抖音 / 小红书 / 快手真实预演**：三平台只做过只读干跑，没有真实上传后的守卫验证。需要用户**单独明确授权**后，各做一次受控预演（真实上传并填表、在提交前停下、不提交），验证上传后提交前账号守卫与页面不受影响；真实提交与“最后时刻换号”的线上阻断还需另行授权。
4. **真实模型 provider**：配置场景任务默认模型后，用一条低风险提示验证 `studioSuggest` 的结构化输出以及普通对话中三个只读/准备工具的选择与措辞。现有 `npm run test:session` 只证明真实 Host + 脚本化 model endpoint 的接线，不代表真实推理质量；调用真实模型可能产生费用，需用户确认。
5. **M7 真实账号复盘项目**：导入一份真实项目、生成 `内容映射.csv` 后，在账号复盘首页跑一次只读回执对账。人工确认/排除只存在 `state/receipt-links.json`；把结果写回 `内容映射.csv` 或统计的规则还未定义，不要在未确认口径前自动覆盖旧库。
6. **M7 未完成的闭环**：对账证据 CSV/判断 JSON 已是可下载产物，但未自动应用到 `内容映射.csv`、报告或统计；没有在真实复盘项目上验证，也没有新的一对多/切片地图构建。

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

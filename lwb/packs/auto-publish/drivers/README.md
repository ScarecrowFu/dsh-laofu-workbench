# drivers/

六个平台的发布脚本。来自 `03_自媒体/自动发布/.workbuddy/skills/multi-platform-publish/scripts/`
里已经在真实创作者后台跑过的版本，**保留原始操作流程，并接入身份参数、提交阶段标记与部分上传恢复检查**：

| this pack | original |
|---|---|
| `youtube.js` | `yt_publish.js` |
| `douyin.js` | `dy_publish.js` |
| `bilibili.js` | `bili_publish.js` |
| `wechat.js` | `wechat_publish.js` |
| `xiaohongshu.js` | `xhs_publish.js` |
| `kuaishou.js` | `ks_publish.js` |

运行方式如下。宿主用 `auto-publish-drivers.mjs` 的 `withInput()` 把
`const INPUT = __INPUT__;` 这一行换成生成的 JSON 字面量，然后把整段脚本经 stdin
交给 `ego-browser nodejs`。

## 协议（宿主按行读 stdout + stderr）

- `STAGE <name> [json]` 到达一个阶段
- `FAILED_AT <message>` 失败（阶段名通常也在消息里）
- `DONE {…}` 执行结束，需依据 payload 区分预演、待核实与实际提交
- `NEED_LOGIN …` 需要人登录
- 开场会打印 `{"spaceId":nn,"page":"p1"}` 或 `SPACE nn` / `TaskSpace nn …` —— 宿主从这些里取空间号，
  下一轮带着同一个号回来（`auto-publish-runs.mjs` 的 `parseLine`）。

## 不要随手改的

选择器和等待条件都是真实窗口里量过的。改之前先读 `03_自媒体/自动发布/.workbuddy/skills/multi-platform-publish/`
的 `SKILL.md` 与 `references/`（「40 条铁律的归属」见 `docs/plans/2026-12-17-auto-publish-pack.md` 附录 A）。

# 能力包模板（`_template`）

复制这个目录作为新包的起点。`_` 开头表示**它不是包**：市场扫描、`editions.json` 覆盖率检查和依赖检查都会跳过它，所以它可以带着合法 manifest 躺在仓库里而不被发布。

```bash
cp -R lwb/packs/_template lwb/packs/my-pack
```

## 复制后要改的地方

| 位置 | 改成什么 |
|---|---|
| `lwb-pack.json` 的 `id` | 小写字母、数字、连字符，例如 `my-pack` |
| `lwb-pack.json` 的 `packageName` | npm 包名，例如 `@your-scope/lwb-my-pack` |
| `lwb-pack.json` 的 `name` / `description` / `market` / `menus` | 面向用户的文案与菜单 |
| `package.json` 的 `name` / `version` | **必须与 manifest 的 `packageName` / `version` 完全一致**，否则安装会被拒 |
| `index.mjs` | 提供到 `ctx` 上的服务名（示例用 `myPack*`，加自己的前缀避免撞名） |
| `gateway.mjs` | Typert 命名空间（`super(ctx, 'myPack', remotes)`）与 `declareRemotes` 的方法清单 |
| `client.js` | `window.__ModuleLoader__.load({ id })` 的 id、`packId`、`pages` 的键必须与 `lwb-pack.json` 的 `menus[].id` 对齐 |
| `lwb/desktop/editions.json` | **两个 edition 的 `packs` 里都加 `{ "id": "my-pack" }`**；漏了不会报错，但打出来的包不含它——`editions.test.mjs` 会红 |

## 已经帮你接好的东西

- **落盘**：`store.mjs` 用 `pack-sdk/store.mjs` 的 `writeJsonAtomic` + `SerialQueue`，不要自己写 temp + rename。
- **对话框与面板**：`ui.useDialog()` / `ui.useOverlay()` 来自宿主（`require('@scitiger-ai/lwb-dsh-bundle')`），负责 Escape、焦点进入与归还、Tab 循环、一次只开一个、打开时锁住背景滚动；**外观和 markup 留在本包**。
- **浏览器调用**：`ui.api('myPack')` 已经绑好命名空间与信封校验；页面能调到的方法由 `gateway.mjs` 的 `declareRemotes` 决定，Remote 协议本身来自 SDK，不要自己 import。
- **样式**：在 `apply` 里以 `data-plugin` 注入，卸载时随 `ctx.effect` 移除；选择器加自己的前缀，别污染别的包。

## 提交前

```bash
node scripts/check-syntax.mjs
node --test lwb/desktop/editions.test.mjs lwb/desktop/pack-dependencies.test.mjs
npm test
```

包自己的测试放 `test/*.test.mjs`，并在 `package.json` 的 `test` 脚本里加上这个包的套件（参考 `arena:test` / `yuchi:test`）。
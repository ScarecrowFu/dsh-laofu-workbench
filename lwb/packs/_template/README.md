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
| `package.json` 的 `license` | 公开包改成 `PolyForm-Noncommercial-1.0.0`；商业包保留 `UNLICENSED` 或自己的专有许可 |
| `package.json` 的 `dependencies` | 仓库内的包还要把同样的依赖加到根 `package.json` 并更新 `package-lock.json`；产品只安装根依赖 |
| `index.mjs` | 提供到 `ctx` 上的服务名（示例用 `myPack*`，加自己的前缀避免撞名） |
| `gateway.mjs` | Typert 命名空间（`super(ctx, 'myPack', remotes)`）与 `declareRemotes` 的方法清单 |
| `client.js` | `window.__ModuleLoader__.load({ id })` 的 `id` 必须是 **packageName**（`@your-scope/lwb-my-pack`），`packId` 必须是 **manifest id**（`my-pack`），`pages` 的键才对应 `menus[].id` |
| `test/manifest.test.mjs` | 模板自带的最小测试；改成自己的业务断言。仓库包至少要有这一个文件，否则 `pack:test` 直接失败 |
| `lwb/desktop/editions.json` | **两个 edition 的 `packs` 里都加 `{ "id": "my-pack" }`**；漏了 `editions.test.mjs` 会红，打出来的包也不含它 |

## 已经帮你接好的东西

- **落盘**：`store.mjs` 用 `pack-sdk/store.mjs` 的 `writeJsonAtomic` + `SerialQueue`，不要自己写 temp + rename。
- **导入路径随位置变**：模板在 `lwb/packs/` 内时用相对路径 `../../pack-sdk/store.mjs`；包放到仓库外或私有 checkout 时，改成裸包名 `@scitiger-ai/lwb-pack-sdk/store`。私有 checkout 没有 `pack-sdk/` 目录，相对路径在开发态加载会直接 `ERR_MODULE_NOT_FOUND`；加载器会把 SDK 链接到包自己的 `node_modules`。
- **对话框与面板**：`ui.useDialog()` / `ui.useOverlay()` 来自宿主（`require('@scitiger-ai/lwb-dsh-bundle')`），负责 Escape、焦点进入与归还、Tab 循环、一次只开一个、打开时锁住背景滚动；**外观和 markup 留在本包**。
- **浏览器调用**：`ui.api('myPack')` 已经绑好命名空间与信封校验；页面能调到的方法由 `gateway.mjs` 的 `declareRemotes` 决定，Remote 协议本身来自 SDK，不要自己 import。
- **样式**：在 `apply` 里以 `data-plugin` 注入，卸载时随 `ctx.effect` 移除；选择器加自己的前缀，别污染别的包。

## 提交前

```bash
node scripts/check-syntax.mjs
node --test lwb/desktop/editions.test.mjs lwb/desktop/pack-dependencies.test.mjs
npm run pack:test
npm test
```

包自己的测试放 `test/*.test.mjs` 即可，`npm run pack:test` 会先运行 `prepare:packs` 建好 SDK/依赖链接，再自动发现测试；不需要在根 `package.json` 里手工加一行。复制到 `lwb/packs/` 后别忘记 `git add`：打包只接受被 Git 跟踪的包。

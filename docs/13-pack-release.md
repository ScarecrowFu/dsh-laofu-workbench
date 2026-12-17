# 能力包发行与归属

这份文档只回答三件事：新增一个公开包、新增一个商业包、把一个包在公开与商业之间移动。日常开发看[开发入门](develop-a-pack.md)，运行时契约看[能力包契约](12-capability-packs.md)。

当前状态（2026-12-17）：七个能力包都由本仓库拥有，都随 `community` 与 `commercial` 两个构建输入发行，都没有声明会员要求。`commercial` 是留给下一个商业包的插槽，不是另一套内核。

## 三处事实源

| 事实 | 事实源 | 不是什么 |
|---|---|---|
| 包随哪个构建输入发行 | [`lwb/desktop/editions.json`](../lwb/desktop/editions.json) | 目录名、宿主代码里的包名 |
| 包源码在哪、适用哪份许可证 | 源码所在仓库 + 包的 `package.json` `license` | `editions.json` |
| 包是否要求会员 | `lwb-pack.json` 的 `access` | 菜单文案、客户端禁用状态 |

`providers` 字段仍会被 manifest 校验接受，但不参与任何运行时判断；不要用它判断来源或权限。

## 新增公开包

1. 从 [`lwb/packs/_template/`](../lwb/packs/_template/README.md) 复制到 `lwb/packs/<id>`，按模板 README 改 id、`packageName`、版本、菜单和页面。
   - client bundle 的 `id` = `packageName`；
   - `packId` = manifest `id`；
   - `pages` 的键 = `menus[].id`；
   - **`package.json` 的 `license` 改成 `PolyForm-Noncommercial-1.0.0`**。模板默认是商业包的 `UNLICENSED`，照抄会把公开包发成专有许可。
2. 在 `editions.json` 的**两个** edition 的 `packs` 里都加 `{ "id": "<id>" }`，不要写 `source`；`community` 一旦出现 `source` 会被 `resolveEdition` 直接拒绝。
3. 如果包声明了运行时 `dependencies`，把同样的依赖加到根 [`package.json`](../package.json) 的 `dependencies`，并执行 `npm install` 更新 `package-lock.json`：产品打包用 `npm ci` 安装根依赖，包里自带的 `node_modules` 不进产物，lock 不同步会在打包末尾失败。
4. 包自己的测试放 `lwb/packs/<id>/test/*.test.mjs`；`npm run pack:test` 会自动发现，`npm test` 已包含。**至少要有一个测试文件**：没有测试的仓库包会让 `pack:test` 直接失败；模板已带一个最小测试，复制后按需替换。
5. 同步文档：根 README 的能力包表、[能力包契约](12-capability-packs.md)的随包列表、该包的指南（`docs/<id>.md`、`docs/yuchi/`、`docs/model-review-ui-contract.md` 这类，如果有）。同一份四包清单还出现在 README 的会员表与快速开始、`docs/01`、`docs/31`、`docs/37`、`CONTRIBUTING.md`、`lwb/README.md`，搜索包名逐处核对。
6. `git add` 新包：打包只接受被 Git 跟踪的 `lwb/packs/<id>/lwb-pack.json`，未 `git add` 的目录会在 `package:plan`/打包时被拒绝。
7. 验证：`npm test`、加载/卸载/重载、`npm run package:plan -- --edition community`。
8. 合并并推送后刷新 Windows 产品快照：`npm run snapshot:product`，否则 Windows 包仍是上一版内容（见[双端说明](37-desktop-parity.md)）。

漏掉第 2 步会让 `editions.test.mjs` 变红；漏掉第 3 步会让 `pack-dependencies.test.mjs` 变红；漏掉第 4 步会让 `pack:test` 变红；license 或“仓库包不得要求会员”会让 `pack-policy.test.mjs` 变红；漏掉 `git add`、文档同步和第 8 步不会红，只能靠 review 或打包时发现。

## 新增商业包

商业包源码放在私有 checkout 的 `packs/<id>`（默认是本仓库旁边的 `dsh-laofu-workbench-commercial`，也可以由 `LWB_COMMERCIAL_PACK_DIR` 指定）。它不是第二份工作台内核，只是额外包的来源。

1. 包目录 `packs/<id>`，结构、manifest、契约与公开包完全一致。
2. **包内引用 SDK 用裸包名**：`@scitiger-ai/lwb-pack-sdk`、`@scitiger-ai/lwb-pack-sdk/store`、`@scitiger-ai/lwb-pack-sdk/gateway`。私有 checkout 没有 `pack-sdk/` 目录，`../../pack-sdk/...` 在开发态加载会直接 `ERR_MODULE_NOT_FOUND`；加载器和 `npm run prepare:packs` 会把 SDK 与声明的依赖链接到包自己的 `node_modules`。
3. `lwb-pack.json` 加 `"access": { "account": "lwb", "membershipRequired": true }`。商业包一律要求会员；`pack-policy.test.mjs` 在私有 checkout 存在时会检查这一条。
4. `package.json` 的 `license` 改为 `UNLICENSED`（或其他专有许可），不使用公开仓库的 PolyForm 许可；`pack-policy.test.mjs` 会拒绝私有包使用公开许可证。
5. 只在 `editions.json` 的 `commercial` 里加：
   ```json
   { "id": "<id>", "source": "${LWB_COMMERCIAL_PACK_DIR}/packs/<id>" }
   ```
   只有声明了这条 `source` 的构建输入才需要私有 checkout。
6. 如果包声明了运行时 `dependencies`，同样加到根 `package.json` 并更新 `package-lock.json`。
7. 验证：
   ```sh
   export LWB_COMMERCIAL_PACK_DIR=/absolute/path/to/commercial
   npm run prepare:packs
   npm test
   node --test "$LWB_COMMERCIAL_PACK_DIR"/packs/<id>/test/*.test.mjs
   npm run package:plan -- --edition commercial
   ```
   `prepare:packs` 会把 SDK、DSH peer 和根 `node_modules` 里已有的第三方依赖链进每个包，所以私有 checkout 里直接跑 `node --test` 也能解析。私有 checkout 存在时，`editions.test.mjs` 会检查“私有 `packs/` 里的每个包都被 `commercial` 列出”，`pack-dependencies.test.mjs` 会拒绝相对 `../../pack-sdk/` 导入，`pack-policy.test.mjs` 会检查 license 与 `access`。公共 `npm test` **不会执行**私有包自己的测试；发布前必须单独跑上面那条 `node --test`。

裸包名能不能真的解析，由 `lwb/dsh-bundle/test/pack-external-link.test.mjs` 在临时目录里验证：它按宿主的链接规则建好 `node_modules`，再 import 一个外部包的 `store.mjs` 与一个普通 `ws` 依赖。这条测试不依赖私有 checkout。

漏掉第 5 步会让 `editions.test.mjs` 变红；用相对 SDK 导入会让 `pack-dependencies.test.mjs` 变红；漏掉 `access`、license 或私有包测试会让 `pack-policy` / 打包验收变红或留在 review。

## 公开 ↔ 商业

两边都不需要改宿主代码；需要同时改的是源码位置、许可证、`editions.json`、`access`、导入路径和文档。搬家前先在开发机执行 `npm run pack:remove -- <id>`：新宿主能接管失效的旧登记，但清掉旧记录可以避免“旧路径不可用”的卡片留在市场里。

### 公开 → 商业

1. 目录从 `lwb/packs/<id>` 移到商业 checkout 的 `packs/<id>`。
2. `package.json` 的 `license` 改为 `UNLICENSED`。
3. `editions.json`：从 `community` 移除；`commercial` 的该项加上 `"source": "${LWB_COMMERCIAL_PACK_DIR}/packs/<id>"`。
4. `lwb-pack.json` 加 `"access": { "account": "lwb", "membershipRequired": true }`。
5. 把包内 `../../pack-sdk/...` 改成 `@scitiger-ai/lwb-pack-sdk/...`；否则开发态加载失败（打包产物反而能跑，因为包会被复制到 `lwb/packs` 旁边，这也是这个坑最容易被漏掉的原因）。
6. 同步 README 的能力包表、[能力包契约](12-capability-packs.md)、[许可证说明](licensing-and-commercial-use.md)和本文件。
7. 跑 `npm run prepare:packs`、`npm test` 与 `npm run package:plan -- --edition commercial`；合并推送后刷新 Windows 产品快照（见[双端说明](37-desktop-parity.md)）。

### 商业 → 公开

反向操作：

1. 目录移入 `lwb/packs/<id>` 并由 Git 跟踪（`git add`）。
2. `license` 改回本仓库许可证（当前 `PolyForm-Noncommercial-1.0.0`）。
3. `editions.json` 两个 edition 都列出，且都不写 `source`。
4. 删除 `access`。
5. 导入路径可以保持裸包名：`npm run pack:test` 会先运行 `prepare:packs`，把 SDK 链接进每个包；包测试若直接 import `store.mjs`，也先跑一次 `prepare:packs`。
6. 同步文档；`yuchi` 在 2026-12-03 走的就是这条路径。
7. 跑 `npm test`；打包后验证加载、卸载、重启恢复和一次真实业务操作。

`editions.test.mjs` 不写死包名：新增或移动包不需要改测试，只需要让 `editions.json` 与目录实际状态一致。

## 不要做什么

- 不要用目录名或宿主代码里的包 id 判断商业归属；宿主不写死任何商业包。
- 不要把商业包源码放进公开仓库再靠 `access` 遮住；源码仓库本身决定许可证。
- 不要在私有 checkout 里用 `../../pack-sdk/...`；这是开发态才会暴露的路径问题。
- 不要只改 `editions.json` 就认为切换完成；许可证、`access`、导入路径和文档是同一组变更。
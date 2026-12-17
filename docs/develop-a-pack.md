# 开发场景能力包

场景能力包是可动态加载的 DSH 插件，包含菜单、业务页面和可选的后端服务。工作台负责发现、加载、卸载、专属工作区与共享执行能力，包负责自己的业务流程。

口播视频内容创作是第一个实际业务包，可用于参考复杂的任务、媒体与持久化实现。下面的最小示例仅用于说明扩展契约，**不会作为内置 Demo 加入市场**。

要直接开工，从 [`lwb/packs/_template/`](../lwb/packs/_template/README.md) 复制一份：它有合法的 manifest、一个 `ui.api` 调用的页面、共享的对话框与面板、已经接好的存储，以及一个最小测试。`_` 开头的目录不是包——市场扫描、`editions.json` 覆盖率检查和依赖检查都会跳过它，所以模板可以带着合法 manifest 留在仓库里而不被发布。

**两条起点不要混。** 要落盘、要业务 RPC、要进仓库发布，用模板（`index.mjs` + `gateway.mjs` + `store.mjs` + `client.js` + `test/`）。下面 §1 的四个文件是最小契约示例，只够让一个页面加载，不含 store/gateway；它适合临时验证或仓库外试用，不要拿它当正式包骨架。

## 1. 最小示例：四个文件

在仓库外准备一个绝对路径目录，例如 `/absolute/path/to/my-pack`，放置以下四个文件。示例统一使用包 ID `my-pack`、npm 包名 `lwb-my-pack` 和菜单 ID `home`。需要业务接口和落盘时，从模板复制 `gateway.mjs` 与 `store.mjs`，不要自己拼协议或原子写。

模板的 `store.mjs` 用相对路径 `../../pack-sdk/store.mjs`，这只在包位于 `lwb/packs/<id>` 时成立。仓库外的包和商业 checkout 里的包没有同级的 `pack-sdk/`，要把这一行改成裸包名 `@scitiger-ai/lwb-pack-sdk/store`；加载器会把 SDK 链接到包自己的 `node_modules`，相对路径则会在开发态直接 `ERR_MODULE_NOT_FOUND`。

### lwb-pack.json

```json
{
  "schemaVersion": 1,
  "id": "my-pack",
  "packageName": "lwb-my-pack",
  "name": "我的场景包",
  "version": "0.1.0",
  "description": "用于验证独立场景包的注册与页面加载。",
  "menus": [
    { "id": "home", "label": "首页", "glyph": "页", "tone": "blue" }
  ]
}
```

### package.json

```json
{
  "name": "lwb-my-pack",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "index.mjs",
  "exports": {
    ".": "./index.mjs",
    "./client": "./client.js",
    "./lwb-pack.json": "./lwb-pack.json",
    "./package.json": "./package.json"
  },
  "peerDependencies": {
    "@scitiger-ai/lwb-pack-sdk": "0.1.0"
  },
  "dsh": {
    "client": {
      "platform": "web",
      "inject": ["@scitiger-ai/lwb-dsh-bundle"]
    }
  }
}
```

示例中的 SDK peer 由 LWB 加载器链接到当前工作台的版本，不需要为这个最小包单独执行 `npm install`。第三方依赖分两种情况：**仓库内的包**必须把依赖登记到根 `package.json` 并更新 `package-lock.json`（产品只安装根依赖）；**仓库外的包**自行安装，`npm run prepare:packs` 会把根 `node_modules` 里已有的同名依赖链进包内，避免开发态与打包态行为不一致。当前没有在线发布或依赖安装服务。

### index.mjs

```js
import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'

export const inject = ['lwbPackRegistry']

export function apply(ctx, config = {}) {
  if (config.clientOnly) return
  ctx.effect(() => registerLwbPack(ctx, manifest), 'my-pack: register')
}
```

### client.js

```js
window.__ModuleLoader__.load({
  id: 'lwb-my-pack',
  factory: (require) => {
    // DSH 在浏览器里求值这个工厂，没有全局 CommonJS 变量。
    const module = { exports: {} };
    const React = require('react');
    function HomePage() {
      return React.createElement('section', null,
        React.createElement('h2', null, '我的场景包'),
        React.createElement('p', null, '独立页面已加载。'));
    }
    module.exports = {
      inject: ['lwbPackClient'],
      apply(ctx) {
        ctx.effect(() => ctx.lwbPackClient.register({
          packId: 'my-pack',
          pages: { home: HomePage },
        }), 'my-pack: register pages');
      },
    };
    return module.exports;
  },
});
```

包名必须在两个 JSON 文件和浏览器模块 ID 中一致；版本也应一致。`pages` 的键必须对应 manifest 中的菜单 ID。host 和 client 都通过 `ctx.effect()` 返回注销回调，卸载时才能清理贡献。

## 2. 注册和加载

先按[快速开始](quickstart.md)构建并启动工作台，再在项目根目录执行：

```bash
npm run pack:install -- /absolute/path/to/my-pack
npm run pack:list
```

然后进入「场景能力包」，找到“我的场景包”并加载。验证左侧菜单出现，点击“首页”能够看到示例文字。卸载后菜单应消失，再次加载应恢复且不重复注册。

`pack:install` 登记本机源目录，不复制源码、不上传 npm，也不会直接启用。包目录应保持存在。开发时修改源码后，卸载并重新加载；涉及基础 Profile 或工作台后端改动时重启服务。

移除外部包时，先在页面卸载，再执行：

```bash
npm run pack:remove -- my-pack
```

此命令删除市场源登记，保留源码和业务数据。仓库 `lwb/packs/` 下的包会被自动发现，因此删除登记不会隐藏仍存在于该目录的包。

## 3. 加入真实业务能力

最小示例没有业务存储或 AI 任务。实现业务包时，按以下契约逐步增加：

- **专属数据**：host 声明 `lwbPackServices` 依赖，使用 SDK 的 `getLwbPackScope(ctx, manifest)` 获取作用域；`scope.context()` 提供宿主分配的工作区。不要由浏览器传入任意路径决定存储位置。
- **对话框与抽屉**：从宿主拿 `require('@scitiger-ai/lwb-dsh-bundle').ui`，用 `ui.useDialog()` / `ui.useOverlay()` 共用 Escape、焦点进入与归还、Tab 循环、一次只开一个的规则，以及 `ui.api(命名空间)` 的信封校验；**markup 和外观留在包内**。使用宿主对话框的包外形各不相同是有意为之，共享的只是行为。页面统一用 `ui.api` 调用，不要自己拼 `connection.rpc.call`。
- **落盘**：仓库内的包用相对路径 `lwb/pack-sdk/store.mjs`；仓库外或私有 checkout 用裸包名 `@scitiger-ai/lwb-pack-sdk/store`。用 `writeJsonAtomic` / `writeAtomic` 写记录，用 `SerialQueue` 串行化同一个文件的读改写。手写 temp + rename 看似三行，但漏掉 `mode`、`flag` 或队列中的任何一个，坏的都是用户的数据；四个随包能力包历史上写过十五份原子写、八套写队列。
- **前后端通信**：继承 SDK 的 `LwbPackGateway`（`@scitiger-ai/lwb-pack-sdk/gateway`），用 `declareRemotes`（批量）或 `declareRemote`（逐个）声明页面可调用的方法；页面用 `ui.api('命名空间')` 调用，模板的 [gateway.mjs](../lwb/packs/_template/gateway.mjs) 是最小样子。协议接缝在 SDK 里，**不要 import `@deepseek-ai/dsh-typert-protocol`**，理由与不要直接 import `dsh-subagent` 相同：上游改一次，不该变成每个包各改一次。
- **AI 任务**：通过 `scope.withAgent()` 获取受管理的内部 Agent，使用工作台的「场景任务默认模型」；该设置可跟随 DSH 默认模型，也可指定独立模型。普通页面数据读取无需创建 Agent。结构化/一次性生成使用 `@scitiger-ai/lwb-pack-sdk/execution` 的 `createDshExecutor(..., true)`；多轮创作与修复使用同一 SDK 的非结构化执行器（在 `scope.withAgent()` 的根 Agent 上 `followup` / `whenIdle`）。需要无工具、独立人设的一次性生成（口播写稿即此形态）时，用 `scope.withAgent(operation, signal, { policy: { system, tools: 'none' } })`：它会挂载无工具预设、安装完整 system 提示词，并在结束后释放 Agent，输出由调用方按文本解析。**不要直接 import `@deepseek-ai/dsh-subagent` 或调用 `subagents.start` / `startActivation`**：DSH 的版本差异由 SDK 适配层吸收，能力包只依赖 LWB 契约。多轮会话不要读 `Session.events`（0.2.1 已移除）；用 `session.seq` 做轮次边界，用 `ctx.on('session/event')` 消费 `turn/end` 与 `assistant/message`。注入提示的 `source.kind` 必须是生产者自有 kind（LWB 用 `lwb`）；Session format v4 拒绝旧的 `plugin` 来源。
- **后台生命周期**：使用 `scope.request()`、`scope.background()` 跟踪完整操作，接入取消信号与 `scope.onStop()`；卸载必须能停止计时器并等待写入结束。
- **业务配置**：使用包级设置命名空间及凭据接口，勿将密钥写入 manifest、前端脚本或 Git。
- **样式与页面**：动态样式设置自己的 `data-plugin` 包名，样式选择器避免污染其他包；遵循工作台的主题与可用画布。
- **测试**：放在 `test/*.test.mjs`，至少一个文件。仓库内的包由 `npm run pack:test` 自动发现（它会先运行 `prepare:packs` 建好 SDK/依赖链接），`npm test` 已包含；仓库外的包自己跑 `node --test`，同样先执行一次 `npm run prepare:packs`。不需要改根 `package.json` 的测试列表。

专属目录与受管理的任务不等于对任意第三方 JS 的安全沙箱。包代码在本机运行，作者应清楚记录网络连接、外部依赖、收费接口与数据用途。

完整接口见[能力包契约](12-capability-packs.md)和[工作区与执行作用域](12-capability-packs.md#工作区与执行作用域)；新增/商业归属见[能力包发行与归属](13-pack-release.md)。提交新包之前，应验证首次加载、卸载、重载、后台取消、错误展示、数据持久化和对其他包的隔离。

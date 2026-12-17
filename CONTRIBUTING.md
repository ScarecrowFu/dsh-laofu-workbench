# 贡献指南

欢迎改进工作台、修复问题、补充文档，或开发新的场景能力包。仓库随带「口播视频内容创作」「AI 竞技台」「模型博主测评」「鱼池」「测评制片」「账号复盘」「多平台自动发布」七个公开能力包，新的场景应优先作为独立包接入；这七个包的源码都在本仓库，都不要求会员，会员只影响云端服务额度。将来新增的商业能力包会单独要求会员。

## 讨论与反馈

- Bug 和功能建议请提交到 [Issues](https://github.com/ScarecrowFu/dsh-laofu-workbench/issues)。
- 较大的架构变化或新场景包，建议先说明目标用户、输入输出、外部依赖和工作台需要提供的接口。
- Bug 报告请包含系统、Node 版本、Git commit、复现步骤、预期结果、实际结果及脱敏日志。
- 不要在公开问题中提交密钥、访问令牌或私人业务数据。涉及敏感信息的问题，先去除敏感内容再报告；不要公开可直接使用的凭据。

## 开发环境

Fork [项目仓库](https://github.com/ScarecrowFu/dsh-laofu-workbench)，克隆自己的 Fork，在根目录执行：

```bash
npm ci
npm run setup
npm run dev -- --port 4173
```

具体环境要求见 [README](README.md) 和[快速开始](docs/quickstart.md)。上游 DSH 用锁定版本构建，根项目依赖用 npm 安装。

建议使用独立分支开发。手工测试不要复用自己的正式业务数据；可以在一个启动终端中同时指定：

```bash
export LWB_DSH_HOME="$PWD/lwb/local/verification/dev/dsh-home"
export LWB_PACK_REGISTRY="$PWD/lwb/local/verification/dev/packs.json"
npm run dev -- --port 4174
```

后续注册测试包的 CLI 命令也应在设置了这些变量的终端运行。测试实例需要自行配置模型与媒体服务；结束后停止实例并处理测试数据。不要将这些目录加入 Git。

## 代码放在哪里

| 路径 | 职责 |
|---|---|
| `lwb/profile/` | 工作台基础运行组合 |
| `lwb/dsh-bundle/` | 工作台壳、包生命周期、工作区和服务 |
| `lwb/pack-sdk/` | 包清单校验、注册和作用域接口 |
| `lwb/packs/` | 独立业务包；当前包含 `spoken-video`、`ai-arena`、`model-review`、`yuchi`、`account-review`、`review-film` 与 `auto-publish` |
| `scripts/setup-upstream.mjs` | 获取和构建锁定的 DSH |
| `docs/` | 当前指南、开发契约及简短历史摘要 |

文档按[索引](docs/README.md)维护：功能变化优先更新相关指南，接口变化更新契约；避免为每次分析、修复或验收新增独立记录。历史过程通过 Git 和 PR 追溯，确有必要的长期背景收敛到[历史摘要](docs/history.md)。

工作台核心应保持通用，场景页面、业务数据和任务流程放在包内。新包参考[开发入门](docs/develop-a-pack.md)，不要复制个人模型凭据或现有运行数据。

`vendor/deepseek-harness` 是上游 checkout，不属于产品改动区。通过公开插件接口扩展 DSH；上游升级遵循[升级流程](lwb/upgrade/README.md)，不要在 vendor 中留下未记录的业务补丁。

## 验证

```bash
npm run check
npm run profile:check
npm run pack:profile-check
npm run unit:test
npm run pack:test
```

也可以用 `npm test` 一次运行上述检查。`pack:test` 会先运行 `prepare:packs` 把 SDK 与依赖链进每个包，再自动发现所有 `lwb/packs/*/test/*.test.mjs`；`arena:test` / `yuchi:test` 仍可用于只跑单个包，但新检出直接跑之前也要先执行一次 `npm run prepare:packs`。`npm run dsh:dump` 可查看展开的运行配置，输出分享前应检查是否包含本机信息。

测试应覆盖变更的实际行为。界面改动需要人工检查相关页面，包生命周期改动应验证加载、卸载与重新加载。真实模型、媒体供应商和平台依赖需要单独验收，并在 PR 中注明哪些环节实际运行、哪些仅用了测试替身。纯文档改动检查命令、链接和描述是否与代码一致即可。

## 文档截图

README 的截图使用真实工作台界面和可公开的示例内容，按“工作台全貌 → 加载能力包 → 创作 → 成片 → 发布资料”组织；AI 竞技台的截图另成一小组，按“加载 → 对局 → 成片”组织。图片统一放在 `docs/images/`，README 使用可点击查看原图的图片链接。更新截图时沿用以下文件名，并同步核对说明与实际界面。

| 文件名 | 内容 | README 位置 |
|---|---|---|
| `community-workbench.png` | 工作台全貌，展示口播包八个菜单及一个有示例数据的业务页面 | 产品介绍之后 |
| `community-pack-catalog.png` | 能力包详情及加载操作，只展示仓库随带的公开能力包 | 工作台与场景能力包章节 |
| `community-script.png` | 选题与已保存稿件，关键正文清晰可读 | 口播功能表之后 |
| `community-video-preview.png` | 真实通过质检的成片播放画面，展示字幕与下载入口 | 创作产物说明之后 |
| `community-publish.png` | 标题、文案、描述、标签与横竖封面管理 | 成片预览之后 |
| `community-arena-catalog.png`（待补） | 竞技台包详情与加载入口，与口播包在同一目录并列 | AI 竞技台章节 |
| `community-arena-board.png`（待补） | 一场真实对局的棋盘 / 昼夜席位舞台，带本手执行者卡与选手发言 | 游戏与规则表之后 |
| `community-arena-video.png`（待补） | 导出的横屏成片画面，含执行者卡与终局卡 | 画面与视频说明之后 |

除口播包外，**AI 竞技台、模型博主测评与鱼池目前都还没有截图**，README 对应章节暂以文字说明；补拍时放进上表，并向 README 对应位置补图。

拍摄要求：

- 使用独立演示数据根，通过 `LWB_PRODUCT_HOME` 整体隔离，不卸载或修改日常工作环境中已安装的能力包。演示实例只加载公开能力包（口播、竞技台、模型博主测评、鱼池）；不要复用已有包登记表。
- 使用同一主题和窗口尺寸，建议以 1440 × 900 的桌面视口拍摄。保留必要导航和业务上下文，避免整张图片都是空白页面或难以阅读的小字。
- 不包含浏览器地址栏中的访问令牌、邮箱、余额、密钥、个人路径或私人业务内容。截图前检查界面、抽屉和通知中的信息。竞技台截图还要避开积分余额与账号信息。
- 使用 PNG，优化文件体积；添加简短中文替代文本与说明，并让读者可以点击查看原图。图片中的功能和产物必须与当前代码一致，不能用设计稿替代实机结果。
- 成片截图使用已有且允许公开的产物；确需重新生成时，先确认模型与媒体服务费用。没有完成真实制作和质检时，不将任务记录标为成片展示。竞技台截图用已结束的真实对局，模型名与发言取自该场记录。

## 提交 Pull Request

PR 目标分支为 `main`。描述应说明解决的问题、用户可见行为、相关测试结果，以及数据或配置是否需要迁移。尽量保持一次 PR 解决一个主题；行为变化时同步更新当前指南，不只追加历史记录。

提交前确认没有包含 `lwb/local/`、`.env`、`vendor/`、`node_modules/`、媒体生成物或个人路径。不要为不相关的改动重写锁文件。

提交贡献即表示你有权提供相关内容，并同意维护者按项目当前的 [PolyForm Noncommercial License 1.0.0](LICENSE) 分发该贡献。该许可不是 OSI 认可的开源许可证；协议许可范围外的商业使用需要另行取得书面授权。贡献者仍保留其依法拥有的权利，本说明不构成版权转让或 CLA。引入第三方代码、技能、字体、音频或图片时，应记录可核验的来源、版本、许可和必要署名，更新[第三方说明](THIRD_PARTY_NOTICES.md)；不要假设素材自动受本项目许可证覆盖。

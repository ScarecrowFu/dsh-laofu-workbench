# LWB 2.0 · 新会话交接

## 2026-12-19 上午 · 合并 feat/lwb-2.0 到 main

按用户要求，主工作树 `/Users/alanfu/Documents/projects/lwbProjects/dsh-laofu-workbench` 的 `main` 从 `414210f` 快进到 `a73fe55`（与 `feat/lwb-2.0` 相同，198 个提交，无冲突、无 merge commit）。`git diff main feat/lwb-2.0` 为空；未推送 `origin`（`main` 领先 `origin/main` 219 个提交）。合并前 main 干净，回退锚点是 `414210f`。

主工作树的忽略运行时也同步到合并后的源码：`.tooling/artifacts/.../LaoFuWorkbench.app` 换成 1806（旧 `0.1.9-test.1` 备份在 `.tooling/lead/seed-main-before-merge/`）；`node_modules` 换成合并树的版本（旧目录备份 `.tooling/lead/node_modules-main-before-merge`），补上 3 个能力包依赖并重跑 `prepare:packs`；`check-syntax: 584 files OK`、4 个定向测试 20 项通过。原 `feat/lwb-2.0` worktree 与其中正在运行的 1806 种子窗口保持不变。

## 2026-12-18 23:30 · 第十一轮最终种子包与种子试用入口

**从这里接续。** 起点 `7fbc651`。本轮没有改产品代码：隔离构建 `0.1.9-test.2026121806`（build `681b67f8d5129acf68d9dc0b`，848 源码文件匹配，打包验收与 ad-hoc 签名通过），种子入口切到 1806（1805 备份 `.tooling/lead/seed4-backup-2026121805/`）；在全新临时环境再次通过 CDP 实机烟雾 9/9 + 重启后 3/3。**1806 是第一个覆盖第一至十轮全部改动的种子样包**。详见[验收末节](acceptance.md)、[台账顶部](status.md)。

**种子试用入口**　双击 `scripts/工作室种子试用.command`。它启动 `.tooling/artifacts/community/mac-arm64/mac-arm64/LaoFuWorkbench.app`，使用持久数据根 `~/Library/Application Support/LaoFuWorkbench-Studio-Seed`（检查时尚不存在，首次为空根）；自动挑空闲端口。不要把持久种子根当可清空测试根，不要用「预演」试发布按钮（预演可能真实上传素材）。真实投稿、付费、旧库迁移与正式发行仍未授权。

**进入种子验收的条件与仍缺项**　一句话→稿件→配音、实验→制片、改稿/局部预览/版本比较/撤回/未改章复用、账号与平台稿、口播句预览、发布草稿与写稿的未保存保护都已进入 1806。仍缺：04 的原生文件/目录选择器、完整生产、中断恢复、窄屏键盘、并行渲染与人工用时；02 其他表单离页保护；05 收费入口扩面；06 可编辑视觉资产；07 主动运营；08 需真实素材、服务与费用授权；09–10 暂缓。内部证据均为合成素材，不等于真实创作验收。

## 2026-12-18 23:25 · 第十轮口播写稿未保存保护

**从这里接续。** 起点 `34bae3b`，代码/测试 `cc2c5db`，随后是本次文档提交。全量 618 + 1,900 = **2,518 项通过**（零失败零跳过），`npm run test:integration` 通过；真实 Chrome 交互 18/18。证据在 `.tooling/lead/round10/` 与[验收末节](acceptance.md)、[台账顶部](status.md)。

**本轮新增**　口播「写稿」抽屉在正文未保存时登记宿主离页检查（路由切换先询问，说明已保存稿件版本和下游产物会保留；继续编辑 / 放弃未保存的修改并离开）并加 `beforeunload`；保存后离开不再询问；原有切换稿件 / 关闭抽屉的页内确认保留。写稿抽屉是模态遮住左栏，实际指针点不到导航，本轮用同一导航按钮的 click 事件派发验证宿主路由检查。

**接着推进**　种子样包 `0.1.9-test.2026121805` 早于本轮（基于 `4e931e0`），下次重建带入。其它表单（auto-publish 账号页、复盘、测评）仍无离页保护；04 余项与 05–07 按台账；08 需真实素材/服务；09–10 暂缓。

## 2026-12-18 23:20 · 第九轮样包更新至第八轮

**从这里接续。** 起点 `4e931e0`。本轮未改产品代码：从该提交隔离构建 `0.1.9-test.2026121805`（build `1ab51d32465c78c94d3f3e0b`，848 文件匹配，打包验收与 ad-hoc 签名通过），种子入口切到 1805（1804 备份 `.tooling/lead/seed3-backup-2026121804/`）；同一套全新临时环境再次通过 CDP 实机烟雾 9/9 和重启后 3/3。详见[验收末节](acceptance.md)、[台账顶部](status.md)。种子数据根仍不存在，未迁移旧数据。

**接着推进**　04 余项（原生文件/目录选择器、完整生产、中断恢复、窄屏键盘、并行渲染波动、人工用时对照）与 02 其他专业页离页保护；05 收费入口、06 视觉资产、07 主动运营按台账。08 仍需真实素材、服务与费用范围；09–10 暂缓。当前 1805 种子包已含一至八轮能力，可由用户作为种子用户接入试用；内部合成证据不等于真实创作验收。

## 2026-12-18 23:10 · 第八轮发布草稿未保存保护

**从这里接续。** 起点 `c5194e7`，代码/测试 `b4073d7`，随后是本次文档提交。全量 618 + 1,896 = **2,514 项通过**（零失败零跳过），`npm run test:integration` 通过；真实 Chrome 交互 24/24 通过。证据在 `.tooling/lead/round8/` 与[验收末节](acceptance.md)、[台账顶部](status.md)。原 worktree 与 `feat/lwb-2.0` 未变；main、vendor、内置 Harness、旧库未动。

**本轮新增**　发布草稿（平台专稿文字、开关、时间、可见性、封面与视频）有未保存修改时：左栏换页先由宿主离页检查询问（继续编辑 / 放弃修改并离开，并说明已保存草稿、锁定专稿、回执和发布记录会保留）；「返回列表」先弹页内确认（继续编辑 / 放弃修改并返回列表）；保存后离开不再询问；`beforeunload` 拦截刷新/关闭；放弃不改任务 JSON，重开恢复已保存值。390 宽确认框无溢出。

**接着推进**　种子样包 `0.1.9-test.2026121804` 基于 `ed5c2b5`，**不含本轮前端改动**；下次重建样包时带入并复验。其它专业页（auto-publish 账号页、口播脚本、复盘）仍无离页保护；04 的系统文件/目录选择器、完整生产、中断恢复、窄屏键盘与人工用时对照仍缺。05–07 按台账；08 需真实素材/服务与费用范围；09–10 暂缓。

## 2026-12-18 23:05 · 第七轮桌面样包、种子入口与实机烟雾

**从这里接续。** 起点 `ed5c2b5`。本轮没有改产品代码：从该提交隔离构建 `0.1.9-test.2026121804`（build `7d640a5c2db96c1fd0c78d60`，848 文件逐一对上，打包验收与 ad-hoc 签名通过）；在全新临时 HOME / 产品根 / 用户数据下用 CDP 实测打包应用，9/9 + 重启后 3/3 通过（约 14 秒到工作室、保存 1 条作品、刷新保留、打开能力包、重启找回，重启还恢复上次停留页）。种子入口已切到 1804，旧 1802 备份在 `.tooling/lead/seed2-backup-2026121802/`；种子数据根原先不存在，未迁移旧数据。详见[验收末节](acceptance.md)、[台账顶部](status.md)。

**接着推进**　04 仍未覆盖：系统文件/目录选择器、完整生产、中断恢复、窄屏与键盘、两次并行渲染波动、人工用时对照。之后按台账做 02 剩余未暂存保护 / 异常退出与 05–07。08 仍需用户提供真实素材、服务与费用范围；09–10 暂缓。六轮改动在种子包中已可点开试用，但内部合成证据不等于真实创作验收。

**边界**　原 worktree、分支 `feat/lwb-2.0`、main、vendor、内置 Harness 与旧数据未改；未真实上传、投稿或付费。种子启动器使用持久数据根，不要当可清空测试根；独立测试继续用全新临时产品根。

## 2026-12-18 深夜 · 第六轮局部预览等待、随稿偏好与口播句预览

**从这里接续。** 起点 `a0e7c06`。本轮功能/测试：`20e0825`（随稿写稿偏好）、`51b1d43`（口播句预览）、`af20c0e`（预览裁切复用与帧数快路径），随后是本次文档提交。全量 618 + 1,892 = **2,510 项通过，零失败零跳过**，`npm run test:integration` 通过；两组真实 Chrome 交互各 39/39 通过。证据在 `.tooling/lead/round6/` 与[验收末节](acceptance.md)、[台账顶部](status.md)。沿用原 worktree 与 `feat/lwb-2.0`；未改 main、vendor、内置 Harness、依赖或旧库；未真实上传、投稿或付费；旧桌面包与种子入口仍未切换。

**本轮新增**

- 局部预览等待：`probeFrameCount` 改读实际视频包表，缺计数才回退逐帧解码；未变镜头的 FFmpeg 裁切按「逐字节校验的源摘要 + 完整实际裁切参数」在每期预览缓存（`edit-preview-cache/<id>/cuts/`）复用，复制后校验字节、原子发布、64 项 / 192 MiB 有界，损坏、链接或源变化重裁；预检、素材校验、章指纹与正式出片未变。同机串行 A/B：长章 49.0→37.9、26.6→19.1、26.1→19.3 秒；章尾跨界 58.0→54.2、34.9→31.9、36.6→33.7 秒。
- 93 秒字幕测试已定位：网络挂起时 HyperFrames check 的 networkidle 每次等约 30 秒、三次约 93 秒；立即断网时同一测试 4.65 秒。没有放宽预检。
- 工作室→发布交接按平台冻结写稿偏好及逐字段来源，不随当前账号；第 5 步已适配/未适配均可读，未覆盖平台不借别平台；页面明确它是参考、不是授权、不改设置、不送模型。归档作品保留显式系列。
- 口播成功视频任务可按冻结字幕句预览（前后约 0.8 秒衔接、播完自动停、重播、回到全片、Enter/Esc）；无字幕或时间不可信时退为全片 + 手选区间。

**接着推进**　先做 04：当前桌面样包仍是 `0.1.9-test.2026121803`（基于 `09a2277`，不含本轮与四、五轮改动），需要从最新提交隔离重打并在真实窗口复验选择器、完整生产、中断恢复与窄屏；再做 02 剩余的未暂存保护 / 异常退出与 05–07 台账项。08 仍需用户提供真实素材、服务与费用范围；09–10 暂缓。

**复验**　Node 24.22.3 + 本机 Chrome；`npm test`、`npm run test:integration`。交互证据 `round6/prefui/result.md`、`round6/spoken/ui-result.md`；计时 `round6/opt/result.md`，`round6/timing/` 保留探针与 30 秒挂起对照。不把这次合成 A/B 承诺为真实长录屏用时。

## 2026-12-18 22:05 · 用户要求暂停，等待新对话接续

本轮到此暂停。实施、回归、三组交互均已有结果，不用接管旧进程或重发旧任务。新对话收到继续指令后，先读根目录 `AGENTS.md` 并完整阅读 `docs/product/`，重点看本页顶部、[台账](status.md)顶部与原 10 组、[产品方向](studio-direction.md)、[旅程](studio-journeys.md)、[架构](architecture.md)和[验收](acceptance.md)末节。核实工作树、分支、最新提交和未提交改动。最后产品代码 `0c2b3c4`，最后测试 `089b66b`，其后为本次文档提交，以现场 HEAD 为准。主仓库 main 在 `414210f`，未改动。不要重建 worktree、修改 main、推送或升级内置 Harness。

**分工与权限**　主负责人做产品、设计、架构、拆分、文档、审阅和最终判断。代码与自动化只用 `claude --settings /Users/alanfu/.claude/settings-ds.json` 启动 DeepSeek。桌面与软件操作、浏览器交互按下方规则由独立 Harness 会话执行。禁止用旧版全局 dsh CLI。常规决策自行完成。真实上传含预演、真实投稿、付费、旧库迁移和正式发行不在本轮授权内。尚未达到种子验收条件。

**验收摘要**　574 个文件语法检查，614 + 1,864 = 2,478 项通过，零失败零跳过，宿主及会话集成通过。交互分别为跨章换声 115 项、换声说明 60 项、离页及窄屏 156 项、平台专稿 113 项。都是合成数据上的内部验证。下一步看下方「接着推进」。

**桌面验收会话归属（2026-12-18 用户指定）**　DeepSeek Harness 桌面版 0.3.0-rc.3 的后续独立会话，统一从左栏 `lwbProjects` 工作区右侧的「＋」新建，发送前核对所属工作区。不要用全局新建或快捷键继承上次目录。已有会话保留原位。工作区只负责归组，每次执行仍显式进入 `/Users/alanfu/.codex/worktrees/lwb-2.0/dsh-laofu-workbench` 并确认分支 `feat/lwb-2.0`，勿在主仓库操作。

## 2026-12-18 夜 · 第五轮内部验收

**当前起点**　延续 `445ae0e`，离页保护、换声提示和窄屏导航 `ef888ee`，按平台沿用旧专稿 `b5dda59`，校验预览素材和邻句录音 `0c2b3c4`。具体测试和未验风险见[验收末节](acceptance.md)与[台账顶部](status.md)。以实际 HEAD 接续，不要重置分支。第四轮以下「下一步」已做过的部分不用重做。

**创作路径**　第二章末句换长、短两种录音，再出片都只重做第二章。原始输入、已导出成片与冻结发布稿分别管理。选区涉及的素材或相邻录音有变化，旧预览不能采纳。单句未暂存时从宿主切页会询问。主动暂存能跨重启接续。新版发布草稿可按平台主动沿用旧版的锁定文字，仍需核对差异、身份和发布设置。

**接着推进**　优先排查局部预览等待。先在已有长章和三章跨界样本上分别记录素材读入、裁切、工程预检、渲染和混音时间，分清冷启动与重复微调。检查为何一次改字幕测试耗时约 93 秒。优先考虑安全复用未变镜头的裁切结果，不放宽预检，不允许旧声音或旧画面冒充新版。同时补齐平台偏好随稿显示及口播局部预览，安排独立桌面样包全程复验。

**交接边界**　继续用指定配置的 Claude Code 调用 DeepSeek 实施与测试。交互按本页顶部规则发起，原 worktree 的 `.tooling/lead/round5/` 下有 `boundary/`、`realProof/`、`edgeqa/`、`leaveqa/`、`copyqa/`。仅使用全新隔离数据根和合成材料，串行运行渲染。此轮没有重打安装包，原样包仍是 `0.1.9-test.2026121803`，未替换现有种子入口。真实业务授权不变，仍不邀请种子验收。

---

## 2026-12-18 晚 · 第四轮内部改片验证

**从这里接续。** 起点 `728e30f`。本稿目标 `591f561`，侧栏交接 `c49d51f`，局部预览 `9b42bba`，配音确认 `43f1cd3`，改稿与重接 `bf680c5`，重接提示 `bb9a356`。沿用原分支，未改 main、vendor、内置 Harness、旧库或种子启动入口。实际结果看[验收末节](acceptance.md)，后续顺序看[台账顶部](status.md)。

**已验证的部分**　三章中段改一句、改前改后视频、数字入场、缓存命中、采纳与立即撤回。侧栏在指定句上插入请求，创作者发送后选取回答，核对差异再填本地编辑框。换句、手改和丢失事实变量时拦截。未登录可看补配范围，单稿可补充平台目标并撤销。只在本地 Chrome 和合成数据上验收，模拟回答和账号不代表真实服务已验。上一轮桌面包 `0.1.9-test.2026121803` 仍基于 `09a2277`。

**下一步**　先做第 01 组未覆盖的跨章时长变化。选第二章末尾，分别替换更长和更短的本地 WAV，核实第三章入点偏移、声音、字幕与完整母片复用。先看预览再采纳出片，核实旧成片和冻结草稿，测试原录音损坏、换源、取消与撤回，记录人工等待。优先压缩连续微调时仍在进行的整章编译与浏览器启动。并行推进第 02 组换页时未暂存输入保护及第 03 组平台专稿。不要把新增位置记忆描述为已保存草稿。

**复验方法**　沿用下方的 Node 24、Chrome 与独立数据根设置。交互只通过以上指定的桌面工作区会话，实施和自动化仅通过 `claude --settings /Users/alanfu/.claude/settings-ds.json`。本机 `.tooling/lead/round4/` 有 `compare/`、`proof/`、`filmqa/`、`finalui/` 和 `recheckqa/`。先固定被测代码再记录摘要，不并行渲染。对照视频要在替换候选前留存，原声以 `voice/sNNN.wav` 为准，`voice/build/` 为可重建产物。真实业务调用、上传预演、付费、旧库迁移和正式发行授权均未扩大。仍处内部验证阶段。

---

## 2026-12-18 晚 · 第三轮内部改片验证

**先看[开发台账顶部](status.md)与[验收末节](acceptance.md)。** 沿用 `feat/lwb-2.0` 原 worktree。接续 `6a2bce0`，口播 `0c6eead`，选材与账号 `26a5c01`，测评改片 `5cdadde`，测试调度 `09a2277`。未改 main、内置 Harness 或旧库。下面第二轮的“从 01 开始”已执行，不要重做这批功能。

**本轮能做到的事**　从分镜点一句，调整文字、声音、切入时间与数字入场，播放改前改后，采纳或放弃。临时改稿只有一步撤回，后续补来源等修订会使其过期。正式出片复用了未改章节，并保留旧片与冻结草稿。口播沿用 Remotion 的整片语义，可比较、撤回与重新确认。普通 DSH 回答选段与本地文稿可组成一件未定稿作品。创作账号的目标随交接保留，发布目标需按实核对。

**连续改片复验已完成**　后续源码 `2198f1f` 在已出片工程连续三次只调数字，两侧都复用第二章。平均等待从 55.4 秒降到 19.2 秒。完整回归 2,284 项通过，集成通过。第三轮独立桌面包 `0.1.9-test.2026121803` 对应 `09a2277`，早于性能补丁。已实测系统文件和目录选择器，重启后从素材库返回工作室，120 字合成稿全文一致。旧种子入口仍运行第二轮。不要直接双击原始应用做隔离验收。

**接着做的第一件事**　用至少三章、单章明显长于选区的合成录屏，只在中间改一句，测冷预览与后续两次微调。验证窗口外章节不重编、声音和前后帧连续，核对配音缺失、超长或损坏素材的提示。当前最耗时的是改动章完整编译与渲染。优先限制到选区并合理复用改前片段，不能放松素材、字幕、声音、版本和技术质检。同步推进侧栏对选区提出可审阅建议、跨天定位、账号专稿与费用边界。

**如何复验**　自动化用指定 DeepSeek 配置的 Claude Code，Node 24 及本机 Chrome，`npm test` 后 `npm run test:integration`。能力包测试按文件串行。不要同时跑多轮渲染。交互由桌面 DeepSeek Harness 0.3.0-rc.3 独立会话发起。先清空继承的 DSH、LWB 目录变量，使用独立 HOME、临时产品根和空闲端口，阻断外网。本机 `.tooling/lead/round3/` 下的 `journey/`、`filmqa/`、`spokenqa/`、`accountqa/` 包含合成实验与脱敏证据，不纳入 Git。复验脚本需核对目标提交，不要共享可写的包依赖目录。稳定性问题与工具版本见下方历史约束。

**质量结论**　尚未达到真实日常制作或邀请种子使用者验收的条件。第 08 组需用户选定素材、模型和相应费用范围，09–10 仍暂停。不能沿用过去的单次预演、登录或付费许可。本轮没有真实上传、投稿或购买。

---

## 新会话起点 · 2026-12-18 交付盘点

**先读[剩余 10 组工作与交付顺序](status.md)，再看[产品取舍](studio-direction.md)、[用户旅程](studio-journeys.md)与[最近验收](acceptance.md)末节。** 当前为第二轮本机种子预览，尚未进入正式发行。盘点前 `9d4aa37` 仅更新文档，最后功能提交 `927aa58`。本次盘点也只改文档。接手以当前 HEAD 为准，不重置到旧提交，不按下方历史小节重复开发。

### 工作方式与边界

- 沿用 `~/.codex/worktrees/lwb-2.0/dsh-laofu-workbench` 的 `feat/lwb-2.0`。父目录 `lwbProjects` 不是目标仓库。先读根目录 AGENTS.md，核对工作区、分支、提交和未提交改动。不要开新 worktree、修改 main、重新合并来源分支、推送或改 vendor。
- 用户指定主负责人掌握产品设计、文档、任务拆分与验收判断。具体代码与自动化测试交给 Claude Code，使用 `claude --settings /Users/alanfu/.claude/settings-ds.json` 调用 DeepSeek。需要操作桌面、浏览器或软件时，通过 **DeepSeek Harness 桌面应用**独立会话发起，明确目标工作树和隔离范围。桌面 0.3.0-rc.3、全局 dsh 0.1.5-rc.1、仓库底座 0.2.2-rc.5 是三个版本，勿互换。不得读取或传递凭据内容。
- 测试仅使用全新临时产品根和合成数据。种子试用入口使用持久数据，不要当作可清空的测试根。真实上传（含预演）、付费、投稿、改旧库均不能由开发授权推导。真实发布与 M8 继续暂缓。已有窗口保持运行，独立桌面实例另选空闲回环端口。
- 上轮任务已结束，无需接续正在运行的实施任务。用户希望先由团队完成内部验证，再由本人作为种子用户验收。不要把阶段性通过视为正式交付。

### 若用户要求继续推进，从第 01 组开始

先用两章合成素材复现一次“改稿后调整镜头节奏”。第二章保留为对照，第一章改一句话，再让一个数字晚一点出现。分别核对修改前、候选、采纳、撤回、重启后的版本、片段、缓存和冻结发布稿。不得用真实配音、平台草稿或外部上传作测试前提。

| 切入点 | 复用与待核查 |
|---|---|
| [制片存储](../../lwb/packs/review-film/store.mjs) 和 [网关](../../lwb/packs/review-film/gateway.mjs) | 已有稿件、分镜、修订检查。现有 `previewChapter` 调用 snapshot 生成静态图。优先补可播放的片段比较和非破坏性撤回 |
| [时间轴](../../lwb/packs/review-film/engine/timeline.mjs)、[章节编译](../../lwb/packs/review-film/engine/scene-compiler.mjs) 和 [渲染](../../lwb/packs/review-film/engine/render.mjs) | 列出受影响的语句、声音、字幕、画面及后续时间偏移，验证未改章节实际复用。保留口播、测评各自引擎 |
| [制片界面](../../lwb/packs/review-film/client.js) 与 [工作室](../../lwb/dsh-bundle/client.js) | 从用户当前选区给出修改前后差异与预览，过期建议不能覆盖新版本。允许手工调整，不强制套模板 |

完成条件见[开发台账第 01 组](status.md)。先跑改动相关测试，再用 Node 24 和本机 Chrome 跑全量与集成，最后经桌面 Harness 会话验证界面。区分静态图、可播放片段、合成样本、真实作品和正式发布。更新现有台账、验收和交接，不另起一份并行进度表。

---

## 2026-12-18 · 第二轮种子预览 · 多项测评进入同一期制片

**最新状态**　首轮基线 `66723a8`，本轮代码 `927aa58`，沿用 `feat/lwb-2.0`。使用[种子试用入口](../../scripts/工作室种子试用.command)启动本机 macOS arm64 社区预览版 `0.1.9-test.2026121802`（构建 `2a29daa53783ba0d4349edf9`）。第一轮应用备份于本机 `.tooling/lead/seed1/`。测试数据和个人素材不入库。

- 测评历史按勾选顺序合并多项任务和显式选择的视频，进入同一期制片。可把本期另行导入的视频指定给某题的某次运行，也可撤销。见[用法](using-studio.md)和[验收](acceptance.md)。旧交接中“下一条任务”的多题选择已完成。
- 本轮验收采用本机合成视频和测评记录。全量 2,129 项、集成、Web 交互 87 项和桌面打包检查通过。新版桌面应用内的完整多题旅程、真实长录屏和创作者独立用时未验。没有真实调用制片服务、平台投稿或正式发行。
- **接下来先做改稿与镜头节奏**。用两章合成样本改一句稿、调一个镜头的出现时间，给出影响范围，预览前后衔接并验证撤回、未修改章节复用、旧发布草稿保持不变。后续顺序及依据见[第二轮旅程](studio-journeys.md)。协作和真实授权边界沿用下节。

## 2026-12-18 下午 · 创作工作室首轮体验整合

本节优先于下方历史交接。研发从 `feat/lwb-2.0@626bfee` 继续。先读[产品方向](studio-direction.md)、[新旅程](studio-journeys.md)、[进度](status.md)和[使用指南](using-studio.md)。最重要的设计判断是让创作者从手头已有的成果接着做，看到自己正在编辑的对象、版本和下一步。

- **协作**　产品定义、首版文档、设计取舍和审阅由主负责人完成。用户指定 Claude Code 加载本机 `~/.claude/settings-ds.json` 交由 DeepSeek 实施。界面验收用 DeepSeek Harness 桌面应用独立对话。本机全局 CLI 为 0.1.5-rc.1，桌面工具为 0.3.0-rc.3，仓库内置依赖锁在 0.2.2-rc.5。不要为了统一版本替换产品依赖或修改全局配置。
- **本机预览**　macOS arm64 社区版 `0.1.9-test.20261218`，构建 `c92061e2ea295fea0c31a29e`。新试用走 `scripts/工作室种子试用.command`，使用独立持久数据根和空闲端口。旧 `scripts/工作室预览.command` 仍指向原预览数据根，需退出原实例后再启动。不要直接打开原始应用。没有推送、正式发布或迁移旧库。
- **验证**　参见 [acceptance.md](acceptance.md) 最后小节。交互证据在本机 `.tooling/lead/` 的 `ui-result.md`、`pack-result.md` 和合成截图。不要将调度日志、个人资料或本机构建纳入版本控制。
- **下一条任务**　在合成数据中选两道不同的测评题、多个模型及已有录屏，从结果发起同一期制片。逐题保留来源和首轮范围，缺失画面明确可补，同一份选择重复点击只生成一个项目。随后优先解决作品级稿件、动画节奏局部修改和多平台目标身份贯通。不得用当前单任务入口冒充多题交付。真实投稿、付费和 M8 保持原先边界。

---

**接续目标**　继续交付一套让个人创作者用对话委托、用专业页面判断、由后台持续执行的工作台。用户已委托常规产品和工程判断。避免每个小步骤都请求批准。当前有可运行的集成预览，距离完整自动运营、生产发布和跨平台发行仍有实质缺口。

**2026-12-18 本轮收口状态**　代码锚点 `9ba9a45`（M7）、`5d02e9c`（M6）、`37ce33b`（M3）；用户明确：**真实发布与 M8 暂缓**，等产品真的用于做视频并决定发布时再做。本轮完成：

- **视频号 / YouTube 窗口复查**：用户恢复登录/网络后，两平台只读 `checkIdentity` 均 `verified`；真实 `verifyOnly` 的 fresh window 命中 `title-window`、stale window 判 `title-stale`/`unverified`；通过真实 UI 点击「重新查平台」复核两条**合成待核实**记录（不是真实投稿）：视频号保守 `submitted`、YouTube `published`，`lastVerify.ok=true`、`matchedBy=title-window`、`ambiguous=false`、`possibleSubmission` 保持、runs 8→8、未进入上传/投稿页；390×844 无溢出、无 pageerror。
- **M7 闭环**：报告与 `facts.json` 消费已应用回执反馈（none/applied/stale/inconsistent 四态，`submitted`/`scheduled` 不当已公开，不参与表现统计）；一对多/切片地图、精确匹配人工确认、候选确认/排除、应用、旧 277 行项目模板安全升级（真实副本 4 upgraded + 2 added）均已接入。277 行真实映射副本 + 合成回执的真实浏览器「确认精确匹配→应用→重新生成→反馈卡」走通；`内容映射.csv` 逐字不变。
- **已知缺陷修复**：首次单快照下 overview / douyin / bili / topics 及周更/对标空态全部可生成并诚实显示不可得；277 行副本六类报告实跑通过。
- **M6 收尾**：新增本机页面自动录屏（loopback 页面视口 → CDP screencast → H.264 → 本期 media，无音轨）；7 章 124 句 96 镜合成全长复验出片/验收通过（123.33s，fake 正弦 WAV，非真实 TTS），二次出片 35.9s 全章复用；语义建议「采用/忽略」真实浏览器点击及刷新持久化通过。review-film 107 项测试。
- **M3 收尾**：工作室 AI 策划增加费用确认→单次授权（绑定路由/范围/偏好，模拟点、`charged:false`）；通用/平台/系列/已确认平台稿五层偏好；一周/跨阶段后台计划持久化、失败停步、重启暂停、手工恢复；只执行检查/提醒/本地准备交接，不发布不上传不扣费。
- **验证**：`npm test` 1,950 项全部通过（0 fail / 0 skip，带 Chrome 渲染环境）；`npm run test:integration` 通过；七包 28 个主菜单在 1380×900 与 390×844 共 56 次巡检无 pageerror、无横向溢出。详见 [全场景验收矩阵](scenarios.md)、[验收记录](acceptance.md) 最新小节和 [下一轮真实验证](NEXT_REAL_CHECKS.md)。

**当前剩余**　真实发布（含真实提交换号阻断、提交后全链路、六平台生产投递）与 M8（Windows/Intel、旧库迁移、正式发行）按用户要求暂缓；没有真实发布回执，M7/窗口复查只用合成待核实记录；M6 全长是合成夹具 + fake 配音、自动录屏仅本机 loopback 页面；M3 成本门仅覆盖工作室 `studioSuggest`，已确认平台稿层未从发布包实际读取，平台登录自动检查缺 host seam。这些边界在 `NEXT_REAL_CHECKS.md` 与 `scenarios.md` 单列。

> 以下从「2026-12-18 01:20 收口状态」起的历史交接、基线与分项记录保留原样；其中“仍未完成/下一步”等只代表当时状态，当前结论以上段、`acceptance.md` 最新小节和实际代码为准。

**2026-12-18 01:20 收口状态**　本轮新增：视频号/YouTube 复查提交窗口与歧义保护（`8be1410`、`05ee9e5`）；M5 交接冻结素材、记录来源/SHA-256 与缺失画幅派生（`225e019`、`66e2694`）；M6 逐句事实回查（`740faba`）；M7 应用已确认回执 → 派生反馈/回执补充映射（`37eb7d3`）。真实用户路径：LWB 账号登录、第一次复盘（215 条）、B站 L0/L1（62 条）、双平台映射 277 行、首次体检报告已通过；强制生成 overview/bili 高级报告在单次首采数据下报错待修。全量测试 1,900 项通过（439 + 1,461）、`test:integration` 通过；首次报告映射已修为自动带 B站（`2d079ef`，真实项目重建保持 277 行）；预览桌面包 01:58 重建并通过打包验收，重启后保留 LWB 登录与真实复盘数据；另用 LWB 场景模型 `DeepSeek V4.1 Flash` 在工作室生成并保存 3 条 AI 创作计划（真实调用，无购买）。`6e3d926` 增加 M3 跨包交接 pending/idempotency 恢复与 M6 AI 语义选镜建议（显式采用）；01:48 重建后的应用实测从 AI 计划点击「创建制片项目」生成 episode，`sourceHandoff` 已记录；随后用真实 LWB 场景模型调用「AI 语义选镜」，生成并保存 2 镜建议（suggested、未采用、storyboard 未变）。仍未完成：M3（成本授权、长期偏好分层、真正跨阶段后台计划）、M6（自动录屏、全长真实制片复验）、M8（Windows/Intel、旧库迁移、正式发行）、真实提交/换号阻断、六平台生产投递、视频号/YouTube 登录恢复后的窗口复验与 UI 点击、M7 报告/统计消费与真实回执验证。

**剩余外部依赖与验证清单**　见 [NEXT_REAL_CHECKS.md](NEXT_REAL_CHECKS.md)：目前剩下视频号/YouTube 只读复查、真实提交与换号阻断、M7 真实项目/回写、真实模型多轮与费用统计。

**下一步**　P0.1 的身份、回执、防重和批次安全网已在 `e310a41` 离线落地；普通对话的只读/准备工具在 `54c745d` 注册；真实只读探测校准了抖音、B站、小红书、快手账号读取；`637a150` 把提交前账号守卫放进驱动，`fce6f39` 在 B站真实预演中验证了上传填表后的守卫；`0b87f07`/`30f0595`/`a76eca4`/`e784cdc` 把按需只读延迟复查扩到 B站/抖音/快手/小红书，`bc33689` 加上「复查待核实」串行批量复查和并发锁，`45388b7` 导出回执台账，`5831d70` 在账号复盘首页把回执与 `内容映射.csv` 做只读对账，`212e552`/`61f5a1e` 允许人工确认/撤销/排除候选并下载判断 JSON（只记账号复盘状态，未写映射/统计），`539ff68` 加上默认关闭的后台只读复查开关，`65b7255` 可导入导出的人工判断 JSON 并校验后合并回状态，`d8cf861` 用真实 Host 工具目录确认三个普通对话工具注册/卸载/重载，3 个真实 DSH 会话用脚本化模型端点验证了工具可见/调用/返回，`0012dcc` 将其做成 `npm run test:session` 并接入 `test:integration`，`f81aeda` 又把合成已质检成片→`prepare_draft` 成功建未提交草稿的路径自动化，`a9fb762` 再把草稿的 `auto_publish_inspect` 调用也自动化，`fbbcdc0` 在账号页显示后台复查状态与上次结果，`f35e5d6` 让开启后的状态每 20 秒自动刷新，`20ed58e` 导出对账对照 CSV，`726c7c2` 修正首页无报告指引并加「去报告」，`8964384` 在回执对账显示切片并提示多候选。2026-12-17 23:50–56 用户恢复视频号/YouTube 并授权后：六平台只读身份探测全部 verified；抖音/小红书/快手真实预演（上传+填表、停在提交前、guard ok）全部完成（`42233c3` 为抖音加 no-submit）；真实 DeepSeek 会话自主调用 list+inspect 并总结、studioSuggest 返回 3 条建议。下一步：视频号/YouTube 的 receipt 端到端复查、真实提交与换号阻断、M7 人工判断应用/真实项目验证、真实模型多轮与费用统计。旧的 P0.1 清单保留在下方作为回归基准，不要重复实现。

**复现基线**　2026-12-17，`feat/lwb-2.0`。首轮业务代码截至 `40982d0`，首轮验收记录截至 `1ec496f`；安全发布补强实现为 `e310a41`，普通对话只读/准备工具为 `54c745d`，批次恢复修正为 `02d35ac`，真实只读探测校准为 `ed0a128`，提交前驱动守卫为 `637a150`/`41d1051`，守卫协议日志与 B站预演为 `fce6f39`，B站只读延迟复查为 `0b87f07`，抖音只读复查为 `30f0595`，快手只读复查为 `a76eca4`，小红书只读复查为 `e784cdc`，任务页批量复查为 `bc33689`，回执台账索引为 `45388b7`，只读回执对账为 `5831d70`，人工确认候选为 `212e552`，排除候选与判断导出为 `61f5a1e`，后台可选只读复查为 `539ff68`，人工判断导入为 `65b7255`，真实 Host 工具目录确认为 `d8cf861`，切片/多候选提示为 `8964384`，真实会话脚本化模型验收为 `0012dcc`、`f81aeda`、`a9fb762`，后台复查状态可见为 `fbbcdc0`，对账证据 CSV 为 `20ed58e`，首页报告入口修正为 `726c7c2`，会话草稿入参自动化为 `f81aeda`，草稿 inspect 自动化为 `a9fb762`，回执对账截断修正为 `8b32187`，人工判断清空为 `ceb9b7f`，对账用户指南为 `c4e5595`，后台复查状态自动刷新为 `f35e5d6`，视频号/YouTube 身份校准与抖音 no-submit 为 `42233c3`，六平台驱动守卫为 `6041471`，视频号/YouTube 只读复查为 `f73eeae`，六平台复查窗口/歧义为 `8be1410`/`05ee9e5`，M7 应用反馈为 `37eb7d3`，M5 交接冻结为 `225e019`/`66e2694`，M6 逐句事实回查为 `740faba`（`652952f..740faba`），验收见[acceptance.md](acceptance.md) 与[对账指南](receipt-reconciliation.md)。它们是历史锚点，切勿为了匹配本文重置当前分支。先看本地最新提交和未提交改动。

## 本轮交付（2026-12-17 晚 · e310a41）

在 `lwb/packs/auto-publish/` 落地了纯离线的安全发布闭环，并接入发布页、账号页、回执页和工作室：

- **内容身份与确认**：`auto-publish-content.mjs` 计算成片 SHA-256；`auto-publish-plan.mjs` 把内容摘要、浏览器身份、平台实际账号、模式、最终稿、目标时间、锁定稿差异和防重记录绑定到确认 digest。签发确认后任一变化都会重新核对。
- **平台实际账号**：`auto-publish-identity.mjs` 定义 `accounts.identities[platform].expected` 与 `accounts.lastCheck[platform]`，只读 DOM 探测只打开创作后台页面收集候选，不点击/上传/写请求；`identityGate` 按未配置、无记录、换浏览器档案、预期变更、过期、账号不一致、登录失效、读不到等状态阻断。账号页可填预期账号并「核对当前账号」；确认页展示实际账号、检测时间、证据来源。开始每一批前及每个平台启动前再读一次；不一致会记录 `IDENTITY_MISMATCH` 并停在提交前。
- **提交边界与回执**：`auto-publish-runs.mjs` 在提交阶段同步落盘 `possibleSubmission` 与提交时间；中断后待核实不自动重试，提交前中断保留可续跑现场。`auto-publish-receipts.mjs` 把驱动 DONE 分为预演、待核实、已提交未公开、审核中、平台确认的具体排期、已公开、未通过/未找到；目标时间/退出码/本地 scheduled 不再冒充平台证据。商品、课程、合集、原创声明缺失列为附加项，只给补挂入口，不重投整条作品。
- **人工回执**：回执页「更新回执」可标已公开/审核中/平台具体排期/已提交未公开/平台未找到；来源标为人工并保留 `receiptHistory`。`not_found` 必须二次确认 + 说明，之后才解除防重；已公开/已排期回执不能降级。
- **防重与批次**：`auto-publish-ledger.mjs` 优先比较内容 SHA-256 + 平台实际账号。复制成片、换路径、换标题仍会命中；不同账号/不同内容不拦。已验证旧投递要原因 + 显式确认，未核实记录必须先更新回执。`auto-publish-batches.mjs` 保存批准顺序、逐项结束状态和停止请求；失败/停止即阻止后续平台，重启后未开始平台保持未开始，不自动执行。
- **一句话**：`auto-publish-intent.mjs` 支持分平台时间、立即/定时、否定/排除、「其他平台」、别名及一次性「不带货/不挂课/不声明原创」。没有任何时间线索时保留原 Skill 的立即默认并在确认页明示；出现过时间线索但缺日期/时刻/配对不明确时保留待确认。`studio.mjs` 把结果写入任务和 `intake.unresolved`，并在适配后清除一次性商品/课程。
- **普通对话入口（54c745d）**：`auto-publish-tools.mjs` 注册 `auto_publish_list`、`auto_publish_inspect`、`auto_publish_prepare_draft` 三个模型工具，经 `auto-publish-assistant.mjs` 复用同一份回执、身份门、候选选择和工作室交接。只读或创建草稿，没有提交/上传/更新人工回执工具。工作室“发到……”也复用同样的“合法唯一候选/刚才那条/并列让用户选”规则。
- **真实 Host 工具目录（d8cf861）**：宿主网关 `lwbPacks/toolCatalog`（只读 `ctx.tools.definitions()`，返回工具名与截断描述）；`npm run test:integration` 断言三个 auto-publish 工具在真实 Host 全包加载后可见、全部卸载后消失、重载后恢复。没有做真实模型调用，也没有改工具权限。
- **真实会话工具调用（脚本化模型）**：用 DSH 自带 `llm-mock-server`（127.0.0.1:18080）配 `DEEPSEEK_BASE_URL`/`DEEPSEEK_API_KEY=mock-key` 启动隔离 Host，经真实 `session/create`/`session/selectModel`/`session/prompt` 建 3 个普通会话，用 `session/page` 读事件。请求 `tools` 含三个 auto-publish 工具（共 39 个）；`auto_publish_list` 返回 count=1/total=1/tasks=1；`auto_publish_inspect` 返回 status=ok 与 3 条 runs；`auto_publish_prepare_draft` 在空工作室返回 no_video、0 候选、未建草稿；另在带合成已质检成片的 scratch 根里，同一工具成功返回 `draft_ready` 并创建 1 条 B站发布草稿（tasks 3→4、runs 0→0、batch=null，因缺 4:3 封面待人工补齐），没有上传或提交。模型是脚本化 mock，不是真实模型推理；没有验证真实模型选择工具的意愿、理解或措辞。
- **自动化会话验收（0012dcc、f81aeda、a9fb762）**：`npm run test:session` → `lwb/upgrade/session-smoke.mjs`；全新临时根 + 随机端口 mock + 隔离 Host，真实 `session/create`→`selectModel`→`prompt`，断言首请求 35 个工具含三个 auto-publish 工具、`auto_publish_list` 的 tool/call 与 tool/result（全新根 count=0/total=0/tasks=[]）、最终脚本化文本。`f81aeda` 在同一脚本中加载 spoken-video，用 store 建合成已质检成片，重启同端口 mock 调 `auto_publish_prepare_draft`，断言 studio 有 video、`draft_ready`、tasks 0→1、runs=0、batch=null、缺 4:3 封面 blocker；`a9fb762` 再起第三会话调 `auto_publish_inspect({taskId})`，返回 status=ok、task、0 条 runs，tasks/runs 不变。`npm run test:integration` 现在依次跑 Host 验收与该会话验收。
- **对账列表不再静默截断（8b32187）**：UI 渲染全部对账结果（原先前 24 条后静默隐藏）；后端显式 `receiptLimit=300` / `truncated`，超限在汇总注明。测试 305 条→300+truncated，30 条→30 条 full；未做 30+ 条的真实 UI 截图。
- **清空人工判断（ceb9b7f）**：`clearReceiptLinks` + 页面「清空人工判断」+ 确认对话框；只清空 `state/receipt-links.json`，返回 cleared 数量；gateway 与隔离 UI 均验证清空后 confirmed/rejected=0、映射逐字未变、390×844 无溢出。新增用户指南 [receipt-reconciliation.md](receipt-reconciliation.md)。
- **后台复查状态可见（fbbcdc0）**：`recheckSchedulerStatus` RPC 返回 enabled/busy/lastResult/config；账号页开关下显示当前关闭、等待首次、或上次时间/检查数/成功数。隔离 scratch UI 切换开关并保存两轮，RPC enabled 同步 true→false，390×844 无溢出、无 pageerror；测试断言 tick 写入 lastResult。
- **状态自动刷新（f35e5d6）**：开启且页面可见时每 20 秒 `schedulerQuery.reload()`。真实 scratch：预置开启+到期抖音 run，60.9 秒后页面从「等待首次」自动变为「上次 23:33 检查 1 条（成功 1）」，无 pageerror、无手动刷新；取消保存恢复关闭。
- **对账对照 CSV（20ed58e）**：`receiptCrossCheck` 返回 `evidenceCsv`，账号复盘页「下载对账对照 CSV」；13 列含回执/对账状态/复盘内容/人工判断/确认时间，UTF-8 BOM、CSV 引用。隔离 scratch UI 实际下载 2 行 663 bytes，表头/精确+候选行正确、无 pageerror。仍只读，未写映射/统计。
- **首页报告入口（726c7c2）与 390px 巡检**：无报告时首页不再说「P1 接入」，而是指向「报告」并给「去报告」按钮；scratch UI 点击看到「生成首次体检」，390×844 无溢出。巡检账号复盘 4 个主要页与自动发布 2 个主要页，390 宽均无横向溢出、无 pageerror（账号复盘「设置」与全局设置同名，未纳入本次断言）。
- **真实账号只读探测（ed0a128）**：经用户授权，在默认 ego 档案的隔离数据根用应用 `checkIdentity` 实测：抖音、B站、小红书、快手读到当前账号并与预期一致；视频号跳登录页被正确判为 `login_required`；YouTube 本机网络连接被重置且未配置频道地址，返回 `unavailable`。据此校准了真实页面的昵称选择器、B 站只读账号状态 GET 和登录页 `.html` 识别。证据见[验收记录](acceptance.md)，未做任何上传或提交。
- **提交前驱动守卫（637a150）**：`auto-publish-identity-guard.mjs` 在四个已校准平台驱动点击提交/预定前，用同一任务空间新开只读页读回当前账号（B站走只读 nav GET，其余走已校准 DOM），比对批准的身份记录；登录失效、账号键/昵称不一致或读不到都会抛错，停在 `STAGE submit` 之前，因此记录为提交前安全失败，不会变成待核实。干跑覆盖四平台通过与抖音错账号阻断；未做真实上传后的完整提交。
- **B站真实预演（fce6f39）**：经用户单次明确授权，用合成视频在隔离产品根完整走预演：上传、填写标题/分区/标签/简介/封面后，守卫实际执行并输出 `IDENTITY_GUARD {"ok":true,...}`，随后 `NO_SUBMIT` 停在提交前。运行记录 `rehearsed`、`possibleSubmission=false`、批次 `completed`，没有 `submit` 阶段、没有公开作品或费用，耗时约 47 秒。这验证了真实上传后守卫路径；其他三平台和其它提交路径仍需验证。
- **B站只读延迟复查（0b87f07）**：`auto-publish-recheck.mjs` + `recheckReceipt` + 驱动 `verifyOnly` + 回执页「重新查平台」。只读打开 B站内容管理页；卡片现在同时提取 BV 号、链接和 `.pubdate.is-success`（无显式状态标签时）为“已发布”，提交窗口按原 run 而非编辑后的任务标题计算。真实列表只读校准和隔离 scratch 的 UI 点击均通过：待核实回执升级为已公开，`lastVerify.ok=true`，不新建 run、不上传、不提交。
- **抖音只读复查（30f0595）**：抖音作品管理卡片没有稳定作品 ID；`verifyManaged` 用原运行的标题 + 提交窗口匹配 `article.creator-work-card`，把卡片文本交给现有抖音回执分类器。真实只读校准命中 12 月 14 日的真实卡片；隔离 scratch 的 `recheckReceipt` 实测把 `unverified` 升级为 `submitted`（`lastVerify.ok=true`，不新建 run）。抖音列表没有可读的稳定公开状态文本，所以只确认“列表已有这张卡片”，**不是已公开证据**；卡片未命中/窗口外/多张同名仍待核实。小红书、视频号仍走人工「去平台核实 / 更新回执」。
- **快手只读复查（a76eca4）**：快手作品管理卡片明确给出 `status` 与 `date`；`verifyManaged` 仍按原运行标题+提交窗口匹配 `.video-item`，把 `{status,date,total}` 交给既有快手分类器。真实只读校准：已发布卡片（12 月 16 日）读为 `published`，定时卡片（12 月 22 日 19:45）读为 `scheduled` 并拿到平台排期时间，未提交的合成标题未命中。隔离 scratch 的 `recheckReceipt` 实测 `unverified → published`、`lastVerify.ok=true`、运行数不变，约 8.8 秒。小红书、视频号仍走人工「去平台核实 / 更新回执」。
- **小红书只读复查（e784cdc）**：`data-impression.noteTarget.value.noteId` 作为稳定 NOTE ID；初始 `verifyManage`/`result` 保存 noteId 为 `workId`。`verifyManaged` 优先按已保存 noteId 匹配，旧运行则按标题+窗口，并只读切换「已发布/审核中/未通过」筛选确认状态页。真实只读校准：标题+窗口与 noteId 两条匹配路径都读到 `tabStatus=已发布` 并分类为 `published`；未提交的合成标题未命中。隔离 scratch 的 `recheckReceipt` 实测 `unverified → published`，`matchedBy=workId`，workId 保留，运行数不变，约 10.6 秒。视频号仍走人工「去平台核实 / 更新回执」。
- **任务页批量复查（bc33689）**：任务页「这次发布」标题旁显示「复查待核实（N）」，调网关 `recheckPending`：仅选可复查的运行，每次最多 8 条，串行调用只读复查，单条失败不阻断其余；同一 run 的并发复查被 in-flight 锁拒绝。隔离 scratch 的 UI 实测（种子 B站运行）点按钮后回执 `unverified → published`、`lastVerify.ok=true`、运行数不变、按钮消失；390×844 无横向溢出。仍只读，不上传、不提交。
- **回执台账索引（45388b7）**：`auto-publish-review-index.mjs` + `receiptWorkIndex` RPC；输出 `lwb.receipt-work-index/1`，只含 published/scheduled/reviewing/submitted，带 workId/url/账号/内容摘要/上次复查/readyForReview 等；任务页有「导出回执台账」下载按钮；普通对话摘要也补了 workId/lastVerify。隔离 scratch UI 导出 1 条且 ready=1、missing=0。这是 M7 的对账线索；后续 `5831d70` 起已接到账号复盘首页对账（见下）。
- **只读回执对账（5831d70）**：账号复盘 `account-review-receipts.mjs` + `receiptCrossCheck` RPC + 首页「发布回执对账」卡片。只按平台作品 ID 精确匹配 `内容映射.csv`；没有 ID 时以标题相似度（去话题/标点）+30 天时间窗口返回最多 3 个候选，必须人工确认；B站→bili、抖音→douyin，其他平台 unsupported。输出 `lwb.receipt-review-crosscheck/1`。隔离 scratch 的 RPC 与真实 UI 均得到 `回执 2 条：精确 1 · 候选 1`；无 pageerror、390×844 无横向溢出。当时仍只读、无确认界面；后续 `212e552`/`61f5a1e`/`65b7255` 补上确认/排除/导入，`8964384` 补上切片与多候选提示；仍无统计回写。
- **人工确认候选（212e552）**：`confirmReceiptLink` / 首页「确认 <内容ID>」与「撤销确认」；只写账号复盘 `state/receipt-links.json`（0600），不会改 `内容映射.csv` 或报告；候选仍标 candidate（另有 `humanConfirmed` / `confirmedContentId`），不升级为 exact。隔离 scratch UI 实测确认后 `已确认 1`、`confirmed=1, exact=1`、映射文件逐字不变、状态文件写入 1 条；撤销后恢复 0；390×844 无溢出。确认尚未接入统计或映射写回。
- **候选排除与判断导出（61f5a1e）**：候选行可「都不对，排除」，记录 `decision:"rejected"`；`counts.rejected`/`humanRejected` 返回，可撤销。有判断时「下载人工判断」导出 `lwb.receipt-review-decisions/1`（runId/平台/标题/decision/contentId/候选/decidedAt）。隔离 scratch UI 实测排除后 `已排除 1`、`rejected=1, confirmed=0`、映射未变、状态文件 decision=rejected；撤销恢复 0；390×844 正常。当时导出仍只是 JSON 文件；`65b7255` 已补导入，但还没有自动应用路径。
- **后台只读复查（539ff68）**：默认 `prefs.autoRecheck=false`，在账号页勾选并保存才开启；第一次约 45 秒、之后约 5 分钟 tick 一次，最多 2 条，串行调用同一只读复查；发布中/已有复查在跑时跳过；`scheduled` 需过平台目标时间 2 分钟。隔离 scratch 实测开启后约 46.6 秒自动写到期的抖音回执 `lastVerify`（ok=true，state=submitted），运行数不变、未新建 run；取消勾选并保存后偏好为 false。后台只在工作台运行且开关开启时工作，无通知推送。
- **切片与多候选提示（8964384）**：`parseMappingCsv` 的 `切片` 字段进入精确结果和候选；首页显示「· 切片」、确认按钮标「（切片）」；前两条候选相似度差 <0.05 时标 `candidateAmbiguous=true` 并显示「多个候选（请人工选择）」。隔离 scratch 的 2 条同标题切片映射下，UI 显示多候选提示、2 个确认按钮（其一标切片）和排除；390×844 无溢出、无 pageerror。只展示已有映射信息并防止默选，没有构建新的跨平台/一对多映射，仍不自动应用人工判断。
- **人工判断导入（65b7255）**：账号复盘首页「导入人工判断」读取 `lwb.receipt-review-decisions/1` JSON；`importReceiptDecisions` 按当前 `内容映射.csv` 校验 platform/contentId，有效 confirmed/rejected 合并到 `state/receipt-links.json`，无效条目跳过并报告；映射仍逐字不变。gateway 测试 1 条确认+1 条排除+1 条无效→imported 2/skipped 1；隔离 scratch UI 导入 1 条确认后显示「已导入人工判断：1 条」「人工已确认」「已确认 1」，390×844 无溢出。导入只恢复状态，未应用到映射/统计。

**仍未验证**：M3 交接恢复通过单测与真实 Studio→review-film 点击验证；M6 AI 语义选镜既有 fake 模型测试，也已用真实 LWB 场景模型生成过 2 镜建议（未采用，采用/忽略按钮未点击）；视频号 / YouTube 在本轮窗口/歧义加固后登录态失效（00:56 后回到登录页），新窗口逻辑只有单测/静态验证，需重新登录后复验；此前 00:14 的合成 receipt 端到端结果属于旧逻辑。真实提交与换号阻断、提交后全链路、六平台生产投递未验证（按用户要求不真实发布）。M7 的「应用已确认回执」通过 54 项 account-review 测试，但没有真实发布回执、未走浏览器 UI 点击、报告/统计未消费反馈。M5 交接冻结/派生封面通过 251 项 auto-publish 与 5 项 dsh-bundle 测试，未真机 UI 重走；M6 逐句事实回查通过 80 项 review-film 测试，未接 LLM。M3（成本授权、长期偏好分层、跨包事务恢复）、M6（语义选镜、自动录屏、全长复验）、M8（Windows/Intel、旧库迁移、正式发行）仍未完成；overview/bili 高级报告在首次单快照数据下报错。没有真实公开投稿或扣费。

## 打开正确的目录

本机 Codex 的“打开项目”选择 **已有 worktree**，在此开新对话，使用本地模式。macOS 可按 Command + Shift + G 粘贴目录。

```text
~/.codex/worktrees/lwb-2.0/dsh-laofu-workbench
```

如果仍在原来的 `lwbProjects` 父目录，运行 `git -C dsh-laofu-workbench worktree list`，找标记为 `[feat/lwb-2.0]` 的行。路径变化时以 Git 输出为准。打开对应目录后可直接发送以下内容。

> 阅读根目录 AGENTS.md 和 docs/product/HANDOVER.md，核对实际进度，接着推进 LWB 2.0。沿用现有升级分支和隔离数据。先完成可以自行验证的工作，只在确实需要业务判断或授权时找我。

新会话无需掌握旧聊天记录。在正确目录执行下列只读检查。

```sh
git rev-parse --show-toplevel
git status -sb
git worktree list
git log -10 --first-parent --oneline
git log --oneline 1ec496f..HEAD
git diff --stat
git diff --cached --stat
```

- 首轮分支来自 `main@414210f`。已合入 `feat/auto-publish@65ea248`、`feat/account-review@f0d624f`、`feat/review-film@7cb06df`。三条来源分支和 main 均保留。后续若来源有新提交，先看差异，不能按旧计划再合一遍。
- 现有预览为本机 `community` 版 `0.1.9-test.20261217`，构建 ID 为 `0be41611887473a65a3c6f4f`。2.0 是开发代号。本机提交、集成分支、已打包应用和对外发布是四种不同状态。首轮没有合回 main、推送或正式发行。
- [产品愿景](PRODUCT_VISION.md) 解释为什么这样做。[使用指南](using-studio.md) 面向试用者。[架构](architecture.md) 给出长期边界。[台账](status.md) 记录里程碑。[验收](acceptance.md) 区分实测与模拟。各包的早期 [发布](../plans/2026-12-17-auto-publish-pack.md)、[复盘](../plans/2026-12-17-account-review-pack.md)、[制片](../plans/2026-12-17-review-film-pack.md) 方案保留了设计过程，部分功能已经变更。

## 安全发布回归清单（e310a41 已覆盖）

用户上一阶段最关心“比原 Skill 更省事吗”。两个起手场景已落地为回归基准：新用户把已有视频发到两个平台；熟练用户说“把刚做好的视频发到抖音和 B 站，抖音立即，B 站明晚 19:45，这次不带货”。结果在确认页一次看清，时间线索不明确时不静默改成立即。

- 身份：`test/identity.test.mjs`、`test/gateway-safety.test.mjs` 的切号前置复核；确认页与发布列表显示实际账号、核实时间和来源；账号页可填写预期并只读核对。
- 防重：`test/ledger.test.mjs`、`test/gateway-safety.test.mjs`；内容 SHA-256 + 平台实际账号，跨任务/换路径/换标题命中，不同账号与不同内容不拦，未核实须先更新回执，验证过的投递需原因和显式重发确认。
- 边界与重启：`test/run-boundary.test.mjs`、`test/batches.test.mjs`；提交阶段同步落盘，待核实恢复，提交前安全中断保留现场，批次失败停后续平台，重启不自动执行未开始平台。
- 回执与附加项：`test/receipts.test.mjs`；目标时间/退出码/本地排期不算平台证据；预演、待核实、已提交未公开、审核中、平台确认排期、已公开、未找到分开；商品/课程/合集/原创仅列为附加项；人工回执保留来源与历史，已公开/已排期不可降级。
- 锁定稿与文件变化：`test/studio-release.test.mjs`、`test/gateway-safety.test.mjs`；重新适配未锁定稿并列差异，开始前必须逐项确认保留锁定稿；文件/时间/账号变化在相应平台启动前再检查。
- 一句话：`test/intent.test.mjs`、`test/studio-release.test.mjs`；分平台时间、排除/其他平台、别名、一次性否定；没有时间线索时沿用立即默认；有线索但缺日期/时刻/配对时保持待确认。

## 下一轮的第一份工作（真实平台验证与统一入口）

1. **只读账号探测（六平台已补齐）**：`ed0a128` 已验证抖音、B站、小红书、快手；2026-12-17 23:50 校准视频号 `.account-info` 与 YouTube `#entity-label-container` 后，两平台也 `verified`（YouTube 稳定 ID 来自 `/channel/UC…`）。真实昵称/账号 ID/频道 ID 只留在本机日志，不写文档。驱动内提交前守卫已扩到六平台并通过真实只读干跑 `6041471`；视频号/YouTube 的合成 receipt 端到端复查已通过；下一步真实提交后的平台回执全链路。
2. **提交前守卫与预演**：`637a150` 的守卫已覆盖四平台；2026-12-17 23:52 在用户“只预演、不发布”的授权下，抖音（新增 no-submit 分支 `42233c3`）、小红书、快手各做一次真实预演：上传+填表后 `IDENTITY_GUARD ok:true`，`rehearsed`、`possibleSubmission=false`，均未点发布。视频号/YouTube 的驱动内守卫已扩入并通过真实只读干跑；仍需任何平台真实提交时换号的线上阻断（需另行授权真实提交）。
3. **延迟回执只读复查的扩展**：B站/抖音/快手/小红书已接入按需、批量与默认关闭的后台可选复查。视频号/YouTube 已接入 `RECHECK_PLATFORMS` 与真实页面 `verifyOnly`，并用合成待核实 receipt 通过真实 `recheckReceipt` 端到端（未走浏览器 UI 点击）。保留 `not_found`/`rejected` 人工决定不被覆盖。真实提交后的全链路与线上账号阻断仍需用户授权后验证。
4. **统一对话/动作入口**：`54c745d` 已注册三个只读/准备工具；`d8cf861` 确认工具目录注册/卸载/重载；3 个脚本化会话自动化验证 list / prepare_draft 成功建未提交草稿 / inspect。2026-12-17 23:55 真实 DeepSeek 会话在自然提示下自行调用 `auto_publish_list` 与 `auto_publish_inspect` 并作只读总结；真实 `studioSuggest` 返回 3 条结构化选题。多轮、全部场景与费用未统计；仍不要给模型直接提交、确认账号或把 unverified 改 not_found 的能力。
5. **回执接账号复盘（M7，进行中）**：`45388b7` 在发布侧导出 `lwb.receipt-work-index/1`；`5831d70` 在账号复盘首页加只读「发布回执对账」；`212e552`/`61f5a1e`/`65b7255` 让候选可人工确认/撤销/排除、下载并导入 `lwb.receipt-review-decisions/1`，但判断只写账号复盘自己的 `state/receipt-links.json`，不写 `内容映射.csv`、不进统计。下一步做判断的应用到映射与统计、更完整的一对多、真实项目验证；保持未确认前绝不自动改映射或旧报告。真实账号复盘项目尚未拿来跑这份对账，当前只是在隔离 scratch 的 3 行映射上验证。

### 当前实现中仍容易高估的部分

- 六平台账号读回均已用真实默认档案只读验证并校准（视频号读 `.account-info`，YouTube 读 `#entity-label-container` + `/channel/UC…`）；页面结构变化时可能返回 `unavailable`，读不到会阻断。B站账号状态用了同源只读接口，其余是 DOM 启发式；登录失效也不是平台接口级保证。
- 每平台 `engine.start` 前会复核账号；六个驱动均有提交前最后守卫（B站合成预演，抖音/小红书/快手 2026-12-17 23:52 真实预演，视频号/YouTube 真实只读干跑，全部通过）；视频号/YouTube 已接入 `verifyOnly`（已真实读卡）；没有任何平台在真实提交时验证“最后时刻账号被换走”的线上阻断。
- 回执的 `submitted`/`scheduled` 等分类仍取决于驱动 DONE 的字段和列表文字。B站/抖音/快手/小红书有按需只读复查（人工点「重新查平台」以及默认关闭的约 5 分钟后台复查），视频号/YouTube 仍靠人工更新；只验证了读已有卡片与一次种子运行后台 tick 的真实路径，没有验证刚提交后的全链路或所有状态变化。抖音只能确认列表卡片出现，`submitted` 标签不代表平台确认未公开；小红书只验证了已发布筛选，没有验证审核中/定时等真实切换。`succeeded` 只表示本次平台回读/人工回执确认公开，不代表平台长期状态或过审后永远有效。
- 防重对旧记录缺内容摘要或平台身份的情况是保守阻断；用户需先核实。旧数据没有自动回填内容摘要。人工 `not_found` 是重试放行依据，必须二次确认+说明，不能被自动化替代。
- 批次顺序和停止状态已持久化，但重启后不会自动继续剩余队列；重新开始是新的确认。`recoverSpace` 仍只承诺抖音、YouTube 的最新同指纹安全现场；其他平台不能承诺从原上传进度继续。
- 一句话解析支持常见中文时间/平台/否定，但不覆盖所有周计划、跨周规则和平台特有排期；复杂排期仍需在发布页设置。没有时间线索走立即默认是确认页明示的约定，出现时间线索但不确定时必须待确认。
- 发布稿编辑仍需注意默认值、显式清空、已有专稿和锁定状态。历史两期素材回放的既有字数阻塞未重测。用户选择的既有发布配置不自动包含本次原创、商业或可见性授权；YouTube 仍默认按非儿童内容处理。

## 当前产品怎样串起来

| 入口 | 已实现 | 继续开发时应注意 |
|---|---|---|
| [工作室页面](../../lwb/dsh-bundle/client.js) 的 `StudioHome` | 快捷词、灵感、偏好、计划、真实交接关系归组、按状态筛选和跳转 | 目前是同一首页的多个视图。普通 DSH 对话尚不能直接委托全部场景。创作日期只进清单 |
| [宿主服务](../../lwb/dsh-bundle/pack-services.mjs) 与 [网关](../../lwb/dsh-bundle/pack-gateway.mjs) | 包通过 `scope.studio` 注册，`lwbPacks/studio`、`studioChange`、`studioSuggest` 提供入口 | 挂载时注册，卸载释放。保留来源与接收方各自的 `scope.request` 检查，不直接跨包读私有目录 |
| [工作室记录](../../lwb/dsh-bundle/studio.mjs) | `<产品根>/studio/index.json` 存 `profile`、`briefs`、`links`、`revision`。按版本检查，串行原子写入 | 来源导出后调用目标接收，再写链接。有“目标创建成功、索引未写完”的中断窗口。旧链接指向已删除目标时也要能恢复 |
| [AI 策划](../../lwb/dsh-bundle/studio-assistant.mjs) | 口播或制片提供无工具的场景会话。生成 1–7 条计划或建议候选动作，用户接受后保存 | 默认发送本次文字、偏好和日期。勾选后从最近 12 项生成可用动作摘要。真实模型已有一条普通会话（自主调用 list+inspect）与一条 studioSuggest 验证；多轮/全部场景/费用未统计。禁止把模型输出的任意 ID 作为执行依据 |
| [包契约](../12-capability-packs.md) 和 [运行数据](../31-runtime-data-layout.md) | 包专属工作区、任务跟踪、模型、服务、调度等 | 卸载保留数据。清空、解除工作区、旧库迁移是另外的操作。独立工作区不等于第三方安全沙箱 |

### 交接速查

| 源 | 目标 | 交付精度 |
|---|---|---|
| 工作室灵感、[复盘缺口](../../lwb/packs/account-review/studio.mjs) | [口播 write](../../lwb/packs/spoken-video/studio.mjs) | 创建项目、信号和待写稿选题。复盘携带平台、快照日期、缺口和证据文本。没有自动写成成稿 |
| 灵感、[已结束的实验](../../lwb/packs/model-review/studio.mjs) | [制片 produce](../../lwb/packs/review-film/studio.mjs) | 创建制片项目及事实表。新测评记录首次结束的统计，累计数据单列。已有记录不回填虚构首轮。产物路径清单不等于真实演示录屏 |
| 过检口播视频、已验收且版本一致的制片、[竞技导出视频](../../lwb/packs/ai-arena/studio.mjs) | [发布 prepare](../../lwb/packs/auto-publish/studio.mjs) | 生成可编辑发布草稿。转交视频路径和可用资料，制片会回查成片摘要。口播竖版 9:16 不能直接冒充 3:4，缺少的画幅需补 |
| [鱼池](../../lwb/packs/yuchi/index.mjs) | 工作室进度 | 仅汇总有任务运行的角色数。不要把私人对话和记忆放入全局策划 |
| 平台发布回执 | 账号复盘 | **尚未打通**。现有复盘仍有独立的 [历史匹配器](../../lwb/packs/account-review/engine/template/scripts/契约/matcher.py)。优先补平台作品 ID 和成片、切片关系 |

## 后续路线和完成条件

以下顺序可根据当前风险调整。每批工作至少交付一条可以复现的用户旅程。不要先搭完整抽象层才开始验证。

| 优先工作 | 交付检查 |
|---|---|
| M4 安全发布 | 按上述场景先模拟，具备授权后逐个平台核实。发错账号、误报成功、未授权公开和重复投递均阻断稳定发布 |
| M3 协调与记忆 | 统一对话与 UI 使用相同受控业务动作。消除交接中断导致的重复。系列、平台、单次偏好可查看和撤销。“这次不挂课”不改长期设置 |
| M5 日常口播 | 从选题到过检成片、准备分发，无需用户找路径和重复填写。改稿标明受影响的字幕、声音和版本。测试新手没有历史目录的情形 |
| M6 测评制片 | 真实长片检验。先固定统计范围、价格和证据，再生成口播与分镜。缺失镜头要求补充。核实配音、局部修改成本、成片可读性与数字一致性 |
| M7 复盘反馈 | 实际回执对应平台作品。验证跨平台一对多、缺数据、样本不足和不同观察时间，区分实测与建议。从一条有出处的建议继续生产 |
| M2、M8 整体体验与发行 | 首用、历史、计划、异常、窄屏、可访问性和专业工具回归。旧库只读清点、备份、模拟迁移、核对、回滚。macOS 各架构和 Windows 分别出具结果，发行另行处理 |

历史原料按需在作者本机只读查阅，路径相对 `~/Documents/03_自媒体/`。其他用户和自动化测试不依赖这些目录。

- `自动发布/.workbuddy/skills/multi-platform-publish/` 保存原始规则、平台参考和驱动。`自动发布/.workbuddy/memory/` 记录真实事故。区分历史个人设置和平台约束。
- `抖音账号复盘/` 的 README、契约与报告解释了数据口径。已有的对标榜单和题材词表不能当作所有账号的默认结论。
- `01-大模型评测/00-视频制作系统/` 和同级公共素材库记录制片约定。历史 EP14 有 7 章、124 句、96 镜、约 450 MB。首轮与整场统计曾不一致。回放用副本，不能把旧全片目录当成新版工程直接重建。上一轮的 124 镜是合成结构测试，不能冒充对原片的验收。

## 隔离运行与验证

### 已有检出

根项目要求 Node 24.9.0 及以上。首轮实际用 24.22.3，DSH 固定为 [UPSTREAM.lock.json](../../lwb/UPSTREAM.lock.json) 声明的版本。先检查本地依赖，已就绪时不必重新安装。新检出按 [快速开始](../quickstart.md) 准备，SDK 和包依赖可用 `npm run prepare:packs` 补齐。

以下命令在升级 worktree 根执行。只跑需要的部分。Web 数据根与主产品、桌面预览分开。

```sh
if [ -x "$HOME/.nvm/versions/node/v24.22.3/bin/node" ]; then
  export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"
fi
node -v
npm -v
git -C vendor/deepseek-harness status --short
(
  unset DSH_HOME DSH_PROFILE DSH_PROFILE_DIR ELECTRON_RUN_AS_NODE LWB_DSH_HOME LWB_PROFILE_DIR LWB_PACK_STATE_DIR LWB_PACK_REGISTRY
  unset LWB_PACK_RUNTIME_DIR LWB_PACKS_DIR LWB_UPDATE_STATE_DIR LWB_COMMERCIAL_PACK_DIR
  export LWB_PRODUCT_HOME="$PWD/lwb/local/verification/studio"
  npm run dev -- --port 4286 --no-open
)
```

端口已用时选择空闲端口，不停止他人的进程。开发服务器输出的完整地址含本机访问令牌，只在本机打开。不要提交日志或把完整地址贴进对话。启用口播包可能访问公开信号源；账号页的「核对当前账号」会只读探测本机 ego。隔离数据根不会自动隔离真实平台登录态，也不会在真实平台发帖。

### 本机桌面预览

仅适用于已生成本机应用的 Apple Silicon 检出。在仓库根运行 `./scripts/工作室预览.command`，使用 `~/Library/Application Support/LaoFuWorkbench-Studio-Preview`。不要直接双击 .tooling 里的原始应用来做隔离测试，它默认使用常规产品根。启动器运行的是上次构建，不会自动同步源码。源码变更优先用隔离 Web 验证。

首次预览依赖本机 Chrome，未预装 Remotion 下载版浏览器。桌面构建时遇到 Electron 网络中断，曾用已通过依赖自带校验表核验的同版本本机缓存恢复。不要禁用校验，也不要将临时缓存、测试目录或上次的本地服务作为生产依赖。

### 从小到大验证

```sh
node --test lwb/dsh-bundle/test/studio.test.mjs lwb/packs/auto-publish/test/studio-release.test.mjs
node --test lwb/packs/auto-publish/test/*.test.mjs
node --test lwb/packs/review-film/test/draft.test.mjs lwb/packs/review-film/test/runs.test.mjs
```

```sh
LWB_REMOTION_BROWSER_EXECUTABLE='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm test
npm run test:integration
npm run package:plan
npm run package:plan -- --edition commercial
npm run package:desktop:dir -- --unsigned --check
```

在其他环境指定实际可用的浏览器位置。完整测试、真实 Host、浏览器交互、桌面构建、平台实发和真实模型是不同证据。桌面环境检查不会生成安装包。需要实际重建时参见[桌面说明](../37-desktop-parity.md)，本机目录构建指令为 `npm run package:desktop:dir -- --unsigned`。未签名测试版不等于公证发行包。

**首轮证据**　历史日志显示 433 项宿主与相关测试、1,235 项包测试均通过，零跳过。七包加载、卸载、重载及重启恢复通过。模拟策划和短片技术质检通过。没有真实付费模型验证、六平台投递验收、整期长片复现、完整旧库迁移或跨系统发行。详见[验收记录](acceptance.md)。本机 .tooling 下日志、截图和应用不随 Git 迁移。

**安全发布证据（e310a41、54c745d、02d35ac、ed0a128、637a150、fce6f39、0b87f07、30f0595、a76eca4、e784cdc、bc33689、45388b7、5831d70、212e552、61f5a1e、539ff68、65b7255、d8cf861、8964384、0012dcc、fbbcdc0、20ed58e、726c7c2、f81aeda、a9fb762、8b32187、ceb9b7f、f35e5d6、42233c3、6041471、f73eeae）**　`npm test` 的 433 项宿主/桌面测试和 1,406 项包测试共 1,839 项通过、零跳过，`npm run test:integration` 通过（含真实 Host 工具目录的加载/卸载/重载断言与真实会话脚本化模型验收 `npm run test:session`）；2026-12-17 23:50 六平台只读账号探测全部 `verified`，23:52 抖音/小红书/快手真实预演均 `rehearsed`/guard ok/未发布，23:55 真实 DeepSeek 会话与 studioSuggest 通过；`auto-publish` 单独 241 项通过，其中普通对话只读/准备工具 5 项、提交前驱动守卫 4 项、延迟回执只读复查 12 项、回执台账索引 4 项、后台只读复查 3 项；`account-review` 50 项，其中回执对账 10 项。Chrome 隔离 Web 烟测在 1380×880 和 390×844 走通账号页 → 发布列表 → 确认页 → 回执/更新回执，以及账号复盘首页回执对账、人工确认、排除与撤销，页面无运行时错误、窄屏无横向溢出。真实账号只读探测（六平台）、驱动守卫干跑、B站合成预演、抖音/小红书/快手真实预演（`rehearsed`、`possibleSubmission=false`、未发布）、真实 DeepSeek 普通会话与 studioSuggest、B站/抖音/快手/小红书只读复查、任务页批量复查、台账导出、只读回执对账与人工判断见[验收记录](acceptance.md)；没有真实公开投稿或扣费记录。

## 什么情况才需要主理人介入

- 设计、工程选型、测试、修复、文档、隔离验证按现有任务自行推进。最初设想的设计评审、原型体验、发布试用、长片质量和发行体验是反馈机会，不是五道强制停工审批。
- 素材或账号存在多个可能且无法唯一定位，观点、证据或版权需要创作者作决定时，给有限候选和具体影响。先完成其余不依赖答案的工作。
- 缺少真实登录或双重验证、将产生未授权费用、将向外部平台实际上传或发布、会不可逆覆盖或删除数据时，核实已有授权，只询问缺失部分。明确指出对象、后果与本次范围。不要索取密码、令牌或 Cookie。
- 没有真实实测条件时如实列出限制。不要为拿到通过结果放松业务质检或将测试替身写成真机结果。

## 下一次交接如何维护

首轮代码入口可用 `git log --first-parent --oneline main..HEAD` 追溯。后续交接复用本页，更新顶部“下一步”和历史锚点，在 [status.md](status.md) 更新里程碑，在 [acceptance.md](acceptance.md) 补证据。变更使用方式时同步 [using-studio.md](using-studio.md)。产品方向实质变化时再改愿景并解释原因。

每次收尾至少记录工作分支、代码锚点、已完成的用户动作、验证环境与结果、未验证项、风险、下一条可执行用例、是否需要外部授权。若有未提交工作，写清哪些是他人的、哪些可继续。单独的文档提交无需为了把自己的哈希写进文档而再次提交。

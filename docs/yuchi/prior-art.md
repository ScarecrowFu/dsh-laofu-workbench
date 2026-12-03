# 鱼池 · 社区复用调研（开工前）

目的：**凡是别人已经跑通的，就不要自己发明。** 只自研两样东西——养成数值模型、以及它和 DSH 会话的接线。

本次调研已经直接改变了两处设计（人设卡格式、心跳职责），并把一处原计划自研的工作整段删掉（上下文压缩）。

## 1. 直接采用：Character Card V3 作为人设卡格式

SillyTavern 生态的 `chara_card_v3` 是目前事实标准，且**天然带资产容器**，正好覆盖我们要的"人设 + 立绘 + 音色"。

| 我们要的 | V3 里现成的位置 |
|---|---|
| 名字 / 称呼 | `data.name` / `data.nickname` |
| 人设正文 | `data.description` / `data.personality` |
| 开场白 | `data.first_mes` / `data.alternate_greetings[]` |
| 说话风格样例 | `data.mes_example` |
| 硬约束（禁止事项） | `data.system_prompt` / `data.post_history_instructions` |
| 立绘 + 表情 | `assets/emotion/images/`，按表情命名 |
| 参考音色 | `assets/audio/` |
| 鱼池私有字段 | `data.extensions`（规范要求原样透传，不会被别的工具抹掉） |

容器两种：PNG（JSON 塞在 `chara` / `ccv3` 文本块里，base64）和 CHARX（ZIP：根 `card.json` + 分类型资产目录，卡内用 `embeded://` 引用）。

**采用后的收益：**

1. 用户能**导入全网现成角色卡**，不必我们做编辑器；
2. 我们的卡也能被 SillyTavern 读，不锁死生态；
3. 立绘表情、参考音色、人设文案**同一份文件**，P2/P3 不需要另外设计资产格式。

**代价与约束：**

- 只在 `extensions` 里写鱼池字段，**不改 `data` 既有语义**，否则用户导出后别处读会串味；
- V3 明确要求"忽略不认识的字段"而不是报错，我们实现导入时也照这个来，别做严格校验、别丢未知字段。

## 2. 情绪词表：不是单向映射，是**三向共用一张表**

社区里情绪是一条线索驱动三处输出，我们照抄这个结构：

```
LLM 输出里的情绪线索
        │
   emotion key（内部枚举，约 12 个）
   ├── TTS 情绪标签      → 百炼 23 控制类之一（已实测）
   ├── 立绘表情图        → assets/emotion/images/<key>.webp
   └── 语气参数          → instruction / rate / pitch
```

参考实现里 **open-llm-vtuber 是"从模型回复里抽情绪 → 驱动 Live2D 表情"**，AIRI 同理。它们都**不额外调一次情绪分类模型**——省掉一次 LLM 调用。

对我们的直接结论：TTS 标签不必单独生成，让模型在回复里自带（`[sad]…`），`emotion.mjs` 只做白名单校验 + 三向翻译。**P3 做立绘时，表情图文件名直接用同一套 key，不改代码。**

注意词表数量本身对不齐：百炼 23 控制 + 7 副语言 = 30，常见表情 sprite 是 28 个。**内部枚举只保留 12 个，两头都做映射**，不要试图一一对应。

## 3. 记忆：Letta 三层范式，降级实现

Letta（原 MemGPT）是目前最完整的开源记忆架构，三层 + 空闲期整理：

| Letta 层 | 语义 | 鱼池 P1 对应 |
|---|---|---|
| Core memory | 常驻上下文、可自编辑的块 | `MEMORY.md`（钉进 `system`） |
| Recall memory | 全量历史，按需检索 | **DSH 会话日志，现成，不用做** |
| Archival memory | 长期向量库 | **P1 不做**，用按天日记 + 关键词注入替代 |
| Sleep-time compute | 空闲期整理记忆 | **心跳**（见下节） |

**关键修正：心跳不再只是"主动找人说话"。** Letta 的 sleep-time compute 说明空闲回合的第一用途是**整理记忆**——合并日记、改写膨胀的 `MEMORY.md`、把当天结论沉淀进去。我们把心跳做成两件事，按需触发：

- 有事 → 开口（原设计）
- 无事 → 整理记忆 + 记一句 `memory/YYYY-MM-DD.md`，然后回 `HEARTBEAT_OK`（OpenClaw 惯例，静默）

这比"每次心跳都试图找话说"省 token 也更像活人——人不是每 30 分钟都要讲话。

### 从 Letta 的失败模式抄来的三条硬约束

社区总结的四种典型坏结果，前三条我们必须写死进 `memory.mjs`：

1. **空记忆块**：跑了几周一条没记 → 心跳里必须显式要求"今天有没有值得记的一句"，没有就写"无特别";（保留空转痕迹，便于排查）
2. **记忆块膨胀**：什么都往里塞 → `MEMORY.md` 设硬上限（建议 120 行 / 4KB），超了就要求合并而不是追加
3. **归档变垃圾抽屉**：日记只塞不整理 → 每日日记只追加，但**每 7 天合并一次**进 `MEMORY.md` 并删除明细

第 4 条（检索措辞不一致）在有向量库时才致命，P1 不适用。

## 4. 上下文压缩：不重造，DSH 已经装好了

`pack-services.mjs` 的 `restrictedPreset()` 给 `tools: 'none'` 的包会话注册了 `lwb-pack-no-tools` preset，其中 `isolate: { compaction: true }` 并挂载 `@deepseek-ai/dsh-compaction-basic`。

**也就是说压缩已经在跑，我们一行都不用写。** 鱼池只需要做两件事：

1. 压缩**前**把该记的记下来（`flush`）；
2. 判断"什么时候该 flush"。

触发条件也现成——投影 `contextPressure` 直接给占用比例：

```js
const { values } = await sessions.projections(sessionId, ['contextPressure'])
const ratio = values.contextPressure.projectedTokens / values.contextPressure.contextWindow
```

注意源码注释明说这是"面向展示的参考值，不是计费或门禁的精确输入"——所以当**软阈值**用（到 60% 就 flush 一次），不要用它做硬性截断。

## 5. 反面教材：这两件事社区都卡住了

- **AIRI 的记忆系统至今是 WIP**（DuckDB WASM 可用，Memory Alaya 未完成），是整份能力盘点里唯一"部分完成"的核心模块；
- **open-llm-vtuber 的长期记忆"正在重构中"**。

两个最活跃的同类项目都在记忆上延期。结论：**P1 绝不碰向量库 / 图数据库**，先把"日记追加 + 定期合并 + 常驻摘要"这条最笨的路线跑通。用户能感到"她记得上次的事"，靠的是常驻摘要写得好，不是检索做得好。

## 6. 抄 / 不抄 / 自研

| 环节 | 决定 | 依据 |
|---|---|---|
| 人设卡格式 | **抄** V3 规范 | 生态标准，带资产容器，可导入导出 |
| 立绘表情 | **抄** 按情绪命名的 sprite 目录约定 | 与 V3 `assets/emotion` 对齐 |
| 记忆分层 | **抄** Letta 三层（降级） | 只实现 core + recall，跳过 archival |
| 记忆整理的失败模式 | **抄** 三条硬约束 | 现成经验，避免踩同样的坑 |
| 空闲期用途 | **抄** sleep-time compute 的思路 | 改成心跳的第二职责 |
| 情绪驱动表情 | **抄** 抽取式（不额外调模型） | open-llm-vtuber / AIRI 同法 |
| 上下文压缩 | **不写**，用 DSH 自带 | `lwb-pack-no-tools` 已含 compaction-basic |
| 长会话 / 人设注入 | **不写**，用 `scope.sessions` | 官方接缝，见 P1 清单第 0 节 |
| 向量记忆 / RAG | **不做**（P1） | 两个头部同类项目都在这延期 |
| 关系阶段数值模型 | **自研** | 没有现成可用的；三信号 + 木桶门禁是我们的产品差异 |
| 鱼的会话接线 | **自研** | 依赖于 DSH 接缝与我们的存储，无从抄起 |

## 7. 对 P1 任务清单的影响

- 新增 **T0**：把 V3 卡的读取（PNG `ccv3`/`chara` 块 + JSON）写成一个无依赖的小模块，人设编辑的底层数据就是它；
- `persona.mjs` 不再自定义字段名，直接消费 V3 `data`；
- `emotion.mjs` 从"状态 → 标签"升级为"情绪 key → 标签 / 表情 / 语气"三向映射；
- `memory.mjs` 增加三条硬约束与 7 天合并；
- T7 的 60% 阈值改为读 `contextPressure`，并明确**压缩本身不实现**；
- 心跳（T8）增加"无事则整理记忆"分支，不只返回 `HEARTBEAT_OK`。

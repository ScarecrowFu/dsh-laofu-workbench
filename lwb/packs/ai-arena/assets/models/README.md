# 模型形象素材（跨游戏共用）

「一个模型 = 一个家族 = 一个 logo + 一个音色 + 一个形象」里的**形象**部分。
五子棋、中国象棋、狼人杀共用同一套角色形象；家族/角色/音色匹配只有 `../models.mjs` 一处。

## 角色来源

- 16 个女性角色：`/Users/alanfu/Documents/projects/ai-videos/series/mv/library/characters/<id>/`
  的 `look.png`（全身）、`face34.png`（半身/3/4）、`face.png`（近景）。
- `mimo`：ai-videos 没有对应角色，由 micu-image（GPT-Image-2.6）生成同风格的三视图；源图留在 `source/mimo/`，提示词在 `source/mimo/prompt.txt`。
- `generic`：未知模型的兜底形象，当前复用 `seed` 的三张图，以 `generic*` 命名。

源图是 **RGB JPEG（扩展名 .png）、灰色摄影棚背景、没有 alpha**。直接放进白色侧栏会出现灰底方块，
因此进入本目录前必须做一次人像抠图。

## 两个档位

| 档位 | 规格 | 用在哪 |
|---|---|---|
| `full/` | 320×480（2:3）带 alpha WebP | 狼人杀席位舞台的席卡；**标准档**执行者卡（66×86，在模型名左侧） |
| `bust/` | 320×320 方形带 alpha WebP | **紧凑档**执行者卡（46×58，象棋竖屏，放卡片右侧） |

命名：`<角色>`、`<角色>-2`、`<角色>-3`（每个角色三套变体，供同族多席不撞脸），
以及 `<角色>-dead` / `<角色>-2-dead` / `<角色>-3-dead`（出局档，只服务狼人杀席卡，**没有** bust 档）。

## 怎么来的

1. 用 macOS Vision 的 `VNGeneratePersonSegmentationRequest`（`.accurate`）取人像 mask；
2. 以 Vision mask 为初始化，跑 OpenCV GrabCut 细化前景/背景（灰底与浅色裙摆最容易漏，单用 Vision 会半透明）；
3. 按 alpha 内容 bbox 裁切、居中放进 2:3 画布，再缩到 320×480；
4. `bust` 取上半幅方形裁切，缩到 320×320；
5. 出局档由对应 full 图去色 + 压暗 + 冷色调整生成；
6. 全部存 RGBA WebP（quality 82，method 6）。

`test/model-art.test.mjs` 会解每一张图的通道：必须是 RGBA、320×480 / 320×320、含透明像素。

## 重建

重新抠图（只在改源图时执行；需要 macOS Vision、Pillow、OpenCV）：

```bash
cd /Users/alanfu/Documents/projects/lwbProjects/dsh-laofu-workbench
python3 lwb/packs/ai-arena/build-character-art.py
```

源目录可用 `AI_VIDEOS_CHARACTERS=/path/to/characters` 覆盖；MiMo 源图在
`source/mimo/`。脚本会清空 `full/` 与 `bust/` 后重写。

素材是唯一事实源，改完必须重新打包：

```bash
cd /Users/alanfu/Documents/projects/lwbProjects/dsh-laofu-workbench
node lwb/packs/ai-arena/build-model-art.mjs
node lwb/packs/ai-arena/build-client.mjs
node lwb/packs/ai-arena/build-replay.mjs
```

`build-model-art.mjs` 只把 `full/` 与 `bust/` 里的 WebP 内联成 `../model-art.mjs`；
它不负责抠图。`test/model-art.test.mjs` 会拦住「改了素材没重新打包」。

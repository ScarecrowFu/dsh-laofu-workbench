#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
抖音本号 · 单条复盘：同类对比（默认 90 天窗口）

做什么
-----
把 L0（作品清单：留存/互动指标）+ L1（详情：流量来源/人群）join 起来，
按内容类型分组，在**同类型内部**比较高播放与低播放作品，找出真正拉开差距的变量。

为什么默认只看 90 天
--------------------
两个原因，第二個是硬约束：

1. **业务原因**：90 天内的作品才代表「现在的做法」。半年前的做法即使数据好，
   也已经在平台环境、模型版本、观众口味上过期了。复盘应该指导下一期，不是写编年史。

2. **数据原因（硬约束）**：抖音创作者后台对超过约 90 天的作品不再提供
   「流量来源 / 观众画像 / 评论热词」，详情页能打开但三个 tab 全空。
   实测边界极干净：92 天前的 66 条全部空壳，87 天前的 28 条全部有数据。
   所以跨 90 天做「推荐页占比」「搜索占比」的对比，本质是拿有数据的和有缺失的比。

   ⚠️ 因此本脚本的窗口不是「可调偏好」，而是**数据可信边界**。要扩窗口必须
   先确认详情数据覆盖到那一段，否则结论会掺入缺失值偏差。

为什么必须「同类型内部比」
--------------------------
跨类型直接比播放量会得出错误结论：
  教程中位 14,570，科普 9,700 → 容易误判为「科普做得差」。
真正的差异往往不是「类型选错了」，而是「同类型里，开头/封面/标题哪里不一样」。

90 天窗口的样本约束（重要）
--------------------------
90 天内只有 28 条：其他 10 / 实测 9 / 教程 5 / 科普 4。
后两者低于 min_group(6)，**不做组内 Top/Bottom**（4 条取 1/3 只有 1 条，
中位数是它自己，没有统计意义）。样本不足的类型只给整体描述 + 全名单，
让读者自己看，不硬凑结论。这是有意的取舍，不是漏算。

输出
----
  数据/douyin/复盘/同类对比.json     机器可读，供报告直接消费
  数据/douyin/复盘/同类对比.md       人读摘要，便于快速核对

用法
----
  python3 skills/douyin-self/analyze_compare.py
参数在 数据/douyin/复盘/.分析参数.json
  {"days": 90, "min_group": 6, "top_frac": 0.3333, "compare_all": true}
"""

import csv
import json
import os
import re
import statistics as st
import sys
from collections import defaultdict
from datetime import datetime, timedelta

ROOT = "/path/to/account-review"
OUT = f"{ROOT}/数据/douyin/复盘"
L0 = f"{ROOT}/数据/douyin/作品清单.csv"
L1 = f"{ROOT}/数据/douyin/详情/详情.csv"
ARG = f"{OUT}/.分析参数.json"

# ---------------- 参数 ----------------
DAYS = 90             # 复盘窗口（天）。90 是详情数据的可信边界，见文件头说明
MIN_GROUP = 6         # 分组后每组至少这么多条才做组内 Top/Bottom
TOP_FRAC = 1 / 3      # 组内取 Top 1/3 与 Bottom 1/3
COMPARE_ALL = True    # 是否额外输出全量对照块（用于验证 90 天窗口没跑偏）

# 5 秒完播的门槛扫描区间（百分点）。为什么扫而不是算相关：
# 实测这个指标与播放不是线性关系，而像一道门票——过线的一小撮人拿到大部分播放。
THRESH_SCAN = range(30, 52, 2)


def load(p):
    with open(p, encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def num(v):
    """空值语义：空串/None/'-' → None；有值（含 0）→ float。绝不用 v or 0。"""
    if v is None:
        return None
    s = str(v).strip().replace("%", "").replace(",", "")
    if s in ("", "-", "None", "null"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def med(vals):
    a = [v for v in vals if v is not None]
    return round(st.median(a), 2) if a else None


def r2(v):
    return round(v, 2) if v is not None else None


# ---------------- 内容类型判定 ----------------
# 判据来自报告阶段已验证的三段正则（见 memory 2026-12-08）。
# ⚠️ 判定顺序是这套分类最关键的地方，改顺序会改变结论（实测过）：
#   报告初版用的顺序是「实测 → 科普 → 教程」，结果 25 条被误判成科普——
#   因为「零基础入门/从入门到精通」既含科普词「入门」，又含教程词「从零/安装/搭建」，
#   科普先命中就抢走了，其中「Vibe Coding 零基础入门」「WorkBuddy 零基础教学」「Codex 从入门到精通」
#   明显是教程。误判量 25/185 = 13.5%，足以颠覆「教程 vs 科普」的结论。
#   正确顺序：**具体动作 > 抽象概念**。标题写了「安装/部署/搭建/跑通」就是教程，
#   哪怕同时写着「入门」；「入门」单独出现不再算科普判据（它更像难度标记，不是内容类型）。
#
# 2026-12-08 起判据收敛到 scripts/契约/taxonomy.py，此处改为导入。
# 原因是报告层另抄了一份正则，两套规则给出两个答案，排查花了一整天。
# 要改判据去改那个文件，改完重跑本脚本与报告层，两边自动一致。
sys.path.insert(0, os.path.join(ROOT, "scripts", "契约"))
from taxonomy import kind_of, angle_of  # noqa: E402


# ---------------- 二级切分：同一类型内部的选题角度 ----------------
# 一级分类（教程/科普）会把两类完全不同的东西混在一起，导致「类型不行」的错误结论。
#   · 概念科普 ─┬ 教科书型（机器学习/Embedding/RAG/梯度下降）→ 观众不缺
#               └ 新概念型（Harness/Loop Engineering/Cordis）→ 没人讲过，观众缺
#   · 实操教程 ─┬ 软件功能说明书型（SD 面板/采样器/指令详解）→ 讲界面怎么点
#               └ 变现玩法实战型（能做出一个东西）        → 讲能做出什么
# 两个类型内部都是同一个规律：**讲「能做出什么」远好于讲「它是什么/怎么操作」**。
# 具体正则同样在 scripts/契约/taxonomy.py（angle_of），这里不再重复定义。


# ---------------- 指标定义 ----------------
# (输出名, 来源, 字段名, 方向)
#   方向 +1 表示「越大越好」，-1 表示「越小越好」
METRICS = [
    ("播放",        "l0", "播放量",          +1),
    ("5秒完播率",   "l0", "5秒完播率%",      +1),
    ("2秒跳出率",   "l0", "2秒跳出率%",      -1),
    ("完播率",      "l0", "完播率%",         +1),
    ("平均播放占比", "l0", "平均播放占比%",  +1),
    ("封面点击率",  "l0", "封面点击率%",     +1),
    ("点赞率",      "l0", "点赞率%",         +1),
    ("收藏率",      "l0", "收藏率%",         +1),
    ("评论率",      "l0", "评论率%",         +1),
    ("分享率",      "l0", "分享率%",         +1),
    ("净涨粉",      "l0", "净涨粉",          +1),
    ("推荐页占比",  "l1", "推荐页%",         +1),
    ("搜索占比",    "l1", "搜索%",           +1),
    ("时长秒",      "l0", "时长秒",          +1),
    ("标题长度",    None, None,              +1),
]


def corr(xs, ys, min_n=6):
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    n = len(pairs)
    if n < min_n:
        return None, n
    mx = sum(p[0] for p in pairs) / n
    my = sum(p[1] for p in pairs) / n
    sx = (sum((p[0] - mx) ** 2 for p in pairs) / n) ** 0.5
    sy = (sum((p[1] - my) ** 2 for p in pairs) / n) ** 0.5
    if not sx or not sy:
        return None, n
    r = sum((p[0] - mx) * (p[1] - my) for p in pairs) / n / (sx * sy)
    return round(r, 3), n


def spearman(items, key_a, key_b):
    """秩相关。用来说明「A 排名靠前的人，B 是否也靠前」——比皮尔逊抗异常值。"""
    v = [r for r in items if r.get(key_a) is not None and r.get(key_b) is not None]
    n = len(v)
    if n < 6:
        return None, n
    sa = sorted(v, key=lambda r: -r[key_a])
    sb = sorted(v, key=lambda r: -r[key_b])
    ra = {r["id"]: i for i, r in enumerate(sa)}
    rb = {r["id"]: i for i, r in enumerate(sb)}
    d2 = sum((ra[r["id"]] - rb[r["id"]]) ** 2 for r in v)
    return round(1 - 6 * d2 / (n * (n * n - 1)), 3), n


def group_stats(items):
    """一个类型（或任意一组）的整体指标 + 涨粉效率。"""
    plays = [r["播放"] for r in items]
    out = {
        "条数": len(items),
        "播放中位": med(plays),
        "净涨粉中位": med([r.get("净涨粉") for r in items]),
        "涨粉率中位": med([r.get("涨粉率") for r in items]),
        "5秒完播率中位": med([r.get("5秒完播率") for r in items]),
        "完播率中位": med([r.get("完播率") for r in items]),
        "封面点击率中位": med([r.get("封面点击率") for r in items]),
        "时长中位": med([r.get("时长秒") for r in items]),
        "推荐页中位": med([r.get("推荐页占比") for r in items]),
        "搜索中位": med([r.get("搜索占比") for r in items]),
    }
    out.update({name: med([r.get(name) for r in items]) for name, *_ in METRICS})
    return out


def brief(r, with_detail=False):
    d = {
        "id": r["id"],
        "播放": r["播放"],
        "净涨粉": r.get("净涨粉"),
        "涨粉率": r.get("涨粉率"),
        "5秒完播": r.get("5秒完播率"),
        "标题": r["title"][:46],
        "发布": r["pub"],
        "类型": r["kind"],
    }
    if with_detail:
        d.update({
            "完播率": r.get("完播率"),
            "封面点击率": r.get("封面点击率"),
            "时长秒": r.get("时长秒"),
            "推荐页": r.get("推荐页占比"),
            "搜索": r.get("搜索占比"),
            "有详情": r.get("has_detail"),
        })
    return d


def build(rows, days=None, label=""):
    """对给定的一份 rows 做完整分析。窗口与全量共用同一套逻辑，便于对照。"""
    usable = [r for r in rows if r.get("播放") and r["播放"] > 0]
    res = {
        "标签": label,
        "统计": {"条数": len(rows), "有播放入分析": len(usable)},
        "分组": {},
    }
    if usable:
        pubs = sorted(r["pub"] for r in usable if r.get("pub"))
        res["统计"]["日期范围"] = [pubs[0], pubs[-1]] if pubs else None

    groups = defaultdict(list)
    for r in usable:
        groups[r["kind"]].append(r)

    for kind, items in sorted(groups.items(), key=lambda x: -len(x[1])):
        n = len(items)
        items_sorted = sorted(items, key=lambda r: -r["播放"])
        g = {
            "条数": n,
            "播放中位": med([r["播放"] for r in items]),
            "样本足够": n >= MIN_GROUP,
            "整体": group_stats(items),
            "组内对比": None,
            # 样本不足时也把全名单给出来：读者能自己看，好过硬凑统计
            "全名单": [brief(r, with_detail=True) for r in items_sorted],
        }
        if n >= MIN_GROUP:
            k = max(2, int(round(n * TOP_FRAC)))
            top = items_sorted[:k]
            bottom = items_sorted[-k:]
            cmp_rows = []
            for name, *_ in METRICS:
                tv = med([r.get(name) for r in top])
                bv = med([r.get(name) for r in bottom])
                gap = ratio = None
                if tv is not None and bv is not None:
                    gap = round(tv - bv, 2)
                    if bv:
                        ratio = round(tv / bv, 2)
                cmp_rows.append({"指标": name, "高播放组": tv, "低播放组": bv, "差": gap, "倍数": ratio})
            # 按「差 / 该指标整体中位」标准化，找影响最大的指标
            for c in cmp_rows:
                base = g["整体"].get(c["指标"])
                if base not in (None, 0) and c["差"] is not None:
                    c["标准化差"] = round(c["差"] / abs(base), 2)
                else:
                    c["标准化差"] = None
            cmp_rows.sort(key=lambda c: -abs(c["标准化差"]) if c["标准化差"] is not None else 1)
            g["组内对比"] = {
                "高播放组": {"n": len(top), "播放中位": med([r["播放"] for r in top])},
                "低播放组": {"n": len(bottom), "播放中位": med([r["播放"] for r in bottom])},
                "指标": cmp_rows,
                "高播放作品": [brief(r) for r in top],
                "低播放作品": [brief(r) for r in bottom],
            }
        res["分组"][kind] = g

    # ---------------- 全样本相关性（作对照，不作结论） ----------------
    res["全样本相关性"] = []
    for name, *_ in METRICS:
        if name == "播放":
            continue
        r, n = corr([x.get(name) for x in usable], [x["播放"] for x in usable])
        if r is not None:
            res["全样本相关性"].append({"指标": name, "r": r, "n": n})
    res["全样本相关性"].sort(key=lambda x: -abs(x["r"]))

    # ---------------- 指标 × 涨粉效率 ----------------
    # 为什么单列一维：播放和涨粉不是同一件事。窗口内两者秩相关只有 0.22，
    # 意味着「选爆款」和「选涨粉款」是两个决策，不能用播放量代理涨粉。
    res["涨粉效率"] = []
    for name, *_ in METRICS:
        if name in ("播放", "净涨粉"):
            continue
        r, n = corr([x.get(name) for x in usable], [x.get("涨粉率") for x in usable])
        if r is not None:
            res["涨粉效率"].append({"指标": name, "r": r, "n": n})
    res["涨粉效率"].sort(key=lambda x: -abs(x["r"]))

    rho, n_rho = spearman(usable, "播放", "涨粉率")
    res["播放vs涨粉"] = {
        "秩相关": rho,
        "n": n_rho,
        "说明": "接近 0 表示「播放高」与「涨粉多」是两批不同的作品，不能互相代理",
        "播放Top": [brief(r) for r in sorted(usable, key=lambda r: -r["播放"])[:8]],
        "涨粉率Top": [brief(r) for r in sorted(usable, key=lambda r: -(r.get("涨粉率") or 0))[:8]],
        "涨粉量Top": [brief(r) for r in sorted(usable, key=lambda r: -(r.get("净涨粉") or 0))[:8]],
    }

    # ---------------- 口径提醒：同一个指标在两个样本上算会差很多 ----------------
    # 这一段是给报告层直接引用的。为什么必须由脚本产出而不是手工补：
    # 报告里「时长 vs 涨粉率 90 天 r=0.76，去掉教程只剩 0.15」这句，
    # 数字必须能在这里查到来源，否则下一轮重跑后就成了孤儿数字。
    # 注意：这里用皮尔逊（corr）不是秩相关。
    # 「时长 vs 涨粉率」问的是「更长是不是涨粉率更高」，两个都是连续量，
    # 皮尔逊才是对的口径。第一版误用了 spearman，窗口内算成 0.41 而不是 0.76，
    # 结论方向不变但数字对不上原报告，属于「换了尺子还沿用旧结论」的典型错误。
    def _r_of(items, a, b):
        r2, _ = corr([x.get(a) for x in items], [x.get(b) for x in items])
        return r2

    tut = [r for r in usable if r["kind"] == "实操教程"]
    no_tut = [r for r in usable if r["kind"] != "实操教程"]
    res["口径提醒"] = {
        "时长vs涨粉率": {
            "窗口内": _r_of(usable, "时长秒", "涨粉率"),
            "教程内": _r_of(tut, "时长秒", "涨粉率"),
            "去掉教程": _r_of(no_tut, "时长秒", "涨粉率"),
            "教程条数": len(tut),
            "去掉教程后条数": len(no_tut),
            "口径": "皮尔逊 r（两个连续量，不是秩相关）",
        },
        "说明": "窗口内的正相关主要是被那几条长教程带出来的，去掉后大幅回落，"
                "不能当「做长就能涨粉」的证据",
    }

    # ---------------- 5 秒完播门槛扫描 ----------------
    # 为什么扫阈值而不是只报相关系数：窗口内 5 秒完播与播放不是线性关系。
    # 44% 是一道很干净的台阶——过线的 7 条里有 6 条就是播放 Top7，
    # 而 42% 到 44% 之间挤了 8 条作品。相关系数会把这台阶抹平成一条斜线。
    scan = []
    for thr in THRESH_SCAN:
        a = [r for r in usable if r.get("5秒完播率") is not None and r["5秒完播率"] >= thr]
        b = [r for r in usable if r.get("5秒完播率") is not None and r["5秒完播率"] < thr]
        if len(a) >= 2 and len(b) >= 3:
            ma, mb = med([r["播放"] for r in a]), med([r["播放"] for r in b])
            scan.append({
                "阈值": thr,
                "过线条数": len(a),
                "未过线条数": len(b),
                "过线播放中位": ma,
                "未过线播放中位": mb,
                "倍数": round(ma / mb, 2) if ma and mb else None,
            })
    # 找「倍数最大且过线样本仍够 5 条」的阈值，作为建议门槛
    cand = [x for x in scan if x["过线条数"] >= 5 and x["倍数"]]
    res["5秒门槛"] = {
        "扫描": scan,
        "建议阈值": max(cand, key=lambda x: x["倍数"])["阈值"] if cand else None,
        "说明": "门槛效应：过线的一小撮拿走大部分播放；这不是线性斜率，优化目标是「过线」而非「再高一点」",
    }

    # ---------------- 年份分层（关键混淆变量） ----------------
    # 教程类内部裂成两拨：2026 的 AI 编程实战 vs 2024 的 SD/Midjourney 旧教程。
    # 混在一起算会把「内容老化」误读成「类型失效」。90 天窗口内这个变量自动消失，
    # 但全量对照块仍需要它。
    by_year = defaultdict(list)
    for r in usable:
        y = (r.get("pub") or "")[:4]
        if y:
            by_year[y].append(r)
    res["年份分层"] = {
        y: {
            "条数": len(v),
            "播放中位": med([r["播放"] for r in v]),
            "净涨粉中位": med([r.get("净涨粉") for r in v]),
            "5秒完播率中位": med([r.get("5秒完播率") for r in v]),
            "类型构成": {k: len([r for r in v if r["kind"] == k]) for k in {r["kind"] for r in v}},
        }
        for y, v in sorted(by_year.items())
    }
    res["类型x年份"] = {}
    for kind in {r["kind"] for r in usable}:
        row = {}
        for y in sorted(by_year):
            sub = [r for r in by_year[y] if r["kind"] == kind]
            if len(sub) >= 3:
                row[y] = {
                    "条数": len(sub),
                    "播放中位": med([r["播放"] for r in sub]),
                    "净涨粉中位": med([r.get("净涨粉") for r in sub]),
                    "5秒完播率中位": med([r.get("5秒完播率") for r in sub]),
                }
        if row:
            res["类型x年份"][kind] = row

    # ---------------- 二级切分统计 ----------------
    res["二级切分"] = {}
    for kind in ("概念科普", "实操教程"):
        sub = defaultdict(list)
        for r in usable:
            if r["kind"] == kind and r.get("angle"):
                sub[r["angle"]].append(r)
        if len(sub) < 2:
            continue
        block = {}
        for ang, items in sub.items():
            block[ang] = {
                "条数": len(items),
                "播放中位": med([r["播放"] for r in items]),
                "净涨粉中位": med([r.get("净涨粉") for r in items]),
                "涨粉率中位": med([r.get("涨粉率") for r in items]),
                "5秒完播率中位": med([r.get("5秒完播率") for r in items]),
                "样本": [brief(r) for r in sorted(items, key=lambda x: -x["播放"])[:5]],
            }
        a, b = list(block.values())
        if a["播放中位"] and b["播放中位"] and min(a["播放中位"], b["播放中位"]):
            block["_倍数"] = {
                "播放": round(max(a["播放中位"], b["播放中位"]) / min(a["播放中位"], b["播放中位"]), 2)
            }
        res["二级切分"][kind] = block

    return res


def main():
    global DAYS, MIN_GROUP, TOP_FRAC, COMPARE_ALL
    os.makedirs(OUT, exist_ok=True)

    if os.path.exists(ARG):
        with open(ARG, encoding="utf-8") as f:
            a = json.load(f)
        DAYS = int(a.get("days", DAYS))
        MIN_GROUP = int(a.get("min_group", MIN_GROUP))
        TOP_FRAC = float(a.get("top_frac", TOP_FRAC))
        COMPARE_ALL = bool(a.get("compare_all", COMPARE_ALL))

    l0rows = load(L0)
    l1rows = {r["作品ID"]: r for r in load(L1)}

    # ---------------- join ----------------
    rows = []
    joined = 0
    for r in l0rows:
        rid = r.get("作品ID", "")
        d = l1rows.get(rid)
        if d:
            joined += 1
        k = kind_of(r.get("标题"))
        rec = {
            "id": rid,
            "title": (r.get("标题") or "").strip(),
            "pub": (r.get("发布时间") or "")[:10],
            "kind": k,
            "angle": angle_of(k, r.get("标题")),
            "has_detail": d is not None,
        }
        for name, src, field, direction in METRICS:
            if src == "l0":
                v = num(r.get(field))
            elif src == "l1":
                v = num(d.get(field)) if d else None
            else:
                v = len(rec["title"]) if name == "标题长度" else None
            rec[name] = v
        # 涨粉效率：每千次播放换来多少净涨粉。用它替代绝对涨粉量做横向比较，
        # 因为绝对涨粉量会被播放量直接放大——大爆款必然涨粉多，那不算「内容更会转化」。
        if rec.get("播放") and rec["播放"] > 0 and rec.get("净涨粉") is not None:
            rec["涨粉率"] = round(rec["净涨粉"] / rec["播放"] * 100, 4)
        else:
            rec["涨粉率"] = None
        if d:
            rec["搜索词"] = " / ".join(
                x for x in [d.get("Top搜索词1"), d.get("Top搜索词2"), d.get("Top搜索词3")] if x
            )
            rec["热词"] = " / ".join(x for x in [d.get(f"热词{i}") for i in range(1, 9)] if x)
            rec["主要年龄段"] = d.get("主要年龄段") or ""
            rec["主要省份"] = d.get("主要省份") or ""
            rec["男性%"] = num(d.get("男性%"))
            rec["播放峰值时刻"] = d.get("播放峰值时刻") or ""
            rec["趋势已触顶"] = d.get("趋势已触顶") or ""
        rows.append(rec)

    cut = (datetime.now() - timedelta(days=DAYS)).strftime("%Y-%m-%d")
    win = [r for r in rows if (r.get("pub") or "") >= cut]

    result = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "窗口": {"days": DAYS, "起点": cut, "终点": datetime.now().strftime("%Y-%m-%d")},
        "参数": {"min_group": MIN_GROUP, "top_frac": round(TOP_FRAC, 3)},
        "数据": {
            "L0条数": len(l0rows),
            "L1条数": len(l1rows),
            "可关联": joined,
            "窗口内条数": len(win),
            "未采详情": len([r for r in rows if not r["has_detail"]]),
        },
    }
    win_block = build(win, DAYS, f"近 {DAYS} 天")
    win_stat = win_block.pop("统计")
    result.update(win_block)
    result["数据"].update({
        "窗口内条数": len(win),
        "窗口内有播放": win_stat["有播放入分析"],
        "窗口日期范围": win_stat.get("日期范围"),
        "全量条数": len([r for r in rows if r.get("播放") and r["播放"] > 0]),
    })
    if COMPARE_ALL:
        result["全量对照"] = build(rows, None, "全量")

    # ---------------- 落盘 JSON ----------------
    with open(f"{OUT}/同类对比.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)

    # ---------------- 落盘 Markdown ----------------
    L = [
        f"# 单条复盘（近 {DAYS} 天）",
        "",
        f"生成：{result['generated_at']}　窗口：{cut} → {result['窗口']['终点']}",
        "",
        "## 数据概况",
        "",
        f"- 窗口内作品：**{result['数据']['窗口内条数']} 条**（有播放 {result['数据']['窗口内有播放']}）",
        f"- L1 详情：{result['数据']['L1条数']} 条（可关联 {result['数据']['可关联']}）",
        "",
        "## 分组一览",
        "",
        "| 类型 | 条数 | 播放中位 | 净涨粉中位 | 涨粉率中位 | 5秒完播 | 完播率 | 样本足够 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for kind, g in result["分组"].items():
        o = g["整体"]
        L.append(
            f"| {kind} | {g['条数']} | {o['播放中位']:,.0f} | {o['净涨粉中位']} | "
            f"{o['涨粉率中位']}% | {o['5秒完播率中位']} | {o['完播率中位']} | "
            f"{'是' if g['样本足够'] else '否'} |"
        )

    pv = result["播放vs涨粉"]
    L += [
        "",
        "## 播放 ≠ 涨粉",
        "",
        f"播放排名与涨粉率排名的秩相关 **ρ = {pv['秩相关']}**（n={pv['n']}）。",
        f"{pv['说明']}。",
        "",
        "**播放 Top 8**",
        "",
        "| 播放 | 净涨粉 | 涨粉率 | 5秒完播 | 标题 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for x in pv["播放Top"]:
        L.append(f"| {x['播放']:,.0f} | {x['净涨粉']} | {x['涨粉率']}% | {x['5秒完播']} | {x['标题']} |")
    L += ["", "**涨粉率 Top 8**", "", "| 涨粉率 | 净涨粉 | 播放 | 5秒完播 | 标题 |", "| --- | --- | --- | --- | --- |"]
    for x in pv["涨粉率Top"]:
        L.append(f"| {x['涨粉率']}% | {x['净涨粉']} | {x['播放']:,.0f} | {x['5秒完播']} | {x['标题']} |")

    s5 = result["5秒门槛"]
    L += [
        "",
        "## 5 秒完播 · 门槛扫描",
        "",
        "| 阈值 | 过线条数 | 过线播放中位 | 未过线播放中位 | 倍数 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for x in s5["扫描"]:
        L.append(
            f"| ≥{x['阈值']}% | {x['过线条数']} | {x['过线播放中位']:,.0f} | "
            f"{x['未过线播放中位']:,.0f} | {x['倍数']} |"
        )
    L += ["", f"建议阈值：**{s5['建议阈值']}%**。{s5['说明']}"]

    for kind, g in result["分组"].items():
        if not g["组内对比"]:
            L += ["", f"## {kind}（样本 {g['条数']} 条，不足 {MIN_GROUP} 条，不做组内对比）", ""]
            L.append("| 播放 | 净涨粉 | 涨粉率 | 5秒完播 | 发布 | 标题 |")
            L.append("| --- | --- | --- | --- | --- | --- |")
            for x in g["全名单"]:
                L.append(
                    f"| {x['播放']:,.0f} | {x['净涨粉']} | {x['涨粉率']}% | "
                    f"{x['5秒完播']} | {x['发布']} | {x['标题']} |"
                )
            continue
        c = g["组内对比"]
        L += [
            "",
            f"## {kind}（组内对比）",
            "",
            f"高播放组 {c['高播放组']['n']} 条（中位 {c['高播放组']['播放中位']:,.0f}）"
            f" vs 低播放组 {c['低播放组']['n']} 条（{c['低播放组']['播放中位']:,.0f}）",
            "",
            "| 指标 | 高播放组 | 低播放组 | 差 | 标准化差 |",
            "| --- | --- | --- | --- | --- |",
        ]
        for m in c["指标"]:
            sd = m["标准化差"]
            L.append(f"| {m['指标']} | {m['高播放组']} | {m['低播放组']} | {m['差']} | {sd if sd is not None else '-'} |")

    L += ["", "## 各指标 vs 播放 / vs 涨粉率（相关系数对照）", "",
          "| 指标 | vs 播放 | vs 涨粉率 |", "| --- | --- | --- |"]
    fr = {x["指标"]: x["r"] for x in result["涨粉效率"]}
    for x in result["全样本相关性"]:
        L.append(f"| {x['指标']} | {x['r']} | {fr.get(x['指标'], '-')} |")

    with open(f"{OUT}/同类对比.md", "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")

    # ---------------- 控制台摘要 ----------------
    print("=" * 66)
    print(f"单条复盘 · 近 {DAYS} 天　窗口 {cut} → {result['窗口']['终点']}")
    print("=" * 66)
    for k, v in result["数据"].items():
        print(f"  {k}: {v}")
    print("\n分组")
    for kind, g in result["分组"].items():
        o = g["整体"]
        flag = "✓" if g["样本足够"] else f"✗ 仅{g['条数']}条(<{MIN_GROUP})，不做组内对比"
        print(f"  {kind:<10}{g['条数']:>3} 条  播放 {o['播放中位']:>9,.0f}  "
              f"涨粉率 {o['涨粉率中位']}%  5秒 {o['5秒完播率中位']}   {flag}")
        if g["组内对比"]:
            for m in [x for x in g["组内对比"]["指标"] if x["标准化差"] is not None][:3]:
                print(f"      {m['指标']:<12} 高 {m['高播放组']} vs 低 {m['低播放组']}  (σ差 {m['标准化差']})")
    print(f"\n播放 vs 涨粉  秩相关 ρ = {pv['秩相关']} (n={pv['n']})")
    print(f"5 秒完播建议门槛 {s5['建议阈值']}%")
    print("\n5秒 vs 播放 Top5 相关")
    for x in result["全样本相关性"][:5]:
        print(f"  {x['指标']:<12} r={x['r']:>+.3f}  n={x['n']}   vs涨粉率 r={fr.get(x['指标'], '-')}")
    print(f"\n已写入 {OUT}/同类对比.json 与 同类对比.md")


if __name__ == "__main__":
    main()
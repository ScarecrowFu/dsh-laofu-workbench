"""报告层数据装载。

只读契约层（数据/契约/），不认识任何平台原始字段。
平台特异指标从 扩展指标.csv 长表取，能不能取到由 平台能力矩阵.json 决定。

约定：所有「率」都已经在契约层算好，本模块不再重复算——
重复算就会出现「报告里的率与契约表里的率不一致」这种最难查的错。
"""

from __future__ import annotations

import csv
import json
import os
import statistics as st
from collections import Counter, defaultdict

import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "契约"))
import csvutil as cu

CONTRACT = "数据/契约"

# ======================================================================
# 运营阶段口径 —— 全局唯一实现，别在别处再写日期
# ======================================================================
# 这个账号 2025-05-16 到 2026-02-06 停更 266 天，前后是两段不同的运营：
#   停更前 71 条：SD / Midjourney 教程连载、AI 视频赛道玩法，播放中位 3,824
#   复更后 137 条：Agent / Harness / 编程，播放中位 5,915
# 混算会得出「我的问题在生图讲得不好」这种错结论——真相是那批内容根本
# 不属于现在这个账号。所有「我的表现」统计默认只取复更后。
_PHASE = None


def phase_cfg() -> dict:
    global _PHASE
    if _PHASE is None:
        _PHASE = cu.read_json("配置/运营阶段.json")
    return _PHASE


def current_from() -> str:
    """当前口径起点（ISO 日期）。报告层引用它，不写字面量。"""
    return phase_cfg().get("当前口径起点", "")


def phase_of(published_at: str) -> str:
    """给一个发布时刻，返回 'current' / 'history' / 'gap'。"""
    d = (published_at or "")[:10]
    if not d:
        return ""
    start = current_from()
    if start and d >= start:
        return "current"
    end = (phase_cfg().get("停更", {}) or {}).get("止", "")
    if end and d < end:
        return "history"
    return "gap"


def split_phase(rows: list[dict], key: str = "发布时刻") -> dict:
    """把一组行按运营阶段切开。返回 {'current': [...], 'history': [...], 'gap': [...]}。

    为什么返回三段而不是两段：断更期在数据里条数为 0，但「0 条」这件事
    本身是结论（它解释了为什么月序列中间是空的）。显式给一个 gap 桶，
    免得调用方自己判断「这个空是没采到还是没发」。
    """
    out = {"current": [], "history": [], "gap": []}
    for r in rows:
        k = phase_of(r.get(key) or "")
        if k:
            out[k].append(r)
    return out


def current_only(rows: list[dict], key: str = "发布时刻",
                 plat: str | None = None) -> list[dict]:
    """只保留复更后的行。plat 给了就顺带按平台过滤。"""
    return [r for r in rows
            if (plat is None or r.get("平台") == plat)
            and phase_of(r.get(key) or "") == "current"]


def retired_topics(plat: str) -> set[str]:
    """该平台上「复更后基本不做了」的题材。见 配置/运营阶段.json 的题材退役段。

    配置里按中文平台名写（抖音/B站），报告层传的是 douyin/bili，
    所以这里做一次映射——不映射的话会静默返回空集，
    症状是「明明配了退役题材但报告里没生效」，很难查。
    """
    alias = {"douyin": "抖音", "bili": "B站", "youtube": "YouTube"}
    sec = phase_cfg().get("题材退役", {}) or {}
    return set(sec.get(alias.get(plat, plat)) or [])


def min_group() -> int:
    """组内统计的最小样本量。低于它只列名单，不报中位。"""
    return int((phase_cfg().get("题材退役", {}) or {}).get("_min_group", 6))


def _f(x):
    if x is None or x == "":
        return None
    try:
        return float(x)
    except ValueError:
        return None


def load_unified() -> list[dict]:
    rows = cu.read_csv(f"{CONTRACT}/统一作品表.csv")
    for r in rows:
        for k in ("播放", "点赞", "评论", "分享", "收藏", "涨粉", "时长秒", "粉丝基数"):
            r[k + "_n"] = _f(r.get(k))
        for k in ("点赞率%", "评论率%", "分享率%", "收藏率%", "涨粉率%", "穿透倍数", "互动率%"):
            r[k + "_n"] = _f(r.get(k))
        r["已发布"] = r.get("已发布", "")
    return rows


def load_ext() -> dict[tuple, dict]:
    """(平台, 平台作品ID) -> {指标名: 值}"""
    out: dict[tuple, dict] = defaultdict(dict)
    for r in cu.read_csv(f"{CONTRACT}/扩展指标.csv"):
        v = r.get("值", "")
        out[(r["平台"], r["平台作品ID"])][r["指标名"]] = v
    return out


def load_matrix() -> dict:
    return cu.read_json(f"{CONTRACT}/平台能力矩阵.json")


def attach_ext(rows: list[dict], ext: dict[tuple, dict] | None = None) -> list[dict]:
    """把扩展指标挂到统一作品表上，并给每个指标加一个 _n 数值版本。

    为什么不散在报告里逐条 join：扩展指标按平台差异很大（抖音有 5 秒完播、
    B站有投币），每处 join 都要写一遍「取不到就是空」的判空。
    统一挂一次，报告层就能像用核心字段一样直接用。

    空值语义照旧：字段不存在 -> 不进 dict -> .get() 得 None；
    有值（含 0）-> 原值。绝不把取不到当成 0。
    """
    ext = ext if ext is not None else load_ext()
    for r in rows:
        d = ext.get((r["平台"], r["平台作品ID"])) or {}
        for k, v in d.items():
            r["x_" + k] = v
            r["x_" + k + "_n"] = _f(v)
    return rows


def load_mapping() -> list[dict]:
    return cu.read_csv(f"{CONTRACT}/内容映射.csv")


def load_peers(platform: str, cfg: dict) -> dict:
    """读对标表。口径由配置决定，绝不跨平台复用同一套指标。"""
    if not cfg:
        return {"rows": [], "by_author": []}
    raw = cu.read_csv(f"{cfg['dir']}/{cfg['file']}")
    cmap = cfg["map"]
    name_col = cfg["name_col"]
    cat_col = cfg["cat_col"]

    rows = []
    for r in raw:
        rec = {"博主": cu.cell(r, name_col), "分类": cu.cell(r, cat_col),
               "标题": cu.cell(r, "标题"), "发布": cu.cell(r, "发布"),
               "距今天数": _f(cu.cell(r, "距今天数"))}
        for k, src in cmap.items():
            rec[k] = _f(cu.cell(r, src))
        # 派生：用配置指定的排序口径
        if rec.get("播放") and rec.get("粉丝基数"):
            rec["穿透倍数"] = rec["播放"] / rec["粉丝基数"]
        elif rec.get("粉丝基数"):
            rec["穿透倍数"] = None
        if rec.get("播放") and rec.get("点赞") is not None:
            rec["点赞率%"] = rec["点赞"] / rec["播放"] * 100 if rec["播放"] else None
        if rec.get("播放") and rec.get("投币") is not None:
            rec["投币率%"] = rec["投币"] / rec["播放"] * 100 if rec["播放"] else None
        rows.append(rec)

    metric = cfg["rank_metric"]
    by: dict[str, list] = defaultdict(list)
    for r in rows:
        by[r["博主"]].append(r)

    agg = []
    for name, items in by.items():
        vals = [x[metric] for x in items if x.get(metric) is not None]
        inter = [x["互动量"] for x in items if x.get("互动量") is not None]
        agg.append({
            "博主": name,
            "分类": items[0]["分类"],
            "条数": len(items),
            "排序值": round(st.median(vals), 2) if vals else None,
            "互动量中位": round(st.median(inter), 1) if inter else None,
            "最近发布": max((x["发布"] for x in items if x["发布"]), default=""),
            "最新距今": min((x["距今天数"] for x in items if x["距今天数"] is not None), default=None),
            "行": items,
        })
    agg.sort(key=lambda x: -(x["排序值"] or -1))
    for i, a in enumerate(agg, 1):
        a["位次"] = i
    return {"rows": rows, "by_author": agg, "metric": metric,
            "metric_why": cfg.get("rank_why", ""), "has_play": cfg.get("has_play", False)}


def platform_span(rows: list[dict], plat: str) -> dict:
    pub = [r for r in rows if r["平台"] == plat and r["已发布"] == "是"]
    play = [r["播放_n"] for r in pub if r["播放_n"] is not None]
    fans = [r["涨粉_n"] for r in pub if r["涨粉_n"] is not None]
    like = [r["点赞_n"] for r in pub if r["点赞_n"] is not None]
    fan_base = next((r["粉丝基数_n"] for r in pub if r["粉丝基数_n"]), None)
    return {
        "条数": len(pub),
        "有播放": len(play),
        "播放合计": sum(play) if play else 0,
        "播放中位": st.median(play) if play else None,
        "播放最高": max(play) if play else None,
        "点赞中位": st.median(like) if like else None,
        "涨粉合计": sum(fans) if fans else 0,
        "涨粉条数": len(fans),
        "粉丝基数": fan_base,
    }


def monthly(rows: list[dict], plat: str, n: int = 12) -> list[dict]:
    pub = [r for r in rows if r["平台"] == plat and r["已发布"] == "是" and r["发布时刻"]]
    by = defaultdict(list)
    for r in pub:
        by[r["发布时刻"][:7]].append(r)
    keys = sorted(by)[-n:]
    out = []
    for k in keys:
        items = by[k]
        plays = [x["播放_n"] for x in items if x["播放_n"] is not None]
        out.append({
            "m": k, "n": len(items),
            "play中位": round(st.median(plays), 1) if plays else None,
            "play合计": sum(plays) if plays else 0,
        })
    return out


def cross_platform(rows: list[dict], mapping: list[dict]) -> dict:
    """跨平台同内容对比。只用 播放倍数——这是唯一可比的口径。

    每条配对都带「阶段」。这个账号停更 266 天，停更前是 SD/MJ 教程连载、
    复更后是 Agent / 编程，两段运营的跨平台倍数完全不同：
        停更前 26 条中位 1.41×    复更后 32 条中位 18.98×
    合成一个 6.06× 会把两段混成一段，读起来像「抖音一直稳定高 6 倍」——
    实际是「以前基本持平、现在高出近 19 倍」，是两件相反的事。
    所以这里把阶段算好带出去，报告层按 current 口径出结论，history 只做对照。
    """
    by_cid: dict[str, dict] = defaultdict(dict)
    for r in rows:
        if r["已发布"] != "是" or not r["内容ID"]:
            continue
        by_cid[r["内容ID"]][r["平台"]] = r

    pairs = []
    for cid, d in by_cid.items():
        if "douyin" in d and "bili" in d:
            a, b = d["douyin"], d["bili"]
            if a["播放_n"] and b["播放_n"] and b["播放_n"] > 0:
                pairs.append({
                    "内容ID": cid,
                    "阶段": phase_of(a["发布时刻"]),
                    "标题": a["标题"],
                    "bili标题": b["标题"],
                    "bili播放": b["播放_n"],
                    "douyin播放": a["播放_n"],
                    "倍数": a["播放_n"] / b["播放_n"],
                    "bili涨粉": b["涨粉_n"],
                    "douyin涨粉": a["涨粉_n"],
                    "bili收藏率": b["收藏率%_n"],
                    "douyin收藏率": a["收藏率%_n"],
                })
    pairs.sort(key=lambda x: -x["倍数"])
    multi = sum(1 for d in by_cid.values() if len(d) > 1)

    def _med(sub):
        return st.median([p["倍数"] for p in sub]) if sub else None

    _cur = [p for p in pairs if p["阶段"] == "current"]
    _his = [p for p in pairs if p["阶段"] == "history"]
    return {
        "内容数": len(by_cid),
        "跨平台内容": multi,
        "可算倍数": len(pairs),
        "倍数中位": _med(pairs),
        # 主口径：复更后。报告正文一律用这个，全量只在脚注做对照。
        "倍数中位_当前": _med(_cur),
        "可算倍数_当前": len(_cur),
        "抖音更高_当前": sum(1 for p in _cur if p["倍数"] > 1),
        "倍数中位_历史": _med(_his),
        "可算倍数_历史": len(_his),
        "抖音更高": sum(1 for p in pairs if p["倍数"] > 1),
        "pairs": pairs,
        "抖音独有": sum(1 for d in by_cid.values() if set(d) == {"douyin"}),
        "B站独有": sum(1 for d in by_cid.values() if set(d) == {"bili"}),
    }


def pearson(items: list[dict], a: str, b: str, min_n: int = 6) -> tuple[float | None, int]:
    """皮尔逊相关，用于「某项过程指标 vs 播放」这类同量纲连续对比。

    为什么这里用皮尔逊、别处用斯皮尔曼：问的问题不同。
      皮尔逊 = 「指标每高一点，播放会不会跟着线性高一点」，适合连续的过程指标。
      斯皮尔曼 = 「排名靠前的是不是同一批」，适合「播放 vs 涨粉」这种两条不同量纲的路。
    两者混用会让同一组数据出现两个方向相反的系数，必须先问「在问什么」再选。
    """
    v = [r for r in items if r.get(a + "_n") is not None and r.get(b + "_n") is not None]
    n = len(v)
    if n < min_n:
        return None, n
    xs = [r[a + "_n"] for r in v]
    ys = [r[b + "_n"] for r in v]
    mx, my = sum(xs) / n, sum(ys) / n
    sx = (sum((x - mx) ** 2 for x in xs) / n) ** 0.5
    sy = (sum((y - my) ** 2 for y in ys) / n) ** 0.5
    if not sx or not sy:
        return None, n
    r = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / n / (sx * sy)
    return round(r, 3), n


def corr_pairs(items: list[dict], a: str, b: str) -> tuple[float | None, int]:
    """Spearman 秩相关。比皮尔逊抗异常值——爆款会严重拉偏偏度。"""
    v = [r for r in items if r.get(a + "_n") is not None and r.get(b + "_n") is not None]
    n = len(v)
    if n < 6:
        return None, n
    sa = sorted(v, key=lambda r: -r[a + "_n"])
    sb = sorted(v, key=lambda r: -r[b + "_n"])
    ra = {id(r): i for i, r in enumerate(sa)}
    rb = {id(r): i for i, r in enumerate(sb)}
    d2 = sum((ra[id(r)] - rb[id(r)]) ** 2 for r in v)
    return round(1 - 6 * d2 / (n * (n * n - 1)), 3), n


def play_dist(rows: list[dict], plat: str) -> list[dict]:
    pub = [r for r in rows if r["平台"] == plat and r["已发布"] == "是" and r["播放_n"] is not None]
    buckets = [("<1千", 0, 1000), ("1–5千", 1000, 5000), ("5千–1万", 5000, 10000),
               ("1–5万", 10000, 50000), ("5–10万", 50000, 100000), (">10万", 100000, 1e12)]
    return [{"k": k, "v": sum(1 for r in pub if lo <= r["播放_n"] < hi)} for k, lo, hi in buckets]

def bucket(rows: list[dict], key: str, edges: list[tuple], min_n: int = 1) -> list[dict]:
    """按某字段的数值区间分档。

    edges: [(lo, hi, 标签)]。落在所有区间之外的会被静默丢掉，
    所以调用方给的区间必须覆盖全量——这里不做兜底猜测。
    每档返回条数 + 三档常见指标的中位，min_n 以下的档标出来但仍返回，
    让报告层自己决定是画还是只注明「样本不足」。
    """
    out = []
    for lo, hi, label in edges:
        g = [r for r in rows if r.get(key + "_n") is not None and lo <= r[key + "_n"] < hi]
        if not g:
            continue

        def med(*keys):
            for k in keys:
                v = [r[k] for r in g if r.get(k) is not None]
                if v:
                    return round(st.median(v), 1)
            return None

        out.append({
            "档": label, "条数": len(g), "n": len(g),
            "样本足够": len(g) >= min_n,
            "播放中位": med("播放_n"), "涨粉中位": med("涨粉_n"),
            "5秒完播中位": med("x_5秒完播率%_n", "5秒完播率%_n"),
            "收藏率中位": med("收藏率%_n"),
            "点赞中位": med("点赞_n"),
        })
    return out


def group_by(rows: list[dict], key: str) -> dict[str, list[dict]]:
    out: dict[str, list] = defaultdict(list)
    for r in rows:
        out[r.get(key) or "未分类"].append(r)
    return dict(out)


def group_stat(items: list[dict]) -> dict:
    """一组的整体指标。**返回的数值都是中位数**，不是合计。

    字段名没带「中位」后缀是个历史包袱（原报告直接引用了这些键），
    报告里引用时务必自己脑补「中位」二字。

    扩展指标走 x_ 前缀，且带回落：先试 x_5秒完播率%_n（扩展指标表挂上来的），
    再试 5秒完播率%_n（统一作品表若将来直接带这一列）。不写死单一路径——
    B站 没有 5 秒完播，抖音有，硬编码会让另一个平台整列变空。
    """
    def med(*keys):
        for k in keys:
            v = [r[k] for r in items if r.get(k) is not None]
            if v:
                return round(st.median(v), 2)
        return None

    return {
        "条数": len(items),
        "播放": med("播放_n"), "播放中位": med("播放_n"),
        "点赞": med("点赞_n"),
        "净涨粉": med("涨粉_n"), "涨粉中位": med("涨粉_n"),
        "收藏率": med("收藏率%_n"), "点赞率": med("点赞率%_n"),
        "评论率": med("评论率%_n"), "分享率": med("分享率%_n"),
        "涨粉率": med("涨粉率%_n"), "涨粉率中位": med("涨粉率%_n"),
        "5秒完播率": med("x_5秒完播率%_n", "5秒完播率%_n"),
        "5秒完播率中位": med("x_5秒完播率%_n", "5秒完播率%_n"),
        "完播率": med("x_完播率%_n", "完播率%_n"),
        "封面点击率": med("x_封面点击率%_n", "封面点击率%_n"),
        "时长秒": med("时长秒_n"),
        "标题长度": round(st.median([len(r["标题"]) for r in items]), 1) if items else None,
    }


def detect_gaps(rows: list[dict], plat: str, min_months: int = 2) -> list[dict]:
    """找断更期：连续 N 个月 0 条。

    为什么要单独算「天数」而不是只报月数：月度序列是补零补出来的，
    说「断了 9 个月」会被当成 9 个自然月；实际从最后一次发布到下一次发布
    是 266 天，对「账号停过多久」这件事，天数是更准确的表述。
    """
    from datetime import date

    pub = sorted((r["发布时刻"][:10] for r in rows
                  if r["平台"] == plat and r["已发布"] == "是" and r["发布时刻"]))
    if not pub:
        return []
    cnt: dict[str, int] = {}
    for d in pub:
        cnt[d[:7]] = cnt.get(d[:7], 0) + 1

    y, m = int(pub[0][:4]), int(pub[0][5:7])
    y2, m2 = int(pub[-1][:4]), int(pub[-1][5:7])
    keys = []
    while (y, m) <= (y2, m2):
        keys.append(f"{y:04d}-{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1

    out, run = [], []
    for k in keys:
        if cnt.get(k, 0) == 0:
            run.append(k)
        else:
            if len(run) >= min_months:
                out.append((list(run), k))
            run = []
    if len(run) >= min_months:
        out.append((list(run), None))

    res = []
    for months, nxt in out:
        before = [d for d in pub if d[:7] < months[0]]
        after = [d for d in pub if d[:7] > months[-1]]
        d0 = before[-1] if before else None
        d1 = after[0] if after else None
        days = None
        if d0 and d1:
            days = (date.fromisoformat(d1) - date.fromisoformat(d0)).days
        res.append({"起": d0 or months[0], "止": d1 or "至今",
                    "空月": f"{months[0]} ~ {months[-1]}",
                    "月数": len(months), "天数": days})
    res.sort(key=lambda x: -(x["天数"] or 0))
    return res


def group_by_row(rows: list[dict], key: str) -> dict[str, list[dict]]:
    """按已经挂在行上的字段分组（对标表用）。与 group_by 的差别只是命名更明确，
    避免和「按分类分组」混起来读。"""
    return group_by(rows, key)


def phase_compare(rows: list[dict], key: str = "发布时刻") -> dict:
    """停更前 vs 复更后的整体对照。只给条数与播放中位，不做别的推断。

    为什么要单独一个函数：这份对照在四份报告里都要出现（说明「为什么切」），
    每处各算一遍必然出现两套数。算一次，全部引用。
    """
    ph = split_phase(rows, key)
    out = {}
    for k in ("history", "current"):
        g = ph[k]
        plays = [r["播放_n"] for r in g if r.get("播放_n") is not None]
        fans = [r["涨粉_n"] for r in g if r.get("涨粉_n") is not None]
        durs = [r["时长秒_n"] for r in g if r.get("时长秒_n") is not None]
        out[k] = {
            "条数": len(g),
            "有播放": len(plays),
            "播放中位": round(st.median(plays), 1) if plays else None,
            "涨粉中位": round(st.median(fans), 1) if fans else None,
            "时长中位": round(st.median(durs), 1) if durs else None,
            "起": min((r["发布时刻"][:10] for r in g if r.get("发布时刻")), default=""),
            "止": max((r["发布时刻"][:10] for r in g if r.get("发布时刻")), default=""),
        }
    out["停更天数"] = (phase_cfg().get("停更", {}) or {}).get("天数")
    return out


def month_series(rows: list[dict], plat: str, fill_to: tuple = (2026, 12),
                 last_n: int = 16) -> list[dict]:
    """月度序列，**空月份补 0**。

    为什么必须补零：直接按出现过的月份排序，会让断更期在图上缩成一条缝。
    实测本账号 2025-06 到 2026-01 连续 8 个月 0 条，不补零的话
    「2025-05」与「2026-02」在图上是相邻的两根柱子，读者看到的是一条平滑曲线，
    而事实是中间空了 266 天。这不是美观问题，是把结论画反了。
    """
    pub = [r for r in rows if r["平台"] == plat and r["已发布"] == "是" and r["发布时刻"]]
    cnt: dict[str, list] = defaultdict(list)
    for r in pub:
        cnt[r["发布时刻"][:7]].append(r)
    if not cnt:
        return []
    keys = sorted(cnt)
    y, m = int(keys[0][:4]), int(keys[0][5:7])
    y2, m2 = max(fill_to, (int(keys[-1][:4]), int(keys[-1][5:7])))
    out = []
    while (y, m) <= (y2, m2):
        k = f"{y:04d}-{m:02d}"
        items = cnt.get(k, [])
        plays = [x["播放_n"] for x in items if x["播放_n"] is not None]
        out.append({"m": k, "n": len(items),
                    "play中位": round(st.median(plays), 1) if plays else None,
                    "play合计": sum(plays) if plays else 0})
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out[-last_n:] if last_n else out

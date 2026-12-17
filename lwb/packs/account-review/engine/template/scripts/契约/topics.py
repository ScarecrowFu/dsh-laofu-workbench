"""选题分析：主题分桶 + 缺口计算 + 候选打分。

为什么放在契约层
----------------
选题判断只看两件事：① 标题说的是什么主题；② 这条内容表现好不好。
两者都与平台无关，所以主题正则、分桶规则、缺口算法都放这里，
报告层只负责把算好的结果排版。加小红书时只需要在 配置/选题主题.json
补几条正则，不用碰任何代码。

为什么不直接复用 taxonomy.py
----------------------------
taxonomy 分的是**内容形态**（实测/教程/科普），回答「用什么方式讲」。
这里分的是**题材**（Harness/生图/变现），回答「讲什么」。
两个维度正交：同一个题材可以写成教程也可以写成横评。
混用会把「题材没人做」和「这种讲法效果好」搅在一起，结论必然错。

三个口径必须守住
----------------
① 表现分不能跨平台混算。抖音对标表没有播放量（只有互动量，且受粉丝量
   强烈影响），B站/YouTube 有播放量与穿透倍数。所以分平台各自算分，
   报告里也分平台呈现，最后只做「三平台都指向同一方向」的交叉验证。
② 缺口 = 别人热 - 我做得多，而不是「别人有 - 我没有」。只看后者会把
   「所有人都没做」的冷门题材当成机会。必须同时满足「别人做得多且热」。
③ 每条候选都要能追到证据：哪个博主、哪条作品、什么数。没有证据的
   推荐一律不输出——这是这份报告和「灵感清单」的区别。
"""

from __future__ import annotations

import json
import os
import re
import statistics as st
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import csvutil as cu

_CFG = None


def cfg() -> dict:
    global _CFG
    if _CFG is None:
        _CFG = cu.read_json("配置/选题主题.json")
    return _CFG


def num(x):
    """宽松数值解析。空值一律 None，绝不返回 0——0 是有效值（播放为 0 存在）。"""
    if x is None:
        return None
    s = str(x).replace(",", "").replace("%", "").replace("$", "").strip()
    if s in ("", "-", "—", "null", "None", "不可得"):
        return None
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def topic_of(title: str) -> str:
    """把一个标题归到一个题材桶。顺序敏感，先具体后宽泛。"""
    t = title or ""
    for name, pat in (cfg().get("topics") or {}).items():
        if name.startswith("_"):
            continue
        if re.search(pat, t, re.I):
            return name
    return cfg().get("fallback", "其他")


def classify_topics(rows: list[dict], title_key: str = "标题") -> None:
    """就地打上「题材」字段。"""
    for r in rows:
        r["题材"] = topic_of(r.get(title_key, ""))


def _med(vals):
    v = [x for x in vals if x is not None]
    return round(st.median(v), 2) if v else None


def _p90(vals):
    v = sorted(x for x in vals if x is not None)
    if not v:
        return None
    return v[min(len(v) - 1, int(len(v) * 0.9))]


def topic_table(rows: list[dict], score_key: str, title_key: str = "标题") -> list[dict]:
    """按题材汇总：条数、分数中位、分数 P90、参与博主数。

    P90 与中位一起给：中位说「这个题材整体行不行」，
    P90 说「这个题材的上限有多高」。只看中位会漏掉「少数爆款带飞」的题材，
    只看 P90 又会被单条极端值骗，两个一起看才判断得了「值不值得进」。
    """
    classify_topics(rows, title_key)
    buckets: dict[str, list] = {}
    for r in rows:
        buckets.setdefault(r["题材"], []).append(r)
    total = len(rows) or 1
    out = []
    for name, items in buckets.items():
        scores = [num(r.get(score_key)) for r in items]
        scores = [s for s in scores if s is not None]
        authors = {(r.get("_作者") or "") for r in items}
        authors.discard("")
        out.append({
            "题材": name, "条数": len(items),
            "占比%": round(len(items) / total * 100, 1),
            "分数中位": _med(scores), "分数P90": _p90(scores),
            "博主数": len(authors),
        })
    out.sort(key=lambda x: -(x["分数中位"] or 0))
    return out


def author_table(rows: list[dict], score_key: str) -> list[dict]:
    """按博主汇总。用于「谁在这个题材上验证过」。"""
    buckets: dict[str, list] = {}
    for r in rows:
        b = r.get("_作者") or ""
        if b:
            buckets.setdefault(b, []).append(r)
    total = len(rows) or 1
    out = []
    for name, items in buckets.items():
        scores = [num(r.get(score_key)) for r in items]
        scores = [s for s in scores if s is not None]
        works = [r for r in items if num(r.get(score_key)) is not None]
        works.sort(key=lambda r: -(num(r.get(score_key)) or 0))
        top = works[0] if works else None
        out.append({
            "博主": name, "条数": len(items),
            "占比%": round(len(items) / total * 100, 1),
            "分数中位": _med(scores),
            "最高分": num(top.get(score_key)) if top else None,
            "最高分作品": (top.get("标题") or "") if top else "",
        })
    out.sort(key=lambda x: -(x["分数中位"] or 0))
    return out


def stylometry(rows: list[dict], title_key: str = "标题") -> dict:
    """标题写法统计。这些是「怎么包装」的代理指标，与题材正交。

    每一项都返回「命中组 vs 未命中组」的对比，而不是只给一个命中率——
    命中率高不代表有效，必须同时看到两组的分数差。
    """
    score_key = cfg().get("score_key", "互动量")
    out = {}
    for name, pat in (cfg().get("styles") or {}).items():
        if name.startswith("_"):
            continue
        r = re.compile(pat, re.I)
        yes = [x for x in rows if r.search(x.get(title_key) or "")]
        no = [x for x in rows if not r.search(x.get(title_key) or "")]
        sy = _med([num(x.get(score_key)) for x in yes])
        sn = _med([num(x.get(score_key)) for x in no])
        out[name] = {
            "命中条数": len(yes), "总条数": len(rows),
            "命中占比%": round(len(yes) / (len(rows) or 1) * 100, 1),
            "命中组中位": sy, "未命中组中位": sn,
            "倍数": round(sy / sn, 2) if sy and sn else None,
            "样例": [x.get(title_key, "")[:60] for x in
                     sorted(yes, key=lambda z: -(num(z.get(score_key)) or 0))[:3]],
        }
    return out


def gaps(mine_topics: dict, peer_topics: dict,
         same_metric: bool = False) -> list[dict]:
    """对标做得多且热，我做得多或少——两种缺口分开算。

    mine_topics / peer_topics: {题材: {"占比%", "条数", "分数中位", ...}}
    same_metric: 两侧的「分数中位」是不是同一种量纲。

    两种缺口的性质完全不同，不能合并成一个排名：
      · 覆盖缺口 = 对标占比 − 我的占比 > 0 → 我投入不够（该多做）
      · 表现缺口 = 我对标归一后的相对表现 < 1 → 我做了但没做好（该改做法）

    第一版只算覆盖缺口，结果「生图」被排除在机会之外：我生图占 7.6%、
    对标只占 2.5%，覆盖缺口是 -5.1（负数直接踢掉），可是对标生图互动中位
    277,674 而我只有几千——差了近两个量级。这是这份报告里最大的一次机会，
    却因为「我已经做得比他们多了」被算法判成没机会。方向完全反了。

    所以这里必须两个维度都看，并且**分别标注类型**，让人知道该「多做」还是「改做」。

    表现缺口必须用「相对口径」，不能用绝对中位相除
    ------------------------------------------------
    旧的实现直接算 对标分数中位 ÷ 我的分数中位。这在两种情况下都会给出错结论：

    ① 跨量纲。抖音对标表只有互动量，我这边是播放量。900 互动 ÷ 9,172 播放
       = 0.1，被读成「我的表现是对标的 0.1 倍」——其实是两个不同的指标相除，
       没有任何含义。报告里因此写出「编程与开发是表现缺口、差 0.1 倍」，
       而真相是我在这个题材上的相对表现是全站最好的（见 ②）。断言与数据反向。
    ② 跨账号量级。就算两边都换成互动量，差 3–4500 倍照样出现——那是粉丝量
       和分发量级差，不是「讲法差」。绝对量级的差距无法归因到「做法」。

    正确做法是先各自除掉自己的跨题材中位，再比：
        我方相对值 = 该题材中位 ÷ 我全部题材中位的中位
        对标相对值 = 该题材中位 ÷ 对标全部题材中位的中位
        相对差   = 对标相对值 ÷ 我方相对值     （>1 才是我相对落后）
    这样消掉量级差，留下的是「同一个人/同一批人内部，这个题材比别的题材好多少」，
    才是能归因到「讲法/选题」的量。跨量纲时不计算（perf=None、kind 只能是覆盖缺口）。
    """
    # 两侧各自的全题材基准。中位的中位，避免单个超大题材拉偏基准。
    _pvals = [p.get("分数中位") for p in peer_topics.values() if p.get("分数中位")]
    _mvals = [m.get("分数中位") for m in mine_topics.values() if m.get("分数中位")]
    _pbase = st.median(_pvals) if _pvals else None
    _mbase = st.median(_mvals) if _mvals else None

    names = set(peer_topics) | set(mine_topics)
    out = []
    for n in names:
        p = peer_topics.get(n) or {}
        m = mine_topics.get(n) or {}
        pp = p.get("占比%") or 0
        mp = m.get("占比%") or 0
        if pp <= 0:
            continue                      # 对标都没做，不是机会，是无人区

        ps = p.get("分数中位")
        ms = m.get("分数中位")
        cover = round(pp - mp, 1)                     # 正=我投入不足

        perf = None                                   # >1=我相对更差
        p_rel = m_rel = None
        if same_metric and ps and ms and _pbase and _mbase:
            p_rel = ps / _pbase                       # 对标内部：该题材相对其基准
            m_rel = ms / _mbase                       # 我方内部：该题材相对其基准
            if m_rel:
                perf = round(p_rel / m_rel, 2)

        # 机会分：两种缺口各自归一后相加，避免量级不同的两个数直接相加失真。
        #   cover 用百分点（0–30 区间），perf 用 log2（每差一倍记 1 分，封顶 4 分）。
        cover_score = max(0.0, cover) / 5.0
        perf_score = 0.0
        if perf and perf > 1:
            import math
            perf_score = min(4.0, math.log2(perf)) / 2.0
        score = round(cover_score + perf_score, 2)

        if cover > 0 and (perf is None or perf <= 1.5):
            kind = "覆盖缺口"
        elif perf and perf > 1.5:
            kind = "表现缺口"
        elif cover > 0:
            kind = "覆盖缺口"
        else:
            kind = "已覆盖"

        out.append({
            "题材": n, "类型": kind,
            "对标占比%": pp, "我的占比%": mp,
            "差距百分点": cover,
            "对标分数中位": ps, "我的分数中位": ms,
            "表现差倍数": perf,
            "对标相对值": round(p_rel, 3) if p_rel else None,
            "我的相对值": round(m_rel, 3) if m_rel else None,
            "同量纲": bool(same_metric),
            "对标条数": p.get("条数") or 0,
            "对标博主数": p.get("博主数") or 0,
            "我的条数": m.get("条数") or 0,
            "机会分": score,
        })
    out.sort(key=lambda x: -x["机会分"])
    return out
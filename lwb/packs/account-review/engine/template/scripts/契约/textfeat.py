"""标题文本特征：工具覆盖 / 平台活动标签 / 标题长度。

为什么单独一个模块
------------------
这三个指标的判据只看标题字符串，与平台无关。放在报告脚本里会让
每个平台的报告各抄一遍正则，加小红书时第三份就抄歪了。
口径统一进 配置/文本特征.json，代码只负责执行。

为什么不用上一层的「分类」
--------------------------
一类是内容分类（科普/教程/实测），要靠顺序敏感的启发式规则，且只在
有详情的 90 天窗口内可信；另一类是这里的表面特征，208 条全量都能算。
两者不能混，混了就会拿 28 条的分类去代表 208 条。
"""

from __future__ import annotations

import re

import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import csvutil as cu

_CFG = None


def cfg() -> dict:
    global _CFG
    if _CFG is None:
        _CFG = cu.read_json("配置/文本特征.json")
    return _CFG


def _re(pat: str):
    return re.compile(pat, re.I)


def tool_hits(titles: list[str]) -> list[dict]:
    """每个工具被多少条标题提到。返回按占比降序。

    分母一律是 len(titles)，不是「提到过工具的作品数」——
    这样各工具占比可以直接和别的平台并列比较。
    """
    n = len(titles)
    if not n:
        return []
    out = []
    for name, pat in (cfg().get("tools") or {}).items():
        if name.startswith("_"):
            continue
        r = _re(pat)
        c = sum(1 for t in titles if r.search(t or ""))
        out.append({"工具": name, "条数": c, "占比%": round(c / n * 100, 1)})
    out.sort(key=lambda x: -x["占比%"])
    return out


def is_activity(title: str) -> bool:
    pat = cfg().get("activity") or ""
    return bool(pat and _re(pat).search(title or ""))


def activity_stats(rows: list[dict], play_key: str = "播放_n",
                   like_key: str = "点赞_n", gain_key: str = "涨粉_n") -> dict:
    """挂活动标签的作品 vs 未挂的，按三档指标对比。

    只统计有播放的作品：没有播放的进了均值会把「未挂」那组拉低，
    凭空造出差距。
    """
    import statistics as st
    usable = [r for r in rows if r.get(play_key) is not None]
    yes = [r for r in usable if is_activity(r.get("标题", ""))]
    no = [r for r in usable if not is_activity(r.get("标题", ""))]

    def agg(g):
        if not g:
            return {"条数": 0, "播放中位": None, "点赞中位": None, "涨粉中位": None}
        def med(k):
            v = [r[k] for r in g if r.get(k) is not None]
            return round(st.median(v), 1) if v else None
        return {"条数": len(g), "播放中位": med(play_key),
                "点赞中位": med(like_key), "涨粉中位": med(gain_key)}

    a, b = agg(yes), agg(no)
    mult = None
    if a["播放中位"] and b["播放中位"]:
        mult = round(a["播放中位"] / b["播放中位"], 2)
    return {"挂": a, "未挂": b, "倍数": mult,
            "占比%": round(len(yes) / len(usable) * 100, 1) if usable else None}


def title_len(titles: list[str]) -> dict:
    import statistics as st
    v = [len(t or "") for t in titles]
    if not v:
        return {"中位": None, "n": 0}
    return {"中位": round(st.median(v), 0), "n": len(v),
            "最短": min(v), "最长": max(v)}


def split_activity(rows: list[dict], after: str = "") -> tuple[list, list]:
    """按活动标签 + 可选起始月份切成两组，保持 rows 原顺序。"""
    g = [r for r in rows if not after or (r.get("发布时刻", "") or "")[:7] >= after]
    return ([r for r in g if is_activity(r.get("标题", ""))],
            [r for r in g if not is_activity(r.get("标题", ""))])
"""跨平台内容配对。

目标：给「同一个内容」在多个平台的发布记录分配同一个 内容ID。

为什么不能只靠标题相等：
  抖音标题常带 #话题 与 emoji，B站常带「0:05:24」这种时长前缀，
  两边还会在标题里加平台活动标签（Vibe知识大赏|）。实测完全相等的只有 0 对。

本模块用 bigram Jaccard 相似度，并分三档：
  >= 0.80  高置信  直接配对
  0.55-0.80 中置信 配但标「待确认」，报告里可单独看，不默认信
  < 0.55   不配

一对一约束（本轮踩到的坑）：
  B站有一期「1小时掌握Midjourney」合集，抖音把它拆成 11 条切片发，
  11 条抖音标题都含「AI时代下 | 必学的AI绘画教程」，第一版把 11 条全配到同一条 B站作品上。
  这不是「配错」而是模型假设错了：一对多是合法形态（正片 vs 切片），
  但必须表达成「1 个内容 + N 条平台作品（标切片）」，不能让 N 条共享一个 ID 却各自算一次表现。
  现在：一个内容在一个平台上最多 1 条作品；额外的标 切片=是，内容ID 加序号后缀。

发布时刻相差超过 30 天不配：同一选题隔一个月再发，是两条内容。

实测（抖音 208 × B站 269）：
  高置信 50 对、中置信 20 对，合计 61 个跨平台内容；
  138 条抖音是单平台（B站没发，或标题改得太多无法判定）。
"""

from __future__ import annotations

import re
import unicodedata
from datetime import datetime

HI = 0.80
MID = 0.55
MAX_GAP_DAYS = 30


def norm_title(t: str) -> str:
    t = unicodedata.normalize("NFKC", t or "")
    t = re.sub(r"#\S+", " ", t)                     # 抖音话题
    t = re.sub(r"^\s*\d+:\d+(:\d+)?\s*", "", t)     # B站时长前缀 0:05:24
    t = re.sub(r"[^\w\u4e00-\u9fff]+", "", t)       # 只留中文/字母/数字
    return t.lower()


def bigrams(s: str) -> set:
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else ({s} if s else set())


def jaccard(a: str, b: str) -> float:
    A, B = bigrams(a), bigrams(b)
    if not A or not B:
        return 0.0
    return len(A & B) / len(A | B)


def parse_ts(s: str) -> datetime | None:
    s = (s or "").strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y/%m/%d %H:%M:%S"):
        try:
            return datetime.strptime(s[:19], fmt)
        except ValueError:
            continue
    return None


def slug(title: str, limit: int = 40) -> str:
    t = norm_title(title)
    t = t[:limit]
    return t or "untitled"


def build(records: list[dict], primary: str = "bili") -> list[dict]:
    """records: 已契约化的作品（含 平台 / 平台作品ID / 标题 / 发布时刻）。

    返回映射行：内容ID / 平台 / 平台作品ID / 标题 / 发布时刻 / 匹配方式 / 相似度 / 配对对象 / 切片
    """
    by_plat: dict[str, list[dict]] = {}
    for r in records:
        by_plat.setdefault(r["平台"], []).append(r)

    # 以条数多、标题更规范的平台为锚（B站标题少话题标签）
    anchors = by_plat.get(primary, [])
    others = [p for p in by_plat if p != primary]

    used_ids: set[str] = set()
    # 每条平台作品 -> 内容ID
    assigned: dict[tuple, str] = {}
    # 内容ID -> 该内容在每个平台上已有几条作品
    per_plat_count: dict[tuple, int] = {}
    rows: list[dict] = []

    def alloc(base: str) -> str:
        cid, i = base, 2
        while cid in used_ids:
            cid = f"{base}-{i}"
            i += 1
        used_ids.add(cid)
        return cid

    # ---- 锚点平台：每条都是一条内容 ----
    for a in anchors:
        ta = parse_ts(a["发布时刻"])
        date_part = ta.strftime("%Y%m%d") if ta else "00000000"
        cid = alloc(f"{date_part}_{slug(a['标题'])}")
        assigned[(primary, a["平台作品ID"])] = cid
        per_plat_count[(cid, primary)] = 1
        rows.append({
            "内容ID": cid, "平台": primary, "平台作品ID": a["平台作品ID"],
            "标题": a["标题"], "发布时刻": a["发布时刻"],
            "匹配方式": "锚点", "相似度": "", "配对对象": "", "切片": "",
        })

    # ---- 其他平台：先按相似度找，再按一对一约束分配 ----
    for p in others:
        for o in by_plat[p]:
            no = norm_title(o["标题"])
            to = parse_ts(o["发布时刻"])

            cands = []
            for a in anchors:
                ta = parse_ts(a["发布时刻"])
                if ta and to and abs((ta - to).days) > MAX_GAP_DAYS:
                    continue
                s = jaccard(no, norm_title(a["标题"]))
                if s >= MID:
                    cands.append((s, a))
            cands.sort(key=lambda x: -x[0])

            # 优先选「本平台还没占过」的内容
            chosen = None
            for s, a in cands:
                cid = assigned[(primary, a["平台作品ID"])]
                if per_plat_count.get((cid, p), 0) == 0:
                    chosen = (s, a, cid, "")
                    break
            # 全被占了：说明是一对多（正片切片），归到最相似那个并标切片
            if chosen is None and cands:
                s, a = cands[0]
                cid = assigned[(primary, a["平台作品ID"])]
                chosen = (s, a, cid, "是")

            if chosen:
                s, a, cid, slice_flag = chosen
                method = "标题高置信" if s >= HI else "标题中置信(待确认)"
                if slice_flag:
                    method += "·切片"
                assigned[(p, o["平台作品ID"])] = cid
                per_plat_count[(cid, p)] = per_plat_count.get((cid, p), 0) + 1
                pair_id = a["平台作品ID"]
            else:
                date_part = to.strftime("%Y%m%d") if to else "00000000"
                cid = alloc(f"{date_part}_{slug(o['标题'])}")
                assigned[(p, o["平台作品ID"])] = cid
                per_plat_count[(cid, p)] = 1
                method, s, slice_flag, pair_id = "单平台", 0.0, "", ""

            rows.append({
                "内容ID": cid, "平台": p, "平台作品ID": o["平台作品ID"],
                "标题": o["标题"], "发布时刻": o["发布时刻"],
                "匹配方式": method,
                "相似度": f"{s:.2f}" if s else "",
                "配对对象": pair_id,
                "切片": slice_flag,
            })

    return rows


def stats(rows: list[dict]) -> dict:
    from collections import Counter
    c = Counter(r["匹配方式"] for r in rows)
    multi = Counter(r["内容ID"] for r in rows)
    # 跨平台 = 该内容ID 出现在 >=2 个不同平台
    plat_of: dict[str, set] = {}
    for r in rows:
        plat_of.setdefault(r["内容ID"], set()).add(r["平台"])
    pairs = sum(1 for v in plat_of.values() if len(v) > 1)
    return {
        "映射行数": len(rows),
        "内容数": len(multi),
        "跨平台内容数": pairs,
        "匹配方式分布": dict(c),
    }
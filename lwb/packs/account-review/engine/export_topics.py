#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""导出 topics.json：对标缺口 + 每条缺口的前三证据。

复用的就是报告层的口径：r_topics.load_peers / load_mine 与契约层的
topics.gaps / topic_table。分平台各自算分，绝不跨平台混算。

运行目录必须是导入后的项目根：

    python3 <pack>/engine/export_topics.py

产出：数据/契约/topics.json
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime

ROOT = os.getcwd()


def main():
    for rel in ("scripts/报告", "scripts/契约"):
        p = os.path.join(ROOT, rel)
        if p not in sys.path:
            sys.path.insert(0, p)

    import topics as TP
    import r_topics

    peers = r_topics.load_peers()
    mine = r_topics.load_mine()

    my_topics = {key: TP.topic_table(info["rows"], "播放_n", "标题") for key, info in mine.items()}
    results = {}

    for key, info in peers.items():
        table = TP.topic_table(info["rows"], "_分", "_题")
        mine_key = "douyin" if key == "youtube" else key
        gap_rows = TP.gaps(
            {x["题材"]: x for x in my_topics.get(mine_key, [])},
            {x["题材"]: x for x in table},
            same_metric=(info["score_col"] == ("互动量" if key == "douyin" else "播放量")),
        )
        top = [g for g in gap_rows if g["类型"] in ("覆盖缺口", "表现缺口")][:8]
        for gap in top:
            theme = gap["题材"]
            candidates = [r for r in info["rows"] if (r.get("题材") or "") == theme and r.get("_分") is not None]
            candidates.sort(key=lambda r: -(r.get("_分") or 0))
            evidence = []
            for row in candidates[:3]:
                evidence.append({
                    "作者": row.get("_作者") or "",
                    "标题": row.get("标题") or "",
                    "指标": info["score_col"],
                    "值": row.get("_分"),
                    "链接": row.get("链接") or row.get("作品链接") or row.get("视频链接") or "",
                })
            gap["证据"] = evidence
        results[key] = {
            "label": info["label"],
            "scoreKey": info["score_col"],
            "sameMetric": gap_rows[0]["同量纲"] if gap_rows else False,
            "gaps": top,
        }

    out = {
        "schema": "lwb.account-review.topics/1",
        "generatedAt": datetime.now().isoformat(timespec="seconds"),
        "sourceReport": "报告/对标选题报告.html",
        "note": "分平台各自算分，跨平台不比绝对值。每条缺口的前三证据按该平台指标降序取。",
        "platforms": results,
    }
    target = os.path.join(ROOT, "数据", "契约", "topics.json")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    tmp = target + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    os.replace(tmp, target)
    total = sum(len(v["gaps"]) for v in results.values())
    print(f"topics: {total} 条缺口 -> 数据/契约/topics.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())

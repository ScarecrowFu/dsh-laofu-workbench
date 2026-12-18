#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""导出 facts.json：页面与 AI 共用的机读事实。

从契约层与配置现算，不读平台原始 CSV，不重新发明口径 —— 所有数与报告层
用的 data.py / 契约状态 同源。运行目录必须是导入后的项目根：

    python3 <pack>/engine/export_facts.py

产出：数据/契约/facts.json
"""

from __future__ import annotations

import csv
import json
import os
import statistics as st
import sys
from datetime import date, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
# 回执反馈的读取端放在模板契约层，报告与 facts 共用同一份视图与指纹算法。
_RECEIPT_DIR = os.path.join(HERE, "template", "scripts", "契约")
if _RECEIPT_DIR not in sys.path:
    sys.path.insert(0, _RECEIPT_DIR)
try:
    import receipt_feedback as RF
except Exception as _receipt_import_error:  # pragma: no cover - 模板缺失时仍要导出基础 facts
    RF = None
    RECEIPT_IMPORT_ERROR = str(_receipt_import_error)
else:
    RECEIPT_IMPORT_ERROR = None


def read_csv(rel):
    p = os.path.join(os.getcwd(), rel)
    if not os.path.exists(p):
        return []
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def read_json(rel):
    p = os.path.join(os.getcwd(), rel)
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return {}


def num(value):
    """空 / 不可得 -> None；有值（含 0）-> float。"""
    if value is None:
        return None
    text = str(value).replace(",", "").strip()
    if text in ("", "-", "—", "不可得", "None", "null"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def median(values):
    values = [v for v in values if v is not None]
    return round(st.median(values), 1) if values else None


def total(values):
    values = [v for v in values if v is not None]
    return round(sum(values), 1) if values else None


def main():
    contract_state = read_json("数据/契约/契约状态.json")
    rows = read_csv("数据/契约/统一作品表.csv")
    phases = read_json("配置/运营阶段.json")
    current_from = phases.get("当前口径起点") or ""

    by_platform = {}
    for row in rows:
        by_platform.setdefault(row.get("平台") or "", []).append(row)

    facts = []
    platforms = {}

    def add(fid, label, value, sample=None, caveats=None, source=None):
        facts.append({
            "id": fid, "label": label, "value": value,
            "sample": sample, "caveats": caveats or [], "source": source or "契约层",
        })

    for key in ("douyin", "bili"):
        items = by_platform.get(key, [])
        published = [r for r in items if r.get("已发布") == "是"]
        with_play = [r for r in published if num(r.get("播放")) is not None]
        current = [r for r in with_play if (r.get("发布时刻") or "")[:10] >= current_from]
        state = (contract_state.get("平台") or {}).get(key) or {}
        account = state.get("账号") or {}
        fans = num(account.get("follower"))

        platforms[key] = {
            "label": "抖音" if key == "douyin" else "B站",
            "works": len(items),
            "published": len(published),
            "playMissing": len(published) - len(with_play),
            "playSum": total([num(r.get("播放")) for r in with_play]),
            "playMedian": median([num(r.get("播放")) for r in with_play]),
            "playMedianCurrent": median([num(r.get("播放")) for r in current]),
            "currentWorks": len(current),
            "fans": fans,
            "fansAt": account.get("fetched_at"),
            "netFansMedian": median([num(r.get("涨粉")) for r in with_play]),
        }

        add(f"{key}.works", f"{platforms[key]['label']}作品数", len(items), len(items), source="统一作品表.csv")
        add(f"{key}.published", f"{platforms[key]['label']}已发布条数", len(published), len(items), source="统一作品表.csv")
        add(f"{key}.play.sum", f"{platforms[key]['label']}播放合计", platforms[key]["playSum"], len(with_play),
            caveats=["有播放值的已发布作品才进分母，不等于全部作品"] if len(with_play) != len(published) else [])
        add(f"{key}.play.median.all", f"{platforms[key]['label']}播放中位（全部已发布）", platforms[key]["playMedian"], len(with_play))
        add(f"{key}.play.median.current", f"{platforms[key]['label']}复更后播放中位", platforms[key]["playMedianCurrent"],
            len(current), caveats=[f"只取 {current_from} 之后发布的作品"])
        add(f"{key}.fans", f"{platforms[key]['label']}粉丝", fans, None,
            caveats=[f"取账号快照 {platforms[key]['fansAt'] or '未知时间'}，不是当天实时值"])
        add(f"{key}.play.missing", f"{platforms[key]['label']}播放不可得条数", platforms[key]["playMissing"], len(published),
            caveats=["平台不返回，留空，不写 0，不进播放分母"])

    peers = {}
    for key, label, path, author_col, score_col in (
        ("douyin", "抖音", "数据/douyin-对标/视频清单.csv", "抖音昵称", "互动量"),
        ("bili", "B站", "数据/bili-对标/视频清单.csv", "博主", "穿透倍数"),
        ("youtube", "YouTube", "数据/youtube-对标/视频清单.csv", "博主", "穿透倍数"),
    ):
        peer_rows = read_csv(path)
        authors = {r.get(author_col) for r in peer_rows if r.get(author_col)}
        peers[key] = {"label": label, "works": len(peer_rows), "authors": len(authors), "scoreKey": score_col}
        add(f"peers.{key}.works", f"{label}对标作品数", len(peer_rows), len(peer_rows), source=path)
        add(f"peers.{key}.authors", f"{label}对标博主数", len(authors), len(peer_rows), source=path)

    snapshots = {}
    for key in ("douyin", "bili"):
        state_files = [
            f"数据/{key}/采集状态.json",
            f"数据/{key}/详情/采集状态.json",
            f"数据/{key}/评论/采集状态.json",
        ]
        state = {}
        for rel in state_files:
            data = read_json(rel)
            if data:
                state[rel] = {"日期": data.get("采集日"), "快照": data.get("快照"), "警告": data.get("警告") or []}
        snapshots[key] = state
    for key in ("douyin", "bili", "youtube"):
        data = read_json(f"数据/{key}-对标/采集状态.json")
        if data:
            snapshots[key + "-peers"] = {"日期": data.get("采集日"), "快照": data.get("快照"), "警告": data.get("警告") or []}

    warnings = list(contract_state.get("警告") or [])
    # ---- 回执反馈（只读派生；不进入 performance stats） ----
    if RF is not None:
        receipt_view = RF.load_view(os.getcwd())
        for entry in RF.facts_entries(receipt_view):
            add(entry["id"], entry["label"], entry["value"], entry.get("sample"),
                entry.get("caveats"), entry.get("source"))
        warnings.extend(receipt_view.get("warnings") or [])
    else:
        receipt_view = {
            "schema": "lwb.receipt-feedback-view/1", "status": "unavailable", "consumed": False,
            "summary": f"回执反馈读取模块不可用：{RECEIPT_IMPORT_ERROR}",
            "reasons": [f"回执反馈读取模块不可用：{RECEIPT_IMPORT_ERROR}"],
            "appliedCount": 0, "storedAppliedCount": 0, "stateCounts": {}, "stateBreakdown": [],
            "rows": [], "invalidRows": [], "relations": [], "relationSummary": {},
            "boundaries": [], "warnings": [f"回执反馈读取模块不可用：{RECEIPT_IMPORT_ERROR}"],
        }
        warnings.extend(receipt_view["warnings"])
    out = {
        "schema": "lwb.account-review.facts/1",
        "generatedAt": datetime.now().isoformat(timespec="seconds"),
        "phaseStart": current_from,
        "contractGeneratedAt": contract_state.get("生成时刻"),
        "snapshots": snapshots,
        "platforms": platforms,
        "peers": peers,
        "receiptFeedback": receipt_view,
        "facts": facts,
        "warnings": warnings,
    }
    target = os.path.join(os.getcwd(), "数据", "契约", "facts.json")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    tmp = target + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    os.replace(tmp, target)
    print(f"facts: {len(facts)} 条 -> 数据/契约/facts.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())

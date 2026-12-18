#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""消费已应用的回执反馈（M7 闭环的读取端）。

数据来源只有两份派生文件与只读的内容映射：

  <workspace>/state/receipt-feedback.json    人工确认回执的派生反馈（由网关写）
  <workspace>/project/数据/契约/回执映射.csv   同一份反馈的表格视图
  <workspace>/project/数据/契约/内容映射.csv   只读；用于核对反馈是否仍然成立

这里**不修改**任何文件，也不把回执状态混入表现统计。报告与 facts.json 只读取
本模块给出的「已消费」视图：

  - 没有 state/receipt-feedback.json            -> status = none
  - 内容映射.csv 的指纹与应用时不一致            -> status = stale（不消费）
  - 回执映射.csv 缺失/对不上，或条目对不上映射   -> status = inconsistent（不消费）
  - 指纹一致且逐条能对上                         -> status = applied（消费）

回执状态语义沿用 account-review-receipts.mjs：只有 published 是「回执显示已公开」，
scheduled / reviewing / submitted 只是发布流程进展，不能当已公开；任何状态都不
推出播放、点赞、评论、收藏、涨粉，也不代表平台长期状态。

用法（调试）：
  python3 scripts/契约/receipt_feedback.py [project_root] [--fingerprint]
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
from datetime import datetime

SCHEMA = "lwb.receipt-feedback/1"
VIEW_SCHEMA = "lwb.receipt-feedback-view/1"

# 与 account-review-receipts.mjs 的 RECEIPT_STATE_TEXT 保持一致。
STATE_TEXT = {
    "published": ("已公开", "平台回执显示已公开；仍只是回执记录，不是实时平台状态。"),
    "scheduled": ("已排期", "只说明已排期，不等于已公开。"),
    "reviewing": ("审核中", "只说明正在审核，不等于已公开。"),
    "submitted": ("已提交（待核实）", "只说明已提交或列表中有卡片，不等于已公开。"),
}
PLATFORM_NAMES = {
    "bili": "B站", "bilibili": "B站", "douyin": "抖音",
    "xiaohongshu": "小红书", "kuaishou": "快手", "wechat": "视频号", "youtube": "YouTube",
}
# 回执映射.csv 至少要有这些列；新增的切片/同内容作品列对旧文件是可选的。
SUPPLEMENT_REQUIRED = [
    "内容ID", "平台", "平台作品ID", "标题", "回执运行ID", "回执状态",
    "回执状态说明", "确认时间", "应用时间", "回执标题", "回执作品ID", "来源",
]
SUPPLEMENT_OPTIONAL = ["切片", "同内容作品"]

# 与 Node 端 mappingFingerprint 的字段和截断长度一一对应。
_FINGERPRINT_FIELDS = [
    ("内容ID", 300, "contentId"),
    ("平台", 30, "platform"),
    ("平台作品ID", 200, "workId"),
    ("标题", 300, "title"),
    ("发布时刻", 80, "publishedAt"),
    ("匹配方式", 80, "matchMethod"),
    ("相似度", 40, "similarity"),
    ("切片", 20, "slice"),
]


def _js_slice(value: str, limit: int) -> str:
    """按 UTF-16 code unit 截断，和 JavaScript String.prototype.slice 对齐。"""
    raw = value.encode("utf-16-le", "surrogatepass")
    if len(raw) <= limit * 2:
        return value
    return raw[: limit * 2].decode("utf-16-le", "ignore")


def _text(value, limit: int = 300) -> str:
    """与 account-review-receipts.mjs 的 text() 一致：折叠空白、trim、截断。"""
    if value is None:
        return ""
    return _js_slice(re.sub(r"\s+", " ", str(value)).strip(), limit)


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _read_csv_dicts(path: str) -> tuple[list[dict], list[str], bool]:
    """读 CSV；返回 (行, 列名, 是否读成功)。不存在时返回空。"""
    try:
        with open(path, "r", encoding="utf-8-sig", newline="") as handle:
            reader = csv.DictReader(handle)
            columns = [(_text(name, 80)) for name in (reader.fieldnames or [])]
            rows = []
            for raw in reader:
                if raw is None:
                    continue
                rows.append({_text(k, 80): (v if v is not None else "") for k, v in raw.items() if k is not None})
            return rows, columns, True
    except FileNotFoundError:
        return [], [], False


def parse_mapping_text(csv_text: str) -> tuple[list[dict], list[str]]:
    """解析 内容映射.csv 的文本（与账号复盘 Node 端 parseMappingCsv 等价）。"""
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff"), newline=""))
    columns = [_text(name, 80) for name in (reader.fieldnames or [])]
    out = []
    for raw in reader:
        if raw is None:
            continue
        record = {_text(k, 80): (v if v is not None else "") for k, v in raw.items() if k is not None}
        content_id = _text(record.get("内容ID", ""), 300)
        work_id = _text(record.get("平台作品ID", ""), 200)
        if not content_id or not work_id:
            continue
        out.append({
            "contentId": content_id,
            "platform": _text(record.get("平台", ""), 30),
            "workId": work_id,
            "title": _text(record.get("标题", ""), 300),
            "publishedAt": _text(record.get("发布时刻", ""), 80),
            "matchMethod": _text(record.get("匹配方式", ""), 80),
            "similarity": _text(record.get("相似度", ""), 40),
            "slice": _text(record.get("切片", ""), 20),
            "pairObject": _text(record.get("配对对象", ""), 300),
        })
    return out, columns


def read_mapping(project_root: str = ".") -> tuple[list[dict], dict]:
    path = os.path.join(project_root, "数据", "契约", "内容映射.csv")
    try:
        with open(path, "r", encoding="utf-8-sig", newline="") as handle:
            text = handle.read()
    except FileNotFoundError:
        return [], {"exists": False, "columns": [], "hasSliceColumn": False, "hasPairColumn": False}
    rows, columns = parse_mapping_text(text)
    return rows, {
        "exists": True,
        "columns": columns,
        "hasSliceColumn": "切片" in columns,
        "hasPairColumn": "配对对象" in columns,
    }


def mapping_fingerprint(rows: list[dict]) -> str:
    """Node 端 mappingFingerprint 的 Python 等价实现。

    Node 用 Array.prototype.sort 的默认比较（UTF-16 code unit 字典序），
    所以这里按 utf-16-be 字节排序，而不是按 Unicode 码点。
    """
    parts = []
    for row in rows:
        parts.append("\u0001".join(str(row.get(key, "") or "") for _, _, key in _FINGERPRINT_FIELDS))
    parts.sort(key=lambda value: value.encode("utf-16-be", "surrogatepass"))
    return "sha256:" + hashlib.sha256("\u0002".join(parts).encode("utf-8")).hexdigest()


def _receipt_state(state) -> tuple[str, str, str]:
    key = _text(state, 30)
    if not key:
        return "unknown", "未知", "回执状态未知，不能当作发布证据。"
    if key in STATE_TEXT:
        label, note = STATE_TEXT[key]
        return key, label, note
    return key, key, f"回执状态为 {key}，不能当作已公开的证据。"


def _platform_name(platform: str) -> str:
    return PLATFORM_NAMES.get(platform, platform or "—")


def _row_state(row: dict) -> str:
    state, _, _ = _receipt_state(row.get("receiptState"))
    return state


def _build_relations(mapping_rows: list[dict], applied_rows: list[dict]) -> tuple[list[dict], dict]:
    """从 内容映射.csv 构造「内容ID -> 多条平台作品」关系；回执只附加状态，不新建关系。"""
    by_content: dict[str, list[dict]] = {}
    for row in mapping_rows:
        by_content.setdefault(row["contentId"], []).append(row)

    receipt_by_work: dict[tuple, list[dict]] = {}
    receipt_by_content: dict[str, list[dict]] = {}
    for row in applied_rows:
        key = (row.get("contentId"), row.get("platform"), row.get("workId"))
        receipt_by_work.setdefault(key, []).append(row)
        receipt_by_content.setdefault(row.get("contentId") or "", []).append(row)

    relations = []
    multi_work_contents = 0
    slice_rows = 0
    slice_contents = 0
    content_count = 0
    receipt_linked_contents = 0
    multi_receipt_contents = 0
    for content_id, rows in by_content.items():
        content_count += 1
        works = []
        for row in rows:
            work_receipts = receipt_by_work.get((content_id, row["platform"], row["workId"]), [])
            if work_receipts:
                state_key, state_label, state_note = _receipt_state(work_receipts[0].get("receiptState"))
            else:
                state_key, state_label, state_note = "unknown", "", ""
            works.append({
                "platform": row["platform"],
                "platformName": _platform_name(row["platform"]),
                "workId": row["workId"],
                "title": row["title"],
                "publishedAt": row["publishedAt"],
                "matchMethod": row["matchMethod"],
                "similarity": row["similarity"],
                "slice": row.get("slice", ""),
                "isSlice": row.get("slice", "") == "是",
                "pairObject": row.get("pairObject", ""),
                "receiptState": state_key if receipt_by_work.get((content_id, row["platform"], row["workId"])) else None,
                "receiptStateLabel": state_label or None,
                "receiptStateNote": state_note or None,
                "runIds": [r.get("runId") for r in receipt_by_work.get((content_id, row["platform"], row["workId"]), [])],
            })
        is_multi = len(works) > 1
        has_slice = any(work["isSlice"] for work in works)
        receipts = receipt_by_content.get(content_id, [])
        if is_multi:
            multi_work_contents += 1
        if has_slice:
            slice_contents += 1
        slice_rows += sum(1 for work in works if work["isSlice"])
        if receipts:
            receipt_linked_contents += 1
        if len(receipts) > 1:
            multi_receipt_contents += 1
        if is_multi or has_slice or receipts:
            relations.append({
                "contentId": content_id,
                "title": works[0]["title"],
                "works": works,
                "workCount": len(works),
                "sliceCount": sum(1 for work in works if work["isSlice"]),
                "oneToMany": is_multi,
                "hasSlice": has_slice,
                "receipts": [{
                    "runId": r.get("runId"), "platform": r.get("platform"),
                    "platformName": _platform_name(r.get("platform", "")),
                    "workId": r.get("workId"), "slice": r.get("slice", ""),
                    "receiptState": _row_state(r),
                    "receiptStateLabel": _receipt_state(r.get("receiptState"))[1],
                    "confirmedAt": r.get("confirmedAt"), "appliedAt": r.get("appliedAt"),
                    "source": r.get("source"),
                } for r in receipts],
                "receiptCount": len(receipts),
            })
    relations.sort(key=lambda item: item["contentId"])
    summary = {
        "contentCount": content_count,
        "mappingRows": len(mapping_rows),
        "multiWorkContents": multi_work_contents,
        "sliceRows": slice_rows,
        "sliceContents": slice_contents,
        "receiptLinkedContents": receipt_linked_contents,
        "multiReceiptContents": multi_receipt_contents,
        "relationCount": len(relations),
    }
    return relations, summary


def _state_breakdown(rows: list[dict]) -> tuple[dict, list[dict]]:
    counts: dict[str, int] = {}
    for row in rows:
        key = _row_state(row)
        counts[key] = counts.get(key, 0) + 1
    breakdown = []
    for key in ("published", "scheduled", "reviewing", "submitted"):
        label, note = STATE_TEXT[key]
        breakdown.append({"state": key, "label": label, "note": note, "count": counts.get(key, 0)})
    if counts.get("unknown"):
        breakdown.append({
            "state": "unknown", "label": "未知", "count": counts["unknown"],
            "note": "回执状态缺失或无法识别，不能当作发布证据。",
        })
    known = set(STATE_TEXT) | {"unknown"}
    for key in sorted(k for k in counts if k not in known):
        breakdown.append({
            "state": key, "label": key, "count": counts[key],
            "note": f"回执状态为 {key}，不能当作已公开的证据。",
        })
    return counts, breakdown


def _validate_supplement(project_root: str, stored_applied: list[dict], mapping_by_key: dict) -> list[str]:
    """核对 回执映射.csv 与 state/receipt-feedback.json 是否一致。返回问题列表。"""
    problems: list[str] = []
    path = os.path.join(project_root, "数据", "契约", "回执映射.csv")
    rows, columns, ok = _read_csv_dicts(path)
    if not ok:
        return ["数据/契约/回执映射.csv 不存在；与 state/receipt-feedback.json 不一致，请重新应用已确认回执。"]
    missing_cols = [name for name in SUPPLEMENT_REQUIRED if name not in columns]
    if missing_cols:
        return [f"数据/契约/回执映射.csv 缺少列：{'、'.join(missing_cols)}；无法作为已应用回执的审计副本。"]
    by_run = {}
    for row in rows:
        run_id = _text(row.get("回执运行ID", ""), 80)
        if run_id and run_id not in by_run:
            by_run[run_id] = row
    stored_runs = {_text(row.get("runId", ""), 80) for row in stored_applied}
    csv_runs = set(by_run)
    if stored_runs != csv_runs:
        problems.append(
            f"回执映射.csv 的运行ID集合与 state/receipt-feedback.json 不一致"
            f"（反馈 {len(stored_runs)} 条，CSV {len(csv_runs)} 条，"
            f"仅反馈 {len(stored_runs - csv_runs)}，仅 CSV {len(csv_runs - stored_runs)}）。"
        )
        return problems
    for row in stored_applied:
        run_id = _text(row.get("runId", ""), 80)
        csv_row = by_run.get(run_id) or {}
        expected = {
            "内容ID": _text(row.get("contentId", ""), 300),
            "平台": _text(row.get("platform", ""), 30),
            "平台作品ID": _text(row.get("workId", ""), 200),
            "回执状态": _text(row.get("receiptState", ""), 30),
        }
        for column, value in expected.items():
            got = _text(csv_row.get(column, ""), 300)
            if got != value:
                problems.append(
                    f"回执映射.csv 与反馈不一致：运行 {run_id or '—'} 的「{column}」是「{got or '—'}」，"
                    f"反馈记录为「{value or '—'}」。"
                )
                break
        else:
            if "切片" in columns:
                mapping_row = mapping_by_key.get((row.get("contentId"), row.get("platform"), row.get("workId"))) or {}
                if _text(csv_row.get("切片", ""), 20) != _text(mapping_row.get("slice", ""), 20):
                    problems.append(f"回执映射.csv 的「切片」列与当前 内容映射.csv 不一致（运行 {run_id}）。")
        if len(problems) >= 8:
            break
    return problems


def load_view(project_root: str = ".") -> dict:
    """只读加载并核对已应用回执反馈，返回报告/facts 共用的可审计视图。"""
    project_root = os.path.abspath(project_root or ".")
    workspace = os.path.dirname(project_root)
    feedback_path = os.path.join(workspace, "state", "receipt-feedback.json")
    mapping_rows, mapping_meta = read_mapping(project_root)
    fingerprint = mapping_fingerprint(mapping_rows)
    mapping_index = {(r["contentId"], r["platform"], r["workId"]): r for r in mapping_rows}

    reasons: list[str] = []
    invalid_rows: list[dict] = []
    stored = None
    stored_error = None
    status = "none"
    consumed = False
    applied_rows: list[dict] = []
    stored_applied: list[dict] = []

    if os.path.exists(feedback_path):
        try:
            with open(feedback_path, "r", encoding="utf-8") as handle:
                stored = json.load(handle)
        except (OSError, json.JSONDecodeError) as exc:
            stored_error = f"state/receipt-feedback.json 读取失败：{exc}"
        if stored is not None and (not isinstance(stored, dict) or stored.get("schema") != SCHEMA):
            stored_error = "state/receipt-feedback.json 不是有效的 lwb.receipt-feedback/1 文档。"
            stored = None

    if stored_error:
        status = "inconsistent"
        reasons.append(stored_error)
    elif stored is None:
        status = "none"
    else:
        stored_applied = [row for row in stored.get("applied", []) if isinstance(row, dict)]
        stored_fp = _text(stored.get("mappingFingerprint", ""), 200)
        if stored_fp != fingerprint:
            status = "stale"
            reasons.append(
                "当前 内容映射.csv 的指纹与应用回执反馈时记录的不一致（内容映射在应用后已变化）；"
                "旧反馈已过期，未消费。请重新对账并重新应用已确认回执。"
            )
        else:
            seen: set[tuple] = set()
            for row in stored_applied:
                run_id = _text(row.get("runId", ""), 80)
                content_id = _text(row.get("contentId", ""), 300)
                platform = _text(row.get("platform", ""), 30)
                work_id = _text(row.get("workId", ""), 200)
                state_key, state_label, state_note = _receipt_state(row.get("receiptState"))
                source = _text(row.get("source", ""), 40)
                issue = ""
                mapping_row = None
                if not run_id:
                    issue = "缺少回执运行ID。"
                elif not content_id or not platform or not work_id:
                    issue = "缺少 内容ID / 平台 / 平台作品ID。"
                elif source and source != "human-confirmed":
                    issue = f"来源「{source}」不是人工确认（human-confirmed）。"
                else:
                    mapping_row = mapping_index.get((content_id, platform, work_id))
                    if mapping_row is None:
                        issue = "当前 内容映射.csv 里找不到这条 内容ID + 平台 + 平台作品ID；映射已变化或对应关系失效。"
                valid = bool(mapping_row) and not issue
                if not valid:
                    invalid_rows.append({
                        "runId": run_id or None, "contentId": content_id or None,
                        "platform": platform or None, "workId": work_id or None,
                        "code": "row-invalid", "reason": issue,
                    })
                key = (run_id, content_id, platform, work_id)
                if key in seen:
                    invalid_rows.append({
                        "runId": run_id or None, "contentId": content_id or None,
                        "platform": platform or None, "workId": work_id or None,
                        "code": "duplicate-row", "reason": "同一条回执运行在反馈里出现了多次。",
                    })
                seen.add(key)
                applied_rows.append({
                    "runId": run_id,
                    "contentId": content_id,
                    "platform": platform,
                    "platformName": _platform_name(platform),
                    "title": _text(row.get("title", ""), 300),
                    "workId": work_id,
                    "slice": _text((mapping_row or {}).get("slice", row.get("slice", "")), 20),
                    "pairObject": _text((mapping_row or {}).get("pairObject", ""), 300),
                    "receiptState": state_key,
                    "receiptStateLabel": state_label,
                    "receiptStateNote": state_note,
                    "receiptTitle": _text(row.get("receiptTitle", ""), 240) or None,
                    "receiptWorkId": _text(row.get("receiptWorkId", ""), 200) or None,
                    "receiptObservedAt": _text(row.get("receiptObservedAt", ""), 50) or None,
                    "confirmedAt": _text(row.get("confirmedAt", ""), 50) or None,
                    "appliedAt": _text(row.get("appliedAt", ""), 50) or None,
                    "source": source or None,
                    "valid": valid,
                    "consumed": False,
                    "suggestion": None,
                    "canProve": [],
                    "cannotProve": [],
                })
            supplement_problems = _validate_supplement(project_root, stored_applied, mapping_index)
            if invalid_rows:
                reasons.append(f"state/receipt-feedback.json 有 {len(invalid_rows)} 条已应用条目对不上当前 内容映射.csv。")
            if supplement_problems:
                reasons.extend(supplement_problems[:8])
            if invalid_rows or supplement_problems:
                status = "inconsistent"
            else:
                status = "applied"
                consumed = True

    # 合并 feedback 里的逐条建议（能证明 / 不能证明）
    if consumed and stored is not None:
        suggestions = {(_text(item.get("runId", ""), 80), _text(item.get("contentId", ""), 300)): item
                       for item in stored.get("feedback", []) if isinstance(item, dict)}
        fallback_cannot = [
            "不能证明播放、点赞、评论、涨粉等表现数据；这里不引用也不推算任何表现数字。",
            "不能证明这是唯一对应或不是切片；对应关系来自人工确认。",
        ]
        for row in applied_rows:
            item = suggestions.get((row["runId"], row["contentId"])) or {}
            row["suggestion"] = _text(item.get("suggestion", ""), 600) or None
            row["canProve"] = [str(line) for line in (item.get("canProve") or [])]
            row["cannotProve"] = [str(line) for line in (item.get("cannotProve") or [])]
            if not row["cannotProve"]:
                row["cannotProve"] = list(fallback_cannot)
            row["consumed"] = True
            if not row["canProve"]:
                row["canProve"] = [
                    f"人工确认：复盘内容 {row['contentId']} ↔ {row['platformName']} 作品 {row['workId']}（回执 {row['runId']}）。"
                ]
            if row["receiptState"] == "published":
                row["canProve"].append("回执记录状态为 published（已公开）；仍是回执记录，不是平台实时状态。")
            elif row["receiptState"] == "unknown":
                row["cannotProve"].append("回执状态未知，不能作为发布证据。")
            else:
                row["cannotProve"].append(f"回执状态 {row['receiptState']} 不等于已公开，不能当作发布成功。")
            if row["slice"] == "是":
                row["canProve"].append("内容映射.csv 把这条平台作品标为切片（切片=是）。")

    state_counts, state_breakdown = _state_breakdown(applied_rows)
    relations, relation_summary = _build_relations(mapping_rows, applied_rows if consumed else [])
    relation_summary["hasSliceColumn"] = mapping_meta.get("hasSliceColumn", False)
    relation_summary["hasPairColumn"] = mapping_meta.get("hasPairColumn", False)

    boundaries = [
        "回执状态只作发布流程证据：published 只表示回执记录为已公开；scheduled / reviewing / submitted / 未知不等于已公开，不能当作发布成功。",
        "回执反馈不包含播放、点赞、评论、收藏、涨粉等表现数据；报告与 facts 不据此计算或推断表现，表现数字仍只来自统一作品表.csv 的实测字段。",
        "人工确认只证明对应关系经人确认，不证明唯一对应，也不代表平台长期状态；同一内容的多条平台作品/切片按下表逐条列示。",
        "回执反馈是派生结果：不改写 内容映射.csv、统一作品表.csv、旧库或报告里的表现统计。",
    ]
    if not mapping_meta.get("hasSliceColumn"):
        boundaries.append("当前 内容映射.csv 缺少「切片」列，无法识别切片标记；本报告不推断切片关系。")
    if relation_summary["multiWorkContents"] == 0 and relation_summary["sliceRows"] == 0:
        boundaries.append(
            "当前 内容映射.csv 没有同一内容多条作品的行，也没有「切片=是」的行："
            "本期没有一对多或切片关系可展示（不推断平台上是否存在切片）。"
        )
    if consumed:
        nons = sum(n for key, n in state_counts.items() if key != "published")
        if nons:
            boundaries.append(f"已应用回执里有 {nons} 条状态不是 published，均未当作已公开。")
    elif stored is not None and not consumed:
        boundaries.append("已应用回执反馈因过期/不一致未被消费；其中的回执状态不作为发布证据，也不计入已应用条数。")

    if status == "none":
        summary = "还没有应用任何回执反馈（state/receipt-feedback.json 不存在）；回执状态不进入本报告。"
    elif status == "applied":
        summary = f"已消费 {len(applied_rows)} 条人工确认回执反馈；其中回执显示已公开 {state_counts.get('published', 0)} 条，其余 {len(applied_rows) - state_counts.get('published', 0)} 条不是已公开证据。"
    elif status == "stale":
        summary = f"已应用回执反馈已过期，未消费（存储 {len(stored_applied)} 条，已消费 0 条）。"
    else:
        summary = f"已应用回执反馈与当前映射不一致，未消费（存储 {len(stored_applied)} 条，已消费 0 条）。"

    warnings = list(reasons)
    out = {
        "schema": VIEW_SCHEMA,
        "generatedAt": _now(),
        "status": status,
        "consumed": consumed,
        "summary": summary,
        "reasons": reasons,
        "appliedCount": len(applied_rows) if consumed else 0,
        "storedAppliedCount": len(stored_applied),
        "stateCounts": state_counts,
        "stateBreakdown": state_breakdown,
        "rows": applied_rows,
        "invalidRows": invalid_rows,
        "provenance": {
            "feedbackFile": "state/receipt-feedback.json",
            "supplementFile": "数据/契约/回执映射.csv",
            "mappingFile": "数据/契约/内容映射.csv",
            "feedbackGeneratedAt": _text(stored.get("generatedAt", ""), 60) if isinstance(stored, dict) else None,
            "storedMappingFingerprint": _text(stored.get("mappingFingerprint", ""), 200) if isinstance(stored, dict) else None,
            "currentMappingFingerprint": fingerprint,
            "mappingRows": len(mapping_rows),
        },
        "mapping": {
            "exists": mapping_meta.get("exists", False),
            "rows": len(mapping_rows),
            "contentCount": relation_summary["contentCount"],
            "fingerprint": fingerprint,
            "hasSliceColumn": mapping_meta.get("hasSliceColumn", False),
            "hasPairColumn": mapping_meta.get("hasPairColumn", False),
        },
        "relations": relations,
        "relationSummary": relation_summary,
        "boundaries": boundaries,
        "warnings": warnings,
    }
    return out


def facts_entries(view: dict) -> list[dict]:
    """把回执反馈视图折成 facts.json 的 facts 条目；不混入任何表现指标。"""
    applied = view.get("appliedCount", 0)
    counts = view.get("stateCounts") or {}
    published = counts.get("published", 0) if view.get("consumed") else 0
    not_published = max(0, applied - published)
    rs = view.get("relationSummary") or {}
    out = [
        {
            "id": "receipts.applied",
            "label": "已消费回执关联",
            "value": applied,
            "sample": view.get("storedAppliedCount", 0),
            "caveats": ["只统计已应用并通过映射校验的人工确认回执；不是表现数据"],
            "source": "state/receipt-feedback.json + 数据/契约/回执映射.csv",
        },
        {
            "id": "receipts.published",
            "label": "回执显示已公开",
            "value": published,
            "sample": applied,
            "caveats": ["published 仅是回执记录状态，不是平台实时状态"], 
            "source": "state/receipt-feedback.json",
        },
        {
            "id": "receipts.notPublished",
            "label": "回执未确认已公开",
            "value": not_published,
            "sample": applied,
            "caveats": ["scheduled / reviewing / submitted / 未知 只说明发布流程进展，不能当作已公开"], 
            "source": "state/receipt-feedback.json",
        },
        {
            "id": "receipts.oneToMany",
            "label": "一对多内容数",
            "value": rs.get("multiWorkContents", 0),
            "sample": rs.get("contentCount", 0),
            "caveats": ["按 内容映射.csv 的 内容ID 分组；只说明映射里有多条平台作品，不推断缺失关系"],
            "source": "数据/契约/内容映射.csv",
        },
        {
            "id": "receipts.slices",
            "label": "切片映射行数",
            "value": rs.get("sliceRows", 0),
            "sample": rs.get("mappingRows", 0),
            "caveats": ["只说明映射的「切片」列标为是；映射缺列或未标时不推断切片"],
            "source": "数据/契约/内容映射.csv",
        },
    ]
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("project_root", nargs="?", default=".")
    parser.add_argument("--fingerprint", action="store_true")
    args = parser.parse_args()
    if args.fingerprint:
        mapping, _meta = read_mapping(args.project_root)
        print(mapping_fingerprint(mapping))
    else:
        print(json.dumps(load_view(args.project_root), ensure_ascii=False, indent=1))

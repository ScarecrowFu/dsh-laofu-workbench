# -*- coding: utf-8 -*-
"""报告中的「回执反馈与一对多切片地图」区块。

只消费 receipt_feedback.load_view() 的结果：没有已应用反馈、反馈过期或与
内容映射/回执映射.csv 对不上时，明确写「未消费」，绝不用回执状态去填表现
统计，也不把 submitted / scheduled 写成已公开。
"""

from __future__ import annotations

import html
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "契约"))

import theme as T
import receipt_feedback as RF


def esc(value) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def load(project_root: str | None = None) -> dict:
    root = project_root or os.path.dirname(os.path.dirname(HERE))
    return RF.load_view(root)


def _state_label(key: str) -> str:
    if key in RF.STATE_TEXT:
        return RF.STATE_TEXT[key][0]
    return "未知" if key in ("", "unknown", None) else key


def _state_note(key: str) -> str:
    if key in RF.STATE_TEXT:
        return RF.STATE_TEXT[key][1]
    if key in ("", "unknown", None):
        return "回执状态未知，不能当作发布证据。"
    return f"回执状态为 {key}，不能当作已公开的证据。"


def _filter(view: dict, platform: str | None):
    rows = [row for row in view.get("rows", []) if platform is None or row.get("platform") == platform]
    consumed = [row for row in rows if row.get("consumed")]
    relations = [
        rel for rel in view.get("relations", [])
        if platform is None or any(work.get("platform") == platform for work in rel.get("works", []))
    ]
    return rows, consumed, relations


def _status_block(view: dict, platform: str | None) -> str:
    status = view.get("status")
    name = RF.PLATFORM_NAMES.get(platform or "", "全平台")
    out = []
    reasons = view.get("reasons") or []
    if status == "none":
        out.append(T.finding(
            "<b>本期没有已应用的回执反馈。</b> 还没有生成或还没有应用 "
            "<code>state/receipt-feedback.json</code>。"
            "因此本报告不包含任何回执状态证据：不写已公开/未公开，也不用回执推断表现。"
            "下方的一对多与切片地图只来自 <code>内容映射.csv</code>。", "warn"))
    elif status == "stale":
        out.append(T.finding(
            "<b>已应用的回执反馈已过期，本期不消费。</b> "
            "存储着 %d 条已应用回执，但当前 <code>内容映射.csv</code> 与当时记录的映射指纹不一致；"
            "本报告将其视为过期证据，不计入已应用条数、不当作发布证据。"
            "请回到「账号复盘 → 复盘 → 发布回执对账」重新对账并重新应用后再生成报告。"
            % view.get("storedAppliedCount", 0)
            + _reason_list(reasons), "bad"))
    elif status == "inconsistent":
        out.append(T.finding(
            "<b>已应用的回执反馈与当前映射/回执映射.csv 不一致，本期不消费。</b> "
            "存储着 %d 条已应用回执，但逐条校验没有通过；本报告不把它当作发布证据，"
            "已消费条数记为 0。请重新应用已确认回执后再生成报告。"
            % view.get("storedAppliedCount", 0)
            + _reason_list(reasons)
            + _invalid_list(view.get("invalidRows") or []), "bad"))
    elif status == "applied":
        consumed = [row for row in view.get("rows", []) if row.get("consumed") and (platform is None or row.get("platform") == platform)]
        if consumed:
            out.append(T.finding(
                f"<b>已消费 {len(consumed)} 条人工确认的回执反馈（{esc(name)}）。</b>"
                "每条都写明：人工确认了什么、回执当前记录的状态、能证明与不能证明什么。"
                "这些只是发布流程证据，不是播放/互动/涨粉数据。", ""))
        else:
            out.append(T.finding(
                f"<b>已应用的回执反馈里没有 {esc(name)} 的记录。</b> "
                "本期报告不为这个平台写回执状态；下方切片关系仍按 内容映射.csv 展示。", "warn"))
    return "".join(out)


def _reason_list(reasons: list[str]) -> str:
    if not reasons:
        return ""
    items = "".join(f"<li>{esc(reason)}</li>" for reason in reasons[:8])
    return f'<ul style="margin:8px 0 0;padding-left:20px">{items}</ul>'


def _invalid_list(rows: list[dict]) -> str:
    if not rows:
        return ""
    items = "".join(
        "<li>%s · %s · 回执 %s：%s</li>" % (
            esc(row.get("contentId") or "—"), esc(row.get("platform") or "—"),
            esc(row.get("runId") or "—"), esc(row.get("reason") or row.get("code") or ""),
        )
        for row in rows[:8]
    )
    return f'<div style="margin-top:8px"><b>未通过的条目</b><ul style="margin:4px 0 0;padding-left:20px">{items}</ul></div>'


def _receipt_table(consumed: list[dict]) -> str:
    headers = ["内容ID", "平台", "平台作品ID", "标题", "回执运行ID", "回执状态", "切片", "确认时间", "应用时间", "来源"]
    rows = []
    for row in consumed:
        state = row.get("receiptState")
        state_html = "<b>%s</b><br><span style=\"color:#64748b;font-size:12px\">%s</span>" % (
            esc(row.get("receiptStateLabel") or _state_label(state)), esc(state or "unknown"))
        source = row.get("source") or ""
        source_label = "人工确认" if source == "human-confirmed" else (source or "—")
        rows.append([
            f"<code>{esc(row.get('contentId'))}</code>",
            esc(row.get("platformName") or RF.PLATFORM_NAMES.get(row.get("platform") or "", row.get("platform"))),
            f"<code>{esc(row.get('workId'))}</code>",
            esc(row.get("title")),
            f"<code>{esc(row.get('runId'))}</code>",
            state_html,
            "是" if row.get("slice") == "是" else "—",
            esc(row.get("confirmedAt") or "—"),
            esc(row.get("appliedAt") or "—"),
            esc(source_label),
        ])
    return T.table(headers, rows, numeric={6})


def _state_semantics(consumed: list[dict]) -> str:
    counts: dict[str, int] = {}
    for row in consumed:
        key = row.get("receiptState") or "unknown"
        counts[key] = counts.get(key, 0) + 1
    rows = []
    for key, count in sorted(counts.items(), key=lambda item: (-item[1], item[0])):
        can = "可作「回执显示已公开」记录（不是实时状态）" if key == "published" else "不能当作已公开"
        rows.append([f"<b>{esc(_state_label(key))}</b> <code>{esc(key)}</code>", esc(_state_note(key)), str(count), can])
    return T.table(["回执状态", "含义", "条数", "能否当作已公开"], rows, numeric={2})


def _evidence_details(consumed: list[dict]) -> str:
    can: list[str] = []
    cannot: list[str] = []
    for row in consumed:
        for line in row.get("canProve") or []:
            if line not in can:
                can.append(line)
        for line in row.get("cannotProve") or []:
            if line not in cannot:
                cannot.append(line)
    if not can and not cannot:
        return ""
    limit = 12
    can_html = "".join(f"<li>{esc(line)}</li>" for line in can[:limit])
    cannot_html = "".join(f"<li>{esc(line)}</li>" for line in cannot[:limit])
    more = ""
    if len(can) > limit or len(cannot) > limit:
        more = '<p class="cap">逐条完整的能证明/不能证明见 facts.json 的 receiptFeedback.rows。</p>'
    return ('<div class="finding warn" style="margin-top:16px">'
            '<b>能证明 / 不能证明</b>'
            f'<div style="margin-top:6px"><b>能证明：</b><ul style="margin:4px 0 0;padding-left:20px">{can_html}</ul></div>'
            f'<div style="margin-top:6px"><b>不能证明：</b><ul style="margin:4px 0 0;padding-left:20px">{cannot_html}</ul></div>'
            f'{more}</div>')


def _relation_map(view: dict, platform: str | None, relations: list[dict]) -> str:
    rs = view.get("relationSummary") or {}
    summary = (
        f"内容映射 {rs.get('mappingRows', 0)} 行 / {rs.get('contentCount', 0)} 个内容："
        f"同一内容多条平台作品 {rs.get('multiWorkContents', 0)} 个，切片行 {rs.get('sliceRows', 0)} 条，"
        f"已应用回执涉及 {rs.get('receiptLinkedContents', 0)} 个内容。"
    )
    out = [f'<p class="cap">{esc(summary)}</p>']
    name = RF.PLATFORM_NAMES.get(platform or "", "全平台")
    if not relations:
        extra = "当前 内容映射.csv 没有同一内容多条作品的行，也没有「切片=是」的行。" \
            if rs.get("multiWorkContents", 0) == 0 and rs.get("sliceRows", 0) == 0 else ""
        if platform and rs.get("multiWorkContents", 0) + rs.get("sliceRows", 0) > 0:
            extra = f"映射里的一对多/切片关系没有涉及 {name} 的行。"
        out.append(T.finding(
            f"<b>本期没有可展示的{(' ' + esc(name) + ' ') if platform else ''}一对多/切片关系。</b> {esc(extra)}"
            "这只代表 内容映射.csv 里没有记录，不代表平台上不存在切片；报告不据此推断。", "warn"))
    else:
        rows = []
        for rel in relations:
            works_html = "".join(
                '<div style="margin:2px 0">%s · <code>%s</code> · %s%s</div>' % (
                    esc(work.get("platformName") or work.get("platform")),
                    esc(work.get("workId")),
                    esc(work.get("title")),
                    ' <b style="color:#d97706">[切片]</b>' if work.get("isSlice") else "",
                ) for work in rel.get("works", [])
            )
            receipts = rel.get("receipts") or []
            if platform:
                receipts = [item for item in receipts if item.get("platform") == platform]
            if receipts:
                receipt_html = "<br>".join(
                    "%s · <code>%s</code> · %s" % (
                        esc(item.get("platformName")), esc(item.get("runId")),
                        esc(item.get("receiptStateLabel") or _state_label(item.get("receiptState") or "unknown")),
                    ) for item in receipts
                )
            else:
                receipt_html = '<span style="color:#94a3b8">—</span>'
            rows.append([
                f"<code>{esc(rel.get('contentId'))}</code>",
                works_html,
                str(rel.get("workCount", 0)),
                str(rel.get("sliceCount", 0)),
                receipt_html,
            ])
        out.append(T.table(["内容ID", "关联平台作品（全部列出）", "作品数", "切片数", "已应用回执"], rows, numeric={2, 3}))
        out.append('<p class="cap">同一内容ID 的全部映射行都列出，不取第一条代表全部；'
                   '切片依据 内容映射.csv 的「切片」列（切片=是）。回执只附加发布状态，不新增或改写关系；'
                   '同一内容有多条回执时也逐条列出。</p>')
    return "".join(out)


def _provenance(view: dict, consumed: list[dict]) -> str:
    prov = view.get("provenance") or {}
    if view.get("status") == "none":
        return ""
    confirmed = sum(1 for row in view.get("rows", []) if row.get("consumed") and (row.get("source") == "human-confirmed"))
    total = sum(1 for row in view.get("rows", []) if row.get("consumed"))
    applied_at = sorted({row.get("appliedAt") for row in consumed if row.get("appliedAt")})
    fp = esc(prov.get("currentMappingFingerprint") or "—")
    stored = esc(prov.get("storedMappingFingerprint") or "—")
    out = [
        '<p class="cap">审计来源：<code>state/receipt-feedback.json</code>'
        f'（生成 {esc(prov.get("feedbackGeneratedAt") or "—")}）；<code>数据/契约/回执映射.csv</code>；'
        f'当前 <code>内容映射.csv</code> 指纹 <code>{fp}</code>。',
        f'人工确认来源：human-confirmed（{confirmed}/{total} 条）；回执状态按回执记录原样展示，不升级为平台实时状态。',
        f'应用指纹：<code>{stored}</code>；应用时间：{esc("、".join(applied_at) if applied_at else "—")}。</p>',
    ]
    return "".join(out)


def section(view: dict, platform: str | None = None) -> dict:
    """返回 {'title','lead','body'}，由报告模板用 theme.section 包起来。"""
    _rows, consumed, relations = _filter(view, platform)
    name = RF.PLATFORM_NAMES.get(platform or "", "全平台")
    if platform:
        title = f"回执反馈与切片地图（{name}）"
        lead = ("这一节只记录人工确认的发布回执 ↔ 复盘内容对应、回执状态与同一内容的多条平台作品/切片；"
                "回执不是表现数据，不据此算播放、互动、涨粉，submitted / scheduled 也不当作已公开。")
    else:
        title = "回执反馈与一对多切片地图"
        lead = ("这一节只记录人工确认的发布回执 ↔ 复盘内容对应、回执状态与同一内容的多条平台作品/切片；"
                "回执不是表现数据，不据此算播放、互动、涨粉，submitted / scheduled 也不当作已公开。")

    parts = [_status_block(view, platform)]

    if consumed:
        published = sum(1 for row in consumed if row.get("receiptState") == "published")
        not_published = len(consumed) - published
        slice_rows = sum(1 for row in consumed if row.get("slice") == "是")
        rs = view.get("relationSummary") or {}
        parts.append(T.kpis([
            ("已消费回执关联", str(len(consumed)), f"人工确认来源 · {name}", "hi"),
            ("回执显示已公开", str(published), "仅回执记录，不是实时平台状态", ""),
            ("未确认已公开", str(not_published), "scheduled / reviewing / submitted / 未知", ""),
            ("切片回执 / 一对多内容", f"{slice_rows} / {rs.get('multiWorkContents', 0)}", "按 内容映射.csv 展示", "bl"),
        ]))
        parts.append(_receipt_table(consumed))
        parts.append(_state_semantics(consumed))
        parts.append(_evidence_details(consumed))
        parts.append(_provenance(view, consumed))
    elif view.get("status") == "applied":
        # 已应用但当前平台没有记录：不写任何回执状态数字。
        pass

    parts.append("<h3>一对多与切片地图（按 内容映射.csv）</h3>")
    parts.append(_relation_map(view, platform, relations))
    parts.append('<div class="finding warn" style="margin-top:16px"><b>证据边界</b><ul style="margin:6px 0 0;padding-left:20px">'
                 + "".join(f"<li>{esc(line)}</li>" for line in view.get("boundaries") or [])
                 + "</ul></div>")
    return {"title": title, "lead": lead, "body": "".join(parts)}

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""首次账号体检：不依赖对标数据，只读契约层与账号快照。

新用户第一次采集后先看这一份；等有了对标名单和周更数据，再生成完整的
平台诊断与选题报告。运行目录必须是导入后的项目根，产出：

    报告/首次复盘.html
"""

from __future__ import annotations

import csv
import html
import json
import os
import statistics as st
from datetime import datetime


def read_csv(rel):
    path = os.path.join(os.getcwd(), rel)
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def read_json(rel):
    try:
        with open(os.path.join(os.getcwd(), rel), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {}


def num(value):
    if value is None:
        return None
    text = str(value).replace(",", "").strip()
    if text in ("", "-", "—", "不可得", "None", "null"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def fmt(value, digits=0):
    if value is None:
        return "—"
    return f"{value:,.{digits}f}"


def esc(value):
    return html.escape(str(value or ""))


def main():
    rows = read_csv("数据/契约/统一作品表.csv")
    if not rows:
        raise SystemExit("首次体检需要先完成一次采集（缺少 数据/契约/统一作品表.csv）。")
    account = read_json("数据/douyin/账号.json")
    state = read_json("数据/契约/契约状态.json")
    platform_state = (state.get("平台") or {}).get("douyin") or {}
    account = account or platform_state.get("账号") or {}

    published = [row for row in rows if row.get("已发布") == "是"]
    with_play = [row for row in published if num(row.get("播放")) is not None]
    plays = [num(row.get("播放")) for row in with_play]
    fans = num(account.get("follower"))
    latest = max((row.get("发布时刻") or "" for row in rows), default="")
    earliest = min((row.get("发布时刻") or "" for row in rows if row.get("发布时刻")), default="")
    missing = len(published) - len(with_play)

    def by_play(row):
        value = num(row.get("播放"))
        return value if value is not None else -1

    top = sorted(with_play, key=by_play, reverse=True)[:10]
    recent = sorted(rows, key=lambda row: row.get("发布时刻") or "", reverse=True)[:10]

    def table(items, heading):
        if not items:
            return f'<p class="muted">{esc(heading)}还没有可展示的作品。</p>'
        body = "".join(
            "<tr>"
            f"<td class='t'>{esc(row.get('标题'))[:80]}</td>"
            f"<td>{(row.get('发布时刻') or '')[:10]}</td>"
            f"<td class='n'>{fmt(num(row.get('播放')))}</td>"
            f"<td class='n'>{fmt(num(row.get('点赞')))}</td>"
            f"<td class='n'>{fmt(num(row.get('收藏')))}</td>"
            f"<td class='n'>{fmt(num(row.get('涨粉')))}</td>"
            "</tr>"
            for row in items
        )
        return (
            f"<h3>{esc(heading)}</h3>"
            "<table><thead><tr><th>标题</th><th>发布</th><th>播放</th><th>点赞</th><th>收藏</th><th>涨粉</th></tr></thead>"
            f"<tbody>{body}</tbody></table>"
        )

    warnings = []
    if missing:
        warnings.append(f"{missing} 条已发布作品平台没有返回播放量，已留空，不参与播放中位与合计。")
    if platform_state.get("简版指标条数"):
        warnings.append(f"{platform_state['简版指标条数']} 条只有平台返回的浅层字段，其余指标留空。")
    if platform_state.get("定时发布条数"):
        warnings.append(f"{platform_state['定时发布条数']} 条是定时发布，指标为 0 属正常。")
    warning_html = "".join(f"<li>{esc(item)}</li>" for item in warnings) or "<li>本次没有数据缺口。</li>"

    generated = datetime.now().strftime("%Y-%m-%d %H:%M")
    nick = account.get("nick") or "你的账号"
    document = f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>首次账号体检 · {esc(nick)}</title>
<style>
:root{{--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--blue:#2563eb;--bg:#fff;--soft:#f8fafc;--amber:#b45309;--amber-bg:#fffbeb}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--soft);color:var(--ink);font:15px/1.7 "PingFang SC","Microsoft YaHei",Arial,sans-serif}}
.wrap{{max-width:1080px;margin:0 auto;background:var(--bg);min-height:100vh;padding:46px 54px 60px}}
.kicker{{color:var(--blue);font-size:12px;font-weight:800;letter-spacing:.14em}}h1{{margin:6px 0 8px;font-size:30px;letter-spacing:-.02em}}
.sub{{color:var(--muted);margin:0 0 26px}}.kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:10px;overflow:hidden}}
.kpi{{background:var(--bg);padding:16px 18px}}.kpi b{{display:block;font-size:25px;letter-spacing:-.03em}}.kpi span{{color:var(--muted);font-size:12px}}
h3{{margin:28px 0 10px;font-size:17px}}table{{width:100%;border-collapse:collapse;font-size:13px}}th,td{{padding:8px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
th{{color:var(--muted);font-weight:600;font-size:12px}}.n{{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}}.t{{max-width:430px}}
.muted{{color:var(--muted)}}.note{{margin-top:22px;padding:12px 14px;border:1px solid #fde68a;border-radius:8px;background:var(--amber-bg);color:var(--amber)}}.note ul{{margin:6px 0 0;padding-left:20px}}
.next{{margin-top:24px;padding:16px 18px;border:1px solid var(--line);border-radius:9px;background:var(--soft)}}.next b{{display:block;margin-bottom:6px}}
footer{{margin-top:32px;padding-top:12px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}}
</style></head><body><div class="wrap">
<p class="kicker">首次账号体检</p><h1>{esc(nick)}</h1>
<p class="sub">基于 {esc(latest[:10] or '—')} 前发布的 {len(rows)} 条作品 · 生成于 {generated} · 口径：契约层</p>
<div class="kpis">
<div class="kpi"><b>{fmt(len(rows))}</b><span>作品总数</span></div>
<div class="kpi"><b>{fmt(fans)}</b><span>粉丝</span></div>
<div class="kpi"><b>{fmt(sum(plays) if plays else None)}</b><span>播放合计</span></div>
<div class="kpi"><b>{fmt(st.median(plays) if plays else None)}</b><span>播放中位</span></div>
<div class="kpi"><b>{esc(latest[:10] or '—')}</b><span>最近发布</span></div>
<div class="kpi"><b>{esc(earliest[:10] or '—')}</b><span>最早发布</span></div>
</div>
<div class="note"><b>数据健康</b><ul>{warning_html}</ul></div>
{table(recent, "最近发布")}
{table(top, "播放最高")}
<div class="next"><b>下一步</b>
<p class="muted">这是「账号体检」，回答你最近发了什么、量在哪里。要回答「为什么」和「下一条拍什么」，需要一份对标名单：
在「设置」里添加 3–5 位同赛道博主，然后跑一次周更，完整诊断与选题会生成。</p></div>
<footer>报告口径：作品来自抖音创作者中心列表与详情；播放不可得留空，不写 0；样本不足时不做中位数结论。本报告不包含对标比较。</footer>
</div></body></html>'''
    target = os.path.join(os.getcwd(), "报告", "首次复盘.html")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    tmp = target + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        handle.write(document)
    os.replace(tmp, target)
    print(f"first review: {len(rows)} 条 -> 报告/首次复盘.html")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
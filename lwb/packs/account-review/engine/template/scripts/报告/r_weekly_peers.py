#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""周更 · 对标博主数据分析（B 站 30 位 + YouTube 30 位）。

三件事：
  ① 两侧本周新片、各破圈几条（与上期快照相减）
  ② 两侧盘面：条数、播放中位、点赞率中位、穿透中位（各自口径，不跨平台比热度）
  ③ 采集完整性：失败条数、点赞覆盖、采集日是否今天

**口径纪律**
· B站穿透 = 播放 ÷ 当次实时粉丝（不是配置里的 fans_w）
· YouTube 穿透 = 播放 ÷ 当前订阅（订阅是页面缩写值，带误差）
· 两侧热度结论不可互推；选题建议只基于 B 站盘
· YouTube 评论与涨粉平台不给 —— 留空，不编
· 点赞覆盖率 <50% 视为 watch 页 HTML 改版，必须在报告里点出来
"""

from __future__ import annotations

import json as jsonlib
import os
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "scripts", "契约"))

import theme as T
import weekly as W

YT_LIKE_WARN = 0.50     # 点赞覆盖率低于此值 = 疑似改版


def build(out_path: str):
    now = datetime.now()
    stamp = now.strftime("%Y%m%d")
    today_cn = f"{now.year} 年 {now.month} 月 {now.day} 日"

    B = {"bili": W.peer_week("bili"), "youtube": W.peer_week("youtube")}
    FAIL = {"bili": W.peer_fail_detail("bili"), "youtube": W.peer_fail_detail("youtube")}
    LAB = {"bili": "B 站", "youtube": "YouTube"}

    # 采集日与实际不符 → 明说「这一节的数是 X 那次采集的」
    stale = [(LAB[k], v.get("采集日")) for k, v in B.items()
             if v.get("采集日") and v["采集日"] != stamp]

    # ---- 首屏 ----
    yt_missing = B["youtube"].get("本期实际未采")
    kpi = [
        ("B站本周新片", f'{len(B["bili"].get("新片", []))}', f'{B["bili"].get("采集日", "—")} 采集'),
        ("B站破圈", f'{len(B["bili"].get("破圈", []))}', "穿透 ≥ 1×（播放÷实时粉丝）", "hi"),
        ("YouTube本周新片", ("未采到" if yt_missing else f'{len(B["youtube"].get("新片", []))}'),
         (f'沿用 {B["youtube"].get("采集日", "—")} 数据' if yt_missing
          else f'{B["youtube"].get("采集日", "—")} 采集'),
         ("lo" if yt_missing else "")),
        ("YouTube破圈", ("—" if yt_missing else f'{len(B["youtube"].get("破圈", []))}'),
         ("本期未采到，不可读" if yt_missing else "穿透 ≥ 1×（订阅为缩写）"), "hi"),
    ]
    kpi_html = T.kpis(kpi)

    # ---------------- 01 本周新片 ----------------
    def new_block(plat: str) -> str:
        v = B[plat]
        lab = LAB[plat]
        if not v:
            return (f"<h3>{lab}</h3>"
                    '<div class="finding bad">没有可用快照，本节无法给出本周新片。</div>')

        # 本期实际没采到（今天试过但被守卫拦下、或采集日不是今天）→ 先说这件事
        if v.get("本期实际未采"):
            blk = v.get("今日被拦") or []
            why = "；".join("、".join(b.get("原因") or []) for b in blk) or "本次 0 条"
            return (f"<h3>{lab}</h3>"
                    f'<div class="finding bad"><b>{lab} 本期采集失败，本报告沿用 '
                    f'{v.get("采集日")} 那次的数据。</b><br>'
                    f'今天（{datetime.now():%Y%m%d}）尝试过，被覆盖守卫拦下：{why}。'
                    f'被拦下的快照是 <code>{blk[0]["快照"] if blk else "—"}</code>，'
                    f'本次 0 条、失败 {blk[0].get("失败条数") if blk else "—"} 条，'
                    '主表未被覆盖（这是守卫的设计目的）。<br>'
                    f'所以下面这些数是 <b>{v.get("采集日")}</b> 那一次的，'
                    '「本周新片 0 条」<b>不代表这周没人发片</b>，代表这一路没采到。'
                    '网络恢复后需补采一次再读本节。</div>')

        if not v.get("有上期"):
            return (f"<h3>{lab}</h3>"
                    '<div class="finding warn"><b>无可比上期</b>——'
                    f'只有 {v.get("采集日")} 这一份快照，只能给盘面，给不出「本周新片」。</div>')

        new = v.get("新片", [])
        brk = v.get("破圈", [])
        if not new:
            body = (f'<div class="finding"><b>本周 {lab} 30 位博主没有新片进入采集范围。</b>'
                    f'上期 {v.get("上期条数")} 条 → 本期 {v.get("条数")} 条，'
                    '名单里的作品是同一批，说明这周对标侧发布节奏慢，或采集窗口没覆盖到新发作品。'
                    '这种情况下「破圈 0 条」不是「没人破圈」，是「没采到新片」。</div>')
            return f"<h3>{lab}</h3>" + body

        cfg = W.PEER[plat]
        rows = []
        for r in sorted(new, key=lambda x: -(W.num(x.get(cfg["pen"])) or 0))[:12]:
            pen = W.num(r.get(cfg["pen"]))
            mark = ('<span class="pos">破圈</span>' if (pen or 0) >= W.BREAK_PEN
                    else '<span class="mut">—</span>')
            rows.append([
                esc(r.get(cfg["up"]) or "")[:16],
                esc(r.get("标题") or "")[:34],
                str(r.get("发布") or "")[:10],
                W.fmt(W.num(r.get(cfg["play"]))),
                (f"{pen:.2f}×" if pen is not None else "—"),
                mark,
            ])
        out = (f'<h3>{lab} <span style="font-size:12px;font-weight:500;color:var(--ink4);'
               f'margin-left:6px">{len(new)} 条新片 · 破圈 {len(brk)} 条</span></h3>')
        out += T.table(["博主", "标题", "发布", "播放", "穿透", ""], rows, numeric={3, 4})
        if len(new) > 12:
            out += f'<div class="cap">共 {len(new)} 条新片，上表按穿透降序列前 12。</div>'
        return out

    new_html = kpi_html + new_block("bili") + new_block("youtube")
    if stale:
        new_html = ('<div class="finding bad"><b>采集日不是今天</b>——'
                    + "、".join(f"{lb} 来自 {cd}" for lb, cd in stale)
                    + '。本节数字是「那两次采集之间」的增量，不是「到今天为止」。</div>' + new_html)

    # ---------------- 02 两侧盘面 ----------------
    def pane(plat: str) -> str:
        v = B[plat]
        lab = LAB[plat]
        if not v:
            return f"<h3>{lab}</h3><div class='finding bad'>无数据</div>"
        rows = [
            ["采集日", v.get("采集日") or "—", v.get("快照") or ""],
            ["博主位 / 目标", f'{v.get("博主位")} / {v.get("目标位数") or "—"}',
             "不满目标说明有博主抓取失败"],
            ["作品条数", W.fmt(v.get("条数")), "每位取最新 12 条（不足则实取）"],
            ["播放中位", W.fmt(v.get("播放中位")), "单条播放的中位数"],
            ["穿透中位", (f'{v["穿透中位"]:.2f}×' if v.get("穿透中位") is not None else "—"),
             ("播放 ÷ 当次实时粉丝" if plat == "bili" else "播放 ÷ 当前订阅（缩写值，带误差）")],
        ]
        if plat == "youtube":
            cov = v.get("点赞覆盖率")
            rows.append(["点赞覆盖", v.get("点赞覆盖") or "—",
                         "平台按频道懒加载，个别取不到"])
        return f"<h3>{lab}</h3>" + T.table(["项", "值", "说明"], rows, numeric={1})

    pane_html = pane("bili") + pane("youtube")

    # 采集完整性
    def integrity(plat: str) -> str:
        v, f = B[plat], FAIL[plat]
        lab = LAB[plat]
        if not v:
            return ""
        n_fail = f.get("失败")
        if n_fail:
            return (f'<div class="finding bad"><b>{lab} 本次有 {n_fail} 条抓取失败</b>'
                    f'（快照 {f.get("快照")}）。失败条数不为 0，本期的盘面是「部分采到」，'
                    '不是全量——条数与中位数都会偏低，先补采再引用。</div>')
        if plat == "youtube" and v.get("本期实际未采"):
            return ('<div class="finding bad"><b>YouTube 本期未采到，盘面全部来自 '
                    f'{v.get("采集日")}</b>——订阅与实际已有一周偏差，'
                    '穿透倍数的分母偏小、倍数偏高。引用前先补采。</div>')
        if plat == "youtube" and v.get("点赞覆盖率") is not None \
                and v["点赞覆盖率"] < YT_LIKE_WARN:
            return ('<div class="finding bad"><b>YouTube 点赞覆盖率 '
                    f'{v["点赞覆盖率"] * 100:.1f}%，低于 50%</b>——'
                    '高度疑似 watch 页 HTML 改版，点赞字段解析失效。'
                    '本次的点赞数与「互动量=点赞」口径都不可用，需先修解析。</div>')
        return (f'<div class="finding good"><b>{lab} 本次采集完整</b>：'
                f'{v.get("博主位")}/{v.get("目标位数") or "—"} 位、'
                f'{W.fmt(v.get("条数"))} 条、失败 {n_fail if n_fail is not None else 0} 条。</div>')

    integ_html = integrity("bili") + integrity("youtube")
    # YouTube 的「@mikeynocode 整位取不到」要照实说，不能当成改版
    yv = B["youtube"]
    if yv.get("点赞覆盖率") is not None and yv["点赞覆盖率"] >= YT_LIKE_WARN:
        miss = round((1 - yv["点赞覆盖率"]) * int(str(yv.get("点赞覆盖", "0/1")).split("/")[1]))
        integ_html += (f'<div class="cap">点赞缺 {miss} 条属常态：'
                       '<code>@mikeynocode</code> 整位频道 likeCount 走懒加载取不到，'
                       '不是改版。平台也不给评论数与涨粉，本报告一律留空，不做估算。</div>')

    # ---------------- 03 B站盘上的选题提示 ----------------
    topic_html = build_topics(B["bili"])

    sections = (
        T.section("new", "01", "本周新片",
                  (f"与上期快照相减。B站本期 <b>{B['bili'].get('采集日', '—')}</b>、"
                   f"上期 <b>{B['bili'].get('上期采集日', '—')}</b>；"
                   + ("YouTube 这一路<b>本期没采到</b>（网络不通），" 
                      f"沿用 <b>{B['youtube'].get('采集日', '—')}</b> 那次，"
                      "所以它没有「本周新片」可算。"
                      if B['youtube'].get('本期实际未采')
                      else f"YouTube 本期 <b>{B['youtube'].get('采集日', '—')}</b>、"
                           f"上期 <b>{B['youtube'].get('上期采集日', '—')}</b>。")
                   + "「破圈」= 穿透倍数 ≥ 1×，即单条播放超过作者现有粉丝量。"),
                  new_html)
        + T.section("pane", "02", "两侧盘面与采集完整性",
                    "两侧各自口径，热度结论不可互推。穿透已消掉粉丝量差异，但 B站的"
                    "推荐机制与 YouTube 不同，不能拿倍数比「哪个平台更好做」。",
                    T.chart("cPen", "先看这里：两侧各自穿透最高的 8 位",
                            "蓝=B站 · 橙=YouTube。各自只跟自己比，不做跨平台排名；条形长度是可比的穿透倍数，但两侧的推荐机制不同，不能读成「哪个平台更好做」", tall=True) +
                    pane_html + integ_html)
        + T.section("topic", "03", "选题提示（只基于 B 站盘）",
                    "YouTube 的热度结论不能迁移到 B站，也不能迁移到抖音。"
                    "本节只用 B 站 30 位博主的数据，给方向不给结论。",
                    topic_html)
    )

    nav = [("new", "本周新片"), ("pane", "盘面与完整性"), ("topic", "选题提示")]

    # ---------------- 图表数据 ----------------
    def up_pen(plat: str):
        """按博主聚合中位穿透，用于两侧对照。"""
        rows = W.peer_csv(plat)
        cfg = W.PEER[plat]
        by = {}
        for r in rows:
            p = W.num(r.get(cfg["pen"]))
            if p is None:
                continue
            by.setdefault(r.get(cfg["up"]) or "", []).append(p)
        agg = [(k, W.med(v), len(v)) for k, v in by.items() if len(v) >= 3]
        agg.sort(key=lambda x: -(x[1] or 0))
        return agg[:8]

    bp, yp = up_pen("bili"), up_pen("youtube")
    labels = [x[0][:14] for x in bp] + [x[0][:14] for x in yp]
    vals = [x[1] or 0 for x in bp] + [x[1] or 0 for x in yp]
    colors = ["#2563eb"] * len(bp) + ["#d97706"] * len(yp)

    js = f"""
new Chart(document.getElementById('cPen'), {{
  type:'bar',
  data:{{labels:{jsonlib.dumps(labels, ensure_ascii=False)},
    datasets:[{{label:'穿透中位', data:{jsonlib.dumps(vals)},
      backgroundColor:{jsonlib.dumps(colors)}, borderRadius:3}}]}},
  options:{{indexAxis:'y',
    plugins:{{legend:{{display:false}},
      tooltip:{{callbacks:{{label:c=>'穿透中位 '+(c.parsed.x!=null?c.parsed.x.toFixed(2)+'×':'—')}}}}}},
    scales:{{x:{{beginAtZero:true,grid:{{color:C.line}},title:{{display:true,text:'播放 ÷ 粉丝'}}}},
             y:{{grid:{{display:false}},ticks:{{font:{{size:11.5}},autoSkip:false}}}}}}}}
}});
"""

    foot = ("<b>报告口径</b> · B站穿透 = 播放 ÷ 当次实时粉丝；YouTube 穿透 = 播放 ÷ 当前订阅"
            "（订阅是页面缩写值，带误差）。两侧热度结论不可互推。"
            "YouTube 不公开评论数与涨粉，留空不编。点赞覆盖率低于 50% 视为页面改版。"
            "对标侧不采抖音（短视频作品列表需签名，无法稳定获取）。")

    html = T.page(
        "对标博主数据分析",
        "周更 · B站 30 位 + YouTube 30 位",
        f"{today_cn} · B站 <b>{W.fmt(B['bili'].get('条数'))}</b> 条 / "
        f"{B['bili'].get('博主位') or '—'} 位 · "
        + ("YouTube <b>本期未采到</b>（沿用 "
           f"{B['youtube'].get('采集日') or '—'} 的 {W.fmt(B['youtube'].get('条数'))} 条）"
           if B['youtube'].get('本期实际未采')
           else f"YouTube <b>{W.fmt(B['youtube'].get('条数'))}</b> 条 / "
                f"{B['youtube'].get('博主位') or '—'} 频道"),
        nav, sections, foot, js)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"字节": len(html),
                      "B站新片": len(B["bili"].get("新片", [])),
                      "YouTube新片": len(B["youtube"].get("新片", []))}


def esc(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def build_topics(bv: dict) -> str:
    """B 站盘上，本周新片里穿透最高的题材。只给方向，不下结论。"""
    new = bv.get("新片") or []
    if not new:
        return ('<div class="finding"><b>本周 B 站没有新片</b>，本节无可分析样本。'
                '等下一期有新片进入采集范围后再看题材走向。</div>')

    cfg = W.PEER["bili"]
    # 按标题关键词粗分，只做提示
    buckets = [
        ("模型实测/横评", r"实测|测评|横评|对比|vs|跑分|深度实测|抢先"),
        ("本地部署/教程", r"本地部署|教程|保姆|安装|部署|从零"),
        ("Agent/工作流", r"[Aa]gent|harness|[Mm]cp|工作流|自动化|扣子"),
        ("AI 影像/生成", r"影像|视频生成|出图|[Nn]ano ?[Bb]anana|[Ss]ora|可灵|即梦|动画"),
        ("多模型竞技", r"陪审|擂台|竞技|竞技场|多.{0,3}家|谁更强|几家"),
        ("行业资讯", r"日报|资讯|发布|流出|更新|新配置"),
    ]
    import re
    got = []
    for name, pat in buckets:
        hit = [r for r in new if re.search(pat, r.get("标题") or "", re.I)]
        if hit:
            pens = [W.num(r.get(cfg["pen"])) for r in hit]
            got.append((name, len(hit), W.med(pens),
                        sum(W.num(r.get(cfg["play"])) or 0 for r in hit)))
    if not got:
        return ('<div class="finding">本周新片的标题未能归入既有题材桶，'
                '样本太少不做归纳。</div>')
    got.sort(key=lambda x: -(x[2] or 0))
    rows = [[g[0], f"{g[1]}", (f"{g[2]:.2f}×" if g[2] is not None else "—"), W.fmt(g[3])]
            for g in got]
    body = T.table(["题材", "新片数", "穿透中位", "播放合计"], rows, numeric={1, 2, 3})

    # 只有「条数 ≥3」的桶才允许被点名，否则 n=1 的桶会被排到第一
    solid = [g for g in got if g[1] >= 3]
    if solid:
        top = solid[0]
        body += (f'<div class="finding"><b>本周 B 站新片里，样本够（≥3 条）且穿透中位最高的是「{top[0]}」</b>：'
                 f'{top[1]} 条，穿透中位 {top[2]:.2f}×，播放合计 {W.fmt(top[3])}。'
                 '这只是<b>本周新片的分布</b>，够看出方向、不够下结论——'
                 '要判断一个题材是否值得做，仍需回到「≥3 条且 ≥3 位博主」的门槛并看多周。')
        thin = [g for g in got if g[1] < 3]
        if thin:
            body += (f'　另有 {len(thin)} 个题材本周只有 1–2 条新片'
                     f'（{"、".join(g[0] for g in thin)}），样本不足，不参与排名判断。')
        body += "</div>"
    else:
        body += ('<div class="finding warn"><b>本周没有任何题材达到 3 条新片</b>，'
                 '上表只作分布参考，不点名「最热题材」——'
                 '1–2 条样本排出来的第一名是噪音，不是趋势。</div>')
    body += ('<div class="cap">说明：本节只基于 B 站 30 位博主本周新片，n 很小。'
             'YouTube 侧的题材分布不参与本节——两平台的推荐机制与受众不同，'
             '把一个平台的「热」搬到另一个平台，是过去踩过的坑。</div>')
    return body


if __name__ == "__main__":
    stamp = datetime.now().strftime("%Y%m%d")
    p, info = build(f"报告/对标博主数据分析_{stamp}.html")
    print(p, info)
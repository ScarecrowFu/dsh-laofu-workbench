#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""周更 · 全平台账号复盘。

只回答三个问题：
  ① 这周到底发生了什么（本周对比：新发几条 / 新片带来多少 / 存量还在涨多少 / 粉丝变化）
  ② 两个平台各自处在什么状态（空窗、近 30 天万播涨粉）
  ③ 下一条该改什么（最多 3 条动作）

写正文数字的铁律见 README：所有数值 f-string 现算，取不到就降级成不带该数字的句子。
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


def build(out_path: str):
    now = datetime.now()
    stamp = now.strftime("%Y%m%d")
    today_cn = f"{now.year} 年 {now.month} 月 {now.day} 日"

    P = {}
    for p in ("douyin", "bili"):
        cur = W.pick_current(W.SELF[p]["dir"])
        rows = W.self_rows(p, cur[1]) if cur else W.self_rows(p)
        P[p] = {
            "label": W.SELF[p]["label"],
            "snap": cur,
            "rows": rows,
            "month": W.self_month(p, rows, now=now),
            "gap": W.self_gap(p, rows, now=now),
            "acct": W.self_account(p, cur[1] if cur else None),
            "week": W.week_cmp(p, now),
            "state": W.rj(os.path.join(W.DATA, W.SELF[p]["dir"],
                                       "快照", cur[1], "采集状态.json")) if cur else {},
        }

    dy, bl = P["douyin"], P["bili"]
    wk_dy, wk_bl = dy["week"] or {}, bl["week"] or {}

    # 采集日 != 报告日 的警示（纪律第一条）
    stale = []
    for k, d in P.items():
        cd = (d["week"] or {}).get("本期采集日")
        if cd and cd != stamp:
            stale.append((d["label"], cd))

    # ---------------- 首屏 KPI ----------------
    kpi_items = [
        ("抖音粉丝", W.fmt(dy["acct"].get("follower")),
         f'{W.sgn(dy["acct"].get("follower") - (wk_dy.get("粉丝上期") or 0)) if wk_dy.get("粉丝上期") else ""}'
         f' 本期', "bl"),
        ("B 站粉丝", W.fmt(bl["acct"].get("follower")),
         f'{W.sgn(bl["acct"].get("follower") - (wk_bl.get("粉丝上期") or 0)) if wk_bl.get("粉丝上期") else ""}'
         f' 本期', "bl"),
        ("抖音近 30 天播放", W.fmt(dy["month"]["播放"]),
         f'{dy["month"]["条数"]} 条 · 万播涨粉 '
         + (f'{dy["month"]["万播涨粉"]:.1f}' if dy["month"]["万播涨粉"] is not None else "—"), ""),
        ("本周新片", f"{len(wk_dy.get('新片', [])) + len(wk_bl.get('新片', []))}",
         f"抖音 {len(wk_dy.get('新片', []))} · B站 {len(wk_bl.get('新片', []))}", ""),
    ]

    # ---------------- 01 本周对比 ----------------
    def wk_block(label: str, w: dict, cfg_label: str) -> str:
        if not w:
            return (f"<h3>{label}</h3>"
                    '<div class="finding warn">本期没有可用的采集快照，本节无法给出周对比。</div>')
        if not w.get("可比重"):
            a = w.get("本期") or {}
            return (f"<h3>{label}</h3>"
                    '<div class="finding warn"><b>无可比上期</b>——'
                    f'<code>历史/</code> 或快照里只有本期（{w.get("本期采集日")}）这一份，'
                    '所以这一节只能给存量快照，给不出「本周新增」。</div>'
                    + T.table(["项", "本期"], [
                        ["作品数", W.fmt(a.get("条数"))],
                        ["播放合计", W.fmt(a.get("播放"))],
                        ["涨粉合计（作品口径）", W.sgn(a.get("涨粉"))],
                    ], numeric={1}))

        new_n = len(w["新片"])
        d_play = w["播放增量"]
        share_old = (w["存量播放增量"] / d_play * 100) if d_play else None
        d_fans = w["涨粉增量"]
        rows = [
            ["作品数", W.fmt(w["上期"]["条数"]), W.fmt(w["本期"]["条数"]),
             W.sgn(w["本期"]["条数"] - w["上期"]["条数"])
             + (f"（新 {new_n} · 少 {len(w['消失'])}）" if (new_n or w["消失"]) else "")],
            ["播放合计", W.fmt(w["上期"]["播放"]), W.fmt(w["本期"]["播放"]), W.sgn(d_play)],
            ["　└ 本周新片带来", "—", W.fmt(w["新片播放"]), f"{new_n} 条"],
            ["　└ 存量继续涨", "—", W.sgn(w["存量播放增量"]),
             (f"占增量 {share_old:.0f}%" if share_old is not None else "—")],
            ["涨粉合计（作品口径）", W.sgn(w["上期"]["涨粉"]), W.sgn(w["本期"]["涨粉"]), W.sgn(d_fans)],
            ["　└ 本周新片带来", "—", W.sgn(w["新片涨粉"]), f"{new_n} 条"],
            ["　└ 存量继续涨", "—", W.sgn(w["存量涨粉增量"]),
             (f"占增量 {w['存量涨粉增量'] / d_fans * 100:.0f}%" if d_fans else "—")],
        ]
        if w.get("粉丝本期") is not None:
            rows.append(["账号粉丝", W.fmt(w.get("粉丝上期")), W.fmt(w.get("粉丝本期")),
                         W.sgn(w.get("粉丝增量"))])
        else:
            rows.append(["账号粉丝", "—", W.fmt(w.get("粉丝本期")), "上期快照缺失"])

        head = (f'<h3>{label} <span style="font-family:var(--mono);font-size:12px;'
                f'font-weight:500;color:var(--ink3);background:var(--bg2);'
                f'border:1px solid var(--line);padding:2px 8px;border-radius:5px;'
                f'margin-left:6px">{w["上期采集日"]} → {w["本期采集日"]}</span></h3>')
        return head + T.table(
            ["项", f'上期 {w["上期采集日"]}', f'本期 {w["本期采集日"]}', "变化"],
            rows, numeric={1, 2, 3})

    wk_html = T.kpis(kpi_items)
    if stale:
        wk_html += ('<div class="finding bad"><b>采集日不是今天</b>——'
                    + "、".join(f"{lb} 的表来自 {cd}" for lb, cd in stale)
                    + '。下面「本周」的口径是「那两次采集之间」，不是「到今天为止」，'
                      '别把「本周新增 0 条」读成「这周没人发」。</div>')

    wk_html += wk_block("抖音", wk_dy, "抖音")
    wk_html += wk_block("B 站", wk_bl, "B 站")

    # 本周新片明细（两平台合并，按播放降序）
    news = []
    for k, w in (("抖音", wk_dy), ("B 站", wk_bl)):
        for r in w.get("新片", []):
            plat_key = "douyin" if k == "抖音" else "bili"
            cfg = W.SELF[plat_key]
            # 定时发布 / 等待发布：还没发出去，播放必然 0 或取不到，标出来别当成「发了没人看」
            st_txt = (r.get("状态") or "").strip()
            sched = (r.get(cfg["sched"]) or "").strip() == "是"
            tag = ("定时发布" if sched else
                   ("等待发布" if "等待发布" in st_txt else ""))
            news.append((k, r, cfg, W.num(r.get(cfg["play"])),
                         W.num(r.get(cfg["fans"])), tag))
    news.sort(key=lambda x: (x[5] != "", -(x[3] or 0)))
    if news:
        nrows = [[k, esc(r.get("标题") or "")[:40],
                  str(r.get("发布时间") or r.get("发布") or "")[:10],
                  (f'<span class="mut">{tag}</span>' if tag else W.fmt(pv)),
                  ("—" if tag else W.sgn(fs))]
                 for k, r, cfg, pv, fs, tag in news[:10]]
        wk_html += ('<h3>本周新发 <span style="font-size:12px;font-weight:500;'
                    'color:var(--ink4);margin-left:6px">已发布的按播放降序，未发布的排在后</span></h3>'
                    + T.table(["平台", "标题", "发布", "播放", "涨粉"], nrows, numeric={4}))
        n_unpub = len([x for x in news if x[5]])
        if n_unpub:
            wk_html += (f'<div class="cap">其中 {n_unpub} 条还没真正发出去'
                        '（抖音是定时发布、B站是「等待发布」），播放 0 或取不到属正常，'
                        '不计入任何效率判断。</div>')
        if len(news) > 10:
            wk_html += f'<div class="cap">本周共新发 {len(news)} 条，上表只列前 10 条。</div>'

    wk_html += ('<div class="cap"><b>怎么算的</b>：「本周新片」= 上期快照里没有的作品（按作品 ID 取差集，'
                '不是按发布日期卡）；「存量继续涨」= 两期都在的作品，播放/涨粉的差值。'
                '两者相加即总增量——所以「这周的增长靠新片还是靠老片」，看这两行就够了。'
                '作品涨粉是平台给的<b>累计值</b>，相减即区间增量；账号粉丝来自各自快照 JSON，'
                '上期缺就写「上期快照缺失」，不用 0 顶替。</div>')
    wk_html += T.chart("cSplit", "本周播放增量的来源",
                       "新片带来 vs 存量继续涨，按各平台自身增量的占比（100% 堆叠）")

    # ---------------- 02 两平台本月状态 ----------------
    def plat_block(label: str, d: dict) -> str:
        m, g = d["month"], d["gap"]
        wbf = m["万播涨粉"]
        rows = [
            ["账号粉丝", W.fmt(d["acct"].get("follower")),
             f'采集于 {d["acct"].get("fetched_at", "")[:16].replace("T", " ") or "—"}'],
            ["作品总数", W.fmt(len(d["rows"])), "后台全量，含未发布/定时"],
            ["空窗天数", (f'{g["空窗"]} 天' if g["空窗"] is not None else "—"),
             f'最新已发布 {g["最新"] or "—"}'],
            [f'近 {W.WINDOW} 天作品', W.fmt(m["条数"]), f'窗口起 {m["窗口起"]}，按发布日'],
            [f'近 {W.WINDOW} 天播放', W.fmt(m["播放"]),
             f'{m["有播放条数"]}/{m["条数"]} 条有播放数'],
            [f'近 {W.WINDOW} 天涨粉', W.sgn(m["涨粉"]), "作品口径累计值"],
            ["万播涨粉", (f"{wbf:.1f}" if wbf is not None else "—"),
             "净涨粉 ÷ 播放 × 10000"],
        ]
        if m["剔除定时"]:
            rows.append(["已剔除定时发布", f'{m["剔除定时"]} 条',
                         "发布时间晚于采集时刻，指标全 0 属正常"])
        return f"<h3>{label}</h3>" + T.table(["项", "值", "说明"], rows, numeric={1})

    state_html = plat_block("抖音", dy) + plat_block("B 站", bl)

    state_html += ('<div class="cap"><b>口径</b>：近 30 天按<b>发布日</b>筛作品，'
                   '统计这些作品的<b>累计</b>播放与净涨粉。定时发布（发布时间晚于采集时刻）'
                   '已从窗口剔除——它是「还没发出去」，不是「发了没人看」。'
                   '播放取不到的条目不计入播放合计，但条数照样算，所以播放是下限不是真值。</div>')
    state_html += T.chart("cWbf", "近 30 天万播涨粉",
                           "净涨粉 ÷ 播放 × 10000。只适合同量级内参照，不能跨量级比较")

    # ---------------- 03 动作 ----------------
    acts = build_actions(dy, bl, wk_dy, wk_bl)
    act_html = ""
    for i, (title, detail) in enumerate(acts[:3], 1):
        act_html += (f'<div class="act"><div class="p p{i}">P{i}</div>'
                     f'<div class="body"><div class="t">{title}</div>'
                     f'<div class="d">{detail}</div></div></div>')

    sections = (
        T.section("week", "01", "本周对比",
                  f"与上期快照相减。本期采集于 <b>{wk_dy.get('本期采集日') or '—'}</b>，"
                  f"上期 <b>{wk_dy.get('上期采集日') or '—'}</b>——"
                  f"中间隔了 {(datetime.strptime(str(wk_dy.get('本期采集日')), '%Y%m%d') - datetime.strptime(str(wk_dy.get('上期采集日')), '%Y%m%d')).days if wk_dy.get('本期采集日') and wk_dy.get('上期采集日') else '—'} 天，"
                  "数字是这两次采集之间的增量。",
                  wk_html)
        + T.section("state", "02", "两平台本月状态",
                    "空窗、近 30 天产出与万播涨粉。抖音不给账号级 30 天涨粉，"
                    "只能用作品口径的净涨粉累加。",
                    state_html)
        + T.section("act", "03", "动作",
                    "最多三条，按「这周就能做」排。",
                    act_html)
    )

    nav = [("week", "本周对比"), ("state", "本月状态"), ("act", "动作")]

    # ---------------- 图表 ----------------
    js = ""
    labels = ["抖音", "B 站"]
    _tot = [(wk_dy.get("新片播放", 0) + wk_dy.get("存量播放增量", 0)),
            (wk_bl.get("新片播放", 0) + wk_bl.get("存量播放增量", 0))]
    _newp = [wk_dy.get("新片播放", 0), wk_bl.get("新片播放", 0)]
    _oldp = [wk_dy.get("存量播放增量", 0), wk_bl.get("存量播放增量", 0)]
    new_share = [round(_newp[i] / _tot[i] * 100, 1) if _tot[i] else 0 for i in range(2)]
    old_share = [round(_oldp[i] / _tot[i] * 100, 1) if _tot[i] else 0 for i in range(2)]
    js += f"""
new Chart(document.getElementById('cSplit'), {{
  type:'bar',
  data:{{labels:{jsonlib.dumps(labels)},
    datasets:[
      {{label:'新片带来', data:{jsonlib.dumps(new_share)}, backgroundColor:C.blue, borderRadius:3, stack:'s', barPercentage:.42, categoryPercentage:.5}},
      {{label:'存量继续涨', data:{jsonlib.dumps(old_share)}, backgroundColor:C.amber, borderRadius:3, stack:'s', barPercentage:.42, categoryPercentage:.5}}
    ]}},
  options:{{scales:{{x:{{stacked:true,grid:{{display:false}}}},
    y:{{stacked:true,max:100,grid:{{color:C.line}},ticks:{{callback:v=>v+'%'}}}}}},
    plugins:{{legend:{{position:'top'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+': '+c.parsed.y+'%'}}}}}}}}
}});
"""
    _wbf = [dy["month"]["万播涨粉"], bl["month"]["万播涨粉"]]
    _wbfn = [dy["month"]["条数"], bl["month"]["条数"]]
    js += f"""
new Chart(document.getElementById('cWbf'), {{
  type:'bar',
  data:{{labels:{jsonlib.dumps(labels)},
    datasets:[
      {{label:'万播涨粉', data:{jsonlib.dumps(_wbf)},
        backgroundColor:[C.blue, C.amber], borderRadius:3, barPercentage:.42, categoryPercentage:.5}},
      {{type:'line', label:'近 30 天条数', data:{jsonlib.dumps(_wbfn)},
        borderColor:C.gray, borderWidth:1.5, borderDash:[4,3], pointRadius:3,
        pointBackgroundColor:C.gray, yAxisID:'y2', tension:.2}}
    ]}},
  options:{{plugins:{{legend:{{position:'top'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+': '+
        (c.parsed.y!=null?c.parsed.y.toLocaleString():'—')}}}}}},
    scales:{{y:{{beginAtZero:true,grid:{{color:C.line}},
               title:{{display:true,text:'万播涨粉（粉/万播）'}}}},
             y2:{{position:'right',beginAtZero:true,grid:{{display:false}},
                  title:{{display:true,text:'条数'}}}},
             x:{{grid:{{display:false}}}}}}}}
}});
"""

    foot = (f"<b>报告口径</b> · 数据来自 {dy['acct'].get('fetched_at', '')[:10] or stamp} 最新采集；"
            "近 30 天按发布日筛、统计累计值；定时发布已剔除；播放取不到不计入合计。"
            "抖音不返回播放量时留空，不写 0。跨平台只比播放与互动率，不比绝对值。")
    html = T.page(
        "全平台账号复盘",
        "周更 · 主号",
        f"{today_cn} · 抖音 <b>{W.fmt(len(dy['rows']))}</b> 条 · "
        f"B站 <b>{W.fmt(len(bl['rows']))}</b> 条 · "
        f"本周新发 <b>{len(wk_dy.get('新片', [])) + len(wk_bl.get('新片', []))}</b> 条",
        nav, sections, foot, js)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"字节": len(html),
                      "本周新片": len(wk_dy.get("新片", [])) + len(wk_bl.get("新片", []))}


# ---------------- 辅助 ----------------
def num_of(x):
    return W.num(x)


def esc(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def build_actions(dy, bl, wk_dy, wk_bl) -> list[tuple[str, str]]:
    """三条动作，全部由数据推出来，不写死结论。"""
    out = []

    # ① 存量 vs 新片：存量占绝对多数 → 这周靠老片，新片没接上
    d_play = wk_dy.get("播放增量") or 0
    share_dy = (wk_dy["存量播放增量"] / d_play * 100
                if d_play and wk_dy.get("存量播放增量") is not None else None)
    if share_dy is not None and share_dy >= 70:
        out.append((
            f"抖音这周的增长 {share_dy:.0f}% 来自存量，新片没接上",
            f"新发 {len(wk_dy['新片'])} 条合计 {W.fmt(wk_dy['新片播放'])} 播放，"
            f"存量贡献 {W.fmt(wk_dy['存量播放增量'])}。"
            "存量还在涨说明老选题仍有效；新片起量慢，应优先对照近期播放最高的存量作品找共性，"
            "而不是继续加新题材。"))

    # ② B站 卡在「等待发布」的作品：这不是内容问题，是流程问题
    pending = [r for r in bl["rows"] if "等待发布" in (r.get("状态") or "")]
    if pending:
        pubs = sorted((r.get("发布") or "")[:10] for r in pending)
        out.append((
            f"B 站 {len(pending)} 条卡在「等待发布」，先解决再谈内容",
            f"发布日标为 {pubs[0]} 至 {pubs[-1]}，稿件已过审但公开接口拿不到播放，"
            f"近 30 天 B站整体播放仅 {W.fmt(bl['month']['播放'])}。"
            "这属于定时发布设置或发布流程问题——不解决，本周产出等于没上架。"))

    # ③ 万播涨粉：只有量级可比时才说「更会转化」
    a, b = dy["month"]["万播涨粉"], bl["month"]["万播涨粉"]
    if a is not None and b is not None:
        hi_name, hi_val, lo_name, lo_val = (
            ("B 站", b, "抖音", a) if b > a else ("抖音", a, "B 站", b))
        out.append((
            f"{hi_name}万播涨粉 {hi_val:.1f} vs {lo_name} {lo_val:.1f}",
            f"近 30 天：抖音 {dy['month']['条数']} 条 / {W.sgn(dy['month']['涨粉'])} 粉，"
            f"B站 {bl['month']['条数']} 条 / {W.sgn(bl['month']['涨粉'])} 粉。"
            "注意这是两个不同量级的盘子——抖音的播放基数大一个量级，"
            "万播涨粉只适合同量级内排序，<b>不能据此断言哪个平台更值得投</b>。"
            "能确定的只有一件：两边涨粉节奏不同，看的是「单条大播放」还是「多条小量累积」。"))

    if len(out) < 3:
        out.append((
            "下周对照：把新片与存量的播放增量分开记",
            "本周表已把「新片带来」与「存量继续涨」拆开。"
            "连续两周记录后，能看出新片起量速度是否在变慢——"
            "这比单周绝对值更能判断选题是否失效。"))
    return out[:3]


if __name__ == "__main__":
    stamp = datetime.now().strftime("%Y%m%d")
    p, info = build(f"报告/全平台账号复盘_{stamp}.html")
    print(p, info)
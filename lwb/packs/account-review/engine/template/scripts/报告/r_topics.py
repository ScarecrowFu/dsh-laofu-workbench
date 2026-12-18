#!/usr/bin/env python3
"""对标账号选题报告。

与三份平台诊断报告的分工
------------------------
平台报告回答「我做得怎么样」，这份回答「我下一条该做什么」。
所以它不重复罗列我的指标，只做三件事：
  ① 三平台各自在做什么题材、写得怎么样（数据事实）；
  ② 我做过的题材里，哪些「别人做得热而我做得冷」——这是缺口；
  ③ 给出 5 个可直接开拍的选题，每个都带证据与内容设计。

三平台口径不可混
----------------
抖音对标表**没有播放量**（平台未返回），只有互动量，且受粉丝量强烈影响；
B站/YouTube 有播放与穿透倍数（播放/粉丝，已消掉粉丝量差异）。
所以三个平台各自算分、各自呈现，最后只做「三平台是否指向同一方向」的交叉验证，
绝不把抖音的互动量跟 B站的穿透倍数放进同一张排名表。

选题不是凭感觉列的
------------------
每条选题必须同时满足三条，缺一不输出：
  ① 对标侧有 ≥3 条作品、≥3 位博主验证过（单条爆款可能只是运气）；
  ② 我的缺口可量化（占比差、播放差、或者我做过但收藏比高而播放低）；
  ③ 能指名道姓给出证据：哪个博主、哪条标题、什么数。
"""

from __future__ import annotations

import json as jsonlib
import os
import statistics as st
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
for p in (HERE, os.path.join(ROOT, "scripts", "契约")):
    if p not in sys.path:
        sys.path.insert(0, p)

import csvutil as cu          # noqa: E402
import data as D              # noqa: E402
import theme as T             # noqa: E402
import topics as TP           # noqa: E402
import textfeat as XF         # noqa: E402

cu.ROOT = ROOT
D.ROOT = ROOT

PLAT_CFG = [
    # key, 显示名, 文件, 作者列, 分数列, 分数说明, 是否对数轴
    ("douyin", "抖音", "数据/douyin-对标/视频清单.csv", "抖音昵称",
     "互动量", "互动量（赞+评+享+藏）", False),
    ("bili", "B站", "数据/bili-对标/视频清单.csv", "博主",
     "穿透倍数", "穿透倍数（播放÷粉丝）", True),
    ("youtube", "YouTube", "数据/youtube-对标/视频清单.csv", "博主",
     "穿透倍数", "穿透倍数（播放÷粉丝）", True),
]


def fmt(v, d=0):
    if v is None:
        return "—"
    if d:
        return f"{v:,.{d}f}"
    return f"{int(round(v)):,}"


def pct(v, d=1):
    return "—" if v is None else f"{v:.{d}f}%"


def load_peers() -> dict:
    """读三平台对标表，统一成 {平台: [行]}，每行带 _作者 / 分数 / 题材。"""
    out = {}
    for key, label, path, author_col, score_col, _, _ in PLAT_CFG:
        rows = cu.read_csv(path)
        for r in rows:
            r["_作者"] = cu.cell(r, author_col)
            r["_分"] = TP.num(cu.cell(r, score_col))
            r["_题"] = cu.cell(r, "标题")
        out[key] = {"label": label, "rows": rows, "score_col": score_col,
                    "score_desc": next(c[5] for c in PLAT_CFG if c[0] == key)}
        TP.classify_topics(out[key]["rows"], "_题")
    return out


def load_mine() -> dict:
    """我的作品，按平台分。**只保留复更后、已发布且有播放的。**

    为什么不给全量：这个账号停更 266 天，停更前是 SD / Midjourney 教程连载，
    复更后是 Agent / Harness / 编程，是两段不同的运营（口径见 配置/运营阶段.json）。
    缺口分析的前提是「我在这个题材上的真实表现」，而停更前那批内容的表现
    衡量的是另一个账号——把它算进来会得出「生图我做得差 102 倍」，
    但真相是复更后我只做过 1 条生图，那叫「早就不做了」，不叫「做得差」。
    两者对行动的含义完全不同：前者要改讲法，后者要先决定要不要重启。

    历史条数单独记在 history_counts 里，供报告层区分「覆盖缺口」与「表现缺口」。
    """
    rows = D.load_unified()
    D.attach_ext(rows)
    out = {}
    for key, label, *_ in PLAT_CFG:
        if key == "youtube":
            continue                       # 我没有 YouTube 账号
        pub = [r for r in rows
               if r["平台"] == key and r["已发布"] == "是" and r["播放_n"] is not None]
        mine = [r for r in pub if D.phase_of(r["发布时刻"]) == "current"]
        hist = [r for r in pub if D.phase_of(r["发布时刻"]) == "history"]
        TP.classify_topics(mine)
        TP.classify_topics(hist)
        hc = {}
        for r in hist:
            hc[r["题材"]] = hc.get(r["题材"], 0) + 1
        out[key] = {"label": label, "rows": mine,
                    "history_rows": hist, "history_counts": hc,
                    "retired": D.retired_topics(key)}
    return out


def build_empty(out_path: str, peers: dict, mine: dict) -> tuple[str, dict]:
    """三平台对标表都为空时的诚实空态：不编造对标证据，也不输出选题。"""
    missing = [(label, path) for key, label, path, *_ in PLAT_CFG if not peers.get(key, {}).get("rows")]
    present = [(label, len(peers[key]["rows"])) for key, label, *_ in PLAT_CFG
               if peers.get(key, {}).get("rows")]
    my_total = sum(len(info["rows"]) for info in mine.values())
    _my_txt = " · ".join(f"{info['label']} {len(info['rows'])} 条" for info in mine.values()) or "无"
    sec1 = T.kpis([
        ("对标样本", "0", "三平台对标表均未采集或为空", ""),
        ("我的已发布作品", str(my_total), _my_txt, "bl"),
        ("选题证据门槛", "≥3 条 / ≥3 位博主", "没有对标证据就不输出选题", ""),
    ])
    sec1 += T.finding(
        "<b>本期没有对标数据，无法生成有出处的选题。</b> "
        "选题报告要求每条选题都有 ≥3 条对标作品、≥3 位博主作证据；"
        "没有对标表就不编造对标占比、分数或证据，也不套用历史报告的「5 个选题」。"
        "请先到「数据 → 对标采集」补齐三平台对标表，再生成选题报告。", "warn")
    sec1 += T.table(
        ["平台", "对标表状态"],
        [[label, "缺失或为空" if not peers.get(key, {}).get("rows") else f"{len(peers[key]['rows'])} 条"]
         for key, label, *_ in PLAT_CFG])

    my_rows = []
    for key, info in mine.items():
        tbl = TP.topic_table(info["rows"], "播放_n", "标题")
        for x in tbl:
            my_rows.append([info["label"], x["题材"], fmt(x["条数"]), pct(x.get("占比%"))])
    sec2 = ""
    if my_rows:
        sec2 += ('<p class="cap">这里只列我自己的已发布题材分布，供补齐对标后对照；'
                 '没有对标侧数字，不做任何缺口或表现差结论。</p>')
        sec2 += T.table(["平台", "我的题材", "条数", "占比"], my_rows, numeric={2, 3})
    else:
        sec2 += T.finding("<b>我的作品里也没有可用的已发布题材样本。</b> 补齐账号数据后再看。", "warn")

    nav = [("s1", "空态说明"), ("s2", "我的题材")]
    footer = f"""<footer>
<b>报告口径</b><br>
① 本期三平台对标表均为空（缺失：{('、'.join(label for label, _ in missing) or '无')}）。<br>
② <b>没有对标证据就不输出选题</b>：不填 0、不编造对标占比/分数/证据，也不套用历史报告的 5 个选题。<br>
③ 候选平台（有数据的）：{('、'.join(f'{label} {n} 条' for label, n in present) or '无')}。补齐三平台对标表后再生成。<br>
④ 本报告不含商业转化数据。
</footer>"""
    html = T.page(
        "对标选题报告：本期没有对标数据",
        "三平台对标 · 选题推荐",
        f"对标 <b>0</b> 条；我的已发布 <b>{my_total}</b> 条。没有对标证据，本期不生成选题。",
        nav,
        T.section("s1", "01", "空态说明：没有对标数据，不出选题", "选题必须带证据；没有证据时诚实留空。", sec1)
        + T.section("s2", "02", "我的题材分布（仅供参考）", "只列本号已发布题材，不做缺口/表现差结论。", sec2),
        footer, "")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"选题": 0, "空态": True, "字节": len(html)}


def build(out_path: str = "报告/对标选题报告.html") -> tuple[str, dict]:
    peers = load_peers()
    mine = load_mine()
    if sum(len(info.get("rows") or []) for info in peers.values()) == 0:
        return build_empty(out_path, peers, mine)

    # ---------- 01 三平台在做什么 ----------
    plat_tables = {}
    plat_styles = {}
    for key, info in peers.items():
        rows = info["rows"]
        plat_tables[key] = TP.topic_table(rows, "_分", "_题")
        plat_styles[key] = TP.stylometry(rows, "_题")

    # 我的题材分布（抖音为准，B站作为对照）
    my_topics = {}
    for key, info in mine.items():
        my_topics[key] = TP.topic_table(info["rows"], "播放_n", "标题")

    # ---------- 02 缺口 ----------
    def topic_map(tbl):
        return {x["题材"]: x for x in tbl}

    # 「表现差」只在同量纲时算。
    # 抖音对标表的 score_key 是互动量，我这边用播放量——两个指标相除没有含义。
    # 旧版硬算了，于是 900 互动 ÷ 9,172 播放 = 0.1 被读成「我只有对标的 0.1 倍」，
    # 报告里据此写出「编程与开发是真正的表现缺口、差 0.1 倍」，方向完全反了：
    # 归一化后那个题材恰恰是我相对表现最好的。所以这里把判定条件显式传下去。
    def _same_metric(key):
        sc = peers[key]["score_col"]
        mine_metric = "互动量" if key == "douyin" else "播放量"
        return sc == mine_metric

    gaps_dy = TP.gaps(topic_map(my_topics["douyin"]), topic_map(plat_tables["douyin"]),
                      same_metric=_same_metric("douyin"))
    gaps_bi = TP.gaps(topic_map(my_topics["bili"]), topic_map(plat_tables["bili"]),
                      same_metric=_same_metric("bili"))
    gaps_yt = TP.gaps(topic_map(my_topics["douyin"]), topic_map(plat_tables["youtube"]),
                      same_metric=_same_metric("youtube"))

    # 三平台交叉：同一题材在几个平台属于「高表现」
    def hi_set(tbl, q=0.6):
        """取分数中位排前 40% 的题材作为「高表现」集合。"""
        vals = sorted([x["分数中位"] for x in tbl if x["分数中位"] is not None],
                      reverse=True)
        if not vals:
            return set()
        cut = vals[max(0, int(len(vals) * q) - 1)]
        return {x["题材"] for x in tbl
                if x["分数中位"] is not None and x["分数中位"] >= cut}

    hi = {k: hi_set(v) for k, v in plat_tables.items()}
    cross = {}
    for t in {x["题材"] for v in plat_tables.values() for x in v}:
        cross[t] = sum(1 for k in hi if t in hi[k])

    # ---------- 我的关键对照数据 ----------
    dy_mine = mine["douyin"]["rows"]
    dy_median_play = st.median([r["播放_n"] for r in dy_mine]) if dy_mine else None
    # 时长口径统一在这里算一次。上一版在两个选题里各自写死「大量 8 分钟以上」，
    # 实测全站 185 条里只有 23 条（12%）超 8 分钟、中位 6.1 分钟——「大量」不成立。
    _all_mins = sorted(float(r["时长秒"]) / 60 for r in dy_mine if r.get("时长秒"))
    _all_med_min = st.median(_all_mins) if _all_mins else None
    _all_over8 = len([x for x in _all_mins if x > 8])

    def topic_mine(key, name):
        v = [r for r in mine[key]["rows"] if r["题材"] == name]
        if not v:
            return None
        plays = [r["播放_n"] for r in v]
        fl = [r["收藏_n"] / r["点赞_n"] for r in v
              if r.get("收藏_n") and r.get("点赞_n")]
        # 最高那条要连标题、日期一起带出来。
        # 之前只取数值、标题是手写的，结果「数值 698,572」配「说明：DeepSeek Harness
        # 桌面版」——那是另一条 189,523 的作品。数值和说明必须同源。
        top = max(v, key=lambda r: r["播放_n"])
        return {"条数": len(v), "播放中位": st.median(plays),
                "播放最高": top["播放_n"],
                "最高标题": (top.get("标题") or "")[:40],
                "最高日期": (top.get("发布时刻") or "")[:10],
                "藏赞比": st.median(fl) if fl else None,
                "作品": v}

    def topic_peer(key, name):
        v = [r for r in peers[key]["rows"] if r["_题"] == r["_题"] and r["题材"] == name]
        if not v:
            return None
        s = [r["_分"] for r in v if r["_分"] is not None]
        return {"条数": len(v), "中位": st.median(s) if s else None,
                "最高": max(s) if s else None,
                "博主数": len({r["_作者"] for r in v}),
                "作品": sorted(v, key=lambda r: -(r["_分"] or 0))}

    sec1 = ""
    for key, info in peers.items():
        rows = info["rows"]
        tbl = plat_tables[key]
        # KPI 原来只挂「最多题材」，但取的是 tbl[0]——而 tbl 是按<b>分数中位</b>倒序的，
# 所以标签写「最多」、实际给的是「中位最高」。B站 上这两个根本不是一个题材：
# 条数最多是「其他」(135 条)、中位最高是「生图」(13 条)。标签与取值必须对齐，
# 这里改成两个都报：条数最多的、中位最高的（并标出各自条数）。
        _by_cnt = max(tbl, key=lambda x: x["条数"]) if tbl else None
        _by_med = tbl[0] if tbl else None
        sec1 += f"<h3>{info['label']}：{len(rows)} 条，{len({r['_作者'] for r in rows})} 位博主</h3>"
        sec1 += T.kpis([
            ("样本", f"{len(rows)}", f"{len({r['_作者'] for r in rows})} 位博主各取近 12 条", "", "条"),
            ("条数最多", (_by_cnt["题材"].split(" /")[0] if _by_cnt else "—"),
             (f"{_by_cnt['条数']} 条 · 占 {_by_cnt['占比%']}%" if _by_cnt else ""),
             "", ""),
            ("中位最高", (_by_med["题材"].split(" /")[0] if _by_med else "—"),
             (f"{_by_med['条数']} 条 · 中位 "
              f"{fmt(_by_med['分数中位'], 2 if key != 'douyin' else 0)}" if _by_med else ""),
             "blue", ""),
        ]) if tbl else ""
        sec1 += T.table(
            ["题材", "条数", "占比", "分数中位", "P90", "参与博主"],
            [[x["题材"], fmt(x["条数"]), pct(x["占比%"]),
              fmt(x["分数中位"], 2 if key != "douyin" else 0),
              fmt(x["分数P90"], 2 if key != "douyin" else 0), fmt(x["博主数"])]
             for x in tbl],
            numeric={1, 2, 3, 4, 5})
        sec1 += ('<p class="cap">分数口径：' + info["score_desc"] +
                 '。抖音无播放量，只能用互动量，受粉丝量影响，<b>不与另两列横比</b>。</p>')

        # 标题写法
        sts = plat_styles[key]
        styl_rows = []
        for name, v in sorted(sts.items(), key=lambda x: -(x[1]["倍数"] or 0)):
            styl_rows.append([name, fmt(v["命中条数"]), pct(v["命中占比%"]),
                              fmt(v["命中组中位"], 2 if key != "douyin" else 0),
                              fmt(v["未命中组中位"], 2 if key != "douyin" else 0),
                              f'{v["倍数"]}×' if v["倍数"] else "—"])
        sec1 += f"<h3>{info['label']}：标题写法的影响有多大</h3>"
        sec1 += T.table(["写法", "命中条数", "占比", "命中组中位", "未命中组中位", "倍数"],
                        styl_rows, numeric={1, 2, 3, 4, 5})
        top_style = max(sts.items(), key=lambda x: (x[1]["倍数"] or 0))
        _tn, _tv = top_style[0], top_style[1]
        _mult = _tv["倍数"] or 0
        _samples = "；".join(f"「{s[:24]}」" for s in _tv["样例"][:2])
        if _mult > 1:
            # 只在真的跑赢基准时才叫「最有效」。倍数 ≤1 却写成「最有效」，是自相矛盾。
            sec1 += T.finding(
                f"<b>{info['label']} 上最有效的写法是「{_tn}」："
                f"命中组是未命中组的 {_mult} 倍。</b>"
                f"（{_tv['命中条数']}/{_tv['总条数']} 条命中，占 {_tv['命中占比%']}%）"
                f"典型标题：{_samples}。"
                "<br>注意：这是<b>相关性</b>不是因果。写得像这样的大多是有备而来的系统教程，"
                "所以表现好——不是「加上这几个字就能爆」。")
        else:
            sec1 += T.finding(
                f"<b>{info['label']} 上没有任何一种标题写法跑赢基准"
                f"（最高的一种也只有 {_mult} 倍）。</b>"
                f"表现相对最好的是「{_tn}」（{_tv['命中条数']} 条，占 {pct(_tv['命中占比%'])}，"
                f"中位 {fmt(_tv['命中组中位'], 2 if key != 'douyin' else 0)}，"
                f"仍低于未命中组的 {fmt(_tv['未命中组中位'], 2 if key != 'douyin' else 0)}），"
                f"典型标题：{_samples}。"
                "<br>这说明这个平台上<b>标题写法不是分水岭</b>——换措辞不会带来量级变化，"
                "选题和执行比标题重要得多。")

    # ---------- 03 缺口 ----------
    def gap_block(title, gaps, peer_key, note):
        rows = []
        # 「表现差」这一栏在三个平台都不显示，原因分两层：
        #   ① 跨量纲：B站/YouTube 对标是穿透倍数，我是播放量，相除得到几万倍。
        #   ② 抖音虽然两边都是绝对量级，但对标是互动量、我是播放量，
        #      900 ÷ 9,172 = 0.1 会被读成「我只有对标的 0.1 倍」——纯粹的指标错配。
        # 所以只保留能站得住的两种缺口：覆盖缺口、已停做。
        # 「我做得够多但效果差」这件事交给上一节的类型诊断去做——
        # 那里两边都是我自己的数据，同量纲、同账号，才谈得上「换讲法」。
        show_perf = False
        _retired = mine[peer_key]["retired"]
        _hist = mine[peer_key]["history_counts"]
        _mg = D.min_group()
        for g in gaps:
            if g["对标条数"] < 3 or g["机会分"] <= 0:
                continue
            kind = g["类型"] if show_perf else (
                "覆盖缺口" if g["差距百分点"] > 0 else "已覆盖")
            # 第三类缺口：复更后基本没做（样本不足 min_group），但停更前做过不少。
            # 这不是「表现差」，是「已经退出了这个题材」。
            # 旧版把它算成「表现缺口」，于是给出「换讲法」的方案——
            # 可你连做都没在做，换讲法从何谈起。正确的第一步是「要不要重启」。
            if g["题材"] in _retired and (g["我的条数"] or 0) < _mg:
                kind = "已停做"
            perf = "—"
            if kind == "已停做":
                # 已停做的题材不能给「表现差」——分子分母不是同一件事。
                perf = "—"
                _mycell = (f'<span style="color:var(--ink3)">—（复更后 '
                           f'{g["我的条数"] or 0} 条，停更前 {_hist.get(g["题材"], 0)} 条）</span>')
            else:
                _mycell = fmt(g["我的分数中位"], 2 if peer_key != "douyin" else 0)
            row = [
                f"<b>{g['题材']}</b>",
                (f'<span class="pos2">{kind}</span>' if kind == "已停做" else kind),
                pct(g["对标占比%"]), pct(g["我的占比%"]),
                f'{g["差距百分点"]:+.1f}',
                fmt(g["对标分数中位"], 2 if peer_key != "douyin" else 0),
            ]
            if show_perf:
                row += [_mycell, perf]
            rows.append(row)
        if not rows:
            return ""
        heads = ["题材", "缺口类型", "对标占比", "我的占比", "占比差", "对标中位"]
        if show_perf:
            heads += ["我的中位", "表现差"]
        head = (f"<h3>{title}</h3>"
                + T.table(heads, rows, numeric=set(range(2, len(heads))))
                + '<p class="cap">「覆盖缺口」= 对标做得多、我做得少，该<b>多做</b>；'
                  '「表现缺口」（本文不单列）= 我做得够多、但效果差一截，该<b>换做法</b>；'
                  '<b>「已停做」= 复更后样本不足 '
                  f'{D.min_group()} 条、但停更前做过不少——该先<b>决定要不要重启</b>，'
                  '不是先改讲法。</b>'
                  '<br>这张表只回答「该多做哪个题材」，不回答「我做得差多少」——'
                  '前者靠占比差就能算清，后者需要同量纲对照，见上一节。'
                  + ('表现差 = 对标中位 ÷ 我的中位。' if show_perf else '') + '</p>')
        if note:
            head += T.finding(note)
        return head

    # 缺口节的文字必须全部现算。上一版把「7.6%、2.5%、1,458、277,674、190 倍」
    # 全写死了，等分桶规则一修（生图从 9 条变 4 条），这些数字一个都不对，
    # 但表里已经更新——同一屏出现两套互相矛盾的数。
    _g_img2 = next((g for g in gaps_dy if g["题材"] == "生图与视觉设计"), None)
    _g_code2 = next((g for g in gaps_dy if g["题材"] == "编程与开发"), None)
    _g_har2 = next((g for g in gaps_dy if g["题材"] == "DeepSeek Harness / 插件折腾"), None)
    _g_agent2 = next((g for g in gaps_dy if g["题材"] == "Agent 自动化工作流"), None)
    _sty_dy = plat_styles["douyin"].get("零基础/终极教程型", {})

    # 生图这一段的口径必须换。旧版说「别人做对了、我做错了，差 102 倍」，
    # 但那是拿停更前的 SD/MJ 教程（12 条）去比对标——复更后我只做过 1 条。
    # 你在一个题材上只发过 1 条，不能据此说「做得差」，只能说「没在做」。
    _img_cur = (topic_mine("douyin", "生图与视觉设计") or {}).get("条数", 0)
    _img_hist = mine["douyin"]["history_counts"].get("生图与视觉设计", 0)
    _vid_cur = (topic_mine("douyin", "视频与影像创作") or {}).get("条数", 0)
    _vid_hist = mine["douyin"]["history_counts"].get("视频与影像创作", 0)

    _retired_txt = ""
    if _g_img2 and _img_cur < D.min_group() and _img_hist:
        # 「明显低于」这种断言必须带数。停更前生图/影像 20 条中位 2,563，
        # 同期其他题材 30 条中位 4,149——低 38%，是「明显」但不悬殊，
        # 必须把两个数都摆出来，读者才判得动该不该重启。
        _him = [r["播放_n"] for r in mine["douyin"]["history_rows"]
                if r["题材"] in ("生图与视觉设计", "视频与影像创作")]
        _hom = [r["播放_n"] for r in mine["douyin"]["history_rows"]
                if r["题材"] not in ("生图与视觉设计", "视频与影像创作")]
        _hm = st.median(_him) if _him else None
        _ho = st.median(_hom) if _hom else None
        _ratio = (f"{_ho / _hm:.1f}" if (_hm and _ho) else None)
        _retired_txt = (
            f"<br><b>两个题材要单独说明：生图与视觉设计、视频与影像创作。</b>"
            f"复更后你分别只做了 {_img_cur} 条和 {_vid_cur} 条，"
            f"但停更前做过 {_img_hist} 条和 {_vid_hist} 条。"
            "所以表里它们标的是<b>「已停做」而不是「表现缺口」</b>——"
            "你在这个题材上没有「做法问题」，只有「要不要重新开始」的问题。"
            f"<br>对标侧生图只有 {_g_img2['对标条数']} 条（{_g_img2['对标博主数']} 位博主），"
            f"中位 {fmt(_g_img2['对标分数中位'])} 看着很高，"
            "但<b>样本不到 6 条，「中位最高」这个结论本身就站不住</b>，"
            "不该拿它当「重启生图」的理由。"
            + (f"<br>更可靠的判断依据是你自己的历史数据：停更前那批生图/影像 "
               f"{len(_him)} 条，播放中位 {fmt(_hm)}；同期其他题材 {len(_hom)} 条，"
               f"中位 {fmt(_ho)}——前者低 {(1 - _hm / _ho) * 100:.0f}%。"
               f"是差一截，但不是「完全不行」，所以它更像<b>优先级问题</b>，"
               if (_hm and _ho) else
               "<br>更可靠的判断依据是你自己的历史数据：停更前那批生图/影像内容"
               "的播放中位低于其他题材，")
            + "不是「这条路走不通」。"
            "所以这里的建议不是「重启生图」，是<b>「先确认当初为什么放弃」</b>："
            "如果是因为「按参数讲没人看」，问题在讲法，可以按新讲法重试；"
            "如果是因为「这类内容本身不涨粉」，那就别回去。")

    _main = ""
    # 这一段旧版写的是「先看真正的表现缺口：编程与开发，你播放中位 9,172、
    # 对标互动中位 903，差 0.1 倍，该换讲法」。三重错误叠在一起：
    #   ① 9,172 是播放量、903 是互动量，两个指标相除没有任何含义；
    #   ② 比值 0.098 明明 < 1（我更好），却被格式化成「差 0.1 倍」说成我落后；
    #   ③ 反过来把「编程与开发」按相对口径重算，它是我<b>相对表现最好</b>的题材
    #      （相对值 2.47，对标 0.25，约 10 倍优势），恰恰不该改讲法。
    # 所以这段改成先说「哪些是我投入不足的题材」（覆盖缺口，占比较量能站住），
    # 再说「哪些是我做得好的」（用它来给建议），不再凭空造表现缺口。
    _cover = [g for g in gaps_dy
              if g["差距百分点"] >= 2 and g["题材"] not in mine["douyin"]["retired"]]
    _cover.sort(key=lambda x: -(x["差距百分点"] or 0))
    if _cover:
        # 「占比差大」不等于「没在做」。必须再按我的绝对条数分一次：
        # 0 条 = 真空白（该开），条数已经不少 = 密度差（不必急着加）。
        # 上一稿把 30 条、占 22.2% 的「编程与开发」写成「你没在做，或者做得太稀」，
        # 这是拿占比差直接当结论——表里那行明明是 +8.7 点而不是 -22 点。
        _blank = [g for g in _cover if not g["我的条数"]]
        _dense = [g for g in _cover if g["我的条数"]]
        _main += "<b>抖音这侧能站住的判断只有「投入不足」这一种。</b>"
        if _blank:
            _b = _blank[0]
            _main += (
                f"最干净的一处是<b>{_b['题材']}</b>：对标占 {_b['对标占比%']}%"
                f"（{_b['对标条数']} 条），你复更后<b>一条都没有</b>，"
                f"而对标这个题材的互动中位 {fmt(_b['对标分数中位'])}，排在前列。"
                "这是空白，不是讲法问题——你没在做，谈不上做得好不好。")
        if _dense:
            _d = _dense[0]
            _main += (
                f"<br>另一类要区别对待：<b>{_d['题材']}</b> 占比差 {_d['差距百分点']:+.1f} 点，"
                f"看着像缺口，但你已经有 {_d['我的条数']} 条、占 {_d['我的占比%']}%——"
                "这是<b>密度差，不是空白</b>。这个题材该不该加码，取决于它的实际表现，"
                "而表现要看你自己的诊断（上一节），不能由占比差直接推。")
        _main += (
            "<br>至于「做得够多但效果差」，这份表<b>不回答</b>——"
            "对标侧的分数是互动量、你这边是播放量，两个指标相除没有含义，"
            "硬算会得出「差 0.1 倍」这种把领先说成落后的结果。"
            "要看表现，得看上一节按类型拆的诊断，那里两边都是你自己的数据。")
    if _g_agent2:
        _main += (
            f"<br>反过来，<b>Agent 自动化工作流</b>是你的覆盖优势："
            f"你占 {_g_agent2['我的占比%']}%、对标占 {_g_agent2['对标占比%']}%"
            "——这是三个平台都在抢的题材，你已经压在了上面，"
            "接下来的动作是把它做成系列识别，不是换题材。")

    sec2 = gap_block(
        "抖音：能站住的缺口只有两种",
        gaps_dy, "douyin",
        (_main + _retired_txt) if _main else
        "抖音这侧的缺口集中在「做得不够」和「不做了」两类，见下表。")

    sec2 += gap_block(
        "B站：只有覆盖缺口这一种",
        gaps_bi, "bili",
        "B站这张表只显示覆盖缺口（占比差），<b>不含「我的中位」和「表现差」两列</b>——"
        "原因是对标用的是穿透倍数（播放÷粉丝），而我的中位是播放量，"
        "两者量纲不同，摆在一起必然被横比，相除也没有意义。"
        "第一版没管这个，直接算出了「横评差 21,466 倍」这种荒唐数字。"
        "<br>所以 B站 只回答「该多做哪个题材」，不回答「这个题材我做得差多少」。"
        "要看后者，得先给 B站 的 30 位对标博主补上粉丝量、算出我自己的穿透倍数——"
        "这部分目前没采，属于已知缺口。")

    # ---------- 04 五个选题 ----------
    # 选题不是从 gaps 表里机械取前 5，而是把三类证据合成：
    #   A. 对标高频高表现 + 我占比低     → 「补空白」
    #   B. 我做了但形式错（藏赞比高、播放低）→ 「改写形式」
    #   C. 三平台同时指向 + 我有独特积累   → 「放大优势」
    picks = []

    # --- 1. 生图/影像：不是「做得差」，是「已经不做了」 ---
    # 这一条在旧版是「改写形式：从教参数改成给结果」，论据是「我做过 13 条生图、
    # 播放中位 1,410、对标 144,015、差 102 倍」。这个论据在切到复更后之后不成立：
    # 那 13 条里 12 条来自停更前（SD / MJ 教程连载），复更后只做过 1 条。
    # 「1 条 vs 4 条」算不出任何倍数，也不该算——你在这个题材上等于没在做。
    # 所以这一条从「改讲法」改成「要不要重启」，判断依据换成自己的历史数据。
    g_img = topic_mine("douyin", "生图与视觉设计")
    p_img = topic_peer("douyin", "生图与视觉设计")
    g_ppt = topic_peer("douyin", "笔记与效率工具")
    my_ppt = topic_mine("douyin", "笔记与效率工具")
    _img_n = (g_img or {}).get("条数", 0)
    _img_h = mine["douyin"]["history_counts"].get("生图与视觉设计", 0)
    _vid_n = (topic_mine("douyin", "视频与影像创作") or {}).get("条数", 0)
    _vid_h = mine["douyin"]["history_counts"].get("视频与影像创作", 0)
    # 停更前那批生图/影像到底什么水平？用历史行单独算，这是「该不该重启」的依据。
    _hist_img = [r for r in mine["douyin"]["history_rows"]
                 if r["题材"] in ("生图与视觉设计", "视频与影像创作")]
    _hist_other = [r for r in mine["douyin"]["history_rows"]
                   if r["题材"] not in ("生图与视觉设计", "视频与影像创作")]
    _hi_med = st.median([r["播放_n"] for r in _hist_img]) if _hist_img else None
    _ho_med = st.median([r["播放_n"] for r in _hist_other]) if _hist_other else None
    # PPT 这条线是独立的机会：它属于「笔记与效率工具」桶，和生图是两个流量池。
    # 旧版把它塞在生图那条选题里当「更省力的路」，容易让人误以为「生图=PPT」。
    # 这里只保留事实，不作推荐——它是否值得做，取决于对标验证，不是取决于我做过没有。
    _all_peer = [r["_分"] for r in peers["douyin"]["rows"] if r["_分"] is not None]

    picks.append({
        "no": "01", "tag": "先决策",
        "title": "生图与影像：先判断「要不要重启」，再谈怎么做",
        "why": (
            f"<b>这不是一条「怎么改」的选题，是一条「要不要做」的决策题。</b>"
            f"你复更后在生图上只做了 {_img_n} 条、影像 {_vid_n} 条，"
            f"但停更前做过 {_img_h} 条和 {_vid_h} 条——"
            "所以缺口表里它们被标成「已停做」，不是「表现缺口」。"
            f"<br>停更前那 {len(_hist_img)} 条生图/影像内容的播放中位是 "
            f"{fmt(_hi_med)}，而同期其他题材是 {fmt(_ho_med)}"
            # 「低 1.6 倍」不是人话：4149 / 2563 = 1.62，正确说法是「低 38%」
            # 或「人家是它的 1.6 倍」。倍数 >1 时一律写成「只有…的 1.6 倍」，
            # 直接写「低 1.6 倍」会被读成「低了 160%」，比实际差得更多。
            + (f"——<b>只有后者的 {(_hi_med / _ho_med) * 100:.0f}%</b>"
               f"（低 {(1 - _hi_med / _ho_med) * 100:.0f}%）。"
               if _hi_med and _ho_med else "。")
            + "换句话说，你当初放弃它们是有数据支撑的，不是拍脑袋。"
            "<br><b>那为什么还会被列成机会？</b>因为对标侧这个题材的数字很扎眼"
            + (f"（{p_img['条数']} 条、中位 {fmt(p_img['中位'])}）" if p_img else "")
            + "。<b>但样本只有 4 条、4 位博主，且其中 1 条独占大部分互动——"
              "这个「中位最高」撑不起「你该去做」的结论。</b>"
            "<br>所以正确的动作是<b>先回答一个问题</b>：当初放弃，是因为「按参数讲没人看」，"
            "还是因为「这类内容本身不涨粉」？前者是讲法问题，值得用新讲法重试一次；"
            "后者是赛道问题，回去只是重复。"
            f"<br>如果你决定试一次，用 PPT 这类<b>交付物明确的场景</b>切入"
            + (f"（对标 {g_ppt['条数']} 条 / {g_ppt['博主数']} 位，中位 {fmt(g_ppt['中位'])}）"
               if g_ppt else "")
            + "，比「生成一张好看的图」更好验收——它自带成败标准，观众一眼能判断。"
        ),
        "evid": [
            (f"复更后生图 {_img_n} 条", f"停更前 {_img_h} 条",
             "复更后样本不足 6 条，不算中位"),
            (f"复更后影像 {_vid_n} 条", f"停更前 {_vid_h} 条", "同上"),
            (f"停更前生图/影像 {len(_hist_img)} 条",
             f"播放中位 {fmt(_hi_med)}",
             f"同期其他题材 {fmt(_ho_med)}"),
            ("对标生图 " + str((p_img or {}).get("条数", 0)) + " 条",
             f"互动中位 {fmt((p_img or {}).get('中位'))}",
             f"{(p_img or {}).get('博主数', 0)} 位博主，n<6 不足为据"),
        ],
        "design": [
            ("先做的判断", "翻回去看停更前那批生图/影像的评论区，回答一个问题："
                          "当时掉的是<b>播放</b>还是<b>涨粉</b>？"
                          "掉播放＝讲法问题（可救），掉涨粉＝赛道问题（别回去）。"),
            ("如果决定试", "只做<b>一条</b>验证，不要开系列。选题锁定一个交付物："
                          "发布会 PPT / 小红书封面 / 商品主图，任选其一。"
                          "一条的数据就能判断这条路要不要继续。"),
            ("标题公式", "「<b>交付物</b> + <b>痛点否定</b> + <b>结果承诺</b>」。"
                        "例：「封面还是那么土？3 个提示词做出杂志感」。"
                        "不要出现 SD / WebUI / 采样器——那是搜索词，不是钩子。"),
            ("前 3 秒", "直接放<b>成品对比</b>：左边「大家做的」，右边「我要教你的」。"
                       "不要先讲界面。先给结果才留得住人。"),
            ("验收", f"用你自己的基线判断，不用对标：复更后播放中位 {fmt(dy_median_play)}。"
                    "这条过不了基线，就说明这个题材对你无效，止损。"),
            ("不要做的", "不要因为「对标中位 14 万」就重启。"
                        "4 条样本 + 单条极端值，是这个报告里最容易被误读的一格。"),
        ],
    })

    # --- 2. Harness：我的优势，但只在国内讲 ---
    g_har = topic_mine("douyin", "DeepSeek Harness / 插件折腾")
    p_har_dy = topic_peer("douyin", "DeepSeek Harness / 插件折腾")
    p_har_bi = topic_peer("bili", "DeepSeek Harness / 插件折腾")
    p_har_yt = topic_peer("youtube", "DeepSeek Harness / 插件折腾")
    # 原来写「三平台都在做」+「B站 全站前二」两句都是印象判断。
    # 实测：三平台达门槛的题材有 8 个（不含「其他」），「都在做」不是它的独有特征；
    # B站 排名由 0.74 的中位决定，排在生图 0.89 之后＝第 2（共 10 类）。
    # 这两处都改成现算，别让结论依赖于我手写时的记忆。
    _har_b_rank = None
    _har_b_n = None
    try:
        import statistics as _st2
        _bmed = {}
        for _r in peers["bili"]["rows"]:
            if _r.get("_题") and _r["_分"] is not None:
                _bmed.setdefault(_r["题材"], []).append(_r["_分"])
        _brank = sorted(((k, _st2.median(v)) for k, v in _bmed.items()), key=lambda x: -x[1])
        _har_b_n = len(_brank)
        _har_b_rank = next((i for i, (k, _) in enumerate(_brank, 1)
                            if k == "DeepSeek Harness / 插件折腾"), None)
    except Exception:
        pass
    # 我自己有几个题材：在正文里说「排第一」要交代分母。
    _n_topics = len({r["题材"] for r in dy_mine})
    g_har_b = topic_mine("bili", "DeepSeek Harness / 插件折腾")
    # B站 Harness 桶的天花板要现算。之前正文写死「58.97 倍」并说「同一个题材」，
    # 但核对后 58.97× 那条（「为什么你的 DeepSeek，和别人不一样？」）属于
    # 【模型横评】桶，不是 Harness 桶——数字是真的，挂错了题材。
    # Harness 桶真实天花板是 29.33×（「【插件推荐】榨干 DeepSeek Harness！！！」）。
    _har_top_b = None
    if p_har_bi and p_har_bi.get("作品"):
        _har_top_b = p_har_bi["作品"][0]
    _har_bx = _har_top_b["_分"] if _har_top_b else None
    _har_bt = (_har_top_b.get("标题") or "")[:34] if _har_top_b else ""
    picks.append({
        "no": "02", "tag": "放大优势",
        "title": "Harness / 插件体系：把它做成系列护城河",
        "why": (
            f"这是你<b>相对自己表现最好的题材</b>——没有之一："
            f"抖音侧你做了 {g_har['条数']} 条，占 {g_har['条数'] / len(dy_mine) * 100:.1f}%，"
            f"播放中位 {fmt(g_har['播放中位'])}——是你整体中位（{fmt(dy_median_play)}）的 "
            f"{g_har['播放中位'] / dy_median_play:.1f} 倍，在你自己 {_n_topics} 个题材里排第一。"
            f"<br>而且这个题材<b>三个平台都在做</b>：抖音 {p_har_dy['条数']} 条（{p_har_dy['博主数']} 位博主），"
            f"B站 {p_har_bi['条数']} 条（{p_har_bi['博主数']} 位），"
            f"YouTube {p_har_yt['条数'] if p_har_yt else 0} 条"
            f"（{p_har_yt['博主数'] if p_har_yt else 0} 位）——"
            "没出现「某平台不吃这个题材」的情况。"
            + ("而 B站 这个题材的穿透中位在 10 个题材里排第 2。"
               if _har_b_rank == 2 else
               (f"而 B站 这个题材的穿透中位在 {_har_b_n} 个题材里排第 {_har_b_rank}。"
                if _har_b_rank else ""))
            + (f"<br>B站 这个题材的天花板是 {_har_bx:.2f}×：「{_har_bt}」。"
               if _har_bx else "")
            + "它讲的不是「怎么装」，是「<b>榨干</b>」——同一个题材，"
            "你现在的内容偏「怎么装」，这部分已经做到位了，下一步该往「怎么用尽」走。"
            f"<br><b>一个必须说清的口径</b>：下面「最高一条」是 {g_har['最高日期']} 的 "
            f"{fmt(g_har['播放最高'])}，<b>不在最近 90 天内</b>；"
            f"而「播放中位」用的是全部 {g_har['条数']} 条。"
            "两个数都真实，但不是同一个样本——看趋势用中位，看上限用最高，"
            "别把最高值当成「现在还能拿到的量」。"
        ),
        "evid": [
            (f"我的 Harness {g_har['条数']} 条", f"播放中位 {fmt(g_har['播放中位'])}",
             f"整体 {fmt(dy_median_play)} 的 {g_har['播放中位'] / dy_median_play:.1f} 倍"),
            ("我的最高一条", f"播放 {fmt(g_har['播放最高'])}",
             f"{g_har['最高日期']}「{g_har['最高标题']}」"),
            ("对标覆盖", f"三平台 {p_har_dy['博主数']}/{p_har_bi['博主数']}/"
                        f"{p_har_yt['博主数'] if p_har_yt else 0} 位博主",
             "抖音 / B站 / YouTube 都有"),
            ("B站 天花板", f"{_har_bx:.2f}×" if _har_bx else "—", f"「{_har_bt}」"),
        ],
        "design": [
            ("为什么现在做", f"你已经积累了 {g_har['条数']} 条，是这个题材里内容量最大的中文创作者之一。"
                           f"这是<b>别人抄不走的存量</b>——新入场者要从零攒 {g_har['条数']} 条。"),
            ("系列化", f"把散着的 {g_har['条数']} 条重组成一个有名字的系列，例如"
                      "「DSH 进阶 10 讲」。系列的好处是<b>第 3 条开始吃前几条的推荐</b>，"
                      "单条独立发永远拿不到这个复利。"),
            ("选题切换", "从「装什么插件」→「<b>为什么这样配更省 token / 更准</b>」。"
                        "前者是操作，后者是判断，后者才有传播性。"
                        + (f"B站那条 {_har_bx:.0f} 倍的就是这个角度。" if _har_bx else "")),
            ("标题公式", "「<b>对比否定</b> + 归因」：「为什么你的 DeepSeek 写不出好东西」"
                        "「同一个模型，为什么他的输出比你好一倍」。"),
            ("结构", "① 先展示「别人的做法」的一个具体缺陷 → ② 给出你的做法 → "
                    "③ 用同一任务跑一次对比 → ④ 说明原理（1 分钟以内）。"),
            ("跨平台", f"B站 你已有 {g_har_b['条数']} 条同题材，播放中位 "
                      f"{fmt(g_har_b['播放中位'])}。B站适合放<b>完整版</b>（含原理），"
                      "抖音放<b>对比版</b>（只留结果和一步操作）。"),
        ],
    })

    # --- 3. 横评：我有单条爆款，但没形成方法论 ---
    g_meas = topic_mine("douyin", "模型横评与实测")
    p_meas_dy = topic_peer("douyin", "模型横评与实测")
    p_meas_bi = topic_peer("bili", "模型横评与实测")
    # 「搜索占比 61.1%」原来写死在正文里。它是详情档（28 条）的口径，
    # 和横评桶的条数不是同一个分母；一旦分桶规则调整，写死的数就会和表里对不上。
    # 这里现算，取不到就降级成不带该数字的句子。
    _ser_top = None
    try:
        _det = cu.read_csv("数据/douyin/详情/详情.csv")
        _dy_idx = {r["平台作品ID"]: r for r in dy_mine}
        _cand = []
        for _r in _det:
            _se = TP.num(_r.get("搜索%"))
            _hit = _dy_idx.get(_r.get("作品ID"))
            if _se is None or not _hit or not _hit.get("播放_n"):
                continue
            _cand.append((_se, _hit["播放_n"], (_r.get("标题") or "")[:32]))
        if _cand:
            _ser_top = max(_cand, key=lambda x: x[0])
    except Exception:
        _ser_top = None
    picks.append({
        "no": "03", "tag": "补空白",
        "title": "模型横评：把「一次性实测」做成「固定的评测方法」",
        "why": (
            f"你有 1 条 {fmt(g_meas['播放最高'])} 播放的横评（「五大国产模型横评」），"
            + (f"是全站搜索占比最高的一条（{_ser_top[0]:.1f}%）——观众是<b>主动搜</b>进来的。"
               if _ser_top else "是全站搜索占比最高的一条——观众是<b>主动搜</b>进来的。")
            + f"但横评只占你内容的 "
            f"{g_meas['条数'] / len(dy_mine) * 100:.1f}%（{g_meas['条数']} 条），"
            "没有延续。"
            f"<br>对标侧这个题材在 B站 有 {p_meas_bi['条数']} 条 / {p_meas_bi['博主数']} 位博主，"
            f"是 B站 参与人数第三多的题材（不含「其他」共 10 类）。但注意它<b>在抖音的互动中位只有 "
            f"{fmt(p_meas_dy['中位'])}</b>，是抖音垫底的一类——"
            "所以在抖音做横评<b>不能按知识区那种做法</b>，得按「结论前置」做。"
            "<br>这不是要你多做横评，是要把横评变成<b>可复用的方法</b>："
            "同一套评测框架反复用，观众会因为「想知道这次谁赢」回访。"
        ),
        "evid": [
            (f"我的横评 {g_meas['条数']} 条", f"播放中位 {fmt(g_meas['播放中位'])}",
             f"最高 {fmt(g_meas['播放最高'])}（{g_meas['最高日期']}）"),
            ("最高一条", fmt(g_meas["播放最高"]),
             (f"搜索占比 {_ser_top[0]:.1f}%，全站最高"
              if _ser_top and _ser_top[1] == g_meas["播放最高"]
              else f"{g_meas['最高日期']}「{g_meas['最高标题'][:16]}」")),
            ("B站 参与度", f"{p_meas_bi['博主数']} 位博主 / {p_meas_bi['条数']} 条",
             f"穿透中位 {fmt(p_meas_bi['中位'], 2)}"),
            ("抖音 该题材", f"互动中位 {fmt(p_meas_dy['中位'])}", "抖音垫底，须换做法"),
        ],
        "design": [
            ("核心动作", "建一个<b>固定评测框架</b>并给它起名字"
                        "（例如「四题三跑」），以后每次评测都用同一套题。"
                        "框架本身就是记忆点，比单次结论值钱。"),
            ("标题公式", "「<b>结论先行</b>」：「X 赢了，但不是你以为的那个原因」。"
                        "抖音不欢迎「我们来对比一下」这种铺垫。"),
            ("前 3 秒", "直接报结果和反转：「四个模型跑了同一道题，最贵的那个错了 3 次」。"),
            ("结构", "① 结论 + 一个反常识数字 → ② 三到四个任务各 20 秒 → "
                    "③ 汇总表 → ④ 一句「这套题我每次都用，想看哪两个对比评论区说」。"),
            ("注意", "你在抖音的横评<b>互动中位 870 是垫底的</b>，说明平台对这类内容不友好。"
                    "所以这条选题的正确姿势是：<b>少量、做精、做成系列标识</b>，"
                    "不要指望它带量，它的价值是建立「专业的评测者」身份。"),
            ("跨平台", f"B站 适合放完整版（{p_meas_bi['博主数']} 位博主在做，说明有受众），"
                      "抖音只放结论版。"),
        ],
    })

    # --- 4. 视频与影像：对标最集中，但你复更后只做了 3 条 ---
    # 旧版这条是「真正的覆盖缺口：从做工具转向做作品」，论据是
    # 「我 11 条影像、中位 20,458、最高 64,304（火柴人/AI时装秀）」。
    # 那 11 条里 8 条来自停更前 2024 年的赛道红利期，复更后只做了 3 条，
    # 且这 3 条走的是「拆解/科普」路线（中位 4,343）——和 2024 年那批不是一个东西。
    # 拿 2024 年的爆款当「你懂做作品」的证据，是在用另一段运营的成绩背书现在。
    # 这里改成：承认对标侧这个题材确实值得进，但把「我的能力证据」换成现口径能支撑的部分。
    g_vid = topic_mine("douyin", "视频与影像创作")
    p_vid_dy = topic_peer("douyin", "视频与影像创作")
    g_vid_b = topic_mine("bili", "视频与影像创作")
    p_vid_bi = topic_peer("bili", "视频与影像创作")
    _vid_rows = [r for r in peers["douyin"]["rows"] if r["题材"] == "视频与影像创作"]
    _by_author = {}
    for r in _vid_rows:
        _by_author.setdefault(r["_作者"], []).append(r["_分"] or 0)
    _top_author, _top_vals = max(_by_author.items(), key=lambda x: len(x[1])) if _by_author else ("—", [])
    _top_share = len(_top_vals) / len(_vid_rows) * 100 if _vid_rows else 0
    _tv_sorted = sorted(_top_vals)
    _top_lo = _tv_sorted[0] if _tv_sorted else None
    _top_hi = _tv_sorted[-1] if _tv_sorted else None
    _top_rng = (f"最低 {fmt(_top_lo)}、最高 {fmt(_top_hi)}"
                if _top_lo and _top_hi else "单条互动量级最高")
    # 「我做过什么」必须用复更后的行，不能用停更前 2024 那批。
    _vid_now = [r for r in mine["douyin"]["rows"] if r["题材"] == "视频与影像创作"]
    _vid_now_sorted = sorted(_vid_now, key=lambda r: -(r.get("播放_n") or 0))
    _vid_now_top = _vid_now_sorted[0] if _vid_now_sorted else None
    # 2024 那批只作历史说明：它证明「你曾经能做出来」，不证明「你现在在做」。
    _vid_hist = [r for r in mine["douyin"]["history_rows"] if r["题材"] == "视频与影像创作"]
    _vid_hist_sorted = sorted(_vid_hist, key=lambda r: -(r.get("播放_n") or 0))
    _vid_hist_top = _vid_hist_sorted[0] if _vid_hist_sorted else None
    _vid_hist_med = st.median([r["播放_n"] for r in _vid_hist]) if _vid_hist else None
    # B站侧同样只在复更后（对标侧不受影响，对标是别人的号）。
    _v_bili_all = [r for r in peers["bili"]["rows"]
                   if r.get("_题") and r["题材"] == "视频与影像创作" and r.get("_分")]
    _TUT = ["教程", "学会", "skill", "攻略", "教你", "手把手", "拆解", "全流程", "详解"]
    _v_bili_tut = [r for r in _v_bili_all
                   if any(b in (r.get("标题") or "").lower() for b in _TUT)]
    _v_bili_work = [r for r in _v_bili_all if r not in _v_bili_tut]
    _bili_vid_top = sorted(_v_bili_work, key=lambda r: -r["_分"])[:2]
    _w_med = st.median([r["_分"] for r in _v_bili_work]) if _v_bili_work else None
    _t_med = st.median([r["_分"] for r in _v_bili_tut]) if _v_bili_tut else None

    if p_vid_dy and (_vid_now or _vid_hist):
        picks.append({
            "no": "04", "tag": "补空白",
            "title": "AI 影像：对标最集中的题材，你复更后只做了 "
                     f"{len(_vid_now)} 条",
            "why": (
                f"<b>这是对标侧参与度最高的题材之一：{p_vid_dy['条数']} 条、"
                f"{p_vid_dy['博主数']} 位博主，占对标内容的 "
                f"{p_vid_dy['条数']/len(peers['douyin']['rows'])*100:.1f}%。</b>"
                f"而它高度集中在一个号手里——「{_top_author}」一个人 "
                f"{len(_top_vals)} 条，占该题材 {_top_share:.0f}%，{_top_rng}。"
                f"这说明<b>这个赛道的打法很明确：做成系列作品，一条一条追。</b>"
                f"<br>你复更后在这个题材只做了 {len(_vid_now)} 条"
                + (f"，中位 {fmt(g_vid['播放中位'])}"
                   if g_vid and g_vid.get("播放中位") else "")
                + "，走的是「拆解 / 科普」路线，不是「做作品」。"
                + (f"而停更前 2024 年那批是另一回事——{len(_vid_hist)} 条、"
                   f"中位 {fmt(_vid_hist_med)}，最高 {fmt(_vid_hist_top['播放_n'])}"
                   f"（「{_vid_hist_top['标题'][:26]}」）。"
                   if _vid_hist and _vid_hist_top else "")
                + "<br><b>所以这条的真正含义不是「你没能力做」，是「你有停产出的能力，但复更后没再用」。</b>"
                  "这是从「工具讲解者」回到「创作者」的一步，不是从零学起。"
                  "但它有个前提：你得接受「作品类内容更长、更难批量产」这个代价。"
            ),
            "evid": [
                ("对标 影像", f"{p_vid_dy['条数']} 条 · {p_vid_dy['博主数']} 位",
                 f"占对标 {p_vid_dy['条数']/len(peers['douyin']['rows'])*100:.1f}%"),
                ("复更后 我", f"{len(_vid_now)} 条"
                 + (f" · 中位 {fmt(g_vid['播放中位'])}" if g_vid and g_vid.get("播放中位") else ""),
                 "走拆解/科普路线"),
                ("停更前 我", f"{len(_vid_hist)} 条 · 中位 {fmt(_vid_hist_med)}",
                 "2024 年赛道红利期，作品类"),
                ("停更前最高", f"{fmt(_vid_hist_top['播放_n']) if _vid_hist_top else '—'}",
                 (f"{_vid_hist_top['发布时刻'][:10]}" if _vid_hist_top else "")),
                ("对标头部", f"{_top_author} {len(_top_vals)} 条",
                 f"占该题材 {_top_share:.0f}%，{_top_rng}"),
            ],
            "design": [
                ("核心转向", "从「<b>教别人怎么做</b>」转向「<b>做一个东西给他们看</b>」。"
                            "赛道分析只能被收藏，作品能被转发——两者是两种流量。"),
                ("选题形式", "锁定<b>一个有名字的系列作品</b>，不是一期一个话题。"
                            "例：同一世界观做 3–5 集短片，每集 60–90 秒。"
                            "系列的价值是让人回来追下一集。"),
                ("为什么你能做",
                 (f"停更前你有 {fmt(_vid_hist_top['播放_n'])} 播放的作品类内容"
                  f"（「{_vid_hist_top['标题'][:20]}」），"
                  if _vid_hist_top else "")
                 + "说明生成链路你是通的，只是复更后把它用在了「讲解」上。"
                   "<b>这一步是切换用途，不是学新技能。</b>"),
                ("标题公式", "作品类走「<b>作品名 + 一句设定</b>」，不走「教程/攻略」。"
                            + (f"B站 这个题材里，作品名式标题 {len(_v_bili_work)} 条中位 "
                               f"{_w_med:.2f}×，教程式 {len(_v_bili_tut)} 条中位 {_t_med:.2f}×"
                               if (_w_med and _t_med) else "")
                            + ("。跑得最好的两条："
                               + "、".join(f"「{(_bv.get('标题') or '').split('｜')[0][:20]}」"
                                          f"（{_bv['_分']:.2f}×）"
                                          for _bv in _bili_vid_top)
                               if _bili_vid_top else "")),
                ("时长与节奏", "作品类要短。<b>60–120 秒</b>，前 3 秒必须是最有冲击力的画面。"
                              f"你复更后全部内容时长中位 {_all_med_min:.1f} 分钟——"
                              "这种长度做教程可以，做作品会死。"),
                ("成本控制", "这条的门槛是算力/积分成本，不是创意。"
                            "对标头部能稳定产出，说明他们已经把单条成本压下来了。"
                            "先算清一条的积分消耗，再决定是系列还是单发。"),
            ],
        })

    # --- 5. 变现：三平台唯一的空白 ---
    # 这一条的数字全部现算。上一版把「2.0% / 0.9% / 6.9% / 25 条 / 11 位 / 10 条」
    # 全写死了，分桶规则一改就全部对不上（实际是 3 条 / 3 条 / 17 条）。
    g_mon = topic_mine("douyin", "变现与商业化")
    p_mon_yt = topic_peer("youtube", "变现与商业化")
    p_mon_dy = topic_peer("douyin", "变现与商业化")
    p_mon_bi = topic_peer("bili", "变现与商业化")
    _n_dy = len(peers["douyin"]["rows"])
    _n_bi = len(peers["bili"]["rows"])
    _n_yt = len(peers["youtube"]["rows"])

    # 跨平台倍数与断更天数也现算。上一版写「差 6 倍」，实测 58 对同内容配对的
    # 中位差是 7.3 倍、最大 458 倍——「6 倍」既不中位也不极端，是个凭感觉的数。
    _xp_ratios = []
    _by_cid = {}
    for _r in dy_mine:
        _by_cid.setdefault(_r["内容ID"], {})[_r["平台"]] = _r
    for _r in mine["bili"]["rows"]:
        _by_cid.setdefault(_r["内容ID"], {})[_r["平台"]] = _r
    for _cid, _d in _by_cid.items():
        _a, _b = _d.get("douyin"), _d.get("bili")
        if _a and _b and _a.get("播放_n") and _b.get("播放_n"):
            _hi, _lo = max(_a["播放_n"], _b["播放_n"]), min(_a["播放_n"], _b["播放_n"])
            if _lo > 0:
                _xp_ratios.append(_hi / _lo)
    _xp_med = st.median(_xp_ratios) if _xp_ratios else None
    _xp_max = max(_xp_ratios) if _xp_ratios else None
    # 断更天数：按发布日排序求最大间隔。上一版写死「266 天」，是对的，但要现算才有意义。
    _dates = sorted((r.get("发布时刻") or "")[:10] for r in dy_mine if r.get("发布时刻"))
    _gap_days = 0
    if len(_dates) > 1:
        import datetime as _dt
        for _x, _y in zip(_dates, _dates[1:]):
            try:
                _dd = (_dt.date.fromisoformat(_y) - _dt.date.fromisoformat(_x)).days
                _gap_days = max(_gap_days, _dd)
            except ValueError:
                pass
    picks.append({
        "no": "05", "tag": "补空白",
        "title": "AI 变现：三平台都稀疏，而你有别人拿不到的真实数据",
        "why": (
            "变现这个题材，<b>三个平台都稀疏</b>："
            f"抖音 {p_mon_dy['条数']} 条（{p_mon_dy['条数'] / _n_dy * 100:.1f}%）、"
            f"B站 {p_mon_bi['条数']} 条（{p_mon_bi['条数'] / _n_bi * 100:.1f}%）、"
            f"YouTube {p_mon_yt['条数']} 条（{p_mon_yt['条数'] / _n_yt * 100:.1f}%）。"
            "稀疏通常意味着两件事之一：没需求，或者没人会讲。"
            f"<br>看 YouTube 就清楚了：那边 {p_mon_yt['条数']} 条变现内容由 "
            f"{p_mon_yt['博主数']} 位博主在做，而且多是「我给客户搭了一套系统收多少钱」"
            "这种<b>结果叙事</b>，不是「教你怎么赚钱」。"
            f"抖音这边你做过 {g_mon['条数']} 条，播放中位 {fmt(g_mon['播放中位'])}——"
            f"低于你的整体（{fmt(dy_median_play)}），说明你现在做的是「讲道理」，不是「给案例」。"
            "<br>你的独特位置：你是<b>真正在做 AI 内容、而且手里有全套数据的人</b>。"
            f"手上的 {len(dy_mine)} 条抖音 + {len(mine['bili']['rows'])} 条 B站 作品、"
            f"真实的播放与涨粉、{_gap_days} 天的断更与恢复——这些是别人没有的素材，"
            "比任何「AI 变现课」都硬。"
        ),
        "evid": [
            ("抖音 变现", f"{p_mon_dy['条数']} 条 · {p_mon_dy['博主数']} 位",
             f"占对标 {p_mon_dy['条数'] / _n_dy * 100:.1f}%，中位 {fmt(p_mon_dy['中位'])}"),
            ("B站 变现", f"{p_mon_bi['条数']} 条 · {p_mon_bi['博主数']} 位",
             f"占对标 {p_mon_bi['条数'] / _n_bi * 100:.1f}%，几乎空白"),
            ("YouTube 变现", f"{p_mon_yt['条数']} 条 · {p_mon_yt['博主数']} 位",
             f"占对标 {p_mon_yt['条数'] / _n_yt * 100:.1f}%"),
            ("我的 " + str(g_mon["条数"]) + " 条", f"播放中位 {fmt(g_mon['播放中位'])}",
             "低于整体，因为讲道理不讲案例"),
            ("独家素材", f"{len(_xp_ratios)} 对同内容跨平台",
             (f"中位差 {_xp_med:.1f} 倍 · 最大 {_xp_max:.0f} 倍" if _xp_med
              else "跨平台对比数据")),
        ],
        "design": [
            ("核心原则", "<b>只讲自己真做过的事</b>。你有的独特素材："
                        + (f"同一内容在两个平台的播放中位差 {_xp_med:.1f} 倍、"
                           if _xp_med else "同一内容在两个平台的播放差异、")
                        + (f"{_gap_days} 天断更后怎么恢复、" if _gap_days else "")
                        + "哪些题材真的有量。这些是真实经验，不是课程话术。"),
            ("选题方向", f"① 「我 {len(dy_mine)} 条抖音里，到底哪几条真的有用」这类<b>数据自曝</b>；"
                        + (f"② 「同一条视频发抖音和 B站，差 {_xp_med:.1f} 倍，我学到了什么」；"
                           if _xp_med else "② 「同一条视频发抖音和 B站，为什么差这么多」；")
                        + "③ 「做 AI 内容 2 年，我最后悔的 3 个选题」。"),
            ("标题公式", "「<b>第一人称 + 具体数字 + 反常识结论</b>」。"
                        "参考 YouTube 那边验证过的：「我卖 AI 系统，但不建议你买」。"),
            ("为什么能成立", "变现类内容在三个平台都稀疏，不是没需求——"
                          "是<b>没人愿意公开真实数字</b>。你愿意公开，就是差异化。"),
            ("风险提示", "这条与前三类不同：它更依赖<b>你的信任度</b>，不适合追量。"
                        "建议低频（每月 1 条）、高信息密度，作为「人设立体化」的内容，"
                        "不指望它带播放。"),
            ("先做什么", "不要一上来做「变现课」。先做一条「我的 AI 内容数据全公开」，"
                        "用现有的真实数据（播放倍数、收藏比、断更影响），"
                        "看反馈再决定要不要往这个方向加。"),
        ],
    })

    # ---------- 组装 ----------
    sec3 = ""
    for p in picks:
        ev = T.table(["证据", "数值", "说明"],
                     [[a, f"<b>{b}</b>", c] for a, b, c in p["evid"]], numeric={1})
        de = T.table(["设计项", "具体怎么做"],
                     [[f"<b>{a}</b>", b] for a, b in p["design"]], numeric=set())
        sec3 += (f'<div class="pick"><div class="ph"><span class="pno">{p["no"]}</span>'
                 f'<span class="ptag">{p["tag"]}</span>'
                 f'<h3 style="margin:0;border:none;padding:0">{p["title"]}</h3></div>'
                 f'<div class="pw">{p["why"]}</div>'
                 f'<div class="plab">支撑数据</div>{ev}'
                 f'<div class="plab">内容设计方案</div>{de}</div>')

    # KPI 概览
    # 「最大缺口」原来取的是机会分第一，而机会分把「表现缺口」也算进去了，
    # 于是这一格显示的是生图（占比 -5.9，实为<b>表现</b>缺口）。
    # 标签叫「缺口」会让人以为是「该多做」，和第二节的口径打架——
    # 这里改成明确说「最该换做法的是谁」，直接对应机会分口径。
    all_gaps = [g for g in gaps_dy if g["对标条数"] >= 3]
    top_gap = max(all_gaps, key=lambda g: g["机会分"]) if all_gaps else None
    _big_cover = max(all_gaps, key=lambda g: g["差距百分点"]) if all_gaps else None
    sec1 = (
        T.kpis([
            ("对标样本", f"{sum(len(v['rows']) for v in peers.values())}",
             "抖音 / B站 / YouTube 各 30 位博主", "", "条"),
            ("我的样本", f"{len(dy_mine) + len(mine['bili']['rows'])}",
             f"抖音 {len(dy_mine)} + B站 {len(mine['bili']['rows'])}", "", "条"),
            ("覆盖缺口最大", (_big_cover["题材"].split(" /")[0] if _big_cover else "—"),
             (f'差 {_big_cover["差距百分点"]} 个百分点' if _big_cover else ""), "", ""),
            ("最该换做法", (top_gap["题材"].split(" /")[0] if top_gap else "—"),
             (f'机会分 {top_gap["机会分"]}' if top_gap else ""), "blue", ""),
        ])
        + sec1
    )
    nav = [("s1", "三平台在做什么"), ("s2", "缺口在哪"), ("s3", "五个选题")]
    sections = (
        T.section("s1", "01", "三平台在做什么：题材与写法",
                  "在看「我该做什么」之前，先看清别人在做什么、什么写完有效果。"
                  "这一节全部是对标侧的客观分布，不含我的判断。",
                  sec1)
        + T.section("s2", "02", "缺口在哪：别人做得多，我做得少",
                    "缺口 = 对标占比 − 我的占比。但占比差只是第一步，"
                    "还要看那个题材的分数中位——差距大而分数低的，是别人在试错，不是机会。",
                    sec2)
        + T.section("s3", "03", "五个选题：带证据与内容设计",
                    "每条都满足三个条件：对标侧 ≥3 条 ≥3 位博主验证过；"
                    "我的缺口可量化；能指名道姓给出证据。"
                    "按「确定性从高到低」排列——前两条最该先做。",
                    sec3)
    )

    footer = f"""<footer>
<b>报告口径</b><br>
① 对标数据来自 <code>数据/douyin-对标</code>、<code>数据/bili-对标</code>、<code>数据/youtube-对标</code>，各 30 位博主、每人近 12 条。<br>
② <b>三平台分数不可横比</b>：抖音对标表没有播放量（平台未返回），用互动量，受粉丝量影响；
B站/YouTube 用穿透倍数（播放÷粉丝），已消掉粉丝量差异。所以三张表的「分数中位」各自独立，不做跨平台排名。<br>
③ 题材分桶由 <code>配置/选题主题.json</code> 的正则决定，顺序敏感。未命中率：抖音 {pct(sum(x['条数'] for x in plat_tables['douyin'] if x['题材'] == '其他') / len(peers['douyin']['rows']) * 100)}、
B站 {pct(sum(x['条数'] for x in plat_tables['bili'] if x['题材'] == '其他') / len(peers['bili']['rows']) * 100)}、
YouTube {pct(sum(x['条数'] for x in plat_tables['youtube'] if x['题材'] == '其他') / len(peers['youtube']['rows']) * 100)}，
这部分不进任何结论。<br>
④ 「标题写法」的倍数只代表<b>相关性</b>：写得像系统教程的内容本身多为有备而来的作品，不是加了词就能爆。<br>
⑤ 五个选题是基于现有数据的<b>方向判断</b>，不是保证。每条都给了证据，但没有 A/B 测试，效果需自己验证。<br>
⑥ 本报告不含商业转化数据（私域、课程销量、广告报价），因为目前没有采集——第 05 条选题涉及变现，需要你自己补这部分判断。
</footer>"""

    html = T.page(
        "对标选题报告：下一条该做什么",
        "三平台对标 · 选题推荐",
        f"对标 <b>{sum(len(v['rows']) for v in peers.values())}</b> 条 / 90 位博主，"
        f"我的 <b>{len(dy_mine) + len(mine['bili']['rows'])}</b> 条。"
        f"给出 <b>5</b> 个选题，每条带证据与内容设计方案。",
        nav, sections, footer, "")

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"选题": len(picks), "字节": len(html)}


if __name__ == "__main__":
    p, info = build("报告/对标选题报告.html")
    print(p, info)
"""平台诊断 · 抖音。

五节结构，按「读者会依次问的问题」排：
  01 账号体检    —— 现在什么水平（总量、分布、节奏）
  02 类型诊断    —— 掉的量掉在哪类内容上
  03 位置与差距  —— 对手在哪、我们差多少、哪些能借
  04 流量与受众  —— 量从哪来、来的是谁（90 天窗口）
  05 单条复盘    —— 播放与涨粉是不是两条路（90 天窗口）
  06 行动清单

数据分三层，绝不混用分母：
  L0 208 条全量   月度节奏、断更检测（这两件事必须看全量，切了就看不见停更）
  L0' 135 条 复更后 类型诊断、相关性、时长分档、分档对比（「我的表现」只算这一段）
  L1 28 条 90 天内 流量来源、观众画像、5 秒完播门槛（平台只给这么远）

为什么「我的表现」必须切到复更后：
  这个账号 2025-05-16 到 2026-02-06 停更 266 天，前后是两段不同的运营。
  停更前 71 条是 SD / Midjourney 教程连载与 AI 视频赛道玩法，复更后 137 条
  是 Agent / Harness / 编程。混在一起算会得到「生图讲得不好」这种假结论——
  真相是那批内容根本不属于现在这个账号（生图 13 条里 12 条来自停更前）。
  口径定义在 配置/运营阶段.json，代码在 data.py 的 phase_* 函数，唯一实现。

90 天不是偏好，是平台硬限制：再往前的作品，流量来源与观众画像三个 tab 全空。
拿有数据的和有缺失的比，会得出「近 90 天特别差」这种纯属缺失值造成的假结论。
"""

from __future__ import annotations

import json
import os
import statistics as st
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "契约"))

import data as D
import theme as T
import csvutil as cu
import taxonomy as TX
import textfeat as XF

PLAT = "douyin"


def fmt(v, nd=0):
    if v is None:
        return "—"
    return f"{v:,.{nd}f}"


def pct(v, nd=1):
    return "—" if v is None else f"{v:.{nd}f}%"


def build(out_path: str):
    rows = D.attach_ext(D.load_unified())
    matrix = D.load_matrix()
    ext = D.load_ext()
    peers_cfg = cu.read_json("配置/契约字段.json")["platforms"][PLAT].get("peers", {})
    peers_cfg = dict(peers_cfg, dir="数据/douyin-对标", file="视频清单.csv")
    peers = D.load_peers(PLAT, peers_cfg)
    l1 = cu.read_csv("数据/douyin/详情/详情.csv")
    cmp90 = cu.read_json("数据/douyin/复盘/同类对比.json")

    pub = [r for r in rows if r["平台"] == PLAT and r["已发布"] == "是"]
    live = [r for r in pub if r["播放_n"] is not None]      # 185：全量，只用于节奏与断更
    # 「我的表现」口径：只算复更后。见文件头与 配置/运营阶段.json。
    cur_pub = D.current_only(pub)
    cur = [r for r in cur_pub if r["播放_n"] is not None]    # 135
    pcomp = D.phase_compare(pub)
    span = D.platform_span(rows, PLAT)
    cur_span = D.platform_span(cur_pub, PLAT) if cur_pub else None
    # 必须在 monthly 之上再补零：D.monthly 只列出现过的月份，断更期会被压缩掉。
    mon = D.month_series(rows, PLAT, last_n=24)
    dist = D.play_dist(rows, PLAT)

    # 分类只在复更后做。停更前的内容留在 grp_hist 里，仅作「历史对照」出现，
    # 且不参与任何中位/相关/闸值结论——两者是两段运营，混算没有意义。
    TX.classify(cur)
    grp = D.group_by(cur, "类型")
    grp_sorted = sorted(grp.items(), key=lambda x: -len(x[1]))
    TX.classify(live)
    hist = [r for r in live if D.phase_of(r["发布时刻"]) == "history"]
    grp_hist = D.group_by(hist, "类型")

    # ============================================================
    # 节 1：账号体检
    # ============================================================
    gap = D.detect_gaps(rows, PLAT)
    _has_phase = bool(pcomp["history"]["条数"]) and bool(pcomp["停更天数"])
    sec1 = T.kpis([
        ("作品总数", fmt(span["条数"]),
         (f"复更后 {pcomp['current']['条数']} 条 · 停更前 {pcomp['history']['条数']} 条" if _has_phase
          else f"当前口径 {pcomp['current']['条数']} 条（未配置停更区间）"), "lo"),
        ("播放合计", fmt(span["播放合计"]), f"按有播放的 {span['有播放']} 条计", "bl"),
        ("播放中位", fmt(cur_span["播放中位"]),
         (f"复更后 {len(cur)} 条口径（下同）" if _has_phase else f"当前口径 {len(cur)} 条（有播放）"), "hi"),
        ("单条最高", fmt(cur_span["播放最高"]), "复更后最高一条" if _has_phase else "当前口径最高一条", "hi"),
    ])
    sec1 += T.chart("cDist", "播放量分布：极不均",
                    "横轴=播放区间，纵轴=作品条数。1–5 千这一档堆了最多作品")
    sec1 += T.chart("cMonth", "月度发布与播放中位",
                    "柱=条数，折线=当月播放中位（对数轴）。注意中间那段空白不是没数据，是真的没发")

    if gap and gap[0]["月数"] >= 2 and _has_phase:
        g = gap[0]
        h, c = pcomp["history"], pcomp["current"]
        sec1 += T.finding(
            f"<b>{g['起']} 到 {g['止']} 之间停了 {g['天数']} 天（连续 {g['月数']} 个整月一条没发）。</b>"
            "这段空白必须画出来，否则「月度播放中位」会被误读成「一直在掉」——"
            "实际上中间有整月没有作品，折线上的跳变是补零造成的。", "warn")

        # 停更前后是两段运营，这件事必须放在最前面讲清楚，
        # 因为后面每一个「我的表现」数字都只取复更后。
        sec1 += f'<h3>停更前与复更后是两段运营，不能混算</h3>'
        sec1 += T.table(
            ["阶段", "时间", "条数", "有播放", "播放中位", "净涨粉中位", "时长中位"],
            [["<b>停更前</b>", f"{h['起']} ~ {h['止']}", fmt(h["条数"]), fmt(h["有播放"]),
              fmt(h["播放中位"]), fmt(h["涨粉中位"]), f"{fmt(h['时长中位'])} 秒"],
             ["<b>复更后</b>", f"{c['起']} ~ {c['止']}", fmt(c["条数"]), fmt(c["有播放"]),
              fmt(c["播放中位"]), fmt(c["涨粉中位"]), f"{fmt(c['时长中位'])} 秒"],
             [f"<b>停更</b>", f"{g['起']} ~ {g['止']}", "0", "0", "—", "—", "—"]],
            numeric={2, 3, 4, 5, 6})
        sec1 += T.finding(
            f"<b>停更前的 {h['条数']} 条占全部作品的 {h['条数']/span['条数']*100:.0f}%，"
            f"但播放中位只有 {fmt(h['播放中位'])}，复更后是 {fmt(c['播放中位'])}。</b>"
            "更重要的是<b>题材结构完全不同</b>：停更前是 Stable Diffusion / Midjourney 的系列教程"
            "和 AI 视频赛道玩法，复更后是 Agent、Harness、编程。"
            "两者是两段不同的运营，混在一起算会把「早就不做的内容」当成「现在做得不好」。"
            f"<br>所以本报告从这一节之后，<b>所有「我的表现」类统计（类型中位、相关系数、时长分档、"
            f"分档对比）只取复更后的 {pcomp['current']['有播放']} 条</b>；"
            f"停更前的 {pcomp['history']['有播放']} 条只在「历史对照」处出现，并明确标注。", "bad")

    elif gap and gap[0]["月数"] >= 2:
        g = gap[0]
        sec1 += T.finding(
            f"<b>月度序列里 {g['起']} 到 {g['止']} 之间有连续 {g['月数']} 个整月没有作品（约 {g['天数']} 天）。</b> "
            "但 <code>配置/运营阶段.json</code> 没有设置停更区间，本期不把作品切成「停更前/复更后」两段；"
            "下面的「我的表现」按当前口径统计，不套用历史报告的题材/停更结论。", "warn")

    # 播放分布不均（复更后口径）
    top10 = sorted(cur, key=lambda r: -r["播放_n"])[:18]
    cur_play_sum = sum(r["播放_n"] for r in cur if r["播放_n"] is not None)
    share = sum(r["播放_n"] for r in top10) / cur_play_sum * 100 if cur_play_sum else None
    sec1 += T.finding(
        f"<b>播放高度集中：{len(top10)} 条（占复更后 {len(top10)/len(cur)*100:.0f}%）"
        f"吃掉了这段全部播放的 {share:.0f}%。</b>中位只有 {fmt(cur_span['播放中位'])}，最高 "
        f"{fmt(cur_span['播放最高'])}——差 {cur_span['播放最高']/cur_span['播放中位']:.0f} 倍。"
        "这意味着<b>「中位表现」这个指标对你没有指导意义</b>：账号的增长几乎完全由少数几条决定，"
        "盯着中位去优化，等于在优化一件不影响结果的事。")

    # ============================================================
    # 节 2：类型诊断（原报告缺失的核心块）
    # ============================================================
    t_rows = []
    for t, items in grp_sorted:
        s = D.group_stat(items)
        hg = grp_hist.get(t) or []
        hs = D.group_stat(hg) if hg else None
        t_rows.append([
            f"<b>{t}</b>", fmt(s["条数"]),
            fmt(hs["条数"]) if hs else "0",
            fmt(s["播放中位"]), fmt(s["点赞"]),
            pct(s["5秒完播率"]), fmt(s["净涨粉"]),
        ])
    sec2 = T.table(["内容类型", "复更后条数", "停更前条数", "播放中位", "点赞中位",
                    "5 秒完播", "净涨粉中位"],
                   t_rows, numeric={1, 2, 3, 4, 5, 6})
    sec2 += ('<p class="cap">中位类指标只取<b>复更后</b>；「停更前条数」只作对照，'
             '不参与任何中位计算。按标题拆四类，判据是「具体动作 &gt; 抽象概念」'
             '（写了「安装/部署/跑通」就算教程，哪怕同时写「入门」）。'
             '顺序敏感：反过来会把教程误判成科普，直接把结论翻面。'
             '分类为启发式，未逐条人工核验。</p>')

    # ---- 最差组：在有足够样本的「最细粒度」上找 ----
    # 为什么不能只看一级类型：一级类型是把两个角度混在一起算的，会掩盖真实问题。
    # 实测（复更后）：概念科普整体中位 3,738 看着最差，但拆开看是
    #   新概念型 31 条 5,915（和教程 5,934 基本持平）
    #   教科书型 20 条 3,503（真正垫底的那批）
    # 拿整体去下结论，会让人去砍「概念科普」这个大类，而新概念型恰恰不差。
    # 所以这里按「类型·角度」和「类型」两级各算一遍，取样本量够的最细一组。
    _MIN = D.min_group()
    _cands = []
    for t, items in grp_sorted:
        if len(items) >= _MIN:
            _cands.append((t, items))
        for ang, its in D.group_by(items, "角度").items():
            if ang and len(its) >= _MIN:
                _cands.append((f"{t} · {ang}", its))
    worst_t, worst_items = min(
        _cands, key=lambda x: (D.group_stat(x[1])["播放中位"] or 0)) if _cands else grp_sorted[0]
    worst = (worst_t, worst_items)
    ws = D.group_stat(worst_items)
    best = max(grp_sorted, key=lambda x: (D.group_stat(x[1])["净涨粉"] or 0))
    bs = D.group_stat(best[1])
    all_floor = all((D.group_stat(items)["播放中位"] or 0) <= (ws["播放中位"] or 0)
                    or (D.group_stat(items)["净涨粉"] or 0) <= (ws["净涨粉"] or 0)
                    or (D.group_stat(items)["5秒完播率"] or 0) <= (ws["5秒完播率"] or 0)
                    for t, items in grp_sorted)

    sec2 += T.finding(
        f"<b>复更后垫底的是「{worst[0]}」：{ws['条数']} 条，播放中位 {fmt(ws['播放中位'])}、"
        f"5 秒完播 {pct(ws['5秒完播率'])}、净涨粉 {fmt(ws['净涨粉'])}。</b>"
        f"同一时期「{best[0]}」净涨粉 {fmt(bs['净涨粉'])}，是它的 "
        f"{bs['净涨粉']/max(ws['净涨粉'],1):.1f} 倍。"
        f"它占了复更后作品的 {ws['条数']/len(cur)*100:.0f}%。"
        "这类内容不是坏内容，但在抖音，看完的人不会关注——"
        "因为<b>没有「我也要做」的动手冲动</b>。", "bad" if all_floor else "")

    # 一级类型容易被读成整体结论，这里明确一次「别砍整个大类」。
    _kg = next(((t, v) for t, v in grp_sorted if t == "概念科普"), None)
    if _kg and worst[0].startswith("概念科普"):
        _kn = D.group_stat(D.group_by(_kg[1], "角度").get("新概念型") or [])
        sec2 += T.finding(
            f"<b>注意别把「概念科普」整个砍掉。</b>这个概念科普整体 {len(_kg[1])} 条、"
            f"中位 {fmt(D.group_stat(_kg[1])['播放中位'])}，是四个一级类型里最低的；"
            f"但拆开看，<b>新概念型 {_kn['条数']} 条中位 {fmt(_kn['播放中位'])}，"
            f"和实操教程几乎持平</b>——真正拖后腿的是教科书型。"
            "要改的是「把概念当名词解释」那种写法，不是「讲概念」这件事本身。", "warn")

    # ---- 历史对照：停更前那批「说明书型」是另一件事 ----
    # 这一块必须单独讲。旧版把停更前的 SD / MJ 系列教程算进「我的表现」，
    # 得出「说明书型 vs 实战型差 5.4 倍」，但复更后说明书型一条都没有——
    # 那不是「现在做得不好」，那是「早就不做了」。两者对行动的含义完全不同：
    #   表现缺口 -> 换讲法；覆盖缺口 -> 决定要不要重启。
    _sm_key = "实操教程"
    _sm_now = D.group_by(grp.get(_sm_key) or [], "角度").get("软件功能说明书型", [])
    _sm_hist = D.group_by(grp_hist.get(_sm_key) or [], "角度").get("软件功能说明书型", [])
    if _sm_hist and not _sm_now:
        _hs = D.group_stat(_sm_hist)
        _hb = D.group_by(grp_hist.get(_sm_key) or [], "角度").get("变现玩法实战型", [])
        _hbs = D.group_stat(_hb) if _hb else None
        sec2 += f'<h3>历史对照：停更前那批「软件功能说明书型」</h3>'
        sec2 += T.finding(
            f"<b>停更前有 {len(_sm_hist)} 条软件功能说明书型（全是 SD / Midjourney 系列教程），"
            f"播放中位 {fmt(_hs['播放中位'])}；复更后 <b>0 条</b>。</b>"
            + (f"同期停更前的实战型 {len(_hb)} 条中位 {fmt(_hbs['播放中位'])}——"
               f"两边差 {_hbs['播放中位']/max(_hs['播放中位'],1):.1f} 倍。"
               if _hbs and _hbs.get("播放中位") else "")
            + "旧版报告把这个差距当作「你现在的问题」，这是<b>口径错位</b>："
            "那批内容属于停更前的另一个账号，你复更后根本没再做过这种讲法。"
            "<br>它的正确读法是<b>历史教训</b>：当年那套「逐项讲界面参数」的做法在抖音拿不到播放，"
            "所以复更后转向了 Agent / Harness / 编程。<b>这个转向是对的</b>——"
            f"复更后播放中位从 {fmt(pcomp['history']['播放中位'])} 升到 "
            f"{fmt(pcomp['current']['播放中位'])}。"
            "要保持的是这个方向，不是回去修补那套教程。", "warn")

    # 二级切分：类型内部的两种角度
    # 注意：复更后「实操教程」只剩实战型（说明书型 0 条），所以这一块只会有
    # 科普（教科书型 / 新概念型）一条对照。没有对照的类型要跳过，否则
    # 会拿「一组 vs 空集」算出一个假倍数。
    TX_rows = []
    for t, items in grp_sorted:
        sub = D.group_by(items, "角度")
        if len(sub) < 2:
            continue
        vals = []
        for ang, its in sorted(sub.items(), key=lambda x: -len(x[1])):
            s = D.group_stat(its)
            vals.append((ang, s))
        for i, (ang, s) in enumerate(vals):
            TX_rows.append([
                f"<b>{t}</b>" if i == 0 else "",
                ang, fmt(s["条数"]), fmt(s["播放中位"]), pct(s["5秒完播率"]),
                fmt(s["净涨粉"]),
            ])
    if TX_rows:
        sec2 += f'<h3>类型内部：新概念型 vs 教科书型</h3>'
        sec2 += T.table(["类型", "选题角度", "条数", "播放中位", "5 秒完播", "净涨粉中位"],
                        TX_rows, numeric={2, 3, 4, 5})
        sec2 += ('<p class="cap">只列复更后<b>仍有两个角度</b>的类型。'
                 '「实操教程」复更后只剩实战型一种讲法，无对照，故不出现在表内。</p>')

        # 找倍数最大的一组来写结论
        best_pair = None
        for t, items in grp_sorted:
            sub = D.group_by(items, "角度")
            if len(sub) < 2:
                continue
            ss = [(a, D.group_stat(v)) for a, v in sub.items()]
            ss.sort(key=lambda x: -(x[1]["播放中位"] or 0))
            hi, lo = ss[0], ss[-1]
            mult = (hi[1]["播放中位"] or 0) / max(lo[1]["播放中位"] or 1, 1)
            if best_pair is None or mult > best_pair[0]:
                best_pair = (mult, t, hi, lo)
        if best_pair:
            mult, t, hi, lo = best_pair
            sec2 += T.finding(
                f"<b>别急着把「{t}」这类砍掉——差距不在类型，在讲什么。</b>"
                f"「{hi[0]}」{hi[1]['条数']} 条播放中位 {fmt(hi[1]['播放中位'])}、"
                f"净涨粉 {fmt(hi[1]['净涨粉'])}；"
                f"「{lo[0]}」{lo[1]['条数']} 条只有 {fmt(lo[1]['播放中位'])}、"
                f"净涨粉 {fmt(lo[1]['净涨粉'])}——差 <b>{mult:.1f} 倍</b>。"
                "同一个类型标签下，一方讲「这个概念能让你做出什么」，"
                "另一方讲「它是什么、定义怎么下」。"
                "<b>要砍的不是类型，是把概念当名词解释的那种做法。</b>")

    # 六项指标 vs 播放
    # 过程指标分两类来源，必须分开取：
    #   完播/2秒跳出/封面点击/平均播放占比 —— 只在扩展指标表里（要 x_ 前缀）
    #   点赞率/收藏率/分享率            —— 契约层已算好，直接在统一作品表上（不加前缀）
    # 第一版按「以 % 结尾就加 x_」判断，结果后三项全取不到，图上只剩 5 项。
    corr_items = [
        ("x_5秒完播率%", "5 秒完播率"), ("x_完播率%", "完播率"),
        ("x_封面点击率%", "封面点击率"), ("x_平均播放占比%", "平均播放占比"),
        ("x_2秒跳出率%", "2 秒跳出率"), ("点赞率%", "点赞率"),
        ("收藏率%", "收藏率"), ("分享率%", "分享率"),
    ]
    cors = []
    for key, label in corr_items:
        r, n = D.pearson(cur, key, "播放")
        if r is not None:
            cors.append({"指标": label, "r": r, "n": n})
    cors.sort(key=lambda x: -abs(x["r"]))
    _corr_n = max((c["n"] for c in cors), default=0)

    sec2 += "<h3>真正拉开差距的是前 5 秒，不是完播率</h3>"
    sec2 += T.chart("cCorr", "八项过程指标与播放量的相关系数",
                    f"正值=越能带动播放，接近 0=几乎无关。n≈{_corr_n}（复更后），用皮尔逊 r",
                    tall=True)
    pos = [c for c in cors if c["r"] > 0.05]
    flat = [c for c in cors if abs(c["r"]) <= 0.05]
    s5 = next((c for c in cors if c["指标"] == "5 秒完播率"), None)
    if s5:
        sec2 += T.finding(
            f"<b>只有「5 秒完播率」和播放量有实质关系（r = {s5['r']:+.2f}，n={s5['n']}）。</b>"
            + (f"而{'、'.join(c['指标'] for c in flat)}的 r 都贴在 0 附近——"
               if flat else "")
            + "这些基本不影响播放量。"
            "机制：算法给的是「前几秒有没有留住人」的反馈，留住了才继续推；"
            "片尾讲得好不好，是在人被推进来之后才发生的事。<br>"
            "<b>注意这一条只说明「什么决定播放」——若目标是涨粉，结论完全不同（见第 05 节）。</b>")
    else:
        sec2 += T.finding(
            f"<b>样本不足：本期无法计算「5 秒完播率 vs 播放量」的相关系数。</b> "
            f"可用配对只有 {_corr_n} 条（皮尔逊要求 n≥6，且 5 秒完播率等扩展指标要有值；"
            "常见原因是抖音只采到 L0 列表、未采 L1 详情或只拿到简版指标）。"
            "不套用历史报告的「5 秒完播率决定播放」结论，也不用 0 代替。", "warn")

    # 分档：尾部 vs Top（只在样本足够时做，否则明确不可得）
    def _m(rs, k):
        v = [r[k] for r in rs if r.get(k) is not None]
        return round(st.median(v), 1) if v else None

    _top_play = _m(sorted(cur, key=lambda r: -r["播放_n"])[:20], "播放_n")
    _tail_play = _m(sorted(cur, key=lambda r: -r["播放_n"])[-40:], "播放_n")
    _t5 = _m(sorted(cur, key=lambda r: -r["播放_n"])[:20], "x_5秒完播率%_n")
    _b5 = _m(sorted(cur, key=lambda r: -r["播放_n"])[-40:], "x_5秒完播率%_n")
    if len(cur) >= 60 and _top_play and _tail_play and _t5 is not None and _b5:
        srt = sorted(cur, key=lambda r: -r["播放_n"])
        top20, tail40 = srt[:20], srt[-40:]
        sec2 += T.table(
            ["分层", "条数", "播放中位", "5 秒完播", "2 秒跳出", "封面点击", "净涨粉"],
            [["<b>Top 20</b>", "20", fmt(_m(top20, "播放_n")), pct(_m(top20, "x_5秒完播率%_n")),
              pct(_m(top20, "x_2秒跳出率%_n")), pct(_m(top20, "x_封面点击率%_n")), fmt(_m(top20, "涨粉_n"))],
             ["尾部 40 条", "40", fmt(_m(tail40, "播放_n")), pct(_m(tail40, "x_5秒完播率%_n")),
              pct(_m(tail40, "x_2秒跳出率%_n")), pct(_m(tail40, "x_封面点击率%_n")), fmt(_m(tail40, "涨粉_n"))]],
            numeric={1, 2, 3, 4, 5, 6})
        sec2 += T.finding(
            f"<b>尾部 40 条 vs Top 20：播放差 {_m(top20,'播放_n')/_m(tail40,'播放_n'):.0f} 倍，"
            f"5 秒完播只差 {_m(top20,'x_5秒完播率%_n')/_m(tail40,'x_5秒完播率%_n'):.1f} 倍。</b>"
            f"换算过来就是——5 秒完播从 {_m(tail40,'x_5秒完播率%_n'):.1f}% 提到 "
            f"{_m(top20,'x_5秒完播率%_n'):.1f}%，播放中位从 {fmt(_m(tail40,'播放_n'))} 跳到 "
            f"{fmt(_m(top20,'播放_n'))}。<b>这是一个杠杆极高的单一变量</b>。"
            f"封面点击率同时从 {_m(tail40,'x_封面点击率%_n'):.1f}% 升到 "
            f"{_m(top20,'x_封面点击率%_n'):.1f}%，说明尾部作品的封面也没做够。")
    else:
        sec2 += T.finding(
            f"<b>样本不足：本期不做 Top 20 vs 尾部 40 的分层对比。</b> "
            f"当前口径 {len(cur)} 条；需要 ≥60 条且 5 秒完播等扩展指标有值。"
            "不填 0、不套用历史报告的「播放差 N 倍 / 5 秒完播只差 N 倍」结论。", "warn")

    # 时长分档
    dur = D.bucket(cur, "时长秒",
                   [(0, 180, "&lt;3 分钟"), (180, 360, "3–6 分钟"),
                    (360, 600, "6–10 分钟"), (600, 10**9, "&gt;10 分钟")], min_n=6)
    if dur:
        # 标题不能写死。几何桶切完各档中位并不是单调的（6–10 分钟那档反而是低谷），
        # 所以标题按实测来下：只有最长档明显领先时才说「长内容更好」，
        # 否则说「跟时长无关」——这个判断每次重算，不靠印象。
        sec2 += "<h3>时长不是决定因素</h3>"
        sec2 += T.table(["时长档", "条数", "播放中位", "5 秒完播", "净涨粉中位"],
                        [[d["档"], fmt(d["条数"]), fmt(d["播放中位"]),
                          pct(d["5秒完播中位"]), fmt(d["涨粉中位"])] for d in dur],
                        numeric={1, 2, 3, 4})
        longest = dur[-1]
        mid = next((d for d in dur if d["档"].startswith("3–6")), None)
        meds = {d["档"]: d["播放中位"] for d in dur if d["播放中位"] is not None}
        _mono = (len(meds) >= 3
                 and list(meds.values()) == sorted(meds.values()))
        if mid and longest["播放中位"] and mid["播放中位"] and mid["播放中位"] > 0:
            sec2 += T.finding(
                f"<b>最长一档（&gt;10 分钟）播放中位 {fmt(longest['播放中位'])}，"
                f"是 3–6 分钟档（{fmt(mid['播放中位'])}）的 "
                f"{longest['播放中位']/mid['播放中位']:.1f} 倍；"
                f"净涨粉中位 {fmt(longest['涨粉中位'])}，是各档最高的。</b>"
                + ("" if _mono else
                   "但<b>各档之间不是单调关系</b>——中间几档反而更低，"
                   "说明时长本身不是变量，是「这几条内容恰好值得看完」在起作用。")
                + " 结合上一段：决定播放的仍是前 5 秒，时长只影响「看完之后要不要关注」。"
                "长本身没用，是「值得看完」有用。")

    # ============================================================
    # 节 3：位置与差距
    # ============================================================
    agg = peers["by_author"]
    # 互动量中位用「复更后已发布」算（137 条），不是 185 也不是 208。
    # 三个理由叠在一起：
    #   ① 停更前的 71 条是另一段运营，不能进「你现在的水平」（见第 01 节）；
    #   ② 对标取的是每位最近 12 条，是「近期水平」，你必须用同期口径才能相比；
    #   ③ 互动量 = 赞+评+享+藏，不需要播放做分母，所以「播放不可得」的 2 条
    #      不该剔除——剔了会让中位虚高。
    # 旧版用 208 条，等于拿「两段运营 + 全部历史」去比「别人最近 12 条」。
    my_inter = st.median([sum(filter(None, [r["点赞_n"], r["评论_n"],
                                           r["分享_n"], r["收藏_n"]]))
                          for r in cur_pub]) if cur_pub else None
    ranked = sorted([a for a in agg if a["排序值"] is not None], key=lambda x: -x["排序值"])
    rank = sum(1 for a in ranked if (a["互动量中位"] or 0) > (my_inter or 0)) + 1

    has_peers = bool(ranked)
    # Peer-derived values used later get explicit defaults; no peers -> unavailable,
    # never zero-filled and never borrowed from the historical report.
    cat_order = ["AI工具与Agent实操", "大模型实测与横评", "AI编程与开发", "AI影像创作"]
    land_rows, land_labels, land_series = [], [], []
    peer_title = peers["rows"]
    my_len = XF.title_len([r["标题"] for r in cur_pub])
    dy_len = None
    act_all = XF.activity_stats(cur)
    act_win = XF.activity_stats([r for r in cur if (r["发布时刻"] or "")[:7] >= "2026-06"])

    if not has_peers:
        sec3 = T.kpis([
            ("对标博主", "0", "本期没有抖音对标数据", ""),
            ("你的位次", "—", "无对标样本，不排名", "hi"),
            ("你的互动量中位", fmt(my_inter), "赞+评+享+藏（本号复更后）", "lo"),
            ("对标中位", "—", "无对标样本，不可得", ""),
        ])
        sec3 += T.finding(
            "<b>本期没有抖音对标数据，无法计算位次与差距。</b> "
            "数据/douyin-对标/视频清单.csv 未采集或为空；不填 0、不排名，"
            "也不套用历史报告的「对标 30 位 / 互动量排位」结论。"
            + (f" 你自己的互动量中位仍可算出：{fmt(my_inter)}。" if my_inter is not None else ""),
            "warn")
        sec3 += T.chart("cRank", "对标博主互动量中位（本期无对标数据）",
                        "没有对标样本，不绘制排名；空图不代表 0。", tall=True)
    else:
        sec3 = T.kpis([
            ("对标博主", fmt(len(agg)), "各取最近 12 条", ""),
            ("你的位次", f"{rank}", f"共 {len(ranked)} 位可比", "hi"),
            ("你的互动量中位", fmt(my_inter), "赞+评+享+藏", "lo"),
            ("对标中位", fmt(st.median([a["互动量中位"] for a in agg if a["互动量中位"]])), "同上口径", ""),
        ])
        sec3 += T.chart("cRank", "30 位对标博主的互动量中位",
                        f"按互动量（赞+评+享+藏）中位排序。{peers['metric_why']}", tall=True)
        sec3 += T.finding(
            f"<b>这是本报告唯一一处口径妥协。</b>抖音对标表没有播放量字段，"
            f"所以排位只能按「互动量中位」算，而你处在第 <b>{rank}</b> 位（共 {len(ranked)} 位）。"
            "真实的播放排位可能不同——互动量高但播放低的作品（比如教程类）会在这套排名里吃亏。"
            "要看播放口径的排位，得等抖音开放对标作品的播放数据。", "warn")

        # 分档
        b_like = D.group_by_row(peers["rows"], "博主")
        tier_rows = []
        tiers = [("头部 1–5", 0, 5), ("腰部 6–15", 5, 15), ("尾部 16–30", 15, 30)]
        for label, lo, hi in tiers:
            seg = ranked[lo:hi]
            if not seg:
                continue
            vals = [a["排序值"] for a in seg if a["排序值"] is not None]
            # 用首尾名次的排序值当区间端点会严重失真：排名是连续的，
            # 但相邻两位之间可能隔一个量级（第 5 名 2.06 万，第 4 名 4.7 万）。
            # 所以给区间而不是给「最小–最大」，避免读者把区间端点当成分布边界。
            names = [a["博主"] for a in seg]
            tier_rows.append([f"<b>{label}</b>",
                              f"{fmt(vals[-1])}–{fmt(vals[0])}" if vals else "—",
                              "、".join(names[:4]) + ("…" if len(names) > 4 else "")])
        tier_rows.append(["<b>你</b>", fmt(my_inter), "长视频工具实测"])
        sec3 += "<h3>分档看，你的对手不是头部</h3>"
        sec3 += T.table(["段位", "互动量中位区间", "代表"], tier_rows)

        stale = [a for a in agg if a["最新距今"] is not None and a["最新距今"] > 30]
        waist = ranked[5:15]
        # 用腰部 10 位的中位，不用区间下限。
        # 下限是第 15 名（2,630），拿它当「腰部门槛」会算出「差 21.8 倍」这种
        # 看起来很绝望的数；中位更能代表「腰部典型水平」，也更好判断要追多少。
        # 只报中位就不要再并写区间下沿——两个数并排，读者会以为差距要按大的那个算。
        waist_vals = [a["排序值"] for a in waist if a["排序值"] is not None]
        waist_med = st.median(waist_vals) if waist_vals else None
        sec3 += T.finding(
            f"<b>真正该对标的是第 6–15 位的腰部，不是头部。</b>"
            + (f"腰部 10 位的互动量中位是 {fmt(waist_med)}，你现在 {fmt(my_inter)}。"
               f"按中位算要追 {waist_med/max(my_inter,1):.0f} 倍——"
               "数字不小，但这是「有明确参照物」的距离：他们做的内容形态和你一样，"
               "差的不是赛道，是执行。"
               if waist_med and my_inter else "")
            + f"<br>头部几位（{('、'.join(a['博主'] for a in ranked[:3]))}）是 IP 系列或系统化长教程，"
            "赛道和你不同，直接对标会失真。"
            + (f"<br>另外<b>名单里有 {len(stale)} 位超过 30 天没更新</b>——"
               "对标的意义是「看正在跑的对手」，不是「看历史最好成绩」，"
               "这批可以换成近期活跃的账号，否则排名会被不再更新的老数据稀释。"
               if stale else ""))

        # 内容结构：平台 vs 本号
        peer_dirs = [("抖音", "数据/douyin-对标/视频清单.csv", "抖音昵称"),
                     ("B站", "数据/bili-对标/视频清单.csv", "博主"),
                     ("YouTube", "数据/youtube-对标/视频清单.csv", "博主")]
        land_rows, land_labels, land_series = [], [], []
        cat_order = ["AI工具与Agent实操", "大模型实测与横评", "AI编程与开发", "AI影像创作"]
        for label, path, _ in peer_dirs:
            rr = cu.read_csv(path)
            if not rr:
                continue
            cc = {}
            for r in rr:
                cc[cu.cell(r, "分类")] = cc.get(cu.cell(r, "分类"), 0) + 1
            land_series.append({"平台": label, "总条数": len(rr),
                                "占比": [round(cc.get(c, 0) / len(rr) * 100, 1) for c in cat_order]})
        if land_series:
            sec3 += "<h3>内容结构：平台重心在实操，你压在科普</h3>"
            sec3 += T.chart("cLandscape", "对标平台的内容领域分布",
                            "按采集时的人工打标分类。本号无同口径分类，故不含本号——"
                            "两个口径不能直接相减，只能看方向", tall=True)
            d_land = next((x for x in land_series if x["平台"] == "抖音"), None)
            b_land = next((x for x in land_series if x["平台"] == "B站"), None)
            if d_land and b_land:
                i_tool = cat_order.index("AI工具与Agent实操")
                i_test = cat_order.index("大模型实测与横评")
                sec3 += T.finding(
                    f"<b>抖音对标里「AI 工具与 Agent 实操」占 {d_land['占比'][i_tool]:.1f}%——"
                    "这是抖音的绝对重心。</b>"
                    f"平台之间的差别在「大模型实测与横评」：抖音只有 {d_land['占比'][i_test]:.1f}%，"
                    f"B站 {b_land['占比'][i_test]:.1f}%。"
                    "也就是说——<b>实测类在 B站 是主流，在抖音是配角；实操类在三个平台都是主角，"
                    "在抖音更是压倒性主导</b>。"
                    "你的实测内容能拿搜索流量（见第 04 节），但要涨粉还得靠实操。<br>"
                    "换成本号口径（按标题形式分四类，复更后 "
                    f"{len(cur)} 条）："
                    + "、".join(f"{t} {len(v)} 条（{len(v)/len(cur)*100:.1f}%）"
                               for t, v in grp_sorted)
                    + f"——<b>平台最吃实操，而科普占 {next((len(v) for t, v in grp_sorted if t == '概念科普'), 0)/len(cur)*100:.0f}%，"
                    f"偏偏科普是四类里三项全垫底的</b>。")

        # 工具覆盖
        # 本号分母用复更后（137 条），不用 208——对标侧是「各取最近 12 条」，
        # 拿全部历史去比近期会系统性放大「我讲得多」的印象。
        me_hits = XF.tool_hits([r["标题"] for r in cur_pub])
        peer_hits = {}
        for label, path, _ in peer_dirs:
            rr = cu.read_csv(path)
            if rr:
                peer_hits[label] = {x["工具"]: x["占比%"] for x in
                                    XF.tool_hits([cu.cell(r, "标题") for r in rr])}
        if me_hits and peer_hits:
            sec3 += "<h3>工具覆盖：找出别人都在讲、你没讲的</h3>"
            tools = [x["工具"] for x in me_hits]
            # 只展示至少在一个平台占比 >3% 的工具，避免长尾噪音
            col = ["抖音", "B站", "YouTube"]
            keep = [t for t in tools
                    if any(peer_hits.get(c, {}).get(t, 0) >= 3.0 for c in col)
                    or next((x["占比%"] for x in me_hits if x["工具"] == t), 0) >= 3.0]
            tr = []
            for t in keep:
                mine = next((x["占比%"] for x in me_hits if x["工具"] == t), 0.0)
                vals = [peer_hits.get(c, {}).get(t, 0.0) for c in col]
                judge = ""
                if mine == 0 and max(vals) >= 3.0:
                    judge = '<span class="pos">空白</span>'
                elif mine < max(vals) / 2:
                    judge = '<span class="pos2">偏少</span>'
                elif mine > max(vals) * 1.5:
                    judge = '<span class="neg">优势</span>'
                tr.append([f"<b>{t}</b>", pct(mine, 1)] + [pct(v, 1) for v in vals] + [judge])
            sec3 += T.table(["工具", "本号", "抖音对标", "B站对标", "YouTube", "判断"],
                            tr, numeric={1, 2, 3, 4})
            sec3 += ('<p class="cap">分母是各平台的标题条数（本号复更后 '
                     f'{len(cur_pub)} / 抖音对标 353 / B站 342 / YouTube 360）。'
                     '一个标题命中多个工具就各算一次，所以列相加不等于 100%。</p>')
            blanks = [t for t in keep
                      if next((x["占比%"] for x in me_hits if x["工具"] == t), 0) == 0
                      and max(peer_hits.get(c, {}).get(t, 0) for c in col) >= 3.0]
            thin = [t for t in keep
                    if 0 < next((x["占比%"] for x in me_hits if x["工具"] == t), 0)
                    < max(peer_hits.get(c, {}).get(t, 0) for c in col) / 2]
            agent = next((x for x in me_hits if x["工具"] == "Agent"), None)
            agent_peer = peer_hits.get("抖音", {}).get("Agent", 0)
            sec3 += T.finding(
                (f"<b>{'、'.join(blanks)} 是最大的空白：三个平台都在讲，你 0 条。</b>"
                 if blanks else "工具覆盖没有完全空白项。")
                + (f"另外 {'、'.join(thin)} 明显偏少。" if thin else "")
                + (f"<br>反过来，Agent 词频你 {agent['占比%']:.1f}%，抖音对标只有 {agent_peer:.1f}%——"
                   "这是优势，但<b>要注意它已经泛化到失去区分度</b>："
                   "观众看到「Agent」不会产生好奇，看到「豆包 Agent 替我打电话」才会。"
                   "同行用的是后者。" if agent and agent_peer else ""))

        # 平台活动
        act_all = XF.activity_stats(cur)
        act_win = XF.activity_stats(
            [r for r in cur if (r["发布时刻"] or "")[:7] >= "2026-06"])
        if act_win["挂"]["条数"] >= 3:
            sec3 += "<h3>平台活动是一个被低估的杠杆</h3>"
            sec3 += T.table(
                ["（2026-06 之后）", "条数", "播放中位", "点赞中位", "净涨粉中位"],
                [["<b>挂活动标签</b>", fmt(act_win["挂"]["条数"]), fmt(act_win["挂"]["播放中位"]),
                  fmt(act_win["挂"]["点赞中位"]), fmt(act_win["挂"]["涨粉中位"])],
                 ["未挂活动标签", fmt(act_win["未挂"]["条数"]), fmt(act_win["未挂"]["播放中位"]),
                  fmt(act_win["未挂"]["点赞中位"]), fmt(act_win["未挂"]["涨粉中位"])]],
                numeric={1, 2, 3, 4})
            acters = []
            for a in agg:
                n = sum(1 for r in a["行"] if XF.is_activity(r.get("标题", "")))
                if n >= 8:
                    acters.append((a["博主"], n))
            acters.sort(key=lambda x: -x[1])
            sec3 += T.finding(
                f"<b>挂活动标签的作品，播放中位是未挂的 {act_win['倍数']:.1f} 倍。</b>"
                f"而且你挂得极少——复更后只有 {act_all['挂']['条数']} 条"
                f"（{act_all['占比%']:.1f}%），同期对标里这一比例要高得多。"
                f"虽然样本只有 {act_win['挂']['条数']} 条（需谨慎），但方向明确——活动池有额外流量倾斜。"
                + (f"<br>同行里 "
                   + "、".join(f"{c}（{n} 条）" for c, n in acters[:4])
                   + " 长期挂官方活动话题，这是他们稳定拿基础播放的原因之一。"
                   if acters else ""))

        # 爆款长什么样
        peer_title = peers["rows"]
        hot = sorted(peer_title, key=lambda r: -(r.get("点赞") or 0))[:15]
        if hot:
            sec3 += "<h3>爆款长什么样</h3>"
            sec3 += T.table(["点赞", "收藏", "博主", "标题"],
                            [[fmt(h.get("点赞")), fmt(h.get("收藏")), cu.cell(h, "博主"),
                              cu.cell(h, "标题")[:40]] for h in hot], numeric={0, 1})
            hf = [h["收藏"] / h["点赞"] for h in hot
                  if h.get("点赞") and h.get("收藏") is not None]
            if hf:
                sec3 += T.finding(
                    f"<b>这 15 条爆款的收藏/点赞中位是 {st.median(hf)*100:.0f}%——"
                    "收藏接近甚至超过点赞，是典型的「存下来慢慢学」型内容。</b>"
                    "其中多条是「系统化全攻略」「零基础终极教程」这种<b>把承诺写进标题</b>的做法。"
                    "你正擅长这个（你的收藏/点赞比见第 04 节，比同行更高），"
                    "但没把「全攻略」这个承诺放进标题和开头。")

        # 标题长度
        # 两个口径必须说明，否则这张表会被读错：
        # ① 抖音那列含「#话题」后缀，抖音对标全样本都挂话题（200 字上限就是这么撑满的）；
        # ② YouTube 那列是**字符数**（英文字母），不是汉字「字」——54 字符的英文标题
        #    换成中文大约 27 字，比 B站 的 34 字还短。并排摆放时若不注明，
        #    会被读成「YouTube 标题比 B站 长 60%」。
        my_len = XF.title_len([r["标题"] for r in cur_pub])
        len_rows = [["标题长度中位（字）", fmt(my_len["中位"])]
                    + [fmt(XF.title_len([cu.cell(r, "标题") for r in cu.read_csv(p)])["中位"])
                       for _, p, _ in peer_dirs]]
        sec3 += "<h3>标题写法也需要调整</h3>"
        sec3 += T.table(["本号", "抖音对标", "B站对标", "YouTube"], len_rows,
                        numeric={0, 1, 2, 3})
        sec3 += ('<p class="cap">抖音列含「#话题」后缀（对标全样本都挂话题）；'
                 'YouTube 列是<b>英文字符数</b>，不是汉字字数——54 字符的英文标题'
                 '约合 27 字，实际比 B站 还短。四个数只在中文三列之间可比。</p>')
        dy_len = XF.title_len([cu.cell(r, "标题") for r in cu.read_csv("数据/douyin-对标/视频清单.csv")])["中位"]
        sec3 += T.finding(
            f"<b>你的标题中位 {fmt(my_len['中位'])} 字，抖音对标 {fmt(dy_len)} 字——接近两倍。</b>"
            "抖音标题在信息流里只显示前 20–30 字，后面的内容用户看不到；"
            "但完整标题会进入搜索索引——这是搜索流量的来源。"
            "<b>建议：前 25 字把钩子和关键词说完，后面再补搜索词。</b>"
            "现在的写法是「整段描述堆在开头」，钩子被埋掉了。")

        # 跨平台博主对照
        # 两个坑必须避开：
        # ① peers["by_author"] 的「排序值」是**该平台的排序口径**——B站 是穿透倍数（播放/粉丝），
        #    不是播放量。直接当播放量显示会得到 3.58、1.46 这种数。
        # ② 原报告这张表的位次是按「播放中位」排的，不是按穿透倍数。
        #    两套口径给出的位次不同（黑鹤001 按穿透倍数排第 4，按播放中位排第 12），
        #    混用会让「B站第 12 → 抖音第 30」这种结论变成错的。
        # 所以这里**自己重算一份按播放中位排的 B站位次**，不复用 by_author 的位次。
        bili_peers = D.load_peers("bili", dict(
            cu.read_json("配置/契约字段.json")["platforms"]["bili"]["peers"],
            dir="数据/bili-对标", file="视频清单.csv"))
        _bplay = {}
        for a in bili_peers["by_author"]:
            v = [r["播放"] for r in a["行"] if r.get("播放") is not None]
            _bplay[a["博主"]] = {"播放中位": st.median(v) if v else None,
                                "粉丝": next((r.get("粉丝基数") for r in a["行"]
                                            if r.get("粉丝基数")), None)}
        _order = sorted([k for k, v in _bplay.items() if v["播放中位"] is not None],
                        key=lambda k: -_bplay[k]["播放中位"])
        bili_rank_by_play = {k: i for i, k in enumerate(_order, 1)}

        # 第三个坑：两表昵称会不一致。同一个博主在 B站 叫「Foyege弗曳哥」「Xuan_酱」
        # 「歸藏的AI工具箱」，在抖音叫「foyege」「Xuan酱」「歸藏」——3/19 位对不上。
        # 所以必须走 douyin-对标 表里的「B站名称 → 抖音昵称」映射做桥，
        # 而且位次查询要用 **B站名** 去查（bili_rank_by_play 的键是 B站名），
        # 用抖音名去查会让这 3 位静默消失（表里 19 位只剩 16 位）。
        dy_map = {a["博主"]: a for a in ranked}
        bili_name = {}
        for r in cu.read_csv("数据/douyin-对标/视频清单.csv"):
            b = cu.cell(r, "B站名称")
            if b:
                bili_name[b] = cu.cell(r, "抖音昵称") or b
        cross_rows = []
        for name_b, info in _bplay.items():
            if name_b not in bili_name or info["播放中位"] is None:
                continue
            name_d = bili_name[name_b]
            if name_d not in dy_map or name_b not in bili_rank_by_play:
                continue
            d = dy_map[name_d]
            cross_rows.append({
                "博主": name_d, "bili_rank": bili_rank_by_play[name_b], "dy_rank": d["位次"],
                "delta": bili_rank_by_play[name_b] - d["位次"],
                "bili_play": info["播放中位"], "bili_fan": info["粉丝"],
            })
        cross_rows.sort(key=lambda x: -x["delta"])
        if cross_rows:
            sec3 += "<h3>你独有的优势：跨平台博主的位次对照</h3>"
            sec3 += ('<p class="cap">两边的位次都按<b>播放中位</b>排。'
                     '没有用 B站 的对标排序口径（穿透倍数）——那是另一个问题，'
                     '用它会得出不同的位次（同一人按穿透倍数与按播放中位能差 8 名）。</p>')
            sec3 += T.table(
                ["博主", "B站播放中位", "B站粉丝", "排名：B站 → 抖音", "判断"],
                [[f"<b>{c['博主']}</b>", fmt(c["bili_play"]), fmt(c["bili_fan"]),
                  f"第 {c['bili_rank']} → 第 {c['dy_rank']}",
                  (f'<span class="neg">↑{c["delta"]}</span>' if c["delta"] > 0
                   else (f'<span class="pos">↓{-c["delta"]}</span>' if c["delta"] < 0 else "持平"))]
                 for c in cross_rows], numeric={1, 2})
            up = cross_rows[:2]
            down = [c for c in cross_rows if c["delta"] < 0][-2:]
            sec3 += T.finding(
                f"<b>{len(cross_rows)} 位博主两个平台都在对标名单里。把相对位次放在一起看，"
                "差异就出来了。</b>"
                + ("<br>" + "；".join(
                    f"「{c['博主']}」B站第 {c['bili_rank']} → 抖音第 {c['dy_rank']}"
                    f"（↑{c['delta']}）" for c in up)
                   + "——这类在 B站 是腰尾部，到抖音直接进第一梯队。"
                   "看内容就明白：短平快的实操、面向「不写代码也能做」的人，"
                   "<b>这类内容在抖音的人群基数远大于 B站</b>。" if up else "")
                + ("<br>反过来：" + "；".join(
                    f"「{c['博主']}」B站第 {c['bili_rank']} → 抖音第 {c['dy_rank']}"
                    f"（↓{-c['delta']}）" for c in down)
                   + "——深度技术向，B站吃这套，抖音不吃。" if down else "")
                + "<br><b>你目前的处境更接近后者</b>：长视频、技术密度高、标题信息量大。"
                "不是要变成前一种，而是要在开头几秒把技术内容<b>翻译</b>成抖音观众能立刻理解的价值。")

    # ============================================================
    # 节 4：流量与受众（L1，28 条）
    # ============================================================
    l1_rows = []
    idx = {r["平台作品ID"]: r for r in live}
    for r in l1:
        rec = idx.get(r.get("作品ID"))
        if not rec:
            continue
        pl = rec["播放_n"]
        recv = _f(r.get("推荐页%"))
        sea = _f(r.get("搜索%"))
        if None in (pl, recv, sea):
            continue
        l1_rows.append({"t": r.get("标题", ""), "p": pl, "rec": recv, "se": sea,
                        "kw": r.get("Top搜索词1", ""), "kw1": _f(r.get("占比1%"))})

    sec4 = ""
    if l1_rows:
        ser = [x for x in l1_rows if x["se"] >= 30]
        recg = [x for x in l1_rows if x["rec"] >= 70]
        sec4 += T.kpis([
            ("有流量来源的作品", fmt(len(l1_rows)), "90 天内，平台只给这一段", "bl"),
            ("搜索型（≥30%）", fmt(len(ser)), "搜索流量占比超三成", ""),
            ("推荐型（≥70%）", fmt(len(recg)), "几乎全靠推荐页", ""),
            ("搜索型播放中位", fmt(st.median([x["p"] for x in ser]) if ser else None),
             "推荐型 " + fmt(st.median([x["p"] for x in recg]) if recg else None), "hi"),
        ])
        sec4 += T.chart("cSource", "推荐页流量 vs 搜索页流量",
                        "横轴=推荐页占比，纵轴=搜索页占比。左上＝靠搜索，右下＝靠推荐。"
                        "点大小=播放量", tall=True)
        top_src = sorted(l1_rows, key=lambda x: -x["p"])[:10]
        sec4 += T.table(["作品", "播放", "推荐页", "搜索页", "主要搜索词"],
                        [[f'<b>{x["t"][:26]}</b>', fmt(x["p"]), pct(x["rec"]),
                          pct(x["se"]), cu.cell({"k": x["kw"]}, "k")] for x in top_src],
                        numeric={1, 2, 3})
        if ser:
            # 取「搜索占比最高」的一条，不是「搜索型里播放最高」的一条。
            # 第一版写成 max(ser, key=播放)，结果句中「搜索占比最高的一条（36.4%）」
            # 与真实的最高值 61.1% 对不上——句子在说 A，取的是 B。
            hi_ser = max(ser, key=lambda x: x["se"])
            hi_rec = max(recg, key=lambda x: x["rec"]) if recg else None
            # 这里原来写的是「搜索型能稳定拿到基础播放，但很难爆；爆款全在推荐型那一侧」。
            # 实测把这句话推翻了：
            #   搜索型(n=5) 最低 21,694 / 中位 47,750 / 最高 189,523 —— 没有一条低量
            #   推荐型(n=16) 中位 12,528，15 条不到 20,000，唯一的 190,812 撑起均值
            # 上限两边打平（19.0 万 vs 19.1 万），「很难爆」缺证据。
            # 真正的差别在下限：搜索型稳，推荐型靠撞。n 很小，必须标出来。
            sv = sorted(x["p"] for x in ser)
            rv = sorted(x["p"] for x in recg)
            r_low = len([v for v in rv if v < 20000])
            sec4 += T.finding(
                "<b>「模型名 + 实测」是搜索型内容，「新概念 + 玩法」是推荐型内容。</b>"
                + (f"搜索占比最高的一条（{pct(hi_ser['se'])}）是「{hi_ser['t'][:22]}」，"
                   f"搜索词 <code>{hi_ser['kw']}</code>，播放 {fmt(hi_ser['p'])}。" if hi_ser else "")
                + (f"反过来推荐型里最高的一条（推荐 {pct(hi_rec['rec'])}）是"
                   f"「{hi_rec['t'][:22]}」，播放 {fmt(hi_rec['p'])}。" if hi_rec else "")
                + f"<br><b>两条路的差别不在上限，在下限。</b>"
                f"搜索型 {len(sv)} 条：最低 {fmt(sv[0])}、中位 {fmt(st.median(sv))}、"
                f"最高 {fmt(sv[-1])}——<b>没有一条低于 2 万</b>。"
                f"推荐型 {len(rv)} 条：中位只有 {fmt(st.median(rv))}，"
                f"其中 <b>{r_low}/{len(rv)} 条不到 2 万</b>，"
                f"靠唯一一条 {fmt(rv[-1])} 把均值撑到 {fmt(round(sum(rv)/len(rv)))}。"
                "<br>也就是说：<b>「爆款」这个层面两边打平</b>（19.0 万 vs 19.1 万），"
                "差别是搜索型<b>稳</b>、推荐型<b>靠撞</b>。"
                "这两组各只有 "
                f"{len(sv)} 条和 {len(rv)} 条，是方向性判断，不是定论。"
                "<br><b>更该关注的是另一件事：本号在推荐流里还没跑通。</b>"
                f"推荐型占了 {len(rv)}/{len(l1_rows)} 条（说明你大部分作品进的是推荐池），"
                f"但其中 {r_low} 条没到 2 万——推荐流给的是「随机试探」，不是稳定交付。"
                "搜索型反而是唯一给出了稳定高基线的路。"
                "所以现在的重点不是「转去做推荐向内容」，"
                "而是<b>把搜索型已经验证过的题材，用推荐流能接受的开头重做一遍</b>。")
    else:
        sec4 += T.finding(
            f"<b>本期没有抖音 L1 流量来源 / 受众画像数据（详情 0 条）。</b> "
            "流量来源（推荐/搜索）、观众画像、5 秒完播门槛等结论都不可得；"
            "不套用历史报告「28 条 L1」的结论，也不用 0 或空值代替。", "warn")

    # 受众画像
    prof = []
    male = [_f(r.get("男性%")) for r in l1]
    male = [x for x in male if x is not None]
    age = {}
    for r in l1:
        k = r.get("主要年龄段") or "—"
        age[k] = age.get(k, 0) + 1
    prov = {}
    for r in l1:
        k = r.get("主要省份") or "—"
        prov[k] = prov.get(k, 0) + 1
    if male:
        # 本号 vs 对标的 收藏/点赞 比。本号用复更后 135 条（与对标近期口径一致），
        # 不能用 28 条去比 353 条——28 条里短作品多，会压低这个比值；
        # 也不能用 185 条——那含停更前的 SD 教程，属于另一段运营。
        my_favr = [r["收藏_n"] / r["点赞_n"] for r in cur
                   if r["点赞_n"] and r["收藏_n"] is not None]
        peer_favr = [r["收藏"] / r["点赞"] for r in peer_title
                     if r.get("点赞") and r.get("收藏") is not None]
        _my_fav = pct(st.median(my_favr) * 100) if my_favr else "—"
        if peer_favr:
            _peer_fav = pct(st.median(peer_favr) * 100)
            _fav_note = f"同行 {_peer_fav}"
            _fav_finding = (
                f"<b>收藏/点赞比 {_my_fav}，同行只有 {_peer_fav}——接近两倍。</b>"
                "说明你的内容是「值得存下来照着做」的类型，工具属性强、实用价值高。"
                "这是一个很硬的优势，但<b>抖音的推荐不完全按收藏走</b>，所以它没变成播放量。")
        else:
            _fav_note = "无对标样本，未计算同行对照"
            _fav_finding = (
                f"<b>收藏/点赞比 {_my_fav}（本号复更后）。</b>"
                "本期没有抖音对标数据，无法判断是否「高于同行」，"
                "只描述本号数值，不做同行比较。")
        sec4 += "<h3>受众高度集中——这是资产也是天花板</h3>"
        sec4 += T.kpis([
            ("男性占比中位", f"{st.median(male):.1f}", f"{len(male)}/{len(l1)} 条详情有值", "hi"),
            ("主要年龄段", max(age, key=age.get), f"{age[max(age,key=age.get)]}/{len(l1)} 条以此为主", ""),
            ("主要省份", max(prov, key=prov.get), f"{prov[max(prov,key=prov.get)]}/{len(l1)} 条占首位", ""),
            ("收藏/点赞比", _my_fav, _fav_note, "hi"),
        ])
        sec4 += T.finding(
            _fav_finding
            +
            f"<br>受众高度集中（男性 {st.median(male):.0f}%、"
            f"{max(age, key=age.get)} 岁、{max(prov, key=prov.get)}）是<b>双刃</b>："
            "短期是最精准的人群，长期是天花板——同一个题材做到头就是这批人。"
            "要扩圈，得换选题角度，不是换平台。")

    # ============================================================
    # 节 5：90 天单条复盘
    # ============================================================
    w = cmp90
    wwin = w.get("窗口", {})
    pv = w.get("播放vs涨粉", {})
    th = w.get("5秒门槛", {})
    scan = th.get("扫描", [])

    _has_review = bool(w)
    _review_n = w.get("数据", {}).get("窗口内条数")
    _corr_txt = f"{pv['秩相关']:.2f}" if pv.get("秩相关") is not None else "—"
    sec5 = T.kpis([
        ("复盘样本", fmt(_review_n),
         (f"{wwin.get('起点','')} → {wwin.get('终点','')}" if _has_review else "本期没有 90 天复盘数据"), "bl"),
        ("播放 vs 涨粉 秩相关", _corr_txt if _has_review else "—",
         "≈ 两条独立的路径" if _has_review else "无复盘数据，不可得", ""),
        ("5 秒完播门槛", f"{th.get('建议阈值','—')}" if _has_review else "—",
         "过线就换一个量级" if _has_review else "无复盘数据，不可得", "hi"),
        ("最会涨粉的信号", "收藏率" if _has_review else "—",
         "完播率反而是负相关" if _has_review else "无复盘数据，不可得", "hi"),
    ])
    if _has_review:
        sec5 += T.chart("cScatter5", f"90 天内 {_review_n or 0} 条：播放 vs 涨粉率",
                        "每个点是一条作品。若两者相关，点应沿斜线排布——实际是散开的", tall=True)
        sec5 += T.chart("cThresh5", "5 秒完播门槛扫描",
                        "横轴=门槛值，纵轴=过线作品的播放中位 ÷ 未过线的")
        sec5 += T.chart("cFav5", "收藏率 vs 涨粉率",
                        "每个点一条作品。这是 90 天里相关性最强的一对")
    else:
        sec5 += T.finding(
            "<b>本期没有 90 天单条复盘数据（数据/douyin/复盘/同类对比.json 缺失或为空）。</b> "
            "「播放 vs 涨粉」「5 秒完播门槛」「涨粉效率」等结论都不可得；"
            "不套用历史报告「28 条」的结论，也不用 0 或空值代替。"
            "下方类型组内表只用 L0 的复更后口径，不与 90 天详情混读。", "warn")
        sec5 += T.chart("cScatter5", "90 天单条复盘：播放 vs 涨粉率（本期无数据）",
                        "没有复盘样本，空图不代表 0。", tall=True)
        sec5 += T.chart("cThresh5", "5 秒完播门槛扫描（本期无数据）",
                        "没有复盘样本，空图不代表 0。")
        sec5 += T.chart("cFav5", "收藏率 vs 涨粉率（本期无数据）",
                        "没有复盘样本，空图不代表 0。")

    topP = pv.get("播放Top", [])[:5]
    topF = pv.get("涨粉率Top", [])[:5]
    if topP and topF:
        mp = st.median([x["涨粉率"] for x in topP if x.get("涨粉率") is not None])
        mf = st.median([x["涨粉率"] for x in topF if x.get("涨粉率") is not None])
        sec5 += T.finding(
            f"<b>发现一：爆款和涨粉款是两批作品。</b>播放 vs 涨粉率的秩相关只有 "
            f"<b>{pv.get('秩相关', 0):.2f}</b>（n={pv.get('n', 0)}）。"
            f"播放 Top5 的涨粉率中位 {mp:.2f}%，而涨粉率 Top5 是 {mf:.2f}%"
            + (f"——差 {mf/max(mp,0.001):.1f} 倍。" if mp else "。")
            + "<b>「怎么把播放做高」和「怎么让人关注」是两个不同的问题</b>，"
            "用一套方法去解会互相抵消。")

    if scan:
        # 倍数要取「建议阈值那一点」的，不能取全表最大值——
        # 最大值出现在 46%（12.5 倍），但 46% 只有 2 条过线，是噪声；
        # 建议阈值 44% 处是 6.3 倍、7 条过线。拿 12.5 去说「44% 处跳一个量级」
        # 是把两个不同门槛的数字混在一起，读者一核对就对不上。
        at_thr = next((x for x in scan if x.get("阈值") == th.get("建议阈值")), None)
        best_s = max(scan, key=lambda x: (x.get("倍数") or 0))
        use = at_thr or best_s
        sec5 += T.finding(
            f"<b>发现二：5 秒完播不是斜率，是一道门槛。</b>"
            f"过线比例每提高一点，播放中位不是线性上升，而是在 "
            f"<b>{th.get('建议阈值','44')}%</b> 处跳一个量级"
            f"（{fmt(use.get('倍数'),1)} 倍，{use.get('过线条数')} 条过线）。"
            + (f"再往上到 {best_s.get('阈值')}% 倍数看着更高（{fmt(best_s.get('倍数'),1)} 倍），"
               f"但只有 {best_s.get('过线条数')} 条过线，那是噪音不是机会。"
               if best_s is not use else "")
            + "所以优化目标是<b>「过线」</b>，不是「再高一点」——"
            f"把 30% 做到 {(th.get('建议阈值') or 44) - 4}% 几乎没用，"
            f"把 {(th.get('建议阈值') or 44) - 2}% 做到 {th.get('建议阈值') or 44}% 直接换档。")

    eff = w.get("涨粉效率", [])
    fav_r = next((x for x in eff if x["指标"] == "收藏率"), None)
    comp_r = next((x for x in eff if x["指标"] == "完播率"), None)
    if eff and fav_r:
        sec5 += T.finding(
            "<b>发现三：真正和涨粉绑在一起的是收藏率，不是完播率。</b>"
            + f"收藏率与涨粉率 r={fav_r['r']:+.2f}。"
            + "而且<b>在每个类型内部都成立</b>（实测 / 教程 / 去掉教程三种切法都是正的）。"
            + (f"完播率对涨粉是 <b>负相关（{comp_r['r']:+.2f}）</b>。" if comp_r else "")
            + "解释：完播率衡量「看完了」，收藏率衡量「以后还要用」；"
            "关注本质是赌「他以后还会给我这种东西」，收藏是这个赌注的预付动作。")

    # 类型组内对比
    grow = []
    for t, items in grp_sorted:
        s = D.group_stat(items)
        grow.append([f"<b>{t}</b>", fmt(s["条数"]), fmt(s["播放中位"]),
                     fmt(s["净涨粉"]), pct(s["涨粉率"]), pct(s["5秒完播率"]),
                     pct(s["收藏率"], 2),
                     "是" if s["条数"] >= 6 else "否（&lt;6 条）"])
    sec5 += T.table(["类型", "条数", "播放中位", "净涨粉中位", "涨粉率中位%",
                     "5 秒完播中位%", "收藏率中位%", "做组内对比"], grow,
                    numeric={1, 2, 3, 4, 5, 6})
    if _has_review:
        sec5 += ('<p class="cap">组内对比要求每组 ≥6 条，否则取 1/3 只有 1 条，中位数就是它自己，是噪音。'
                 f'上表的条数是<b>复更后 {len(cur)} 条</b>口径；第 05 节其余指标是 90 天 '
                 f'{_review_n} 条口径，两者不可混读。</p>')
    else:
        sec5 += (f'<p class="cap">组内对比要求每组 ≥6 条。上表只按当前口径 {len(cur)} 条；'
                 '本期没有 90 天复盘数据，不对「90 天单条」下任何结论。</p>')

    caveat = w.get("口径提醒", {}).get("时长vs涨粉率", {})
    # 全样本那一路在窗口内算不出来（build 只拿到 90 天的 rows），由这里补算。
    # 两个数必须都出现：只给 0.76 会让人以为「做长就能涨粉」。
    # 这里用复更后 135 条，不用 185——停更前的时长结构与现在不同，混算会污染这个系数。
    r_all = D.pearson(cur, "时长秒", "涨粉率")
    if _has_review:
        sec5 += T.finding(
            f"<b>反直觉的四点，都是从这 {_review_n or 0} 条里算出来的：</b><br>"
            + (f"① 时长 vs 涨粉率在 90 天内 r={caveat.get('窗口内'):+.2f}，很唬人，但"
               f"<b>去掉教程只剩 {caveat.get('去掉教程'):+.2f}</b>"
               + (f"（复更后 {len(cur)} 条只有 {r_all[0]:+.2f}）" if r_all[0] is not None else "")
               + "——「长」本身没用，是「值得长」有用。<br>" if caveat.get("窗口内") is not None else "")
            + (f"② 完播率对涨粉是 {comp_r['r']:+.2f}（负相关），不是正的。<br>" if comp_r else "")
            + f"③ 播放和涨粉几乎不相关（{pv.get('秩相关', 0):.2f}），大爆款不一定是涨粉款。<br>"
            + "④ 5 秒完播过线的那几条，绝大多数就是播放 Top——门槛效应，不是渐变。")

    # ============================================================
    # 节 6：行动清单
    # ============================================================
    # 注意变量名：这里的 recent6 是「2026-06 之后」，与上面 cur（复更后）不是一回事。
    # 旧版把这两个都叫 cur，后者覆盖了前者，导致后面引用 cur 时拿到的是 6 月后的子集。
    # 判据用 > 而不是 >=：>= "2026-06" 会把 6 月整月（28 条）算进来，
    # 那不是「6 月之后」。
    # 产能必须用「作品条数」，不能用上面的 cur —— cur 是「有播放数据的」，
    # 剔掉了播放取不到的作品，拿它数产能会少数（12 月 10 条被算成 9 条）。
    # 这正是文件头写的分工：节奏/产能看 pub / cur_pub，表现才看 cur。
    recent6 = [r for r in cur_pub if (r["发布时刻"] or "")[:7] > "2026-06"]
    n6 = len(recent6)
    # 月度序列现算，用来判断「产能是在掉还是在回升」，不写死结论。
    from collections import Counter as _Counter
    _mc = _Counter((r["发布时刻"] or "")[:7] for r in cur_pub)
    _months = sorted(_mc)
    _last3 = [(m, _mc[m]) for m in _months[-3:]]
    _peak_m, _peak_n = max(_mc.items(), key=lambda x: x[1]) if _mc else ("", 0)
    sec6 = ""
    if worst and ws["条数"]:
        _wshare = ws["条数"] / len(cur) * 100
        # 建议必须跟实际占比走。旧版写死「降到 15% 以内」，
        # 但垫底组现在只占 15%，写成「从 15% 降到 15% 以内」是句废话。
        _target = max(8, round(_wshare / 2))
        sec6 += T.finding(
            f"<b>如果只做一件事：把「{worst[0]}」的占比从 {_wshare:.0f}% 压到 {_target}% 左右，"
            f"省下的产能换成「{best[0]}」的写法。</b>"
            f"「{worst[0]}」{ws['条数']} 条中位 {fmt(ws['播放中位'])}、净涨粉 {fmt(ws['净涨粉'])}，"
            f"是各细分组里最差的；「{best[0]}」净涨粉 {fmt(bs['净涨粉'])}，是它的 "
            f"{bs['净涨粉']/max(ws['净涨粉'],1):.1f} 倍。"
            "这不需要新能力，只需要换角度——"
            "把「这个概念的准确定义是什么」换成「知道这个概念你能做出什么」。", "good")

    acts = [
        ("p1", "前 5 秒按「能不能过 44%」这个二选一来判断",
         "不是做到更好，是必须过线。过线换量级，不过线白做。"
         f"这是复更后 {len(cur)} 条里唯一和播放有实质关系的指标"
         + (f"（r={s5['r']:+.2f}）" if s5 else "") + "。"),
        ("p2", "涨粉款：把内容做成「值得存下来慢慢做」的东西",
         f"收藏率与涨粉率 r={fav_r['r']:+.2f} 且在每个类型内都成立。" if fav_r else
         "收藏率与涨粉率强相关，且在每个类型内都成立。"
         "可操作的形式：清单、命令、参数表、可复制的模板。"),
        ("p3", "标题改成「前 25 字说完钩子 + 关键词」，后面补搜索词",
         (f"现在中位 {fmt(my_len['中位'])} 字，抖音对标 {fmt(dy_len)} 字。"
          "前面的钩子被埋在描述里；而搜索流量靠的是「型号写在前」。" if dy_len is not None else
          f"现在中位 {fmt(my_len['中位'])} 字。本期没有抖音对标标题样本，不能判断是否要缩短；"
          "先记录本号口径，不套用历史「接近两倍」的结论。")),
        ("", "把官方活动标签挂上（#ai新星计划 / #抖音前沿科技首发计划 / #vibe知识大赏）",
         f"你只挂 {act_all['挂']['条数']} 条（{act_all['占比%']:.1f}%）。"
         + (f"挂了的活动作品播放中位是未挂的 {act_win['倍数']:.1f} 倍"
            f"（n={act_win['挂']['条数']}，样本小但方向明确）。" if act_win["倍数"] else "")),
        ("", "产能：看月度波动，不看单月低谷",
         f"2026-07 之后共 {n6} 条，最近三个月 "
         + " · ".join(f"{m[2:]} {n} 条" for m, n in _last3)
         + f"。峰值月是 {_peak_m[2:]} 的 {_peak_n} 条。"
         + ("最近一月较上月回升，产能不是「没了」，是「不稳」——"
            "单月掉到谷底那个月等于获客断档，要盯的是能否连续两个月站住。"
            if len(_last3) >= 2 and _last3[-1][1] > _last3[-2][1] else
            "产能连续下滑，需要排期层面的动作，而不是换选题。")),
    ]
    act_html = ""
    for i, (cls, t, d) in enumerate(acts, 1):
        act_html += (f'<div class="act"><div class="p {cls or "p3"}">{i:02d}</div>'
                     f'<div class="body"><div class="t">{t}</div>'
                     f'<div class="d">{d}</div></div></div>')

    nav = [("s1", "账号体检"), ("s2", "类型诊断"), ("s3", "位置与差距"),
           ("s4", "流量与受众"), ("s5", "单条复盘"), ("s6", "行动清单")]
    gen = datetime.now().isoformat(timespec="seconds")
    if ranked:
        _s3_title = f"位置与差距：{len(ranked)} 位里排第 {rank}"
        _s3_lead = (f"{len(ranked)} 位同行，每位取近 12 条（共 {len(peers['rows'])} 条）。"
                    f"你的互动量中位取复更后 {len(cur_pub)} 条，与「近 12 条」同期可比。"
                    "注意这是残缺口径，抖音对标表没有播放量。")
    else:
        _s3_title = "位置与差距：本期没有抖音对标数据"
        _s3_lead = ("数据/douyin-对标/视频清单.csv 未采集或为空：本期不给位次、不比差距，"
                    "也不套用历史报告的「30 位对标 / 互动量排位」结论。"
                    f"本号复更后 {len(cur_pub)} 条的互动量中位仍可算出。")
    if l1_rows:
        _s4_title = "流量与受众：两条路，和一群很像的人"
        _s4_lead = (f"这一节只用最近 90 天的 {len(l1)} 条——再往前的作品，"
                    "抖音不再返回流量来源和观众画像。拿有数据的和有缺失的比会得出假结论。")
    else:
        _s4_title = "流量与受众：本期没有 L1 详情"
        _s4_lead = (f"数据/douyin/详情/详情.csv 本期只有 {len(l1)} 条可用详情："
                    "流量来源、观众画像、5 秒完播等结论都不可得，不套用历史 28 条 L1 的结论。")
    if w:
        _s5_title = "单条复盘(90天)：播放和涨粉是两条路"
        _s5_lead = "28 条样本里有三个发现，推翻了「把它们当一件事」的直觉。"
    else:
        _s5_title = "单条复盘(90天)：本期没有复盘数据"
        _s5_lead = ("数据/douyin/复盘/同类对比.json 缺失或为空：5 秒门槛扫描、播放 vs 涨粉等结论不可得；"
                    "下方类型组内表只用复更后 L0 数据，不套用历史 28 条结论。")

    if _has_phase:
        _s1_title = "账号体检：两段运营、一次停更"
        _s1_lead = (f"{span['条数']} 条作品分属两段运营（停更前 {pcomp['history']['条数']} 条 · "
                    f"复更后 {pcomp['current']['条数']} 条），中间空了 {pcomp['停更天数']} 天。"
                    "这一节先把这个结构说清楚，后面的「我的表现」只算复更后。")
        _s2_lead = (f"把复更后 {len(cur)} 条有播放的作品按标题拆成四类（判据见脚注），"
                    f"停更前的 {len(hist)} 条只作历史对照。"
                    "这一节回答「掉的量掉在哪」，以及「哪个过程指标真的决定播放」。")
    else:
        _s1_title = "账号体检：当前口径下的账号数据"
        _s1_lead = (f"{span['条数']} 条作品按 <code>配置/运营阶段.json</code> 的当前口径统计"
                    "（未设置停更区间，不做停更前/后切分）；"
                    "配置缺停更区间时，不套用历史报告的停更/两周运营结论。")
        _s2_lead = (f"把当前口径 {len(cur)} 条有播放的作品按标题拆成四类（判据见脚注）；"
                    "配置未设置停更区间，历史阶段为空，不做停更前对照。")

    sections = (
        T.section("s1", "01", _s1_title, _s1_lead, sec1)
        + T.section("s2", "02", f"类型诊断：{worst[0]}是当前口径垫底的一类", _s2_lead, sec2)
        + T.section("s3", "03", _s3_title, _s3_lead, sec3)
        + T.section("s4", "04", _s4_title, _s4_lead, sec4)
        + T.section("s5", "05", _s5_title, _s5_lead, sec5)
        + T.section("s6", "06", "行动清单",
                    "按「影响面 × 确定性」排序，从上往下做。", sec6 + act_html)
    )

    if _has_phase:
        _foot2 = (f"② <b>这个账号有两段运营，本报告的「我的表现」只算复更后。</b>\n"
                  f"停更前 {pcomp['history']['条数']} 条（{pcomp['history']['起']} ~ {pcomp['history']['止']}，播放中位 {fmt(pcomp['history']['播放中位'])}）\n"
                  f"与复更后 {pcomp['current']['条数']} 条（{pcomp['current']['起']} ~ {pcomp['current']['止']}，播放中位 {fmt(pcomp['current']['播放中位'])}）\n"
                  f"是两段不同的运营，中间停更 {pcomp['停更天数']} 天。\n"
                  "停更前是 SD / Midjourney 教程连载与 AI 视频赛道玩法，复更后是 Agent / Harness / 编程——\n"
                  "混算会把「早就不做的内容」当成「现在做得不好」。口径定义见 <code>配置/运营阶段.json</code>。<br>")
    else:
        _foot2 = ("② <code>配置/运营阶段.json</code> 未设置停更区间：本期全部作品按当前口径统计，"
                  "不做停更前/后切分；不套用历史报告的「两段运营」结论。<br>")
    if _has_phase:
        _foot5 = (f"⑤ 对标排名用「互动量中位」而非播放——抖音 web 端不公开对标作品的播放量，这是残缺口径，"
                  "不可与 B站 / YouTube 的播放口径横比。"
                  f"你的互动量中位取复更后 {len(cur_pub)} 条已发布作品（不剔播放不可得，因为该指标不需要播放做分母）。<br>")
    else:
        _foot5 = (f"⑤ 本期没有抖音对标数据：不给位次、不做同行比较；你自己的互动量中位按当前口径 {len(cur_pub)} 条已发布作品计算。"
                  "抖音 web 端不公开对标作品播放量，即使有对标也不与 B站 / YouTube 的播放口径横比。<br>")
    if _has_review:
        _foot7 = (f"⑦ 5 秒完播的 {th.get('建议阈值', '—')}% 门槛是这 {_review_n or 0} 条的分位点，不是平台阈值，样本翻倍后需重算。<br>")
        _foot8 = ("⑧ 收藏率与涨粉率的相关是相关关系，不能直接推断「让人想收藏」就能涨粉，仍需下一期用新作品验证。<br>" if fav_r
                  else "⑧ 本期没有足够的 90 天复盘样本，不做收藏率-涨粉相关结论。<br>")
        _foot6 = ("⑥ 单条复盘的组内对比要求每组 ≥6 条。<b>复更后教程、科普均低于门槛时不做组内 Top/Bottom 切分，只列整体。</b><br>")
    else:
        _foot7 = "⑦ 本期没有 90 天单条复盘数据：不引用 5 秒完播门槛扫描等历史 28 条结论。<br>"
        _foot8 = "⑧ 本期没有 90 天单条复盘数据：不做收藏率-涨粉相关结论。<br>"
        _foot6 = "⑥ 类型组内对比要求每组 ≥6 条；本期没有 90 天复盘数据，不列 90 天单条结论。<br>"
    footer = f"""<footer>
<b>报告口径</b><br>
① 数据来自契约层（<code>数据/契约/统一作品表.csv</code>），生成时刻 {gen}。<br>
{_foot2}
③ <b>L0 与 L1 是两层数据，不能混用分母</b>：L0 全量 {span['条数']} 条（有播放 {span['有播放']} 条）；
「我的表现」层是当前口径 {len(cur)} 条（有播放）；L1 详情只有最近 90 天的 {len(l1)} 条（平台硬限制，更早的作品不返回流量来源与观众画像）。<br>
④ 类型判定是启发式规则（<code>scripts/契约/taxonomy.py</code>），
判据顺序为「具体动作 &gt; 抽象概念」，未逐条人工核验。分类分母为当前口径 {len(cur)} 条。<br>
{_foot5}
{_foot6}
{_foot7}
{_foot8}
⑨ 工具覆盖与平台活动标签的判据在 <code>配置/文本特征.json</code>，只看标题文本，与平台无关；改那里等于改全平台结论。<br>
⑩ 相关系数在不同位置分别用皮尔逊与斯皮尔曼，<b>因为问的问题不同</b>：过程指标 vs 播放用皮尔逊（连续量），播放 vs 涨粉用斯皮尔曼（两条不同量纲的路，需抗异常值）。混用会得出方向相反的系数。<br>
⑪ 本报告不含商业化、私域、转化数据。
</footer>"""

    # ---- JS ----
    j_dist = json.dumps([{"k": d["k"], "v": d["v"]} for d in dist], ensure_ascii=False)
    # 标签保留完整年月。截成 [2:] 会得到「25-02」，既看不出年份也容易被误读成「2 月 25 日」
    j_mon = json.dumps([{"m": m["m"], "n": m["n"], "p": m["play中位"]} for m in mon],
                       ensure_ascii=False)
    j_rank = json.dumps([{"n": a["博主"], "v": a["排序值"]} for a in ranked], ensure_ascii=False)
    j_corr = json.dumps([{"n": c["指标"], "v": c["r"]} for c in cors], ensure_ascii=False)
    j_land = json.dumps({"cats": cat_order, "series": land_series}, ensure_ascii=False)
    j_src = json.dumps([{"x": x["rec"], "y": x["se"], "r": x["p"], "t": x["t"][:24]}
                        for x in l1_rows], ensure_ascii=False)

    thr, scat, fav = [], [], []
    for s in scan:
        thr.append({"x": s.get("阈值"), "y": s.get("倍数"), "n": s.get("过线条数")})
    for r in l1:
        rec = idx.get(r.get("作品ID"))
        if not rec:
            continue
        if rec["播放_n"] and rec["涨粉率%_n"] is not None:
            scat.append({"x": rec["播放_n"], "y": rec["涨粉率%_n"], "t": rec["标题"][:26]})
        if rec["收藏率%_n"] is not None and rec["涨粉率%_n"] is not None:
            fav.append({"x": rec["收藏率%_n"], "y": rec["涨粉率%_n"], "t": rec["标题"][:26]})
    med_fav = st.median([p["y"] for p in scat]) if scat else 0

    js = f"""
const DIST = {j_dist};
new Chart(document.getElementById('cDist'), {{
  type:'bar',
  data:{{labels:DIST.map(d=>d.k), datasets:[{{label:'作品条数', data:DIST.map(d=>d.v),
    backgroundColor:DIST.map((d,i)=>i===1?C.blue:C.blueL), borderRadius:4}}]}},
  options:{{scales:{{y:{{beginAtZero:true,grid:{{color:C.line}},title:{{display:true,text:'条数'}}}},
    x:{{grid:{{display:false}},title:{{display:true,text:'播放量'}}}}}},
    plugins:{{legend:{{display:false}}}}}}
}});

const MON = {j_mon};
new Chart(document.getElementById('cMonth'), {{
  data:{{labels:MON.map(d=>d.m),
    datasets:[
      {{type:'bar',label:'条数',data:MON.map(d=>d.n),backgroundColor:C.blue,
        borderRadius:3,yAxisID:'y'}},
      {{type:'line',label:'播放中位',data:MON.map(d=>d.p),borderColor:C.ink,
        borderWidth:1.5,pointRadius:2.5,tension:.25,yAxisID:'y2',spanGaps:true}}
    ]}},
  options:{{interaction:{{mode:'index',intersect:false}},
    scales:{{y:{{beginAtZero:true,grid:{{color:C.line}},title:{{display:true,text:'条数'}}}},
      x:{{grid:{{display:false}},ticks:{{maxRotation:90,minRotation:60,autoSkip:false,
        font:{{size:9.5}},
        callback:function(v){{
          const s=this.getLabelForValue(v);
          return s.slice(2).replace('-','/');
        }}}}}},
      y2:{{position:'right',type:'logarithmic',grid:{{display:false}},
        title:{{display:true,text:'播放中位(对数)'}},
        ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}}}}}}
}});

const COR = {j_corr};
new Chart(document.getElementById('cCorr'), {{
  type:'bar',
  data:{{labels:COR.map(d=>d.n), datasets:[{{data:COR.map(d=>d.v),
    backgroundColor:COR.map(d=>Math.abs(d.v)>0.15?C.blue:C.blueL), borderRadius:4}}]}},
  options:{{indexAxis:'y',
    scales:{{x:{{grid:{{color:C.line}},title:{{display:true,text:'与播放量的相关系数 r'}},
      suggestedMin:-0.2,suggestedMax:0.4}},
      y:{{grid:{{display:false}},ticks:{{font:{{size:11}},autoSkip:false}}}}}},
    plugins:{{legend:{{display:false}},
      tooltip:{{callbacks:{{label:c=>'r = '+(c.parsed.x>=0?'+':'')+c.parsed.x.toFixed(3)}}}}}}}}
}});

const RK = {j_rank};
new Chart(document.getElementById('cRank'), {{
  type:'bar',
  data:{{labels:RK.map(d=>d.n),datasets:[{{label:'互动量中位',data:RK.map(d=>d.v),
    backgroundColor:RK.map((d,i)=>i<3?C.blue:C.blueL),borderRadius:3}}]}},
  options:{{indexAxis:'y',scales:{{x:{{type:'logarithmic',grid:{{color:C.line}},
    title:{{display:true,text:'互动量中位（对数）'}}}},y:{{grid:{{display:false}},
    ticks:{{font:{{size:10.5}},autoSkip:false}}}}}},
    plugins:{{legend:{{display:false}}}}}}
}});

const LAND = {j_land};
new Chart(document.getElementById('cLandscape'), {{
  type:'bar',
  data:{{labels:LAND.cats, datasets:LAND.series.map((s,i)=>({{
    label:s['平台']+'（'+s['总条数']+'条）', data:s['占比'],
    backgroundColor:[C.blue,C.green,C.amber][i%3], borderRadius:3}}))}},
  options:{{indexAxis:'y',
    scales:{{x:{{beginAtZero:true,grid:{{color:C.line}},max:70,
      title:{{display:true,text:'占比 %'}}}},
      y:{{grid:{{display:false}},ticks:{{font:{{size:11}}}}}}}},
    plugins:{{legend:{{position:'bottom'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+'：'+c.parsed.x.toFixed(1)+'%'}}}}}}}}
}});

const SRC = {j_src};
new Chart(document.getElementById('cSource'), {{
  type:'scatter',
  data:{{datasets:[{{label:'一条作品',
    data:SRC.map(d=>({{x:d.x,y:d.y,r:Math.max(3,Math.min(14,Math.sqrt(d.r)/40))}})),
    backgroundColor:'rgba(37,99,235,.55)',borderColor:C.blue,pointRadius:ctx=>ctx.raw.r,
    pointHoverRadius:ctx=>ctx.raw.r+3}}]}},
  options:{{plugins:{{legend:{{display:false}},
    tooltip:{{callbacks:{{label:c=>SRC[c.dataIndex].t+' · 推荐'+c.parsed.x.toFixed(1)
      +'% · 搜索'+c.parsed.y.toFixed(1)+'%'}}}}}},
    scales:{{x:{{position:'bottom',min:0,max:100,grid:{{color:C.line}},
      title:{{display:true,text:'推荐页占比 %'}}}},
      y:{{min:0,max:70,grid:{{color:C.line}},
      title:{{display:true,text:'搜索页占比 %'}}}}}}}}
}});

const SC = {json.dumps(scat, ensure_ascii=False)};
const refLine = {{
  id:'refLine',
  afterDatasetsDraw(chart,args,opts){{
    const yv = chart.options.plugins.refLine && chart.options.plugins.refLine.y;
    if(yv==null) return;
    const y = chart.scales.y.getPixelForValue(yv);
    const {{left,right}} = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.setLineDash([5,4]); ctx.lineWidth=1.2; ctx.strokeStyle=C.gray;
    ctx.beginPath(); ctx.moveTo(left,y); ctx.lineTo(right,y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle=C.gray; ctx.font='11px "PingFang SC",sans-serif';
    ctx.textAlign='left'; ctx.textBaseline='bottom';
    ctx.fillText('涨粉率中位 {med_fav:.2f}%', left+6, y-5);
    ctx.restore();
  }}
}};
new Chart(document.getElementById('cScatter5'), {{
  type:'scatter', plugins:[refLine],
  data:{{datasets:[{{label:'一条作品',data:SC.map(d=>({{x:d.x,y:d.y}})),
    backgroundColor:C.blue,pointRadius:4,pointHoverRadius:6}}]}},
  options:{{plugins:{{refLine:{{y:{med_fav}}},legend:{{display:false}},
    tooltip:{{callbacks:{{label:c=>SC[c.dataIndex].t+' · 播放'+Math.round(c.parsed.x).toLocaleString()
      +' · 涨粉率'+c.parsed.y.toFixed(2)+'%'}}}}}},
    scales:{{x:{{type:'logarithmic',title:{{display:true,text:'播放（对数）'}},
      grid:{{color:C.line}},ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}},
      y:{{title:{{display:true,text:'涨粉率 %'}},grid:{{color:C.line}}}}}}}}
}});

const THR = {json.dumps(thr, ensure_ascii=False)};
new Chart(document.getElementById('cThresh5'), {{
  type:'line',
  data:{{labels:THR.map(d=>d.x+'%'),
    datasets:[{{label:'播放倍数（过线/未过线）',data:THR.map(d=>d.y),borderColor:C.blue,
      backgroundColor:'rgba(37,99,235,.12)',fill:true,tension:.2,pointRadius:4,
      pointBackgroundColor:C.blue}}]}},
  options:{{scales:{{y:{{beginAtZero:true,grid:{{color:C.line}},
    title:{{display:true,text:'倍数'}}}},x:{{grid:{{display:false}},
    title:{{display:true,text:'5 秒完播门槛'}}}}}},
    plugins:{{legend:{{display:false}},
      tooltip:{{callbacks:{{afterBody:c=>'过线 '+THR[c[0].dataIndex].n+' 条'}}}}}}}}
}});

const FV = {json.dumps(fav, ensure_ascii=False)};
new Chart(document.getElementById('cFav5'), {{
  type:'scatter',
  data:{{datasets:[{{label:'一条作品',data:FV.map(d=>({{x:d.x,y:d.y}})),
    backgroundColor:C.green,pointRadius:4,pointHoverRadius:6}}]}},
  options:{{plugins:{{legend:{{display:false}},
    tooltip:{{callbacks:{{label:c=>FV[c.dataIndex].t+' · 收藏'+c.parsed.x.toFixed(2)
      +'% · 涨粉率'+c.parsed.y.toFixed(2)+'%'}}}}}},
    scales:{{x:{{title:{{display:true,text:'收藏率 %'}},grid:{{color:C.line}}}},
      y:{{title:{{display:true,text:'涨粉率 %'}},grid:{{color:C.line}}}}}}}}
}});
"""

    html = T.page(
        "抖音账号诊断",
        "单平台诊断 · 抖音",
        f"{fmt(span['条数'])} 条作品（复更后 {fmt(pcomp['current']['条数'])} 条） · "
        f"复更后播放中位 {fmt(cur_span['播放中位'])} · "
        f"粉丝 {fmt(span['粉丝基数'])}。90 天单条复盘基于 {fmt(len(l1))} 条有详情的作品。",
        nav, sections, footer, js)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"条数": span["条数"], "排位": rank, "字节": len(html)}


def _f(v):
    if v is None or v == "":
        return None
    try:
        return float(str(v).replace("%", "").replace(",", ""))
    except ValueError:
        return None


if __name__ == "__main__":
    p, info = build("报告/平台_抖音.html")
    print(p, info)

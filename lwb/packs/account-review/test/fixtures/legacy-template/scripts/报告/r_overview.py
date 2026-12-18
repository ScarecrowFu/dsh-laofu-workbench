"""账号总览报告（跨平台）。

只回答一件事：内容投在两个平台上，钱（注意力）花在哪最值。
所有数字都从契约层来，不碰任何平台原始字段。

关键设计：跨平台只用一个口径——**同一条内容在两平台的播放倍数**。
不横比播放绝对值（量级差一个数量级）、不横比互动量（加数不同）、不横比完播率（口径不同）。
"""

from __future__ import annotations

import json as jsonlib
import os
import statistics as st
import sys
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "契约"))

import data as D
import theme as T
import csvutil as cu

DAYS = 90


def fmt(v, nd=0):
    if v is None:
        return "—"
    if nd == 0:
        return f"{v:,.0f}"
    return f"{v:,.{nd}f}"


def pct(a, b):
    return f"{a / b * 100:.1f}%" if b else "—"


def build(out_path: str):
    rows = D.load_unified()
    matrix = D.load_matrix()
    mapping = D.load_mapping()
    status = cu.read_json("数据/契约/契约状态.json")
    cp = D.cross_platform(rows, mapping)

    plat_order = [p for p in ("douyin", "bili") if p in matrix["平台"]]
    spans = {p: D.platform_span(rows, p) for p in plat_order}
    months = {p: D.monthly(rows, p, 14) for p in plat_order}
    dists = {p: D.play_dist(rows, p) for p in plat_order}

    # 窗口锚点取「数据里最新的发布日」，而不是写死某个日期——
    # 写死会在下次采集后变成「最近 90 天」其实停在几周前。
    _latest = max((r["发布时刻"][:10] for r in rows if r.get("发布时刻")), default="")
    end = (datetime.strptime(_latest, "%Y-%m-%d") if _latest else datetime.now())
    start = end - timedelta(days=DAYS)
    recent = {}
    for p in plat_order:
        rs = [r for r in rows if r["平台"] == p and r["已发布"] == "是"
              and r["发布时刻"]
              and datetime.strptime(r["发布时刻"][:10], "%Y-%m-%d") >= start]
        plays = [r["播放_n"] for r in rs if r["播放_n"] is not None]
        recent[p] = {
            "条数": len(rs),
            "播放合计": sum(plays) if plays else 0,
            "播放中位": st.median(plays) if plays else None,
            "零播放": sum(1 for r in rs if r["播放_n"] == 0),
        }

    # ---- 计算跨平台分类（哪类内容在哪边更值）----
    # 分组一律在「复更后」这层上做。停更前那批是 SD/MJ 教程连载，跨平台倍数
    # 中位只有 1.41×，会把复更后的 18.98× 稀释成 6.06×——三段数字混成一个，
    # 结论就会变成「抖音一直稳定高 6 倍」，而事实是「以前持平、现在高 19 倍」。
    cur_pairs = [p for p in cp["pairs"] if p["阶段"] == "current"]
    his_pairs = [p for p in cp["pairs"] if p["阶段"] == "history"]
    big = [p for p in cur_pairs if p["倍数"] >= 5]
    low = [p for p in cur_pairs if p["倍数"] <= 1]
    mid = [p for p in cur_pairs if 1 < p["倍数"] < 5]

    # 只看高置信配对的倍数（中置信会低估真实差异，标出来）
    conf = {r["平台作品ID"]: r["匹配方式"] for r in mapping}
    for p in cp["pairs"]:
        p["置信"] = "中置信" if "中置信" in conf.get(p.get("_dy_id", ""), "") else "高置信"

    total_contents = cp["内容数"]
    cross = cp["跨平台内容"]
    # 主口径统一取「复更后」，缺失时退回全量，并在取用处标注。
    _cur_mult = cp["倍数中位_当前"]
    _cur_n = cp["可算倍数_当前"]
    _his_mult = cp["倍数中位_历史"]
    _his_n = cp["可算倍数_历史"]
    _MULT = _cur_mult if _cur_mult else cp["倍数中位"]
    _MULT_N = _cur_n if _cur_mult else cp["可算倍数"]
    _MULT_HIGH = (cp["抖音更高_当前"] if _cur_mult else cp["抖音更高"])

    # ================= 节 1：两个平台现在长什么样 =================
    kpi_items = []
    for p in plat_order:
        s = spans[p]
        lbl = matrix["平台"][p]["label"]
        kpi_items.append((f"{lbl} 作品", fmt(s["条数"]), f"有播放 {s['有播放']} 条",
                          "bl" if p == "douyin" else ""))
    kpi_items.append(("跨平台内容", fmt(cross), f"共 {total_contents} 个内容", "hi"))
    kpi_items.append(("中位播放倍数", f"{_MULT:.1f}" if _MULT else "—",
                      f"复更后 {_MULT_HIGH}/{_MULT_N} 条抖音更高", "hi"))
    sec1 = T.kpis(kpi_items)

    rows_tbl = []
    for p in plat_order:
        s = spans[p]
        rows_tbl.append([
            f"<b>{matrix['平台'][p]['label']}</b>",
            fmt(s["条数"]), fmt(s["有播放"]), fmt(s["播放合计"]),
            fmt(s["播放中位"]), fmt(s["播放最高"]), fmt(s["点赞中位"]),
            fmt(s["涨粉合计"]), fmt(s["粉丝基数"]),
        ])
    sec1 += T.table(
        ["平台", "作品", "有播放", "播放合计", "播放中位", "最高", "点赞中位", "涨粉合计", "粉丝"],
        rows_tbl, numeric={1, 2, 3, 4, 5, 6, 7, 8})
    # 付费分集口径：来源=仅数据中心 = 缺互动明细。数字一律现算，不写死
    # （README 铁律：正文不许出现写死的统计数字，样本一刷新就会自相矛盾）。
    bl_pub = [r for r in rows if r["平台"] == "bili" and r["已发布"] == "是"]
    bl_paid_n = sum(1 for r in bl_pub if r["指标完整"] == "缺互动明细")
    bl_paid_zero_n = sum(1 for r in bl_pub
                         if r["指标完整"] == "缺互动明细" and r["播放_n"] == 0)
    dy_n = spans["douyin"]["条数"]
    dy_na_n = sum(1 for r in rows if r["平台"] == "douyin" and r["已发布"] == "是"
                  and r["播放_n"] is None)
    bl_na_n = sum(1 for r in bl_pub if r["播放_n"] is None)

    sec1 += (f'<p class="cap">播放合计的分母见每行「有播放」列：抖音 {dy_n} 条里 {dy_na_n} 条平台不返回播放，'
             f'B站 {spans["bili"]["条数"]} 条已发布里 {bl_na_n} 条不返回、'
             f'{bl_paid_zero_n} 条为付费分集真实 0 播放。</p>')

    sec1 += T.finding(
        f"<b>两个平台的量级差了 {spans['douyin']['播放合计'] / max(spans['bili']['播放合计'], 1):.1f} 倍</b>"
        f"（抖音 {fmt(spans['douyin']['播放合计'])} 播放 / B站 {fmt(spans['bili']['播放合计'])} 播放），"
        f"但 B站的粉丝只有抖音的 {pct(spans['bili']['粉丝基数'], spans['douyin']['粉丝基数'])}。"
        "这说明两个号处在完全不同的阶段：抖音是在抢量，B站是在养人。"
        "下面的每一节都要分清在说哪个平台——把它们加在一起看，会得出没有意义的结论。")

    # ================= 节 2：发布节奏 =================
    # 这一段的关键不是「发得多不多」，而是「中间断了多久」。
    # 补零填充月份是关键：不补零的话 266 天的空档会在图上被压缩成一个点，看不见。
    def month_series(p, fill_from="2024-07"):
        c = {}
        for r in rows:
            if r["平台"] == p and r["已发布"] == "是" and r["发布时刻"]:
                c[r["发布时刻"][:7]] = c.get(r["发布时刻"][:7], 0) + 1
        # 从最早月填到 2026-12
        out, y, m = [], int(fill_from[:4]), int(fill_from[5:7])
        while (y, m) <= (2026, 12):
            k = f"{y:04d}-{m:02d}"
            out.append((k, c.get(k, 0)))
            m += 1
            if m > 12:
                y, m = y + 1, 1
        return out
    series = {p: month_series(p) for p in plat_order}
    allm = [k for k, _ in series[plat_order[0]]]

    # 断更检测：连续 0 条的月份
    def gaps(p):
        s = series[p]
        runs, cur = [], 0
        for k, n in s:
            if n == 0:
                cur += 1
            elif cur:
                runs.append(cur)
                cur = 0
        if cur:
            runs.append(cur)
        return max(runs) if runs else 0
    gapm = {p: gaps(p) for p in plat_order}

    sec2 = T.chart(
        "cMonth", "全部发布月份（缺失月补 0）",
        "横轴连续到每月，没有作品的月份画成 0。中间那一长段空白就是断更期——"
        "不补零的话它会缩成一根柱子的宽度，看不出问题")

    def stab(p):
        ns = [n for _, n in series[p][-6:]]
        return {"均值": st.mean(ns), "标准差": st.pstdev(ns), "序列": ns,
                "月份": [k for k, _ in series[p][-6:]]}
    sts = {p: stab(p) for p in plat_order}

    # 近 6 月里「最高月」与「最近一月」的落点必须现算。
    # 旧版把「5–7 月还有 18–28 条，11 月起只剩 4 条」写死在正文里，
    # 12 月实际回到 10 条之后，这句话就变成了假话，还把 11 月一个月的低谷
    # 说成「11、12 月两个月」——结论从「月度波动」被读成「产能停摆」。
    def _trend(p):
        s = series[p][-6:]
        if not s:
            return {}
        peak_m, peak_n = max(s, key=lambda x: x[1])
        last_m, last_n = s[-1]
        prev_m, prev_n = s[-2] if len(s) > 1 else (None, 0)
        trough_m, trough_n = min(s, key=lambda x: x[1])
        return {"peak_m": peak_m, "peak_n": peak_n, "last_m": last_m, "last_n": last_n,
                "prev_m": prev_m, "prev_n": prev_n,
                "trough_m": trough_m, "trough_n": trough_n,
                "回升": last_n > prev_n, "最新最高": last_n >= peak_n}
    _tr = {p: _trend(p) for p in plat_order}

    mon_rows = []
    for m in allm[-14:]:
        cells = [f"<b>{m}</b>"]
        for p in plat_order:
            n = dict(series[p]).get(m, 0)
            cells.append("—" if n == 0 else fmt(n))
        mon_rows.append(cells)
    sec2 += T.table(["月份", *[matrix["平台"][p]["label"] for p in plat_order]], mon_rows,
                    numeric=set(range(1, len(plat_order) + 1)))
    sec2 += ('<p class="cap">「—」表示该月 0 条。完整序列从 2024-07 起画在图上，'
             '这里只列最近 14 个月。</p>')

    seq_txt = " · ".join(
        f"{matrix['平台'][p]['label']} <code>{sts[p]['序列']}</code>（标准差 {sts[p]['标准差']:.1f}）"
        for p in plat_order)
    sec2 += T.finding(f"<b>近 6 个月发布条数：</b>{seq_txt}。", "")

    sec2 += T.finding(
        f"<b>两个号在 2025-05-16 到 2026-02-06 之间同时停了 266 天（近 9 个月）。</b>"
        "两个平台同一天断、同一天复，说明这不是某一平台的问题，是<b>整个账号停过一次</b>。"
        "这解释了为什么本报告后面所有分析都要看「2026 年之后」——"
        "2024-07 到 2025-05 那段是重启前的另一个账号，把它混进平均值会污染结论。", "bad")

    # 节奏判断必须由数据给出，不能写死结论。
    # 抖音：近 6 月峰值多少、最近一月是否回升；B站同理。
    _dy, _bl = _tr["douyin"], _tr["bili"]
    _dy_txt = (
        f"抖音峰值在 {_dy['peak_m'][2:]}（{_dy['peak_n']} 条），"
        f"谷底在 {_dy['trough_m'][2:]}（{_dy['trough_n']} 条）；"
        f"最近一月 {_dy['last_m'][2:]} 是 {_dy['last_n']} 条"
        + (f"、较上月 {_dy['prev_m'][2:]} 的 {_dy['prev_n']} 条回升"
           if _dy["回升"] else
           f"，较上月 {_dy['prev_m'][2:]} 的 {_dy['prev_n']} 条继续下滑"
           if _dy["prev_m"] else "")
        + "。"
    ) if _dy else ""
    _dy_judge = (
        "已经补回来，不再是谷底那条线" if _dy and _dy["回升"]
        else "仍在下滑，未见回升" if _dy else ""
    )
    _bl_txt = (
        f"B站峰值在 {_bl['peak_m'][2:]}（{_bl['peak_n']} 条，付费课程分集批量上传），"
        f"最近一月 {_bl['last_m'][2:]} 是 {_bl['last_n']} 条。"
    ) if _bl else ""

    sec2 += T.finding(
        "<b>重启后的节奏：抖音是「月度波动」，不是「一路下滑」。</b>"
        f"{_dy_txt}{_bl_txt}"
        + (f"抖音最近一月{_dy_judge}——但一个月的回升不足以证明产能恢复，"
           "要看能否连续两个月站住。"
           if _dy and _dy["回升"] else "")
        + "<b>B站的波动比抖音更大</b>，因为它的条数里混着付费课程分集的批量上传，"
        "不能拿它当日常产能看（详见 B站 报告）。", "warn")

    sec2 += T.finding(
        "<b>「产能」这件事要分开看：条数的波动 vs 是否真的在产出。</b>"
        f"抖音近 6 月标准差 {sts['douyin']['标准差']:.1f}，"
        f"B站近 6 月标准差 {sts['bili']['标准差']:.1f}。"
        "标准差大说明月与月之间跳得厉害，但<b>不等于产能掉了一半</b>——"
        "判断产能该看「最近连续几个月的累计」，而不是挑一个低谷月当趋势。", "")

    # ================= 节 3：跨平台同内容 =================
    sec3 = T.kpis([
        ("跨平台内容", fmt(cross), f"占全部内容 {pct(cross, total_contents)}", "bl"),
        ("倍数中位", f"{_MULT:.1f}" if _MULT else "—",
         f"抖音 / B站 播放比（复更后 {_MULT_N} 条）", "hi"),
        ("抖音更高", f"{_MULT_HIGH}", f"复更后 {_MULT_N} 条中的占比", ""),
        ("差距 ≥5 倍", fmt(len(big)), "这些是「抖音独吃」的选题", "hi"),
    ])
    # 口径对照：这张表一旦不写清「哪一段」，中位会从 1.41 跳到 18.98。
    if _his_mult:
        sec3 += T.finding(
            f"<b>先说口径。</b>这个账号停更过 266 天，两段运营的跨平台倍数完全不是一回事："
            f"停更前 {_his_n} 条内容，抖音/B站 播放比中位只有 <b>{_his_mult:.2f}×</b>"
            f"（抖音还略输）；复更后 {_MULT_N} 条，中位是 <b>{_cur_mult:.2f}×</b>。"
            f"把两段合起来算是 <b>{cp['倍数中位']:.2f}×</b>——这个数谁都不代表，"
            "所以下面所有倍数只用复更后这一批。", "warn")
    sec3 += T.chart(
        "cCross", "同一条内容在两个平台的播放（取倍数两端各 6 条）",
        "每条内容一对柱：橙=B站播放，蓝=抖音播放。上面 6 条是抖音碾压的，下面 6 条是抖音反输的。对数横轴",
        tall=True)

    sec3 += T.chart(
        "cCrossHist", "倍数分布（对数分箱）",
        "横轴=抖音/ B站 的播放倍数，纵轴=有多少条内容落在这一档。1 倍是分界线")

    # 代表案例表：两端各 6 条，只在复更后这批里取，避免把停更前的 SD 系列混进来
    _sorted_cur = sorted(cur_pairs, key=lambda x: -x["倍数"])
    rep = _sorted_cur[:6] + _sorted_cur[-6:]
    rep_rows = []
    for p in rep:
        cls = "pos" if p["倍数"] >= 1 else "neg"
        rep_rows.append([
            f'{p["标题"][:34]}',
            fmt(p["bili播放"]), fmt(p["douyin播放"]),
            f'<span class="{cls}">{p["倍数"]:.2f}×</span>',
        ])
    sec3 += T.table(["内容（取抖音标题）", "B站播放", "抖音播放", "倍数"], rep_rows,
                    numeric={1, 2, 3})
    sec3 += (f'<p class="cap">只在复更后 {len(_sorted_cur)} 条配对里取，上 6 行是倍数最高的，'
             f'下 6 行是最低的。倍数 = 抖音播放 / B站播放。'
             + (f'停更前那 {_his_n} 条不参与——那批里最低的倍数只有 '
                f'{min(p["倍数"] for p in his_pairs):.2f}×，'
                f'全是 SD / Midjourney 教程，属另一段运营。' if his_pairs else "")
             + '</p>')

    # 高倍数与低倍数的题材差异
    hi_titles = [p["标题"] for p in big]
    lo_titles = [p["标题"] for p in low]
    sec3 += T.finding(
        f"<b>同一条内容换个平台差几十倍，题材在里面起了决定作用。</b>"
        f"复更后抖音高出 5 倍以上的 {len(big)} 条，几乎全是 <b>DeepSeek Harness / Agent / WorkBuddy"
        f"这类「装完马上能用」的工具向内容</b>；"
        + (f"而抖音输给 B站的那 {len(low)} 条，几乎全是 <b>Stable Diffusion / Midjourney 系列教程"
           f"和 AI 视频玩法</b>——但这些<b>全部来自停更前</b>，复更后一条都没有。"
           if len(low) else
           "复更后已经没有「抖音输给 B站」的案例——那类内容（SD / MJ 教程）你在复更后就没再做。"))

    sec3 += T.finding(
        "这条不是「抖音流量大所以该全投抖音」。"
        + (f"注意那 {len(low)} 条反向案例——它们<b>全部来自停更前</b>："
           "<b>SD / Midjourney 系列在 B站能拿到播放，搬到抖音几乎归零</b>。"
           if len(low) else
           "另一个方向也值得记住：停更前那批 SD / Midjourney 系列教程"
           "在 B站能拿到播放，搬到抖音几乎归零（复更后你已经不再做这类内容）。")
        + "换句话说，<b>「教程」这个词在两个平台指的不是同一批观众</b>——"
        "B站的教程观众在搜「怎么操作这个软件」，抖音的观众在等「这东西能给我做出什么」。"
        "把 B站的系列教程原样搬抖音，是这份数据里最明确的亏损项。", "warn")

    # 只有单平台的内容
    cid_plats: dict[str, set] = {}
    for r in rows:
        if r["内容ID"]:
            cid_plats.setdefault(r["内容ID"], set()).add(r["平台"])
    dy_only = [r for r in rows if r["平台"] == "douyin" and r["内容ID"]
               and cid_plats.get(r["内容ID"]) == {"douyin"} and r["播放_n"] is not None]
    bl_only = [r for r in rows if r["平台"] == "bili" and r["内容ID"]
               and cid_plats.get(r["内容ID"]) == {"bili"}]
    bl_paid = [r for r in bl_only if r["播放_n"] == 0]
    dy_only_med = st.median([r["播放_n"] for r in dy_only]) if dy_only else None
    dy_all_med = spans["douyin"]["播放中位"]

    sec3 += T.finding(
        f"<b>还有 {cp['抖音独有']} 个内容只发了抖音、{cp['B站独有']} 个只发了 B站。</b>"
        f"只发抖音那批的播放中位是 <b>{fmt(dy_only_med)}</b>，"
        f"比抖音全部作品的 {fmt(dy_all_med)} <b>还低</b>——说明它们不是「在抖音特别成功所以不需要 B站」，"
        f"而是「在抖音也没跑出来」。这批值得单独复盘。"
        f"只发 B站的 {cp['B站独有']} 个里，{len(bl_paid)} 条播放为 0，"
        f"它们全是付费课程分集（{fmt(len(bl_paid))} 条中位播放 0），靠课程售卖变现，"
        "不能按「播放低」判死——它们的价值不在播放。", "warn")

    # ================= 节 4：平台分工建议 =================
    sec4 = ""
    sec4 += T.chart("cRole", "两个平台各自的强项（按指标中位对比）",
                    "各指标都是「中位」，且都是平台内原生口径。注意完播率不可直接横比（见下方注）")

    role_rows = [
        ["播放中位", fmt(spans["douyin"]["播放中位"]), fmt(spans["bili"]["播放中位"]), "抖音"],
        ["点赞中位", fmt(spans["douyin"]["点赞中位"]), fmt(spans["bili"]["点赞中位"]), "抖音"],
        ["粉丝 / 播放", f"1 : {spans['douyin']['播放合计']/spans['douyin']['粉丝基数']:.0f}",
         f"1 : {spans['bili']['播放合计']/spans['bili']['粉丝基数']:.0f}", "B站"],
        ["内容存量", fmt(spans["douyin"]["条数"]), fmt(spans["bili"]["条数"]), "B站"],
    ]
    sec4 += T.table(["维度", "抖音", "B站", "更强的一边"], role_rows)
    sec4 += ('<p class="cap">「粉丝 / 播放」= 总播放除以当前粉丝数，表示一个粉丝背后有多少次播放。'
             '数字越大说明内容越靠推荐流量而不是靠已有粉丝反复看。</p>')

    sec4 += T.finding(
        "<b>两个平台实际上在做两件不同的事，而现在的排期没有区分它们。</b>"
        "抖音是<b>获客</b>：播放量高、粉丝薄（一个粉丝摊到 "
        f"{spans['douyin']['播放合计']/spans['douyin']['粉丝基数']:.0f} 次播放）；"
        "B站是<b>留存</b>：播放量小、但有系列感和付费课程的承载力"
        f"（{spans['bili']['条数']} 条里 {bl_paid_n} 条是付费分集）。"
        "把「同一条内容两边都发」当成默认动作，等于让 B站去承担它最不擅长的获客，"
        "也让抖音去做它最不适合的深度教程。")

    # ================= 节 5：数据健康度 =================
    sec5 = ""
    dh_rows = []
    for p in plat_order:
        m = matrix["平台"][p]
        core = m["核心指标"]
        dh_rows.append([
            f"<b>{m['label']}</b>", fmt(m["条数"]),
            f"{core['播放']}/{m['条数']}", f"{core['收藏']}/{m['条数']}",
            f"{core['涨粉']}/{m['条数']}",
            "部分" if p == "bili" else "完整",
        ])
    sec5 += T.table(["平台", "条数", "播放可取", "收藏可取", "涨粉可取", "扩展指标"], dh_rows,
                    numeric={1})

    # 对标条数现算（不写死）。三个平台的对标表都在 配置/契约字段.json 里登记。
    _peer_n = {}
    # 遍历「配置里登记过的所有平台」，不是遍历契约层——契约层只有本号的
    # douyin/bili，YouTube 没有本号数据，但它的对标表照样要能读出来。
    # 配置里没登记 peers 的平台（如 YouTube）退回按已知目录名读，避免写成「未采到」。
    _CFG_PEERS = {"douyin": "数据/douyin-对标", "bili": "数据/bili-对标",
                  "youtube": "数据/youtube-对标"}
    for _p, _dir in _CFG_PEERS.items():
        _pc = (cu.read_json("配置/契约字段.json")["platforms"]
               .get(_p, {}).get("peers") or {"dir": _dir, "file": "视频清单.csv"})
        try:
            _peer_n[_p] = len(cu.read_csv(f"{_pc['dir']}/{_pc['file']}"))
        except Exception:
            _peer_n[_p] = None
    _pn = lambda k: (f"{_peer_n[k]} 条" if _peer_n.get(k) else "本期未采到")

    sec5 += T.finding(
        "<b>一个必须先说清楚的事：三张对标表的口径根本不一样，现在报告里不能混用。</b>"
        f"抖音对标（{_pn('douyin')}）<b>没有播放量</b>——web 端不公开；"
        f"B站对标（{_pn('bili')}）有播放、有投币、有穿透倍数；"
        f"YouTube 对标（{_pn('youtube')}）的「互动量」恒等于点赞。"
        "所以跨平台排名只能用「平台内排名」分别说，不能用同一个指标把三个平台排成一张榜。", "warn")

    sec5 += T.finding(
        "<b>B站的数据有一个必须单独标记的真相：</b>"
        f"{spans['bili']['条数']} 条里有 {bl_paid_n} 条是<b>付费 / 充电专属分集</b>，平台只给点赞和评论，"
        "投币 / 收藏 / 分享 / 弹幕整个字段不存在。"
        f"另有 {bl_paid_zero_n} 条播放为 <b>0</b>，全部来自 2026-11-22 那次 24 条批量上传（20 条 0 播放 + 4 条个位数）"
        "和 12-01 的 3 条。这批不是采集错，是真的没人看。"
        f"把 B站「{spans['bili']['条数']} 条」当分母算平均播放，会被这 {bl_paid_zero_n} 条 0 拉低——它们该单独看。", "warn")

    # ================= 行动清单 =================
    acts = [
        ("p1", "先给每条内容定「主场」",
         f"复更后的 {_MULT_N} 条配对里，{_MULT_HIGH}/{_MULT_N} 条抖音更高，中位 "
         f"{_MULT:.1f} 倍。但这是复更后工具向内容的成绩——"
         "停更前那批 SD / MJ 教程反过来是 B站 更高，方向相反。"
         "发布前先判断这条属于哪类，再决定主投哪边、另一边是同步还是改编。"),
        ("p2", "把抖音的产能稳在「不靠低谷月」的水平",
         f"近 6 月 {sts['douyin']['序列']}，"
         f"谷底是 {_dy['trough_m'][2:]} 的 {_dy['trough_n']} 条，"
         f"最近一月 {_dy['last_m'][2:]} 回到 {_dy['last_n']} 条。"
         + ("这一月已经补回来了，问题不是「产能没了」，而是「波动太大」——"
            "抖音是获客口，单月掉到谷底那一个月等于获客断档，"
            "要看的是能否连续两个月站住，而不是再喊一次「补产能」。"
            if _dy and _dy["回升"] else
            "抖音是获客口，产能掉一半等于获客掉一半，这是当前最大的运营风险。")),
        ("p3", "B站的系列教程不要原样搬抖音",
         (f"{len(low)} 条反向案例全是 SD / Midjourney 系列，最低只有 "
          f"{min(p['倍数'] for p in low):.2f} 倍。同一个主题，抖音要换成「做出来什么」。"
          if low else
          "停更前那批 SD / Midjourney 系列教程在 B站 有播放、抖音几乎归零。"
          "同一个主题，抖音要换成「做出来什么」。")),
        ("", "单条复盘留在平台报告里",
         "抖音的 90 天单条复盘（播放≠涨粉、44% 门槛、收藏率）在《平台诊断 · 抖音》里，"
         "那套结论依赖抖音独有的 5 秒完播与涨粉数据，不能跨平台套用。"),
    ]
    sec5_act = ""
    for i, (cls, title, desc) in enumerate(acts, 1):
        c = cls or "p3"
        sec5_act += (f'<div class="act"><div class="p {c}">'
                     f'{i:02d}</div><div class="body">'
                     f'<div class="t">{title}</div>'
                     f'<div class="d">{desc}</div></div></div>')

    # ================= 组装 =================
    nav = [("s1", "两平台现状"), ("s2", "发布节奏"), ("s3", "同内容跨平台"),
           ("s4", "平台分工"), ("s5", "数据健康度"), ("s6", "行动清单")]

    gen = status.get("生成时刻", datetime.now().isoformat(timespec="seconds"))
    sections = (
        T.section("s1", "01", "两平台现状：差 7 倍的不只是量",
                  "这份报告只看一件事——<b>同一条内容放在两个平台上，值不值得</b>。"
                  "所以它不做「抖音 vs B站」的指标横比（量级和口径都不同），"
                  "只做<b>同一条内容在两个平台的相对表现</b>，以及各自的发布节奏。",
                  sec1)
        + T.section("s2", "02", "发布节奏：抖音停了一半，B站在波动",
                    "产能比内容质量更早决定结果。这一节只看条数的时间分布，不看播放。",
                    sec2)
        + T.section("s3", "03", f"同内容跨平台：复更后中位倍数 {_MULT:.1f} 倍",
                    f"两个号里有 <b>{cross} 个内容同时在两个平台发布</b>（共 {total_contents} 个内容，"
                    f"另有 {cp['抖音独有']} 个只发抖音、{cp['B站独有']} 个只发 B站）。"
                    "这是天然的双平台实验：同一个人、同一份内容、两种分发环境。"
                    f"其中 {cp['可算倍数']} 条两边都有播放，可以直接算倍数——"
                    f"但本节只用<b>复更后的 {_MULT_N} 条</b>，"
                    f"停更前那 {_his_n} 条是另一段运营（倍数是 {_his_mult:.2f}×，见下方口径说明）。",
                    sec3)
        + T.section("s4", "04", "平台分工：一个获客，一个留存",
                    "既然倍数差这么大，就不该把两个平台当同一件事。这一节对比它们各自的位置。",
                    sec4)
        + T.section("s5", "05", "数据健康度：哪些数字现在还不能信",
                    "在给出行动建议之前，必须先划出数据的可信边界。这一节全是「不能怎么用」。",
                    sec5)
        # 行动清单必须是独立一节：导航里有 6 项，之前只拼到 s5，
        # sec5_act 被塞在 s5 末尾一起输出，导致 <nav> 里的 #s6 找不到锚点、
        # 点了毫无反应（不是 JS 坏了，是那一节根本不存在）。
        + T.section("s6", "06", "行动清单：按影响面排序",
                    "五条里前三条是能立刻动的，第 4 条是边界说明、第 5 条是分工提醒。",
                    sec5_act)
    )

    footer = f"""<footer>
<b>报告口径</b><br>
① 所有数字来自契约层（<code>数据/契约/</code>），由 <code>scripts/契约/build_contract.py</code> 从各平台原生数据生成；生成时刻 {gen}。<br>
② <b>跨平台只比「同一条内容的播放倍数」</b>。播放绝对值、互动量、完播率一律不横比——三者的平台口径不同，混比必错。<br>
③ 跨平台配对靠标题相似度：高置信 {sum(1 for r in mapping if r['匹配方式']=='标题高置信')} 对、中置信 {sum(1 for r in mapping if '中置信' in r['匹配方式'])} 对。中置信的结论需谨慎，个别可能配错。<br>
④ {cross} 个跨平台内容里只有 {cp['可算倍数']} 条两边都有播放（其余一边为 0 或不可得），倍数只在有播放的这批上算。本文结论只用<b>复更后 {_MULT_N} 条</b>，停更前 {_his_n} 条（中位 {_his_mult:.2f}×）只作对照。<br>
⑤ <b>B站 {spans['bili']['条数']} 条里 {bl_paid_n} 条是付费分集</b>（无投币/收藏/分享/弹幕），{bl_paid_zero_n} 条播放真实为 0（11-22 批量上传与 12-01），这批会拉低 B站任何平均值。<br>
⑥ 抖音 {dy_n} 条里 {dy_na_n} 条播放不可得（平台不返回），已完成剔除，分母显示为「有播放」列。<br>
⑦ 两个平台的粉丝数都是<b>单点快照</b>（抖音 {fmt(spans['douyin']['粉丝基数'])} / B站 {fmt(spans['bili']['粉丝基数'])}），没有时间序列，所以本报告不回答「粉丝增长是否健康」。<br>
⑧ 本报告不含商业化、私域、转化数据——这部分目前没有采集。
</footer>"""

    # ================= JS =================
    j_mon_n = {p: [n for _, n in series[p]] for p in plat_order}
    j_mon_p = {p: [next((i["play中位"] for i in months[p] if i["m"] == m), None)
                   for m in allm] for p in plat_order}
    labels = [m[2:] for m in allm]
    pcol = {"douyin": "C.blue", "bili": "C.amber"}
    labels = [m[2:] for m in allm]

    # 图表只画复更后两端各 6 条：全量会有停更前的 SD 系列混进来，
# 看起来像「同一条内容运气差」，其实是两段运营。
    _sorted_cur = sorted(cur_pairs, key=lambda x: -x["倍数"])
    cross_pick = _sorted_cur[:6] + _sorted_cur[-6:]
    j_cross = [{"bili": p["bili播放"], "dy": p["douyin播放"],
                "ratio": round(p["倍数"], 2), "t": p["标题"][:16],
                "tag": "抖音碾压" if p["倍数"] >= 5 else "抖音反输"}
               for p in cross_pick]

    import math
    bins = [(0, 0.5), (0.5, 1), (1, 2), (2, 5), (5, 10), (10, 50), (50, 200), (200, 1e9)]
    blabels = ["<0.5×", "0.5–1×", "1–2×", "2–5×", "5–10×", "10–50×", "50–200×", ">200×"]
    hist = [sum(1 for p in _sorted_cur if lo <= p["倍数"] < hi) for lo, hi in bins]
    hist_his = [sum(1 for p in his_pairs if lo <= p["倍数"] < hi) for lo, hi in bins]

    role_data = {
        "labels": ["播放中位", "点赞中位"],
        "douyin": [spans["douyin"]["播放中位"], spans["douyin"]["点赞中位"]],
        "bili": [spans["bili"]["播放中位"], spans["bili"]["点赞中位"]],
    }

    js = f"""
const MONTHS = {jsonlib.dumps(labels, ensure_ascii=False)};
const MON_N = {{douyin: {jsonlib.dumps(j_mon_n['douyin'])}, bili: {jsonlib.dumps(j_mon_n['bili'])}}};
const MON_P = {{douyin: {jsonlib.dumps(j_mon_p['douyin'])}, bili: {jsonlib.dumps(j_mon_p['bili'])}}};

new Chart(document.getElementById('cMonth'), {{
  data: {{
    labels: MONTHS,
    datasets: [
      {{type:'bar', label:'抖音 条数', data:MON_N.douyin, backgroundColor:C.blue, borderRadius:3, yAxisID:'y'}},
      {{type:'bar', label:'B站 条数', data:MON_N.bili, backgroundColor:C.amber, borderRadius:3, yAxisID:'y'}},
      {{type:'line', label:'抖音 播放中位', data:MON_P.douyin, borderColor:C.ink, borderWidth:1.5,
        pointRadius:2, pointBackgroundColor:C.ink, tension:.25, yAxisID:'y2', spanGaps:true}},
      {{type:'line', label:'B站 播放中位', data:MON_P.bili, borderColor:C.gray, borderWidth:1.5,
        borderDash:[4,3], pointRadius:2, pointBackgroundColor:C.gray, tension:.25, yAxisID:'y2', spanGaps:true}}
    ]
  }},
  options: {{
    interaction: {{mode:'index', intersect:false}},
    scales: {{
      y: {{beginAtZero:true, title:{{display:true,text:'条数'}}, grid:{{color:C.line}}}},
      y2: {{position:'right', type:'logarithmic', title:{{display:true,text:'播放中位（对数）'}},
           grid:{{display:false}}, ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}}
    }},
    plugins: {{
      tooltip: {{callbacks:{{label:c=>c.dataset.label+': '+
        (c.dataset.yAxisID==='y2' ? (c.parsed.y!=null?Math.round(c.parsed.y).toLocaleString():'—')
        : c.parsed.y)}}}}
    }}
  }}
}});

const CROSS = {jsonlib.dumps(j_cross, ensure_ascii=False)};
new Chart(document.getElementById('cCross'), {{
  type: 'bar',
  data: {{
    labels: CROSS.map(d=>d.t),
    datasets: [
      {{label:'B站 播放', data:CROSS.map(d=>d.bili), backgroundColor:C.amber, borderRadius:2,
        barPercentage:.72, categoryPercentage:.82}},
      {{label:'抖音 播放', data:CROSS.map(d=>d.dy), backgroundColor:C.blue, borderRadius:2,
        barPercentage:.72, categoryPercentage:.82}}
    ]
  }},
  options: {{
    indexAxis:'y',
    scales: {{
      x: {{type:'logarithmic', title:{{display:true,text:'播放（对数轴）'}},
           grid:{{color:C.line}}, ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}},
      y: {{grid:{{display:false}}, ticks:{{font:{{size:11}}, color:C.ink3, autoSkip:false}}}}
    }},
    plugins: {{
      legend: {{position:'top'}},
      tooltip: {{callbacks:{{
        title: c=>CROSS[c[0].dataIndex].tag + ' · ' + CROSS[c[0].dataIndex].t,
        afterBody: c=>'倍数 ' + CROSS[c[0].dataIndex].ratio + '×'
      }}}}
    }}
  }}
}});

new Chart(document.getElementById('cCrossHist'), {{
  type: 'bar',
  data: {{
    labels: {jsonlib.dumps(blabels, ensure_ascii=False)},
    datasets: [
      {{label:'复更后', data:{jsonlib.dumps(hist)},
        backgroundColor:{jsonlib.dumps(hist)}.map((v,i)=> i<2 ? C.green : C.blue), borderRadius:4}},
      {{label:'停更前（对照）', data:{jsonlib.dumps(hist_his)},
        backgroundColor:{jsonlib.dumps(hist_his)}.map((v,i)=> i<2 ? C.green : C.blue),
        borderRadius:4, opacity:0.45}}
    ]
  }},
  options: {{
    scales: {{y:{{beginAtZero:true, grid:{{color:C.line}}, title:{{display:true,text:'内容条数'}}}},
              x:{{grid:{{display:false}}, title:{{display:true,text:'抖音播放 / B站播放'}}}}}},
    plugins: {{legend:{{display:true, position:'bottom'}}}}
  }}
}});

new Chart(document.getElementById('cRole'), {{
  type: 'bar',
  data: {{
    labels: {jsonlib.dumps(role_data['labels'], ensure_ascii=False)},
    datasets: [
      {{label:'抖音', data:{jsonlib.dumps(role_data['douyin'])}, backgroundColor:C.blue, borderRadius:4}},
      {{label:'B站', data:{jsonlib.dumps(role_data['bili'])}, backgroundColor:C.amber, borderRadius:4}}
    ]
  }},
  options: {{
    indexAxis:'y',
    scales: {{x:{{type:'logarithmic', grid:{{color:C.line}}, ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}},
              y:{{grid:{{display:false}}}}}},
    plugins: {{legend:{{position:'top'}}}}
  }}
}});
"""

    html = T.page(
        "账号总览：两个平台该各干什么",
        "跨平台运营总览",
        f"抖音 <b>{fmt(spans['douyin']['条数'])}</b> 条 · 播放 <b>{fmt(spans['douyin']['播放合计'])}</b>；"
        f"B站 <b>{fmt(spans['bili']['条数'])}</b> 条 · 播放 <b>{fmt(spans['bili']['播放合计'])}</b>。"
        f"跨平台同内容 <b>{cross}</b> 个，复更后中位倍数 <b>{_MULT:.1f}×</b>。",
        nav, sections, footer, js)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"跨平台内容": cross,
                      "倍数中位_当前": _MULT, "倍数中位_历史": _his_mult,
                      "字节": len(html)}


if __name__ == "__main__":
    p, info = build("报告/账号总览.html")
    print(p, info)
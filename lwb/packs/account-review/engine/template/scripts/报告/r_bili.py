"""平台诊断 · B站。

这份报告的存在本身就是上一轮评估的结论之一：账号有 8 千粉、270 条作品在 B站，
原报告却只分析抖音，把 B站当对照数据。这一份补上。

B站 与抖音 的口径差异（决定了这份报告能说什么、不能说什么）：
  ✔ 有播放量、有投币、有收藏、有穿透倍数      -> 可以做「内容穿透力」分析
  ✔ 有 L1 详情（58 条）：游客/粉丝播放占比、3 秒跳出、留存曲线 -> 可以做观众结构
  ✘ 没有 5 秒完播（只有整体完播率）          -> 不能套用抖音的 44% 门槛
  ✘ 没有「净涨粉」，只有 涨粉 列             -> 涨粉率口径略有不同，标注

最关键的事实：约 270 条里 70 条是付费/充电专属分集，22 条播放真实为 0。
（具体数字随采集变化，正文一律现算，不写死。）
这两批必须分开看，否则任何平均值都是假的。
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
import r_receipts

PLAT = "bili"


def fmt(v, nd=0):
    if v is None:
        return "—"
    return f"{v:,.{nd}f}"


def build(out_path: str):
    rows = D.load_unified()
    matrix = D.load_matrix()
    ext = D.load_ext()
    peers_cfg = cu.read_json("配置/契约字段.json")["platforms"][PLAT].get("peers", {})
    peers = D.load_peers(PLAT, peers_cfg)
    l1 = cu.read_csv("数据/bili/详情/详情.csv")

    pub = [r for r in rows if r["平台"] == PLAT and r["已发布"] == "是"]
    span = D.platform_span(rows, PLAT)
    mon = D.monthly(rows, PLAT, 14)

    # 三批分开：正常作品 / 付费分集 / 真实 0 播放
    def is_paid(r):
        e = ext.get((PLAT, r["平台作品ID"]), {})
        return e.get("互动量", "") == "" and r["指标完整"] == "缺互动明细"

    # 付费分集与 0 播放不是并列关系，是包含关系：
    # 71 条付费分集里，23 条播放为 0（同一批，全部来自两次批量上传）。
    # 第一版把两者当成互斥的三类，导致「真实 0 播放」算出来是 0 条。
    paid = [r for r in pub if is_paid(r)]
    normal = [r for r in pub if not is_paid(r)]
    paid_zero = [r for r in paid if r["播放_n"] == 0]
    paid_ok = [r for r in paid if r["播放_n"] not in (None, 0)]
    paid_na = [r for r in paid if r["播放_n"] is None]
    zero = paid_zero

    def l1f(r, k):
        """L1 里的数值列取值。空串/非数字一律返回 None，不让它混进中位数。"""
        v = r.get(k)
        if v is None or str(v).strip() == "":
            return None
        try:
            return float(v)
        except ValueError:
            return None

    def l1_med(k, nd=1):
        vals = [x for x in (l1f(r, k) for r in l1) if x is not None]
        return (st.median(vals) if vals else None), len(vals)

    n_play = [r["播放_n"] for r in normal]
    p_play = [r["播放_n"] for r in paid_ok]

    # 阶段分区。两平台同一天停更、同一天复更（2025-05-16 → 2026-02-06），
    # 中间正好跨过账号从「SD/Midjourney 教程连载」转到「Agent / 编程」的分界。
    # 对 B站 的影响比抖音更大：停更前 83 条播放中位 2,232，复更后 185 条只有 169，
    # 差 13 倍。全量中位 366 落在这两个数之间，谁都不代表——
    # 拿它当「B站现在什么水平」，会把「以前 2 千、现在 1 百多」读成「一直 3 百多」。
    cur_pub = D.current_only(pub)
    hist_pub = [r for r in pub if D.phase_of(r["发布时刻"]) == "history"]
    bcomp = D.phase_compare(pub)

    def _med(rs):
        v = [r["播放_n"] for r in rs if r["播放_n"] is not None]
        return st.median(v) if v else None

    # 投币率（B站原生强指标）
    coin_rate, fav_rate = [], []
    for r in pub:
        e = ext.get((PLAT, r["平台作品ID"]), {})
        try:
            coin = float(e.get("投币"))
        except (TypeError, ValueError):
            coin = None
        if coin is not None and r["播放_n"]:
            coin_rate.append(coin / r["播放_n"] * 100)
        if r["收藏率%_n"] is not None:
            fav_rate.append(r["收藏率%_n"])

    # ============ 节 1 ============
    # KPI 只给「复更后」的数，全量只在下面的阶段表里出现。
    # 旧版这里写的是正常作品中位（全量口径），会被停更前那批高播放拉高，
    # 与后面「复更后 169」自相矛盾。
    _cur_med = _med(cur_pub)
    _his_med = _med(hist_pub)
    sec1 = T.kpis([
        ("作品总数", fmt(span["条数"]), f"公开作品 {len(normal)} · 付费分集 {len(paid)}", "lo"),
        ("复更后播放中位", fmt(_cur_med),
         f"基于复更后 {len(cur_pub)} 条（全量 {len(pub)} 条）", "hi"),
        ("投币率中位", fmt(st.median(coin_rate) if coin_rate else None, 2),
         "B站独有指标", "bl"),
        ("收藏率中位", fmt(st.median(fav_rate) if fav_rate else None, 2),
         "抖音同口径是 0.86%", "hi"),
    ])
    # 阶段对照表：这张表是这份报告里最该先看的一屏。
    _ph_rows = [
        ["<b>停更前</b>", bcomp["history"]["起"], bcomp["history"]["止"],
         fmt(bcomp["history"]["条数"]), fmt(bcomp["history"]["有播放"]),
         fmt(bcomp["history"]["播放中位"]), "SD / Midjourney 教程连载"],
        ["<b>复更后</b>", bcomp["current"]["起"], bcomp["current"]["止"],
         fmt(bcomp["current"]["条数"]), fmt(bcomp["current"]["有播放"]),
         fmt(bcomp["current"]["播放中位"]), "Agent / 编程 / Harness"],
        ["<b>全量（参考）</b>", "", "", fmt(len(pub)),
         fmt(sum(1 for r in pub if r["播放_n"] is not None)),
         fmt(_med(pub)), "两段混算，不代表任何一段"],
    ]
    sec1 += T.table(["运营阶段", "起", "止", "条数", "有播放", "播放中位", "内容方向"],
                    _ph_rows, numeric={3, 4, 5})
    if bcomp["history"]["条数"] and bcomp["停更天数"]:
        sec1 += (f'<p class="cap">两平台同一天停更、同一天复更（{bcomp["history"]["止"]} → '
                 f'{bcomp["current"]["起"]}，停更 {bcomp["停更天数"]} 天）。'
                 '这不是平台问题，是账号层面的整段中断，所以两段必须分开算。</p>')
    else:
        sec1 += ('<p class="cap">配置/运营阶段.json 没有设置停更区间（或没有停更前作品）：'
                 f'本期全部 {len(pub)} 条按当前阶段统计，不做停更前/后对照，也不套用历史报告的停更结论。</p>')
    if _cur_med and _his_med:
        sec1 += T.finding(
            f"<b>读这份报告前必须先接受一件事：B站的播放水平掉了 {_his_med / _cur_med:.1f} 倍。</b>"
            f"停更前 {len([r for r in hist_pub if r['播放_n'] is not None])} 条播放中位 "
            f"{fmt(_his_med)}，复更后 {len([r for r in cur_pub if r['播放_n'] is not None])} 条只有 "
            f"{fmt(_cur_med)}。全量中位 {fmt(_med(pub))} 是这两段混出来的平均数，"
            "拿它说「B站现在什么水平」会得出一个两段都不成立的数。", "warn")

    sec1 += T.chart("cBiliMix", f"{len(pub)} 条作品的构成：公开 {len(normal)} + 付费 {len(paid)}",
                    f"付费分集 {len(paid)} 条中，{len(paid_ok)} 条有播放、"
                    f"{len(paid_zero)} 条播放为 0、{len(paid_na)} 条播放不可得。"
                    "0 播放不是采错，是充电专属内容不对外曝光")
    sec1 += T.chart("cBiliMonth", "月度发布条数",
                    ("柱高包含批量上传的付费分集，不代表日常产能" if paid
                     else "本期没有标记为付费分集的作品，柱子即已发布公开作品条数"))

    # 这张表里的「公开作品」必须拆阶段。全量 197 条中位 739，
# 而复更后是 169——同一屏上 KPI 写 169、表里写 739，读者没法判断哪个是现在。
    _cur_normal = [r for r in cur_pub if not is_paid(r)]
    _his_normal = [r for r in hist_pub if not is_paid(r)]
    mix_rows = [
        ["<b>公开作品 · 复更后</b>", fmt(len(_cur_normal)), fmt(_med(_cur_normal)),
         "有完整互动（赞/币/藏/享/评/弹）", "计入"],
        ["<b>公开作品 · 停更前</b>", fmt(len(_his_normal)), fmt(_med(_his_normal)),
         "SD / Midjourney 教程连载期", "仅对照"],
    ]
    if paid:
        mix_rows += [
            ["<b>付费分集 · 有播放</b>", fmt(len(paid_ok)),
             fmt(st.median([r["播放_n"] for r in paid_ok]) if paid_ok else None),
             "只有赞与评，无投币/收藏/分享/弹幕", "不计入互动均值"],
            ["<b>付费分集 · 0 播放</b>", fmt(len(paid_zero)), "0",
             "单独看", "单独看"],
            ["<b>付费分集 · 播放不可得</b>", fmt(len(paid_na)), "—",
             "平台不返回播放（已标 播放不可得=是）", "不计入"],
        ]
    else:
        mix_rows.append(["<b>付费分集</b>", "0", "—", "本期没有标记为缺互动明细的付费分集", "—"])
    sec1 += T.table(["状态", "条数", "播放中位", "说明", "是否计入均值"], mix_rows,
                    numeric={1, 2})
    if paid:
        sec1 += (f'<p class="cap">「付费分集」= 来源为「仅数据中心」的 {len(paid)} 条，'
                 '是充电专属/付费课程分集，平台只在数据中心给统计、不对外公开播放页。'
                 f'这 {len(paid)} 条里有 {len(paid_zero)} 条播放确实为 0'
                 '（有完整互动字段、互动也全为 0，判为真 0 不是缺值）。'
                 f'各项相加 = {len(pub)}。</p>')
        sec1 += T.finding(
            f"<b>B站最容易被误读的一件事：{len(paid)} 条付费分集里有 {len(paid_zero)} 条播放是 0，"
            f"但另外 {len(paid_ok)} 条播放中位是 "
            f"{fmt(st.median([r['播放_n'] for r in paid_ok]) if paid_ok else None)}。</b>"
            f"如果把这 {len(paid)} 条一锅端，会说「B站一半内容没人看」；"
            "实际是<b>付费内容的曝光机制和公开内容完全不同</b>——"
            "它们靠课程页/充电页进入，不走推荐。"
            "B站有付费课程容量、抖音没有，这是两个平台最本质的差异，"
            "也是不该用同一套播放指标考核它们的原因。", "warn")
        if paid_zero:
            sec1 += T.finding(
                f"<b>{len(paid_zero)} 条 0 播放集中在批量上传：</b>"
                "同一时段的连续上传，平台不会逐条给曝光入口——"
                "这不是内容问题，是<b>发布方式问题</b>。付费分集也该按课程节奏分批放，"
                "否则连「学员能刷到」这个最低要求都不成立。", "bad")
    else:
        sec1 += ('<p class="cap">本期没有来源为「仅数据中心」/「缺互动明细」的付费分集：'
                 f'{len(pub)} 条已发布都按公开作品统计（各项相加 = {len(pub)}）。'
                 '不套用历史报告里「付费分集拉低平均播放」的结论。</p>')
        sec1 += T.finding(
            f"<b>本期 B站 没有付费 / 充电专属分集（缺互动明细）。</b> "
            f"{len(pub)} 条已发布里 {len(paid)} 条付费分集，{len(paid_zero)} 条 0 播放；"
            "历史报告关于「批量上传 0 播放」「付费内容曝光机制不同」的结论不套用本期。", "")

    # ============ 节 2：B站自己的强项 ============
    # 占比类指标必须按播放量分层看。
    # 实测：播放 <10 的 28 条里 26 条游客占比是 0（百分之零点几被取整成 0），
    # 播放 >=1000 的 9 条游客占比中位 98.2%。
    # 也就是说「游客占比中位 47.7%」这个数是被小样本作品拖出来的假象，
    # 直接用它下结论会完全说反。必须先分层。
    def band(p):
        if p is None:
            return None
        if p < 10:
            return "<10"
        if p < 100:
            return "10–100"
        if p < 1000:
            return "100–1000"
        return "≥1000"

    bands = {}
    for r in l1:
        p = l1f(r, "播放")
        k = band(p)
        if k is None:
            continue
        bands.setdefault(k, []).append({
            "guest": l1f(r, "游客播放占比%"),
            "fan": l1f(r, "粉丝播放占比%"),
            "play": p,
        })
    order = ["<10", "10–100", "100–1000", "≥1000"]
    band_stat = {}
    for k in order:
        v = bands.get(k, [])
        gs = [x["guest"] for x in v if x["guest"] is not None]
        fs = [x["fan"] for x in v if x["fan"] is not None]
        band_stat[k] = {
            "n": len(v),
            "guest": st.median(gs) if gs else None,
            "fan": st.median(fs) if fs else None,
        }
    big = band_stat["≥1000"]
    _bands_used = [k for k in order if band_stat[k]["n"]]
    _top_band = _bands_used[-1] if _bands_used else None
    _all_guest = [x["guest"] for k in order for x in bands.get(k, []) if x["guest"] is not None]
    m_bounce, n_bounce = l1_med("3秒跳出率%")
    m_comp, n_comp = l1_med("完播率%")

    sec2 = T.kpis([
        ("播放 ≥1000 的游客占比", f"{fmt(big['guest'], 1)}",
         f"这 {big['n']} 条才可信" if big["n"] else "本期没有播放 ≥1000 的 L1 作品", "hi"),
        ("播放 ≥1000 的粉丝占比", f"{fmt(big['fan'], 1)}",
         "粉丝几乎不贡献播放" if big["fan"] is not None else "无样本，不可得", "hi"),
        ("3 秒跳出率", f"{fmt(m_bounce, 1)}", f"{n_bounce} 条有值", "bl"),
        ("整体完播率", f"{fmt(m_comp, 1)}", "抖音同口径 3.15%", ""),
    ])
    sec2 += T.chart("cBiliAud", "游客播放占比：按播放量分层看",
                    "横轴=播放量档位，柱=该档位内「游客播放占比」的中位。"
                    "占比随播放量单调上升——播放越少，占比越不可信")
    sec2 += T.chart("cBiliCoin", "投币率 vs 收藏率（正常作品）",
                    "投币是 B站独有的强意愿指标——比点赞需要更多动作，比收藏更「付费感」")

    if _all_guest:
        _small = band_stat["<10"]
        _mix_line = (f"把 {len(l1)} 条 L1 详情混在一起算，游客播放占比中位是 "
                     f"<b>{fmt(st.median(_all_guest), 1)}%</b>（n={len(_all_guest)}）。")
        if _small["n"]:
            _mix_line += (f"但播放不到 10 次的 {_small['n']} 条作品里，游客占比中位是 "
                          f"{fmt(_small['guest'], 1)}——不是真的没人看，是<b>百分之零点几被取整成了 0</b>。")
        else:
            _mix_line += "本期 L1 详情里没有播放不到 10 次的作品，不存在小播放量取整成 0 的坑。"
        if big["n"]:
            _mix_line += (f"播放 ≥1000 的 {big['n']} 条才是真实形态：游客占比 "
                          f"{fmt(big['guest'], 1)}%、粉丝占比 {fmt(big['fan'], 1)}%。")
        elif _top_band:
            _mix_line += (f"本期也没有播放 ≥1000 的作品；最高的有效档位是「{_top_band}」"
                          f"（{band_stat[_top_band]['n']} 条，游客占比中位 {fmt(band_stat[_top_band]['guest'], 1)}%），"
                          "只能按实际档位描述，不套用「破千才可信」的旧结论。")
        sec2 += T.finding("<b>先把占比指标按播放量分层看。</b>" + _mix_line,
                          "warn" if (_small["n"] or not big["n"]) else "")
    else:
        sec2 += T.finding(
            f"<b>本期 L1 详情里没有可用的播放量/游客占比数据（{len(l1)} 条详情）。</b> "
            "观众结构类结论暂不可得；不用 0 或空值代替。", "warn")

    if big["n"] and big["fan"] is not None:
        sec2 += T.finding(
            f"<b>结论：B站的 {fmt(span['粉丝基数'])} 粉几乎不看你的新片，播放几乎全靠推荐与搜索。</b>"
            f"播放破千的那 {big['n']} 条里，粉丝只贡献了 {fmt(big['fan'], 1)}%。"
            "对「系列教程」这种本该靠粉丝复访支撑的形态，这是结构性问题——"
            "<b>观众看完一期不会回来找下一期，每一期都在从零开始抢推荐</b>。"
            "抖音是同一个问题（都靠推荐），但抖音的推荐量大到足以掩盖它；"
            "B站推荐量小，问题就裸露在外面。", "warn")
    else:
        sec2 += T.finding(
            f"<b>本期无法判断「粉丝是否贡献播放」：</b> L1 里没有播放 ≥1000 的作品"
            + (f"（最高有效档位「{_top_band}」{band_stat[_top_band]['n']} 条）" if _top_band else "")
            + "，不套用历史报告「粉丝几乎不看新片」的结论；占比中位只按实际档位展示，不做跨档外推。", "warn")

    # 投币率 vs 收藏率 相关性
    pairs = []
    for r in normal:
        e = ext.get((PLAT, r["平台作品ID"]), {})
        try:
            coin = float(e.get("投币"))
        except (TypeError, ValueError):
            continue
        if r["播放_n"] and r["收藏率%_n"] is not None and r["涨粉率%_n"] is not None:
            pairs.append((coin / r["播放_n"] * 100, r["收藏率%_n"], r["涨粉率%_n"]))

    def spearman3(idx_a, idx_b):
        v = pairs
        n = len(v)
        if n < 6:
            return None
        sa = sorted(range(n), key=lambda i: -v[i][idx_a])
        sb = sorted(range(n), key=lambda i: -v[i][idx_b])
        ra = {i: k for k, i in enumerate(sa)}
        rb = {i: k for k, i in enumerate(sb)}
        d2 = sum((ra[i] - rb[i]) ** 2 for i in range(n))
        return round(1 - 6 * d2 / (n * (n * n - 1)), 3)

    r_coin_fav = spearman3(0, 1)
    r_fav_grow = spearman3(1, 2)
    r_coin_grow = spearman3(0, 2)

    _corr_txt = (f"<b>投币率与收藏率的秩相关 {fmt(r_coin_fav, 3)}</b>（n={len(pairs)}），"
                 f"收藏率与涨粉率 <b>{fmt(r_fav_grow, 3)}</b>，投币率与涨粉率 <b>{fmt(r_coin_grow, 3)}</b>。")
    if r_fav_grow is not None and r_fav_grow >= 0.5:
        _corr_txt += ("收藏率与涨粉的强相关在 B站 也成立；"
                      "说明<b>「值得存」这件事可能是跨平台的涨粉机制</b>，但仍只是相关，不是因果。")
    else:
        _corr_txt += "样本不足或相关较弱，不能下「收藏率强相关涨粉」的结论，也不套用抖音那份报告的结论。"
    sec2 += T.finding(_corr_txt)

    # ============ 节 3：对标 ============
    agg = peers["by_author"]
    ranked = [a for a in agg if a["排序值"] is not None]
    # 自己的穿透倍数取什么，要跟对标侧同口径。
    # 对标是「每位博主各取最近 12 条」，所以我也必须取最近的 12 条，
    # 否则是「我的 197 条历史平均」去比「人家的近期水平」，两边不是一个时点。
    #
    # 三个候选口径的实测值（粉丝 8,018）：
    #   全量公开 197 条          中位 739 → 0.092   ← 旧版用的，混了停更前的高播放
    #   复更后公开 114 条        中位 316 → 0.039
    #   复更后正常作品最近 12 条  中位 591 → 0.074   ← 与对标同口径，用这个
    # 注意「最近 12 条」必须剔掉付费分集：12-01 那条批量上传里 3 条 0 播放，
    # 算进去中位会掉到 4、穿透 0.000，直接被排到第 30 位——那不是内容差，是发布方式差。
    _normal_cur = [r for r in cur_pub if not is_paid(r) and r["播放_n"] is not None]
    _normal_cur.sort(key=lambda r: r["发布时刻"])
    _recent_mine = _normal_cur[-12:]
    my_med_play = st.median([r["播放_n"] for r in _recent_mine]) if _recent_mine else None
    my_trans = (my_med_play / span["粉丝基数"]) if (my_med_play and span["粉丝基数"]) else None
    peer_med = st.median([a["排序值"] for a in ranked]) if ranked else None
    rank = None
    if ranked and my_trans is not None:
        rank = sum(1 for a in ranked if (a["排序值"] or 0) > my_trans) + 1

    if ranked:
        sec3 = T.kpis([
            ("对标博主", fmt(len(agg)), f"其中 {len(ranked)} 位有可用排序值", ""),
            ("你的位次", f"{rank}" if rank is not None else "—",
             f"共 {len(ranked)} 位，按穿透倍数" if rank is not None else "自身穿透倍数不可得，不排名", "hi"),
            ("你的穿透倍数", fmt(my_trans, 3),
             f"复更后最近 {len(_recent_mine)} 条中位 {fmt(my_med_play)} / 粉丝", "lo"),
            ("对标中位", fmt(peer_med, 2), "同口径", ""),
        ])
        sec3 += T.chart("cBiliRank", f"{len(ranked)} 位对标博主的穿透倍数（取前 15 + 末 3）",
                        "穿透倍数 = 播放 / 粉丝。用它而不是绝对播放，"
                        "是为了消除「大博主必然播放高」的干扰。"
                        f"你的 {fmt(my_trans, 2)} 与各博主同轴展示", tall=True)
        if rank is not None:
            sec3 += T.finding(
                f"<b>你处在第 {rank} 位（共 {len(ranked)} 位），穿透倍数 {fmt(my_trans, 3)}，"
                f"对标中位是 {fmt(peer_med, 2)}。</b>"
                + (f"对标中位约为你的 {peer_med / my_trans:.1f} 倍。" if my_trans else "")
                + f"这个排位用的是「复更后最近 {len(_recent_mine)} 条的播放中位 / 粉丝」，"
                "和对标侧「各取最近 12 条」同口径，所以它衡量的是"
                "「眼下的片子能穿透多少人」，不是历史最好水平，也不是体量。")
            sec3 += T.finding(
                f"<b>第 {rank}/{len(ranked)} 位说明的是「每一条内容能打出去多远」。</b> "
                f"对标中位 {fmt(peer_med, 2)} 意味着一条普通片子播放约是粉丝数的 {peer_med * 100:.0f}%，"
                f"你是 {my_trans * 100:.1f}%。这是播放 / 粉丝的比值，不是因果；"
                "也不与抖音的互动量排位互相比较（两个口径不可互比）。", "bad")
        else:
            sec3 += T.finding(
                f"<b>本期有 {len(ranked)} 位对标博主，但你自己的穿透倍数不可得（没有可用的播放 / 粉丝）。</b> "
                "不给位次，也不做差距比较。", "warn")

        # 头部博主的投币率
        top = ranked[:6]
        top_rows = []
        for a in top:
            items = [x for x in a["行"] if x.get("投币率%") is not None]
            best = max(items, key=lambda x: x.get("播放") or 0) if items else None
            top_rows.append([
                f"<b>{a['博主']}</b>", a["分类"], fmt(a["排序值"], 2),
                fmt(best.get("播放") if best else None),
                fmt(best.get("投币率%") if best else None, 2),
                f'{best["标题"][:26] if best else ""}',
            ])
        sec3 += T.table(["博主", "分类", "穿透倍数", "最高播放的投放", "投币率%", "该条标题"],
                        top_rows, numeric={2, 3, 4})
        sec3 += ('<p class="cap">投币率 = 投币 / 播放。这是 B站独有的「付费意愿」近似指标，'
                 '抖音无对应物（抖音的收藏更接近「以后要用」，投币更接近「这条值钱」）。'
                 '「最高播放的投放」是该博主 12 条里播放最高那一条，不是中位。</p>')
    else:
        sec3 = T.kpis([
            ("对标博主", "0", "本期没有 B站 对标数据", ""),
            ("你的位次", "—", "无对标样本，不排名", "hi"),
            ("你的穿透倍数", fmt(my_trans, 3),
             f"复更后最近 {len(_recent_mine)} 条中位 {fmt(my_med_play)} / 粉丝"
             if _recent_mine else "没有可用播放 / 粉丝，不可得", "lo"),
            ("对标中位", "—", "无对标样本，不可得", ""),
        ])
        sec3 += T.finding(
            "<b>本期没有 B站 对标数据，无法计算位次与差距。</b> "
            "数据/bili-对标/视频清单.csv 未采集或为空；不填 0、不排名，也不套用历史报告的「对标 30 位」结论。"
            + (f" 你自己的穿透倍数仍可算出：{fmt(my_trans, 3)}（复更后最近 {len(_recent_mine)} 条）。"
               if my_trans is not None else ""), "warn")
        sec3 += T.chart("cBiliRank", "对标博主穿透倍数（本期无对标数据）",
                        "没有对标样本，不绘制排名；空图不代表 0。", tall=True)

    # ============ 行动清单 ============
    acts = []
    if paid_zero:
        acts.append(("p1", "停止批量倒素材",
                     f"{len(paid_zero)} 条 0 播放来自批量上传（同一时段连发多条）。"
                     "付费分集也该分批、按课程节奏发，否则学员在课程页里都刷不到。"))
    else:
        acts.append(("p1", "先看住「发布方式」这条底线",
                     f"本期 B站 {len(pub)} 条已发布、{len(paid)} 条付费分集、无 0 播放异常；"
                     "按课程节奏分批发布即可，不套用历史报告的批量上传结论。"))
    if big["n"] and big["fan"] is not None:
        acts.append(("p2", "把「系列」做成能追的形式",
                     f"播放破千的作品里，粉丝只贡献 {fmt(big['fan'], 1)}% 的播放——"
                     "观众看完不会回来找下一期。合集、置顶、片尾指路、专栏目录，四件套至少做一件。"))
    else:
        acts.append(("p2", "先积累到能看粉丝结构的样本量",
                     f"本期 L1 里没有播放 ≥1000 的作品（最高有效档位「{_top_band or '无'}」"
                     f"{band_stat[_top_band]['n'] if _top_band else 0} 条）；"
                     "在拿到更多高播放样本前，不用占比数字推断「粉丝不看新片」。"))
    if coin_rate:
        acts.append(("p3", "用投币率当质量标尺，不用播放",
                     f"投币率中位 {fmt(st.median(coin_rate), 2)}%。"
                     "B站的投币需要额外动作，能反映「这条值不值」，比播放更不受推荐波动影响。"))
    if r_fav_grow is not None:
        acts.append(("", "涨粉篇先做收藏率",
                     f"收藏率与涨粉率的秩相关为 {fmt(r_fav_grow, 3)}（n={len(pairs)}）；"
                     "相关不代表因果，可操作形式：清单、参数表、可复制的命令与模板。"))
    act_html = ""
    for i, (cls, t, d) in enumerate(acts, 1):
        act_html += (f'<div class="act"><div class="p {cls or "p3"}">{i:02d}</div>'
                     f'<div class="body"><div class="t">{t}</div>'
                     f'<div class="d">{d}</div></div></div>')

    _receipt_view = r_receipts.load()
    _receipt_sec = r_receipts.section(_receipt_view, platform="bili")
    _l1_cov = f"{len(l1) / span['条数'] * 100:.0f}%" if span["条数"] else "—"
    _s2_title = (f"观众结构：{fmt(span['粉丝基数'])} 粉几乎不看你的新片" if big["n"]
                 else "观众结构：按播放档位看（本期没有 ≥1000 播放样本）")
    if band_stat["<10"]["n"]:
        _s2_lead = ("B站有抖音没有的观众结构数据（游客/粉丝播放占比、跳出、留存）。"
                    f"这批只在 {len(l1)} 条作品上有——覆盖率 {len(l1)}/{span['条数']}。"
                    f"其中播放不到 10 次的有 {band_stat['<10']['n']} 条，占比类数字会被取整误差带偏，"
                    "必须按播放量分层看。")
    else:
        _s2_lead = ("B站有抖音没有的观众结构数据（游客/粉丝播放占比、跳出、留存）。"
                    f"这批只在 {len(l1)} 条作品上有——覆盖率 {len(l1)}/{span['条数']}。"
                    f"本期 L1 的播放档位最高是「{_top_band or '无'}」，没有播放 <10 的样本；"
                    "占比仍按实际档位分层看，不跨档外推。")
    _s3_title = (f"位置与差距：{len(ranked)} 位里排第 {rank}" if (ranked and rank is not None)
                 else ("位置与差距：本期没有 B站对标数据" if not ranked
                       else "位置与差距：对标有样本，但自身穿透倍数不可得"))
    _s3_lead = ("B站对标表有播放、有投币，用穿透倍数（播放/粉丝）排序，消除体量差异；"
                "没有对标样本时不给位次、不套用历史结论。")
    nav = [("s1", "账号体检"), ("s2", "观众结构"), ("s3", "位置与差距"), ("s4", "行动清单"), ("s5", "回执反馈")]
    gen = datetime.now().isoformat(timespec="seconds")

    if paid:
        _s1_lead = (f"B站有 {span['条数']} 条已发布作品、{fmt(span['粉丝基数'])} 粉、"
                    f"{fmt(span['播放合计'])} 播放。但这里混着三种完全不同的东西——"
                    f"正常作品 {len(normal)} 条、付费分集 {len(paid)} 条、真实 0 播放 {len(zero)} 条。"
                    "先把它们分开，否则后面每个平均数都是假的。")
    else:
        _s1_lead = (f"B站有 {span['条数']} 条已发布作品、{fmt(span['粉丝基数'])} 粉、"
                    f"{fmt(span['播放合计'])} 播放。本期没有标记为付费分集（缺互动明细）的作品，"
                    "也没有付费分集 0 播放；全部已发布按公开作品统计，不套用历史报告的付费分集结论。")
    sections = (
        T.section("s1", "01", f"账号体检：{len(pub)} 条里有两类不能混着算",
                  _s1_lead, sec1)
        + T.section("s2", "02", _s2_title, _s2_lead, sec2)
        + T.section("s3", "03", _s3_title, _s3_lead, sec3)
        + T.section("s4", "04", "行动清单", "按「影响面 × 确定性」排序。", act_html)
        + T.section("s5", "05", _receipt_sec["title"], _receipt_sec["lead"], _receipt_sec["body"])
    )

    if paid:
        _foot2 = (f"② <b>{len(pub)} 条已发布里 {len(paid)} 条是付费/充电专属分集</b>（来源=仅数据中心）："
                  "平台只给点赞与评论，投币/收藏/分享/弹幕字段不存在。这批不计入互动类均值，「播放中位」单列。<br>")
        _foot3 = (f"③ <b>{len(paid_zero)} 条播放真实为 0</b>：全部属于上述 {len(paid)} 条付费分集"
                  "（不是另一批），有完整互动字段、互动也全为 0，判为真 0 不是缺值。<br>")
    else:
        _foot2 = (f"② 本期 B站 {len(pub)} 条已发布里没有标记为付费/充电专属分集（缺互动明细）的作品；"
                  "统一按公开作品统计，不套用历史报告的付费分集结论。<br>")
        _foot3 = "③ 本期没有付费分集 0 播放；不套用历史报告的批量上传结论。<br>"
    if band_stat["<10"]["n"]:
        _foot5 = (f"⑤ B站 L1 详情只覆盖 {len(l1)}/{span['条数']} 条（{_l1_cov}），观众结构类结论只能作方向参考。"
                  f"<b>占比类指标必须按播放量分层</b>：播放 &lt;10 的 {band_stat['<10']['n']} 条里游客占比被取整成 0，"
                  "直接算中位会得出相反结论。<br>")
    else:
        _foot5 = (f"⑤ B站 L1 详情只覆盖 {len(l1)}/{span['条数']} 条（{_l1_cov}），观众结构类结论只能作方向参考。"
                  "本期没有播放 &lt;10 的 L1 作品，不套用「取整成 0」的旧结论；占比仍按实际播放档位分层看。<br>")
    if r_fav_grow is not None and r_fav_grow >= 0.5:
        _foot7 = (f"⑦ 收藏率与涨粉率的秩相关为 {fmt(r_fav_grow, 3)}（n={len(pairs)}）；"
                  "仍是相关关系，不能直接推断因果。<br>")
    else:
        _foot7 = (f"⑦ 本期收藏率与涨粉率的秩相关为 {fmt(r_fav_grow, 3)}（n={len(pairs)}），"
                  "样本不足或相关较弱；不下强相关结论。<br>")
    _paid_clause = (f"同时剔除了 {len(paid)} 条付费分集。" if paid else "本期没有付费分集需要剔除。")
    footer = f"""<footer>
<b>报告口径</b><br>
① 数据来自契约层（<code>数据/契约/统一作品表.csv</code>），生成时刻 {gen}。<br>
{_foot2}
{_foot3}
④ B站无「5 秒完播率」字段，只有整体完播率，<b>不可套用抖音的 44% 门槛结论</b>。<br>
{_foot5}
⑥ 对标排位用「穿透倍数 = 播放 / 粉丝」；没有对标样本时不排名。你自己的穿透倍数用<b>复更后正常作品的最近 {len(_recent_mine)} 条</b>（中位 {fmt(my_med_play)}）——对标侧也是各取最近 12 条，必须同口径；{_paid_clause}<br>
{_foot7}
⑧ 回执反馈是独立派生证据（<code>state/receipt-feedback.json</code> + <code>数据/契约/回执映射.csv</code>）：只说明人工确认的回执关系与发布流程状态，不进入播放/互动/涨粉统计，submitted / scheduled 不当作已公开。
</footer>"""

    # ---- JS ----
    j_mix = json.dumps([
        {"k": "复更后公开作品", "v": len(_cur_normal)},
        {"k": "停更前公开作品", "v": len(_his_normal)},
        {"k": "付费 · 有播放", "v": len(paid_ok)},
        {"k": "付费 · 0 播放", "v": len(paid_zero)},
        {"k": "付费 · 播放不可得", "v": len(paid_na)},
    ], ensure_ascii=False)
    j_mon = json.dumps([{"m": m["m"][2:], "n": m["n"], "p": m["play中位"]} for m in mon],
                       ensure_ascii=False)
    j_aud = json.dumps([{"k": k, "n": band_stat[k]["n"],
                         "g": band_stat[k]["guest"], "f": band_stat[k]["fan"]}
                        for k in order if band_stat[k]["n"]], ensure_ascii=False)
    j_coin = json.dumps([{"x": round(a, 3), "y": round(b, 3)} for a, b, _ in pairs],
                        ensure_ascii=False)
    # 30 条全画会把标签挤成一团，只画两端
    rank_show = ranked[:15] + ranked[-3:] if len(ranked) > 18 else ranked
    j_rank = json.dumps([{"n": a["博主"], "v": a["排序值"], "i": a["位次"]}
                         for a in rank_show], ensure_ascii=False)

    js = f"""
const MIX = {j_mix};
new Chart(document.getElementById('cBiliMix'), {{
  type:'doughnut',
  data:{{labels:MIX.map(d=>d.k), datasets:[{{data:MIX.map(d=>d.v),
    backgroundColor:[C.blue,C.blue,C.amber,C.red,C.gray], borderWidth:0}}]}},
  options:{{cutout:'58%',plugins:{{legend:{{position:'right'}},
    tooltip:{{callbacks:{{label:c=>c.label+': '+c.parsed+' 条'}}}}}}}}
}});

const BM = {j_mon};
new Chart(document.getElementById('cBiliMonth'), {{
  data:{{labels:BM.map(d=>d.m),
    datasets:[
      {{type:'bar',label:'条数',data:BM.map(d=>d.n),backgroundColor:C.amber,
        borderRadius:3,yAxisID:'y'}},
      {{type:'line',label:'播放中位',data:BM.map(d=>d.p),borderColor:C.ink,
        borderWidth:1.5,pointRadius:2.5,tension:.25,yAxisID:'y2',spanGaps:true}}
    ]}},
  options:{{interaction:{{mode:'index',intersect:false}},
    scales:{{y:{{beginAtZero:true,grid:{{color:C.line}},title:{{display:true,text:'条数'}}}},
      y2:{{position:'right',type:'logarithmic',grid:{{display:false}},
        title:{{display:true,text:'播放中位(对数)'}},
        ticks:{{callback:v=>v>=1000?(v/1000)+'k':v}}}}}}}}
}});

const AUD = {j_aud};
new Chart(document.getElementById('cBiliAud'), {{
  type:'bar',
  data:{{labels:AUD.map(d=>d.k+' ('+d.n+'条)'),
    datasets:[
      {{label:'游客播放占比 中位',data:AUD.map(d=>d.g),backgroundColor:C.blue,borderRadius:3}},
      {{label:'粉丝播放占比 中位',data:AUD.map(d=>d.f),backgroundColor:C.amber,borderRadius:3}}
    ]}},
  options:{{scales:{{y:{{beginAtZero:true,max:100,grid:{{color:C.line}},
    title:{{display:true,text:'占比 %'}}}},
    x:{{grid:{{display:false}},title:{{display:true,text:'该条作品的播放量'}}}}}},
    plugins:{{legend:{{position:'top'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+': '+(c.parsed.y==null?'—':c.parsed.y.toFixed(1)+'%')}}}}}}}}
}});

const CN = {j_coin};
new Chart(document.getElementById('cBiliCoin'), {{
  type:'scatter',
  data:{{datasets:[{{label:'一条作品',data:CN,backgroundColor:C.green,
    pointRadius:4,pointHoverRadius:6}}]}},
  options:{{plugins:{{legend:{{display:false}}}},
    scales:{{x:{{title:{{display:true,text:'投币率 %'}},grid:{{color:C.line}}}},
      y:{{title:{{display:true,text:'收藏率 %'}},grid:{{color:C.line}}}}}}}}
}});

const BR = {j_rank};
new Chart(document.getElementById('cBiliRank'), {{
  type:'bar',
  data:{{labels:BR.map(d=>'#'+d.i+' '+d.n),datasets:[{{label:'穿透倍数',data:BR.map(d=>d.v),
    backgroundColor:BR.map((d,i)=>i<3?C.amber:'#fde68a'),borderRadius:3}}]}},
  options:{{indexAxis:'y',scales:{{x:{{grid:{{color:C.line}},
    title:{{display:true,text:'播放 / 粉丝'}}}},
    y:{{grid:{{display:false}},ticks:{{font:{{size:11}},autoSkip:false}}}}}},
    plugins:{{legend:{{display:false}}}}}}
}});
"""

    html = T.page(
        "B站账号诊断",
        "单平台诊断 · B站",
        f"{fmt(span['条数'])} 条作品 · 播放 {fmt(span['播放合计'])} · "
        f"粉丝 {fmt(span['粉丝基数'])}。公开 {len(normal)} 条 + 付费分集 {len(paid)} 条"
        f"（其中 {len(paid_zero)} 条 0 播放）。",
        nav, sections, footer, js)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path, {"条数": span["条数"], "正常": len(normal), "付费": len(paid),
                      "零播放": len(paid_zero), "排位": rank,
                      "回执反馈状态": _receipt_view.get("status"),
                      "已消费回执": _receipt_view.get("appliedCount", 0),
                      "字节": len(html)}


if __name__ == "__main__":
    p, info = build("报告/平台_B站.html")
    print(p, info)

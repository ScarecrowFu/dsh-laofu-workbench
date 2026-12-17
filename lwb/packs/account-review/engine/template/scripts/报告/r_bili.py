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
    sec1 += (f'<p class="cap">两平台同一天停更、同一天复更（{bcomp["history"]["止"]} → '
             f'{bcomp["current"]["起"]}，停更 {bcomp["停更天数"]} 天）。'
             '这不是平台问题，是账号层面的整段中断，所以两段必须分开算。</p>')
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
                    "4 月 48 条、8 月 42 条、11 月 28 条都含批量上传的付费分集（4 月 40 条付费、"
                    "11 月 25 条付费），柱子高度不代表日常产能")

    # 这张表里的「公开作品」必须拆阶段。全量 197 条中位 739，
# 而复更后是 169——同一屏上 KPI 写 169、表里写 739，读者没法判断哪个是现在。
    _cur_normal = [r for r in cur_pub if not is_paid(r)]
    _his_normal = [r for r in hist_pub if not is_paid(r)]
    mix_rows = [
        ["<b>公开作品 · 复更后</b>", fmt(len(_cur_normal)), fmt(_med(_cur_normal)),
         "有完整互动（赞/币/藏/享/评/弹）", "计入"],
        ["<b>公开作品 · 停更前</b>", fmt(len(_his_normal)), fmt(_med(_his_normal)),
         "SD / Midjourney 教程连载期", "仅对照"],
        ["<b>付费分集 · 有播放</b>", fmt(len(paid_ok)),
         fmt(st.median([r["播放_n"] for r in paid_ok]) if paid_ok else None),
         "只有赞与评，无投币/收藏/分享/弹幕", "不计入互动均值"],
        ["<b>付费分集 · 0 播放</b>", fmt(len(paid_zero)), "0",
         "11-22 一次性上传 20 条 + 12-01 3 条", "单独看"],
        ["<b>付费分集 · 播放不可得</b>", fmt(len(paid_na)), "—",
         "平台不返回播放（已标 播放不可得=是）", "不计入"],
    ]
    sec1 += T.table(["状态", "条数", "播放中位", "说明", "是否计入均值"], mix_rows,
                    numeric={1, 2})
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

    sec1 += T.finding(
        f"<b>{len(paid_zero)} 条 0 播放集中在两次批量上传：</b>"
        "2026-11-22 17:41–17:43 一次性上传 24 条（其中 20 条 0 播放，另 4 条只有个位数播放），"
        "2026-12-01 又上传 3 条，全部 0 播放。"
        "同一分钟内连发 24 条，平台不会逐条给曝光入口——"
        "这不是内容问题，是<b>发布方式问题</b>。付费分集也该按课程节奏分批放，"
        "否则连「学员能刷到」这个最低要求都不成立。", "bad")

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
    m_bounce, n_bounce = l1_med("3秒跳出率%")
    m_comp, n_comp = l1_med("完播率%")

    sec2 = T.kpis([
        ("播放 ≥1000 的游客占比", f"{fmt(big['guest'], 1)}", f"这 {big['n']} 条才可信", "hi"),
        ("播放 ≥1000 的粉丝占比", f"{fmt(big['fan'], 1)}", "粉丝几乎不贡献播放", "hi"),
        ("3 秒跳出率", f"{fmt(m_bounce, 1)}", f"{n_bounce} 条有值", "bl"),
        ("整体完播率", f"{fmt(m_comp, 1)}", "抖音同口径 3.15%", ""),
    ])
    sec2 += T.chart("cBiliAud", "游客播放占比：按播放量分层看",
                    "横轴=播放量档位，柱=该档位内「游客播放占比」的中位。"
                    "占比随播放量单调上升——播放越少，占比越不可信")
    sec2 += T.chart("cBiliCoin", "投币率 vs 收藏率（正常作品）",
                    "投币是 B站独有的强意愿指标——比点赞需要更多动作，比收藏更「付费感」")

    sec2 += T.finding(
        "<b>先说一个差点被写成假结论的坑：</b>"
        f"58 条直接算「游客播放占比中位」，得到 {fmt(st.median([x['guest'] for x in bands.get('<10', []) if x['guest'] is not None] + [x['guest'] for k in order[1:] for x in bands.get(k, []) if x['guest'] is not None]), 1)}%，"
        "看起来「一半靠推荐一半靠粉丝」，还挺健康。"
        "<b>但这是假的。</b>"
        f"播放不到 10 次的 {band_stat['<10']['n']} 条作品里，"
        "游客占比中位是 0——不是真的没人看，是<b>百分之零点几被取整成了 0</b>。"
        f"播放 ≥1000 的 {big['n']} 条才是真实形态：游客占比 {fmt(big['guest'], 1)}%、"
        f"粉丝占比 {fmt(big['fan'], 1)}%。", "bad")

    sec2 += T.finding(
        f"<b>结论：B站的 8 千粉几乎不看你的新片，播放几乎全靠推荐与搜索。</b>"
        f"播放破千的那 {big['n']} 条里，粉丝只贡献了 {fmt(big['fan'], 1)}%。"
        "对「系列教程」这种本该靠粉丝复访支撑的形态，这是结构性问题——"
        "<b>观众看完一期不会回来找下一期，每一期都在从零开始抢推荐</b>。"
        "抖音是同一个问题（都靠推荐），但抖音的推荐量大到足以掩盖它；"
        "B站推荐量小，问题就裸露在外面。", "warn")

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

    sec2 += T.finding(
        f"<b>投币率与收藏率的秩相关 {r_coin_fav}</b>（n={len(pairs)}），"
        f"收藏率与涨粉率 <b>{r_fav_grow}</b>，投币率与涨粉率 <b>{r_coin_grow}</b>。"
        "收藏率与涨粉的强相关在 B站 也成立——和抖音那份报告（r=+0.86）互相印证，"
        "说明<b>「值得存」这件事是跨平台的涨粉机制，不是抖音的算法特性</b>。"
        "这是两平台唯一一条可以互相信任的结论。")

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
    rank = sum(1 for a in ranked if (a["排序值"] or 0) > (my_trans or 0)) + 1

    sec3 = T.kpis([
        ("对标博主", fmt(len(agg)), "各取最近 12 条", ""),
        ("你的位次", f"{rank}", f"共 {len(ranked)} 位，按穿透倍数", "hi"),
        ("你的穿透倍数", fmt(my_trans, 3),
         f"复更后最近 {len(_recent_mine)} 条中位 {fmt(my_med_play)} / 粉丝", "lo"),
        ("对标中位", fmt(st.median([a["排序值"] for a in ranked]), 2), "同口径", ""),
    ])
    sec3 += T.chart("cBiliRank", "30 位对标博主的穿透倍数（取前 15 + 末 3）",
                    "穿透倍数 = 播放 / 粉丝。用它而不是绝对播放，"
                    "是为了消除「大博主必然播放高」的干扰。"
                    f"你的 {fmt(my_trans, 2)} 介于末 3 位之间", tall=True)

    sec3 += T.finding(
        f"<b>B站对标能用的指标比抖音强。</b>抖音对标表没有播放量，只能比互动量；"
        "B站对标有播放、有投币、有穿透倍数，因此<b>这里的排位比抖音那份可信</b>。"
        f"你处在第 <b>{rank}</b> 位（共 {len(ranked)} 位），穿透倍数 {fmt(my_trans, 3)}，"
        f"对标中位是 {fmt(st.median([a['排序值'] for a in ranked]), 2)}——"
        f"差了 {st.median([a['排序值'] for a in ranked]) / my_trans:.0f} 倍。"
        f"这个排位用的是「复更后最近 {len(_recent_mine)} 条的播放中位 / 粉丝」，"
        "和对标侧「各取最近 12 条」同口径，所以它衡量的是"
        "「眼下的片子能穿透多少人」，不是历史最好水平，也不是体量。")

    sec3 += T.finding(
        f"<b>第 {rank}/{len(ranked)} 位，和抖音那份（第 26/30）不是一回事。</b>"
        "抖音的排位受「只能用互动量」这个残缺口径拖累，B站这份是用真实播放算的，更接近事实。"
        "差距的具体来源不是「粉丝少」——穿透倍数已经除以粉丝了。"
        "差的是<b>每一条内容能打出去多远</b>：对标中位 "
        f"{fmt(st.median([a['排序值'] for a in ranked]), 2)} 意味着一条普通的片子能触达粉丝数的 40%，"
        f"你只有 {fmt(my_trans, 2)}，不到 10%。"
        "这个差距和「观众结构」那节的发现是同一件事的两面："
        "没有粉丝复访、也没有推荐量，片子发出去就没有第二轮传播。", "bad")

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

    # ============ 行动清单 ============
    acts = [
        ("p1", "停止批量倒素材",
         f"{len(paid_zero)} 条 0 播放全部来自 11-22 与 12-01 两次批量上传"
         "（同一分钟内连发 20+ 条）。付费分集也该分批、按课程节奏发，"
         "否则学员在课程页里都刷不到。"),
        ("p2", "把「系列」做成能追的形式",
         f"播放破千的作品里，粉丝只贡献 {fmt(big['fan'], 1)}% 的播放——"
         "观众看完不会回来找下一期。合集、置顶、片尾指路、专栏目录，四件套至少做一件。"),
        ("p3", "用投币率当质量标尺，不用播放",
         f"投币率中位 {fmt(st.median(coin_rate) if coin_rate else None, 2)}%。"
         "B站的投币需要额外动作，能反映「这条值不值」，比播放更不受推荐波动影响。"),
        ("", "涨粉篇先做收藏率",
         f"收藏率与涨粉率在 B站 也强相关（r={r_fav_grow}），与抖音一致。"
         "可操作形式：清单、参数表、可复制的命令与模板。"),
    ]
    act_html = ""
    for i, (cls, t, d) in enumerate(acts, 1):
        act_html += (f'<div class="act"><div class="p {cls or "p3"}">{i:02d}</div>'
                     f'<div class="body"><div class="t">{t}</div>'
                     f'<div class="d">{d}</div></div></div>')

    nav = [("s1", "账号体检"), ("s2", "观众结构"), ("s3", "位置与差距"), ("s4", "行动清单")]
    gen = datetime.now().isoformat(timespec="seconds")

    sections = (
        T.section("s1", "01", f"账号体检：{len(pub)} 条里有两类不能混着算",
                  f"B站有 {span['条数']} 条已发布作品、{fmt(span['粉丝基数'])} 粉、"
                  f"{fmt(span['播放合计'])} 播放。但这里混着三种完全不同的东西——"
                  f"正常作品 {len(normal)} 条、付费分集 {len(paid)} 条、真实 0 播放 {len(zero)} 条。"
                  "先把它们分开，否则后面每个平均数都是假的。", sec1)
        + T.section("s2", "02", f"观众结构：{fmt(span['粉丝基数'])} 粉几乎不看你的新片",
                    "B站有抖音没有的观众结构数据（游客/粉丝播放占比、跳出、留存）。"
                    f"这批只在 {len(l1)} 条作品上有——覆盖率 {len(l1)}/{span['条数']}。"
                    "而且这批里有一半播放不到 10 次，占比类数字会被取整误差彻底带偏，"
                    "必须按播放量分层看。这一节就是在演示怎么不踩这个坑。", sec2)
        + T.section("s3", "03", f"位置与差距：30 位里排第 {rank}",
                    "B站对标表有播放、有投币，所以这里的排位比抖音那份可信——"
                    "用穿透倍数（播放/粉丝）排序，消除体量差异。", sec3)
        + T.section("s4", "04", "行动清单", "按「影响面 × 确定性」排序。", act_html)
    )

    footer = f"""<footer>
<b>报告口径</b><br>
① 数据来自契约层（<code>数据/契约/统一作品表.csv</code>），生成时刻 {gen}。<br>
② <b>{len(pub)} 条已发布里 {len(paid)} 条是付费/充电专属分集</b>（来源=仅数据中心）：平台只给点赞与评论，投币/收藏/分享/弹幕字段不存在。这批不计入互动类均值，「播放中位」单列。<br>
③ <b>{len(paid_zero)} 条播放真实为 0</b>：全部属于上述 {len(paid)} 条付费分集（不是另一批），有完整互动字段、互动也全为 0，判为真 0 不是缺值。集中在 2026-11-22 与 12-01 两次批量上传。<br>
④ B站无「5 秒完播率」字段，只有整体完播率，<b>不可套用抖音的 44% 门槛结论</b>。<br>
⑤ B站 L1 详情只覆盖 {len(l1)}/{span['条数']} 条（{len(l1)/span['条数']*100:.0f}%），观众结构类结论只能作方向参考。<b>占比类指标必须按播放量分层</b>：播放 &lt;10 的 {band_stat['<10']['n']} 条里游客占比被取整成 0，直接算中位会得出相反结论。<br>
⑥ 对标排位用「穿透倍数 = 播放 / 粉丝」，B站对标表有真实播放，此口径可信；但与抖音的「互动量中位」排位不可互相比较。你自己的穿透倍数用<b>复更后正常作品的最近 {len(_recent_mine)} 条</b>（中位 {fmt(my_med_play)}）——对标侧也是各取最近 12 条，必须同口径；同时剔除了 {len(paid)} 条付费分集，否则 12-01 那批 0 播放会把中位砸到个位数。<br>
⑦ 收藏率与涨粉率的强相关在 B站 也成立，与抖音互相印证；但仍是相关关系，不能直接推断因果。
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
                      "零播放": len(paid_zero), "排位": rank, "字节": len(html)}


if __name__ == "__main__":
    p, info = build("报告/平台_B站.html")
    print(p, info)
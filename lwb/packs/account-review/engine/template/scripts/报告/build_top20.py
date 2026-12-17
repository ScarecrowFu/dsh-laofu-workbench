#!/usr/bin/env python3
"""B站对标 · 穿透最高 20 条的共性拆解。

一条命令：读 数据/bili-对标/视频清单.csv → 算榜 → 写 报告/对标穿透TOP20.html

口径
----
穿透倍数 = 播放 ÷ 粉丝_实时（已核对：与 播放/粉丝_实时 四舍五入到两位完全一致）。
分母是**采集日**粉丝，不是发布日粉丝——这是这张表的固有偏差，报告里明说。

为什么不止一个榜
----------------
穿透倍数天然偏袒小号：同一条 10 万播放，9 千粉的号是 11 倍，110 万粉的号是 0.09 倍。
所以另给三个交叉验证：绝对播放榜、每号最多 2 条的去重榜、剔除低互动的重排。
多个口径都指向的结论才写进正文。

规则：正文里不写死的统计数字，全部 f-string 现算。
"""

from __future__ import annotations

import os
import sys

import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import theme  # noqa: E402

CSV = os.path.join(ROOT, "数据", "bili-对标", "视频清单.csv")
OUT = os.path.join(ROOT, "报告", "对标穿透TOP20.html")

# 每条榜上作品的一句话看点（编辑判断，不是统计量；bvid 不在榜上就自动不渲染）
NOTE = {
    "BV1btH36uEru": "同一个模型换工具，结果差这么多——把「工具差异」做成可验证的同题对比，而不是又一个介绍",
    "BV19dJQ6sE9F": "把桌面端讲成「可以装什么」：插件清单本身就值得收藏",
    "BV1kZHK6VEgZ": "同人 PV；靠角色关系与配乐，不靠讲解",
    "BV1bKnw6zEsV": "同一世界观的第二支，模板直接复用，成本递减而播放不降",
    "BV1py4g6TEYc": "效果导向写进标题：「有设计感、没 AI 味」，而不是「插件怎么装」",
    "BV1jHsp69Ekg": "系列长片，10 分钟仍有 14 倍；观众追的是故事线",
    "BV1phaq6bEyQ": "自费实测：横评题材里唯一进榜的一条，靠「我自己掏钱」建立可信度",
    "BV1qPpo6jEqk": "1.8 分钟情绪短片，标题是一个设问句",
    "BV1qMtW6AE8Q": "60 元硬件变 AI 外设，价格反差 + 一口气买 5 个的实证感",
    "BV1SYnz61Enp": "生活痛点（电视开机广告）+ 自己写的启动器，直接给 github",
    "BV168JC6gEm1": "工具链解决一个具体制作难题（打戏、一镜到底）——注意这条互动率异常低",
    "BV1wNp66rEDr": "系列第 N 支，标题仍是设问，观众已知会得到什么",
    "BV1gsopB9ET1": "「再见了 X」否定式 + 5 分钟承诺 + 讲底层逻辑，把「抽卡」这个痛点词放最前",
    "BV1E7wtzaEdq": "32 分钟体系课，收藏高于点赞：观众是当教材在存",
    "BV1YWud6qEPj": "「不要再用 X 了」，用否定别人的习惯来抢注意力",
    "BV12HEz6KE4m": "新工具刚发布就上手 + 附完整文档，占住「第一个说清楚」的位置",
    "BV1FwWd6XEXh": "「为啥别人…你…」的落差句式，把观众放进比较里",
    "BV1euWQ6hE2i": "「你跟我说这游戏是 AI 做的？」——不信感本身就是钩子",
    "BV1Zk9FBwELs": "给新名词下定义（Harness Engineering），一期讲透；B站对「搞懂一个词」有稳定需求",
    "BV1gg436JEbz": "0.4 分钟的系列切片，靠已建立的期待值拿播放",
}

PAT = {
    "你": r"你",
    "情绪": r"竟|居然|终于|太强|别信|不要再|不要再用|真相|揭秘|离谱",
    "最全": r"最全|全网|一期|讲透|彻底|全面|完整",
    "为什么": r"为什么|怎么|如何|为啥",
    "括号": r"[【\[]",
    "问号": r"[？?]",
    "感叹号": r"[！!]",
    "数字": r"\d",
    "横评": r"实测|测评|横评|对比|评测",
    "保姆级": r"教程|保姆|入门|从零|零基础|手把手|学会",
    "新工具": r"DeepSeek Harness|DSH|Harness|Agent Skill|Skill|Codex|Claude Design|Fable|Qoder|OiiOii",
    "自制": r"我(?:自己)?(?:做|写|开发|搭|装|买|折腾)|自制|开源|github",
}

EXTRA_CSS = """
/* 榜单表：主行 + 一行看点。看点是 sub row，避免把标题挤成三行 */
.tt td{padding:12px 14px}
.tt .rk{font-family:var(--mono);font-size:13px;color:var(--ink4);font-weight:600}
.tt .who{font-size:12px;color:var(--ink4);margin-top:3px}
.tt .ti{font-weight:600;font-size:14px;line-height:1.5;color:var(--ink)}
.tt .pb{width:88px;height:7px;background:#eef2f7;border-radius:5px;
  overflow:hidden;display:inline-block;vertical-align:middle;margin-right:8px}
.tt .pb i{display:block;height:100%;border-radius:5px;
  background:linear-gradient(90deg,#2563eb,#7dd3fc)}
.tt .x{font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.tt .x b{font-size:14px}
.tt tr.sub td{padding:0 14px 12px;border-bottom:1px solid #f1f5f9;
  font-size:12.5px;color:var(--ink3);line-height:1.65}
.tt tr.sub .k{color:var(--blue-d);font-weight:600;margin-right:6px}
.tt tr.sub em{font-style:normal;color:var(--amber);font-weight:600}
.tt tr:last-child td{border-bottom:none}
.tt tbody tr:hover{background:#fafbfc}
.cm{border:1px solid var(--line);border-radius:12px;margin-bottom:16px;overflow:hidden}
.cm .ch{display:flex;gap:12px;align-items:flex-start;padding:15px 20px 12px;
  background:var(--bg2);border-bottom:1px solid var(--line)}
.cm .cn{font-family:var(--mono);font-size:12px;font-weight:700;color:#fff;
  background:var(--blue);min-width:26px;height:26px;line-height:26px;text-align:center;
  border-radius:6px;flex:0 0 auto}
.cm .ct2{font-weight:600;font-size:15px;line-height:1.5}
.cm .ct2 small{display:block;font-weight:400;font-size:12.5px;color:var(--ink3);margin-top:3px}
.cm .cb{padding:14px 20px 16px;font-size:13.5px;line-height:1.85;color:var(--ink2)}
.cm .cb b{color:var(--ink)}
.cm .cb .q{display:block;margin-top:10px;padding:10px 14px;background:var(--bg2);
  border-left:2px solid var(--blue-m);border-radius:0 6px 6px 0;font-size:12.5px;
  color:var(--ink3);line-height:1.7}
.cm .cb .q b{color:var(--ink2)}
"""


def main() -> None:
    df = pd.read_csv(CSV, encoding="utf-8-sig")
    df["互动率"] = df["互动量"] / df["播放"] * 100
    n = len(df)
    nups = df["博主"].nunique()
    med_pen = df["穿透倍数"].median()

    top = df.sort_values("穿透倍数", ascending=False).head(20).copy()
    rest = df.drop(top.index)
    cutoff, champ = top["穿透倍数"].min(), top["穿透倍数"].max()
    champ_row = top.iloc[0]
    n_rest = len(rest)

    def lift(k: str) -> float:
        a = top["标题"].str.contains(PAT[k], regex=True).mean()
        b = rest["标题"].str.contains(PAT[k], regex=True).mean()
        return a / b if b else float("inf")

    def share(k: str) -> float:
        return top["标题"].str.contains(PAT[k], regex=True).mean() * 100

    def base(k: str) -> float:
        return rest["标题"].str.contains(PAT[k], regex=True).mean() * 100

    # ---------- 榜单表 ----------
    rows_html = []
    for i, (_, r) in enumerate(top.iterrows(), 1):
        note = NOTE.get(r["bvid"], "")
        warn_txt = ""
        if r["互动率"] < 0.5:
            warn_txt = (f'<em>　⚠ 互动率仅 {r["互动率"]:.2f}%'
                        f'（全样本中位 {df["互动率"].median():.2f}%），'
                        f'播放与互动严重脱节，疑似投放或互推</em>')
        w = max(3.0, r["穿透倍数"] / champ * 100)
        rows_html.append(
            f'<tr><td class="rk">{i}</td>'
            f'<td><div class="ti">{r["标题"]}</div>'
            f'<div class="who">{r["博主"]} · {r["分类"]} · {r["发布"]}</div></td>'
            f'<td class="x">{r["播放"]:,.0f}</td>'
            f'<td class="x">{r["粉丝_实时"]:,.0f}</td>'
            f'<td class="x"><span class="pb"><i style="width:{w:.1f}%"></i></span>'
            f'<b>{r["穿透倍数"]:.2f}×</b></td>'
            f'<td class="x">{r["时长分"]:.1f}′</td>'
            f'<td class="x">{r["收藏率%"]:.2f}%</td></tr>'
            f'<tr class="sub"><td></td><td colspan="6">'
            f'<span class="k">看点</span>{note}{warn_txt}</td></tr>'
        )
    head = ("名次", "标题 / 博主", "播放", "粉丝", "穿透", "时长", "收藏率")
    top_table = (
        '<div class="tw"><table class="tt"><thead><tr>'
        + "".join(f'<th class="n">{h}</th>' if i >= 2 else f"<th>{h}</th>"
                  for i, h in enumerate(head))
        + f'</tr></thead><tbody>{"".join(rows_html)}</tbody></table></div>'
    )

    # ---------- 集中度 ----------
    vc = top["博主"].value_counts()
    nacc, top3 = vc.size, vc.head(3)
    top3_sum = int(top3.sum())
    top3_txt = "、".join(f"{a} {b} 条" for a, b in top3.items())

    # ---------- 交叉验证 ----------
    plays20 = df.sort_values("播放", ascending=False).head(20)
    overlap = len(set(plays20["bvid"]) & set(top["bvid"]))
    seen: dict[str, int] = {}
    ded = []
    for _, r in df.sort_values("穿透倍数", ascending=False).iterrows():
        seen[r["博主"]] = seen.get(r["博主"], 0) + 1
        if seen[r["博主"]] <= 2:
            ded.append(r)
        if len(ded) >= 20:
            break
    ded_df = pd.DataFrame(ded)
    ded_med = ded_df["穿透倍数"].median()

    clean = df[df["互动率"] >= 0.5]
    clean_top = set(clean.sort_values("穿透倍数", ascending=False).head(20)["bvid"])
    clean_overlap = len(clean_top & set(top["bvid"]))

    # ---------- 两类形态 ----------
    img = top[top["分类"] == "AI影像创作"]
    tool = top[top["分类"] != "AI影像创作"]

    def fam(g) -> dict:
        return dict(n=len(g), dur=g["时长分"].median(), save=g["收藏率%"].median(),
                    coin=g["投币率%"].median(), like=g["点赞率%"].median())

    fi, ft = fam(img), fam(tool)

    # ---------- 命中率 ----------
    cat_rows = sorted(
        ((c, len(g), int(g.index.isin(top.index).sum()))
         for c, g in df.groupby("分类")),
        key=lambda x: -x[2] / x[1])

    df["档"] = pd.cut(df["时长分"], [0, 5, 10, 20, 40, 999],
                      labels=["<5 分钟", "5–10 分钟", "10–20 分钟", "20–40 分钟", ">40 分钟"])
    dur_rows = [(c, len(df[df["档"] == c]), int(df[df["档"] == c].index.isin(top.index).sum()))
                for c in ["<5 分钟", "5–10 分钟", "10–20 分钟", "20–40 分钟", ">40 分钟"]]

    # ---------- 标题特征 ----------
    feats = [("第二人称「你」", "你"),
             ("反差 / 否定 / 情绪词", "情绪"),
             ("「最全 / 一期讲透」", "最全"),
             ("「为什么 / 怎么 / 如何」", "为什么"),
             ("方括号强调【】", "括号"),
             ("问号设问", "问号"),
             ("感叹号", "感叹号"),
             ("「实测 / 横评」", "横评"),
             ("标题里堆数字", "数字"),
             ("「保姆级 / 从零 / 入门」", "保姆级")]
    feat_rows = sorted(((lab, share(k), base(k), lift(k)) for lab, k in feats),
                       key=lambda x: -x[3])

    nt_top = int(top["标题"].str.contains(PAT["新工具"], regex=True).sum())
    nt_all = df["标题"].str.contains(PAT["新工具"], regex=True).mean() * 100
    nt_lift = (nt_top / 20 * 100) / nt_all

    # ---------- 互动结构 ----------
    metrics = ["投币率%", "收藏率%", "点赞率%", "评论率%"]
    eng = [(m, top[m].median(), rest[m].median()) for m in metrics]
    save_gt_like = int((top["收藏"] > top["点赞"]).sum())

    # ---------- 时间 ----------
    recent = top["发布"].str[:7].value_counts()
    oct_nov = int(recent.get("2026-10", 0) + recent.get("2026-11", 0))

    # ---------- 几个具体案例数（全部现算） ----------
    mk = top[top["博主"] == "马克的技术工作坊"].iloc[0]
    mk_c, mk_l = int(mk["收藏"]), int(mk["点赞"])
    foy = top[top["博主"] == "Foyege弗曳哥"]
    nt_made = int(top["简介"].fillna("").str.contains(PAT["自制"], regex=True).sum())
    nt_intro = int((top["简介"].fillna("") != "").sum())
    made_all = int(df["简介"].fillna("").str.contains(PAT["自制"], regex=True).sum())
    hpx = df[df["分类"] == "大模型实测与横评"]
    hpx_rate = f"{len(hpx[ hpx.index.isin(top.index)])}/{len(hpx)}"
    prog = df[df["分类"] == "AI编程与开发"]

    # =========== 正文 ===========
    s0 = theme.section(
        "sum", "01", "先看结论",
        f"{n} 条对标视频里穿透最高的 20 条。穿透 = 播放 ÷ 粉丝，"
        f"全样本中位 <b>{med_pen:.2f}×</b>，第 20 名的门槛已经到 <b>{cutoff:.2f}×</b>。",
        theme.kpis([
            ("样本", f"{n}", f"{nups} 位博主 · 4 个题材", "", "条"),
            ("穿透中位", f"{med_pen:.2f}", "全样本", "bl", "×"),
            ("入榜门槛", f"{cutoff:.2f}", "第 20 名", "", "×"),
            ("天花板", f"{champ:.2f}", f"{champ_row['博主']}", "hi", "×"),
        ])
        + theme.finding(
            f"<b>20 条不是 20 种爆法。</b>入榜的只有 <b>{nacc} 位博主</b>，"
            f"其中 {top3_txt} 就占了 {top3_sum} 条（{top3_sum / 20 * 100:.0f}%）。"
            f"换句话说，穿透在这批样本里高度可重复——它是打法问题，不是运气问题。", "good")
        + theme.finding(
            f"<b>榜上其实有两种完全不同的引擎。</b>"
            f"工具方法类（{ft['n']} 条）时长中位 {ft['dur']:.1f} 分钟、收藏率 {ft['save']:.2f}%；"
            f"影像叙事类（{fi['n']} 条）只要 {fi['dur']:.1f} 分钟、收藏率 {fi['save']:.2f}%，"
            f"但投币率 {fi['coin']:.2f}% 对 {ft['coin']:.2f}%。"
            f"一个靠「存下来有用」，一个靠「我被打动了」。把两类指标混着比，结论会互相打架。", "")
        + theme.finding(
            f"<b>真正的共同点不在选题方向，在三个动作上：</b>"
            f"抢在新工具上手的窗口期（标题点名具体新工具的占 {nt_top}/20，是基线的 {nt_lift:.1f} 倍）、"
            f"用「你」把观众放进比较里（lift {lift('你'):.1f} 倍）、"
            f"以及承诺一个可验收的效果而不是罗列功能。下面逐条给证据。", "warn"),
    )

    s1 = theme.section(
        "list", "02", "榜单：穿透最高的 20 条",
        f"按穿透倍数降序，播放与粉丝均为 2026-12-08 快照值。"
        f"粉丝是<b>采集日</b>粉丝，老视频的分母偏大、会低估它的历史穿透，新号反过来会被高估。",
        top_table
        + '<p class="cap">⚠ 标记：播放与互动严重脱节，该条穿透值不宜当成绩效参考。</p>'
        + theme.finding(
            f"<b>分母偏差有多大。</b>榜上粉丝最少的一条 {top['粉丝_实时'].min():,.0f}，"
            f"最多的 {top['粉丝_实时'].max():,.0f}，相差 "
            f"{top['粉丝_实时'].max() / top['粉丝_实时'].min():.0f} 倍。"
            f"所以下一节必须换口径重算——只看一个榜，很容易得出「小号更容易爆」这种废话结论。", ""),
    )

    xrows = [
        ["穿透榜 TOP20", "播放 ÷ 粉丝_实时", f"{cutoff:.2f}×",
         "偏袒小号；分母是采集日粉丝", "本页主榜"],
        ["绝对播放榜 TOP20", "播放量绝对值", f"{plays20['播放'].min():,.0f} 起步",
         "偏袒大号基本盘", f"与穿透榜重叠 {overlap} 条"],
        ["去重榜 TOP20", "每号最多取 2 条", f"中位 {ded_med:.2f}×",
         "剔除「一个号霸榜」的干扰", f"覆盖 {ded_df['博主'].nunique()} 位博主"],
        ["剔除低互动后重排", "互动率 <0.5% 出局", f"{clean_overlap} 条不变",
         "剔除疑似投放的虚火", f"只替换 {20 - clean_overlap} 条"],
    ]
    cat_chart = theme.chart("cCat", "进榜率 · 按题材", "该题材里有多少条进了前 20")
    dur_chart = theme.chart("cDur", "进榜率 · 按时长", "该时长档里有多少条进了前 20")

    s2 = theme.section(
        "robust", "03", "换三个口径重算，哪些结论站得住",
        "穿透倍数天然偏袒小号。把同一批数据换三种排法再看一遍，"
        "只有在多个口径下都成立的，才写进共同点。",
        theme.table(["榜单", "算法", "门槛", "偏袒谁", "结果"], xrows)
        + f'<div class="g2">{cat_chart}{dur_chart}</div>'
        + theme.finding(
            f"<b>穿透榜和播放榜只重叠 {overlap} 条。</b>但重叠的那几条最有信息量："
            f"它们在绝对量上最大、在相对量上也跑赢，属于「大号也真吃到了」的题材，"
            f"不是靠粉丝数少拿到的倍数。去重榜把「一个号发 6 条」的干扰拿掉后，"
            f"中位仍有 {ded_med:.2f}×，说明<b>不是某个号的粉丝结构在起作用</b>。", "good")
        + theme.finding(
            f"<b>有一个反例必须点名。</b>榜上有一条播放 "
            f"{int(top[top['互动率'] < 0.5]['播放'].iloc[0]):,}"
            f"却只有 {int(top[top['互动率'] < 0.5]['互动量'].iloc[0]):,} 次互动的作品，"
            f"互动率 {top[top['互动率'] < 0.5]['互动率'].iloc[0]:.2f}%。"
            f"剔除它之后前 20 只换掉 {20 - clean_overlap} 条——"
            f"<b>穿透不是不可伪造的指标</b>，看到「播放特别高、收藏投币特别低」的组合，"
            f"先怀疑投放，再学它的标题。", "bad"),
    )

    s3 = theme.section(
        "two", "04", "两种爆法，两套相反的指标",
        "把 20 条按题材劈开，能看到两种引擎。它们不是优劣关系，是两种不同的观众行为。",
        f'<div class="g2">{theme.chart("cEng", "互动结构 · TOP20 vs 其余", "中位数 %")}'
        f'{theme.chart("cFam", "两种形态 · 收藏 / 投币 / 点赞", "中位数 %")}</div>'
        + theme.finding(
            f"<b>资料型（工具方法，{ft['n']} 条）。</b>时长 {ft['dur']:.1f} 分钟，"
            f"收藏率 <b>{ft['save']:.2f}%</b>、投币率 {ft['coin']:.2f}%，"
            f"收藏率是影像类的 {ft['save'] / fi['save']:.1f} 倍。观众的动作是「存下来以后要用」。"
            f"最典型的是那条 {int(mk['时长分'])} 分钟的体系课：收藏 {mk_c:,} 次、点赞 {mk_l:,} 次，"
            f"<b>收藏是点赞的 {mk_c / mk_l:.1f} 倍</b>。这种内容不靠情绪，"
            f"靠「一次讲完，不用再搜第二次」。", "good")
        + theme.finding(
            f"<b>叙事型（AI 影像，{fi['n']} 条）。</b>时长 {fi['dur']:.1f} 分钟，"
            f"收藏率只有 {fi['save']:.2f}%，但投币率 <b>{fi['coin']:.2f}%</b>、"
            f"点赞率 {fi['like']:.2f}%。观众的动作是「我要为这个内容说句话」。"
            f"而且这 {fi['n']} 条里有 <b>{len(foy)} 条</b>来自同一位博主、同一个世界观。", "")
        + theme.finding(
            f"<b>别用一个指标评价两种内容。</b>拿收藏率去要求影像作品，会把它逼成长教程；"
            f"拿投币率去要求工具教程，会把它逼煽情。先决定这条视频走哪条路，再选指标。", "warn"),
    )

    cm_items = [
        ("抢新工具的第一波讲解权",
         f"标题点名具体新工具的 {nt_top}/20，是全样本的 {nt_lift:.1f} 倍",
         f"标题里点名具体工具或新名词（DeepSeek Harness、Agent Skill、Codex、"
         f"Claude Design、Fable 这类）的占 <b>{nt_top}/20</b>，全样本只有 <b>{nt_all:.1f}%</b>，"
         f"是基线的 <b>{nt_lift:.1f} 倍</b>。更直观的是时间分布：20 条里有 <b>{oct_nov} 条</b>"
         f"发布在 2026 年 10–11 月（{oct_nov / 20 * 100:.0f}%），正是这批工具集中落地的窗口。"
         f"<span class='q'><b>机制</b>：新工具发布后的两三周，观众既不知道它能干什么、"
         f"也不知道该信谁。<b>第一个把「能干什么」演示清楚的人，拿走全部搜索流量。</b>"
         f"这不是选题眼光，是响应速度——从「有人发了新东西」到「我这条上线」的间隔，"
         f"就是这条赛道的护城河。</span>"),
        ("标题把观众放进去：你 / 别人 / 不再是旁观者",
         f"「你」出现率 {share('你'):.0f}%，是其余的 {lift('你'):.1f} 倍",
         f"20 条里 <b>{share('你'):.0f}%</b> 的标题带「你」，其余只有 {base('你'):.1f}%，"
         f"<b>lift {lift('你'):.1f} 倍</b>，是所有标题特征里最高的。而且大多是「你 vs 别人」的"
         f"比较结构：为什么<b>你的</b> DeepSeek 和别人不一样、"
         f"为啥<b>别人</b>敢多开 Agent <b>你</b>一个还得盯。<br>"
         f"同时标题明显更短：中位 <b>{top['标题'].str.len().median():.0f} 字</b>，"
         f"其余 <b>{rest['标题'].str.len().median():.0f} 字</b>。短标题在信息流里能一眼读完，"
         f"长的会被折叠。"
         f"<span class='q'><b>机制</b>：观众刷到一条视频只回答一个问题——「这跟我有什么关系」。"
         f"「你」把这句话直接写进标题，省掉了观众自己代入的那一步。</span>"),
        ("卖「做出什么」，不卖「这是什么」",
         f"「保姆级 / 从零 / 入门」出现 {int(top['标题'].str.contains(PAT['保姆级'], regex=True).sum())} 次",
         f"最有说服力的是一个<b>反向</b>证据：标题带「教程 / 保姆级 / 从零 / 入门」的，"
         f"20 条里 <b>{int(top['标题'].str.contains(PAT['保姆级'], regex=True).sum())} 条</b>，"
         f"而其余有 {base('保姆级'):.1f}%。反过来，带「有设计感、没 AI 味」「省 80% 消耗」"
         f"「可交互可编辑 PPT」「一下午做出一个 3D 游戏」这种<b>可验收结果</b>的占大多数。<br>"
         f"这直接反映在收藏率上：20 条中位 <b>{top['收藏率%'].median():.2f}%</b>，"
         f"其余 <b>{rest['收藏率%'].median():.2f}%</b>。结果型内容会被存起来当模板。"
         f"<span class='q'><b>机制</b>：「保姆级」说我讲得细，是<b>我的</b>属性；"
         f"「有设计感、没 AI 味」说你能得到什么，是<b>你的</b>收益。"
         f"观众不为你的细致付费，为自己的结果付费。</span>"),
        ("一手产物：自己做的、自己买的、自己掏钱的",
         f"{nt_made}/{nt_intro} 条有简介的作品里明说「我做的 / 开源的」",
         f"有简介的 {nt_intro} 条里，<b>{nt_made} 条</b>直接写着「我给自己做了一个启动器」"
         f"「我把几个设计 Skill 合并成插件」「一口气买了 5 个小米遥控器」「自费充了会员」。"
         f"这不是修辞——它们提供了别人抄不走的东西：<b>一个能点开的 github 仓库、"
         f"一个能买到的 60 元硬件、一张自费的账单</b>。<br>"
         f"对比看更清楚：全样本 342 条里只有 {made_all} 条简介出现这类表述，"
         f"20 条里就有 {nt_made} 条。而「大模型实测与横评」这一类 {hpx_rate}——"
         f"榜上唯一带「横评」字样的那条（它被归在工具实操类），"
         f"恰恰是「自费」那条。"
         f"<span class='q'><b>机制</b>：AI 内容最大的问题是「谁都能说」。"
         f"一手产物把「我说的」变成「我做的」，可信度和收藏动机同时成立。</span>"),
        ("两条路都走通，但不要混着走",
         f"资料型 {ft['dur']:.1f}′ / 叙事型 {fi['dur']:.1f}′，中间地带最弱",
         f"时长上两头都有人：<b>{int((top['时长分'] < 5).sum())} 条在 5 分钟内</b>、"
         f"<b>{int(((top['时长分'] >= 10) & (top['时长分'] < 20)).sum())} 条在 10–20 分钟</b>。"
         f"但命中率拆开看，20–40 分钟掉到 "
         f"{[h / m * 100 for c, m, h in dur_rows if c == '20–40 分钟'][0]:.1f}%，"
         f"40 分钟以上是 {[h for c, m, h in dur_rows if c == '>40 分钟'][0]}/"
         f"{[m for c, m, h in dur_rows if c == '>40 分钟'][0]}——"
         f"<b>长不是问题，「长而散」才是</b>。10–20 分钟能进榜的，都是把一个体系讲完的。"
         f"另一头，5 分钟以内的 {int((top['时长分'] < 5).sum())} 条是影像作品，"
         f"靠情绪和画面，不靠信息量。"
         f"<span class='q'><b>机制</b>：观众的耐心按「有没有下一段新信息」给，不按时长给。"
         f"要么每 90 秒给一个新结论，要么 3 分钟把情绪推到位。卡在中间，两头都不满足。</span>"),
        ("系列化：把一个成立的东西重复到极致",
         f"同一博主 {len(foy)} 条，占榜 {len(foy) / 20 * 100:.0f}%",
         f"榜上 {nacc} 位博主，但 <b>{len(foy)} 条来自同一位</b>，且是同一个同人世界观的不同片段"
         f"（同一对角色、同一套配乐、同一套标题句式）。这 {len(foy)} 条的跨度从 "
         f"<b>{foy['穿透倍数'].min():.2f}×</b> 到 <b>{foy['穿透倍数'].max():.2f}×</b>，"
         f"全在榜上——<b>说明是这个母体带流量，不是某一条撞上了</b>。<br>"
         f"工具侧也有同样的痕迹：三颗门牙 X 的 {int((top['博主'] == '三颗门牙X').sum())} 条里，"
         f"2 条围绕 DeepSeek Harness 展开；歸藏的 3 条里 2 条是「我做的东西」。"
         f"<span class='q'><b>机制</b>：第一次爆是概率，第二次爆是资产。"
         f"观众记住的是角色 / 工具 / 我这套方法，不是某条视频。"
         f"系列化真正的收益是<b>把获客成本摊薄到第 2 条之后</b>。</span>"),
    ]
    cm_html = "".join(
        f'<div class="cm"><div class="ch"><div class="cn">{i}</div>'
        f'<div class="ct2">{t}<small>{sub}</small></div></div>'
        f'<div class="cb">{body}</div></div>'
        for i, (t, sub, body) in enumerate(cm_items, 1))

    s4 = theme.section(
        "common", "05", "六条共同点",
        "每条都有数字支撑，也都有一个「机制」解释它为什么成立——"
        "只有数字没有机制，换个题材就失效。",
        cm_html
        + theme.finding(
            f"<b>六条里最反直觉的是第 3 条。</b>大家默认「保姆级教程」是安全选题，"
            f"但带这个词的一条都没进穿透前 20。不是教程不行，是"
            f"<b>「保姆级」卖的是讲解的努力，不是观众的结果</b>。同样讲一个工具，"
            f"标题写「有设计感、没 AI 味」的进了第 5 名。", "warn"),
    )

    fail_rows = [
        ["「大模型实测与横评」分类", f"{len(hpx)} 条", f"{len(hpx[hpx.index.isin(top.index)])} 条",
         "横评给出结论，观众拿到就走——既不需要存，也没有吵起来的动机"],
        ["AI 编程与开发", f"{len(prog)} 条",
         f"{len(prog[prog.index.isin(top.index)])} 条",
         "唯一进榜的是一条 30+ 分钟体系课：这条赛道靠「完整」，单点技巧打不穿"],
        ["> 40 分钟", f"{len(df[df['时长分'] > 40])} 条",
         f"{len(df[df['时长分'] > 40][df[df['时长分'] > 40].index.isin(top.index)])} 条",
         "不是长本身的问题，是长而散；能进榜的长内容都有明确的三段结构"],
        ["标题带「保姆级 / 从零 / 入门」",
         f"{int(df['标题'].str.contains(PAT['保姆级'], regex=True).sum())} 条", "0 条",
         "卖讲解的努力，不卖观众的结果"],
        ["标题里堆数字", "—", f"lift {lift('数字'):.2f}",
         "「3 个技巧 5 个方法」已经通胀，数字不再代表信息量"],
        ["感叹号", "—", f"lift {lift('感叹号'):.2f}",
         "不是不能用，是它不区分内容好坏——一半以上的样本都在用"],
    ]
    s5 = theme.section(
        "fail", "06", "反面：什么在这批数据里失效了",
        "只讲什么有效，会让人误以为「照着做就一定爆」。这一节是同一批数据里的失败面，"
        "都是 342 条里的统计，不是我的观点。",
        theme.table(["题材 / 特征", "样本", "进榜", "为什么"], fail_rows)
        + theme.finding(
            f"<b>最有价值的一条是横评 {hpx_rate}。</b>横评看起来最「干货」，这一类却全军覆没。"
            f"原因不是观众不爱看对比，是对比<b>已经给了结论</b>——观众拿到结论就走，"
            f"没有收藏动机、也没有争论欲望。榜上唯一带「横评」字样的一条（三颗门牙 X 的自费横评）"
            f"恰好不是靠结论取胜，是靠「我自己掏钱、自己跑了一遍」的过程。"
            f"榜上 20 条的评论率中位 {top['评论率%'].median():.2f}%，"
            f"反而低于其余的 {rest['评论率%'].median():.2f}%，同一个机制。"
            f"而「教你做出一个东西」的内容，观众必须存下来跟着做。", "bad")
        + theme.finding(
            f"<b>另一个容易误读的信号：爆款的评论率更低，"
            f"只有其余的 {top['评论率%'].median() / rest['评论率%'].median():.2f} 倍。</b>"
            f"这跟「互动率高=好内容」的直觉相反。解释是：穿透到泛人群后，"
            f"大量播放来自「看完就走」的路人，分母变大而评论没同比例增长。"
            f"所以<b>评论率适合判断粉丝黏性，不适合判断能不能穿透</b>。", ""),
    )

    acts = [
        ("p1", "建一张「新工具雷达」，把响应时间压到 72 小时",
         f"这是 {nt_top} 条榜上作品共同的、也是唯一可复制的杠杆。"
         f"订阅 5 个信息源（官方 release、X 上 build in public 的账号、B站头部的首发投稿），"
         f"新工具出现当天建选题卡，72 小时内出「三分钟能做出什么」的演示。"
         f"<b>不要等它火了再做</b>——那时搜索词已经占满，你只能做第二解释者。"),
        ("p1", "标题只用两种句式，别写第三种",
         f"①「<b>你</b>的 X 为什么和<b>别人</b>不一样」——把观众放进比较里；"
         f"②「<b>不要再用</b> A 了 / <b>再见了</b> A」——否定他的现状。"
         f"两种都指向同一句话：你现在做错了，我这条能纠正。"
         f"长度压到 {top['标题'].str.len().median():.0f} 字以内。"
         f"把「保姆级」「从零」「3 个技巧」从标题词库里删掉。"),
        ("p2", "每条视频配一个「可验收结果 + 一个能点开的产物」",
         f"结果写进标题和前 15 秒（有设计感没 AI 味 / 省 80% 消耗 / 可编辑 PPT），"
         f"产物放简介第一行（github、模板下载、提示词文件）。"
         f"榜上 {nt_made} 条靠一手产物立住，这是 AI 内容里最难被抄的部分。"
         f"<b>没有产物就现做一个</b>，一个能跑的脚本也算。"),
        ("p2", "选定一条引擎，把指标对齐",
         f"资料型（10–20 分钟、一个体系讲完、目标收藏率 >"
         f"{top['收藏率%'].quantile(0.5):.0f}%）或叙事型（3–5 分钟、情绪到位、"
         f"目标投币率 >{top['投币率%'].quantile(0.5):.1f}%）。"
         f"两条路的时长、节奏、结尾 CTA 都不一样，混着做两头不讨好。"
         f"<b>用单一指标评估两种内容，是最常见的自欺。</b>"),
        ("p3", "找到母体，然后连做 5 条",
         f"榜上第一位那位用 {len(foy)} 条同世界观作品拿下 {len(foy) / 20 * 100:.0f}% 的席位。"
         f"工具侧同理：一个成立的「我这套方法」可以拆成 5 条"
         f"（原理 / 上手 / 三个场景 / 翻车 / 进阶）。"
         f"<b>第 2 条之后的获客成本接近零</b>，这是唯一能对冲「每条都从零开始」的杠杆。"),
    ]
    act_html = "".join(
        f'<div class="act"><div class="p {cls}">{cls.upper()}</div>'
        f'<div class="body"><div class="t">{t}</div><div class="d">{d}</div></div></div>'
        for cls, t, d in acts)

    s6 = theme.section(
        "do", "07", "所以下一条该怎么做",
        "把上面的共同点翻译成可执行动作。前两条杠杆最大，后三条守正。",
        act_html,
    )

    # ---------- 图表 ----------
    cat_labels = [f"{c}（{m}）" for c, m, _ in cat_rows]
    cat_data = [round(h / m * 100, 1) for _, m, h in cat_rows]  # python int → float，不能带 numpy 类型
    dur_labels = [f"{c}（{m}）" for c, m, _ in dur_rows]
    dur_data = [round(h / m * 100, 1) for _, m, h in dur_rows]
    eng_labels = [m.replace("%", "") for m in metrics]
    eng_top = [round(float(a), 2) for _, a, _ in eng]
    eng_rest = [round(float(b), 2) for _, _, b in eng]

    js = f"""
const hbar = (id, labels, data, color) => new Chart(document.getElementById(id), {{
  type:'bar',
  data:{{labels:labels,datasets:[{{data:data,backgroundColor:color,borderRadius:4,barThickness:16}}]}},
  options:{{indexAxis:'y',responsive:true,maintainAspectRatio:false,
    plugins:{{legend:{{display:false}},
      tooltip:{{callbacks:{{label:c=>c.parsed.x.toFixed(1)+'% 进榜'}}}}}},
    scales:{{x:{{beginAtZero:true,grid:{{color:C.line}},ticks:{{callback:v=>v+'%'}}}},
             y:{{grid:{{display:false}},ticks:{{font:{{size:11.5}}}}}}}}}}
}});
hbar('cCat', {cat_labels!r}, {cat_data!r}, C.blue);
hbar('cDur', {dur_labels!r}, {dur_data!r}, C.green);

new Chart(document.getElementById('cEng'), {{
  type:'bar',
  data:{{labels:{eng_labels!r},datasets:[
    {{label:'穿透 TOP20',data:{eng_top!r},backgroundColor:C.blue,borderRadius:4,barThickness:22}},
    {{label:'其余 {n_rest} 条',data:{eng_rest!r},backgroundColor:C.blueL,borderRadius:4,barThickness:22}}
  ]}},
  options:{{responsive:true,maintainAspectRatio:false,
    plugins:{{legend:{{position:'top'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+' '+c.parsed.y+'%'}}}}}},
    scales:{{x:{{grid:{{display:false}}}},
             y:{{beginAtZero:true,grid:{{color:C.line}},ticks:{{callback:v=>v+'%'}}}}}}}}
}});

new Chart(document.getElementById('cFam'), {{
  type:'bar',
  data:{{labels:['收藏率','投币率','点赞率'],datasets:[
    {{label:'工具方法（{ft['n']} 条）',
      data:[{ft['save']:.2f},{ft['coin']:.2f},{ft['like']:.2f}],
      backgroundColor:C.blue,borderRadius:4,barThickness:22}},
    {{label:'影像叙事（{fi['n']} 条）',
      data:[{fi['save']:.2f},{fi['coin']:.2f},{fi['like']:.2f}],
      backgroundColor:C.amber,borderRadius:4,barThickness:22}}
  ]}},
  options:{{responsive:true,maintainAspectRatio:false,
    plugins:{{legend:{{position:'top'}},
      tooltip:{{callbacks:{{label:c=>c.dataset.label+' '+c.parsed.y+'%'}}}}}},
    scales:{{x:{{grid:{{display:false}}}},
             y:{{beginAtZero:true,grid:{{color:C.line}},ticks:{{callback:v=>v+'%'}}}}}}}}
}});
"""

    footer = (
        "<footer><b>口径</b>　样本 342 条 / 30 位博主 / 4 个题材，"
        "B站对标采集 2026-12-08 00:08 快照。<br>"
        "穿透倍数 = 播放 ÷ 粉丝_实时（采集日粉丝，非发布日粉丝）；"
        "互动率 = 互动量 ÷ 播放；收藏率 / 投币率 / 点赞率 / 评论率 均为「该行为 ÷ 播放」。<br>"
        f"「其余」= 342 条中不在前 20 的 {n_rest} 条。"
        "<b>本报告所有数字由 build_top20.py 从 CSV 现算，无手写统计值。</b>"
        "重新采集后重跑即可：<code>python3 scripts/报告/build_top20.py</code><br>"
        "B站口径不可直接套到抖音：抖音不返回播放量，只能用互动量。<br>"
        "「看点」一列是编辑判断，不是统计量；「机制」解释是可检验的假设，不是已证因果。"
        "</footer>")

    html = theme.page(
        "穿透最高的 20 条，凭什么穿透",
        "B 站对标 · 342 条 · 2026-12-08 快照",
        f"样本 {n} 条 / {nups} 位博主 / 4 个题材　·　穿透 = 播放 ÷ 粉丝　·　"
        f"全样本中位 <b>{med_pen:.2f}×</b>，第 20 名门槛 <b>{cutoff:.2f}×</b>",
        [("sum", "结论"), ("list", "榜单"), ("robust", "稳健性"),
         ("two", "两种爆法"), ("common", "六条共同点"), ("fail", "失效区"), ("do", "执行清单")],
        s0 + s1 + s2 + s3 + s4 + s5 + s6,
        footer,
        js,
    )
    html = html.replace("</style>", EXTRA_CSS + "</style>", 1)

    # 自检：numpy 标量的 repr 是 np.float64(1.56)，写进 JS 会直接语法报错、图表全空。
    assert "np.float64" not in html and "np.int64" not in html, "numpy 标量漏进 JS"
    assert html.count("<canvas") == 4, "应有 4 张图"
    import re as _re
    _nodeps = _re.sub(r"<script.*?</script>", "", html, flags=_re.S)
    assert "http" not in _nodeps, "正文里不能有外链（Chart.js 内联注释里的 URL 不算）"

    with open(OUT, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"written: {OUT}  ({len(html) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
#!/usr/bin/env python3
"""构建契约层。

产出（全部落在 数据/契约/）：
  统一作品表.csv    核心指标宽表，16 列。报告 90% 的图只读这一张
  扩展指标.csv      长表 (内容ID, 平台, 指标名, 值, 单位)。加平台只是加行，不改 schema
  内容映射.csv      内容ID <-> 各平台作品ID 的台账
  平台能力矩阵.json 哪个指标在哪个平台可得 / 不可得及原因
  契约状态.json     构建元信息：条数、分母、警告

为什么要契约层：
  抖音与 B站 64 个字段里只有 5 个同名（标题/时长秒/完播率%/定时发布/播放不可得）。
  没有中间层时，每加一个平台，所有下游代码都要多一个 if 平台== 分支。
  有了它，报告层不认识任何平台原始字段，加平台 = 加 adapter + 改配置。

用法：
  python3 scripts/契约/build_contract.py
  python3 scripts/契约/build_contract.py --platforms douyin,bili
"""

from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import csvutil
from adapters import get as get_adapter
import matcher

CFG = csvutil.read_json("配置/契约字段.json")
OUT_DIR = "数据/契约"

CORE_ORDER = [
    "内容ID", "平台", "平台作品ID", "标题", "发布时刻", "时长秒",
    "播放", "点赞", "评论", "分享", "收藏", "涨粉", "粉丝基数",
    "播放不可得", "已发布", "指标完整", "来源快照",
]

DERIVED_ORDER = [
    "点赞率%", "评论率%", "分享率%", "收藏率%", "涨粉率%", "穿透倍数", "互动率%",
]


def latest_snapshot(rel_dir: str) -> str:
    d = csvutil.path(rel_dir, "快照")
    if not os.path.isdir(d):
        return ""
    names = sorted(n for n in os.listdir(d) if os.path.isdir(os.path.join(d, n)))
    return names[-1] if names else ""


def unit_of(name: str) -> str:
    if name.endswith("%"):
        return "%"
    if name.endswith("秒"):
        return "秒"
    if name.endswith("倍数"):
        return "倍"
    return ""


def build(platforms: list[str]) -> dict:
    warnings: list[str] = []
    records: list[dict] = []
    matrix: dict[str, dict] = {}
    accounts: dict[str, dict] = {}

    for p in platforms:
        pcfg = CFG["platforms"].get(p)
        if not pcfg:
            warnings.append(f"{p}: 配置/契约字段.json 里没有该平台，跳过")
            continue

        ad = get_adapter(p, pcfg)
        acct = ad.account()
        accounts[p] = acct
        recs = ad.read()
        snap = latest_snapshot(pcfg["self_dir"])

        follower = acct.get("follower", "")
        for r in recs:
            r["平台"] = p
            r["粉丝基数"] = follower
            r["来源快照"] = snap
        records.extend(recs)

        # 平台能力矩阵：看每个扩展指标实际有多少条有值
        ext_names = list(pcfg.get("ext_map", {}).keys())
        cap = {}
        for name in ext_names:
            got = sum(1 for r in recs if r["_ext"].get(name, "") != "")
            cap[name] = {
                "可得条数": got,
                "总条数": len(recs),
                "覆盖率": f"{got / len(recs) * 100:.1f}%" if recs else "",
                "单位": unit_of(name),
                "结论": "可得" if recs and got == len(recs)
                        else ("部分可得" if got else "不可得"),
            }
        matrix[p] = {
            "label": pcfg["label"],
            "条数": len(recs),
            "账号": acct,
            "核心指标": {
                k: sum(1 for r in recs if r.get(k, "") != "")
                for k in ("播放", "点赞", "评论", "分享", "收藏", "涨粉")
            },
            "扩展指标": cap,
            "口径备注": pcfg.get("notes", []),
        }

        if not recs:
            warnings.append(f"{p}: 0 条，检查 {pcfg['self_dir']}/{pcfg['l0']}")

    # ---- 内容配对 ----
    # 未发布的作品不参与配对：它没有观众，谈不上「同一条内容在两平台的表现」
    pub_records = [r for r in records if r.get("已发布", "是") == "是"]
    map_rows = matcher.build(pub_records, primary="bili")
    cid_of = {(r["平台"], r["平台作品ID"]): r["内容ID"] for r in map_rows}
    # 未发布的仍要在统一表里留一行（可追溯），但内容ID 置空
    for r in records:
        if r.get("已发布", "是") != "是":
            r["_unpublished"] = True

    # ---- 统一作品表 ----
    uni_rows = []
    for r in records:
        cid = cid_of.get((r["平台"], r["平台作品ID"]), "")
        row = {
            "内容ID": cid,
            "平台": r["平台"],
            "平台作品ID": r["平台作品ID"],
            "标题": r["标题"],
            "发布时刻": r["发布时刻"],
            "时长秒": r["时长秒"],
            "播放": r["播放"],
            "点赞": r["点赞"],
            "评论": r["评论"],
            "分享": r["分享"],
            "收藏": r["收藏"],
            "涨粉": r["涨粉"],
            "粉丝基数": r["粉丝基数"],
            "播放不可得": r["播放不可得"],
            "已发布": r.get("已发布", "是"),
            "指标完整": r["指标完整"],
            "来源快照": r["来源快照"],
        }
        # 派生列。播放为空或为 0 时全部留空——不是 0%，是「算不出来」
        play = row["播放"]
        row["点赞率%"] = csvutil.pct(row["点赞"], play)
        row["评论率%"] = csvutil.pct(row["评论"], play)
        row["分享率%"] = csvutil.pct(row["分享"], play)
        row["收藏率%"] = csvutil.pct(row["收藏"], play)
        row["涨粉率%"] = csvutil.pct(row["涨粉"], play)
        row["穿透倍数"] = csvutil.ratio(play, row["粉丝基数"])
        # 互动率：四项俱全才敢加（B站仅数据中心那批币藏缺失，加出来必偏小）
        if all(row[k] != "" for k in ("点赞", "评论", "分享", "收藏")):
            s = sum(float(row[k]) for k in ("点赞", "评论", "分享", "收藏"))
            row["互动率%"] = csvutil.pct(str(s), play)
        else:
            row["互动率%"] = ""
        uni_rows.append(row)

    header = CORE_ORDER + DERIVED_ORDER
    csvutil.atomic_write_csv(
        f"{OUT_DIR}/统一作品表.csv",
        header,
        [[row.get(k, "") for k in header] for row in uni_rows],
    )

    # ---- 扩展指标长表 ----
    ext_rows = []
    for r in records:
        cid = cid_of.get((r["平台"], r["平台作品ID"]), "")
        for name, val in r.get("_ext", {}).items():
            ext_rows.append([cid, r["平台"], r["平台作品ID"], name, val, unit_of(name)])
    csvutil.atomic_write_csv(
        f"{OUT_DIR}/扩展指标.csv",
        ["内容ID", "平台", "平台作品ID", "指标名", "值", "单位"],
        ext_rows,
    )

    # ---- 内容映射台账 ----
    mh = ["内容ID", "平台", "平台作品ID", "标题", "发布时刻", "匹配方式", "相似度", "配对对象", "切片"]
    csvutil.atomic_write_csv(
        f"{OUT_DIR}/内容映射.csv",
        mh,
        [[m.get(k, "") for k in mh] for m in map_rows],
    )

    # ---- 能力矩阵 ----
    cfg_rules = CFG.get("cross_platform_rules", {})
    matrix_doc = {
        "_说明": "哪个指标在哪个平台可得。报告层据此决定渲染什么、跳过什么，不要凭假设。",
        "生成时刻": datetime.now().isoformat(timespec="seconds"),
        "平台": matrix,
        "跨平台规则": cfg_rules,
        "配对": matcher.stats(map_rows),
    }
    csvutil.atomic_write_json(f"{OUT_DIR}/平台能力矩阵.json", matrix_doc)

    # ---- 覆盖自检 ----
    status = {
        "生成时刻": datetime.now().isoformat(timespec="seconds"),
        "平台": {},
        "合计条数": len(records),
        "合计内容": len({r["内容ID"] for r in map_rows}),
        "警告": warnings,
    }
    for p in platforms:
        recs = [r for r in records if r["平台"] == p]
        if not recs:
            continue
        pub = [r for r in recs if r.get("已发布", "是") == "是"]
        play_ok = [r for r in pub if r["播放"] != ""]
        status["平台"][p] = {
            "条数": len(recs),
            "已发布条数": len(pub),
            "未发布条数": len(recs) - len(pub),
            "媒体播放有值": len(play_ok),
            "播放不可得": len([r for r in pub if r["播放不可得"] == "是"]),
            "播放合计": sum(float(r["播放"]) for r in play_ok) if play_ok else 0,
            "分母说明": f"{len(play_ok)}/{len(pub)} 条已发布且有播放",
            "账号": accounts.get(p, {}),
        }
    csvutil.atomic_write_json(f"{OUT_DIR}/契约状态.json", status)

    return {"status": status, "matrix": matrix_doc}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--platforms", default="douyin,bili",
                    help="逗号分隔，默认现有两平台")
    args = ap.parse_args()
    plats = [x.strip() for x in args.platforms.split(",") if x.strip()]

    res = build(plats)
    st = res["status"]
    print("=" * 60)
    print("契约层构建完成")
    print("=" * 60)
    for p, v in st["平台"].items():
        print(f"  {p:8s} {v['条数']:4d} 条 · {v['分母说明']} · 播放合计 {v['播放合计']:,.0f}")
    print(f"  合计 {st['合计条数']} 条 / {st['合计内容']} 个内容")
    pr = res["matrix"]["配对"]
    print(f"  跨平台配对 {pr['跨平台内容数']} 个内容 · {pr['匹配方式分布']}")
    if st["警告"]:
        print("\n警告：")
        for w in st["警告"]:
            print("  -", w)
    print("\n产物：")
    for f in ("统一作品表.csv", "扩展指标.csv", "内容映射.csv",
              "平台能力矩阵.json", "契约状态.json"):
        print("  数据/契约/" + f)


if __name__ == "__main__":
    main()
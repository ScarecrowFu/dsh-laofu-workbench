#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""周更报告的数据层：只读 CSV / 快照，算「本期 vs 上期」「本周新片」。

两个约束（踩过，别再改）：
1. **本期与上期必须按快照目录取，不能按历史表取。**
   `数据/<x>/快照/YYYYMMDD_HHMM/` 一次采集一个目录，自带四件套；
   固定名文件只是「最近一次」的镜像，拿它当唯一来源就分不出上期。
2. **采集日 ≠ 报告日 必须能被识别出来。**
   本模块每个平台都回传 `采集日`，报告层照实写「这一节的数是 X 那次采集的」，
   绝不用「本周新增 0 条」冒充「这周没人发」。

口径纪律（与 README、数据落盘规范一致）：
· 近 30 天按**发布日**筛，统计这些作品的**累计**播放与涨粉
· 定时发布（发布时间晚于采集时刻）一律从窗口剔除，它是「还没发出去」，不是「发了没人看」
· 播放/涨粉取不到就是 None，不写 0
"""

from __future__ import annotations

import csv
import json
import os
import re
import statistics as st
from datetime import date, datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "数据")
REPORT = os.path.join(ROOT, "报告")
CFG = os.path.join(ROOT, "配置")

WINDOW = 30          # 复盘统一窗口（按发布日）
BREAK_PEN = 1.0      # 破圈：穿透倍数 ≥ 1×


# ---------------- 基础读 ----------------
def rd(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def rj(path: str) -> dict:
    if not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def num(x):
    """取不到 → None。绝不返回 0 冒充「平台给了 0」。"""
    try:
        if x is None or x == "":
            return None
        return float(x)
    except (TypeError, ValueError):
        return None


def dt_of(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s)[:19])
    except ValueError:
        return None


def fmt(v, nd=0):
    if v is None:
        return "—"
    return f"{v:,.0f}" if nd == 0 else f"{v:,.{nd}f}"


def sgn(v, nd=0):
    if v is None:
        return "—"
    return f"{v:+,.0f}" if nd == 0 else f"{v:+,.{nd}f}"


def med(vs):
    vs = [v for v in vs if v is not None]
    return round(st.median(vs), 3) if vs else None


# ---------------- 快照 ----------------
def snapshots(sub: str) -> list[tuple[str, str]]:
    """返回 [(YYYYMMDD, 目录名)]，按时间升序。"""
    d = os.path.join(DATA, sub, "快照")
    out = []
    if not os.path.isdir(d):
        return out
    for name in os.listdir(d):
        m = re.match(r"^(\d{8})_\d{4}$", name)
        if m and os.path.isdir(os.path.join(d, name)):
            out.append((m.group(1), name))
    return sorted(out)


def latest_two(sub: str):
    """(本期目录, 上期目录)。本期 = 目录名最大的那次真实采集。"""
    snaps = snapshots(sub)
    if not snaps:
        return None, None
    cur = snaps[-1]
    prev = snaps[-2] if len(snaps) >= 2 else None
    return cur, prev


def _guarded(sub: str, snap: str) -> bool:
    """被覆盖守卫拦下的快照不能当本期（它是失败留档）。"""
    st_ = rj(os.path.join(DATA, sub, "快照", snap, "采集状态.json"))
    return bool(st_.get("被守卫拦下"))


def pick_current(sub: str):
    """从新到旧找第一个「没被守卫拦下」的快照。"""
    snaps = snapshots(sub)
    for ds, name in reversed(snaps):
        if not _guarded(sub, name):
            return (ds, name)
    return None


def pick_prev(sub: str, cur_name: str):
    """本期之前、且没被守卫拦下的最近一次。"""
    snaps = snapshots(sub)
    before = [x for x in snaps if x[1] < cur_name]
    for ds, name in reversed(before):
        if not _guarded(sub, name):
            return (ds, name)
    return None


# ---------------- 本号 ----------------
SELF = {
    "douyin": {
        "label": "抖音", "dir": "douyin",
        "key": "作品指纹", "pub": "发布时间",
        "play": "播放量", "fans": "净涨粉",
        "like": "点赞数", "cmt": "评论数", "fav": "收藏数", "share": "分享数",
        "sched": "定时发布",
    },
    "bili": {
        "label": "B 站", "dir": "bili",
        "key": "bvid", "pub": "发布",
        "play": "播放", "fans": "涨粉",
        "like": "点赞", "cmt": "评论", "fav": "收藏", "share": "分享",
        "sched": "定时发布",
    },
}


def self_rows(plat: str, snap_name: str | None = None) -> list[dict]:
    cfg = SELF[plat]
    if snap_name:
        p = os.path.join(DATA, cfg["dir"], "快照", snap_name, "作品清单.csv")
    else:
        p = os.path.join(DATA, cfg["dir"], "作品清单.csv")
    return rd(p)


def self_account(plat: str, snap_name: str | None = None) -> dict:
    """账号级快照。字段名两个平台不一样，这里统一成 follower/fetched_at。"""
    cfg = SELF[plat]
    if snap_name:
        p = os.path.join(DATA, cfg["dir"], "快照", snap_name, "账号.json")
    else:
        p = os.path.join(DATA, cfg["dir"], "账号.json")
    a = rj(p)
    if not a:
        return {}
    return {
        "follower": num(a.get("follower") or a.get("fans") or a.get("粉丝")),
        "nick": a.get("nick") or a.get("uname") or "",
        "fetched_at": a.get("fetched_at") or "",
        "raw": a,
    }


def is_sched(r: dict, plat: str, now: datetime) -> bool:
    """定时发布：显式标了「是」，或发布时间晚于采集时刻。"""
    cfg = SELF[plat]
    if (r.get(cfg["sched"]) or "").strip() == "是":
        return True
    t = dt_of(r.get(cfg["pub"]))
    return bool(t and t > now + timedelta(minutes=1))


def self_month(plat: str, rows: list[dict], days: int = WINDOW,
               now: datetime | None = None) -> dict:
    """近 N 天（按发布日）作品口径。定时发布剔除。"""
    cfg = SELF[plat]
    now = now or datetime.now()
    cut = (now.date() - timedelta(days=days))
    win, sched = [], []
    for r in rows:
        t = dt_of(r.get(cfg["pub"]))
        if not t:
            continue
        if is_sched(r, plat, now):
            sched.append(r)
            continue
        if t.date() >= cut:
            win.append(r)
    play = sum(num(r.get(cfg["play"])) or 0 for r in win)
    fans = sum(num(r.get(cfg["fans"])) or 0 for r in win)
    likes = sum(num(r.get(cfg["like"])) or 0 for r in win)
    n_play = len([r for r in win if num(r.get(cfg["play"])) is not None])
    return {
        "条数": len(win), "有播放条数": n_play,
        "播放": play, "涨粉": fans, "点赞": likes,
        "万播涨粉": round(fans / play * 10000, 1) if play else None,
        "剔除定时": len(sched), "窗口起": cut.isoformat(),
        "rows": win,
    }


def self_gap(plat: str, rows: list[dict], now: datetime | None = None) -> dict:
    """空窗天数 —— 只算已发布的，定时发布不算「发过了」。"""
    cfg = SELF[plat]
    now = now or datetime.now()
    ds = []
    for r in rows:
        t = dt_of(r.get(cfg["pub"]))
        if t and not is_sched(r, plat, now):
            ds.append(t.date())
    if not ds:
        return {"空窗": None, "最新": None, "最早": None}
    return {"空窗": (now.date() - max(ds)).days,
            "最新": max(ds).isoformat(), "最早": min(ds).isoformat()}


def week_cmp(plat: str, now: datetime | None = None) -> dict | None:
    """本期 vs 上期，按快照目录取。新片 = 上期没有的作品。"""
    cur = pick_current(SELF[plat]["dir"])
    if not cur:
        return None
    prev = pick_prev(SELF[plat]["dir"], cur[1])
    cfg = SELF[plat]
    cur_rows = self_rows(plat, cur[1])
    cur_ds = rj(os.path.join(DATA, cfg["dir"], "快照", cur[1], "采集状态.json"))
    out = {
        "本期采集日": cur_ds.get("采集日") or cur[0],
        "本期快照": cur[1],
        "本期条数": len(cur_rows),
        "上期采集日": None, "上期快照": None,
        "可比重": False,
    }
    if not prev:
        out["本期"] = _agg(cur_rows, plat)
        return out
    prev_rows = self_rows(plat, prev[1])
    prev_ds = rj(os.path.join(DATA, cfg["dir"], "快照", prev[1], "采集状态.json"))
    out["上期采集日"] = prev_ds.get("采集日") or prev[0]
    out["上期快照"] = prev[1]
    out["上期条数"] = len(prev_rows)
    out["可比重"] = True

    k = cfg["key"]
    pm = {r.get(k): r for r in prev_rows if r.get(k)}
    cm = {r.get(k): r for r in cur_rows if r.get(k)}
    new = [cm[x] for x in cm if x not in pm]
    gone = [pm[x] for x in pm if x not in cm]
    both = [x for x in cm if x in pm]

    a_cur, a_prev = _agg(cur_rows, plat), _agg(prev_rows, plat)
    new_play = sum(num(r.get(cfg["play"])) or 0 for r in new)
    new_fans = sum(num(r.get(cfg["fans"])) or 0 for r in new)
    old_play = sum((num(cm[x].get(cfg["play"])) or 0) - (num(pm[x].get(cfg["play"])) or 0)
                   for x in both)
    old_fans = sum((num(cm[x].get(cfg["fans"])) or 0) - (num(pm[x].get(cfg["fans"])) or 0)
                   for x in both)

    acc_cur = self_account(plat, cur[1])
    acc_prev = self_account(plat, prev[1])
    out.update({
        "本期": a_cur, "上期": a_prev,
        "新片": new, "消失": gone, "存量条数": len(both),
        "新片播放": new_play, "新片涨粉": new_fans,
        "存量播放增量": old_play, "存量涨粉增量": old_fans,
        "播放增量": a_cur["播放"] - a_prev["播放"],
        "涨粉增量": a_cur["涨粉"] - a_prev["涨粉"],
        "粉丝上期": acc_prev.get("follower"), "粉丝本期": acc_cur.get("follower"),
        "粉丝增量": (acc_cur.get("follower") - acc_prev.get("follower")
                     if acc_cur.get("follower") is not None
                     and acc_prev.get("follower") is not None else None),
    })
    return out


def _agg(rows: list[dict], plat: str) -> dict:
    cfg = SELF[plat]
    return {
        "条数": len(rows),
        "播放": sum(num(r.get(cfg["play"])) or 0 for r in rows),
        "涨粉": sum(num(r.get(cfg["fans"])) or 0 for r in rows),
        "点赞": sum(num(r.get(cfg["like"])) or 0 for r in rows),
    }


# ---------------- 对标 ----------------
PEER = {
    "bili": {
        "label": "B 站", "dir": "bili-对标",
        "key": "bvid", "pub": "发布",
        "play": "播放", "like": "点赞", "fans": "粉丝_实时",
        "pen": "穿透倍数", "up": "博主",
    },
    "youtube": {
        "label": "YouTube", "dir": "youtube-对标",
        "key": "videoId", "pub": "发布",
        "play": "播放", "like": "点赞", "fans": "订阅",
        "pen": "穿透倍数", "up": "博主",
    },
}


def peer_csv(plat: str, snap_name: str | None = None) -> list[dict]:
    cfg = PEER[plat]
    p = (os.path.join(DATA, cfg["dir"], "快照", snap_name, "视频清单.csv")
         if snap_name else os.path.join(DATA, cfg["dir"], "视频清单.csv"))
    return rd(p)


def peer_state(plat: str, snap_name: str | None = None) -> dict:
    cfg = PEER[plat]
    p = (os.path.join(DATA, cfg["dir"], "快照", snap_name, "采集状态.json")
         if snap_name else os.path.join(DATA, cfg["dir"], "采集状态.json"))
    return rj(p)


def peer_week(plat: str) -> dict:
    """对标本周新片：本期 vs 上期，按快照目录。"""
    cfg = PEER[plat]
    cur = pick_current(cfg["dir"])
    if not cur:
        return {}
    prev = pick_prev(cfg["dir"], cur[1])
    cur_rows = peer_csv(plat, cur[1])
    cur_st = peer_state(plat, cur[1])
    out = {
        "采集日": cur_st.get("采集日") or cur[0],
        "快照": cur[1],
        "条数": len(cur_rows),
        "博主位": len({r.get(cfg["up"]) for r in cur_rows if r.get(cfg["up"])}),
        "目标位数": cur_st.get("目标位数") or cur_st.get("目标频道数"),
        "失败条数": cur_st.get("失败条数"),
        "有上期": bool(prev),
        "新片": [],
    }

    # 今天有没有「尝试过但被守卫拦下」的快照 → 这一路本期实际没采到
    today = datetime.now().strftime("%Y%m%d")
    blocked = []
    for ds, name in snapshots(cfg["dir"]):
        if ds != today:
            continue
        g = rj(os.path.join(DATA, cfg["dir"], "快照", name, "采集状态.json"))
        if g.get("被守卫拦下"):
            blocked.append({"快照": name, "原因": g.get("触发原因") or [],
                            "本次条数": g.get("本次条数"),
                            "失败条数": g.get("失败条数")})
    out["今日被拦"] = blocked
    out["本期实际未采"] = bool(blocked) and (cur_st.get("采集日") or cur[0]) != today

    pen_of = lambda r: num(r.get(cfg["pen"]))
    out["穿透中位"] = med([pen_of(r) for r in cur_rows])
    out["播放中位"] = med([num(r.get(cfg["play"])) for r in cur_rows])
    lk = [num(r.get(cfg["like"])) for r in cur_rows]
    out["点赞覆盖"] = f"{len([x for x in lk if x is not None])}/{len(cur_rows)}"
    out["点赞覆盖率"] = (len([x for x in lk if x is not None]) / len(cur_rows)
                     if cur_rows else None)

    if prev:
        out["上期采集日"] = rj(os.path.join(DATA, cfg["dir"], "快照", prev[1],
                                          "采集状态.json")).get("采集日") or prev[0]
        prev_rows = peer_csv(plat, prev[1])
        k = cfg["key"]
        pm = {r.get(k) for r in prev_rows if r.get(k)}
        new = [r for r in cur_rows if r.get(k) and r.get(k) not in pm]
        out["新片"] = new
        out["上期条数"] = len(prev_rows)
        out["破圈"] = [r for r in new if (pen_of(r) or 0) >= BREAK_PEN]
    return out


def peer_fail_detail(plat: str) -> dict:
    """本次快照的失败明细（对标侧 0 条才算全采到）。"""
    cfg = PEER[plat]
    cur = pick_current(cfg["dir"])
    if not cur:
        return {"失败": None, "明细": []}
    d = rj(os.path.join(DATA, cfg["dir"], "快照", cur[1], "采集失败.json"))
    items = d if isinstance(d, list) else []
    return {"失败": len(items), "明细": items, "快照": cur[1]}


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")
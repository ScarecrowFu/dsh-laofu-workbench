"""B站适配器。

上游：数据/bili/作品清单.csv（L0，30 字段，269 条）
    数据/bili/账号.json

口径要点（来自《数据落盘规范》第十节）：
  1. 来源=仅数据中心 的 71 条是付费/充电专属分集：只有点赞与评论，
     投币/收藏/分享/弹幕整个字段不存在。这类行的 互动量 必须留空，
     不能把缺失项当 0 加起来——否则合计系统性偏小，而且偏小的恰好是付费内容。
  2. 播放不可得=是 的 2 条，播放列必须留空（L0 已标，这里兜一次）。
  3. 有 1 条『通过审核，等待发布』，必须标 已发布="" 剔出分母。
  4. 投币 是 B站独有的原生强指标，对工具类内容比点赞更能反映价值，
     放进 ext 供平台侧报告使用，绝不参与跨平台横比。
"""

from __future__ import annotations

import csvutil
from .base import Adapter, published_flag


class BiliAdapter(Adapter):
    platform = "bili"
    label = "B站"

    L0 = "数据/bili/作品清单.csv"
    ACCT = "数据/bili/账号.json"

    # 这四项任一缺失 -> 互动量留空（规范 10.2）
    INTER = ("点赞", "投币", "收藏", "评论")

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def account(self) -> dict:
        a = csvutil.read_json(self.ACCT)
        return {
            "follower": csvutil.cell(a, "follower"),
            "fetched_at": csvutil.cell(a, "fetched_at"),
            "nick": csvutil.cell(a, "uname"),
            "n_works": csvutil.cell(a, "n_works"),
        }

    def read(self) -> list[dict]:
        rows = csvutil.read_csv(self.L0)
        m = self.cfg["map"]
        ext_map = self.cfg.get("ext_map", {})
        rule = self.cfg.get("published_rule")
        out = []

        for r in rows:
            rec = {k: "" for k in
                   ("平台作品ID", "标题", "发布时刻", "时长秒",
                    "播放", "点赞", "评论", "分享", "收藏", "涨粉",
                    "播放不可得", "已发布", "指标完整")}

            for dst, src in m.items():
                if dst in ("时长秒", "播放", "点赞", "评论", "分享", "收藏", "涨粉"):
                    rec[dst] = csvutil.num(r, src)
                else:
                    rec[dst] = csvutil.cell(r, src)

            rec["已发布"] = published_flag(r, rule)

            if rec["播放不可得"] == "是":
                rec["播放"] = ""

            ext = {}
            for name, s in ext_map.items():
                ext[name] = csvutil.smart(r, s)

            # 互动量：四项缺一即留空。来源=仅数据中心 时币藏不存在，必然触发。
            if all(csvutil.cell(r, k) != "" for k in self.INTER):
                ext["互动量"] = csvutil.num(r, "互动量")
            else:
                ext["互动量"] = ""
                if not rec["指标完整"]:
                    rec["指标完整"] = "缺互动明细"

            rec["_ext"] = ext
            rec["来源"] = csvutil.cell(r, "来源")
            out.append(rec)

        return out
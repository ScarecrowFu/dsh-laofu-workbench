"""抖音适配器。

上游：数据/douyin/作品清单.csv（L0，34 字段）
    数据/douyin/账号.json

口径要点（来自《数据落盘规范》第三、四节）：
  1. 播放量 有 23 条不可得，判据已由采集层落地为 播放不可得=是。
     本适配器不重算判据，只信任该标记——判据改动应该改采集层，不该在下游各写一遍。
  2. 指标完整=简版 的 10 条只有 9 个浅层字段，其 ext 指标全空是正常的。
  3. 净涨粉 是「吸粉量 - 脱粉量」，与 B站的「涨粉」语义一致，都表示该作品的净贡献。
  4. 抖音 208 条全部 作品状态=2，即全部已发布；但仍按配置判定，不写死。
"""

from __future__ import annotations

import csvutil
from .base import Adapter, published_flag


class DouyinAdapter(Adapter):
    platform = "douyin"
    label = "抖音"

    L0 = "数据/douyin/作品清单.csv"
    ACCT = "数据/douyin/账号.json"

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def account(self) -> dict:
        a = csvutil.read_json(self.ACCT)
        return {
            "follower": csvutil.cell(a, "follower"),
            "fetched_at": csvutil.cell(a, "fetched_at"),
            "nick": csvutil.cell(a, "nick"),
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

            # 播放不可得=是 时，播放列必须留空。采集层偶尔会把原始 0 带下来，
            # 这里再兜一次，保证下游看到空就知道不能用。
            if rec["播放不可得"] == "是":
                rec["播放"] = ""

            rec["_ext"] = {}
            for name, src in ext_map.items():
                rec["_ext"][name] = csvutil.smart(r, src)

            out.append(rec)

        return out
"""适配器基类约定。

加一个新平台（小红书 / 快手）只需要在本目录下新增一个 <platform>.py，
实现 read() 与 account()，然后在 配置/契约字段.json 的 platforms 段登记。
主流程 build_contract.py 不认识任何平台特定字段。

read() 必须返回 list[dict]，每个 dict 含契约 core 的全部列（取不到就是 ""）。
平台特异指标放 rec["_ext"]，类型为 dict。
"""

from __future__ import annotations

CORE = [
    "平台作品ID", "标题", "发布时刻", "时长秒",
    "播放", "点赞", "评论", "分享", "收藏", "涨粉",
    "播放不可得", "已发布", "指标完整",
]


def published_flag(row: dict, rule: dict | None) -> str:
    """按配置判定「已发布」。

    为什么单独一列：未发布的作品会被 0 播放污染所有分母。
    B站实测有 1 条「通过审核，等待发布」，它进了作品清单但没有播放。
    若只靠 播放不可得 判断，这条会被当成「平台不返回播放」，于是被算进分母。

    判据用「未发布黑名单」而不是「已发布白名单」，理由：
    B站有 71 条 状态为空（付费/充电专属），它们确实在统计播放，必须算已发布。
    白名单会把这 71 条误杀——这是本轮实测踩到的真坑。
    """
    if not rule:
        return "是"
    col = rule.get("col")
    bad = rule.get("unpublished") or []
    v = (row.get(col) or "").strip()
    return "" if v in bad else "是"


class Adapter:
    platform = ""
    label = ""

    def read(self) -> list[dict]:
        """返回契约化的作品列表。"""
        raise NotImplementedError

    def account(self) -> dict:
        """返回账号信息：至少含 follower 与 fetched_at。"""
        raise NotImplementedError
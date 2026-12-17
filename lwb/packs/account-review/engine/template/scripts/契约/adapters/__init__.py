from __future__ import annotations

import importlib

REGISTRY = {
    "douyin": ("adapters.douyin", "DouyinAdapter"),
    "bili": ("adapters.bili", "BiliAdapter"),
}


def get(platform: str, cfg: dict):
    """按平台名取适配器。加平台 = REGISTRY 加一行 + 新增文件。"""
    if platform not in REGISTRY:
        raise KeyError(
            f"未注册的平台 {platform}。加平台请：\n"
            f"  1. 新增 scripts/契约/adapters/{platform}.py\n"
            f"  2. 在 adapters/__init__.py 的 REGISTRY 登记\n"
            f"  3. 在 配置/契约字段.json 的 platforms 段填写 map / ext_map"
        )
    mod, cls = REGISTRY[platform]
    m = importlib.import_module(mod, package=__package__)
    return getattr(m, cls)(cfg)
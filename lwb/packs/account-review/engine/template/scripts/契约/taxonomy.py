"""标题分类：一级类型 + 二级角度。

唯一权威实现。analyze_compare.py 与报告层都调这里，
不允许在别处再写一份正则——上一版就是报告里抄了一遍，
两套规则给出两个答案，排查花了一整天。

判定顺序是整个分类里最关键的部分（`具体动作 > 抽象概念`）：
  「Vibe Coding 零基础入门」既含「入门」又含「从零」，
  若科普优先就会抢走这条明明属于教程的作品。
  初版用「实测→科普→教程」的顺序，25/185 = 13.5% 被判错，
  足以把「教程 vs 科普」的结论翻过来。改顺序前先跑 check 脚本。
"""

from __future__ import annotations

import re

# 一级：实测 > 教程 > 科普 > 其他
PAT_MEASURE = re.compile(r"实测|横评|对比|vs|跑分|评测|首发|发布[:：]|上手", re.I)
PAT_TUTORIAL = re.compile(
    r"教程|保姆级|从0|从零|全流程|手把手|攻略|搭建|怎么做|带你|学会|实战|"
    r"安装|部署|跑通|从入门到", re.I)
PAT_CONCEPT = re.compile(
    r"是什么|为什么|怎么理解|科普|本质|原理|底层|拆解|讲透|到底是什么|什么是", re.I)

# 二级：在类型内部再分角度
PAT_TEXTBOOK = re.compile(
    r"机器学习|深度学习|神经网络|梯度|损失函数|过拟合|注意力机制|"
    r"Embedding|向量|RAG|微调|指令微调|对齐|语义|训练|算法|"
    r"数据(给|没有|模型)|聚类|扩散模型|推理成本", re.I)
PAT_SOFTWARE_MENU = re.compile(
    r"【SD|【Stable|Stable Diffusion|Midjourney|WebUI|采样器|调度器|"
    r"CheckPoint|VAE|Lora|HypernetWork|插件安装|提示词使用技巧|"
    r"指令详解|高分辨率|主界面设置|本地安装部署", re.I)


def kind_of(title: str) -> str:
    t = title or ""
    if PAT_MEASURE.search(t):
        return "实测/横评"
    if PAT_TUTORIAL.search(t):
        return "实操教程"
    if PAT_CONCEPT.search(t):
        return "概念科普"
    return "其他"


def angle_of(kind: str, title: str) -> str | None:
    t = title or ""
    if kind == "概念科普":
        return "教科书型" if PAT_TEXTBOOK.search(t) else "新概念型"
    if kind == "实操教程":
        return "软件功能说明书型" if PAT_SOFTWARE_MENU.search(t) else "变现玩法实战型"
    return None


def classify(rows: list[dict], title_key: str = "标题") -> None:
    """就地打上 类型 / 角度 两个字段。"""
    for r in rows:
        k = kind_of(r.get(title_key, ""))
        r["类型"] = k
        r["角度"] = angle_of(k, r.get(title_key, ""))
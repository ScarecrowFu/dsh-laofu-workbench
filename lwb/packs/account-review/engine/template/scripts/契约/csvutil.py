"""契约层公共工具。

只做三件事：读 CSV、按规范取值、原子写盘。
取值函数严格遵循《数据落盘规范》二·1：
  字段不存在 / null / 空串 -> ""；有值（含 0）-> 原值。
绝不用 Number(x || 0)。
"""

from __future__ import annotations

import csv
import json
import os
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def path(*parts: str) -> str:
    return os.path.join(ROOT, *parts)


def read_csv(rel: str) -> list[dict]:
    p = path(rel)
    if not os.path.exists(p):
        return []
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def read_json(rel: str) -> dict:
    p = path(rel)
    if not os.path.exists(p):
        return {}
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def cell(row: dict, key: str) -> str:
    """按规范取值：不存在 / None / 空串 -> ""；有值 -> 原值（保留字符串 '0'）。"""
    if not row or key is None:
        return ""
    v = row.get(key)
    if v is None:
        return ""
    s = str(v).strip()
    return s


def num(row: dict, key: str) -> str:
    """数值列取值。非空且能解析才返回规范化数字串，否则返回 ""。

    这里的关键是：'0' 是有效值，必须原样返回 '0'，不能变成空。
    """
    s = cell(row, key)
    if s == "":
        return ""
    try:
        f = float(s.replace(",", ""))
    except ValueError:
        return ""
    if f == int(f):
        return str(int(f))
    return f"{f:.4f}".rstrip("0").rstrip(".")


def smart(row: dict, key: str) -> str:
    """扩展指标取值：能当数字就规范化数字，否则保留原字符串。

    用途是 ext_map 这种『一列里既有 45.2 又有 both』的场景。
    判定靠试算，不靠列名猜——猜名字（如以 % 结尾）迟早会漏。
    """
    s = cell(row, key)
    if s == "":
        return ""
    try:
        f = float(s.replace(",", ""))
    except ValueError:
        return s
    if f == int(f):
        return str(int(f))
    return f"{f:.4f}".rstrip("0").rstrip(".")


def atomic_write_csv(rel: str, header: list[str], rows: list[list], note: str = "") -> str:
    """写 -> .tmp -> rename。写到一半崩掉也不会留半截文件冒充正常文件。"""
    p = path(rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(p), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.writer(f)
            w.writerow(header)
            w.writerows(rows)
        os.replace(tmp, p)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
    return p


def atomic_write_json(rel: str, obj: dict) -> str:
    p = path(rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(p), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, indent=1)
            f.write("\n")
        os.replace(tmp, p)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
    return p


def pct(numer: str, denom: str, scale: float = 100.0) -> str:
    """算率。分母为空或 0 一律留空——不是 0%，是「算不出来」。"""
    if numer == "" or denom == "":
        return ""
    try:
        n, d = float(numer), float(denom)
    except ValueError:
        return ""
    if d == 0:
        return ""
    v = n / d * scale
    return f"{v:.4f}".rstrip("0").rstrip(".")


def ratio(numer: str, denom: str) -> str:
    if numer == "" or denom == "":
        return ""
    try:
        n, d = float(numer), float(denom)
    except ValueError:
        return ""
    if d == 0:
        return ""
    return f"{n / d:.4f}".rstrip("0").rstrip(".")
#!/usr/bin/env python3
"""报告总入口。

顺序：
  1. 构建契约层（数据/契约/）
  2. 渲染 报告/账号总览.html
  3. 渲染 各平台报告

加一个平台的完整动作：
  a. 写 scripts/契约/adapters/<platform>.py
  b. 在 adapters/__init__.py 的 REGISTRY 登记
  c. 在 配置/契约字段.json 的 platforms 段填 map / ext_map / peers
  d. 写 scripts/报告/r_<platform>.py
  e. 在下面 REGISTRY 里加一行
其余部分（契约层、总览、报告骨架、图表组件）都不用改。

用法：
  python3 scripts/报告/build_report.py                 # 全部
  python3 scripts/报告/build_report.py --only overview  # 只出总览
  python3 scripts/报告/build_report.py --only douyin,bili
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

REGISTRY = {
    "overview": ("r_overview", "报告/账号总览.html"),
    "douyin": ("r_douyin", "报告/平台_抖音.html"),
    "bili": ("r_bili", "报告/平台_B站.html"),
    "topics": ("r_topics", "报告/对标选题报告.html"),
    # ---- 周更两份（带「本周对比」/「本周新片」）----
    "review": ("r_weekly_review", "报告/全平台账号复盘_{stamp}.html"),
    "peers": ("r_weekly_peers", "报告/对标博主数据分析_{stamp}.html"),
}


def run_contract(platforms: list[str]) -> bool:
    script = os.path.join(ROOT, "scripts", "契约", "build_contract.py")
    print("─" * 62)
    print("① 构建契约层")
    r = subprocess.run([sys.executable, script, "--platforms", ",".join(platforms)],
                       cwd=ROOT, capture_output=True, text=True)
    print(r.stdout.strip())
    if r.returncode != 0:
        print("契约层构建失败：")
        print(r.stderr.strip()[-2000:])
        return False
    return True


def run_report(key: str) -> dict:
    import importlib
    mod_name, out = REGISTRY[key]
    out = out.format(stamp=time.strftime("%Y%m%d"))
    mod = importlib.import_module(mod_name)
    t0 = time.time()
    path, info = mod.build(out)
    info["耗时"] = round(time.time() - t0, 2)
    return {"key": key, "path": path, **info}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="",
                    help="逗号分隔：overview / douyin / bili / topics / review / peers"
                         "；不填=全部（含周更两份）")
    ap.add_argument("--weekly", action="store_true",
                    help="只出周更两份（全平台账号复盘 + 对标博主数据分析）")
    ap.add_argument("--skip-contract", action="store_true",
                    help="跳过契约层构建（调试报告样式时用）")
    args = ap.parse_args()

    if args.weekly:
        keys = ["review", "peers"]
    else:
        keys = [x.strip() for x in args.only.split(",") if x.strip()] or list(REGISTRY)
    bad = [k for k in keys if k not in REGISTRY]
    if bad:
        print("未知报告：", bad, "可选：", list(REGISTRY))
        return 1

    # A partial report (e.g. --only bili) must still build the contract from
    # every self-account platform that has a snapshot; otherwise it silently
    # drops the other platform rows from 内容映射.csv.
    available = [p for p in ("douyin", "bili") if os.path.exists(os.path.join(ROOT, "数据", p, "采集状态.json"))]
    platforms = available or [k for k in keys if k in ("douyin", "bili")] or ["douyin", "bili"]

    if not args.skip_contract:
        if not run_contract(platforms):
            return 2

    print("\n② 渲染报告")
    results = []
    for k in keys:
        try:
            r = run_report(k)
            results.append(r)
            print(f"  ✔ {r['path']}  {r['字节']:,} 字节 · {r['耗时']}s")
        except Exception as e:
            print(f"  ✘ {k}: {type(e).__name__}: {e}")
            import traceback
            traceback.print_exc()
            return 3

    print("\n③ 自检")
    ok = True
    for r in results:
        p = os.path.join(ROOT, r["path"])
        if not os.path.exists(p):
            print(f"  ✘ 文件不存在：{r['path']}")
            ok = False
            continue
        with open(p, encoding="utf-8") as f:
            html = f.read()
        checks = {
            "有 canvas": "canvas" in html,
            "内联 chart": "Chart.register" in html or "Chart.defaults" in html,
            "无外链脚本": 'src="http' not in html,
            "有页脚口径": "报告口径" in html,
        }
        bad = [k for k, v in checks.items() if not v]
        if bad:
            print(f"  ✘ {r['path']} 未通过：{bad}")
            ok = False
        else:
            print(f"  ✔ {r['path']} 通过")
    return 0 if ok else 4


if __name__ == "__main__":
    sys.exit(main())
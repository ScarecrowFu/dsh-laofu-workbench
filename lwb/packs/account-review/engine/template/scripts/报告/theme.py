"""HTML 组件与样式。

沿用原《抖音账号诊断报告》的视觉基线（白底 + 蓝色点缀、PingFang/雅黑、等宽数字），
因为那是已经确认过的观感，不另起一套。（那份旧报告已归档到
归档/20261207_全面重做前/报告/，只读参考，不再参与构建。）

设计约束：
  - 单文件离线可用：Chart.js 内联，无外链
  - 图表一律用 Chart.js 真实 canvas，不用截图
  - 每个图表容器 id 必须以 c 开头，便于自检脚本抓取
"""

from __future__ import annotations

import os

VENDOR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_vendor", "chart.umd.js")

CSS = """
:root{
  --blue:#2563eb; --blue-d:#1d4ed8; --blue-l:#eff6ff; --blue-m:#bfdbfe;
  --ink:#0f172a; --ink2:#334155; --ink3:#64748b; --ink4:#94a3b8;
  --line:#e2e8f0; --bg:#ffffff; --bg2:#f8fafc;
  --red:#dc2626; --red-l:#fef2f2; --amber:#d97706; --amber-l:#fffbeb;
  --green:#059669; --green-l:#ecfdf5; --purple:#7c3aed;
  --mono:'SF Mono',ui-monospace,Menlo,Consolas,monospace;
}
*{margin:0;padding:0;box-sizing:border-box}
html{scroll-behavior:smooth}
body{font-family:"PingFang SC","Microsoft YaHei","Helvetica Neue",Arial,sans-serif;
  background:var(--bg2);color:var(--ink);line-height:1.75;
  -webkit-font-smoothing:antialiased;font-size:15px}
.wrap{max-width:1120px;margin:0 auto;background:var(--bg);min-height:100vh;
  box-shadow:0 0 60px rgba(15,23,42,.06)}
header{padding:56px 56px 40px;border-bottom:1px solid var(--line);position:relative;overflow:hidden}
header::before{content:'';position:absolute;top:-120px;right:-80px;width:360px;height:360px;
  background:radial-gradient(circle,rgba(37,99,235,.09),transparent 70%);border-radius:50%}
.eyebrow{font-size:12px;letter-spacing:.18em;color:var(--blue);font-weight:600;
  text-transform:uppercase;margin-bottom:14px}
h1{font-size:32px;font-weight:700;letter-spacing:-.02em;margin-bottom:10px;line-height:1.3}
.sub{color:var(--ink3);font-size:14px}
.sub b{color:var(--ink2);font-weight:600}
nav{position:sticky;top:0;z-index:50;background:rgba(255,255,255,.94);
  backdrop-filter:blur(14px);border-bottom:1px solid var(--line);padding:0 56px}
nav ul{display:flex;gap:4px;list-style:none;overflow-x:auto;scrollbar-width:none}
nav ul::-webkit-scrollbar{display:none}
nav a{display:block;padding:15px 14px;font-size:13.5px;color:var(--ink3);
  text-decoration:none;white-space:nowrap;border-bottom:2px solid transparent;
  transition:.15s;font-weight:500}
nav a:hover{color:var(--blue)}
nav a.on{color:var(--blue);border-bottom-color:var(--blue);font-weight:600}
section{padding:52px 56px;border-bottom:1px solid var(--line);
  scroll-margin-top:64px}   /* sticky 导航高 56px，留 8px 余量，跳转后标题不被盖住 */
section:last-of-type{border-bottom:none}
.h2{display:flex;align-items:baseline;gap:12px;margin-bottom:8px}
.h2 .num{font-family:var(--mono);font-size:13px;color:var(--blue);font-weight:600;
  background:var(--blue-l);padding:2px 9px;border-radius:5px}
h2{font-size:23px;font-weight:700;letter-spacing:-.01em}
.lead{color:var(--ink3);font-size:14.5px;margin-bottom:28px;max-width:780px}
.lead b{color:var(--ink2)}
h3{font-size:16.5px;font-weight:600;margin:34px 0 14px;color:var(--ink)}
h3:first-of-type{margin-top:0}
.kpis{display:grid;grid-template-columns:repeat(var(--kn,4),1fr);gap:1px;background:var(--line);
  border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-bottom:26px}
.kpi{background:#fff;padding:20px 18px}
.kpi .lab{font-size:11.5px;color:var(--ink3);margin-bottom:8px;letter-spacing:.02em}
.kpi .val{font-family:var(--mono);font-size:25px;font-weight:600;
  letter-spacing:-.03em;line-height:1.1}
.kpi .val small{font-size:13px;font-weight:500;color:var(--ink3);margin-left:2px}
.kpi .note{font-size:11.5px;color:var(--ink4);margin-top:6px}
.kpi.hi .val{color:var(--red)}
.kpi.lo .val{color:var(--ink3)}
.kpi.bl .val{color:var(--blue)}
.chart{background:#fff;border:1px solid var(--line);border-radius:12px;
  padding:22px 24px 16px;margin-bottom:20px}
.chart .ct{font-size:13.5px;font-weight:600;margin-bottom:4px}
.chart .cs{font-size:12px;color:var(--ink3);margin-bottom:18px}
.chart .cbox{position:relative;height:280px}
.chart .cbox.tall{height:340px}
.g2{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.g3{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.tw{overflow-x:auto;border:1px solid var(--line);border-radius:10px;margin-bottom:20px}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th{background:var(--bg2);padding:11px 14px;text-align:left;font-weight:600;
  color:var(--ink2);font-size:12.5px;white-space:nowrap;
  border-bottom:1px solid var(--line)}
td{padding:11px 14px;border-bottom:1px solid #f1f5f9;vertical-align:top}
tr:last-child td{border-bottom:none}
tbody tr:hover{background:#fafbfc}
td.n,th.n{text-align:right;font-family:var(--mono);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.pos{color:var(--red);font-weight:600}
.neg{color:var(--green);font-weight:600}
.pos2{color:var(--amber);font-weight:600}
.mut{color:var(--ink4)}
.finding{border-left:3px solid var(--blue);background:var(--blue-l);
  padding:16px 20px;border-radius:0 8px 8px 0;margin:20px 0;font-size:14px}
.finding b{color:var(--blue-d)}
.warn{border-left-color:var(--amber);background:var(--amber-l)}
.warn b{color:#b45309}
.bad{border-left-color:var(--red);background:var(--red-l)}
.bad b{color:var(--red)}
.good{border-left-color:var(--green);background:var(--green-l)}
.good b{color:var(--green)}
.gap{display:grid;grid-template-columns:34px 1fr;gap:0;border:1px solid var(--line);
  border-radius:10px;overflow:hidden;margin-bottom:14px}
.gap .tag{background:var(--bg2);display:flex;align-items:flex-start;
  justify-content:center;padding-top:16px;font-family:var(--mono);
  font-weight:600;color:var(--ink3);font-size:13px;border-right:1px solid var(--line)}
.gap .body{padding:14px 18px}
.gap .body .t{font-weight:600;font-size:14.5px;margin-bottom:5px}
.gap .body .d{font-size:13px;color:var(--ink3);line-height:1.7}
.gap .body .d b{color:var(--ink2)}
.act{display:flex;gap:14px;padding:14px 0;border-bottom:1px solid #f1f5f9}
.act:last-child{border-bottom:none}
.act .p{flex:0 0 68px;font-family:var(--mono);font-size:11px;font-weight:600;
  color:#fff;background:var(--blue);height:20px;line-height:20px;text-align:center;
  border-radius:4px;margin-top:2px;letter-spacing:.03em}
.act .p.p1{background:var(--red)}
.act .p.p2{background:var(--amber)}
.act .p.p3{background:var(--green)}
.act .body .t{font-weight:600;font-size:14px;margin-bottom:3px}
.act .body .d{font-size:13px;color:var(--ink3)}
.act .body .d b{color:var(--ink2)}
/* 选题卡片：每条推荐是一个独立区块，含序号、类型标签、理由、证据表、设计方案表。
   用左侧色条区分「改写形式 / 放大优势 / 补空白」，避免五张卡视觉上完全一样。 */
.pick{border:1px solid var(--line);border-radius:12px;padding:0 0 18px;
  margin-bottom:26px;background:#fff;overflow:hidden}
.ph{display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:16px 20px 14px;border-bottom:1px solid var(--line);background:var(--bg2)}
.ph h3{font-size:16px;font-weight:600;color:var(--ink)}
.pno{font-family:var(--mono);font-size:12px;font-weight:700;color:#fff;
  background:var(--blue);padding:3px 9px;border-radius:5px;letter-spacing:.04em}
.ptag{font-size:11.5px;font-weight:600;color:var(--blue-d);background:var(--blue-l);
  padding:3px 9px;border-radius:20px}
.pw{padding:16px 20px 6px;font-size:13.5px;line-height:1.85;color:var(--ink2)}
.pw b{color:var(--ink)}
.plab{font-size:11px;font-weight:600;color:var(--ink4);letter-spacing:.08em;
  text-transform:uppercase;margin:16px 20px 8px}
.pick .tw{margin:0 20px 0;width:auto}
.pick .tw table{font-size:13px}
.pick .tw th{padding:8px 12px}
.pick .tw td{padding:9px 12px;vertical-align:top;line-height:1.7}
/* 证据表与设计表的第一列都是短标签，给足最小宽度别让它折行。
   注意不能用 table-layout:fixed 再叠两条 width 规则——fixed 下会按列数均分，
   两条 width 互相覆盖，最后把第一列压到只剩几个字宽，出现「我的/Harness/29条」这种断裂。 */
.pick .tw td:first-child{min-width:112px}
footer{padding:36px 56px;background:var(--bg2);font-size:12px;
  color:var(--ink4);line-height:1.9}
footer b{color:var(--ink3)}
.cap{font-size:11.5px;color:var(--ink4);margin-top:-8px;margin-bottom:20px}
@media(max-width:820px){
  header,section,nav,footer{padding-left:22px;padding-right:22px}
  h1{font-size:25px}
  .kpis{grid-template-columns:repeat(2,1fr)}
  .g2,.g3{grid-template-columns:1fr}
  section{padding-top:38px;padding-bottom:38px}
}
@media print{
  nav{display:none} body{background:#fff}
  .wrap{box-shadow:none;max-width:none}
  section{break-inside:avoid}
}
"""

FONT_JS = """
const F = {family:'"PingFang SC","Microsoft YaHei",sans-serif'};
const C = {blue:'#2563eb',blueL:'#bfdbfe',amber:'#d97706',green:'#059669',
  red:'#dc2626',gray:'#94a3b8',ink:'#0f172a',ink3:'#64748b',line:'#e2e8f0',purple:'#7c3aed'};
Chart.defaults.font.family = F.family;
Chart.defaults.font.size = 12;
Chart.defaults.color = C.ink3;
Chart.defaults.plugins.legend.labels.boxWidth = 10;
Chart.defaults.plugins.legend.labels.boxHeight = 10;
Chart.defaults.plugins.legend.labels.usePointStyle = true;
Chart.defaults.maintainAspectRatio = false;
"""


def kpi(lab: str, val: str, note: str = "", cls: str = "", unit: str = "") -> str:
    u = f"<small>{unit}</small>" if unit else ""
    return (f'<div class="kpi {cls}"><div class="lab">{lab}</div>'
            f'<div class="val">{val}{u}</div>'
            f'<div class="note">{note}</div></div>')


def kpis(items: list[tuple]) -> str:
    """items: [(lab, val, note, cls, unit)]

    列数跟卡片数走。原来固定 repeat(4,1fr)，3 张卡时会空出第 4 格——
    网格背景是 --line 色，那一格就显成一块灰底，看起来像没渲染完。
    用 CSS 变量而不是内联 grid-template-columns：内联样式会盖掉
    @media(max-width:820px) 里的两列规则，手机上会挤成一条。
    """
    n = max(1, min(4, len(items)))
    inner = "".join(kpi(*it) for it in items)
    return (f'<div class="kpis" style="--kn:{n}">{inner}</div>')


def chart(cid: str, title: str, sub: str = "", tall: bool = False) -> str:
    cls = "cbox tall" if tall else "cbox"
    return (f'<div class="chart"><div class="ct">{title}</div>'
            f'<div class="cs">{sub}</div>'
            f'<div class="{cls}"><canvas id="{cid}"></canvas></div></div>')


def table(headers: list[str], rows: list[list], numeric: set[int] | None = None) -> str:
    numeric = numeric or set()
    th = "".join(
        f'<th class="n">{h}</th>' if i in numeric else f"<th>{h}</th>"
        for i, h in enumerate(headers))
    body = []
    for r in rows:
        tds = "".join(
            f'<td class="n">{c}</td>' if i in numeric else f"<td>{c}</td>"
            for i, c in enumerate(r))
        body.append(f"<tr>{tds}</tr>")
    return (f'<div class="tw"><table><thead><tr>{th}</tr></thead>'
            f'<tbody>{"".join(body)}</tbody></table></div>')


def finding(html: str, kind: str = "") -> str:
    return f'<div class="finding {kind}">{html}</div>'


def section(sid: str, num: str, title: str, lead: str, body: str) -> str:
    return (f'<section id="{sid}"><div class="h2"><span class="num">{num}</span>'
            f'<h2>{title}</h2></div>'
            f'<p class="lead">{lead}</p>{body}</section>')


def page(title: str, eyebrow: str, sub: str, nav: list[tuple], sections: str,
         footer: str, js: str) -> str:
    """nav: [(id, label)]；首次出现的自动高亮。

    导航有两处必须由这里统一处理，否则每个报告都要各写一遍：
    ① 跳转时 sticky 导航会盖住标题 → CSS 加 scroll-margin-top 留出导航高度；
    ② 高亮只在首项固定 → 这里注入观察器，滚动时按当前所在节切换 .on。
       两件事都放在 page() 里，任何新报告（含后续平台）自动获得，不用重写。
    """
    items = "".join(
        f'<li><a href="#{i}"{" class=\"on\"" if n == 0 else ""}>{t}</a></li>'
        for n, (i, t) in enumerate(nav))
    lib = ""
    if os.path.exists(VENDOR):
        with open(VENDOR, encoding="utf-8") as f:
            lib = f.read()
    nav_js = """(function(){
  var links = [].slice.call(document.querySelectorAll('nav a'));
  var secs  = links.map(function(a){ return document.querySelector(a.getAttribute('href')); });
  if(!links.length || secs.some(function(s){ return !s; })) return;
  var navH = document.querySelector('nav').offsetHeight || 0;
  function mark(i){
    links.forEach(function(a,k){ a.classList.toggle('on', k===i); });
  }
  function onScroll(){
    var y = window.scrollY + navH + 40, cur = 0;
    for(var i=0;i<secs.length;i++){ if(secs[i].offsetTop <= y) cur = i; }
    // 滚到底时强制高亮最后一节，否则最后一段常常抢不到焦点
    if(window.innerHeight + window.scrollY >= document.body.scrollHeight - 4){
      cur = secs.length - 1;
    }
    mark(cur);
  }
  links.forEach(function(a,i){
    a.addEventListener('click', function(){ mark(i); });
  });
  window.addEventListener('scroll', onScroll, {passive:true});
  window.addEventListener('resize', onScroll);
  onScroll();
})();"""
    return f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><style>{CSS}</style></head>
<body><div class="wrap">
<header><div class="eyebrow">{eyebrow}</div><h1>{title}</h1>
<div class="sub">{sub}</div></header>
<nav><ul>{items}</ul></nav>
{sections}
{footer}
</div>
<script>{lib}</script>
<script>{FONT_JS}
{nav_js}
{js}
</script></body></html>"""
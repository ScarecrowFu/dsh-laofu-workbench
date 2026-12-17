// 抖音本号 · L1 详情层
//
// 用法：ego-browser nodejs < skills/douyin-self/l1_detail.js
//
// ============ 前置 ============
// 必须先跑 l0_list.js。L1 从 数据/douyin/作品清单.csv 取作品 ID 与发布时间。
//
// ============ 参数（走配置文件，不走命令行）============
// 数据/douyin/详情/.运行参数.json
//   { "days": 90, "limit": 0, "only": [] }
//     days  : 窗口天数，默认 90
//     limit : >0 时只跑最近 N 条（试跑用），默认 0 = 全窗口
//     only  : 指定 aweme_id 数组，优先于 days/limit
// 为什么走配置文件：`ego-browser nodejs < file` 是把脚本喂 stdin，
// process.argv 里只有 node 自己，命令行参数与环境变量都传不进去（坑 8）。
//
// ============ 三条硬规则（与 L0 一致）============
// 1) 被动钩子：只旁观页面自己发的响应，一个额外请求都不发
// 2) 钩子在文档创建前注入（CDP addScriptToEvaluateOnNewDocument）
// 3) 真人节奏：作品间 6–14 秒、每 8 条长歇 40–80 秒、tab 间 1.8–4.2 秒
//
// ============ 为什么详情页是 goto ============
// 实测确认列表卡片上没有「数据详情」入口（点标题=编辑、点封面=预览、
// 点指标块无反应、悬停无入口）。详情页只有规范路由：
//   /creator-micro/work-management/work-detail/<19位 aweme_id>
// 后台通知的「查看作品详情」就是这个 URL，所以 goto 属真人可达路径。
//
// ============ 一条作品点 3 个 tab（第 4 个「评论管理」属 L2）============
//   总览（默认，不用点） work_search(statistics 权威计数) + metrics_trend + item_compare
//   流量分析  play/source(来源结构) + search/keyword(搜索词) + chapter(章节)
//             + progress/analysis(留存跳出) + bullet/analysis(弹幕)
//   观众分析  portrait(性别/年龄/地域/城市/职业/活跃/新老) + others(兴趣TGI/相似作者/偏好话题)
//   评论热词  wordCloud(word_cloud_list)
//
// ============ 产出（与 L0 同一套快照结构）============
//   数据/douyin/详情/详情.csv              固定名，永远最新
//   数据/douyin/详情/账号级.json            不需要，这里没有账号级
//   数据/douyin/详情/采集状态.json          固定名，含「指向哪个快照」
//   数据/douyin/详情/快照/<YYYYMMDD_HHMM>/
//     详情.csv            一作品一行
//     采集状态.json
//     明细/<aweme_id>.json  单作品完整原始（趋势序列、画像、搜索词…）
//
// ============ 口径要点（都是实测确认的）============
// A) metrics_trend 分次请求，每次 trend_map 只带一个指标 → 必须按指标合并，
//    同指标取点数最多的那份。只取最后一次会丢 view_count（坑 7）。
// B) trend_map[metric] 下有 "0"–"3" 四组。"0" 是主序列（累加 ≈ 总播放）。
//    实测 244 点累加 190812 vs statistics 190838，差 0.014% —— 是拉取时刻差，
//    不是口径错。所有指标统一用 "0"，其余三组原样存 JSON、不进 CSV、不推理。
//    注意 "1"+"2"+"3" 会远大于总量，别相加。
// C) subscribe_count 的 244 点是逐小时、10 点是逐天，不能混。取点数最多的。
// D) wordCloud 评论少时 `word_cloud_list` 整个键不存在（不是空数组）→ 按空处理，不补 0。
// E) portrait 结构不统一：gender/age/province/city_level 是 {ratio_list,tgi_list}，
//    career/active/new_user 直接是 [{key,value}]。都要兼容。
// F) chapter 在非精选作品上 chapter_info 是 {} → 按「无章节」处理，不是失败。
// G) play/source 的 key 除了常见 6 个，实测还有 fresh / yumme_vv_all / familiar。
//    未识别的 key 保留英文原名，不硬翻译（映射表未经验证）。

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/douyin`;
const DETAIL_DIR = `${OUT}/详情`;
const SNAP_ROOT_BASE = `${DETAIL_DIR}/快照`;   // 历史快照根（增量复用用）
const n0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };   // 数值兜底，全局共用
const fs = await import("node:fs/promises");

// ---------------- 参数 ----------------
const ARG_FILE = `${DETAIL_DIR}/.运行参数.json`;
let DAYS = 90, LIMIT = 0, ONLY = [], REUSE = true;
try {
  const a = JSON.parse(await fs.readFile(ARG_FILE, "utf8"));
  if (Number(a.days) > 0) DAYS = Number(a.days);
  if (Number(a.limit) > 0) LIMIT = Number(a.limit);
  if (a.reuse === false) REUSE = false;
  if (Array.isArray(a.only)) ONLY = a.only.map(String).filter(Boolean);
} catch (e) { /* 没配置文件就用默认 */ }
console.log(`参数：窗口 ${DAYS} 天${LIMIT ? `，只跑最近 ${LIMIT} 条` : ""}${ONLY.length ? `，指定 ${ONLY.length} 条` : ""}`);

const task = await taskSpace("抖音本号 · L1 详情");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const tabGap = () => sleep(rnd(1800, 4200));
const workGap = () => sleep(rnd(6000, 14000));

try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 0) 钩子 ----------------
const HOOK_SRC = `
(function () {
  if (window.__DYL1) return;
  window.__DYL1 = {}; window.__DYL1U = {};
  var KEEP = /\\/janus\\/|\\/aweme\\/v1\\//;
  function keyOf(u) {
    return String(u).split("?")[0].replace(/^https?:\\/\\/[^/]+/, "").replace(/\\/+$/, "");
  }
  function put(k, t, u) {
    (window.__DYL1[k] = window.__DYL1[k] || []).push(t);
    (window.__DYL1U[k] = window.__DYL1U[k] || []).push(String(u));
  }
  var of = window.fetch;
  window.fetch = function () {
    var args = arguments;
    return of.apply(this, args).then(function (res) {
      try {
        var u = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (KEEP.test(u)) {
          var k = keyOf(u);
          res.clone().text().then(function (t) { put(k, t, u); }).catch(function () {});
        }
      } catch (e) {}
      return res;
    });
  };
  var ox = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    var self = this;
    this.addEventListener("load", function () {
      try { if (KEEP.test(u)) put(keyOf(u), self.responseText, u); } catch (e) {}
    });
    return ox.apply(this, arguments);
  };
})();
`;
await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_SRC });

const clearCap = () => page.evaluate(() => { window.__DYL1 = {}; window.__DYL1U = {}; }).catch(() => {});
const takeAll = async (key) => {
  const arr = await page.evaluate((k) => (window.__DYL1 && window.__DYL1[k]) || [], key).catch(() => []);
  const out = [];
  for (const s of arr) { try { out.push(JSON.parse(s)); } catch (e) {} }
  return out;
};
const lastOf = async (key) => { const a = await takeAll(key); return a.length ? a[a.length - 1] : null; };
async function waitFor(key, ms = 22000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const a = await takeAll(key);
    if (a.length) return a[a.length - 1];
    await sleep(350);
  }
  return null;
}

// 真人点击：滚动 → 等稳定 → 重新取坐标并校验在视口内（坑 6）
async function rectOfText(txt) {
  const found = await page.evaluate((t) => {
    const els = [...document.querySelectorAll("div,span,li,a,button")]
      .filter((e) => e.children.length === 0 && (e.innerText || "").trim() === t);
    for (const e of els) {
      const b = e.getBoundingClientRect();
      if (b.width <= 4 || b.height <= 4) continue;
      e.scrollIntoView({ block: "center", inline: "center" });
      return true;
    }
    return false;
  }, txt).catch(() => false);
  if (!found) return null;
  await sleep(rnd(320, 620));
  return page.evaluate((t) => {
    const els = [...document.querySelectorAll("div,span,li,a,button")]
      .filter((e) => e.children.length === 0 && (e.innerText || "").trim() === t);
    for (const e of els) {
      const b = e.getBoundingClientRect();
      if (b.width <= 4 || b.height <= 4) continue;
      if (b.bottom < 0 || b.top > window.innerHeight) continue;
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      return { x, y };
    }
    return null;
  }, txt).catch(() => null);
}
async function humanClick(rect, label) {
  if (!rect) return false;
  await sleep(rnd(200, 420));
  await page.mouse.move(rect.x, rect.y, { label: label || "移动" });
  await sleep(rnd(160, 380));
  await page.mouse.click(rect.x, rect.y, { label: label || "点击" });
  return true;
}

// ---------------- 1) 读 L0 清单 ----------------
console.log("① 读 L0 作品清单");
const csvText = await fs.readFile(`${OUT}/作品清单.csv`, "utf8").catch(() => null);
if (!csvText) throw new Error("找不到 数据/douyin/作品清单.csv，请先跑 l0_list.js");

function parseCsv(text) {
  const src = text.replace(/^\ufeff/, "");
  const rows = []; let row = []; let cur = ""; let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (c === "\r") { /* skip */ }
    else cur += c;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const table = parseCsv(csvText);
const head = table.shift() || [];
const idx = (n) => head.indexOf(n);
const iId = idx("作品ID"), iFp = idx("作品指纹"), iTitle = idx("标题"), iPub = idx("发布时间");
const iView = idx("播放量"), iMiss = idx("播放不可得"), iFull = idx("指标完整"), iSched = idx("定时发布");
if (iId < 0 || iPub < 0) throw new Error("作品清单.csv 缺 作品ID / 发布时间 列");

// 定时发布的作品不采详情：它还没发出去，详情页没数据，
// 进去只会拿到一堆空壳，还会让「缺数据」的告警变噪音（坑 19）。
const schedSet = new Set();
const allRows = [];
for (const r of table) {
  if (!r[iId]) continue;
  const rec = {
    id: String(r[iId]).trim(), fp: iFp >= 0 ? r[iFp] : "",
    title: r[iTitle] || "", pubRaw: r[iPub] || "",
    view: iView >= 0 ? r[iView] : "", miss: iMiss >= 0 ? r[iMiss] : "",
    full: iFull >= 0 ? r[iFull] : "",
  };
  allRows.push(rec);
  if (iSched >= 0 && r[iSched] === "是") schedSet.add(rec.id);
}

const cutoff = new Date(Date.now() - DAYS * 86400000);
let targets = ONLY.length
  ? allRows.filter((r) => ONLY.includes(r.id))
  : allRows.filter((r) => {
      const p = new Date(String(r.pubRaw).replace(" ", "T"));
      return !isNaN(p) && p >= cutoff;
    });
targets = targets.filter((r) => !schedSet.has(r.id));
targets.sort((a, b) => (a.pubRaw < b.pubRaw ? 1 : -1));
if (LIMIT) targets = targets.slice(0, LIMIT);

// ---------------- 1.6) 平台保留期守卫（撞过的墙，2026-12-08）----------------
// 实测结论：详情页的「流量分析 / 观众分析 / 评论热词」三个 tab，
// **平台只保留约 90 天**。超过 90 天的作品，详情页能打开、work_search 也有数据，
// 但三个 tab 全部返回空——不是采集 bug，是平台不给。
//
// 证据（2026-12-08 那次 180 天全量，94 条落盘）：
//   · 2026-09-07 及之前（距今 92 天+）→ 66 条全部空壳，missing 4 项
//   · 2026-09-12 起（距今 87 天-）    → 28 条全部有数据，missing 0 项
//   边界干净得不可能是随机故障。
//
// 所以 days 设超过 90 时，窗口外的部分**必然白跑**（每条 40–80 秒，66 条烧掉 1 小时）。
// 这里直接截断并告知，避免重复踩。
const PLATFORM_KEEP_DAYS = 90;
if (DAYS > PLATFORM_KEEP_DAYS && !ONLY.length) {
  const hardCut = new Date(Date.now() - PLATFORM_KEEP_DAYS * 86400000);
  const before = targets.length;
  targets = targets.filter((r) => {
    const p = new Date(String(r.pubRaw).replace(" ", "T"));
    return !isNaN(p) && p >= hardCut;
  });
  if (before > targets.length) {
    console.log(`   ⚠️ 窗口 ${DAYS} 天超出平台保留期 ${PLATFORM_KEEP_DAYS} 天：` +
      `去掉 ${before - targets.length} 条（这些作品三个 tab 平台不给数据，采了也是空壳）`);
  }
}

// ---------------- 2.5) 历史明细索引（增量续采的核心）----------------
// 为什么要复用历史明细：
//   详情采集约 44 秒/条。窗口从 90 天扩到 180 天后，窗口内 100 条里有 28 条
//   上次已经采过。若全量重采，等于白烧 20 分钟 + 多 28 次页面访问（风控成本）。
// 复用的前提（缺一不可）：
//   1) 该作品已有 明细/<id>.json，且 ok === true
//   2) 播放量与本次 L0 值不矛盾（详情 >= L0*0.9，与采集时的对账口径一致）
//   3) 距上次采集不超过 REUSE_MAX_DAYS 天（老数据可以留，但太老会误导复盘）
// 复用时**不刷新**统计数字——要最新数就 reuse:false 重采。
const REUSE_MAX_DAYS = 30;
const histIdx = new Map();   // id -> { row, fetched_at, snap }
if (REUSE) {
  let snaps = [];
  try { snaps = (await fs.readdir(SNAP_ROOT_BASE)).sort(); } catch (e) { /* 首次 */ }
  for (const sn of snaps) {
    let files = [];
    try { files = await fs.readdir(`${SNAP_ROOT_BASE}/${sn}/明细`); } catch (e) { continue; }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try {
        const j = JSON.parse(await fs.readFile(`${SNAP_ROOT_BASE}/${sn}/明细/${f}`, "utf8"));
        if (!j || !j.ok || !j.id) continue;
        // 后来者覆盖先前（snaps 已按时间升序）
        histIdx.set(String(j.id), { row: j, fetched_at: j.fetched_at || "", snap: sn });
      } catch (e) { /* 坏文件跳过 */ }
    }
  }
  console.log(`   历史明细索引：${histIdx.size} 条（来自 ${snaps.length} 个快照）`);
}

// 增量复用：挑出可直接用历史明细的作品，其余才是真正要采的
const reused = [];          // 复用到的历史行
const needFetch = [];       // 必须现场采
const reuseWhy = {};        // 不能复用时的原因，便于诊断
for (const t of targets) {
  const h = histIdx.get(String(t.id));
  if (!h) { needFetch.push(t); reuseWhy["无历史明细"] = (reuseWhy["无历史明细"] || 0) + 1; continue; }
  const fp = h.fetched_at ? new Date(h.fetched_at).getTime() : 0;
  const ageD = fp ? (Date.now() - fp) / 86400000 : Infinity;
  if (!(ageD <= REUSE_MAX_DAYS)) {
    needFetch.push(t); reuseWhy["历史超 30 天"] = (reuseWhy["历史超 30 天"] || 0) + 1; continue;
  }
  // 播放量对账：历史详情 vs 本次 L0
  const pD = n0((h.row.statistics || {}).play_count);
  const pL0 = n0(t.view);
  if (t.view !== "" && pL0 > 0 && pD < pL0 * 0.9) {
    needFetch.push(t); reuseWhy["播放与 L0 不符"] = (reuseWhy["播放与 L0 不符"] || 0) + 1; continue;
  }
  reused.push(h.row);
}
console.log(`   增量复用了 ${reused.length} 条历史明细，需现场采 ${needFetch.length} 条`);
if (reused.length) {
  const ws = Object.entries(reuseWhy);
  if (ws.length) console.log("   未复用原因：" + ws.map(([k, v]) => `${k} ${v}`).join(" / "));
}
console.log(`   窗口内 ${targets.length} 条` + (targets.length
  ? `（${targets[targets.length - 1].pubRaw.slice(0, 10)} → ${targets[0].pubRaw.slice(0, 10)}）` : ""));
if (schedSet.size) console.log(`   跳过定时发布 ${schedSet.size} 条（还没发出去，详情页无数据）`);

if (!targets.length) {
  console.log("\n⚠️ 窗口内没有作品可采，直接结束");
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(0);
}
if (!needFetch.length) {
  console.log("\n✅ 窗口内全部命中历史明细，无需现场采集，直接复用落盘");
}

// ---------------- 2) 先落列表页（真人会先看一眼）----------------
console.log("② 打开内容管理页");
await page.goto("https://creator.douyin.com/creator-micro/content/manage", { timeout: 60000 }).catch((e) => console.log("   列表页异常：" + e.message));
await sleep(rnd(2800, 4200));
await page.mouse.wheel(0, rnd(300, 900)).catch(() => {});
await sleep(rnd(1200, 2200));


// ---------------- 3) 解析工具 ----------------
// 空值语义与 L0 一致：字段不存在 / null / 空串 → ""；有值（含 0）→ 原值。
// 详情层的接口大多数情况字段齐全，但指标接口偶发缺字段，同一套规则更安全。
const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined && o[k] !== "";
const numv = (o, k) => (has(o, k) && Number.isFinite(Number(o[k])) ? Number(o[k]) : "");
const pctv = (o, k) => (has(o, k) && Number.isFinite(Number(o[k])) ? Number(o[k]) * 100 : "");

// 3a. 流量来源。实测比文档里多三个 key（fresh / yumme_vv_all / familiar），
// 未识别的保留英文原名，不硬翻译。
const SRC_LABEL = {
  homepage_hot: "推荐页", search: "搜索", follow: "关注页", homepage: "个人主页",
  other: "其他", message: "私信", friend: "朋友", chat: "聊天", live: "直播",
};
function parsePlaySource(j) {
  const out = {};
  for (const it of (j && j.play_source) || []) {
    const k = String(it.key || "");
    out[SRC_LABEL[k] || k] = Number(it.value || 0);
  }
  return out;
}

// 3b. 画像。两种结构都要兼容（E）
function ratioMap(node) {
  const arr = Array.isArray(node) ? node : (node && node.ratio_list) || [];
  const out = {};
  for (const it of arr) out[String(it.key)] = Number(it.value || 0);
  return out;
}
function tgiMap(node) {
  const arr = (node && node.tgi_list) || [];
  const out = {};
  for (const it of arr) out[String(it.key)] = Number(it.value || 0);
  return out;
}
function topKey(m) {
  let bk = "", bv = -1;
  for (const [k, v] of Object.entries(m)) if (v > bv) { bv = v; bk = k; }
  return { key: bk, val: bv };
}

// 3c. 趋势合并（A）。按指标 key 合并所有响应，同指标取点数最多的那份。
async function collectTrend(key) {
  const all = await takeAll(key);
  const merged = {};
  for (const j of all) {
    const tm = (j && j.trend_map) || {};
    for (const [metric, groups] of Object.entries(tm)) {
      const n = (groups["0"] || []).length;
      const prev = merged[metric];
      const prevN = prev ? ((prev.trend_map[metric]["0"] || []).length) : -1;
      if (n >= prevN) merged[metric] = j;
    }
  }
  return merged;
}
function parseTrendFrom(j, metric) {
  const g = ((j && j.trend_map) || {})[metric] || null;
  if (!g) return null;
  const main = g["0"] || null;    // B：统一用主序列
  if (!main || !main.length) return null;
  const pts = main.map((p) => ({ t: p.date_time, v: Number(p.value || 0) }));
  const sum = pts.reduce((s, p) => s + p.v, 0);
  let peak = pts[0];
  for (const p of pts) if (p.v > peak.v) peak = p;
  return { n: pts.length, sum, peak, first: pts[0], last: pts[pts.length - 1], points: pts };
}

// 3d. 搜索词
function parseSearchKw(j) {
  const from = ((j && j.show_from) || []).map((x) => ({ kw: x.keyword || "", p: Number(x.percent || 0) }));
  const inspire = ((j && j.inspire_search) || []).map((x) => ({ kw: x.keyword || "", p: Number(x.percent || 0) }));
  from.sort((a, b) => b.p - a.p);
  inspire.sort((a, b) => b.p - a.p);
  return { from, inspire };
}

// 3e. 评论热词（D：键可能不存在）
function parseWordCloud(j) {
  return ((j && j.word_cloud_list) || [])
    .map((x) => ({ rank: Number(x.rank || 0), word: x.word || "", score: Number(x.score || 0) }))
    .sort((a, b) => a.rank - b.rank);
}

// 3f. 章节（F：普通视频 chapter_info 是 {}）
function parseChapter(j) {
  const info = (j && j.chapter_info) || {};
  if (!info || !Object.keys(info).length) return { n: 0, items: [] };
  const items = (info.chapter_list || info.list || []).map((c) => ({
    title: c.title || c.chapter_title || c.name || "",
    start: c.start_time !== undefined ? c.start_time : c.start,
    rate: c.click_rate !== undefined ? c.click_rate : c.rate,
    play: c.play_count !== undefined ? c.play_count : c.play,
  }));
  return { n: items.length, items };
}

// 3g. 受众偏好
function parseOthers(j) {
  const pref = (j && j.audience_preference) || {};
  const pick = (node) => ((node && node.ratio_data) || []).map((x) => ({
    key: x.key, v: Number(x.value || 0),
    sub: ((x.second_tag_data || [])).map((s) => ({ key: s.key, v: Number(s.value || 0) })),
  }));
  const tgi = (node) => ((node && node.tgi_data) || []).map((x) => ({ key: x.key, v: Number(x.value || 0) }));
  return {
    interest_total: pick(pref.total_data), interest_total_tgi: tgi(pref.total_data),
    interest_fans: pick(pref.fans_data), interest_fans_tgi: tgi(pref.fans_data),
    interest_diehard: pick(pref.die_hard_fans_data),
    similar_authors: ((j && j.audience_prefer_similar_authors) || []).map((a) => ({
      nick: a.nickname || "", followers: Number(a.follower_count || 0), sec_uid: a.sec_uid || "",
    })),
    prefer_topics: ((j && j.audience_prefer_topic) || []).map((t) => ({
      name: t.cha_name || "", vv7d: Number(t.vv_7d || 0), score7d: Number(t.score_7d || 0),
    })),
    audience_search: ((j && j.audience_search_most_keywords) || []).map((k) => ({
      kw: k.keywords || "", cnt7d: Number(k.query_cnt_7d || 0),
    })),
  };
}

// ---------------- 4) 逐条采集 ----------------
console.log("③ 逐条打开详情页（每条点 3 个 tab）");
const TABS = [
  { name: "流量分析", main: "/janus/douyin/creator/data/item/play/source" },
  { name: "观众分析", main: "/janus/douyin/creator/data/fans/item/portrait" },
  // ⚠️ 页面上这个 tab 叫「评论管理」，不是「评论热词」。
  // 早先写成「评论热词」→ rectOfText 精确匹配失败 → 66 条全部 missing。
  // 备选名兜底：平台改文案时至少还能命中一个。
  { name: "评论热词", aliases: ["评论管理", "评论热词", "评论"], main: "/aweme/v1/creator/data/item/wordCloud", optional: true },
];

const rowsOut = [];
const failed = [];
let doneN = 0;

for (let i = 0; i < needFetch.length; i++) {
  const w = needFetch[i];
  const tag = `[${i + 1}/${needFetch.length}] ${w.pubRaw.slice(0, 10)} ${w.id}`;
  const one = {
    id: w.id, fp: w.fp, title: w.title, pub: w.pubRaw, view_l0: w.view,
    tabs: {}, missing: [], ok: false,
    fetched_at: new Date().toISOString(),   // 逐条记录真实采集时刻，不能等写文件时才取
  };

  try {
    await clearCap();

    // 作品之间：长歇 + 每 8 条大歇（风控优先于速度）
    if (i > 0) {
      await workGap();
      if (i % 8 === 0) {
        console.log(`   … 已 ${i} 条，长歇 40–80 秒`);
        await sleep(rnd(40000, 80000));
      }
    }

    // 详情页 goto。坑 16：load 事件不一定触发，超时 ≠ 失败
    try {
      await page.goto(`https://creator.douyin.com/creator-micro/work-management/work-detail/${w.id}`, { timeout: 60000 });
    } catch (e) {
      if (!/timed out/i.test(e.message)) throw e;
      // readyState 已 interactive，页面能用，继续走
    }

    // 等总览自己发出来（work_search 带 statistics，是权威计数）
    const ws = await waitFor("/janus/douyin/creator/pc/work_search", 25000);
    if (!ws) {
      one.missing.push("work_search 未捕获");
      console.log(`   !! ${tag} 详情页没出 work_search，跳过`);
      failed.push({ id: w.id, why: "work_search" });
      continue;
    }
    const aw = (ws.aweme_list || [])[0] || {};
    one.statistics = aw.statistics || {};
    one.duration_ms = aw.duration || "";
    one.aweme_type = has(aw, "aweme_type") ? aw.aweme_type : "";
    one.desc = aw.desc || "";
    one.caption = aw.caption || "";

    // 权威计数与 L0 对账（详情可能更新，允许详情 >= L0）
    const pD = n0((one.statistics || {}).play_count);
    const pL0 = n0(w.view);
    if (w.view !== "" && pL0 > 0 && pD < pL0 * 0.9) {
      one.missing.push(`播放 ${pD} 远低于 L0 ${pL0}`);
    }

    // 同期对比
    const cmp = await waitFor("/janus/douyin/creator/data/diagnose/item_compare", 8000);
    one.compare = {
      n_ids: ((cmp && cmp.compare_item_ids) || []).length,
      hour: (cmp && cmp.compare_hour) || "",
      items: ((cmp && cmp.compare_items) || []).map((x) => ({
        id: x.aweme_id || x.item_id || "", title: (x.desc || x.item_title || "").slice(0, 60),
        view: Number(x.play_count || x.view_count || 0),
      })),
    };

    // 轻微滚动（真人会往下看），顺带触发懒加载图表
    await page.mouse.move(rnd(600, 900), rnd(500, 650)).catch(() => {});
    await page.mouse.wheel(0, rnd(400, 900)).catch(() => {});
    await sleep(rnd(900, 1800));

    // 三个 tab
    for (const tab of TABS) {
      await tabGap();
      // tab 名可能被平台改文案，用 aliases 依次尝试
      let rect = null, hitName = tab.name;
      for (const nm of [tab.name, ...(tab.aliases || [])]) {
        rect = await rectOfText(nm);
        if (rect) { hitName = nm; break; }
      }
      if (!rect) {
        one.missing.push(`${tab.name}:tab未找到`);
        // 非必需 tab（如评论热词）找不到就继续；必需 tab 找不到才算这条有问题
        if (!tab.optional) one.missing.push(`${tab.name}:必需tab缺失`);
        continue;
      }
      await humanClick(rect, `切到${hitName}`);
      const got = await waitFor(tab.main, 18000);
      if (!got) { one.missing.push(`${tab.name}:主接口未捕获`); continue; }
      await sleep(rnd(1500, 2600));   // 该 tab 的其余接口收齐

      if (tab.name === "流量分析") {
        const src = await lastOf("/janus/douyin/creator/data/item/play/source");
        const kw = await lastOf("/janus/douyin/creator/data/item_analysis/search/keyword");
        const ch = await lastOf("/janus/douyin/creator/data/item/chapter");
        const pg = await lastOf("/janus/douyin/creator/bff/data/progress/analysis/v2");
        const bl = await lastOf("/janus/douyin/creator/bff/data/bullet/analysis/v2");
        one.tabs["流量分析"] = {
          play_source: parsePlaySource(src),
          search_keyword: parseSearchKw(kw),
          chapter: parseChapter(ch),
          progress: pg ? {
            n_backward: ((pg.jump_backward) || []).length,
            n_forward: ((pg.jump_forward) || []).length,
          } : null,
          bullets: bl && bl.video_data ? {
            n_frames: ((bl.video_data.frames) || []).length,
            // 只留封面帧与时长，不留签名 URL（会过期，且几十 KB 没意义）
            sample_cut_times: (((bl.video_data.frames) || []).slice(0, 5)).map((f) => f.cut_time),
          } : null,
          _raw: { src, kw, ch, pg, bl },
        };
        await page.mouse.wheel(0, rnd(500, 1100)).catch(() => {});
        await sleep(rnd(900, 1800));
      } else if (tab.name === "观众分析") {
        const pr = await lastOf("/janus/douyin/creator/data/fans/item/portrait");
        const ot = await lastOf("/janus/douyin/creator/data/fans/item/others");
        one.tabs["观众分析"] = {
          gender: ratioMap(pr && pr.gender),
          age: ratioMap(pr && pr.age), age_tgi: tgiMap(pr && pr.age),
          province: ratioMap(pr && pr.province),
          city_level: ratioMap(pr && pr.city_level),
          career: ratioMap(pr && pr.career),
          active: ratioMap(pr && pr.active),
          new_user: ratioMap(pr && pr.new_user),
          ...parseOthers(ot),
          _raw: { pr, ot },
        };
        await page.mouse.wheel(0, rnd(500, 1100)).catch(() => {});
        await sleep(rnd(900, 1800));
      } else if (tab.name === "评论热词") {
        const wc = await lastOf("/aweme/v1/creator/data/item/wordCloud");
        one.tabs["评论热词"] = { words: parseWordCloud(wc), _raw: { wc } };
      }
    }

    // 所有 tab 点完后统一合并趋势（A：观众分析还会再请求一次指标）
    const merged = await collectTrend("/janus/douyin/creator/data/item_analysis/metrics_trend");
    one.trend_view = parseTrendFrom(merged["view_count"], "view_count");
    one.trend_sub = parseTrendFrom(merged["subscribe_count"], "subscribe_count");
    one.trend_raw = { view: merged["view_count"] || null, subscribe: merged["subscribe_count"] || null };
    if (!one.trend_view) one.missing.push("播放趋势为空");

    // 趋势对账。这里有一个**平台硬限制**，先说清楚，否则会把它当采集 bug：
    //
    // 实测（2026-12-07，28 条全量）：
    //   · 趋势窗口固定为「发布后 14 天」——老作品的点数全部是 340–352 个，
    //     首点 = 发布日当天，末点 = 发布日 + 14 天 的 23:00，跨度恒为 ~340 小时。
    //   · 发布不满 14 天的作品，末点 = 当前最后整点（如 21:00），跨度就是已过时长。
    //   · 所以「趋势累加 < 总播放」不是口径错，是**14 天之后的长尾播放不在趋势里**。
    //     发布越久、长尾占比越大，缺口越大（实测最大 -41.32%，那条 71552 播放的品牌期作品）。
    //
    // 判据要用**两个各自独立的量**，不能混成一个：
    //   trend_span（跨度）= 末点 - 首点  → 只用来判断「是否超出 14 天窗口」
    //   trend_lag （滞后）= 采集时刻 - 末点 → 只用来判断「趋势接口是不是没刷新」
    // 两个概念必须分开：刚发布 2 小时的作品跨度只有 2h（没触顶），
    // 但末点停在 21:00、采集在 22:01，滞后 1 小时 —— 这 1 小时没入账，
    // 会让「累加 vs 播放」差出 2–6%。这是整点聚合的天然误差，**不是故障**。
    // （早先把这两件事都压在 trend_span 上，导致 2 小时新作被误报，已修正。）
    //
    // 这三个字段必须落盘，否则下游会误以为趋势能代表全生命周期播放。
    const nowMs = Date.now();
    let trendDiff = null, trendSpanH = null, trendLagH = null;
    if (one.trend_view) {
      const pC = n0((one.statistics || {}).play_count);
      if (pC > 0) trendDiff = (one.trend_view.sum - pC) / pC;
      const f = one.trend_view.first && one.trend_view.first.t;
      const l = one.trend_view.last && one.trend_view.last.t;
      if (f && l) {
        const ft = new Date(String(f).replace(" ", "T")).getTime();
        const lt = new Date(String(l).replace(" ", "T")).getTime();
        if (!isNaN(ft) && !isNaN(lt)) trendSpanH = (lt - ft) / 3600000;
        if (!isNaN(lt)) trendLagH = (nowMs - lt) / 3600000;
      }
    }
    one.trend_diff = trendDiff;
    one.trend_span = trendSpanH;
    one.trend_lag = trendLagH;
    // 趋势是否已超出平台 14 天窗口（超出则累加天然不等于总播放）
    one.trend_capped = trendSpanH !== null && trendSpanH >= 330;
    // 末点是否已落后采集 >2 小时（整点聚合正常滞后 0–1h；>2h 说明接口没给最新数据）
    one.trend_stale = trendLagH !== null && trendLagH > 2;

    one.ok = true;
    doneN++;

    const ps = (one.tabs["流量分析"] || {}).play_source || {};
    const topSrc = Object.entries(ps).sort((a, b) => b[1] - a[1])[0];
    const nwc = ((one.tabs["评论热词"] || {}).words || []).length;
    console.log(`   ✓ ${tag} 播放 ${n0((one.statistics || {}).play_count)}` +
      ` | 来源首项 ${topSrc ? topSrc[0] + " " + (topSrc[1] * 100).toFixed(1) + "%" : "-"}` +
      ` | 画像 ${Object.keys((one.tabs["观众分析"] || {}).gender || {}).length ? "有" : "无"}` +
      ` | 热词 ${nwc}` +
      (trendDiff !== null ? ` | 趋势差 ${(trendDiff * 100).toFixed(2)}%` : "") +
      (trendSpanH !== null ? ` 跨度${trendSpanH.toFixed(0)}h` : "") +
      (one.missing.length ? ` | 缺 ${one.missing.join(",")}` : ""));

  } catch (e) {
    console.log(`   !! ${tag} 出错：${e.message}`);
    failed.push({ id: w.id, why: e.message.slice(0, 80) });
    one.missing.push("exception:" + e.message.slice(0, 80));
  }
  rowsOut.push(one);
}

// ---------------- 4.5) 合并历史复用行 ----------------
// 复用行来自历史快照，本次没有重新采集。合并后统一按发布时间倒序，
// 与 作品清单.csv 的顺序习惯保持一致。
if (reused.length) {
  for (const r of reused) {
    if (!rowsOut.some((x) => String(x.id) === String(r.id))) rowsOut.push(r);
  }
  rowsOut.sort((a, b) => (String(a.pub) < String(b.pub) ? 1 : -1));
  console.log(`   合并后共 ${rowsOut.length} 行（本次新采 ${rowsOut.length - reused.length}，复用 ${reused.length}）`);
}

// ---------------- 5) 扁平 CSV ----------------
const HEAD = [
  "作品ID", "作品指纹", "标题", "发布时间", "时长秒", "作品类型",
  "播放量", "点赞数", "评论数", "分享数", "收藏数", "转发数",
  "推荐页%", "搜索%", "关注页%", "个人主页%", "其他%", "未识别来源",
  "男性%", "女性%", "主要年龄段", "主要年龄段占比%", "主要省份", "主要省份占比%", "新一线%",
  "老用户%", "最活跃档位", "最活跃占比%",
  "Top搜索词1", "占比1%", "Top搜索词2", "占比2%", "Top搜索词3", "占比3%",
  "热词1", "热词2", "热词3", "热词4", "热词5", "热词6", "热词7", "热词8",
  "趋势点数", "趋势累加", "趋势与播放差%", "趋势跨度小时", "趋势已触顶", "趋势末点滞后小时", "播放峰值时刻", "播放峰值",
  "涨粉趋势点数", "涨粉趋势累加",
  "章节数", "相似作者首位", "偏好话题首位", "兴趣首位",
  "采集缺失",
];
const SHORT = (s, n) => String(s === null || s === undefined ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const KNOWN_SRC = new Set(["推荐页", "搜索", "关注页", "个人主页", "其他", "私信", "朋友", "聊天", "直播"]);

const lines = [HEAD.join(",")];
function lineOf(r) {
  const st = r.statistics || {};
  const tf = r.tabs["流量分析"] || {};
  const ps = tf.play_source || {};
  const au = r.tabs["观众分析"] || {};
  const wc = ((r.tabs["评论热词"] || {}).words) || [];
  const kw = ((tf.search_keyword || {}).from) || [];
  const vt = r.trend_view || null;
  const stt = r.trend_sub || null;
  const pgTop = topKey(au.province || {});
  const agTop = topKey(au.age || {});
  const acTop = topKey(au.active || {});
  const unkSrc = Object.entries(ps).filter(([k]) => !KNOWN_SRC.has(k));
  const intTop = (au.interest_total && au.interest_total[0]) || null;

  lines.push([
    r.id, r.fp, SHORT(r.title, 90), r.pub,
    r.duration_ms ? (r.duration_ms / 1000).toFixed(1) : "",
    r.aweme_type,
    numv(st, "play_count"), numv(st, "digg_count"), numv(st, "comment_count"),
    numv(st, "share_count"), numv(st, "collect_count"), numv(st, "forward_count"),
    // 来源：有就给数，没有留空（不是 0）
    has(ps, "推荐页") ? (ps["推荐页"] * 100).toFixed(2) : "",
    has(ps, "搜索") ? (ps["搜索"] * 100).toFixed(2) : "",
    has(ps, "关注页") ? (ps["关注页"] * 100).toFixed(2) : "",
    has(ps, "个人主页") ? (ps["个人主页"] * 100).toFixed(2) : "",
    has(ps, "其他") ? (ps["其他"] * 100).toFixed(2) : "",
    unkSrc.length ? unkSrc.map(([k, v]) => `${k}=${(v * 100).toFixed(2)}%`).join(";") : "",
    has(au.gender || {}, "male") ? (au.gender.male * 100).toFixed(2) : "",
    has(au.gender || {}, "female") ? (au.gender.female * 100).toFixed(2) : "",
    agTop.key, agTop.val >= 0 ? (agTop.val * 100).toFixed(2) : "",
    pgTop.key, pgTop.val >= 0 ? (pgTop.val * 100).toFixed(2) : "",
    has(au.city_level || {}, "新一线") ? (au.city_level["新一线"] * 100).toFixed(2) : "",
    has(au.new_user || {}, "老用户") ? (au.new_user["老用户"] * 100).toFixed(2) : "",
    acTop.key, acTop.val >= 0 ? (acTop.val * 100).toFixed(2) : "",
    kw[0] ? kw[0].kw : "", kw[0] ? (kw[0].p * 100).toFixed(2) : "",
    kw[1] ? kw[1].kw : "", kw[1] ? (kw[1].p * 100).toFixed(2) : "",
    kw[2] ? kw[2].kw : "", kw[2] ? (kw[2].p * 100).toFixed(2) : "",
    wc[0] ? wc[0].word : "", wc[1] ? wc[1].word : "", wc[2] ? wc[2].word : "", wc[3] ? wc[3].word : "",
    wc[4] ? wc[4].word : "", wc[5] ? wc[5].word : "", wc[6] ? wc[6].word : "", wc[7] ? wc[7].word : "",
    vt ? vt.n : "", vt ? vt.sum : "",
    r.trend_diff !== null && r.trend_diff !== undefined ? (r.trend_diff * 100).toFixed(2) : "",
    r.trend_span !== null && r.trend_span !== undefined ? r.trend_span.toFixed(1) : "",
    r.trend_capped === true ? "是" : (r.trend_capped === false ? "否" : ""),
    r.trend_lag !== null && r.trend_lag !== undefined ? r.trend_lag.toFixed(1) : "",
    vt ? vt.peak.t : "", vt ? vt.peak.v : "",
    stt ? stt.n : "", stt ? stt.sum : "",
    (tf.chapter && tf.chapter.n) || 0,
    (au.similar_authors && au.similar_authors[0] && au.similar_authors[0].nick) || "",
    (au.prefer_topics && au.prefer_topics[0] && au.prefer_topics[0].name) || "",
    intTop ? intTop.key : "",
    r.missing.join(";"),
  ].map(cell).join(","));
}
for (const r of rowsOut) lines.push(lineOf(r));
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";

// ---------------- 6) 落盘（快照制，与 L0 同构）----------------
const day = new Date().toLocaleDateString("sv-SE").replace(/-/g, "");
const hhmm = new Date().toTimeString().slice(0, 5).replace(":", "");
const SNAP_ROOT = `${DETAIL_DIR}/快照`;
let snapId = `${day}_${hhmm}`;
{
  let i = 2;
  while (true) {
    try { await fs.access(`${SNAP_ROOT}/${snapId}`); snapId = `${day}_${hhmm}-${i++}`; }
    catch (e) { break; }
  }
}
const SNAP = `${SNAP_ROOT}/${snapId}`;
await fs.mkdir(`${SNAP}/明细`, { recursive: true });

async function atomicWrite(path, content) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, path);
}

// 自检
const problems = [];
if (targets.length && rowsOut.length === 0) problems.push("一条都没成");
if (failed.length) problems.push(`失败 ${failed.length} 条`);
const noSrc = rowsOut.filter((r) => !Object.keys(((r.tabs || {})["流量分析"] || {}).play_source || {}).length).length;
if (noSrc) problems.push(`流量来源为空 ${noSrc} 条`);
const noPf = rowsOut.filter((r) => !Object.keys(((r.tabs || {})["观众分析"] || {}).gender || {}).length).length;
if (noPf) problems.push(`画像为空 ${noPf} 条`);
const noTrend = rowsOut.filter((r) => !r.trend_view).length;
if (noTrend) problems.push(`播放趋势为空 ${noTrend} 条`);
// 趋势对账：只留两条「确定性高」的判据，其余缺口一律当信息落盘。
//
//   ① 累加 > 播放（任何情况都不该发生）→ 取错序列（例如把 "1"+"2"+"3" 混进去），必须查。
//   ② 未触顶 且 末点落后采集 > 2 小时 → 趋势接口没刷新。要同时满足两个条件：
//      · 触顶作品（跨度≥330h）的末点必然停在发布后第 14 天，滞后天然是几百小时，
//        那不是故障，是同一个 14 天窗口的另一面 —— 所以必须排除。
//      · 未触顶的正常作品，末点应停在最近整点，滞后 0–1h。
//
// 为什么不再对「累加 < 播放」设缺口阈值报警：
//   缺口 = 末点之后那段播放（新作品占比可达 6%）+ 14 天后的长尾（老作品可达 41%）。
//   两者混在一起，且随作品年龄连续变化，没有任何阈值能把「正常缺口」和
//   「接口少给了几个点」分开。设阈值只会制造噪音。缺口本身已写进
//   「趋势与播放差%」列，需要时直接看数即可。
const trendOver = rowsOut.filter((r) => r.trend_diff !== null && r.trend_diff !== undefined && r.trend_diff > 0.01);
if (trendOver.length) problems.push(`趋势累计反而大于播放的 ${trendOver.length} 条（可能取错序列）`);
const trendStale = rowsOut.filter((r) => r.trend_capped === false && r.trend_stale === true);
if (trendStale.length) problems.push(`未触顶但趋势末点落后采集 >2 小时的 ${trendStale.length} 条（趋势接口未刷新）`);
// 触顶比例本身是「能不能拿趋势代表全生命周期」的依据，落进状态文件备查，不算警告
const cappedN = rowsOut.filter((r) => r.trend_capped === true).length;


// 覆盖守卫：详情最怕「前几条正常、后面全空壳」
let prevN = 0;
try {
  const old = await fs.readFile(`${DETAIL_DIR}/详情.csv`, "utf8");
  const t = old.replace(/^\ufeff/, "").trim();
  prevN = t ? t.split(/\r?\n/).length - 1 : 0;
} catch (e) { /* 首次 */ }
// 守卫口径（增量场景下必须区分两种基数）：
//   - 全量跑（needFetch 就是全部目标）：拿 旧表总行数 比，防「前几条正常、后面空壳」
//   - 增量跑（本次只采一部分）：只拿 本次待采数 比，否则「补 72 条」永远 < 旧表 100 条而误报
//
// ⚠️ ok 不等于「有内容」（2026-12-08 踩过，代价是 28 条好数据被 66 条空壳覆盖）：
//   ok 只表示拿到了 work_search（statistics/desc 是真的），但三个 tab 可能全空。
//   空壳的 ok 也是 true，所以早先用 `r.ok` 统计 validTotal，
//   守卫算出「有效 94 / 94」→ 放行 → 把真正的 28 条好数据盖掉了。
//   现在必须额外要求「至少拿到一个业务 tab」，才算有内容。
const hasContent = (r) => {
  if (!r || !r.ok) return false;
  if (r.tabs && Object.keys(r.tabs).length > 0) return true;
  // 历史复用行可能字段结构不同，退回看有没有流量来源或画像
  return !!(r.trend_view || (r.statistics && n0(r.statistics.play_count) > 0 && r.tabs));
};
const validTotal = rowsOut.filter((r) => r.ok).length;          // 拿到 work_search 的条数
const contentTotal = rowsOut.filter(hasContent).length;         // 真正有 tab 内容的条数
const baseN = reused.length ? needFetch.length : prevN;
const gotN = reused.length ? (rowsOut.length - reused.length) : rowsOut.length;
const tooFew = rowsOut.length === 0 || (baseN >= 20 && gotN < baseN * 0.8);
// 空壳占比过半就拦下：这是「平台不给」或「tab 全没点上」的信号，不能覆盖旧表
const tooEmpty = contentTotal < rowsOut.length * 0.5;
const guarded = tooFew || tooEmpty;

const stateObj = {
  平台: "抖音", 层: "L1 详情",
  采集日: day, 快照: snapId, 采集时刻: new Date().toISOString(),
  参数: { days: DAYS, limit: LIMIT, only: ONLY },
  窗口内条数: targets.length,
  本次新采条数: rowsOut.length - reused.length,
  复用历史条数: reused.length,
  复用上限天数: REUSE_MAX_DAYS,
  实取条数: rowsOut.length,
  成功条数: validTotal,
  有内容条数: contentTotal,
  失败: failed,
  跳过定时发布: schedSet.size,
  有流量来源: rowsOut.length - noSrc,
  有画像: rowsOut.length - noPf,
  有播放趋势: rowsOut.length - noTrend,
  趋势已触顶条数: cappedN,
  被守卫拦下: guarded,
  警告: problems,
  数据源: `快照/${snapId}/详情.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

// 明细：单作品完整原始。去掉 _raw 里已展开的部分再写，避免同一份数据存两次。
for (const r of rowsOut) {
  if (!r.ok) continue;
  const slim = JSON.parse(JSON.stringify(r, (k, v) => (k === "_raw" ? undefined : v)));
  await atomicWrite(`${SNAP}/明细/${r.id}.json`, JSON.stringify({
    fetched_at: r.fetched_at || new Date().toISOString(),   // 逐条时刻，别在这里统一取
    ...slim,
    raw: {
      work_search: null,   // 已在 one.statistics/desc 里，不重复
      play_source: ((r.tabs["流量分析"] || {})._raw || {}).src || null,
      search_keyword: ((r.tabs["流量分析"] || {})._raw || {}).kw || null,
      chapter: ((r.tabs["流量分析"] || {})._raw || {}).ch || null,
      progress: ((r.tabs["流量分析"] || {})._raw || {}).pg || null,
      bullet: (((r.tabs["流量分析"] || {})._raw || {}).bl || null),
      portrait: ((r.tabs["观众分析"] || {})._raw || {}).pr || null,
      others: ((r.tabs["观众分析"] || {})._raw || {}).ot || null,
      wordcloud: ((r.tabs["评论热词"] || {})._raw || {}).wc || null,
      metrics_trend_view: r.trend_raw.view,
      metrics_trend_subscribe: r.trend_raw.subscribe,
    },
  }, null, 1), "utf8");
}

if (guarded) {
  console.log(`\n⚠️ 守卫拦下：本次 ${rowsOut.length} 行（有效 ${validTotal}）/ 旧表 ${prevN} 行，不覆盖 详情.csv`);
  await atomicWrite(`${SNAP}/详情.csv`, csv);
  await atomicWrite(`${SNAP}/采集状态.json`, stateJson);
  console.log(JSON.stringify({ ok: false, guarded: true, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

await atomicWrite(`${DETAIL_DIR}/详情.csv`, csv);
await atomicWrite(`${SNAP}/详情.csv`, csv);
await atomicWrite(`${DETAIL_DIR}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);

// ---------------- 7) 汇总 ----------------
const sumOf = (k) => rowsOut.reduce((s, r) => s + n0(k(r)), 0);
const pDet = sumOf((r) => (r.statistics || {}).play_count);
const pL0 = sumOf((r) => r.view_l0);

console.log("\n=== L1 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  窗口天数: DAYS, 目标: targets.length, 实采: rowsOut.length, 成功: validTotal, 失败: failed.length,
  有流量来源: rowsOut.length - noSrc,
  有画像: rowsOut.length - noPf,
  有播放趋势: rowsOut.length - noTrend,
  热词非空: rowsOut.filter((r) => (((r.tabs["评论热词"] || {}).words) || []).length).length,
  播放合计_详情: pDet,
  播放合计_L0: pL0,
  播放差: pL0 ? `${(((pDet - pL0) / pL0) * 100).toFixed(2)}%` : "n/a",
  趋势对账最大偏差: (() => {
    const ds = rowsOut.map((r) => r.trend_diff).filter((d) => d !== null && d !== undefined);
    return ds.length ? `${(Math.min(...ds) * 100).toFixed(2)}% ~ ${(Math.max(...ds) * 100).toFixed(2)}%` : "n/a";
  })(),
  趋势跨度小时: (() => {
    const ls = rowsOut.map((r) => r.trend_span).filter((d) => d !== null && d !== undefined);
    return ls.length ? `${Math.min(...ls).toFixed(1)} ~ ${Math.max(...ls).toFixed(1)}` : "n/a";
  })(),
  趋势已触顶: `${cappedN}/${rowsOut.length}（累加小于播放属正常，缺口=14天后的长尾）`,
  趋势末点滞后小时: (() => {
    const ls = rowsOut.map((r) => r.trend_lag).filter((d) => d !== null && d !== undefined);
    return ls.length ? `${Math.min(...ls).toFixed(1)} ~ ${Math.max(...ls).toFixed(1)}` : "n/a";
  })(),
  警告: problems,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
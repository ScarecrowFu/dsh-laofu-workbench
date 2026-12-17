// 抖音本号 · L0 列表层
//
// 用法：ego-browser nodejs < skills/douyin-self/l0_list.js
//
// ============ 三条硬规则 ============
// 1) 被动钩子：只旁观页面自己发的响应，一个额外请求都不发
// 2) 钩子在文档创建前注入（CDP addScriptToEvaluateOnNewDocument）
// 3) 真人节奏：真实指针点击 + 真实滚轮 + 随机间隔
//
// ============ 相对旧版的四个修正（2026-12-07 实测后定稿）============
// A. 空值语义：字段缺失 ≠ 0（本轮最重要的修正）
//    平台对 10 条老作品只返回 9 个字段（view/like/comment/share/favorite/*_rate），
//    不返回 avg_view_second / cover_show / subscribe_count / homepage_visit_count /
//    danmaku_count / download_count / dislike_count。
//    旧 num() 把「字段不存在」和「值为 0」都变成 0，于是这 10 条被写成
//    「吸粉 0 / 弹幕 0 / 主页访问 0」——假 0 直接污染求和与中位数。
//    现在：字段不存在 / null / 空串 → 写空（= 没取到）；有值（含 0）→ 原值。
// B. 播放量不可得 → 留空 + 标记，不写 0
//    判据从「播放=0 且 平均播放时长>0」放宽为
//    「播放=0 且（平均播放时长>0 或 有任意互动）」。
//    放宽的原因：3 条作品连 avg_view_second 都没有，但点赞 89/101/7、
//    收藏 66/65/5。有 173 次互动却 0 播放物理上不可能，就是平台不返回。
//    实测命中 23 条（旧判据只命中 20 条）。
// C. 定时发布 → 单独一列「定时发布」（是/空）
//    旧版只在内存打标记，CSV 表头没有这列，写盘时丢了，导致与「真无播放」无法区分。
// D. 原子落盘 → 写 .tmp 再 rename
//    旧版直接 writeFile，中断会留半截 CSV，而它看起来像个正常文件。
//
// ============ 产出 ============
//   数据/douyin/作品清单.csv              固定名，永指向最新（下游只读这个）
//   数据/douyin/账号.json                 固定名
//   数据/douyin/采集状态.json             固定名，含「指向哪个快照」
//   数据/douyin/快照/20261207_2110/       每次采集一个目录，永不覆盖
//     作品清单.csv  账号.json  采集状态.json  work_list.json

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/douyin`;
const fs = await import("node:fs/promises");

const task = await taskSpace("抖音本号 · 采集");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const gap = () => sleep(rnd(800, 2200));
const slowGap = () => sleep(rnd(1800, 3600));

try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 0) 钩子（文档创建前注入）----------------
const HOOK_SRC = `
(function () {
  if (window.__DYHOOKED) return;
  window.__DYHOOKED = true;
  window.__CAP = {};
  var KEEP = /\\/janus\\/douyin\\/creator\\/|\\/aweme\\/v1\\/creator\\//;
  // 平台有的接口带尾斜杠、有的不带。统一去查询串 + 去尾斜杠，
  // 避免同一个接口出现两个键名（旧版踩过，waitFor 找不到）。
  function keyOf(u) {
    return String(u).split("?")[0].replace(/^https?:\\/\\/[^/]+/, "").replace(/\\/+$/, "");
  }
  function put(k, t) { (window.__CAP[k] = window.__CAP[k] || []).push(t); }
  var of = window.fetch;
  window.fetch = function () {
    var args = arguments;
    return of.apply(this, args).then(function (res) {
      try {
        var u = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (KEEP.test(u)) {
          res.clone().text().then(function (t) { put(keyOf(u), t); }).catch(function () {});
        }
      } catch (e) {}
      return res;
    });
  };
  var ox = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    var self = this;
    this.addEventListener("load", function () {
      try { if (KEEP.test(u)) put(keyOf(u), self.responseText); } catch (e) {}
    });
    return ox.apply(this, arguments);
  };
})();
`;
await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_SRC });
console.log("钩子已注入（导航前生效）");

async function takeAll(key) {
  const arr = await page.evaluate((k) => (window.__CAP && window.__CAP[k]) || [], key).catch(() => []);
  const out = [];
  for (const s of arr) { try { out.push(JSON.parse(s)); } catch (e) {} }
  return out;
}
async function waitFor(key, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const a = await takeAll(key);
    if (a.length) return a[a.length - 1];
    await sleep(350);
  }
  return null;
}

// 真人点击：元素中心 → 移动 → 停顿 → 点击
async function humanClick(finderSrc, label) {
  const rect = await page.evaluate((src) => {
    const find = new Function("return (" + src + ")")();
    const el = find();
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, finderSrc).catch(() => null);
  if (!rect) return false;
  await sleep(rnd(200, 450));
  await page.mouse.move(rect.x, rect.y, { label: label || "移动" });
  await sleep(rnd(160, 380));
  await page.mouse.click(rect.x, rect.y, { label: label || "点击" });
  return true;
}

const NAV_ITEM = (txt) => `() => [...document.querySelectorAll('span.douyin-creator-master-navigation-item-text')]
    .find(e => (e.innerText||'').trim() === '${txt}')`;

// ---------------- 1) 首页 → 账号级 ----------------
console.log("① 打开创作者后台首页");
await page.goto("https://creator.douyin.com/creator-micro/home", { timeout: 60000 });
await sleep(1500);

const emitAccount = (info) => {
  const v = info.douyin_user_verify_info || {};
  return {
    nick: v.nick_name || "", unique_id: v.douyin_unique_id || "",
    follower: Number(v.follower_count || 0),
    following: Number(v.following_count || 0),
    total_favorited: Number(v.total_favorited || 0),
    open_date: info.dashboard_opend_date || "",
  };
};

let account = null;
const info1 = await waitFor("/aweme/v1/creator/user/info", 20000);
if (info1) {
  account = emitAccount(info1);
  console.log(`   账号：${account.nick}（${account.unique_id}） 粉丝 ${account.follower} 获赞 ${account.total_favorited}`);
} else {
  console.log("   !! 首屏 user/info 未捕获");
  account = { nick: "", unique_id: "", follower: 0, following: 0, total_favorited: 0, open_date: "" };
}
await slowGap();

// ---------------- 2) 点「内容管理」 ----------------
console.log("② 点左侧「内容管理」");
await gap();
if (!await humanClick(NAV_ITEM("内容管理"), "打开内容管理")) {
  console.log("   菜单元素没找到，退回直跳（钩子仍随导航注入）");
  await page.goto("https://creator.douyin.com/creator-micro/content/manage", { timeout: 60000 });
}
await sleep(3000);

const listKey = "/janus/douyin/creator/pc/work_list";
const first = await waitFor(listKey, 25000);
if (!first) throw new Error("内容管理列表没出数据：页面未加载完或未登录");
const total = Number(first.total || 0);
console.log(`   列表首屏：${(first.items || []).length} 条 / 声明总数 ${total}`);

// ---------------- 3) 滚轮翻页 ----------------
console.log("③ 滚动翻页（页面自己发请求）");
const uniqOf = async () => {
  const got = await takeAll(listKey);
  const s = new Set();
  for (const pg of got) for (const a of (pg.aweme_list || [])) if (a.aweme_id) s.add(a.aweme_id);
  return s.size;
};

let lastPages = 1, still = 0, scrolls = 0, nUniq = 0;
while (scrolls < 40) {
  const got = await takeAll(listKey);
  nUniq = await uniqOf();
  if (total && nUniq >= total) { console.log(`   已收满 ${nUniq}/${total}`); break; }
  if (got.length === lastPages) still++; else { still = 0; lastPages = got.length; }
  if (still >= 4) { console.log(`   连续 4 次无新页，停止（${nUniq}/${total}）`); break; }

  scrolls++;
  await page.mouse.move(760, 600, { label: "移到列表区" }).catch(() => {});
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 2400).catch(() => {});
    await sleep(rnd(500, 1100));
  }
  await slowGap();
  if (scrolls % 3 === 0) {
    nUniq = await uniqOf();
    console.log(`   滚动 ${scrolls} 轮：${nUniq}/${total} 条`);
    await sleep(rnd(2000, 4000));
  }
}

// ---------------- 4) 汇总 ----------------
const pagesAll = await takeAll(listKey);
if (!pagesAll.length) throw new Error("work_list 一条都没抓到");

// ============ 空值语义（本轮核心修正）============
// 字段不存在 / null / 空串  → ""（没取到）
// 有值（含 0）              → 原值
// 旧版 num() 一律返回 0，把「平台没给」变成「真的是 0」，是最隐蔽的假 0 来源。
const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined && o[k] !== "";
const num = (o, k) => {                    // 数值列：缺失 → ""，有值 → Number
  if (!has(o, k)) return "";
  const v = Number(o[k]);
  return Number.isFinite(v) ? v : "";
};
const pct = (o, k) => {                    // 百分比列：缺失 → ""，有值 → ×100 两位
  if (!has(o, k)) return "";
  const v = Number(o[k]);
  return Number.isFinite(v) ? (v * 100).toFixed(2) : "";
};
const sec = (o, k) => {                    // 秒数列：缺失 → ""，有值 → 1 位小数
  if (!has(o, k)) return "";
  const v = Number(o[k]);
  return Number.isFinite(v) ? v.toFixed(1) : "";
};
// 只有求和/计算时才把空当 0，且不影响落盘
const n0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const dt = (ts) => {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const seen = new Set();
const rows = [];
let withFullId = 0;
const missingId = [];

// ============ 完整 ID 按 key 配对，绝不能按数组下标 ============
// items 与 aweme_list 长度不等且从第 4 位起整体错位（去重口径不同）。
// 用 create_time + 时长毫秒 建索引，已实测 0 冲突。
const idByKey = new Map();
for (const pg of pagesAll) {
  for (const a of (pg.aweme_list || [])) {
    if (!a || !a.aweme_id) continue;
    const k = `${a.create_time}_${n0((a.video || {}).duration)}`;
    if (!idByKey.has(k)) idByKey.set(k, String(a.aweme_id));
  }
}

// ============ metrics 完整度判定 ============
// 平台对部分老作品只返回 9 个「浅层」字段（view/like/comment/share/favorite/*_rate），
// 不返回 avg_view_second / cover_show / subscribe_count / homepage_visit_count /
// danmaku_count / download_count / dislike_count / *_proportion / completion_*。
// 这不是「这些指标是 0」，是「这批作品没给这批指标」。必须能区分，否则求和全错。
const DEEP = ["avg_view_second", "cover_show", "subscribe_count", "homepage_visit_count",
  "danmaku_count", "download_count", "completion_rate", "avg_view_proportion"];
const isDeep = (m) => DEEP.some((k) => has(m, k));

for (const pg of pagesAll) {
  const its = pg.items || [];
  for (const x of its) {
    const durMs = n0((x.video_info || {}).duration);   // 毫秒，全精度
    const fp = `${x.create_time}_${durMs}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    const fullId = idByKey.get(fp) || "";
    if (fullId) withFullId++; else missingId.push(fp);

    const m = x.metrics || {};
    const deep = isDeep(m);

    // ============ A. 播放量不可得判据（实测放宽后）============
    // 原判据「播放=0 且 平均播放时长>0」漏了 3 条：那 3 条连 avg_view_second 都没有，
    // 但点赞 89/101/7、收藏 66/65/5 —— 有互动不可能 0 播放，就是平台不返回。
    // 新判据：播放=0 且（平均播放时长>0 或 有任意互动）。
    const viewRaw = num(m, "view_count");
    const avgSec = num(m, "avg_view_second");
    const engage = n0(num(m, "like_count")) + n0(num(m, "comment_count"))
      + n0(num(m, "share_count")) + n0(num(m, "favorite_count"));
    const viewMissing = viewRaw === 0 && (n0(avgSec) > 0 || engage > 0);

    const sub = num(m, "subscribe_count");
    const unsub = num(m, "unsubscribe_count");
    // 净涨粉：两边都有值才算，缺一边就留空（不能当 0 减）
    const net = (sub === "" || unsub === "") ? "" : sub - unsub;

    rows.push({
      fp, id: fullId || String(x.id || ""),
      title: (x.description || "").replace(/\s+/g, " ").trim(),
      time: x.create_time, pub: dt(x.create_time),
      dur: (durMs / 1000).toFixed(1),
      status: (x.review && x.review.status !== undefined) ? x.review.status : "",
      metrics_full: deep ? "" : "简版",     // 简版 = 平台只给了 9 个浅层字段
      view: viewMissing ? "" : viewRaw,
      view_missing: viewMissing ? "是" : "",
      like: num(m, "like_count"), cmt: num(m, "comment_count"),
      share: num(m, "share_count"), fav: num(m, "favorite_count"), dm: num(m, "danmaku_count"),
      cover_show: num(m, "cover_show"), cover_ctr: pct(m, "cover_click_rate"),
      prog: pct(m, "avg_view_proportion"), avs: sec(m, "avg_view_second"),
      finish: pct(m, "completion_rate"), finish5: pct(m, "completion_rate_5s"),
      bounce2: pct(m, "bounce_rate_2s"),
      sub, unsub, net,
      like_rate: pct(m, "like_rate"), cmt_rate: pct(m, "comment_rate"),
      share_rate: pct(m, "share_rate"), fav_rate: pct(m, "favorite_rate"),
      sub_rate: pct(m, "subscribe_rate"), fan_view: pct(m, "fan_view_proportion"),
      home: num(m, "homepage_visit_count"), dl: num(m, "download_count"),
      dislike: num(m, "dislike_count"),
    });
  }
}
rows.sort((a, b) => b.time - a.time);

// ============ 兜底：aweme_list 有、items 没有的条目 ============
// 图文作品可能出现这种情况（items 是渲染列表，已去重）。只补能确定的，其余留空。
const missingRows = [];
for (const pg of pagesAll) {
  for (const a of (pg.aweme_list || [])) {
    if (!a || !a.aweme_id) continue;
    const durMs = n0((a.video || {}).duration);
    const fp = `${a.create_time}_${durMs}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    const st = a.statistics || {};
    const viewRaw = num(st, "play_count");
    const engage2 = n0(num(st, "digg_count")) + n0(num(st, "comment_count"))
      + n0(num(st, "share_count")) + n0(num(st, "collect_count"));
    missingRows.push({
      fp, id: String(a.aweme_id),
      title: (a.desc || "").replace(/\s+/g, " ").trim().slice(0, 200),
      time: a.create_time, pub: dt(a.create_time),
      dur: (durMs / 1000).toFixed(1),
      status: "", metrics_full: "仅基础",
      view: (viewRaw === 0 && engage2 > 0) ? "" : viewRaw,
      view_missing: (viewRaw === 0 && engage2 > 0) ? "是" : "",
      like: num(st, "digg_count"), cmt: num(st, "comment_count"),
      share: num(st, "share_count"), fav: num(st, "collect_count"),
      dm: "", cover_show: "", cover_ctr: "", prog: "", avs: "", finish: "", finish5: "",
      bounce2: "", sub: "", unsub: "", net: "", like_rate: "", cmt_rate: "",
      share_rate: "", fav_rate: "", sub_rate: "", fan_view: "", home: "", dl: "", dislike: "",
    });
  }
}
if (missingRows.length) {
  console.log(`   ⚠ items 缺 ${missingRows.length} 条，已用 aweme_list 基础字段补上（无 metrics，指标列留空）`);
  for (const r of missingRows) console.log(`     ${r.id}  ${r.pub}  ${r.title.slice(0, 40)}`);
  rows.push(...missingRows);
  rows.sort((a, b) => b.time - a.time);
}

// ============ B. 定时发布单独成列 ============
// create_time 晚于采集时刻 = 后台已有但还没发出去，指标全 0 属正常。
// 判据用时间，不能只看「指标全 0」——真发出去但没人看也会全 0。
const nowSec = Math.floor(Date.now() / 1000);
const scheduled = rows.filter((r) => r.time > nowSec + 60);
for (const r of rows) r.scheduled = r.time > nowSec + 60 ? "是" : "";
if (scheduled.length) {
  console.log(`   ⚠ 有 ${scheduled.length} 条定时发布（发布时间晚于现在），指标全 0 属正常：`);
  for (const r of scheduled) console.log(`     ${r.id}  ${r.pub}  ${r.title.slice(0, 36)}`);
}

// ---------------- 5) 落盘 ----------------
const HEAD = [
  "作品指纹", "作品ID", "标题", "发布时间", "时长秒", "作品状态", "指标完整", "定时发布",
  "播放量", "播放不可得", "点赞数", "评论数",
  "分享数", "收藏数", "弹幕数", "封面曝光数", "封面点击率%", "平均播放占比%", "平均播放时长秒",
  "完播率%", "5秒完播率%", "2秒跳出率%", "吸粉量", "脱粉量", "净涨粉",
  "点赞率%", "评论率%", "分享率%", "收藏率%", "吸粉率%", "粉丝播放占比%",
  "主页访问量", "下载数", "不感兴趣数",
];
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const lines = [HEAD.join(",")];
for (const r of rows) {
  lines.push([
    r.fp, r.id, r.title, r.pub, r.dur, r.status, r.metrics_full, r.scheduled,
    r.view, r.view_missing, r.like, r.cmt, r.share, r.fav, r.dm,
    r.cover_show, r.cover_ctr, r.prog, r.avs, r.finish, r.finish5, r.bounce2,
    r.sub, r.unsub, r.net,
    r.like_rate, r.cmt_rate, r.share_rate, r.fav_rate, r.sub_rate, r.fan_view,
    r.home, r.dl, r.dislike,
  ].map(cell).join(","));
}
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";

const day = new Date().toLocaleDateString("sv-SE").replace(/-/g, "");
const hhmm = new Date().toTimeString().slice(0, 5).replace(":", "");

// ============ 目录结构（2026-12-07 改为快照制）============
// 数据/douyin/
//   作品清单.csv      ← 固定名，永远是最新一次（下游只读这个）
//   账号.json         ← 固定名
//   采集状态.json     ← 固定名，含「指向哪个快照」
//   快照/
//     20261207_2110/  ← 每次采集一个目录，永不覆盖、永不删
//       作品清单.csv
//       账号.json
//       采集状态.json
//       work_list.json
//
// 为什么改成快照目录：原来按文件名加日期（作品清单_20261207.csv），
// 采集天数一多，根目录会堆几百个平铺文件，找东西全靠日期猜。
// 改成目录后根目录永远只有 3 个文件，历史全在 快照/ 下一层，
// 而且「同一天跑多次」天然不冲突——时间精确到分钟，各占一个目录。
const SNAP_ROOT = `${OUT}/快照`;
let snapId = `${day}_${hhmm}`;
// 同一分钟跑两次的极端情况：加 -2、-3
{
  let i = 2;
  while (true) {
    try { await fs.access(`${SNAP_ROOT}/${snapId}`); snapId = `${day}_${hhmm}-${i++}`; }
    catch (e) { break; }
  }
}
const SNAP = `${SNAP_ROOT}/${snapId}`;
await fs.mkdir(`${SNAP}`, { recursive: true });

// ============ 原子写入 ============
// 写 .tmp 再 rename。直接覆盖会留半截 CSV，而它看起来像个正常文件。
async function atomicWrite(path, content) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, path);
}

// ============ 覆盖守卫（0 条 / 骤减 一律不写固定名）============
// 注意：守卫只保护「固定名」那份。快照目录是这次采集的原始记录，
// 哪怕条数骤减也要写——否则「为什么这次只采到 3 条」就无从查起。
let prevN = 0;
try {
  const old = await fs.readFile(`${OUT}/作品清单.csv`, "utf8");
  prevN = Math.max(0, old.replace(/^\ufeff/, "").trim().split(/\r?\n/).length - 1);
} catch (e) { /* 首次跑 */ }

const rawPayload = JSON.stringify({
  fetched_at: new Date().toISOString(), total, pages: pagesAll.length,
  items: pagesAll.flatMap((p) => p.items || []),
  aweme_list: pagesAll.flatMap((p) => p.aweme_list || []),
}, null, 1);

const guarded = rows.length === 0 || (prevN >= 50 && rows.length < prevN * 0.8);
if (guarded) {
  console.log(`\n⚠️ 守卫拦下：本次 ${rows.length} 条 / 旧表 ${prevN} 条，不覆盖 作品清单.csv`);
  // 快照照样留，但标成「被拦下」，便于事后查这次为什么不对
  await atomicWrite(`${SNAP}/work_list.json`, rawPayload);
  await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify({
    快照: snapId, 平台: "抖音", 采集日: day,
    声明总数: total, 实取条数: rows.length,
    被守卫拦下: true, 旧表条数: prevN,
    说明: "本次条数异常，未写入固定名文件；快照保留供排查",
  }, null, 1), "utf8");
  console.log(JSON.stringify({ ok: false, guarded: true, got: rows.length, prev: prevN, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

// ============ 落盘 ============
// 固定名（下游读）+ 本次快照（留档），各写一份。
const accJson = JSON.stringify({ ...account, fetched_at: new Date().toISOString(), n_works: rows.length, declared_total: total, pages: pagesAll.length }, null, 1);
await atomicWrite(`${OUT}/作品清单.csv`, csv);
await atomicWrite(`${SNAP}/作品清单.csv`, csv);
await atomicWrite(`${OUT}/账号.json`, accJson);
await atomicWrite(`${SNAP}/账号.json`, accJson);
await atomicWrite(`${SNAP}/work_list.json`, rawPayload);

// ---------------- 6) 自检 ----------------
const problems = [];
if (total && rows.length < total) problems.push(`条数不足 ${rows.length}/${total}（差 ${total - rows.length}）`);
const nFullId = withFullId + missingRows.length;
if (nFullId < rows.length) problems.push(`完整ID缺 ${rows.length - nFullId} 条`);
if (missingId.length) problems.push(`按指纹配不到 aweme_id ${missingId.length} 条`);
if (missingRows.length) problems.push(`items 缺 ${missingRows.length} 条，已用 aweme_list 补基础字段`);

// 唯一性
const nFp = new Set(rows.map((r) => r.fp)).size;
if (nFp < rows.length) problems.push(`作品指纹重复 ${rows.length - nFp} 条`);

// 播放不可得
const nViewMissing = rows.filter((r) => r.view_missing === "是").length;
if (nViewMissing) problems.push(`${nViewMissing} 条播放量不可得（平台不返回，已留空不写 0）`);

// 指标完整度
const nBrief = rows.filter((r) => r.metrics_full === "简版").length;
const nBasic = rows.filter((r) => r.metrics_full === "仅基础").length;
if (nBrief) problems.push(`${nBrief} 条只有简版指标（平台只给 9 个浅层字段，其余列已留空不写 0）`);
if (nBasic) problems.push(`${nBasic} 条只有基础字段（items 里没有，从 aweme_list 补）`);

// 定时发布
if (scheduled.length) problems.push(`含 ${scheduled.length} 条定时发布（指标全 0 属正常）`);

if (!account.nick) problems.push("账号级未捕获");

// ============ 各列真实可取数（判断「空」是没采到还是平台没给）============
const COLS = ["播放量", "点赞数", "评论数", "分享数", "收藏数", "弹幕数", "封面曝光数",
  "封面点击率%", "平均播放占比%", "平均播放时长秒", "完播率%", "5秒完播率%", "2秒跳出率%",
  "吸粉量", "脱粉量", "净涨粉", "点赞率%", "评论率%", "分享率%", "收藏率%", "吸粉率%",
  "粉丝播放占比%", "主页访问量", "下载数", "不感兴趣数"];
const KEYMAP = {
  "播放量": "view", "点赞数": "like", "评论数": "cmt", "分享数": "share", "收藏数": "fav",
  "弹幕数": "dm", "封面曝光数": "cover_show", "封面点击率%": "cover_ctr",
  "平均播放占比%": "prog", "平均播放时长秒": "avs", "完播率%": "finish",
  "5秒完播率%": "finish5", "2秒跳出率%": "bounce2", "吸粉量": "sub", "脱粉量": "unsub",
  "净涨粉": "net", "点赞率%": "like_rate", "评论率%": "cmt_rate", "分享率%": "share_rate",
  "收藏率%": "fav_rate", "吸粉率%": "sub_rate", "粉丝播放占比%": "fan_view",
  "主页访问量": "home", "下载数": "dl", "不感兴趣数": "dislike",
};
const coverage = {};
for (const c of COLS) {
  const k = KEYMAP[c];
  coverage[c] = rows.filter((r) => r[k] !== "" && r[k] !== null && r[k] !== undefined).length;
}

// 采集状态：固定名一份（指向本次快照）+ 快照内一份（自包含，单看这个目录也够）
const stateObj = {
  平台: "抖音",
  采集日: day,
  快照: snapId,
  采集时刻: new Date().toISOString(),
  声明总数: total,
  实取条数: rows.length,
  是否取全: !total || rows.length >= total,
  完整ID条数: nFullId,
  补自aweme_list条数: missingRows.length,
  播放不可得条数: nViewMissing,
  简版指标条数: nBrief,
  定时发布条数: scheduled.length,
  页数: pagesAll.length,
  粉丝: account.follower ?? null,
  最新作品: rows[0] ? rows[0].pub.slice(0, 10) : null,
  最早作品: rows.length ? rows[rows.length - 1].pub.slice(0, 10) : null,
  各列可取条数: coverage,
  警告: problems,
  数据源: `快照/${snapId}/作品清单.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);
await atomicWrite(`${OUT}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);

// ============ 求和：空不当 0 混进分母，同时报「几个数参与」============
const agg = (k) => {
  let s = 0, n = 0;
  for (const r of rows) {
    const v = r[k];
    if (v === "" || v === null || v === undefined) continue;
    const x = Number(v);
    if (Number.isFinite(x)) { s += x; n++; }
  }
  return { sum: s, n };
};

console.log("\n=== L0 完成 ===");
const A = (k) => { const a = agg(k); return `${a.sum}（${a.n}/${rows.length} 条有值）`; };
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  粉丝: account.follower, 作品数: rows.length, 声明总数: total,
  页数: pagesAll.length, 完整ID: `${nFullId}/${rows.length}`, 滚动轮数: scrolls,
  播放不可得: nViewMissing, 简版指标: nBrief,
  最新: rows[0] ? rows[0].pub.slice(0, 10) : null,
  最早: rows.length ? rows[rows.length - 1].pub.slice(0, 10) : null,
  播放合计: A("view"),
  点赞合计: A("like"),
  收藏合计: A("fav"),
  吸粉合计: A("sub"),
  脱粉合计: A("unsub"),
  净涨粉合计: A("net"),
  主页访问合计: A("home"),
  警告: problems,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
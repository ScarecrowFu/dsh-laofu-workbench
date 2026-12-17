// B 站本号 · L0 列表层
//
// 用法：ego-browser nodejs < skills/bili-self/l0_list.js
//
// ============ 这一层为什么要把两个接口合起来 ============
// 2026-12-07 实测：
//   数据中心 /x/web/data/archive/index    → 268 条，含 real_stat（播放/涨粉/完播）
//   稿件管理 /x/web/archives              → 198 条，含 stat（赞/币/藏/享/评/弹幕）+ 状态
//
// 两个数不一样，差 71 条（268 − 197 交集 = 71，另有 1 条只在稿件管理）。
// 只在数据中心的那 71 条，用公开接口 x/web-interface/view 查是 -404「啥都木有」——
// 它们是**付费课程/充电专属的分集**，不对外公开，所以没有管理状态；
// 但平台仍然在给它们统计播放与涨粉。
//
// 结论：**任何一个接口都不完整**。
//   · 只用数据中心 → 71 条没有任何互动数（赞/币/藏/评全空）
//   · 只用稿件管理 → 丢掉 71 条（占 26%）的播放与涨粉
// 所以 L0 以「数据中心为全集基底 + 稿件管理补字段 + 只在稿件管理的补进来」，
// 并用 `来源` 列标明每条来自哪里，任何一行的空值都能立刻解释。
//
// ============ 取数方式：一个被动、一个主动 ============
// · 稿件管理有真实的分页控件（li.bcc-pagination-next）→ **点它**，页面自己发请求，零额外请求
// · 数据中心页面上**没有分页控件**（实测滚到底也不翻页，只有首屏 20 条）
//   → 只能主动 page.fetch 换 pn。URL 形状与页面首屏发出的完全一致
//     （只换 pn/ps）（已验证 pn=1..14 全部 code=0），风险等价于点分页按钮。
// · 两者都是同源 GET、带 cookie、不带签名、只读。
//
// ============ 三条硬规则照旧 ============
// 1) 被动优先：有控件就点，没控件才主动请求
// 2) 坐标运行时算，滚动后再算
// 3) 真人节奏：请求间隔 0.8–2 秒，翻页之间 2–4 秒
//
// ============ 相对旧记录的四处修正（2026-12-07 实测）============
// A. `ptime` 才是发布时间，`ctime` 是投稿时间（旧文档把 ctime 当发布时间，且换算错了 6 小时）
// B. `stat` 在 `arc_audits[i]` 外层，不在 `Archive` 里（旧文档写 Archive.stat）
// C. 稿件管理的 `ps` 参数**无效**，恒为 10（传 50/100/200 都还是 10 条）
// D. `real_stat` 里 `play` 是数字，`fans`/`full_play_ratio` 是字符串（混着的，要逐字段转）
//
// ============ 互动量不许「缺项当 0」（第一次跑完改的）============
// 「仅数据中心」的 71 条只有 likes / reply 两个互动字段，
// 投币 / 收藏 / 分享 / 弹幕**整个键不存在**。若按 n0() 当 0 相加，
// 这 71 条的互动量会系统性偏低（少算币和藏，而付费课程的币藏往往不低）。
// 所以四项任一缺失 → 互动量留空 + `采集完整度=缺互动明细`，让下游自己决定要不要用。
//
// ============ 产出 ============
//   数据/bili/作品清单.csv        固定名
//   数据/bili/账号.json           固定名
//   数据/bili/采集状态.json       固定名
//   数据/bili/快照/YYYYMMDD_HHMM/
//     作品清单.csv  账号.json  采集状态.json  raw.json

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/bili`;
const fs = await import("node:fs/promises");

const task = await taskSpace("B站本号 · L0");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const gap = () => sleep(rnd(800, 1800));
const pageGap = () => sleep(rnd(2000, 4000));

try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 0) 钩子（备用：记录页面自己发的 archives）----------------
const HOOK_SRC = `
(function () {
  if (window.__BL0) return;
  window.__BL0 = {};
  var KEEP = /\\/x\\/web\\/archives/;
  function keyOf(u) {
    return String(u).split("?")[0].replace(/^https?:\\/\\/[^/]+/, "").replace(/^\\/\\//, "/").replace(/\\/+$/, "");
  }
  function put(k, t) { (window.__BL0[k] = window.__BL0[k] || []).push(t); }
  var of = window.fetch;
  window.fetch = function () {
    var args = arguments;
    var u = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
    return of.apply(this, args).then(function (res) {
      try { if (KEEP.test(u)) { var k = keyOf(u); res.clone().text().then(function (t) { put(k, t); }).catch(function () {}); } } catch (e) {}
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
console.log("钩子已注入");

async function takeHook() {
  const arr = await page.evaluate(() => {
    const o = window.__BL0 || {};
    const out = [];
    for (const k of Object.keys(o)) for (const t of (o[k] || [])) out.push(t);
    return out;
  }).catch(() => []);
  const res = [];
  for (const t of arr) { try { res.push(JSON.parse(t)); } catch (e) {} }
  return res;
}

// ---------------- 工具 ----------------
const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined && o[k] !== "";
// 数值列：字段不存在 / null / 空串 → ""；有值（含 0）→ Number
const num = (o, k) => {
  if (!has(o, k)) return "";
  const v = Number(o[k]);
  return Number.isFinite(v) ? v : "";
};
// 万分位 → %（B 站把百分比放大 10000 存整数，3900 = 39.00%）
const wf = (o, k) => {
  if (!has(o, k)) return "";
  const v = Number(o[k]);
  return Number.isFinite(v) ? (v / 100).toFixed(2) : "";
};
const n0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const dt = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const day = (ts) => dt(ts).slice(0, 10);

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
  await sleep(rnd(250, 500));
  await page.mouse.move(rect.x, rect.y, { label: label || "移动" });
  await sleep(rnd(180, 400));
  await page.mouse.click(rect.x, rect.y, { label: label || "点击" });
  return true;
}

// 主动 GET（同源、带 cookie、不带签名）
async function getJSON(url, label) {
  let last = "";
  for (let i = 0; i < 3; i++) {
    try {
      const r = await page.fetch(url, { credentials: "include", timeout: 25000 });
      if (r.status === 412 || r.status === 403) { last = `http ${r.status}`; await sleep(4000 * (i + 1)); continue; }
      const j = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
      if (j.code === -352 || j.code === -412 || j.code === -799) { last = `code ${j.code}`; await sleep(3000 * (i + 1)); continue; }
      return j;
    } catch (e) { last = String(e); await sleep(1500 * (i + 1)); }
  }
  return { code: -1, message: `retry exhausted: ${last} @${label}` };
}

const problems = [];
const notes = [];

// ---------------- 1) 账号级 ----------------
console.log("① 账号级（nav + relation/stat）");
await page.goto("https://member.bilibili.com/platform/upload-manager/article", { timeout: 60000 })
  .catch((e) => console.log("   导航异常：" + e.message));
await sleep(rnd(4000, 6000));

let account = { uname: "", mid: "", level: "", follower: "", following: "" };
{
  const nav = await getJSON("https://api.bilibili.com/x/web-interface/nav", "nav");
  if (nav.code === 0 && nav.data) {
    account.uname = nav.data.uname || "";
    account.mid = String(nav.data.mid || "");
    account.level = ((nav.data.level_info || {}).current_level) ?? "";
    console.log(`   账号：${account.uname}（mid=${account.mid}）Lv${account.level}`);
  } else {
    problems.push(`nav 失败 code=${nav.code} ${nav.message || ""}（可能未登录）`);
  }
  await gap();
  if (account.mid) {
    const st = await getJSON(`https://api.bilibili.com/x/relation/stat?vmid=${account.mid}`, "stat");
    if (st.code === 0 && st.data) {
      account.follower = num(st.data, "follower");
      account.following = num(st.data, "following");
      console.log(`   粉丝 ${account.follower} / 关注 ${account.following}`);
    } else {
      problems.push(`relation/stat 失败 code=${st.code}`);
    }
  }
  await gap();
}

// ---------------- 2) 稿件管理：点下一页（被动）----------------
console.log("② 稿件管理（点「下一页」，页面自己发请求）");
const archives = [];
{
  // 首屏已经在上面 goto 时发出，先从钩子里收一遍
  await sleep(rnd(1500, 2500));
  const first = await takeHook();
  for (const j of first) for (const a of ((j.data || {}).arc_audits || [])) archives.push(a);
  let declared = 0;
  for (const j of first) { const c = ((j.data || {}).page || {}).count; if (c) declared = c; }
  console.log(`   首屏 ${archives.length} 条 / 声明 ${declared}`);

  const totalPages = declared ? Math.ceil(declared / 10) : 20;
  let clicks = 0;
  // 已有页数（点一次下一页多一页）
  let pagesFetched = Math.max(1, Math.ceil(archives.length / 10));
  while (pagesFetched < totalPages && clicks < totalPages + 5) {
    const ok = await humanClick(
      "() => document.querySelector('li.bcc-pagination-next')",
      "翻到下一页稿件");
    if (!ok) { notes.push("稿件管理下一页按钮不见了，按已取条数收工"); break; }
    clicks++;
    await pageGap();
    const got = await takeHook();
    // 钩子里现在有全部页，去重后重算
    const seen = new Set();
    archives.length = 0;
    for (const j of got) for (const a of ((j.data || {}).arc_audits || [])) {
      const bv = ((a.Archive || {}).bvid) || "";
      if (!bv || seen.has(bv)) continue;
      seen.add(bv);
      archives.push(a);
    }
    pagesFetched = Math.max(pagesFetched, Math.ceil(archives.length / 10));
    if (clicks % 5 === 0) console.log(`   翻页 ${clicks} 次：${archives.length}/${declared}`);
  }
  console.log(`   稿件管理实取 ${archives.length} 条 / 声明 ${declared}（点击 ${clicks} 次）`);
  if (declared && archives.length < declared) {
    problems.push(`稿件管理条数不足 ${archives.length}/${declared}`);
  }
}

// ---------------- 3) 数据中心：主动换 pn（页面无分页控件）----------------
console.log("③ 数据中心（页面无分页控件，按 pn 主动拉）");
const dcList = [];
let dcTotal = 0;
{
  // 先打一次拿 total（同时也确认接口还活着）
  const j1 = await getJSON(
    "//member.bilibili.com/x/web/data/archive/index?pn=1&ps=20&scene=archive_compare&order=0", "dc1");
  if (j1.code !== 0) {
    problems.push(`数据中心首页失败 code=${j1.code} ${j1.message || ""}`);
  } else {
    dcTotal = ((j1.data || {}).pager || {}).total || 0;
    dcList.push(...((j1.data || {}).list || []));
    console.log(`   pn=1：${dcList.length} 条 / 声明 ${dcTotal}`);
    const ps = ((j1.data || {}).pager || {}).ps || 20;
    const pages = Math.ceil(dcTotal / ps);
    for (let pn = 2; pn <= pages; pn++) {
      await gap();
      const j = await getJSON(
        `//member.bilibili.com/x/web/data/archive/index?pn=${pn}&ps=${ps}&scene=archive_compare&order=0`, `dc${pn}`);
      const l = ((j.data || {}).list || []);
      if (!l.length) { notes.push(`数据中心 pn=${pn} 返回 0 条（声明 ${dcTotal} 条 / ${pages} 页）`); break; }
      dcList.push(...l);
      if (pn % 4 === 0 || pn === pages) console.log(`   pn=${pn}：累计 ${dcList.length}/${dcTotal}`);
    }
    // 真实页间节奏：每 4 页歇一下
    if (dcList.length < dcTotal) problems.push(`数据中心条数不足 ${dcList.length}/${dcTotal}`);
  }
}
const dcUniq = new Map();
for (const x of dcList) if (x.bvid) dcUniq.set(x.bvid, x);
console.log(`   数据中心去重后 ${dcUniq.size} 条`);

// ---------------- 4) 合并 ----------------
console.log("④ 合并两个口径");
const acMap = new Map();
for (const a of archives) {
  const A = a.Archive || {};
  if (A.bvid) acMap.set(A.bvid, a);
}
const allBvid = new Set([...dcUniq.keys(), ...acMap.keys()]);
console.log(`   数据中心 ${dcUniq.size} + 稿件管理 ${acMap.size} → 并集 ${allBvid.size}`);

const seenAc = new Set(), seenDc = new Set();
const rows = [];
const nowSec = Math.floor(Date.now() / 1000);

for (const bvid of allBvid) {
  const dc = dcUniq.get(bvid) || null;
  const ac = acMap.get(bvid) || null;
  const A = ac ? (ac.Archive || {}) : {};
  const stAc = ac ? (ac.stat || {}) : {};
  const stDc = dc ? (dc.real_stat || {}) : {};
  const stDcCache = dc ? (dc.stat || {}) : {};

  const src = (dc && ac) ? "both" : (dc ? "仅数据中心" : "仅稿件管理");
  if (dc) seenDc.add(bvid);
  if (ac) seenAc.add(bvid);

  // 播放：real_stat 是准的；没有 real_stat 才退回 stat.play（那是延迟缓存）
  const play = has(stDc, "play") ? num(stDc, "play") : num(stDcCache, "play");
  const playCache = has(stDcCache, "play") ? num(stDcCache, "play") : "";

  // 互动：优先稿件管理 stat（六个都在），没有就用数据中心 real_stat 的 likes/reply
  const like = has(stAc, "like") ? num(stAc, "like") : num(stDc, "likes");
  const reply = has(stAc, "reply") ? num(stAc, "reply") : num(stDc, "reply");
  const coin = has(stAc, "coin") ? num(stAc, "coin") : "";
  const fav = has(stAc, "favorite") ? num(stAc, "favorite") : "";
  const share = has(stAc, "share") ? num(stAc, "share") : "";
  const dm = has(stAc, "danmaku") ? num(stAc, "danmaku") : "";

  // 涨粉：数据中心独有
  const fan = num(stDc, "fans");
  const unfan = num(A, "unfollow");   // 稿件管理 Archive 里没有，通常是空

  const ptime = has(A, "ptime") ? num(A, "ptime") : (dc ? num(dc, "pubtime") : "");
  const ctime = has(A, "ctime") ? num(A, "ctime") : (dc ? num(dc, "ctime") : "");
  const dur = has(A, "duration") ? num(A, "duration") : (dc ? num(dc, "duration") : "");

  // 定时发布：发布时间晚于现在
  const scheduled = (ptime !== "" && Number(ptime) > nowSec + 60) ? "是" : "";
  // 投稿→发布延迟（小时）。定时发布/审核排队会有差值
  const lagH = (ptime !== "" && ctime !== "" && Number(ctime) > 0)
    ? ((Number(ptime) - Number(ctime)) / 3600).toFixed(1) : "";

  // 指标完整度：三种来源各有各的缺项，必须能一眼看出来
  //   both        → 六项互动（赞/币/藏/享/评/弹幕）全有
  //   仅数据中心  → 只有 点赞/评论（real_stat 只给 likes/reply），**没有投币/收藏/分享/弹幕**
  //   仅稿件管理  → 连播放都没有（数据中心还没收录，多为审核中）
  const metrics = src === "both" ? "" : (src === "仅数据中心" ? "缺互动明细" : "缺播放");

  // 播放不可得判据（沿用抖音那套放宽后的判据）
  // play=0 但有互动 → 物理上不成立，判为平台不返回
  const engage = n0(like) + n0(reply) + n0(coin) + n0(fav) + n0(share);
  const viewMissing = play !== "" && Number(play) === 0 && engage > 0;

  // ============ 互动量：四项任一缺失就留空，不许「缺项当 0」============
  // 「仅数据中心」的 71 条只有点赞和评论，投币/收藏/分享整个字段不存在。
  // 如果按 n0() 当 0 加进去，互动量会系统性低估（少算币和藏），
  // 而这 71 条恰恰是付费课程分集——币藏往往不低。
  // 与其给个偏小的假数，不如留空，让下游按 `采集完整度` 分组处理。
  const interMissing = (like === "" || coin === "" || fav === "" || reply === "");
  const inter = (like === "" && coin === "" && fav === "" && reply === "")
    ? "" : (interMissing ? "" : Number(like) + Number(coin) + Number(fav) + Number(reply));

  // 状态文案：-50 平台只给了数字，没给可读描述，不要瞎猜它的含义
  const stDesc = has(A, "state_desc") ? String(A.state_desc || "") : "";
  const stCode = has(A, "state") ? A.state : "";
  const stateText = (stDesc && stDesc !== String(stCode)) ? stDesc
    : (stCode === "" ? "" : `未知状态码(${stCode})`);

  rows.push({
    bvid, aid: (has(A, "aid") ? String(A.aid) : (dc ? String(dc.aid) : "")),
    title: String((has(A, "title") ? A.title : (dc ? dc.title : "")) || "").replace(/\s+/g, " ").trim(),
    ptime: ptime === "" ? 0 : Number(ptime),
    pub: dt(ptime), submit: dt(ctime), lagH,
    age: ptime === "" ? "" : Math.floor((nowSec - Number(ptime)) / 86400),
    dur, durMin: dur === "" ? "" : (Number(dur) / 60).toFixed(1),
    state: stateText,
    stateCode: stCode,
    src, metrics, scheduled,
    view: viewMissing ? "" : play, viewMissing: viewMissing ? "是" : "",
    playCache,
    like, coin, fav, share, reply, dm, inter,
    fan,
    finishRate: wf(stDc, "full_play_ratio"),
    tag: has(A, "tag") ? String(A.tag || "") : "",
    zone: ac ? String(ac.typename || "") : "",
    parentZone: ac ? String(ac.parent_tname || "") : "",
    link: `https://www.bilibili.com/video/${bvid}`,
  });
}
rows.sort((a, b) => (b.ptime || 0) - (a.ptime || 0));

// ---------------- 5) 落盘 ----------------
// ============ L0 只放「列表层真能拿到」的列 ============
// 2026-12-07 第一次跑完发现：转粉率/粉丝播放占比/互动率/3秒跳出率/平均播放时长
// 这 5 列在 L0 恒为空——它们是**单条详情页（L1）**才有的字段。
// 把它们放进 L0 的唯一后果是：读者看到 269/269 全空，以为采集坏了。
// 所以 L0 只保留能填满的列；那 5 列在 L1 的 `详情.csv` 里，不在这。
const HEAD = [
  "bvid", "aid", "标题", "发布", "距今天数", "投稿", "投稿到发布小时", "时长秒", "时长分",
  "状态", "状态码", "来源", "采集完整度", "定时发布",
  "播放", "播放不可得", "播放_缓存值", "点赞", "投币", "收藏", "分享", "评论", "弹幕", "互动量",
  "涨粉", "完播率%",
  "标签", "分区", "父分区", "链接",
];
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const lines = [HEAD.join(",")];
for (const r of rows) {
  lines.push([
    r.bvid, r.aid, r.title, r.pub, r.age, r.submit, r.lagH, r.dur, r.durMin,
    r.state, r.stateCode, r.src, r.metrics, r.scheduled,
    r.view, r.viewMissing, r.playCache, r.like, r.coin, r.fav, r.share, r.reply, r.dm, r.inter,
    r.fan, r.finishRate,
    r.tag, r.zone, r.parentZone, r.link,
  ].map(cell).join(","));
}
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";

const dayStr = new Date().toLocaleDateString("sv-SE").replace(/-/g, "");
const hhmm = new Date().toTimeString().slice(0, 5).replace(":", "");
const SNAP_ROOT = `${OUT}/快照`;
let snapId = `${dayStr}_${hhmm}`;
{
  let i = 2;
  while (true) {
    try { await fs.access(`${SNAP_ROOT}/${snapId}`); snapId = `${dayStr}_${hhmm}-${i++}`; }
    catch (e) { break; }
  }
}
const SNAP = `${SNAP_ROOT}/${snapId}`;
await fs.mkdir(SNAP, { recursive: true });

async function atomicWrite(path, content) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, path);
}

// 覆盖守卫
let prevN = 0;
try {
  const old = await fs.readFile(`${OUT}/作品清单.csv`, "utf8");
  prevN = Math.max(0, old.replace(/^\ufeff/, "").trim().split(/\r?\n/).length - 1);
} catch (e) {}

const guarded = rows.length === 0
  || (prevN >= 50 && rows.length < prevN * 0.8)
  // 博主位骤减：稿件管理/数据中心任一整个挂了，合并结果会明显缩水
  || (dcUniq.size === 0);

const rawPayload = JSON.stringify({
  fetched_at: new Date().toISOString(),
  dc_total: dcTotal, dc_list: [...dcUniq.values()],
  ac_count: archives.length, ac_list: archives,
}, null, 1);

if (guarded) {
  console.log(`\n⚠️ 守卫拦下：本次 ${rows.length} 条 / 旧表 ${prevN} 条，不覆盖 作品清单.csv`);
  await atomicWrite(`${SNAP}/raw.json`, rawPayload);
  await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify({
    快照: snapId, 平台: "B站", 采集日: dayStr,
    数据中心声明: dcTotal, 数据中心实取: dcUniq.size,
    稿件管理实取: archives.length, 合并条数: rows.length,
    被守卫拦下: true, 旧表条数: prevN,
    说明: "本次条数异常，未写入固定名文件；快照保留供排查",
    警告: problems, 备注: notes,
  }, null, 1), "utf8");
  console.log(JSON.stringify({ ok: false, guarded: true, got: rows.length, prev: prevN, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

// ---------------- 6) 自检 ----------------
const nBoth = rows.filter((r) => r.src === "both").length;
const nOnlyDc = rows.filter((r) => r.src === "仅数据中心").length;
const nOnlyAc = rows.filter((r) => r.src === "仅稿件管理").length;
const nViewMissing = rows.filter((r) => r.viewMissing === "是").length;
const nScheduled = rows.filter((r) => r.scheduled === "是").length;
const nBv = new Set(rows.map((r) => r.bvid)).size;
if (nBv < rows.length) problems.push(`bvid 重复 ${rows.length - nBv} 条`);
if (!account.uname) problems.push("账号级未捕获 nick");

// 只在稿件管理的那 1 条是「通过审核，等待发布」，属正常，不报警但要说明
if (nOnlyAc) notes.push(`${nOnlyAc} 条只在稿件管理（数据中心还没收录，多为审核中/等待发布）`);
if (nOnlyDc) notes.push(`${nOnlyDc} 条只在数据中心（付费课程/充电专属分集：公开接口 -404，无管理状态、无投币/收藏/分享/弹幕）`);
if (nViewMissing) notes.push(`${nViewMissing} 条播放不可得（播放=0 但有互动，已留空不写 0）`);

// 各列真实可取数
const COLS = ["播放", "点赞", "投币", "收藏", "分享", "评论", "弹幕", "互动量", "涨粉", "完播率%"];
const KEYMAP = {
  "播放": "view", "点赞": "like", "投币": "coin", "收藏": "fav", "分享": "share",
  "评论": "reply", "弹幕": "dm", "互动量": "inter", "涨粉": "fan", "完播率%": "finishRate",
};
const coverage = {};
for (const c of COLS) coverage[c] = rows.filter((r) => r[KEYMAP[c]] !== "" && r[KEYMAP[c]] !== null).length;

const accJson = JSON.stringify({
  platform: "bilibili", uname: account.uname, mid: account.mid, level: account.level,
  follower: account.follower, following: account.following,
  fetched_at: new Date().toISOString(),
  n_works: rows.length, dc_total: dcTotal, ac_count: archives.length,
}, null, 1);

const stateObj = {
  平台: "B站", 采集日: dayStr, 快照: snapId,
  采集时刻: new Date().toISOString(),
  数据中心声明: dcTotal, 数据中心实取: dcUniq.size,
  稿件管理声明: 198, 稿件管理实取: archives.length,
  合并条数: rows.length,
  来源分布: { both: nBoth, 仅数据中心: nOnlyDc, 仅稿件管理: nOnlyAc },
  播放不可得条数: nViewMissing,
  定时发布条数: nScheduled,
  粉丝: account.follower ?? null,
  最新作品: rows[0] ? rows[0].pub.slice(0, 10) : null,
  最早作品: rows.length ? rows[rows.length - 1].pub.slice(0, 10) : null,
  各列可取条数: coverage,
  警告: problems, 备注: notes,
  数据源: `快照/${snapId}/作品清单.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

await atomicWrite(`${OUT}/作品清单.csv`, csv);
await atomicWrite(`${SNAP}/作品清单.csv`, csv);
await atomicWrite(`${OUT}/账号.json`, accJson);
await atomicWrite(`${SNAP}/账号.json`, accJson);
await atomicWrite(`${OUT}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/raw.json`, rawPayload);

// ---------------- 7) 汇总 ----------------
// 求和必须报分母，且分母要按「来源」分开——
// 「投币合计 198/269 条有值」这句话本身不够：缺的 71 条全在同一批（付费分集），
// 不是随机缺失。所以关键合计额外报一份「both 子集」的数，那才是可比的口径。
const agg = (k, filter) => {
  let s = 0, n = 0;
  for (const r of rows) {
    if (filter && !filter(r)) continue;
    const v = r[k];
    if (v === "" || v === null || v === undefined) continue;
    const x = Number(v);
    if (Number.isFinite(x)) { s += x; n++; }
  }
  return { sum: s, n };
};
const isBoth = (r) => r.src === "both";
const A2 = (k, filter) => { const a = agg(k, filter); return `${a.sum}（${a.n}/${filter ? rows.filter(filter).length : rows.length} 条有值）`; };

console.log("\n=== L0 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  粉丝: account.follower,
  合并条数: rows.length,
  数据中心: `${dcUniq.size}/${dcTotal}`,
  稿件管理: `${archives.length}/198`,
  来源: `both ${nBoth} · 仅数据中心 ${nOnlyDc} · 仅稿件管理 ${nOnlyAc}`,
  最新: rows[0] ? rows[0].pub.slice(0, 10) : null,
  最早: rows.length ? rows[rows.length - 1].pub.slice(0, 10) : null,
  播放合计_全部: A2("view"),
  播放合计_双侧: A2("view", isBoth),
  点赞合计_全部: A2("like"),
  投币合计_双侧: A2("coin", isBoth),
  收藏合计_双侧: A2("fav", isBoth),
  评论合计_全部: A2("reply"),
  涨粉合计_全部: A2("fan"),
  播放不可得: nViewMissing,
  警告: problems,
  备注: notes,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
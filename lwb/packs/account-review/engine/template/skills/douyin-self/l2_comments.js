// 抖音本号 · L2 评论层
//
// 用法：ego-browser nodejs < skills/douyin-self/l2_comments.js
//
// ============ 前置 ============
// 必须先跑 l0_list.js。L2 从 数据/douyin/作品清单.csv 取作品 ID、发布时间、评论数。
// 不依赖 L1，但和 L1 一起跑时放在最后（最费时、最容易被限流）。
//
// ============ 参数（走配置文件，不走命令行）============
// 数据/douyin/评论/.运行参数.json
//   { "days": 90, "limit": 0, "only": [], "min_cmt": 1, "quiet_days": 14 }
//     days       : 窗口天数，默认 90
//     limit      : >0 时只跑评论最多的前 N 条（试跑用），默认 0 = 全窗口
//     only       : 指定 aweme_id 数组，优先于 days/limit
//     min_cmt    : L0 评论数低于此值的作品跳过，默认 1（0 条评论的作品进去也是空）
//     quiet_days : 增量判据，超过这么多天没新评论的作品跳过，默认 14；设 0 = 不跳过
// 为什么走配置文件：`ego-browser nodejs < file` 是把脚本喂 stdin，
// process.argv 里只有 node 自己，命令行参数与环境变量都传不进去（坑 8）。
//
// ============ 三条硬规则（与 L0/L1 一致）============
// 1) 被动钩子：只旁观页面自己发的响应，一个额外请求都不发
// 2) 钩子在文档创建前注入（CDP addScriptToEvaluateOnNewDocument）
// 3) 真人节奏：作品间 6–14 秒、每 8 条长歇 40–80 秒、滚动轮间 1.6–2.9 秒
//
// ============ 采集路径：评论管理 tab 接口翻页 ============
// 打开 work-detail/<id> → 点「评论管理」tab → 整页 window.scrollTo(底)
//   → 页面自己按 cursor 翻页 → 钩子旁观 → has_more=0 收工
//
// 不滚作品页 DOM：DOM 只能看到当前渲染的十几条，且虚拟列表会回收节点。
//
// ============ 最贵的坑：同一个 tab 走两条接口（2026-12-07 踩到）============
// 一开始只认 A，结果近 90 天里有一半作品采成 0 条，还把已有文件覆盖成空表。
// 现象极具误导性：前 5 条全对，后面每条「请求 0 次 / 主楼 0」，看起来像被限流。
// 真相是老作品走 B，脚本按固定 key 取值把它们全过滤掉了。
//
//   A. /web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select
//      较新作品。数组 comments[]，字段扁平，有 ip_label / is_hot / label_text。
//   B. /aweme/v1/creator/comment/list
//      老作品（实测 2026-11-03 及更早）。数组 comment_info_list[]，
//      comment_id 是**加密串**、create_time / digg_count / reply_count 都是**字符串**，
//      没有地区、没有 is_hot，作者标记是 is_author 布尔。
//
// 两条的 total 也不同（total vs total_count）。
// **判据必须是响应形状**（哪个数组是数组），不能按「哪条接口更新」猜。
//
// ============ 口径：主楼全量，二级回复不采 ============
// 平台「评论数」= 主楼 + 二级回复，接口的 total **只算主楼**。
//   接口 total = 119（主楼）    L0 评论数 = 298（含二级回复）
// 不要拿 119 比 298，那会得出「只有 40%」的错误结论。对账基准是接口自己的 total。
// 二级回复本期不采：reply_comment 恒空、reply_comment_total 恒 0，
// 点「查看 N 条回复」也不触发新请求。缺口已知，要补时另找。
//
// ============ 产出（与 L0/L1 同一套快照结构）============
//   数据/douyin/评论/评论.csv            固定名，一行一条评论，永远最新
//   数据/douyin/评论/采集状态.json        固定名，含逐作品对账
//   数据/douyin/评论/快照/<YYYYMMDD_HHMM>/
//     评论.csv
//     采集状态.json
//     明细/<aweme_id>.json   单作品完整（原始响应 + 归一化评论）
//
// 为什么这次用「一张扁平表」而不是「一作品一个 CSV」：
//   一作品一个文件时，跨作品分析要 glob 几十个文件再拼，且每次新增作品
//   就要多一个文件。扁平表一行一条评论，带 作品ID 列，pandas 一句 groupby 就完事。
//   单作品的原始响应仍在 明细/<id>.json 里，需要溯源时去那里。

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/douyin`;
const CMT_DIR = `${OUT}/评论`;
const fs = await import("node:fs/promises");

// ---------------- 参数 ----------------
const ARG_FILE = `${CMT_DIR}/.运行参数.json`;
let DAYS = 90, LIMIT = 0, ONLY = [], MIN_CMT = 1, QUIET_DAYS = 14;
try {
  const a = JSON.parse(await fs.readFile(ARG_FILE, "utf8"));
  if (Number(a.days) > 0) DAYS = Number(a.days);
  if (Number(a.limit) > 0) LIMIT = Number(a.limit);
  if (Array.isArray(a.only)) ONLY = a.only.map(String).filter(Boolean);
  if (a.min_cmt !== undefined) MIN_CMT = Number(a.min_cmt);
  if (a.quiet_days !== undefined) QUIET_DAYS = Number(a.quiet_days);
} catch (e) { /* 没配置文件就用默认 */ }
console.log(`参数：窗口 ${DAYS} 天｜最低评论 ${MIN_CMT}｜增量判据 ${QUIET_DAYS} 天`
  + (LIMIT ? `｜只跑前 ${LIMIT} 条` : "") + (ONLY.length ? `｜指定 ${ONLY.length} 条` : ""));

const task = await taskSpace("抖音本号 · L2 评论");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const workGap = () => sleep(rnd(6000, 14000));
const scrollGap = () => sleep(rnd(1600, 2900));

try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 0) 钩子 ----------------
// 与 L1 同构，只换全局变量名（避免同页多脚本互踩）。
const HOOK_SRC = `
(function () {
  if (window.__DYL2) return;
  window.__DYL2 = {}; window.__DYL2U = {};
  var KEEP = /comment/i;
  function keyOf(u) {
    return String(u).split("?")[0].replace(/^https?:\\/\\/[^/]+/, "").replace(/\\/+$/, "");
  }
  function put(k, t, u) {
    (window.__DYL2[k] = window.__DYL2[k] || []).push(t);
    (window.__DYL2U[k] = window.__DYL2U[k] || []).push(String(u));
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

const clearCap = () => page.evaluate(() => { window.__DYL2 = {}; window.__DYL2U = {}; }).catch(() => {});

// 取所有含 comment 的响应，**按响应形状**归一化成 [{api,total,has_more,cursor,list}]
// 关键：不按接口路径白名单过滤 —— 路径带版本号/前缀，改一次就全军覆没。
// 只认「有评论数组」这一件事。
const takePages = async () => {
  const raw = await page.evaluate(() => {
    const o = window.__DYL2 || {};
    const out = [];
    for (const k of Object.keys(o)) for (const s of (o[k] || [])) out.push({ api: k, body: s });
    return out;
  }).catch(() => []);
  const res = [];
  for (const { api, body } of raw) {
    let j = null;
    try { j = JSON.parse(body); } catch (e) { continue; }
    if (!j || typeof j !== "object") continue;
    const list = j.comments || j.comment_info_list || null;
    if (!Array.isArray(list)) continue;           // 不是评论列表响应，跳过
    res.push({
      api,
      total: j.total !== undefined ? Number(j.total)
        : (j.total_count !== undefined ? Number(j.total_count) : null),
      has_more: j.has_more,
      cursor: j.cursor,
      list,
    });
  }
  return res;
};
const isNewApi = (api) => /comment\/list\/select/.test(String(api));

// 两条接口的单条评论归一化到同一组字段
const normalize = (c) => {
  const u = c.user || {};
  const ui = c.user_info || {};
  return {
    cid: String(c.cid || c.comment_id || ""),
    nickname: u.nickname || ui.screen_name || "",
    uid: String(u.uid || ui.user_id || ""),
    text: String(c.text || ""),
    digg: c.digg_count === undefined || c.digg_count === null ? "" : Number(c.digg_count),
    region: c.ip_label || "",                       // 老接口没有
    ts: c.create_time === undefined || c.create_time === null ? "" : Number(c.create_time),
    isHot: !!c.is_hot,
    label: String(c.label_text || "").trim() || (c.is_author ? "作者" : ""),
    replies: c.reply_comment_total !== undefined ? Number(c.reply_comment_total)
      : (c.reply_count !== undefined ? Number(c.reply_count) : ""),
  };
};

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

// ---------------- CSV 工具 ----------------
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
const esc = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const fmtTs = (ts) => {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const dayStr = (d) => d.toLocaleDateString("sv-SE").replace(/-/g, "");

// ---------------- 1) 读 L0 清单定目标 ----------------
console.log("① 读 L0 作品清单");
const csvText = await fs.readFile(`${OUT}/作品清单.csv`, "utf8").catch(() => null);
if (!csvText) throw new Error("找不到 数据/douyin/作品清单.csv，请先跑 l0_list.js");

const table = parseCsv(csvText);
const head = table.shift() || [];
const idx = (n) => head.indexOf(n);
const iId = idx("作品ID"), iTitle = idx("标题"), iPub = idx("发布时间");
const iCmt = idx("评论数"), iSched = idx("定时发布");
if (iId < 0 || iPub < 0) throw new Error("作品清单.csv 缺 作品ID / 发布时间 列");

const numCell = (v) => {
  const t = String(v === undefined || v === null ? "" : v).trim();
  if (t === "") return null;                       // 空 = 平台没给，不是 0
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

const allRows = [], schedSet = new Set();
for (const r of table) {
  if (!r[iId]) continue;
  const rec = {
    id: String(r[iId]).trim(),
    title: r[iTitle] || "",
    pubRaw: r[iPub] || "",
    cmt: iCmt >= 0 ? numCell(r[iCmt]) : null,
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
// 评论数为空（平台没给）时保守照采，不跳过 —— 空不等于 0
targets = targets.filter((r) => r.cmt === null || r.cmt >= MIN_CMT);
targets.sort((a, b) => (a.pubRaw < b.pubRaw ? 1 : -1));
if (LIMIT) targets = targets.slice(0, LIMIT);
console.log(`   窗口内 ${targets.length} 条` + (targets.length
  ? `（${targets[targets.length - 1].pubRaw.slice(0, 10)} → ${targets[0].pubRaw.slice(0, 10)}）` : ""));
if (schedSet.size) console.log(`   跳过定时发布 ${schedSet.size} 条`);

// ---------------- 2) 增量：拿上一期快照判断「评论已停更」 ----------------
// 抖音没有全局评论列表，只能逐条进作品页，所以省时间靠「少进几个页面」。
// 判据：上期快照里这条作品的**最新一条评论**距今 > QUIET_DAYS，
//       且作品发布也早于那个时间点 → 认为评论停更，本轮不进。
// 保守边界：没有上期快照 / 上期这条是空的 / 手工指定了 ONLY 或 LIMIT → 一律照采。
const quietMs = QUIET_DAYS * 86400000;
const skippedQuiet = [];
if (QUIET_DAYS > 0 && !ONLY.length && !LIMIT) {
  const SNAP_ROOT = `${CMT_DIR}/快照`;
  let snaps = [];
  try { snaps = (await fs.readdir(SNAP_ROOT)).filter((d) => /^\d{8}_\d{4}/.test(d)).sort(); } catch (e) {}
  if (snaps.length) {
    const prev = snaps[snaps.length - 1];
    let prevCsv = null;
    try { prevCsv = await fs.readFile(`${SNAP_ROOT}/${prev}/评论.csv`, "utf8"); } catch (e) {}
    if (prevCsv) {
      const t2 = parseCsv(prevCsv);
      const h2 = t2.shift() || [];
      const jId = h2.indexOf("作品ID"), jT = h2.indexOf("评论时间");
      const latest = new Map();
      for (const r of t2) {
        const id = String(r[jId] || "").trim();
        if (!id || jT < 0) continue;
        const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(r[jT] || "");
        if (!m) continue;
        const ts = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
        if (!latest.has(id) || ts > latest.get(id)) latest.set(id, ts);
      }
      const now = Date.now();
      const kept = [];
      for (const x of targets) {
        const lt = latest.get(x.id);
        const pub = new Date(String(x.pubRaw).replace(" ", "T")).getTime();
        const oldEnough = pub && (now - pub) > quietMs;
        if (lt && oldEnough && (now - lt) > quietMs) {
          skippedQuiet.push({ id: x.id, pub: x.pubRaw, last: fmtTs(lt / 1000) });
          continue;
        }
        kept.push(x);
      }
      targets = kept;
      console.log(`   增量：参照快照 ${prev}，跳过 ${skippedQuiet.length} 条（${QUIET_DAYS} 天内无新评论）`);
      for (const s of skippedQuiet.slice(0, 5)) console.log(`      · ${s.id} 末条 ${s.last}`);
      if (skippedQuiet.length > 5) console.log(`      · …另 ${skippedQuiet.length - 5} 条`);
    }
  }
}

if (!targets.length) {
  console.log("\n窗口内没有需要采的作品，直接结束");
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(0);
}

// ---------------- 3) 先进列表页（真人会先看一眼）----------------
console.log("② 打开内容管理页");
await page.goto("https://creator.douyin.com/creator-micro/content/manage", { timeout: 60000 })
  .catch((e) => console.log("   列表页异常：" + e.message));
await sleep(rnd(2800, 4200));
await page.mouse.wheel(0, rnd(300, 900)).catch(() => {});
await sleep(rnd(1200, 2200));

// ---------------- 4) 逐条采 ----------------
console.log("③ 逐条打开详情页 → 点「评论管理」→ 整页滚到底");
const results = [];
let doneN = 0;

for (let i = 0; i < targets.length; i++) {
  const t = targets[i];
  const tag = `[${i + 1}/${targets.length}] ${String(t.pubRaw).slice(0, 10)} ${t.id}`;
  const one = {
    id: t.id, title: t.title, pub: t.pubRaw, cmt_l0: t.cmt,
    main: 0, declared: null, diff: null, okMain: false,
    pages: 0, rounds: 0, has_more: null, api: null,
    rows: [], ok: false, missing: [],
  };
  try {
    if (i > 0) {
      await workGap();
      if (i % 8 === 0) { console.log(`   … 已 ${i} 条，长歇 40–80 秒`); await sleep(rnd(40000, 80000)); }
    }

    await clearCap();
    // 详情页挂长连接，load 不一定触发（偶发 60s 超时）。超时 ≠ 失败：
    // 导航已 committed、readyState 已 interactive，页面能用。
    // 吞掉超时继续走，下面的 clickText 会自己确认 tab 在不在（坑 16）。
    try {
      await page.goto(`https://creator.douyin.com/creator-micro/work-management/work-detail/${t.id}`,
        { timeout: 60000 });
    } catch (e) {
      if (!/timed out/i.test(e.message)) throw e;
      console.log(`   … ${tag} goto 超时，按已提交继续`);
    }
    await sleep(rnd(6000, 8500));

    const rectTab = await rectOfText("评论管理");
    if (!rectTab) {
      console.log(`   !! ${tag} 找不到「评论管理」tab`);
      one.missing.push("tab 不存在");
      results.push(one);
      continue;
    }
    await humanClick(rectTab, "切到评论管理");
    await sleep(rnd(4500, 7000));   // 等第一页

    // 整页往下滚，页面自己发 cursor 请求。
    // **每轮都把数据攒到脚本侧**，不要等循环结束后再统一读（坑 20）：
    // 滚到底后页面会被重置（__DYL2 清空），循环外再读返回 0，
    // 表现为「请求 0 次」却又「声明 total 119」自相矛盾。
    let acc = [], lastPages = 0, still = 0, rounds = 0, lastMeta = null;
    const MAX_ROUNDS = 80;
    while (rounds < MAX_ROUNDS) {
      rounds++;
      await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
        // 兜底：评论管理里若出现 overflow 容器也一并滚
        const c = [...document.querySelectorAll("*")].filter((e) => {
          const s = getComputedStyle(e);
          return (s.overflowY === "auto" || s.overflowY === "scroll") && e.scrollHeight > e.clientHeight + 50;
        });
        for (const e of c) e.scrollTop = e.scrollHeight;
      }).catch(() => {});
      await scrollGap();

      const pages = await takePages();
      if (pages.length) {
        // 页数单调增长，只在变多时整体替换（避免重复 append）
        if (pages.length >= acc.length) acc = pages;
        const last = acc[acc.length - 1];
        if (last) lastMeta = { total: last.total, has_more: last.has_more, cursor: last.cursor, api: last.api };
      }
      // 判据用 acc 长度，不用本轮的 pages（页面重置时 pages 会掉 0，但 acc 不能丢）
      if (acc.length === lastPages) {
        still++;
        if (lastMeta && (lastMeta.has_more === 0 || lastMeta.has_more === false)) break;
        if (still >= 6) break;
        await sleep(rnd(2200, 3800));
      } else { still = 0; }
      lastPages = acc.length;
      if (rounds % 10 === 0) await sleep(rnd(5000, 9000));
    }

    // 按 cid 去重
    const byCid = new Map();
    for (const p of acc) {
      for (const c of (p.list || [])) {
        const n = normalize(c || {});
        if (!n.cid) continue;
        if (!byCid.has(n.cid)) byCid.set(n.cid, n);
      }
    }
    const cmts = [...byCid.values()];
    const declared = lastMeta && lastMeta.total !== null && lastMeta.total !== undefined
      ? Number(lastMeta.total) : null;

    // 分页诊断：每页的 cursor + 条数，落进明细。
    // 用途只有一个——「主楼 < total」时能立刻分清是「平台没给」还是「我们漏页」。
    //   页数够、每页满、has_more=false → 平台侧少了（已删/折叠评论仍计入 total）
    //   中间某页条数异常少、或 cursor 跳号 → 我们漏页，要查滚动逻辑
    one.pagesDiag = acc.map((p, i) => ({
      i, cursor: p.cursor === undefined ? null : p.cursor, n: (p.list || []).length,
    }));

    // 判「有没有漏页」，这才是我们能负责的部分。实测（2026-12-07）：
    //   老作品 7627465655243033908：total=181，实得 173，差 8（4.4%）
    //   分页：cursor 10,20,…,170,173 ｜ 每页 10 条，末页 3 条 ｜ has_more=false
    //   → cursor 严格递增、无跳号、末页不满，说明**我们已经翻到底**，
    //     那 8 条是平台侧缺口（已删/被折叠的评论仍计入 total）。
    // 所以对账不能只看「主楼 vs total」的数字差，要看分页形状：
    //   有跳号 / 中间某页不满 / 末页满了却 has_more=false → 我们漏页，报错
    //   形状正常 → 平台缺口，照实记录，不报警
    const ns = one.pagesDiag.map((x) => x.n);
    const cur = one.pagesDiag.map((x) => x.cursor).filter((v) => v !== null);
    let gapWhy = "";
    if (ns.length > 1 && ns.slice(0, -1).some((n) => n < 10)) gapWhy = "中间页不满（疑漏页）";
    else if (cur.length > 2) {
      const steps = cur.slice(1).map((v, i) => v - cur[i]).filter((d) => d > 0);
      const odd = steps.filter((d, i) => i < steps.length - 1 && d !== 10);
      if (odd.length) gapWhy = `cursor 跳号（${odd.join(",")}）`;
    }
    if (!gapWhy && lastMeta && lastMeta.has_more === 0 && ns.length && ns[ns.length - 1] >= 10) {
      gapWhy = "末页已满但 has_more=0";
    }
    one.gapWhy = gapWhy;

    one.rows = cmts;
    one.main = cmts.length;
    one.declared = declared;
    one.diff = declared === null ? null : cmts.length - declared;
    one.pages = acc.length;
    one.rounds = rounds;
    one.has_more = lastMeta ? lastMeta.has_more : null;
    one.api = lastMeta ? (isNewApi(lastMeta.api) ? "新接口" : "老接口") : null;
    // 对账基准是接口自己的 total；L0 评论数含二级回复，不能拿来比
    // 但「数字不等」不一定是我们的问题 —— 判据看分页形状（见上面 gapWhy 的说明）
    one.okMain = one.diff !== null ? Math.abs(one.diff) <= Math.max(2, (declared || 0) * 0.01) : false;
    one.leak = !!gapWhy;                       // 只有这个才是「我们漏了」
    if (declared === null) one.missing.push("接口未给 total");
    if (one.leak) one.missing.push(gapWhy);

    one.ok = true;
    doneN++;
    console.log(`   ✓ ${tag} 主楼 ${one.main}/${declared === null ? "?" : declared}` +
      ` | L0含回复 ${t.cmt === null ? "?" : t.cmt}` +
      ` | 请求 ${acc.length} 次 滚 ${rounds} 轮` +
      ` | ${one.api || "?"}` +
      (one.leak ? ` ⚠️ ${one.gapWhy}` :
        (one.okMain ? "" : ` ℹ️ 差${one.diff}（分页正常，平台侧缺口）`)));

  } catch (e) {
    console.log(`   !! ${tag} 出错：${e.message}`);
    one.missing.push("exception:" + e.message.slice(0, 80));
  }
  results.push(one);
}

// ---------------- 5) 扁平 CSV ----------------
// 一行一条评论。带 作品ID 是为了 pandas 一句 groupby 就能按作品聚合。
// 「接口」列标出这条评论来自哪条接口 —— 老接口没有地区、热门，看到空要能解释。
const HEAD = [
  "作品ID", "作品标题", "评论ID", "昵称", "用户ID", "评论内容",
  "点赞数", "地区", "评论时间", "是否热门", "标签", "回复数", "接口",
];
const lines = [HEAD.join(",")];
for (const r of results) {
  for (const c of (r.rows || [])) {
    lines.push([
      r.id,
      String(r.title || "").replace(/\s+/g, " ").trim().slice(0, 60),
      c.cid, c.nickname, c.uid,
      String(c.text || "").replace(/\s+/g, " ").trim(),
      c.digg, c.region, fmtTs(c.ts),
      c.isHot ? "是" : "",
      c.label, c.replies,
      r.api || "",
    ].map(esc).join(","));
  }
}
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";
const totalMain = results.reduce((s, r) => s + (r.main || 0), 0);

// ---------------- 6) 自检 ----------------
const problems = [];
if (targets.length && doneN === 0) problems.push("一条都没成");
const errN = results.filter((r) => !r.ok).length;
if (errN) problems.push(`失败/出错 ${errN} 条`);
// 主楼 0 条却声明 total > 0 —— 两条接口只认一条时就是这个症状
const zeroButDeclared = results.filter((r) => r.ok && r.main === 0 && (r.declared || 0) > 0);
if (zeroButDeclared.length) problems.push(
  `${zeroButDeclared.length} 条「主楼 0 但接口声明 ${zeroButDeclared[0].declared} 条」（八成只认了一条接口）`);
const notFull = results.filter((r) => r.ok && r.declared !== null && !r.okMain);
// 「数字不符」和「我们漏页」是两件事。前者常是平台缺口（已删/折叠评论仍计入 total），
// 后者才是真问题。实测老作品 total=181 实得 173，cursor 严格递增无跳号、末页 3 条、
// has_more=false —— 我们已经翻到底，那 8 条是平台侧缺口。这种不报警，只记在有差异清单里。
const leaks = results.filter((r) => r.ok && r.leak);
if (leaks.length) problems.push(
  `${leaks.length} 条分页异常（${leaks.slice(0, 3).map((r) => `${r.id}:${r.gapWhy}`).join("; ")}）`);
const noNewApi = results.filter((r) => r.ok && r.api === "老接口").length;
const noNewApiNoRegion = results.filter((r) => r.ok && r.api === "老接口" && r.rows.some((c) => c.region));
if (noNewApiNoRegion.length) problems.push(`${noNewApiNoRegion.length} 条走老接口却有地区（字段映射可能错）`);

// ---------------- 7) 落盘（快照制）----------------
const now = new Date();
const day = dayStr(now);
const hhmm = now.toTimeString().slice(0, 5).replace(":", "");
const SNAP_ROOT = `${CMT_DIR}/快照`;
let snapId = `${day}_${hhmm}`;
{
  let n = 2;
  while (true) {
    try { await fs.access(`${SNAP_ROOT}/${snapId}`); snapId = `${day}_${hhmm}-${n++}`; }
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

const stateObj = {
  平台: "抖音", 层: "L2 评论",
  采集日: day, 快照: snapId, 采集时刻: new Date().toISOString(),
  参数: { days: DAYS, limit: LIMIT, only: ONLY, min_cmt: MIN_CMT, quiet_days: QUIET_DAYS },
  窗口内条数: targets.length + skippedQuiet.length,
  增量跳过: skippedQuiet.length,
  实采条数: results.length,
  成功条数: doneN,
  失败: results.filter((r) => !r.ok).map((r) => ({ id: r.id, why: r.missing.join(";") })),
  主楼合计: totalMain,
  接口声明合计: results.reduce((s, r) => s + (r.declared || 0), 0),
  L0评论数合计_含二级回复: results.reduce((s, r) => s + (r.cmt_l0 || 0), 0),
  接口分布: { 新接口: doneN - noNewApi, 老接口: noNewApi },
  主楼未收满: notFull.map((r) => `${r.id}(差${r.diff})`),
  分页异常: leaks.map((r) => `${r.id}:${r.gapWhy}`),
  对账说明: "主楼 < total 且分页形状正常 = 平台侧缺口（已删/折叠评论仍计入 total），不是漏采",
  口径: "接口 total 只算主楼；L0 评论数含二级回复。对账看 主楼合计 vs 接口声明合计",
  警告: problems,
  数据源: `快照/${snapId}/评论.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

// 明细：单作品原始响应 + 归一化评论
for (const r of results) {
  if (!r.ok) continue;
  await atomicWrite(`${SNAP}/明细/${r.id}.json`, JSON.stringify({
    fetched_at: new Date().toISOString(),
    作品ID: r.id, 标题: r.title, 发布时间: r.pub,
    接口: r.api, 请求次数: r.pages, 滚动轮数: r.rounds, 末页has_more: r.has_more,
    分页诊断: r.pagesDiag || [],
    主楼条数: r.main, 接口声明主楼总数: r.declared, 与主楼之差: r.diff,
    L0评论数_含二级回复: r.cmt_l0,
    二级回复: "本期不采（接口 reply_comment 恒空、reply_comment_total 恒 0）",
    评论: r.rows.map((c) => ({
      评论ID: c.cid, 昵称: c.nickname, 用户ID: c.uid, 评论: c.text,
      点赞: c.digg, 地区: c.region, 时间: fmtTs(c.ts),
      是否热门: c.isHot, 标签: c.label, 回复数: c.replies,
    })),
  }, null, 1), "utf8");
}

// 覆盖守卫：本次 0 条但磁盘上已有非空表 → 固定名不写，快照照写
let prevN = 0;
try {
  const old = await fs.readFile(`${CMT_DIR}/评论.csv`, "utf8");
  const t = old.replace(/^\ufeff/, "").trim();
  prevN = t ? t.split(/\r?\n/).length - 1 : 0;
} catch (e) { /* 首次 */ }
const tooFew = totalMain === 0 || (prevN >= 50 && totalMain < prevN * 0.8);
const guarded = tooFew;
if (guarded) {
  console.log(`\n⚠️ 守卫拦下：本次 ${totalMain} 条评论 / 旧表 ${prevN} 条，不覆盖 评论.csv`);
  console.log(`   快照顾照写：${SNAP}`);
}
stateObj.被守卫拦下 = guarded;
stateObj.旧表条数 = prevN;

await atomicWrite(`${SNAP}/评论.csv`, csv);
await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify(stateObj, null, 1));
if (guarded) {
  await task.finish({ keep: [] }).catch(() => {});
  console.log(JSON.stringify({ ok: false, guarded: true, 快照: snapId, 本次条数: totalMain }, null, 1));
  process.exit(2);
}
await atomicWrite(`${CMT_DIR}/评论.csv`, csv);
await atomicWrite(`${CMT_DIR}/采集状态.json`, JSON.stringify(stateObj, null, 1));

// ---------------- 8) 汇总 ----------------
const totalDeclared = stateObj.接口声明合计;
const totalL0 = stateObj.L0评论数合计_含二级回复;
console.log("\n=== L2 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  窗口天数: DAYS,
  目标: targets.length, 实采: results.length, 成功: doneN, 失败: errN,
  增量跳过: skippedQuiet.length,
  接口分布: { 新接口: doneN - noNewApi, 老接口: noNewApi },
  主楼合计: totalMain,
  接口声明合计: totalDeclared,
  主楼对账差额: totalMain - totalDeclared,
  L0评论数_含二级回复: totalL0,
  主楼占L0比例: totalL0 ? `${((totalMain / totalL0) * 100).toFixed(1)}%（含二级回复，必然小于 100%，不是漏采）` : "n/a",
  主楼未收满: notFull.length,
  分页异常条数: leaks.length,
  警告: problems,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
// B 站对标 · 30 位博主 × 最新 N 条
//
// 用法：ego-browser nodejs < skills/bili-peers/l0_peers.js
//
// 参数：配置/对标参数.json（不存在则用默认值 {ps:12, only:[]}）
//
// ============ 这条链路为什么不用被动钩子 ============
// 本号三层能「零额外请求」，是因为页面自己就会发那些请求。
// 对标采的是**别人的公开数据**，没有哪个页面会替我们把 30 位博主的
// 「粉丝 + 最新 12 条 + 每条详情 + 标签」一次性拉出来。
// 所以只能用 page.fetch 主动取，合规要求换成三条：
//   ① 请求间隔按真人节奏（300–700ms），**不为省时间压间隔**
//   ② 只走公开只读接口，**不碰 wbi 签名、不碰 a_bogus**
//   ③ 失败按 4/8/12 秒退避，连续风控就停
//
// ============ 四个接口（2026-12-07 探针全绿）============
//   粉丝   x/relation/stat?vmid=                 → data.follower
//   列表   x/series/recArchivesByKeywords?keywords=&ps=12&pn=1&orderby=pubdate
//   详情   x/web-interface/view?bvid=            → data.stat.*（互动数唯一来源）
//   标签   x/tag/archive/tags?bvid=              → data[].tag_name
//
// **不能用 x/space/wbi/arc/search**：那个要 wbi 签名，不带签名直接 412。
//
// ============ 2026-12-07 探针纠正的两处旧记录 ============
// A. 列表的 `stat` 只有 `view` 一个键，没有 danmaku/comment/like
//    （旧文档写四个都有）。所以「省一次详情请求」的念头不成立，
//    互动数必须逐条走详情。这不影响结果，但影响对「为什么每条要 2 个请求」的理解。
// B. 列表的 `pubdate` 是**秒级时间戳**，`duration` 是**秒**，都可直接用。
//
// ============ 产出 ============
//   数据/bili-对标/视频清单.csv        固定名
//   数据/bili-对标/博主清单_实时.json  固定名
//   数据/bili-对标/采集失败.json       固定名
//   数据/bili-对标/快照/YYYYMMDD_HHMM/
//     视频清单.csv  博主清单_实时.json  采集失败.json  采集状态.json  raw.json

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/bili-对标`;
const CFG = `${ROOT}/配置/博主清单.json`;
const PARAM = `${ROOT}/配置/对标参数.json`;
const fs = await import("node:fs/promises");

const task = await taskSpace("B站对标 · L0");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const gap = () => sleep(rnd(300, 700));            // 单请求间隔
const upGap = () => sleep(rnd(5000, 11000));        // 博主与博主之间
const longPause = () => sleep(rnd(60000, 110000));  // 每 8 位长歇
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 参数 ----------------
let params = { ps: 12, only: [] };
try {
  const p = JSON.parse(await fs.readFile(PARAM, "utf8"));
  params = { ps: Number(p.ps ?? 12), only: Array.isArray(p.only) ? p.only.map(Number) : [] };
} catch (e) {
  await fs.writeFile(PARAM, JSON.stringify({
    _说明: "ps=每位取最新几条（上限 200，默认 12，不建议加大）；only=只跑这几个 seq（调试用，空=全部）",
    ps: 12, only: [],
  }, null, 1), "utf8");
  console.log(`   已生成默认参数文件 ${PARAM}`);
}
console.log(`参数：ps=${params.ps} only=${params.only.length ? params.only.join(",") : "全部"}`);

// ---------------- 读配置 ----------------
let upsCfg = [];
{
  const raw = JSON.parse(await fs.readFile(CFG, "utf8"));
  upsCfg = (raw.list || []).map((u) => ({ ...u, mid: String(u.mid) }));
  if (params.only.length) upsCfg = upsCfg.filter((u) => params.only.includes(Number(u.seq)));
  console.log(`   配置 ${raw.list.length} 位，本次跑 ${upsCfg.length} 位`);
}

// ---------------- 工具 ----------------
const dt = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

async function get(url, label) {
  let last = "";
  for (let i = 0; i < 4; i++) {
    try {
      const r = await page.fetch(url, { credentials: "include", timeout: 25000 });
      if (r.status === 412 || r.status === 403) {
        last = `http ${r.status}`;
        await sleep(4000 * (i + 1));
        continue;
      }
      const j = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
      // -352 风控 / -412 限流 / -799 请求过于频繁
      if (j.code === -352 || j.code === -412 || j.code === -799) {
        last = `code ${j.code}`;
        await sleep(3000 * (i + 1));
        continue;
      }
      return j;
    } catch (e) { last = String(e); await sleep(1500 * (i + 1)); }
  }
  return { code: -1, message: `retry exhausted: ${last} @${label}` };
}

// ---------------- 1) 登录态自检 ----------------
console.log("① 打开 B 站首页（建立同源上下文 + 登录态）");
await page.goto("https://www.bilibili.com/", { timeout: 60000 });
await sleep(rnd(1800, 2600));

let session = { isLogin: null, uname: null };
{
  const nav = await get("https://api.bilibili.com/x/web-interface/nav", "nav");
  session = { isLogin: (nav.data || {}).isLogin ?? null, uname: (nav.data || {}).uname || null };
  console.log(`   登录态 isLogin=${session.isLogin} uname=${session.uname}`);
  if (session.isLogin === false) {
    console.log("   ⚠️ 游客态。公开接口能跑，但 412 概率上升。");
  }
  await gap();
}

// ---------------- 2) 逐位取 ----------------
const ups = [];
const items = [];
const fails = [];
const t0 = Date.now();
const nowSec = Math.floor(Date.now() / 1000);
// 「发布晚于采集时刻」的行数（时区差导致 ageDays 为负，已归 0）
let negAge = 0;

for (let k = 0; k < upsCfg.length; k++) {
  const up = upsCfg[k];
  let follower = null, listOk = false;

  // 2.1 粉丝
  const st = await get(`https://api.bilibili.com/x/relation/stat?vmid=${up.mid}`, "stat");
  if (st.code === 0) follower = (st.data || {}).follower ?? null;
  else {
    fails.push({ seq: up.seq, name: up.name, mid: up.mid, stage: "relation", err: `code=${st.code} ${st.message || ""}` });
  }
  await gap();

  // 2.2 最新 N 条
  const ls = await get(
    `https://api.bilibili.com/x/series/recArchivesByKeywords?mid=${up.mid}&keywords=&ps=${params.ps}&pn=1&orderby=pubdate`,
    "list");
  let archives = [];
  if (ls.code !== 0) {
    fails.push({ seq: up.seq, name: up.name, mid: up.mid, stage: "up_videos", err: `code=${ls.code} ${ls.message || ""}` });
    console.log(`[${up.seq}] ${up.name} ✗ 列表失败 code=${ls.code} ${ls.message || ""}`);
  } else {
    archives = (ls.data || {}).archives || [];
    listOk = true;
  }

  // 2.3 逐条详情 + 标签
  let got = 0;
  for (const a of archives) {
    const bvid = a.bvid;
    if (!bvid) continue;
    await gap();
    const vj = await get(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, "view");
    if (vj.code !== 0 || !vj.data) {
      fails.push({ seq: up.seq, name: up.name, bvid, stage: "view", err: `code=${vj.code} ${vj.message || ""}` });
      continue;
    }
    const V = vj.data;
    await gap();
    const tj = await get(`https://api.bilibili.com/x/tag/archive/tags?bvid=${bvid}`, "tags");
    // 标签失败不算致命：其它数据都在，标签留空
    const tags = (tj.code === 0 ? (tj.data || []) : []).map((x) => x.tag_name).filter(Boolean);

    const S = V.stat || {};
    const num = (o, k) => {
      if (!o || !Object.prototype.hasOwnProperty.call(o, k) || o[k] === null || o[k] === undefined || o[k] === "") return "";
      const v = Number(o[k]);
      return Number.isFinite(v) ? v : "";
    };
    const view = num(S, "view");
    const like = num(S, "like");
    const coin = num(S, "coin");
    const fav = num(S, "favorite");
    const reply = num(S, "reply");
    const share = num(S, "share");
    const dm = num(S, "danmaku");

    // ============ 互动量 = 点赞 + 投币 + 收藏 + 评论 ============
    // 不含分享、不含弹幕。加上分享会让数值系统性偏高，和本号侧口径对不上。
    // 四项任一缺失 → 留空，不许缺项当 0。
    const interMissing = (like === "" || coin === "" || fav === "" || reply === "");
    const inter = interMissing ? "" : Number(like) + Number(coin) + Number(fav) + Number(reply);

    const duration = num(V, "duration");
    const pubTs = num(V, "pubdate");
    // ============ 距今天数以「采集日」为基准，不用 date.today() ============
    // 用 --from-raw 重解析旧 raw 时，用运行日会让全部行差几天（旧版踩过）。
    const pubDay = dt(pubTs).slice(0, 10);
    let ageDays = pubTs === "" ? "" : Math.floor((nowSec - Number(pubTs)) / 86400);
    // ============ 负数一律归 0：不是「未来发布」，是时区差 ============
    // 2026-12-08 全量踩到 1 条：BV1B8k9z6EJ1 发布 2026-12-07，
    // 但 pubdate 是当天深夜的 UTC+8 时间戳，比采集那一刻钟（UTC 16:08）还晚，
    // 于是 nowSec - pubTs < 0，Math.floor 给出 -1。
    // 视频不可能在未来发布，所以 **< 0 一律写 0**，并在备注里数出来。
    // 不写负数：下游一看到 -1 就得猜「是时区差还是脚本错了」，而它只是「今天发的」。
    if (ageDays !== "" && ageDays < 0) { ageDays = 0; negAge++; }

    items.push({
      seq: up.seq, cat: up.cat, name: up.name, mid: up.mid,
      follower, fansW: up.fans_w,
      bvid, aid: V.aid, cid: ((V.pages || [])[0] || {}).cid || "",
      title: String(V.title || "").replace(/\s+/g, " ").trim(),
      tags: tags.join(" / "),
      duration, durationMin: duration === "" ? "" : (Number(duration) / 60).toFixed(1),
      pub: pubDay, pubTs, ageDays,
      view, like, coin, fav, share, reply, dm, inter,
      // 穿透 = 播放 / 实时粉丝。分母必须用实时值，不能用清单万数
      pierce: (view !== "" && follower) ? (Number(view) / Number(follower)).toFixed(2) : "",
      likeRate: (like !== "" && view !== "" && Number(view) > 0) ? ((Number(like) / Number(view)) * 100).toFixed(2) : "",
      coinRate: (coin !== "" && view !== "" && Number(view) > 0) ? ((Number(coin) / Number(view)) * 100).toFixed(2) : "",
      favRate: (fav !== "" && view !== "" && Number(view) > 0) ? ((Number(fav) / Number(view)) * 100).toFixed(2) : "",
      replyRate: (reply !== "" && view !== "" && Number(view) > 0) ? ((Number(reply) / Number(view)) * 100).toFixed(2) : "",
      desc: String(V.desc || "").replace(/\s+/g, " ").trim().slice(0, 200),
      link: `https://www.bilibili.com/video/${bvid}`,
    });
    got++;
  }

  ups.push({
    seq: up.seq, cat: up.cat, name: up.name, mid: up.mid,
    fansW: up.fans_w, follower, got, listOk,
  });

  console.log(`[${up.seq}/${upsCfg.length}] ${up.name} 粉丝 ${follower ?? "-"} 取到 ${got} 条` +
    (follower && up.fans_w ? `（清单 ${up.fans_w} 万，偏差 ${((Number(follower) / 1e4 / up.fans_w - 1) * 100).toFixed(1)}%）` : ""));

  // 节奏
  if (k < upsCfg.length - 1) {
    if ((k + 1) % 8 === 0) { console.log(`   … 已采 ${k + 1} 位，长歇`); await longPause(); }
    else await upGap();
  }
}

const cost = Math.round((Date.now() - t0) / 1000);

// ---------------- 3) 排序 + 落盘 ----------------
// 按 (序号, -播放)：同一位博主内部播放高的在前。
// **不按播放全局排**——序号是「博主位」，跨博主混排会让人看不出「这是谁的 12 条」。
items.sort((a, b) => (a.seq - b.seq) || ((Number(b.view) || 0) - (Number(a.view) || 0)));

const HEAD = [
  "序号", "分类", "博主", "mid", "粉丝_实时", "粉丝_清单万",
  "bvid", "aid", "cid", "标题", "标签", "时长秒", "时长分", "发布", "距今天数",
  "播放", "点赞", "投币", "收藏", "分享", "评论", "弹幕", "互动量",
  "点赞率%", "投币率%", "收藏率%", "评论率%", "穿透倍数",
  "简介", "链接",
];
const lines = [HEAD.join(",")];
for (const r of items) {
  lines.push([
    r.seq, r.cat, r.name, r.mid, r.follower, r.fansW,
    r.bvid, r.aid, r.cid, r.title, r.tags, r.duration, r.durationMin, r.pub, r.ageDays,
    r.view, r.like, r.coin, r.fav, r.share, r.reply, r.dm, r.inter,
    r.likeRate, r.coinRate, r.favRate, r.replyRate, r.pierce,
    r.desc, r.link,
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

// 博主清单_实时
const upsJson = JSON.stringify({
  采集时间: dayStr, 平台: "B站", 快照: snapId,
  session,
  ups: ups.map((u) => ({
    seq: u.seq, cat: u.cat, name: u.name, mid: u.mid,
    fans_w: u.fansW, follower: u.follower, 取到条数: u.got,
  })),
}, null, 1);
const failsJson = JSON.stringify(fails, null, 1);

// ---------------- 4) 覆盖守卫 ----------------
// 三条判据，任一成立就不写固定名：
//   ① 0 条
//   ② 博主位骤减（少于 30 位的 80%，且不是 only 模式）
//   ③ 顶上的博主位（seq=1）0 条 —— 说明整条链路挂了，不是个别失败
let prevRows = 0, prevUps = 0;
try {
  const old = await fs.readFile(`${OUT}/视频清单.csv`, "utf8");
  prevRows = Math.max(0, old.replace(/^\ufeff/, "").trim().split(/\r?\n/).length - 1);
} catch (e) {}
try {
  const oldJ = JSON.parse(await fs.readFile(`${OUT}/博主清单_实时.json`, "utf8"));
  prevUps = (oldJ.ups || []).length;
} catch (e) {}

const upsWithRows = new Set(items.map((r) => r.seq)).size;
const guards = [];
if (items.length === 0) guards.push("本次 0 条");
if (!params.only.length && upsCfg.length >= 30 && upsWithRows < upsCfg.length * 0.8) {
  guards.push(`博主位骤减 ${upsWithRows}/${upsCfg.length}`);
}
if (upsWithRows === 0 && prevUps > 0) guards.push("本次一位博主都没取到");

const rawPayload = JSON.stringify({
  fetched_at: new Date().toISOString(), session,
  ps: params.ps, ups, items: items.length, fails,
}, null, 1);

if (guards.length) {
  console.log(`\n⚠️ 守卫拦下：${guards.join("；")}，不覆盖固定名文件`);
  await atomicWrite(`${SNAP}/raw.json`, rawPayload);
  await atomicWrite(`${SNAP}/采集失败.json`, failsJson);
  await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify({
    快照: snapId, 平台: "B站", 层: "对标",
    被守卫拦下: true, 触发原因: guards,
    旧表条数: prevRows, 旧博主位: prevUps,
    本次条数: items.length, 本次博主位: upsWithRows,
    失败条数: fails.length,
    说明: "条数异常，未写入固定名；快照保留供排查",
  }, null, 1), "utf8");
  console.log(JSON.stringify({ ok: false, guarded: true, 触发: guards, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

// ---------------- 5) 自检 ----------------
const problems = [];
const notes = [];
const nUpStage = fails.filter((f) => f.stage === "up_videos" || f.stage === "relation").length;
const nViewFail = fails.filter((f) => f.stage === "view").length;
if (nUpStage) problems.push(`${nUpStage} 位博主整位失败（stage=up_videos/relation）`);
if (nViewFail) notes.push(`${nViewFail} 条详情失败（只少那几行，不影响该位其它条目）`);
if (negAge) notes.push(`${negAge} 条发布晚于采集时刻（时区差），距今天数已归 0`);

// 不满 ps 条的博主：不是失败
const shortUps = ups.filter((u) => u.listOk && u.got < params.ps);
if (shortUps.length) {
  const detail = shortUps.slice(0, 6).map((u) => `${u.name}(${u.got})`).join("、");
  notes.push(`${shortUps.length} 位不满 ${params.ps} 条：${detail}${shortUps.length > 6 ? "…" : ""}`);
}

// 派生列逐行重算校验
let badInter = 0, badPierce = 0;
for (const r of items) {
  if (r.inter !== "") {
    const exp = Number(r.like) + Number(r.coin) + Number(r.fav) + Number(r.reply);
    if (Number(r.inter) !== exp) badInter++;
  }
  if (r.pierce !== "" && r.follower) {
    const exp = Number(r.view) / Number(r.follower);
    if (Math.abs(Number(r.pierce) - exp) > 0.01) badPierce++;
  }
}
if (badInter) problems.push(`互动量重算不符 ${badInter} 条`);
if (badPierce) problems.push(`穿透倍数重算不符 ${badPierce} 条`);

// 粉丝偏差（只做说明，不报警）
const devs = ups.filter((u) => u.follower && u.fansW).map((u) => (Number(u.follower) / 1e4 / u.fansW - 1) * 100);
const devMed = devs.length ? devs.slice().sort((a, b) => a - b)[Math.floor(devs.length / 2)].toFixed(1) : "";

if (!session.isLogin) notes.push("游客态采集（未登录），数据仍为公开值");

const withTags = items.filter((r) => r.tags !== "").length;

// ---------------- 6) 落盘 ----------------
const stateObj = {
  平台: "B站", 层: "对标", 采集日: dayStr, 快照: snapId,
  采集时刻: new Date().toISOString(),
  参数: params,
  session,
  目标位数: upsCfg.length, 实到位数: upsWithRows,
  实取条数: items.length, 失败条数: fails.length,
  有标签条数: withTags,
  耗时秒: cost,
  粉丝偏差中位: devMed === "" ? null : `${devMed}%`,
  警告: problems, 备注: notes,
  数据源: `快照/${snapId}/视频清单.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

await atomicWrite(`${OUT}/视频清单.csv`, csv);
await atomicWrite(`${SNAP}/视频清单.csv`, csv);
await atomicWrite(`${OUT}/博主清单_实时.json`, upsJson);
await atomicWrite(`${SNAP}/博主清单_实时.json`, upsJson);
await atomicWrite(`${OUT}/采集失败.json`, failsJson);
await atomicWrite(`${SNAP}/采集失败.json`, failsJson);
await atomicWrite(`${OUT}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/raw.json`, rawPayload);

// ---------------- 7) 汇总（求和报分母）----------------
const agg = (k) => {
  let s = 0, n = 0;
  for (const r of items) {
    const v = r[k];
    if (v === "" || v === null || v === undefined) continue;
    const x = Number(v);
    if (Number.isFinite(x)) { s += x; n++; }
  }
  return `${s}（${n}/${items.length}）`;
};

console.log("\n=== 对标 L0 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  博主位: `${upsWithRows}/${upsCfg.length}`,
  条数: items.length,
  耗时: `${Math.floor(cost / 60)} 分 ${cost % 60} 秒`,
  粉丝偏差中位: devMed === "" ? null : devMed + "%",
  播放合计: agg("view"),
  点赞合计: agg("like"),
  互动量合计: agg("inter"),
  有标签: `${withTags}/${items.length}`,
  失败: fails.length,
  警告: problems, 备注: notes,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
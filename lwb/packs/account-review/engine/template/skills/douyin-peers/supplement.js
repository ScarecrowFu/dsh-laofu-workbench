// 补位：从抖音定向搜「AI工具 / AI编程」类博主。
//
// 需求（用户 2026-12-08 明确）：
//   1. 只要 AI工具 / AI编程 两个方向
//   2. **万粉以上**
//   3. **最近有更新**（必须验证，不能只看粉丝数——有的号粉丝几万但半年没动）
//   4. 排除已在 21 位名单里的
//
// 做法：
//   阶段1 用一组关键词搜（每词只在同一会话内翻页扩池，不换词重搜）
//   阶段2 汇总去重 → 按「粉丝 ≥1万 + 简介像 AI/编程」初筛
//   阶段3 **逐个进主页验证最近更新时间**（这是「最近有更新」的唯一硬判据），
//          顺便拿到真实的粉丝数（搜索结果里的 follower_count 与主页口径不同）
//
// 关键词选的是「品类词」而不是人名：搜人名会撞一堆同名号，
// 搜品类词更容易命中真正在做这个方向的人。
//
// 用法：ego-browser nodejs < skills/douyin-peers/supplement.js

const ROOT = "/path/to/account-review";
const fs = await import("node:fs/promises");
const L = await import("file://" + ROOT + "/skills/douyin-peers/_lib.js");
const { sleep, rnd, makeNet, searchUrl, userUrl, parseSearchUsers, parseAwemeList,
        num, str, pickFollower, firstPageBodies, cursorOf, gotFirstPage , getPage } = L;

const OUT = `${ROOT}/数据/douyin-对标`;
const PARAM = JSON.parse(await fs.readFile(`${ROOT}/配置/对标参数.json`, "utf8"));
const D = PARAM.douyin || {};
const GAP = D.search_gap || [20000, 45000];
const DWELL = D.search_dwell || [6000, 14000];
const PGAP = D.page_gap || [4000, 9000];
const PAGING = Number(D.paging_rounds ?? 2);
const MIN_FANS = Number(D.min_fans_w || 1) * 10000;
// 「最近有更新」判据：最新作品在最近 N 天内。默认 30 天（对标采集要求近期活跃）
const RECENT_DAYS = Number(D.recent_days || 30);

const log = (...a) => console.log(...a);

// ---------- 已知的 21 位，排除掉 ----------
const confirmed = new Set();
{
  const csv = await fs.readFile(`${OUT}/匹配/待确认清单.csv`, "utf8");
  for (const m of csv.matchAll(/https:\/\/www\.douyin\.com\/user\/(MS4wLjAB[A-Za-z0-9_-]+)/g)) confirmed.add(m[1]);
}
log(`已在名单中的博主：${confirmed.size} 位（补位时排除）`);

// ---------- 待搜关键词 ----------
// 品类词，覆盖「AI工具/Agent」与「AI编程」两个方向
// 关键词必须是「技术实操型」的品类词。
// 2026-12-08 教训：搜「AI工具」出来的是「教人用 AI」的知识付费号
// （AI课代表小明、怼怼教AI、园长说AI 等，粉丝百万但作品只有二三十条），
// 与现有 21 位（技术爬爬虾、code秘密花园、程序员鱼皮这类动手做的）不是同类。
// 所以改用带技术动作的词：Cursor / Claude Code / 本地部署 / 手搓 / 源码。
// 关键词为什么是「具体工具名」而不是「AI工具/编程」：
//   2026-12-08 实测两轮：
//     搜「AI工具」→ 出来「AI课代表小明」「怼怼教AI」「园长说AI」，粉丝百万但作品二三十条，
//                   是「教人用AI」的知识付费号，不是动手做的。
//     搜「Cursor编程 / Claude Code」→ 出来「编程兮夜」「牛牛编程」「微联编程」，
//                   是编程**教学**号（教语法、卖课程），也不是同类。
//   现有 21 位的实际内容是：AI 工具实测（豆包/Claude Code/DeepSeek）、Agent 应用、
//   vibe coding、用 AI 做产品、行业科普。这类人一定会提**具体工具名**。
//   所以关键词换成工具/产品名，命中的人才真的是玩这些工具的人。
const KEYWORDS = [
  "vibe coding",
  "AI 做产品",
  "DeepSeek 实测",
  "豆包 Agent",
  "扣子 工作流",
  "n8n 自动化",
];

// ---------- 搜一个人 ----------
const task = await taskSpace("抖音对标 · 补位");
const page = await getPage(task);
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}
const net = makeNet(page);
await net.enable();

const pool = new Map();   // sec_uid -> candidate
let searchCount = 0;

async function searchPool(kw) {
  net.reset();
  searchCount++;
  await page.goto(searchUrl(kw), { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  await sleep(rnd(DWELL[0], DWELL[1]));

  const belongs = (u) => {
    if (!/discover\/search/.test(u)) return false;
    const m = u.match(/[?&]keyword=([^&]*)/);
    if (!m) return false;
    try { return decodeURIComponent(m[1]) === kw; } catch (e) { return false; }
  };

  const offsets = new Set();
  let nilType = "";
  const absorb = (bodies) => {
    for (const bd of bodies) {
      if (!bd.json) continue;
      let off = "0";
      try { off = new URL(bd.url).searchParams.get("offset") || "0"; } catch (e) {}
      if (offsets.has(off)) continue;
      offsets.add(off);
      if (bd.json.search_nil_info) nilType = String(bd.json.search_nil_info.search_nil_type || "");
      for (const u of parseSearchUsers(bd.json)) {
        if (!u.sec_uid || confirmed.has(u.sec_uid)) continue;
        if (!pool.has(u.sec_uid)) pool.set(u.sec_uid, { ...u, 来源词: kw });
      }
    }
  };

  absorb(await net.take(belongs, { waitMs: 12000, want: 2 }));
  for (let r = 0; r < PAGING; r++) {
    if (nilType === "verify_check") break;
    await sleep(rnd(1800, 3200));
    await page.mouse.wheel(0, rnd(900, 1400), { label: "看更多结果" }).catch(() => {});
    await sleep(rnd(2200, 4000));
    const before = pool.size;
    absorb(await net.take(belongs, { waitMs: 8000, want: 2 }));
    if (pool.size === before) break;
  }
  return nilType;
}

log(`\n开始搜索 ${KEYWORDS.length} 个品类词（每词只在会话内翻页，不换词重搜）`);
for (let i = 0; i < KEYWORDS.length; i++) {
  const kw = KEYWORDS[i];
  const nil = await searchPool(kw);
  log(`  [${i + 1}/${KEYWORDS.length}] 「${kw}」→ 累计候选池 ${pool.size} 位`);
  if (nil === "verify_check") {
    log(`  !! 触发 verify_check，停止搜索，用现有池子继续`);
    break;
  }
  if (i < KEYWORDS.length - 1) {
    const w = rnd(GAP[0], GAP[1]);
    log(`     ——歇 ${Math.round(w / 1000)} 秒`);
    await sleep(w);
  }
}

// ---------- 初筛：粉丝 ≥1万 + 简介像 AI/编程 ----------
const AIWORDS = /ai|人工智能|大模型|智能体|agent|prompt|提示词|编程|代码|程序员|cursor|claude|gpt|工作流|自动化/i;
// 技术实操型的正向信号：简介里出现「动手/工具/源码/部署/实测/教程/写代码」
// 反向：喊「教你用AI赚」这类泛知识付费的，排除掉
const TECHY = /写代码|敲代码|程序员|开发|源码|部署|本地|实测|测评|工具|教程|工作流|api|python|程序员/i;
const HYPE = /副业|变现|带货|接单|招生|报名|训练营|涨粉|流量|月入|赚钱/i;

const rough = [...pool.values()].filter((u) => {
  const f = Number(u.follower_count);
  if (!Number.isFinite(f) || f < MIN_FANS) return false;
  const blob = (u.signature || "") + " " + (u.nickname || "");
  if (!AIWORDS.test(blob)) return false;
  if (HYPE.test(blob) && !TECHY.test(blob)) return false;   // 纯泛知识付费，不要
  return true;
});
// 排序：技术信号强的排前面，同档再按粉丝降序
rough.sort((a, b) => {
  const ta = TECHY.test((a.signature || "") + a.nickname) ? 1 : 0;
  const tb = TECHY.test((b.signature || "") + b.nickname) ? 1 : 0;
  if (ta !== tb) return tb - ta;
  return Number(b.follower_count) - Number(a.follower_count);
});
log(`\n初筛（≥${MIN_FANS / 10000}万粉 + 简介像 AI/编程）：${rough.length} 位`);
for (const u of rough.slice(0, 20)) log(`  ${u.follower_count}  ${u.nickname}  | ${(u.signature || "").replace(/\n/g, " ").slice(0, 40)}`);

// ---------- 逐个进主页：验粉丝 + 最近更新 ----------
// 限制验证人数，避免访问过多主页
const VERIFY_N = Number(D.supplement_verify_n || 18);
const toVerify = rough.slice(0, VERIFY_N);
log(`\n进主页验证前 ${toVerify.length} 位（粉丝真实值 + 最新作品时间）`);

const nowSec = Math.floor(Date.now() / 1000);
const verified = [];
for (let i = 0; i < toVerify.length; i++) {
  const u = toVerify[i];
  log(`\n[${i + 1}/${toVerify.length}] ${u.nickname}（搜索显示 ${u.follower_count} 粉）`);
  net.reset();
  await page.goto(userUrl(u.sec_uid), { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  await sleep(rnd(3000, 5000));

  let profile = null;
  let bodies = await net.take(/user\/profile\/other|aweme\/post/, { waitMs: 14000, stopWhen: gotFirstPage });
  if (!gotFirstPage(bodies)) {
    const more = await net.take(/user\/profile\/other|aweme\/post/, { waitMs: 7000, stopWhen: gotFirstPage });
    bodies = bodies.concat(more);
  }
  for (const bd of bodies) if (bd.json && bd.url.includes("profile/other") && bd.json.user) profile = bd.json.user;

  const firstP = firstPageBodies(bodies);
  if (!firstP.length) {
    log(`  !! 没拿到首屏，跳过`);
    if (i < toVerify.length - 1) await sleep(rnd(PGAP[0], PGAP[1]));
    continue;
  }
  const items = [];
  for (const bd of firstP) items.push(...parseAwemeList(bd.json).items);

  const follower = profile ? pickFollower(profile) : { 主: "", 单平台: "", 来源: "" };
  const fans = follower.主 === "" ? Number(u.follower_count) : Number(follower.主);
  // 最新作品时间：只在**视频类**里取（图文/长文的 create_time 也有效，这里都算）
  const times = items.map((x) => x.create_time).filter((t) => t !== "" && Number(t) > 0);
  const newest = times.length ? Math.max(...times) : 0;
  const daysAgo = newest ? Math.floor((nowSec - newest) / 86400) : null;
  const latestDate = newest ? new Date(newest * 1000).toISOString().slice(0, 10) : "";

  const okFans = Number.isFinite(fans) && fans >= MIN_FANS;
  const okFresh = daysAgo !== null && daysAgo <= RECENT_DAYS;

  // 第三道判据：**看作品标题是不是「同类」**（比简介可靠得多，简介谁都能写）
  // 「同类」的参照是现有 21 位的真实标题，特征是：讲具体 AI 工具/产品/Agent 的实测与应用，
  // 不是教编程语法、也不卖课。所以判据是「出现具体 AI 产品/工具/Agent 词」。
  const TECH_TITLE = /ai|agent|智能体|大模型|模型|cursor|claude|gpt|deepseek|豆包|扣子|coze|n8n|mcp|提示词|prompt|工作流|vibe|实测|测评|首发|开源|部署|api|code|编程|程序员|开发者|github|插件|自动化|做产品|网站|app/i;
  // 反例：纯教学/卖课/语法类，命中多则不算同类
  const TEACH = /教程|零基础|入门|学习路线|语法|面试|刷题|课程|干货|收藏|练习题|小白必看|手把手|跟我学|学会|速成/i;

  const titles = items.map((x) => x.desc || "").filter(Boolean);
  const techHits = titles.filter((t) => TECH_TITLE.test(t)).length;
  const teachHits = titles.filter((t) => TEACH.test(t)).length;
  const techRate = titles.length ? techHits / titles.length : 0;
  const teachRate = titles.length ? teachHits / titles.length : 0;
  const okTech = techRate >= 0.6 && teachRate < 0.5;   // 技术词多、教学味少

  const verdict = (okFans && okFresh && okTech) ? "通过"
    : (!okFans ? "粉丝不足" : (!okFresh ? "太久没更新" : "内容非技术型"));

  log(`  真实粉丝 ${follower.主 || "?"}（单平台 ${follower.单平台 || "?"}）| 最新 ${latestDate}（${daysAgo ?? "?"} 天前）| 作品 ${num(profile || {}, "aweme_count")} | 技术${techHits}/${titles.length} 教学${teachHits} | ${verdict}`);

  verified.push({
    sec_uid: u.sec_uid, nickname: str(profile || {}, "nickname") || u.nickname,
    抖音号: str(profile || {}, "unique_id") || u.unique_id,
    粉丝: follower.主, 粉丝_单平台: follower.单平台,
    作品数: num(profile || {}, "aweme_count"),
    获赞: num(profile || {}, "total_favorited"),
    最新发布: latestDate, 距今天数: daysAgo ?? "",
    技术标题率: Number((techRate * 100).toFixed(0)),
    城市: str(profile || {}, "city"),
    签名: str(profile || {}, "signature").replace(/\n/g, " ").slice(0, 100),
    来源词: u.来源词, 判定: verdict,
    主页: `https://www.douyin.com/user/${u.sec_uid}`,
  });

  if (i < toVerify.length - 1) await sleep(rnd(PGAP[0], PGAP[1]));
}

// ---------- 落盘 ----------
const passed = verified.filter((x) => x.判定 === "通过").sort((a, b) => Number(b.粉丝) - Number(a.粉丝));
const stamp = new Date();
const fmt = (n) => String(n).padStart(2, "0");
const snap = `${stamp.getFullYear()}${fmt(stamp.getMonth() + 1)}${fmt(stamp.getDate())}_${fmt(stamp.getHours())}${fmt(stamp.getMinutes())}`;

await fs.mkdir(`${OUT}/匹配/_补位`, { recursive: true });
await fs.writeFile(`${OUT}/匹配/_补位/候选_${snap}.json`, JSON.stringify({
  搜索词: KEYWORDS, 搜索次数: searchCount,
  判据: `粉丝 ≥${MIN_FANS / 10000}万 且 最新作品在 ${RECENT_DAYS} 天内`,
  候选池: pool.size, 初筛: rough.length, 验证过: verified.length,
  通过: passed.length, 明细: verified,
}, null, 2), "utf8");

console.log("\n" + "=".repeat(10) + " 补位结果 " + "=".repeat(10));
console.log(`搜索 ${searchCount} 次 | 候选池 ${pool.size} 位 | 初筛 ${rough.length} 位 | 验证 ${verified.length} 位`);
console.log(`\n✅ 通过（万粉以上 + ${RECENT_DAYS} 天内有更新）：${passed.length} 位`);
for (const x of passed) {
  console.log(`  ${String(x.粉丝).padStart(8)}  ${x.nickname.padEnd(16)} 最新 ${x.最新发布} (${x.距今天数}天前)  ${x.主页}`);
}
const fails = verified.filter((x) => x.判定 !== "通过");
if (fails.length) {
  console.log(`\n✗ 未通过 ${fails.length} 位：`);
  for (const x of fails) console.log(`  ${x.nickname.padEnd(16)} ${x.判定}  粉丝 ${x.粉丝} 最新 ${x.最新发布}`);
}
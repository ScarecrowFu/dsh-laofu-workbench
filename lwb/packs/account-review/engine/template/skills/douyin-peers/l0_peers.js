// 抖音对标 · 采集（主页作品）
//
// 前置：先跑 match.js（+ verify.js 确认）得到 配置/博主清单_抖音.json
// 本脚本只读那份清单，不负责找人。
//
// 为什么先做主页而不是搜索：
//   抖音的 verify_check 只拦搜索接口，主页 aweme/post 完全正常
//   （实测被拦期间主页照样返回 19 条作品、61 个视频链接）。
//   所以搜索被拦时，已有名单的采集仍然能跑。
//
// 参数在 配置/对标参数.json 的 douyin 子对象：
//   ps           每位取最新几条（默认 12）
//   only         只跑这几个 seq（调试）
//   page_gap     博主之间间隔
//   scroll_times 每位滚几屏
//
// 用法：ego-browser nodejs < skills/douyin-peers/l0_peers.js

const ROOT = "/path/to/account-review";
const fs = await import("node:fs/promises");
const L = await import("file://" + ROOT + "/skills/douyin-peers/_lib.js");
const { sleep, rnd, makeNet, userUrl, parseAwemeList, num, str, has, pickFollower,
        firstPageBodies, cursorOf, gotFirstPage , getPage } = L;

const OUT = `${ROOT}/数据/douyin-对标`;
const LIST = `${ROOT}/配置/博主清单_抖音.json`;
const PARAM = JSON.parse(await fs.readFile(`${ROOT}/配置/对标参数.json`, "utf8"));
const D = PARAM.douyin || {};
const PS = Number(D.ps || 12);
const ONLY = Array.isArray(D.only) ? D.only : [];
const PGAP = D.page_gap || [3000, 5500];
const SCROLLS = Number(D.scroll_times || 2);

const log = (...a) => console.log(...a);
const line = (t) => log("\n" + "=".repeat(8) + " " + t + " " + "=".repeat(8));

// ---------- 读名单 ----------
let raw;
try {
  raw = JSON.parse(await fs.readFile(LIST, "utf8"));
} catch (e) {
  log(`!! 读不到 ${LIST}`);
  log("   先跑 match.js 生成名单，或手工创建。格式见文件末尾注释。");
  process.exit && process.exit(0);
}
const all = raw.list || raw.ups || [];
const targets = all.filter((u) => (ONLY.length ? ONLY.includes(u.seq) : true));
log(`名单 ${all.length} 位，本次跑 ${targets.length} 位，每位取 ${PS} 条`);

// ---------- 采集 ----------
const task = await taskSpace("抖音对标 · 采集");
const page = await getPage(task);
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}
const net = makeNet(page);
await net.enable();

const rows = [];      // 作品行
const ups = [];       // 博主级
const fails = [];
const warns = [];
// raw.json 用的逐位记录（对齐 bili-对标 / youtube-对标 的 raw.json 结构）
const rawUps = [];
const tStart = Date.now();

let i = 0;
for (const u of targets) {
  i++;
  const t0 = Date.now();
  log(`\n[${i}/${targets.length}] ${u.name} (seq ${u.seq})`);
  if (!u.sec_uid) { log("  !! 没有 sec_uid，跳过"); fails.push({ seq: u.seq, name: u.name, why: "无 sec_uid" }); continue; }

  net.reset();
  await page.goto(userUrl(u.sec_uid), { waitUntil: "domcontentloaded", timeout: 60000 })
    .catch((e) => log("  goto:", String(e).slice(0, 90)));
  await sleep(rnd(2800, 4500));

  // 作者资料（粉丝/作品数/简介）+ 首屏作品。
  // 必须等到 **max_cursor=0** 那一页，不能取「第一个 aweme/post」——
  // 首屏会并发拉第二、三页，events 里顺序不固定，取错了会整位数据错位
  // （详见 _lib.js 里 cursorOf/firstPageBodies 的说明）。
  //
  // 2026-12-08 加：**首屏拿不到就重试**（最多 3 次，每次重新 goto）。
  //   实测 30 位每轮会有 1 位偶发失败（程序员鱼皮/碳基生物/九天Hector/DC 都各中过一次），
  //   单独补采又都能成功 —— 是首屏请求偶发延迟，不是账号问题。
  //   旧版无重试，一失败整位就没了，导致「永远差一位」，得非常难看。
  //   注意：重试只重发**页面导航**，不拿第二页顶替，判据不放松。
  let profile = null;
  let posts = [];
  let bodies = [];
  let firstPages = [];
  const MAX_TRY = 3;
  for (let attempt = 1; attempt <= MAX_TRY; attempt++) {
    bodies = await net.take(/user\/profile\/other|aweme\/post/, { waitMs: 15000, stopWhen: gotFirstPage });
    if (!gotFirstPage(bodies)) {
      // 首屏没等到，再宽限一轮；仍然没有才算这次失败
      const more = await net.take(/user\/profile\/other|aweme\/post/, { waitMs: 8000, stopWhen: gotFirstPage });
      bodies = bodies.concat(more);
    }
    firstPages = firstPageBodies(bodies);
    if (firstPages.length) break;

    if (attempt < MAX_TRY) {
      log(`  首屏没等到（第 ${attempt} 次），重新加载重试`);
      net.reset();
      await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
      await sleep(rnd(3500, 6000));
    }
  }
  for (const bd of bodies) {
    if (!bd.json) continue;
    if (bd.url.includes("profile/other") && bd.json.user) profile = bd.json.user;
  }
  if (!firstPages.length) {
    fails.push({ seq: u.seq, name: u.name, why: `重试 ${MAX_TRY} 次仍没拿到首屏（max_cursor=0）` });
    log(`  !! 重试 ${MAX_TRY} 次仍没拿到首屏，跳过（不拿后续页顶替）`);
    if (i < targets.length) await sleep(rnd(PGAP[0], PGAP[1]));
    continue;
  }
  for (const bd of firstPages) posts.push(...parseAwemeList(bd.json).items);
  log(`  首屏 ${posts.length} 条（置顶 ${posts.filter((p) => p.is_top === "是").length}）`);

  // 不够 PS 条就滚屏逼后续页。
  // 后续页按 max_cursor 分页：记下已用于哪几页，避免同一页重复 push。
  const usedCursors = new Set(firstPages.map((b) => cursorOf(b.url)));
  let scrolls = 0;
  while (posts.length < PS && scrolls < SCROLLS) {
    const before = posts.length;
    await L.scrollLoad(page, 1);
    scrolls++;
    const more = await net.take(/aweme\/post/, { waitMs: 9000, want: 1 });
    for (const bd of more) {
      if (!bd.json) continue;
      const c = cursorOf(bd.url);
      if (usedCursors.has(c)) continue;   // 这一页已经取过
      usedCursors.add(c);
      posts.push(...parseAwemeList(bd.json).items);
    }
    log(`  滚 ${scrolls} 次：${before} → ${posts.length} 条`);
    if (posts.length === before && scrolls >= 2) break;   // 滚不动了
  }

  // 去重（不同页之间理论上不重叠，但置顶可能被重复下发）
  const seen = new Set();
  posts = posts.filter((p) => (seen.has(p.aweme_id) ? false : (seen.add(p.aweme_id), true)));
  // 前 PS 条。**保持接口原始顺序**（置顶在前 + 其余时间倒序），绝不重排：
  // 重排会让「置顶」这件事从数据里消失，后续就没法判断哪条是博主自己顶上去的。
  const take = posts.slice(0, PS);

  const follower = profile ? pickFollower(profile) : { 主: "", 单平台: "", 来源: "" };
  const awemeCount = profile ? num(profile, "aweme_count") : "";
  const totalFav = profile ? num(profile, "total_favorited") : "";
  const nickname = profile ? str(profile, "nickname") : (u.dy_nick || "");

  log(`  粉丝 ${follower.主}（单平台 ${follower.单平台}）| 作品数 ${awemeCount} | 取到 ${take.length} 条`);

  if (!take.length) {
    fails.push({ seq: u.seq, name: u.name, why: "主页无作品" });
    warns.push(`${u.name} 主页 0 条作品`);
  }
  if (take.length < PS) warns.push(`${u.name} 仅 ${take.length} 条（要 ${PS}）`);

  ups.push({
    seq: u.seq,
    分类: u.cat || "",
    B站名称: u.name,
    sec_uid: u.sec_uid,
    抖音昵称: nickname,
    抖音号: profile ? str(profile, "unique_id") : (u.dy_uid || ""),
    粉丝: follower.主,
    粉丝_单平台: follower.单平台,
    粉丝来源: follower.来源,
    获赞: totalFav,
    作品数: awemeCount,
    城市: profile ? str(profile, "city") : "",
    签名: profile ? str(profile, "signature").replace(/\n/g, " ") : "",
    取到条数: take.length,
    耗时秒: Math.round((Date.now() - t0) / 1000),
  });

  rawUps.push({
    seq: u.seq, cat: u.cat || "", name: u.name, sec_uid: u.sec_uid,
    nickname, follower: follower.主, awemeCount, got: take.length, listOk: true,
  });

  // 作品行
  const nowSec = Math.floor(Date.now() / 1000);
  for (const p of take) {
    const age = p.create_time === "" ? "" : Math.max(0, Math.floor((nowSec - p.create_time) / 86400));
    // 时长：只有视频类才有值（非视频类 parseAwemeList 已返回 ""，不是 0）
    const durS = p.duration_ms === "" ? "" : Math.round(Number(p.duration_ms) / 100) / 10;
    // 互动量 = 点赞 + 评论 + 分享 + 收藏（四项任一缺失则留空）
    const parts = [p.digg, p.comment, p.share, p.collect];
    const inter = parts.every((x) => x !== "" && Number.isFinite(Number(x)))
      ? parts.reduce((s, x) => s + Number(x), 0) : "";
    const likeRate = (inter !== "" && inter > 0 && p.digg !== "") ? Number(((p.digg / inter) * 100).toFixed(2)) : "";
    rows.push({
      序号: u.seq, 分类: u.cat || "", B站名称: u.name, 抖音昵称: nickname,
      sec_uid: u.sec_uid, aweme_id: p.aweme_id,
      标题: p.desc.replace(/\s+/g, " ").slice(0, 200),
      作品类型: p.作品类型,
      时长秒: durS,
      发布: p.create_time === "" ? "" : new Date(p.create_time * 1000).toISOString().slice(0, 10),
      距今天数: age,
      点赞: p.digg, 评论: p.comment, 分享: p.share, 收藏: p.collect,
      互动量: inter,
      点赞率_互动占比: likeRate,   // 平台不给播放，只能用「点赞占互动比」
      置顶: p.is_top, 图文: p.is_image,
      作者昵称: p.author_nick,
      链接: `https://www.douyin.com/video/${p.aweme_id}`,
    });
  }

  if (i < targets.length) await sleep(rnd(PGAP[0], PGAP[1]));
}

// ---------- 落盘 ----------
const dur = Math.round((Date.now() - tStart) / 1000);
const stamp = new Date();
const fmt = (n) => String(n).padStart(2, "0");
const snap = `${stamp.getFullYear()}${fmt(stamp.getMonth() + 1)}${fmt(stamp.getDate())}_${fmt(stamp.getHours())}${fmt(stamp.getMinutes())}`;
const isDebug = ONLY.length > 0;
const snapDir = `${OUT}/${isDebug ? "_调试快照" : "快照"}/${snap}`;
await fs.mkdir(snapDir, { recursive: true });

// 原子写入（数据落盘规范 二·3）：写 .tmp 再 rename。
// 不能直接覆盖——写到一半崩了会留半截 CSV，而它「看起来像个正常文件」。
async function atomicWrite(path, content) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, path);
}

// CSV
function toCsv(arr) {
  if (!arr.length) return "";
  const head = Object.keys(arr[0]);
  const esc = (v) => {
    const s = v === "" || v == null ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return "\ufeff" + [head.join(",")].concat(arr.map((r) => head.map((k) => esc(r[k])).join(","))).join("\n") + "\n";
}

// 采集状态.json —— 字段必须与 bili-对标 / youtube-对标 **同构**
// （数据落盘规范 第六节）。旧版字段名是自造的（采集时间/目标/实采/作品条数…），
// 导致「三个对标目录长得一样、其实读不了同一段代码」。现在统一：
//   平台 / 层 / 采集日 / 快照 / 采集时刻 / 参数 / session
//   目标位数 / 实到位数 / 实取条数 / 失败条数 / 耗时秒 / 警告 / 备注 / 数据源
// 差异部分（抖音特有）另起键，不改同构字段。
const status = {
  平台: "抖音",
  层: "对标",
  采集日: snap.slice(0, 8),
  快照: snap,
  采集时刻: new Date().toISOString(),
  参数: { ps: PS, only: ONLY, paging_rounds: undefined },
  session: { isLogin: true, note: "抖音 web 端 CDP 旁观，签名由页面自带" },
  模式: isDebug ? "调试（only 非空）" : "全量",
  目标位数: targets.length,
  实到位数: ups.length,
  实取条数: rows.length,
  失败条数: fails.length,
  耗时秒: dur,
  有置顶条数: rows.filter((r) => r.置顶 === "是").length,
  警告: warns,
  备注: [
    `每位目标 ${PS} 条`,
    ...(rows.length < targets.length * PS
      ? [`${new Set(ups.filter((u) => u.取到条数 < PS).map((u) => u.seq)).size} 位不满 ${PS} 条`]
      : []),
  ],
  数据源: isDebug ? `_调试快照/${snap}/视频清单.csv` : `快照/${snap}/视频清单.csv`,
  // 抖音特有（不改同构字段）
  口径说明: [
    "抖音 web 端不公开播放量（statistics.play_count 恒为 0），故无「播放」「穿透倍数」列",
    "互动量 = 点赞 + 评论 + 分享 + 收藏（四项任一缺失则留空）",
    "点赞率_互动占比不是「点赞/播放」，只是点赞在互动里的比重，不可与 B站/YouTube 的点赞率横向比较",
    "距今天数负数归 0（时区差）",
  ],
  各列可取条数: (() => {
    const o = {};
    for (const k of ["点赞", "评论", "分享", "收藏", "互动量", "时长秒", "发布", "标题", "作品类型"]) {
      o[k] = rows.filter((r) => r[k] !== "" && r[k] != null).length;
    }
    return o;
  })(),
  作品类型分布: (() => {
    const o = {};
    for (const r of rows) { const k = r.作品类型 || "未知"; o[k] = (o[k] || 0) + 1; }
    return o;
  })(),
};

await atomicWrite(`${snapDir}/视频清单.csv`, toCsv(rows));
await atomicWrite(`${snapDir}/博主清单_实时.json`, JSON.stringify({ 采集时间: snap, 平台: "抖音", 快照: snap, session: { isLogin: true }, ups }, null, 2));
await atomicWrite(`${snapDir}/采集状态.json`, JSON.stringify(status, null, 2));
await atomicWrite(`${snapDir}/采集失败.json`, JSON.stringify(fails, null, 2));

// raw.json —— 对齐 bili-对标 / youtube-对标 的规范（数据落盘规范 第十一节）。
// 它是「这次采集干了什么」的元信息快照：时间、登录态、参数、逐位取数结果。
// 不放完整响应体（抖音响应单个 20-60KB × 30 位会把快照撑到几 MB，
// 需要溯源时按 sec_uid 重跑一位即可，比翻 JSON 还快）。
await atomicWrite(`${snapDir}/raw.json`, JSON.stringify({
  fetched_at: new Date().toISOString(),
  session: { isLogin: true, note: "抖音 web 端 CDP 旁观，签名由页面自带" },
  ps: PS,
  platform: "douyin",
  模式: isDebug ? "调试" : "全量",
  ups: rawUps,
  items: rows.length,
  fails,
}, null, 2));

// 覆盖守卫：0 条、或条数骤减 20%、或博主位骤减 → 固定名不写
//
// 另一条更硬的规则（本项目反复踩过）：
//   **only 非空 = 调试跑，绝不写固定名。** 否则一次 only:[1,2] 的试跑
//   会把 30 位的正式清单覆盖成 2 位，而文件看起来完全正常。
let prevCount = null, prevUps = null;
try {
  const prev = JSON.parse(await fs.readFile(`${OUT}/采集状态.json`, "utf8"));
  // 兼容新旧字段名（旧版叫 作品条数/实采）——守卫读错字段等于没有守卫
  prevCount = prev.实取条数 ?? prev.作品条数;
  prevUps = prev.实到位数 ?? prev.实采;
} catch (e) {}
let guard = "";
if (isDebug) guard = `调试跑（only=${JSON.stringify(ONLY)}），不写固定名`;
else if (!rows.length) guard = "本次 0 条";
else if (prevCount && rows.length < prevCount * 0.8) guard = `条数骤减 ${prevCount} → ${rows.length}`;
else if (prevUps && ups.length < prevUps * 0.8) guard = `博主位骤减 ${prevUps} → ${ups.length}`;

if (guard) {
  log(`\n!! 覆盖守卫拦下：${guard}`);
  log(`   固定名未写，快照已存：${snapDir}`);
  await atomicWrite(`${snapDir}/_被守卫拦下.txt`, guard);
} else {
  await atomicWrite(`${OUT}/视频清单.csv`, toCsv(rows));
  await atomicWrite(`${OUT}/博主清单_实时.json`, JSON.stringify({ 采集时间: snap, 平台: "抖音", 快照: snap, session: { isLogin: true }, ups }, null, 2));
  await atomicWrite(`${OUT}/采集状态.json`, JSON.stringify(status, null, 2));
  await atomicWrite(`${OUT}/采集失败.json`, JSON.stringify(fails, null, 2));
  log(`\n固定名已更新`);
}

// ---------- 自检 ----------
line("自检");
log(`${ups.length}/${targets.length} 位 · ${rows.length} 条 · 失败 ${fails.length} · 耗时 ${dur} 秒`);
log(`警告 ${warns.length} 条`);
for (const w of warns.slice(0, 12)) log("  - " + w);
if (warns.length > 12) log(`  ... 另有 ${warns.length - 12} 条`);

const ids = rows.map((r) => r.aweme_id);
log(`aweme_id 唯一：${new Set(ids).size}/${ids.length}`);
const interOk = rows.filter((r) => r.互动量 !== "").length;
log(`互动量有值：${interOk}/${rows.length}`);
if (interOk < rows.length) log(`  !! 有 ${rows.length - interOk} 条互动量留空（四项缺一即留空，符合规范）`);
log(`快照：${snapDir}`);
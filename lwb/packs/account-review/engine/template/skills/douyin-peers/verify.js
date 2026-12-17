// 抖音对标 · 决定性判据：作品标题比对
//
// 用户明确要求：「可以通过查看他发布的视频是不是和B站对得上」来判断是不是同一个人。
// 名字像不算数，粉丝量级像也不算数。所以这一层必须做。
//
// 判据设计：
//   拿 B站对标已采的 342 条作品标题（数据/bili-对标/视频清单.csv），
//   与抖音候选主页上的作品标题做「字符级相似度」比对。
//   同一个人的号，即便改过标题、剪过重制版，选题与用词也会高度重合；
//   不同的人（如「秋至」122万粉）标题会几乎不重合。
//
// 相似度口径（不追求学术严谨，追求可解释、可复现）：
//   把两条标题都做规范化（去话题标签、去标点、转小写），
//   取「二元字组」集合的交集大小 / 较小集合大小 = 包含度。
//   包含度 ≥ 0.5 视为「同一选题」；一份候选里命中 ≥2 条即判定为同一人。
//
// 为什么不用编辑距离：标题长短差太多（B站标题 30 字、抖音 10 字很常见），
//   编辑距离会被长度差异主导，包含度不会。
//
// 产出：数据/douyin-对标/内容比对.json
//
// 用法：ego-browser nodejs < skills/douyin-peers/verify.js

const ROOT = "/path/to/account-review";
const fs = await import("node:fs/promises");
const L = await import("file://" + ROOT + "/skills/douyin-peers/_lib.js");
const { sleep, rnd, makeNet, userUrl, parseAwemeList, firstPageBodies, cursorOf, gotFirstPage , getPage } = L;

const OUT = `${ROOT}/数据/douyin-对标`;
const log = (...a) => console.log(...a);
const line = (t) => log("\n" + "=".repeat(8) + " " + t + " " + "=".repeat(8));

// ---------- 读 B站标题库 ----------
function parseCsv(text) {
  // BOM 去掉；字段里有逗号在引号内，简单状态机足够
  const s = text.replace(/^\ufeff/, "");
  const rows = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else {
      if (c === '"') q = true;
      else if (c === ",") { row.push(cur); cur = ""; }
      else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
      else if (c === "\r") { /* skip */ }
      else cur += c;
    }
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const biliCsv = await fs.readFile(`${ROOT}/数据/bili-对标/视频清单.csv`, "utf8");
const biliRows = parseCsv(biliCsv);
const bh = biliRows[0];
const iSeq = bh.indexOf("序号"), iTitle = bh.indexOf("标题"), iName = bh.indexOf("博主");
if (iTitle < 0) throw new Error("B站 CSV 找不到「标题」列");

// seq -> [标题...]
const biliTitles = {};
for (const r of biliRows.slice(1)) {
  if (!r.length || !r[iSeq]) continue;
  const seq = Number(r[iSeq]);
  const t = r[iTitle] || "";
  if (!t) continue;
  (biliTitles[seq] || (biliTitles[seq] = [])).push(t);
}
log(`B站标题库：${Object.keys(biliTitles).length} 位博主，共 ${Object.values(biliTitles).reduce((s, a) => s + a.length, 0)} 条标题`);

// ---------- 相似度 ----------
// 规范化：去 #话题、去 @、去标点空格、小写
function norm(s) {
  return String(s || "")
    .replace(/#[^\s#]+/g, " ")          // 去话题标签
    .replace(/@[^\s@]+/g, " ")           // 去 @某人
    .replace(/[^\p{L}\p{N}]/gu, "")      // 只留字母数字（含中文）
    .toLowerCase();
}
// 二元字组集合
function bigrams(s) {
  const n = norm(s);
  const set = new Set();
  for (let i = 0; i + 1 < n.length; i++) set.add(n.slice(i, i + 2));
  if (n.length === 1) set.add(n);
  return set;
}
// 包含度：交集 / 较小集合（对长短标题不等长友好）
function contain(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size);
}
// 一份标题集合 vs B站标题集合，返回最佳匹配
function bestMatch(dyTitle, biliList) {
  let best = { score: 0, with: "", dy: dyTitle };
  for (const bt of biliList) {
    const sc = contain(dyTitle, bt);
    if (sc > best.score) best = { score: sc, with: bt, dy: dyTitle };
  }
  return best;
}

// ---------- 读候选，决定要验谁 ----------
const candPath = `${OUT}/匹配/匹配候选.json`;
const cand = JSON.parse(await fs.readFile(candPath, "utf8"));
// 验全部候选里前 3 位（不只验第一名：第一名可能是错的，如「阿P」案例）
const plan = [];
for (const r of cand.结果) {
  for (const c of (r.候选 || []).slice(0, 3)) {
    plan.push({ seq: r.seq, 名称: r.名称, cand: c });
  }
}
log(`待验候选：${plan.length} 个（每位 B站博主取前 3 名候选）`);

const PARAM = JSON.parse(await fs.readFile(`${ROOT}/配置/对标参数.json`, "utf8"));
const DCFG = PARAM.douyin || {};
const PGAP = DCFG.page_gap || [3000, 5500];
const ONLY = Array.isArray(DCFG.only) && DCFG.only.length ? DCFG.only : null;
const work = ONLY ? plan.filter((x) => ONLY.includes(x.seq)) : plan;
log(`实际执行：${work.length} 个`);

// ---------- 采集候选主页作品标题 ----------
const task = await taskSpace("抖音对标 · 内容比对");
const page = await getPage(task);
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}
const net = makeNet(page);
await net.enable();

const out = [];
let i = 0;
for (const w of work) {
  i++;
  const c = w.cand;
  log(`\n[${i}/${work.length}] ${w.名称} 的候选「${c.nickname}」(${c.follower_count} 粉)`);
  const t0 = Date.now();

  await page.goto(userUrl(c.sec_uid), { waitUntil: "domcontentloaded", timeout: 60000 })
    .catch((e) => log("  goto:", String(e).slice(0, 90)));
  await sleep(rnd(3000, 5000));

  // 取主页作品列表：首屏（**只认 max_cursor=0**，见 _lib.js 说明）+ 滚一屏
  // 这里不能图省事取「第一个 aweme/post」：首屏并发拉第二三页，
  // 取错了拿到的是更老的作品，比对样本错位会直接判错人。
  let items = [];
  let bodies = await net.take(/aweme\/post/, { waitMs: 14000, stopWhen: gotFirstPage });
  if (!gotFirstPage(bodies)) {
    const more = await net.take(/aweme\/post/, { waitMs: 7000, stopWhen: gotFirstPage });
    bodies = bodies.concat(more);
  }
  const firstP = firstPageBodies(bodies);
  const usedCursors = new Set(firstP.map((b) => cursorOf(b.url)));
  if (!firstP.length) {
    log(`  !! 没拿到首屏 max_cursor=0，跳过（不拿后续页顶替）`);
    out.push({
      seq: w.seq, 名称: w.名称, cand, 抖音作品数: 0, B站标题数: (biliTitles[w.seq] || []).length,
      命中条数: 0, 最高相似度: 0, 最高相似对: null, 判定: "取数失败（无首屏）", 命中明细: [],
      耗时秒: Math.round((Date.now() - t0) / 1000),
    });
    if (i < work.length) await sleep(rnd(PGAP[0], PGAP[1]));
    continue;
  }
  for (const bd of firstP) if (bd.json) items.push(...parseAwemeList(bd.json).items);

  if (items.length < 12) {
    await L.scrollLoad(page, 1);
    const more = await net.take(/aweme\/post/, { waitMs: 9000, want: 1 });
    for (const bd of more) {
      if (!bd.json) continue;
      const c2 = cursorOf(bd.url);
      if (usedCursors.has(c2)) continue;
      usedCursors.add(c2);
      items.push(...parseAwemeList(bd.json).items);
    }
  }

  // 去重
  const seen = new Set();
  items = items.filter((x) => (seen.has(x.aweme_id) ? false : (seen.add(x.aweme_id), true)));

  // 与 B站比对
  const bl = biliTitles[w.seq] || [];
  const matched = [];
  for (const it of items) {
    if (!it.desc) continue;
    const bm = bestMatch(it.desc, bl);
    if (bm.score >= 0.5) matched.push({ 抖音标题: it.desc.slice(0, 70), B站标题: bm.with.slice(0, 70), 相似度: Number(bm.score.toFixed(2)) });
  }
  matched.sort((a, b) => b.相似度 - a.相似度);

  // 最高相似度（不论条数）
  let topSim = 0, topPair = null;
  for (const it of items) {
    if (!it.desc) continue;
    const bm = bestMatch(it.desc, bl);
    if (bm.score > topSim) { topSim = bm.score; topPair = bm; }
  }

  const verdict = matched.length >= 2 ? "确认同一人"
    : (matched.length === 1 ? "疑似同一人" : "不是同一人");

  out.push({
    seq: w.seq, 名称: w.名称, cand,
    抖音作品数: items.length,
    B站标题数: bl.length,
    命中条数: matched.length,
    最高相似度: Number(topSim.toFixed(2)),
    最高相似对: topPair ? { 抖音: topPair.dy.slice(0, 70), B站: topPair.with.slice(0, 70), 相似度: Number(topPair.score.toFixed(2)) } : null,
    判定: verdict,
    命中明细: matched.slice(0, 5),
    耗时秒: Math.round((Date.now() - t0) / 1000),
  });

  log(`  抖音作品 ${items.length} 条 | 命中 ${matched.length} 条 | 最高相似 ${topSim.toFixed(2)} → ${verdict}`);
  if (topPair && topPair.score >= 0.4) {
    log(`    抖音: ${topPair.dy.slice(0, 50)}`);
    log(`    B站 : ${topPair.with.slice(0, 50)}`);
  }

  if (i < work.length) await sleep(rnd(PGAP[0], PGAP[1]));
}

await fs.writeFile(`${OUT}/匹配/内容比对.json`, JSON.stringify({
  采集时间: new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/(\d{8})(\d{4})/, "$1_$2"),
  判据: "二元字组包含度 ≥0.5 记为同一选题；命中 ≥2 条判「确认同一人」",
  结果: out,
}, null, 2), "utf8");

line("比对完成");
const conf = out.filter((x) => x.判定 === "确认同一人");
const susp = out.filter((x) => x.判定 === "疑似同一人");
const no = out.filter((x) => x.判定 === "不是同一人");
log(`确认同一人 ${conf.length} 个候选 | 疑似 ${susp.length} | 不是 ${no.length}`);
log(`覆盖 B站博主：${new Set(conf.map((x) => x.seq)).size} 位`);
log(`明细已写：${OUT}/匹配/内容比对.json`);
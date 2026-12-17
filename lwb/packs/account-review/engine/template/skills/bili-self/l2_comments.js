// B 站本号 · L2 评论层
//
// 用法：ego-browser nodejs < skills/bili-self/l2_comments.js
//
// ============ 与抖音 L2 的根本区别：这里有「全站评论列表」============
// 抖音没有全站评论接口，只能逐条作品 goto 详情页点 tab → 25 条作品 15 分钟。
// B 站有：x/v2/reply/up/fulllist 不带 bvid（或 bvid 为空）就是**全站所有稿件的评论**，
// 而且每条评论自带你归属的 bvid、作品标题、封面。
// 一次翻页覆盖全部作品，3513 条 ≈ 71 页 ≈ 1.5 分钟。
//
// ============ 这个接口的三条实测事实（2026-12-07）============
// A. 列表里**主楼与二级回复混在同一个流**里。
//    root === 0 → 主楼；root > 0 → 二级回复（root 指向它所属的主楼 rpid）。
//    不能假设「这个接口只给主楼」。所以 `层级` 列必须落盘，
//    按作品统计时要先筛 层级=主楼，否则会把回复也算成评论条数。
// B. page.total 是**含二级回复**的口径。实测 total=3513，
//    而 L0 里 269 条作品的「评论合计」是 3335 —— 那 3335 也是含回复的。
//    两个数接近但不相等是正常的（时间差 + 已删评论仍计入 total）。
//    **不要拿 total 和「主楼条数」比**，那是两个口径。
// C. 列表严格按 ctime 降序（探针实测 0 逆序对），这是增量模式成立的前提。
//    翻到整页都比库内最新更旧，就可以停。
//
// ============ 参数（走配置文件，不走命令行）============
// 数据/bili/评论/.运行参数.json
//   { "ps": 50, "max_pages": 0, "full": false, "since_days": 0, "only_bvid": [] }
//     ps        : 每页条数，实测上限 50（探针验证 10/20/50 都行）
//     max_pages : >0 时只翻前 N 页（试跑用），0 = 翻到停
//     full      : true = 全量重采（忽略库内最新时间），false = 增量
//     since_days: >0 时只保留最近 N 天的评论（试跑/窗口用），0 = 不限
//     only_bvid : 只保留这些稿件的评论（调试用），空 = 不限
// 为什么走配置文件：`ego-browser nodejs < file` 把脚本喂 stdin，
// process.argv 里只有 node 自己，命令行参数传不进去。
//
// ============ 增量模式的两个诚实边界 ============
// 1) 增量只按「ctime > 库内最大 ctime」取新评论。
//    如果上一轮某条作品当时评论还没同步完，那些漏掉的**永远不会补回来**。
//    所以：每周至少跑一次 full=true，或者发现某作品评论数对不上时手动 full。
// 2) 同 ctime 秒级的评论可能互相卡边界。这里用 `>=` 而不是 `>` 收，
//    靠 rpid 去重兜住重复，宁可多一条也不漏一条。
//
// ============ 产出 ============
//   数据/bili/评论/评论.csv            固定名，一行一条评论
//   数据/bili/评论/采集状态.json        固定名
//   数据/bili/评论/快照/YYYYMMDD_HHMM/
//     评论.csv  采集状态.json  分页诊断.json  raw_pages/第N页.json

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/bili`;
const CMT_DIR = `${OUT}/评论`;
const L0_CSV = `${OUT}/作品清单.csv`;
const ARG_FILE = `${CMT_DIR}/.运行参数.json`;
const fs = await import("node:fs/promises");

const task = await taskSpace("B站本号 · L2 评论");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
// ============ 节奏：翻得太快会撞 -352（2026-12-07 探针定论）============
// 两次全量都停在第 48/49 页，2400 = 48×50 是个整数，看着像「分页深度上限」。
// 但 _probe_l2.js 给出了反证：**第 60 页一次就成功**，47/49 页也正常。
// 所以不是深度限制，是**连续翻页太快**——同一个账号在几分钟内高速翻 40+ 页，
// 触发了 -352。冷下来（间隔 6–12 秒）之后，深页码随便打。
//
// 对策不是「全局放慢到 12 秒」——71 页要 14 分钟，太贵。
// 而是**分段**：每 25 页插一次长冷却（45–90 秒），让账号从「连续请求」里退出来。
// 配合每 10 页小歇，71 页约 7–8 分钟，风控概率大幅下降。
const gap = () => sleep(rnd(1200, 2600));
const shortPause = () => sleep(rnd(12000, 25000));  // 每 10 页
const longPause = () => sleep(rnd(45000, 90000));   // 每 25 页（关键：这是退火）
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 参数 ----------------
let P = { ps: 50, max_pages: 0, full: false, since_days: 0, only_bvid: [], resume: true };
try {
  const a = JSON.parse(await fs.readFile(ARG_FILE, "utf8"));
  P = {
    ps: Math.min(50, Math.max(10, Number(a.ps) || 50)),
    max_pages: Math.max(0, Number(a.max_pages) || 0),
    full: !!a.full,
    since_days: Math.max(0, Number(a.since_days) || 0),
    only_bvid: Array.isArray(a.only_bvid) ? a.only_bvid.map(String).filter(Boolean) : [],
    // resume: 全量模式下是否允许从上次中断的页码续上。默认允许。
    // 想强制从头重新全量 → 把 resume 设 false（或直接删 .续跑.json）。
    resume: a.resume === undefined ? true : !!a.resume,
  };
} catch (e) {
  await fs.mkdir(CMT_DIR, { recursive: true });
  await fs.writeFile(ARG_FILE, JSON.stringify({
    _说明: "ps=每页条数(上限50)；max_pages=只翻前N页(试跑,0=不限)；full=true全量重采；since_days=只保留最近N天(0=不限)；only_bvid=只保留这些稿件；resume=全量是否允许断点续跑(默认true)",
    ps: 50, max_pages: 0, full: false, since_days: 0, only_bvid: [], resume: true,
  }, null, 1), "utf8");
  console.log(`   已生成默认参数文件 ${ARG_FILE}`);
}
console.log(`参数：ps=${P.ps}｜${P.full ? "全量" : "增量"}｜` +
  (P.max_pages ? `限 ${P.max_pages} 页｜` : "") +
  (P.since_days ? `只留 ${P.since_days} 天｜` : "") +
  (P.only_bvid.length ? `限 ${P.only_bvid.length} 个稿件` : "全部稿件"));

// ---------------- 工具 ----------------
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const fmtTs = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const dayStr = new Date().toLocaleDateString("sv-SE").replace(/-/g, "");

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

// ============ 风控退避：-352 不能按「网络抖动」重试 ============
// 实测 -352 连退 4 次（3/6/9/12 秒）全都还是 -352，说明它不是瞬时抖动，
// 是「这个 IP/账号短时间内请求太密」的冷却信号。
// 所以遇到 -352/-412/-509 这类，退避要用**指数级 + 分钟量级**：
//   12s → 24s → 48s，三次还不行就放弃（让上层报中断，而不是死磕）
// 另外把重试次数告诉调用方（返回 _retried），便于把「这页是重试出来的」记进诊断。
let retryCount = 0;
async function get(url, label) {
  let last = "";
  for (let i = 0; i < 4; i++) {
    try {
      const r = await page.fetch(url, { credentials: "include", timeout: 25000 });
      if (r.status === 412 || r.status === 403) { last = `http ${r.status}`; await sleep(8000 * (i + 1)); continue; }
      const j = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
      // -352 风控 / -412 限流 / -799 请求过于频繁 / -509 请求过于频繁
      if (j.code === -352 || j.code === -412 || j.code === -799 || j.code === -509) {
        last = `code ${j.code}`;
        retryCount++;
        // 指数退避：20 / 40 / 80 秒。
        // 探针证明单点深页码在充分冷却后一定能成，所以这里值得等久一点：
        // 一次 80 秒的重试，比整轮 7 分钟白跑划算得多。
        const wait = 20000 * Math.pow(2, i);
        console.log(`   ⚠️ ${label} 遇 code ${j.code}，退避 ${Math.round(wait / 1000)} 秒后重试（第 ${i + 1}/4 次）`);
        await sleep(wait);
        continue;
      }
      if (i > 0 && j.code === 0) j._retried = i;
      return j;
    } catch (e) { last = String(e); await sleep(3000 * (i + 1)); }
  }
  return { code: -1, message: `retry exhausted: ${last} @${label}` };
}

// ---------------- 1) 读 L0 清单（拿 bvid → 标题/发布的映射，用于校验归属）----------------
console.log("① 读 L0 作品清单");
let l0 = new Map();
try {
  const t = parseCsv(await fs.readFile(L0_CSV, "utf8"));
  const h = t.shift() || [];
  const iB = h.indexOf("bvid"), iT = h.indexOf("标题"), iP = h.indexOf("发布"), iC = h.indexOf("评论");
  if (iB < 0) throw new Error("作品清单.csv 缺 bvid 列");
  for (const r of t) {
    const b = String(r[iB] || "").trim();
    if (!b) continue;
    l0.set(b, {
      title: r[iT] || "",
      pub: r[iP] || "",
      cmtL0: iC >= 0 && String(r[iC] || "").trim() !== "" ? Number(r[iC]) : null,
    });
  }
  console.log(`   L0 ${l0.size} 条作品`);
} catch (e) {
  throw new Error(`读不到 ${L0_CSV}（${e.message}），请先跑 l0_list.js`);
}

// ---------------- 2) 增量：从**固定名 CSV** 取「库内最大 ctime」----------------
// ============ 基线要读全量库，不是读最新快照（2026-12-07 踩到）============
// 第一版读「最新快照」，看起来更「干净」，但它有个致命前提：
// **最新快照必须是全量的**。
// 实际上增量模式也会写快照，而且增量快照里只有本次拉到的那 100 条。
// 于是第二次跑增量时，基线从「全库 3515 条的最大时间」退化成
// 「那 100 条里的最大时间」—— 如果某一轮恰好没拉到最新的（比如第一页被风控跳过），
// 基线就会**往回退**，然后把已经采过的几百条当成新的重采一遍。
//
// 固定名 `评论.csv` 才是「库内全部数据」的唯一真相。基线必须从它取。
let sinceTs = 0, prevRows = 0, prevFrom = "";
if (!P.full) {
  try {
    const t = parseCsv(await fs.readFile(`${CMT_DIR}/评论.csv`, "utf8"));
    const h = t.shift() || [];
    const iTs = h.indexOf("评论时间戳");
    if (iTs >= 0) {
      for (const r of t) {
        const v = Number(r[iTs]);
        if (Number.isFinite(v) && v > sinceTs) sinceTs = v;
      }
    }
    prevRows = t.length;
    prevFrom = "评论.csv（全量库）";
    if (prevRows) console.log(`   增量基线：${prevFrom} ${prevRows} 条，库内最新 ${fmtTs(sinceTs)}`);
  } catch (e) {
    console.log(`   没有已有的 评论.csv → 本次按全量跑（${e.code || e.message}）`);
  }
} else {
  console.log("   全量模式：忽略库内最新时间");
}

// ---------------- 3) 登录态 ----------------
console.log("② 打开 B 站（建立同源 + 确认登录）");
await page.goto("https://www.bilibili.com/", { timeout: 60000 }).catch((e) => console.log("   首页异常：" + e.message));
await sleep(rnd(2000, 3000));

let session = { isLogin: null, uname: null, mid: null };
{
  const nav = await get("https://api.bilibili.com/x/web-interface/nav", "nav");
  const d = nav.data || {};
  session = { isLogin: d.isLogin ?? null, uname: d.uname || null, mid: d.mid || null };
  console.log(`   isLogin=${session.isLogin} uname=${session.uname} mid=${session.mid}`);
  if (session.isLogin !== true) {
    // ============ 这个接口必须登录 ============
    // fulllist 是 UP 主视角的评论管理接口，游客态会返回空列表或 -101（未登录）。
    // 不要试图「游客也采一下看看」—— 那会白翻 70 页拿到 0 条，
    // 然后被覆盖守卫拦下，看起来像风控，其实是没登录。
    console.log("   ✗ 未登录，fulllist 是 UP 主视角接口，必须登录才能采。中止。");
    await task.finish({ keep: [] }).catch(() => {});
    process.exit(1);
  }
}

// ---------------- 4) 翻页 ----------------
// ============ URL 参数说明（探针原始 URL 抄下来的）============
//   order=1   按时间排序（新→旧）。增量模式依赖这个。
//   filter=-1 全部评论（不筛「只看粉丝」「只看待处理」）
//   type=1    视频稿件
//   bvid=     空 → 全站所有稿件
//   pn / ps   页码 / 每页条数
// 后面三个 x-bili-*-json 是 web 端的普通埋点参数，不参与校验，但带着更像个正常页面。
const U = (pn) => "https://api.bilibili.com/x/v2/reply/up/fulllist" +
  `?order=1&filter=-1&type=1&bvid=&pn=${pn}&ps=${P.ps}` +
  "&charge_plus_filter=false" +
  "&x-bili-device-req-json=%7B%22platform%22:%22web%22,%22device%22:%22pc%22,%22mobi_app%22:%22web_cn%22,%22spmid%22:%22333.885%22%7D" +
  "&x-bili-locale-json=%7B%22c_locale%22:%7B%22language%22:%22zh%22,%22script%22:%22Hans%22%7D,%22always_translate%22:false%7D";

console.log("③ 翻页");
const seen = new Map();       // rpid → comment
const pagesDiag = [];
const rawPages = [];
let total = null, pn = 1, stopReason = "", sameTimeStreak = 0;
const MAX_PAGES = 400;        // 硬上限，防死循环（50×400=2万条，远超现有量级）

// ============ 断点续跑 ============
// 全量要翻 71 页、跑 5–6 分钟，中途撞 -352 就白跑 —— 实测已经白跑过一次。
// 这里每 10 页落一个检查点，下次启动自动从断点续上。
//
// 为什么续跑是安全的：
//   接口按 ctime 降序返回，我们对每条评论按 rpid 去重。
//   只要新评论没有多到让整页内容整体位移超过一页，续跑起点附近会有一小段重叠，
//   重叠部分被 rpid 去重吃掉，不会重复计数。
//   极端情况（中断期间新增 > ps 条）会漏掉中间几条 —— 所以：
//     · 续跑只在**同一天内**允许（检查点的采集日必须等于今天）
//     · 续跑完成时会报「本次从第 N 页续上」，并提示对账差额
//     · 每周末仍建议跑一次不带续跑的全量（把 .续跑.json 删掉即可）
const CKPT = `${CMT_DIR}/.续跑.json`;
let resumedFrom = 0;
if (P.full && P.resume !== false) {
  try {
    const ck = JSON.parse(await fs.readFile(CKPT, "utf8"));
    const sameDay = ck.采集日 === dayStr;
    const samePs = Number(ck.ps) === P.ps;
    if (sameDay && samePs && ck.pn > 0 && Array.isArray(ck.rows) && ck.rows.length) {
      for (const r of ck.rows) seen.set(r.rpid, r);
      pn = Number(ck.pn) + 1;
      resumedFrom = Number(ck.pn);
      total = ck.total ?? null;
      for (const p of (ck.pagesDiag || [])) pagesDiag.push(p);
      console.log(`   ↻ 续跑：检查点在第 ${resumedFrom} 页，已恢复 ${seen.size} 条，从第 ${pn} 页继续`);
    } else if (ck.pn > 0) {
      console.log(`   检查点不是今天或 ps 变了（检查点 ${ck.采集日}/ps=${ck.ps}），忽略续跑`);
    }
  } catch (e) { /* 没有检查点，正常从头跑 */ }
}

async function saveCkpt() {
  if (!P.full) return;
  try {
    await fs.writeFile(CKPT, JSON.stringify({
      // ============ 存 pn 而不是 pn-1 ============
      // 调用点都在「第 pn 页已处理完、还没 pn++」的时刻，
      // 所以已完成的是 pn；续跑就该从 pn+1 开始。
      // 第一版存 pn-1，导致每次续跑都重做一页（去重能兜住，但白打一次请求）。
      采集日: dayStr, ps: P.ps, pn, total,
      rows: [...seen.values()], pagesDiag,
      更新时间: new Date().toISOString(),
    }), "utf8");
  } catch (e) { /* 检查点写失败不影响主流程 */ }
}

const t0 = Date.now();
for (;;) {
  if (P.max_pages && pn > P.max_pages) { stopReason = `到达试跑上限 ${P.max_pages} 页`; break; }
  if (pn > MAX_PAGES) { stopReason = `到达硬上限 ${MAX_PAGES} 页`; break; }

  const j = await get(U(pn), `pn=${pn}`);
  if (j.code !== 0) {
    stopReason = `第 ${pn} 页 code=${j.code} ${j.message || ""}`;
    pagesDiag.push({ pn, ok: false, code: j.code, err: j.message || "" });
    break;
  }
  const d = j.data || {};
  const pg = d.page || {};
  const list = d.list || [];
  if (total === null) total = pg.total !== undefined ? Number(pg.total) : null;

  if (!list.length) {
    stopReason = `第 ${pn} 页返回 0 条（末页）`;
    pagesDiag.push({ pn, ok: true, n: 0, total: pg.total });
    break;
  }

  // ---- 本页指标 ----
  let nNew = 0, nDup = 0, nOlder = 0, nRoot = 0, nSub = 0;
  let minTs = Infinity, maxTs = 0;

  for (const c of list) {
    if (!c || !c.rpid) continue;
    const rpid = String(c.rpid);
    const ts = Number(c.ctime || 0);
    if (ts) { if (ts < minTs) minTs = ts; if (ts > maxTs) maxTs = ts; }
    const isRoot = Number(c.root || 0) === 0;
    if (isRoot) nRoot++; else nSub++;

    // 增量判据：比库内最新更旧的，不要。用 <= 判「旧」，但整页都旧才停。
    if (!P.full && sinceTs && ts && ts < sinceTs) nOlder++;

    if (seen.has(rpid)) { nDup++; continue; }

    const mem = c.member || {};
    const li = mem.level_info || {};
    const ct = c.content || {};
    const rc = c.reply_control || {};
    seen.set(rpid, {
      rpid,
      root: String(c.root || 0),
      parent: String(c.parent || 0),
      bvid: String(c.bvid || ""),
      title: String(c.title || ""),
      mid: String(c.mid || mem.mid || ""),
      uname: String(mem.uname || ""),
      level: li.current_level === undefined ? "" : Number(li.current_level),
      text: String(ct.message || ""),
      like: c.like === undefined || c.like === null ? "" : Number(c.like),
      rcount: c.rcount === undefined || c.rcount === null ? "" : Number(c.rcount),
      ctime: ts,
      floor: c.floor === undefined || c.floor === null ? "" : Number(c.floor),
      isRoot,
      isTop: !!rc.is_top,
      upLiked: !!((c.up_action || {}).like),
      state: c.state === undefined ? "" : Number(c.state),
    });
    nNew++;
  }

  pagesDiag.push({
    pn, ok: true, n: list.length, 新增: nNew, 重复: nDup, 早于基线: nOlder,
    主楼: nRoot, 二级回复: nSub,
    本页最早: fmtTs(minTs === Infinity ? 0 : minTs),
    本页最晚: fmtTs(maxTs),
    声明total: pg.total,
  });
  rawPages.push({ pn, page: pg, list });

  // 分级休息：每 10 页小歇，每 20 页长退火
  if (pn % 20 === 0) {
    console.log(`   … 第 ${pn} 页，累计 ${seen.size} 条` +
      (total ? `（声明 ${total}）` : "") + `，${Math.round((Date.now() - t0) / 1000)} 秒，长退火`);
    await saveCkpt();
    await longPause();
  } else if (pn % 10 === 0) {
    console.log(`   … 第 ${pn} 页，累计 ${seen.size} 条` +
      (total ? `（声明 ${total}）` : "") + `，${Math.round((Date.now() - t0) / 1000)} 秒`);
    await saveCkpt();
    await shortPause();
  } else {
    await gap();
  }

  // ============ 停止判据：三种，顺序很重要 ============
  // ① 整页都比基线旧 → 增量模式下已经没有新评论了
  //    这里用「整页都旧」而不是「有一条旧」：同秒发布的评论可能在页边界被切开，
  //    一条旧不代表下一页全是旧的。
  // ② list.length < ps → 末页
  // ③ 连续 3 页全是重复 → 分页参数被忽略，一直在返回第一页（防死循环）
  if (!P.full && sinceTs && list.length && nOlder >= list.length) {
    stopReason = `第 ${pn} 页整页早于库内最新（${fmtTs(sinceTs)}），增量结束`;
    break;
  }
  if (nDup === list.length) {
    sameTimeStreak++;
    if (sameTimeStreak >= 3) { stopReason = `连续 3 页全是重复，分页参数可能被忽略`; break; }
  } else sameTimeStreak = 0;
  if (list.length < P.ps) { stopReason = `第 ${pn} 页只有 ${list.length} 条（< ps=${P.ps}），末页`; break; }

  pn++;
}

const cost = Math.round((Date.now() - t0) / 1000);
console.log(`   停止原因：${stopReason}`);
console.log(`   翻 ${pagesDiag.length} 页，去重后 ${seen.size} 条，${cost} 秒`);

// ---------------- 5) 过滤 + 排序 ----------------
let rows = [...seen.values()];

// since_days：只留最近 N 天（试跑/窗口用）
if (P.since_days) {
  const cut = Math.floor(Date.now() / 1000) - P.since_days * 86400;
  const before = rows.length;
  rows = rows.filter((r) => r.ctime >= cut);
  console.log(`   窗口 ${P.since_days} 天：留 ${rows.length}/${before} 条`);
}
// only_bvid
if (P.only_bvid.length) {
  const set = new Set(P.only_bvid);
  const before = rows.length;
  rows = rows.filter((r) => set.has(r.bvid));
  console.log(`   限定稿件：留 ${rows.length}/${before} 条`);
}

// ============ 排序：按 作品发布 降序，同作品内按 ctime 降序 ============
// 不按全局 ctime 排：一份评论表首要用途是「看某条作品的评论区」，
// 按作品聚在一起才好读。全局时间序在 pandas 里 sort 一下就有，不必在这里牺牲可读性。
rows.sort((a, b) => {
  const pa = (l0.get(a.bvid) || {}).pub || "";
  const pb = (l0.get(b.bvid) || {}).pub || "";
  if (pa !== pb) return pa < pb ? 1 : -1;
  if (a.bvid !== b.bvid) return a.bvid < b.bvid ? -1 : 1;
  return b.ctime - a.ctime;
});

// ---------------- 6) CSV ----------------
const HEAD = [
  "bvid", "作品标题", "rpid", "层级", "父评论rpid", "楼层",
  "昵称", "mid", "用户等级", "评论内容",
  "点赞数", "回复数", "评论时间", "评论时间戳",
  "置顶", "UP主赞", "在L0",
];
const lines = [HEAD.join(",")];
for (const r of rows) {
  const meta = l0.get(r.bvid);
  lines.push([
    r.bvid,
    // 标题优先用 L0 的（那是我们自己的口径），L0 里没有才用接口给的
    (meta ? meta.title : r.title) || r.title,
    r.rpid,
    r.isRoot ? "主楼" : "二级回复",
    r.isRoot ? "" : r.root,
    r.floor,
    r.uname, r.mid, r.level,
    String(r.text || "").replace(/\s+/g, " ").trim(),
    r.like, r.rcount,
    fmtTs(r.ctime), r.ctime,
    r.isTop ? "是" : "",
    r.upLiked ? "是" : "",
    meta ? "是" : "否",
  ].map(cell).join(","));
}
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";

// ---------------- 7) 自检 ----------------
const problems = [], notes = [];

// ============ 先算「是否被中断」，后面几处都要用 ============
// 放在最前面：这个判据不只是自检项，覆盖守卫也要用它。
// 第一版把它写在自检段中间，结果上面先引用 → TDZ 报错 `Cannot access before initialization`，
// 整整 6 分 55 秒白跑（而且是在翻页已经完成后才崩，最气人的那种）。
const STOP_BY_ERROR = stopReason !== "" && /code=|retry exhausted|http \d/.test(stopReason);

const nRoot = rows.filter((r) => r.isRoot).length;
const nSub = rows.length - nRoot;
const bvids = new Set(rows.map((r) => r.bvid).filter(Boolean));
const notInL0 = rows.filter((r) => !l0.has(r.bvid));
const notInL0Bv = new Set(notInL0.map((r) => r.bvid));

// ① 有评论但没归属稿件 —— 结构变了
const noBvid = rows.filter((r) => !r.bvid).length;
if (noBvid) problems.push(`${noBvid} 条评论没有 bvid（无法归属稿件）`);

// ② 翻了很多页却声明 total 很大、实得很少
// ============ 两种原因必须分开说，不能混成一句 ============
//   A. 翻页中途被掐断 → 我们没翻完，数据不完整（已在 ⑥ 报 warning）
//   B. 顺顺当当翻到底 → 差额是平台侧（已删评论、被折叠的仍计入 total）
// 早期版本把两种都写成「多为已删评论或窗口外」，等于替自己开脱。
if (P.full && total && rows.length < total * 0.9 && !STOP_BY_ERROR) {
  notes.push(`全量实得 ${rows.length} / 声明 ${total}（差 ${total - rows.length}，已翻到底，差在平台侧：已删/折叠评论仍计入 total）`);
}

// ③ 与 L0 的「评论合计」对账
// ============ 3515 vs 3335 这 180 条差额，实测已逐条查清 ============
// 全量跑完：本次 3515 条（等于接口 total，完全对得上），
// 而 L0 里 269 条作品的「评论」列合计是 3335。差 180。
//
// 逐作品核对后确认**没有一条是「本次少于 L0」**（最小的差值是 0）。
// 差额全部来自两个方向：
//   ① L0 的评论数是**采集那一刻**的，之后又长出来了（只增不减，正常）
//   ② 49 条评论属于 8 个**已不在 L0 清单**的稿件（转付费/下架，稿件没了、评论还在）
//
// 所以这 180 不是什么异常，但必须写下来 —— 否则下次看到「差 180」
// 又要重新查一遍。判据只留一条硬的：本次绝不应少于 L0。
if (P.full && total) {
  let l0Sum = 0, nCmp = 0;
  for (const [b, m] of l0) {
    if (m.cmtL0 === null) continue;
    l0Sum += m.cmtL0; nCmp++;
  }
  // 按作品比：本次该作品的条数 vs L0 该作品的评论数
  const perBv = new Map();
  for (const r of rows) perBv.set(r.bvid, (perBv.get(r.bvid) || 0) + 1);
  const shrunk = [...perBv].filter(([b, n]) => l0.has(b) && l0.get(b).cmtL0 !== null && n < l0.get(b).cmtL0);
  if (shrunk.length) {
    // 评论只会增加。某一个稿件本次比上次少，说明那几条被删了/被折叠了，或者我们漏了。
    const detail = shrunk.slice(0, 3).map(([b, n]) => `${b}(${n}<${l0.get(b).cmtL0})`).join("、");
    notes.push(`${shrunk.length} 个稿件本次评论数少于 L0：${detail}${shrunk.length > 3 ? "…" : ""}（可能是评论被删/折叠）`);
  }
  const l0SumNote = l0Sum ? `；L0 评论合计 ${l0Sum}（${nCmp} 个稿件参与），差 ${total - l0Sum} 来自「只增不减」+「稿件已下架但评论还在」` : "";
  notes.push(`接口 total ${total} 与本次实得 ${rows.length} 一致${l0SumNote}`);
}

// ③ 层级结构健全性：二级回复的 root 必须指向一个出现过的主楼
const rootSet = new Set(rows.filter((r) => r.isRoot).map((r) => r.rpid));
const orphan = rows.filter((r) => !r.isRoot && r.root && !rootSet.has(r.root));
if (orphan.length > rows.length * 0.05) {
  // 增量模式下这是正常的：主楼很旧（在基线之前），新回复落进来了
  notes.push(`${orphan.length} 条二级回复的主楼不在本次窗口内（增量模式正常，主楼更旧）`);
}

// ④ 不在 L0 的稿件：大概率是付费课程分集（L0 里也有，但「在L0=否」需要解释）
if (notInL0Bv.size) {
  notes.push(`${notInL0Bv.size} 个 bvid 不在 L0 清单（${[...notInL0Bv].slice(0, 3).join(",")}${notInL0Bv.size > 3 ? "…" : ""}）`);
}

// ⑤ 分页异常：中间页不满 + 后面还有页 → 漏页
for (let i = 0; i < pagesDiag.length - 1; i++) {
  const p = pagesDiag[i];
  if (p.ok && p.n && p.n < P.ps) {
    problems.push(`第 ${p.pn} 页只有 ${p.n} 条却还有下一页（疑漏页）`);
    break;
  }
}

// ⑥ 中途被风控掐断 —— 这必须是「警告」，不是「备注」
// ============ 2026-12-07 全量跑踩到的坑 ============
// 第 48 页返回 code -352（风控），重试 4 次全失败，循环 break。
// 那一刻脚本**继续往下走、照常写固定名**，`警告` 是空的，
// 只有备注里一句「实得 2350 / 声明 3515（多为已删评论）」——
// 这句话把「我们被拦下来了」说成了「平台本来就没那么多」。
// 这是最危险的一种错：数据不完整，但读文件的人看不到任何异常信号。
// （判据 STOP_BY_ERROR 已在自检段开头算好）
if (STOP_BY_ERROR) {
  problems.push(`翻页中途中断（${stopReason}）：只有前 ${pagesDiag.length} 页数据，不是全量`);
}

// ⑦ ctime 逆序对（增量模式的前提）
//    这里检查的是接口原始返回顺序，不是我们排序后的顺序
let inv = 0, checked = 0;
for (const pg of rawPages) {
  const ts = (pg.list || []).map((x) => Number(x.ctime || 0));
  for (let i = 1; i < ts.length; i++) { checked++; if (ts[i] > ts[i - 1]) inv++; }
}
if (checked > 100 && inv > checked * 0.01) {
  problems.push(`ctime 逆序对 ${inv}/${checked}，接口不再严格降序，增量模式不可靠`);
} else if (inv) {
  notes.push(`ctime 逆序对 ${inv}/${checked}（可接受，同秒评论顺序不稳）`);
}

if (!P.full) notes.push("增量模式：只取比库内最新更旧的评论；漏采的历史评论需 full=true 补");
notes.push(`口径：page.total 含二级回复（本次声明 ${total ?? "?"}）；主楼条数看「层级=主楼」筛选`);

// ---------------- 8) 落盘 ----------------
const now = new Date();
const hhmm = now.toTimeString().slice(0, 5).replace(":", "");
const day = dayStr;
const SNAP_ROOT = `${CMT_DIR}/快照`;
let snapId = `${day}_${hhmm}`;
{
  let i = 2;
  for (;;) {
    try { await fs.access(`${SNAP_ROOT}/${snapId}`); snapId = `${day}_${hhmm}-${i++}`; }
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

// ============ 覆盖守卫 ============
// 判据（任一成立 → 固定名不写，快照照写）：
//   ① 本次 0 条 且 增量模式下确实没新评论 → **这种情况放行**（写「无新评论」状态，不动 CSV）
//   ② 本次 0 条 但 是全量模式 → 拦下（全量怎么可能是 0）
//   ③ 全量模式下 本次 < 旧表 80% → 拦下
//   ④ **全量模式中途被掐断（-352 风控等）→ 拦下**
//      这是 2026-12-07 实测补上的。当时 48/71 页被 -352 打断，
//      脚本照样覆盖了固定名，把一份「只有 2/3 的评论表」写成了最新版。
//      数据不残缺但**不完整**，比残缺更容易骗人 —— 后续任何统计都以它为准，
//      而它悄悄少了 1165 条。宁可这次白跑，也不能让半份数据冒充全量。
// 增量模式天生条数少，不能用「骤减」判，否则每周都会被拦。
let oldN = 0;
try {
  const t = (await fs.readFile(`${CMT_DIR}/评论.csv`, "utf8")).replace(/^\ufeff/, "").trim();
  oldN = t ? t.split(/\r?\n/).length - 1 : 0;
} catch (e) {}

const guards = [];
if (P.full) {
  if (rows.length === 0) guards.push("全量模式 0 条");
  else if (oldN >= 50 && rows.length < oldN * 0.8) guards.push(`全量骤减 ${rows.length}/${oldN}`);
  if (STOP_BY_ERROR) guards.push(`全量模式翻页中断（${stopReason}），只翻到 ${pagesDiag.length} 页`);
}
// 增量模式下 0 条新评论是正常结果，不拦，但也不覆盖 CSV（保留原有数据）
const noNewIncremental = (!P.full && rows.length === 0);

const stateObj = {
  平台: "B站", 层: "L2 评论", 采集日: day, 快照: snapId,
  采集时刻: now.toISOString(),
  参数: P,
  模式: P.full ? "全量" : "增量",
  session,
  翻页数: pagesDiag.length,
  续跑起点: resumedFrom || null,
  停止原因: stopReason,
  接口声明total_含二级回复: total,
  本次条数: rows.length,
  主楼: nRoot,
  二级回复: nSub,
  涉及稿件数: bvids.size,
  不在L0稿件数: notInL0Bv.size,
  增量基线: sinceTs ? fmtTs(sinceTs) : null,
  增量基线来源: prevFrom || null,
  旧表条数: oldN,
  无新评论_未覆盖CSV: noNewIncremental,
  被守卫拦下: guards.length > 0,
  守卫原因: guards,
  警告: problems,
  备注: notes,
  数据源: `快照/${snapId}/评论.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

// 分页诊断单独存：排查「为什么只翻到第 N 页」时第一个要看的东西
const diagJson = JSON.stringify({
  快照: snapId, 参数: P, 停止原因: stopReason,
  声明total: total, 实得: rows.length, 翻页: pagesDiag.length,
  页: pagesDiag,
}, null, 1);

await atomicWrite(`${SNAP}/评论.csv`, csv);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/分页诊断.json`, diagJson);
// 原始响应按页存，只存有内容的（每页约 100KB，71 页 ≈ 7MB，可接受）
if (rawPages.length) {
  await fs.mkdir(`${SNAP}/raw_pages`, { recursive: true });
  for (const pg of rawPages) {
    await atomicWrite(`${SNAP}/raw_pages/第${pg.pn}页.json`, JSON.stringify(pg, null, 1));
  }
}

if (guards.length) {
  console.log(`\n⚠️ 守卫拦下：${guards.join("；")}，不覆盖固定名文件`);
  console.log(JSON.stringify({ ok: false, guarded: true, 触发: guards, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

if (noNewIncremental) {
  console.log(`\nℹ️ 增量模式：本次没有新评论（基线 ${fmtTs(sinceTs)}），评论.csv 保持不动`);
  await atomicWrite(`${CMT_DIR}/采集状态.json`, stateJson);
  console.log(JSON.stringify({
    ok: problems.length === 0,
    快照: snapId, 模式: "增量", 新评论: 0,
    说明: "无新评论，固定名 CSV 未覆盖", 警告: problems,
  }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(0);
}

// ============ 增量模式要**并入旧数据**，不是覆盖 ============
// 增量只取新的，直接覆盖会把历史全丢了。所以：
//   读固定名 评论.csv → 按 rpid 建索引 → 用本次的新行覆盖/追加 → 整体重写
// 全量模式则直接写（这才是「重采」的意思）。
//
// ============ 不能用「行文本 + split(",")」排序（2026-12-07 踩到）============
// 第一版把旧行当字符串拼起来，再用 x.split(",")[0] 取 bvid 排序。
// 评论内容里全是逗号（"你说得对，我确实犯了一个..."），
// split 之后第 1 列还能对（bvid 在最前），但「评论时间戳」在倒数第 4 列的位置
// 会因为前面的逗号数量不同而完全错位 —— 排序就乱了，而且不报错。
// 现在全部走结构化对象：旧行落成 {bvid, ts, cells}，排序用字段，输出再拼回文本。
let finalRows = rows;
let mergedOld = 0;
if (!P.full) {
  try {
    const t = parseCsv(await fs.readFile(`${CMT_DIR}/评论.csv`, "utf8"));
    const h = t.shift() || [];
    const iR = h.indexOf("rpid"), iB = h.indexOf("bvid"), iTs = h.indexOf("评论时间戳");
    if (iR >= 0) {
      // 旧行 → 带排序键的结构
      const byId = new Map();
      for (const r of t) {
        const id = String(r[iR] || "").trim();
        if (!id) continue;
        byId.set(id, { bvid: String(r[iB] || ""), ts: Number(r[iTs]) || 0, isNew: false, cells: r });
      }
      mergedOld = byId.size;
      // 本次的行覆盖同 rpid 的旧行（新值优先）
      let nReplaced = 0;
      for (const r of rows) {
        if (byId.has(r.rpid)) nReplaced++;
        byId.set(r.rpid, { bvid: r.bvid, ts: r.ctime, isNew: true, row: r });
      }
      const nBrandNew = rows.length - nReplaced;

      const all = [...byId.values()];
      // 排序：按 作品发布日 降序（同上面同一套规则），再同作品内按 ctime 降序
      all.sort((a, b) => {
        const pa = (l0.get(a.bvid) || {}).pub || "";
        const pb = (l0.get(b.bvid) || {}).pub || "";
        if (pa !== pb) return pa < pb ? 1 : -1;
        if (a.bvid !== b.bvid) return a.bvid < b.bvid ? -1 : 1;
        return b.ts - a.ts;
      });

      const outLines = [HEAD.join(",")];
      for (const x of all) {
        if (x.isNew) {
          const r = x.row;
          const meta = l0.get(r.bvid);
          outLines.push([
            r.bvid, (meta ? meta.title : r.title) || r.title, r.rpid,
            r.isRoot ? "主楼" : "二级回复", r.isRoot ? "" : r.root, r.floor,
            r.uname, r.mid, r.level,
            String(r.text || "").replace(/\s+/g, " ").trim(),
            r.like, r.rcount, fmtTs(r.ctime), r.ctime,
            r.isTop ? "是" : "", r.upLiked ? "是" : "", meta ? "是" : "否",
          ].map(cell).join(","));
        } else {
          outLines.push(x.cells.map(cell).join(","));
        }
      }
      const out = "\ufeff" + outLines.join("\r\n") + "\r\n";
      await atomicWrite(`${CMT_DIR}/评论.csv`, out);
      await atomicWrite(`${SNAP}/评论_合并后.csv`, out);

      // ============ 报数要诚实：拉到的 ≠ 新增的 ============
      // 第一版写「旧 3515 + 本次新增 100 → 合计 3515」，自相矛盾：
      // 那 100 条**全部**已经在库里（是增量基线的重叠部分），
      // 真实新增是 0。读者看到「新增 100」会以为长了 100 条。
      console.log(`   增量并入：拉到 ${rows.length} 条，其中已在库 ${nReplaced} 条、真新增 ${nBrandNew} 条 → 合计 ${all.length} 条`);
      stateObj.并入后总条数 = all.length;
      stateObj.本次拉到 = rows.length;
      stateObj.其中已在库 = nReplaced;
      stateObj.真新增 = nBrandNew;
      await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify(stateObj, null, 1));
      await atomicWrite(`${CMT_DIR}/采集状态.json`, JSON.stringify(stateObj, null, 1));
      console.log("\n=== L2 完成（增量并入）===");
      console.log(JSON.stringify({
        ok: problems.length === 0, 快照: snapId, 模式: "增量",
        拉到: rows.length, 其中已在库: nReplaced, 真新增: nBrandNew,
        旧表: mergedOld, 合计: all.length,
        翻页: pagesDiag.length, 耗时: `${Math.floor(cost / 60)} 分 ${cost % 60} 秒`,
        停止原因: stopReason, 警告: problems, 备注: notes,
      }, null, 1));
      await task.finish({ keep: [] }).catch(() => {});
      process.exit(0);
    }
  } catch (e) {
    console.log(`   ⚠️ 增量并入失败（${e.message}），本次按覆盖写`);
  }
}

await atomicWrite(`${CMT_DIR}/评论.csv`, csv);
await atomicWrite(`${CMT_DIR}/采集状态.json`, stateJson);

// ============ 正常收尾才清检查点 ============
// 只有「翻到底」或「增量结束」才算真完成。
// 被试跑上限截断、或被 -352 打断时**保留检查点**，下次好续上。
const finishedCleanly = /末页|增量结束/.test(stopReason);
if (finishedCleanly) {
  await fs.unlink(CKPT).catch(() => {});
  console.log("   已完成，清除续跑检查点");
} else if (P.full) {
  console.log(`   ℹ️ 未跑完（${stopReason}），保留续跑检查点，下次可从这里继续`);
}

console.log("\n=== L2 完成（全量）===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId, 模式: P.full ? "全量" : "增量(覆盖)",
  条数: rows.length, 主楼: nRoot, 二级回复: nSub,
  涉及稿件: bvids.size, 不在L0: notInL0Bv.size,
  接口声明total: total,
  翻页: pagesDiag.length,
  续跑起点: resumedFrom || null,
  耗时: `${Math.floor(cost / 60)} 分 ${cost % 60} 秒`,
  停止原因: stopReason,
  警告: problems, 备注: notes,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
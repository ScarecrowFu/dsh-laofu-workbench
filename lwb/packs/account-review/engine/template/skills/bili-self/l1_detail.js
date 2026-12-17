// B 站本号 · L1 详情层
//
// 用法：ego-browser nodejs < skills/bili-self/l1_detail.js
//
// 参数：数据/bili/详情/.运行参数.json   {days, limit, only}
//
// ============ 与抖音 L1 最大的不同：这层不用 goto 页面 ============
// 抖音 L1 必须 goto 详情页、点 3 个 tab，因为那些数据只在页面渲染后由前端二次请求。
// B 站不一样：2026-12-07 实测，**所有 8 个接口都能带 cookie 直接 GET**，
// 只用 bvid / cid 两个参数，不带签名：
//
//   v3/archive/view                    标题/发布/时长/播放/点赞/涨粉/cid
//   archive_diagnose/overview          计数/端型/地域/性别/年龄/受众标签
//   archive_diagnose/trend?type=play   播放趋势（日级 + 小时级）
//   archive_diagnose/trend?type=fan    涨粉趋势
//   archive_diagnose/play_analyze      游客/粉丝播放对比、互动诊断、选题建议
//   v2/archive/analyze/graph?cid=      留存曲线（按秒）+ 弹幕密度
//   archive_diagnose/trans_fans_analyze 转粉诊断
//   archive_diagnose/compare?size=10   同期作品横向对比
//
// 所以每条 = 8 个 GET，不打开页面。省掉 goto + 点 tab 的 15–25 秒/条。
// 代价是必须在数据中心页面里发起（同源 + cookie），且要自己控节奏。
//
// ============ 趋势有两个窗口 + 两种延迟，必须分开记 ============
// 2026-12-07 实测三条作品：
//   发布 7 天    → 日级 7 点、小时级 48 点
//   发布 42 天   → 日级 30 点（截断）、小时级 48 点（截断到发布后第 2 天）
//   发布 860 天  → 日级 30 点（截断）、小时级 0 点
//
// 结论：**日级最多 30 点（发布后 30 天），小时级最多 48 点（发布后 48 小时）**。
// 这与抖音的 14 天窗口同类：`趋势累加 < 播放` 是正常的，不是采集错。
//
// ============ 但还有一种更隐蔽的缺口：日级数据的截止日不是今天 ============
// 实测 12-07 23:16 采一条 12-06 19:30 发布的视频：
//   日级 tendency  = [12-05:0, 12-06:38]，累加 38，播放 70 → 差 −45.71%
//   小时级 = 12-06 20:00 ~ 12-07 15:00，累加 62 → 差 −11.43%
//   响应的 log_date = 20261206  ← **日级只到昨天**
//   响应的 hour_ctl.log_date = 20261207 / log_hour = 15  ← 小时级到 3 小时前
//
// 所以日级累加少的那 32 次播放全在「今天」，而今天还没进日级汇总。
// 这不是任何人的错，是平台的日级 T+1 汇总。落盘必须把 `日级截止日` 单独写出来，
// 否则下游拿「差 −45%」当异常查半天。
//
// 两类缺口叠加后，日级差可以到 −90%，**只要日级截止日不是采集日就是正常的**。
//
// ============ 其他实测口径 ============
// · 万分位字段：full_play_ratio / interact_rate / crash_rate / play_viewer_rate /
//   play_fan_rate / play_trans_fan_rate，除以 100 才是 %（3900 → 39.00%）
// · 但 avg_play_time 是**秒**，不是万分位
// · overview.stat.comment 是「含二级回复」的评论数，比稿件管理的 reply 大（183 vs 0）
// · 只有数据中心、无稿件管理的那批付费分集，L1 拿不到 cid → 无法取留存曲线，跳过

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/bili/详情`;
const fs = await import("node:fs/promises");

const task = await taskSpace("B站本号 · L1");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const gap = () => sleep(rnd(700, 1600));
const workGap = () => sleep(rnd(2500, 5000));   // 作品与作品之间
const longPause = () => sleep(rnd(40000, 80000)); // 每 10 条长歇
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 参数 ----------------
await fs.mkdir(OUT, { recursive: true });
const PARAM = `${OUT}/.运行参数.json`;
let params = { days: 90, limit: 0, only: [] };
try {
  const p = JSON.parse(await fs.readFile(PARAM, "utf8"));
  params = { days: Number(p.days ?? 90), limit: Number(p.limit ?? 0), only: Array.isArray(p.only) ? p.only : [] };
} catch (e) {
  await fs.writeFile(PARAM, JSON.stringify({
    _说明: "改这里不用改代码。days=取最近多少天内发布的作品；limit=只跑前几条（调试用，0=不限制）；only=指定 bvid 列表（优先级最高）",
    days: 90, limit: 0, only: [],
  }, null, 1), "utf8");
  console.log(`   已生成默认参数文件 ${PARAM}`);
}
console.log(`参数：days=${params.days} limit=${params.limit || "不限制"} only=${params.only.length ? params.only.join(",") : "无"}`);

// ---------------- 工具 ----------------
const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined && o[k] !== "";
const num = (o, k) => { if (!has(o, k)) return ""; const v = Number(o[k]); return Number.isFinite(v) ? v : ""; };
// 万分位 → %
const wf = (o, k) => { if (!has(o, k)) return ""; const v = Number(o[k]); return Number.isFinite(v) ? (v / 100).toFixed(2) : ""; };
const n0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const dt = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const dayOf = (ts) => dt(ts).slice(0, 10);
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
// ============ 读 CSV 必须用带引号处理的解析器，不能用 split(",") ============
// 2026-12-07 全量跑完发现：269 条里有 2 条标题本身含逗号
//   "24,071 本电子书，一条命令批量下载…"
// 用 split(",") 会把标题切成两段，后面每一列整体错位一格，
// 于是「发布」列读到的是标题后半截 —— 那两条的 days 过滤直接判失败，
// 静默漏采，不报错。L0 写 CSV 时是正确加引号的，是我们读的时候偷懒了。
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

// ---------------- 1) 读 L0，挑目标 ----------------
console.log("① 读 L0 作品清单，挑目标");
let works = [];
{
  const txt = await fs.readFile(`${ROOT}/数据/bili/作品清单.csv`, "utf8").catch(() => "");
  if (!txt) { console.log("!! 找不到 数据/bili/作品清单.csv，先跑 L0"); await task.finish({ keep: [] }).catch(() => {}); process.exit(1); }
  const table = parseCsv(txt);
  const head = table.shift() || [];
  const idx = (name) => head.indexOf(name);
  const iBv = idx("bvid"), iPub = idx("发布"), iSrc = idx("来源"), iState = idx("状态码");
  const iView = idx("播放"), iCache = idx("播放_缓存值"), iMiss = idx("播放不可得");
  if (iBv < 0) { console.log("!! 作品清单.csv 缺 bvid 列"); process.exit(1); }
  for (const r of table) {
    const bvid = String(r[iBv] || "").trim();
    if (!bvid) continue;
    works.push({
      bvid, pub: r[iPub] || "", src: r[iSrc] || "", state: iState >= 0 ? r[iState] : "",
      // L0 的播放口径一并带过来：L1 必须和 L0 对同一件事说同一句话。
      // 见下面「播放不可得」那段。
      l0View: iView >= 0 ? String(r[iView] || "").trim() : "",
      l0Cache: iCache >= 0 ? String(r[iCache] || "").trim() : "",
      l0Miss: iMiss >= 0 ? String(r[iMiss] || "").trim() : "",
    });
  }
  console.log(`   L0 共 ${works.length} 条`);
}

// 选目标
const nowSec = Math.floor(Date.now() / 1000);
let targets = works;
if (params.only.length) {
  targets = works.filter((w) => params.only.includes(w.bvid));
} else {
  const cut = nowSec - params.days * 86400;
  targets = works.filter((w) => {
    const t = Date.parse(w.pub.replace(" ", "T") + "+08:00") / 1000;
    return Number.isFinite(t) && t >= cut;
  });
}
targets.sort((a, b) => (b.pub > a.pub ? 1 : -1));
if (params.limit > 0) targets = targets.slice(0, params.limit);
console.log(`   目标 ${targets.length} 条（days=${params.days}）`);
if (!targets.length) { console.log("没有目标作品"); await task.finish({ keep: [] }).catch(() => {}); process.exit(0); }

// ---------------- 2) 进数据中心页（只为同源 + cookie）----------------
console.log("② 打开数据中心（建立同源上下文，之后全走接口）");
await page.goto("https://member.bilibili.com/york/data-center-web/dataCenter/video", { timeout: 60000 })
  .catch((e) => console.log("   导航异常：" + e.message));
await sleep(rnd(5000, 7000));

// ---------------- 3) 逐条取 ----------------
const rows = [];
const fails = [];
const details = [];
const t0 = Date.now();

for (let i = 0; i < targets.length; i++) {
  const w = targets[i];
  const bvid = w.bvid;
  const rec = { bvid, fetched_at: new Date().toISOString() };
  const row = {
    bvid, cid: "", pub: "", age: "", dur: "", durMin: "",
    view: "", viewMissing: "", viewCache: "",
    like: "", coin: "", fav: "", share: "", comment: "", dm: "", elec: "",
    fan: "", unfan: "", inter: "", finishRate: "",
    playViewerRate: "", playFanRate: "", interactRate: "", crashRate: "", avgPlayTime: "",
    transFanRate: "", newFans: "",
    mobile: "", pc: "", h5: "", ott: "", tv: "", others: "",
    male: "", female: "", age1: "", age2: "", age3: "", age4: "", age5: "", age6: "",
    areaTop: "", areaN: "",
    trendDays: "", trendCap: "", trendSum: "", trendDiff: "", trendLogDate: "", trendLagH: "",
    hourPts: "", hourCap: "", hourSum: "", hourDiff: "", hourLogAt: "",
    keepAt25: "", keepAt50: "", keepAt75: "", quitInfo: "",
    viewerTags: "", fanTags: "", activeTid: "",
    diagPlay: "", diagInteract: "", diagTrans: "",
    ok: "", err: "",
  };

  try {
    // 3.1 基础
    const vj = await getJSON(`//member.bilibili.com/x/web/data/v3/archive/view?bvid=${bvid}`, `view:${bvid}`);
    rec.view = vj;
    if (vj.code !== 0 || !vj.data) throw new Error(`v3/view code=${vj.code} ${vj.message || ""}`);
    const V = vj.data;
    row.pub = dt(V.pubtime);
    row.age = V.pubtime ? Math.floor((nowSec - Number(V.pubtime)) / 86400) : "";
    row.dur = num(V, "duration");
    row.durMin = row.dur === "" ? "" : (Number(row.dur) / 60).toFixed(1);
    row.view = num(V, "view");
    row.like = num(V, "like");
    row.fan = num(V, "fans_incr");
    const cid = ((V.videos || [])[0] || {}).cid || "";
    row.cid = cid;

    // 3.2 overview（计数 + 端型 + 画像，一次全拿）
    await gap();
    const oj = await getJSON(`//member.bilibili.com/x/web/data/archive_diagnose/overview?bvid=${bvid}`, `ov:${bvid}`);
    rec.overview = oj;
    if (oj.code === 0 && oj.data) {
      const O = oj.data, S = O.stat || {}, P = O.play_proportion || {};
      // ============ 计数：以 overview.stat 为准，但有例外 ============
      // overview.stat.comment 是「含二级回复」的口径（实测 183，而稿件管理 reply = 0）。
      // 两个都是真的，只是口径不同。这里两列都留：`评论`（overview，含回复）/ `评论_主楼`（v3 侧）。
      row.comment = num(S, "comment");
      row.dm = num(S, "dm");
      row.share = num(S, "share");
      row.fav = num(S, "fav");
      row.coin = num(S, "coin");
      row.elec = num(S, "elec");
      row.unfan = num(S, "unfollow");
      row.inter = num(S, "like") !== "" ? n0(num(S, "like")) + n0(num(S, "coin")) + n0(num(S, "fav")) + n0(num(S, "comment")) : "";
      row.finishRate = wf(S, "play_avg_duration") === "" ? "" : ""; // play_avg_duration 这里是 0，完播率取 compare

      // 端型：老键 android/pc/h5 恒为 0，必须取 new_*
      // （旧文档已记这条，实测确认：android=0 h5=0 ios=0 new_mobile=654 new_pc=56）
      row.mobile = num(P, "new_mobile");
      row.pc = num(P, "new_pc");
      row.h5 = num(P, "new_h5");
      row.ott = num(P, "new_ott");
      row.tv = num(P, "tv");
      row.others = num(P, "new_others");

      // 画像
      const G = O.gender || {};
      row.male = num(G, "male");
      row.female = num(G, "female");
      const A = O.viewer_age || {};
      row.age1 = num(A, "age_one"); row.age2 = num(A, "age_two");
      row.age3 = num(A, "age_three"); row.age4 = num(A, "age_four");
      row.age5 = num(A, "age_five"); row.age6 = num(A, "age_six");

      const areas = (O.viewer_area || []).filter((x) => x && x.location);
      if (areas.length) {
        row.areaN = areas.length;
        row.areaTop = areas.slice(0, 3).map((x) => `${x.location}${x.count}`).join(" / ");
      }
      // 受众兴趣标签（viewer_ty 里 count 差异极大，取前 5 个 tag_name）
      const ty = (O.viewer_ty || []).filter((x) => x && x.tag_name)
        .sort((a, b) => n0(b.count) - n0(a.count)).slice(0, 5).map((x) => x.tag_name);
      row.viewerTags = ty.join(" / ");
    }

    // 3.3 趋势（日级 + 小时级，一条响应里都有）
    await gap();
    const tj = await getJSON(`//member.bilibili.com/x/web/data/archive_diagnose/trend?type=play&bvid=${bvid}`, `trend:${bvid}`);
    rec.trend = tj;
    if (tj.code === 0 && tj.data) {
      const T = tj.data;
      const dayArr = (T.tendency || []);
      const hourArr = (T.hour_tendency || []).length ? T.hour_tendency : (T.hour_realtime_tendency || []);
      if (dayArr.length) {
        const sum = dayArr.reduce((a, x) => a + n0(x.total_inc), 0);
        row.trendDays = dayArr.length;
        // 30 点是窗口上限 → 判为触顶
        row.trendCap = dayArr.length >= 30 ? "是" : "否";
        row.trendSum = sum;
        // 日级数据的截止日：响应里的 log_date（YYYYMMDD）。它通常比采集日早 1 天。
        const ld = String(T.log_date || "");
        row.trendLogDate = ld.length === 8 ? `${ld.slice(0, 4)}-${ld.slice(4, 6)}-${ld.slice(6, 8)}` : "";
        // 缺口分两段：① 截止日之后还没汇总的（正常）② 30 天窗口外的长尾（正常）
        // 所以只给数、不判断异常；异常判据另有一条（累加 > 播放）
        row.trendDiff = row.view !== "" && Number(row.view) > 0
          ? (((sum / Number(row.view)) - 1) * 100).toFixed(2) : "";
        // 末点滞后（小时）：采集时刻 − 日级末点
        const lastKey = n0(dayArr[dayArr.length - 1].date_key);
        row.trendLagH = lastKey ? ((nowSec - lastKey) / 3600).toFixed(1) : "";
      }
      if (hourArr.length) {
        const hsum = hourArr.reduce((a, x) => a + n0(x.total_inc), 0);
        row.hourPts = hourArr.length;
        row.hourCap = hourArr.length >= 48 ? "是" : "否";
        row.hourSum = hsum;
        row.hourDiff = row.view !== "" && Number(row.view) > 0
          ? (((hsum / Number(row.view)) - 1) * 100).toFixed(2) : "";
        const hc = T.hour_ctl || {};
        const hld = String(hc.log_date || "");
        row.hourLogAt = (hld.length === 8 && hc.log_hour !== undefined)
          ? `${hld.slice(0, 4)}-${hld.slice(4, 6)}-${hld.slice(6, 8)} ${String(hc.log_hour).padStart(2, "0")}时` : "";
      }
    }

    // 3.4 播放分析（游客/粉丝对比 + 诊断 + 选题标签）
    await gap();
    const pj = await getJSON(`//member.bilibili.com/x/web/data/archive_diagnose/play_analyze?bvid=${bvid}`, `pa:${bvid}`);
    rec.playAnalyze = pj;
    if (pj.code === 0 && pj.data) {
      const D = pj.data;
      const va = D.viewer_assistant || {};
      row.playViewerRate = wf(va, "play_viewer_rate");
      row.playFanRate = wf(va, "play_fan_rate");
      const aa = D.arc_audience || {};
      row.diagPlay = aa.tip || "";
      const gi = D.guest_interact || {};
      row.interactRate = wf(gi, "interact_rate");
      row.diagInteract = gi.tip || "";
      const ii = D.improve_idea || {};
      row.activeTid = ii.active_tid_name || "";
      row.viewerTags = row.viewerTags || (ii.viewer_tags_main || "");
      row.fanTags = ii.fans_tags_main || "";
    }

    // 3.5 留存曲线（要 cid）
    if (cid) {
      await gap();
      const gj = await getJSON(`//member.bilibili.com/x/web/data/v2/archive/analyze/graph?cid=${cid}`, `graph:${bvid}`);
      rec.graph = gj;
      if (gj.code === 0 && gj.data) {
        const G = gj.data;
        const vq = (G.viewer_quit || []).filter((x) => x && x.duration_key !== undefined);
        if (vq.length) {
          // 留存 = num / 首点 num。首点一般是 20 秒
          const base = n0(vq[0].num);
          const at = (sec) => {
            let best = null;
            for (const x of vq) if (n0(x.duration_key) <= sec) best = x;
            return best && base > 0 ? ((n0(best.num) / base) * 100).toFixed(1) : "";
          };
          row.keepAt25 = at(25); row.keepAt50 = at(50); row.keepAt75 = at(75);
          row.quitInfo = `首点${n0(vq[0].duration_key)}s=${base}`;
        }
      }
    }

    // 3.6 转粉分析
    await gap();
    const fj = await getJSON(`//member.bilibili.com/x/web/data/archive_diagnose/trans_fans_analyze?bvid=${bvid}`, `tf:${bvid}`);
    rec.transFans = fj;
    if (fj.code === 0 && fj.data) {
      const F = fj.data;
      const pf = F.play_trans_fan || {};
      row.newFans = num(pf, "total_new_attention_cnt");
      row.transFanRate = wf(pf, "total_play_trans_fan_rate");
      row.diagTrans = pf.tip || "";
    }

    // 3.7 同期对比（拿完播率等万分位指标）
    await gap();
    const cj = await getJSON(`//member.bilibili.com/x/web/data/archive_diagnose/compare?bvid=${bvid}&size=10`, `cmp:${bvid}`);
    rec.compare = cj;
    if (cj.code === 0 && cj.data) {
      const L = (cj.data.list || []).find((x) => x.bvid === bvid) || (cj.data.list || [])[0];
      if (L && L.stat) {
        const S2 = L.stat;
        row.finishRate = wf(S2, "full_play_ratio");
        row.crashRate = wf(S2, "crash_rate");
        row.avgPlayTime = has(S2, "avg_play_time") ? Number(S2.avg_play_time) : "";
        if (row.interactRate === "") row.interactRate = wf(S2, "interact_rate");
        if (row.transFanRate === "") row.transFanRate = wf(S2, "play_trans_fan_rate");
        // compare 的 stat 里也有 play，可作二次校验
        rec.comparePlay = num(S2, "play");
      }
    }

    // ============ 播放：与 L0 保持同一口径，不许 L1 把「不可得」写成 0 ============
    // L0 已经有一条明确判据（bili-self/l0_list.js）：
    //   play === 0 但 点赞+评论+投币+收藏+分享 > 0  → 物理上不成立 → 判「平台不返回」，
    //   播放留空、`播放不可得=是`、把原始 0 存进 `播放_缓存值`。
    //
    // 2026-12-07 全量跑完发现 L1 没跟上：同一批稿件在 L1 里写成了 `播放=0`。
    // 后果不是「难看」，是**下游会当真**：播放 0 → 点赞率/穿透倍数全是 0 或空、
    // 「零播放作品」的统计里多出两条、按播放排序时它们沉到底部看起来像废稿。
    // 两条数据在两个文件里说两句话，是最难查的那种错。
    //
    // 所以这里做三件事：
    //   ① 若 L0 已判 `播放不可得=是` → 沿用 L0 的结论，播放留空，另存缓存值
    //   ② 若 L0 没判但 L1 自己算出同样的矛盾（播放 0 而有互动）→ 也判不可得
    //   ③ 其余情况照实写（包括真的是 0 播放的新稿）
    if (row.view !== "" && Number(row.view) === 0) {
      const eng = n0(row.like) + n0(row.coin) + n0(row.fav) + n0(row.comment) + n0(row.share);
      const l0SaidMissing = w.l0Miss === "是";
      if (l0SaidMissing || eng > 0) {
        row.viewCache = w.l0Cache !== "" ? w.l0Cache : String(row.view);
        row.viewMissing = "是";
        row.view = "";
      }
    }

    row.ok = "是";
  } catch (e) {
    row.ok = "";
    row.err = String(e.message || e);
    fails.push({ bvid, err: row.err });
    console.log(`   [${i + 1}/${targets.length}] ${bvid} ✗ ${row.err}`);
  }

  rows.push(row);
  details.push(rec);
  if (row.ok) {
    console.log(`   [${i + 1}/${targets.length}] ${bvid} 播放 ${row.view} 赞 ${row.like} 涨粉 ${row.fan} 趋势 ${row.trendDays || 0}天/${row.hourPts || 0}点`);
  }

  // 节奏
  if (i < targets.length - 1) {
    if ((i + 1) % 10 === 0) { console.log(`   … 已 ${i + 1} 条，长歇`); await longPause(); }
    else await workGap();
  }
}

const cost = Math.round((Date.now() - t0) / 1000);

// ---------------- 4) 落盘 ----------------
// ============ 列设计：只放这一层真能拿到、且下游真会用的 ============
// 分析接口给的诊断文案（diagPlay/diagInteract/diagTrans）不进主表，
// 它们进明细 JSON——主表要能被 Excel 一眼看完，长中文句子会把行高撑爆。
const HEAD = [
  "bvid", "发布", "距今天数", "时长秒", "时长分", "cid",
  // 播放不可得 / 播放_缓存值 与 L0 同名同义 —— 两层对同一件事必须说同一句话
  "播放", "播放不可得", "播放_缓存值",
  "点赞", "投币", "收藏", "分享", "评论_含回复", "弹幕", "充电", "互动量",
  "涨粉", "取关", "转粉人数",
  "完播率%", "游客播放占比%", "粉丝播放占比%", "互动率%", "3秒跳出率%", "平均播放时长秒", "播放转粉率%",
  "端型_手机", "端型_PC", "端型_H5", "端型_OTT", "端型_TV", "端型_其他",
  "男", "女", "年龄1", "年龄2", "年龄3", "年龄4", "年龄5", "年龄6",
  "地域TOP3", "地域数",
  "趋势天数", "趋势已触顶", "趋势累加", "趋势与播放差%", "日级截止日", "日级末点滞后小时",
  "小时点数", "小时已触顶", "小时累加", "小时与播放差%", "小时级截止",
  "留存25s%", "留存50s%", "留存75s%",
  "受众标签", "粉丝标签", "活跃分区",
  "采集成功", "采集错误",
];
const lines = [HEAD.join(",")];
for (const r of rows) {
  lines.push([
    r.bvid, r.pub, r.age, r.dur, r.durMin, r.cid || "",
    r.view, r.viewMissing || "", r.viewCache || "",
    r.like, r.coin, r.fav, r.share, r.comment, r.dm, r.elec, r.inter,
    r.fan, r.unfan, r.newFans,
    r.finishRate, r.playViewerRate, r.playFanRate, r.interactRate, r.crashRate, r.avgPlayTime, r.transFanRate,
    r.mobile, r.pc, r.h5, r.ott, r.tv, r.others,
    r.male, r.female, r.age1, r.age2, r.age3, r.age4, r.age5, r.age6,
    r.areaTop, r.areaN,
    r.trendDays, r.trendCap, r.trendSum, r.trendDiff, r.trendLogDate, r.trendLagH,
    r.hourPts, r.hourCap, r.hourSum, r.hourDiff, r.hourLogAt,
    r.keepAt25, r.keepAt50, r.keepAt75,
    r.viewerTags, r.fanTags, r.activeTid,
    r.ok, r.err,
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
await fs.mkdir(`${SNAP}/明细`, { recursive: true });

async function atomicWrite(path, content) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, path);
}

// 明细：一条作品一个文件（原始接口返回，供溯源）
for (const rec of details) {
  await atomicWrite(`${SNAP}/明细/${rec.bvid}.json`, JSON.stringify(rec, null, 1));
}

// 覆盖守卫
let prevN = 0;
try {
  const old = await fs.readFile(`${OUT}/详情.csv`, "utf8");
  prevN = Math.max(0, old.replace(/^\ufeff/, "").trim().split(/\r?\n/).length - 1);
} catch (e) {}
const nOk = rows.filter((r) => r.ok === "是").length;
const guarded = nOk === 0 || (prevN >= 20 && nOk < prevN * 0.7);

if (guarded) {
  console.log(`\n⚠️ 守卫拦下：本次成功 ${nOk} 条 / 旧表 ${prevN} 条，不覆盖 详情.csv`);
  await atomicWrite(`${SNAP}/详情.csv`, csv);
  await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify({
    快照: snapId, 平台: "B站", 层: "L1",
    目标: targets.length, 成功: nOk, 失败: fails.length,
    被守卫拦下: true, 旧表条数: prevN, 失败明细: fails,
    说明: "成功率过低，未写入固定名；快照保留供排查",
  }, null, 1), "utf8");
  console.log(JSON.stringify({ ok: false, guarded: true, got: nOk, prev: prevN, 快照: snapId }, null, 1));
  await task.finish({ keep: [] }).catch(() => {});
  process.exit(2);
}

// ---------------- 5) 自检 ----------------
const problems = [];
const notes = [];
if (fails.length) problems.push(`${fails.length} 条失败：${fails.slice(0, 3).map((f) => f.bvid).join(",")}${fails.length > 3 ? "…" : ""}`);

const nTrend = rows.filter((r) => r.trendDays !== "").length;
const nCap = rows.filter((r) => r.trendCap === "是").length;
const nHour = rows.filter((r) => r.hourPts !== "").length;
const nKeep = rows.filter((r) => r.keepAt50 !== "").length;
const nArea = rows.filter((r) => r.areaTop !== "").length;
const nNoCid = rows.filter((r) => !r.cid).length;

// ============ 画像/趋势为空，要区分「采集失败」和「本来就没有」============
// 实测踩到：一条 12-05 审核通过、12-07 还没发出去的稿件（稿件管理状态 -40），
// 播放 0、overview 里 viewer_area/gender/viewer_age 全空、trend 一个点都没有。
// 这不是解析错，是「还没发布，平台没有数据」。
// 所以判据要带上「已发布且有播放」——否则每天都会因为排期中的稿件报假警。
const pubNow = (r) => r.ok === "是" && r.pub && r.age !== "" && Number(r.age) >= 0;
// ============ 「没有数据」现在有两种形态 ============
//  ① 播放真的是 0（新稿/排期中）        → view === "0"
//  ② 播放平台不返回（播放不可得，已留空）→ view === "" 且 viewMissing === "是"
// 第②种是这轮补上的口径：它们在 L0 里就是 `播放不可得=是`，
// 如果这里只认第①种，这 2 条会因为「已发布 + 有播放」的判据被算进 shouldHave，
// 然后因为画像空而报假警。判据要跟着口径一起改。
const noData = (r) => (r.view !== "" && Number(r.view) === 0) || (r.view === "" && r.viewMissing === "是");
const shouldHave = rows.filter((r) => pubNow(r) && !noData(r));

const missArea = shouldHave.filter((r) => r.areaTop === "");
const missGender = shouldHave.filter((r) => r.male === "" && r.female === "");
const missTrend = shouldHave.filter((r) => r.trendDays === "");
if (missArea.length) problems.push(`${missArea.length} 条已发布有播放但没地域画像：${missArea.slice(0, 3).map((r) => r.bvid).join(",")}`);
if (missGender.length) problems.push(`${missGender.length} 条已发布有播放但没性别画像`);
if (missTrend.length) problems.push(`${missTrend.length} 条已发布有播放但没播放趋势`);

const nZero = rows.filter((r) => r.ok === "是" && noData(r)).length;
const nViewMiss = rows.filter((r) => r.viewMissing === "是").length;
if (nZero) notes.push(`${nZero} 条播放为 0 或不可得（未发布/刚发布/平台不返回），画像与趋势本来就空`);
if (nViewMiss) notes.push(`${nViewMiss} 条播放不可得（播放=0 但有互动，已留空不写 0；缓存值见「播放_缓存值」列）`);
if (nNoCid) notes.push(`${nNoCid} 条没有 cid（付费分集，取不到留存曲线）`);

// ============ 趋势两条判据（与抖音同一套，只保留确定性高的）============
// ① 累加 > 播放 → 取错序列（如把多个窗口拼在一起），必须查
// ② 未触顶 且 日级末点滞后 > 48 小时 → 日级接口没刷新
//
// **不对「累加 < 播放」设阈值报警。** 缺口由两段叠加：
//   ① 日级 T+1：日级数据只到昨天，今天的播放还没汇总（新作品可达 −45%）
//   ② 30 天窗口：发布 30 天后的长尾不在趋势里（老作品可达 −47%）
// 两段都随作品年龄连续变化，没有任何阈值能把「正常缺口」和「漏数据」分开。
for (const r of rows) {
  if (!r.ok) continue;
  if (r.trendSum !== "" && r.view !== "" && Number(r.trendSum) > Number(r.view)) {
    problems.push(`${r.bvid} 趋势累加 ${r.trendSum} > 播放 ${r.view}（取错序列）`);
  }
  if (r.hourSum !== "" && r.view !== "" && Number(r.hourSum) > Number(r.view)) {
    problems.push(`${r.bvid} 小时累加 ${r.hourSum} > 播放 ${r.view}`);
  }
  if (r.trendCap === "否" && r.trendLagH !== "" && Number(r.trendLagH) > 48) {
    problems.push(`${r.bvid} 未触顶但日级末点滞后 ${r.trendLagH}h（日级接口没刷新）`);
  }
}

// 缺口分布只做「说明」，不做「报警」
const dArr = rows.filter((r) => r.trendDiff !== "").map((r) => Number(r.trendDiff));
const hArr = rows.filter((r) => r.hourDiff !== "").map((r) => Number(r.hourDiff));
const rng = (a) => a.length ? `${Math.min(...a).toFixed(2)}% ~ ${Math.max(...a).toFixed(2)}%` : "-";
if (dArr.length) notes.push(`日级趋势与播放差 ${rng(dArr)}（含 T+1 延迟，正常）`);
if (hArr.length) notes.push(`小时级趋势与播放差 ${rng(hArr)}（含未汇总的最近几小时，正常）`);

const cov = (k, label) => ({ [label]: rows.filter((r) => r[k] !== "" && r[k] !== null && r[k] !== undefined).length });
const coverage = Object.assign({},
  cov("view", "播放"), cov("like", "点赞"), cov("coin", "投币"), cov("fav", "收藏"),
  cov("comment", "评论_含回复"), cov("dm", "弹幕"), cov("fan", "涨粉"),
  cov("finishRate", "完播率%"), cov("playViewerRate", "游客播放占比%"),
  cov("interactRate", "互动率%"), cov("areaTop", "地域"), cov("trendDays", "趋势日级"),
  cov("hourPts", "趋势小时级"), cov("keepAt50", "留存50s"),
);

const stateObj = {
  平台: "B站", 层: "L1", 采集日: dayStr, 快照: snapId,
  采集时刻: new Date().toISOString(),
  参数: params,
  目标条数: targets.length, 成功条数: nOk, 失败条数: fails.length,
  耗时秒: cost,
  有播放趋势: nTrend, 趋势已触顶: nCap, 有小时级: nHour,
  有留存曲线: nKeep, 有地域: nArea, 无cid: nNoCid, 播放不可得: nViewMiss,
  日级差区间: rng(dArr), 小时级差区间: rng(hArr),
  各列可取条数: coverage,
  失败明细: fails,
  警告: problems, 备注: notes,
  数据源: `快照/${snapId}/详情.csv`,
};
const stateJson = JSON.stringify(stateObj, null, 1);

await atomicWrite(`${OUT}/详情.csv`, csv);
await atomicWrite(`${SNAP}/详情.csv`, csv);
await atomicWrite(`${OUT}/采集状态.json`, stateJson);
await atomicWrite(`${SNAP}/采集状态.json`, stateJson);

console.log("\n=== L1 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  目标: targets.length, 成功: nOk, 失败: fails.length,
  耗时: `${Math.floor(cost / 60)} 分 ${cost % 60} 秒`,
  趋势: `${nTrend} 条有 · ${nCap} 条触顶`,
  小时级: nHour, 留存: nKeep, 地域: nArea,
  播放不可得: nViewMiss,
  日级差: rng(dArr), 小时级差: rng(hArr),
  警告: problems, 备注: notes,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
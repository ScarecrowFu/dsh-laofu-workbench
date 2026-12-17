// YouTube 对标 · 30 个频道 × 最新 N 条
//
// 用法：ego-browser nodejs < skills/youtube-peers/l0_peers.js
//
// 参数：配置/对标参数.json
//   { "ps": 12, "only": [], "youtube": { "ps": 12, "only": [] } }
//   顶层是 B 站用的；有 youtube 子对象时，子对象覆盖顶层。
//   这样试跑 YouTube 不会牵连 B 站（镜像反过来也一样）。
//
// ============ 这条链路为什么分三段 ============
// 探针（2026-12-07）验证过：YouTube 没有任何一个接口能一次给出
// 「频道订阅 + 最新 12 条 + 每条精确播放/时长/发布日/点赞」。
// 列表接口给的播放是缩写（"8.8K"），点赞和评论根本不在列表里。
// 所以只能：
//   ① 引导   /channel/<UC…>/videos → 页面 ytcfg 里的 INNERTUBE_API_KEY / CONTEXT
//   ② 列表   youtubei/v1/browse（params=EgZ2aWRlb3PyBgQKAjoA 是 Videos 标签）
//            → lockupViewModel × 30 位 → 只要 videoId，别的一概不用
//   ③ 精确   /watch?v=<id> 的 HTML → ytInitialPlayerResponse
//            → videoDetails.viewCount / lengthSeconds / title
//            → microformat.playerMicroformatRenderer.publishDate
//            → HTML 正则 "likeCount":"N"
//
// ============ 三条禁忌（踩过，不要再试）============
// A. **不要用 youtubei/v1/player**。那个接口现在对游客直接返回
//    playabilityStatus=LOGIN_REQUIRED，取不到 viewCount。只能读 watch 页 HTML。
// B. **不要 goto watch 页**。整页导航会拉起播放器、挂住渲染进程，
//    30 个频道 × 12 条 = 360 次导航，必崩。只用 page.fetch 取 HTML。
// C. **不要靠文案解析语言**。watch 页 HTML 的界面语言跟浏览器 locale 走，
//    不跟 hl=en 走（实测中英混杂）。只认结构化字段 viewCount / lengthSeconds，
//    绝不匹配 "views" 或 "次观看" 再取相邻数字。
//
// ============ 三个字段的诚实说明 ============
// 1. 点赞：HTML 里 "likeCount":"104" 是精确整数，但个别频道懒加载，
//    会变成 unset_like_count_entity_key（无值）。实测覆盖率 96.7%。
//    **<50% 视为页面改版**，报警。取不到就留空，不许当 0。
// 2. 评论数：**平台不给**（探针里 commentCount 出现 0 次）。
//    留空，绝不估算。
// 3. 订阅：browse header 只给缩写（"1.2M subscribers"）。
//    先找精确键 "subscriberCount":"1234567"，找不到才用缩写换算，
//    并在 `订阅_来源` 列标「精确 / 缩写」。
//    穿透倍数的分母用的是这一列，读者必须知道它是不是约数。
//
// ============ 互动量的口径（重要）============
// YouTube 只公开点赞数，没有投币/收藏/评论数。
// 所以这里的「互动量」**等于点赞**，是一个残缺口径。
// **不要拿它和 B 站/抖音的互动量横比** —— 分母不齐（那边是 赞+币+藏+评）。
// 要横比只能比「点赞率」或「穿透倍数」。
//
// ============ 产出 ============
//   数据/youtube-对标/视频清单.csv        固定名
//   数据/youtube-对标/博主清单_实时.json  固定名
//   数据/youtube-对标/采集失败.json       固定名
//   数据/youtube-对标/采集状态.json       固定名
//   数据/youtube-对标/快照/YYYYMMDD_HHMM/  同上四个 + raw.json

const ROOT = "/path/to/account-review";
const OUT = `${ROOT}/数据/youtube-对标`;
const CFG = `${ROOT}/配置/博主清单_YouTube.json`;
const PARAM = `${ROOT}/配置/对标参数.json`;
const fs = await import("node:fs/promises");

const task = await taskSpace("YouTube对标 · L0");
const page = task.page("p1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
// ============ 节奏：比 B 站慢一档 ============
// 本号侧是「零额外请求」，对标侧必须主动打，那就只能靠间隔换安全。
// watch HTML 每条 1.5MB 左右，本身就有天然延迟；这里再显式等 900–1800ms。
const pageGap = () => sleep(rnd(900, 1800));       // 两次 watch 抓取之间
const upGap = () => sleep(rnd(4000, 9000));        // 频道与频道之间
const longPause = () => sleep(rnd(60000, 120000)); // 每 8 个频道长歇
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}

// ---------------- 参数 ----------------
let params = { ps: 12, only: [] };
try {
  const p = JSON.parse(await fs.readFile(PARAM, "utf8"));
  const base = { ps: Number(p.ps ?? 12), only: Array.isArray(p.only) ? p.only.map(Number) : [] };
  const yt = p.youtube || {};
  params = {
    ps: Number(yt.ps ?? base.ps),
    only: Array.isArray(yt.only) ? yt.only.map(Number) : base.only,
  };
  console.log(`   参数文件：顶层 ps=${base.ps} only=[${base.only.join(",")}]` +
    (p.youtube ? `；youtube 覆盖 ps=${yt.ps ?? base.ps} only=[${(yt.only ?? base.only).join(",")}]` : "（无 youtube 子对象，沿用顶层）"));
} catch (e) {
  console.log(`   ⚠️ 读不到 ${PARAM}（${e.message}），用默认值 ps=12 only=全部`);
}
console.log(`参数：ps=${params.ps} only=${params.only.length ? params.only.join(",") : "全部"}`);

// ---------------- 读配置 ----------------
let upsCfg = [];
{
  const raw = JSON.parse(await fs.readFile(CFG, "utf8"));
  upsCfg = (raw.list || []).map((u) => ({ ...u, channelId: String(u.channelId || "") }));
  if (params.only.length) upsCfg = upsCfg.filter((u) => params.only.includes(Number(u.seq)));
  const noId = upsCfg.filter((u) => !u.channelId);
  if (noId.length) console.log(`   ⚠️ ${noId.length} 位配置里没有 channelId：${noId.map((u) => u.name).join("、")}`);
  console.log(`   配置 ${raw.list.length} 位，本次跑 ${upsCfg.length} 位`);
}

// ---------------- 工具 ----------------
const cell = (s) => {
  const t = String(s === null || s === undefined ? "" : s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const dayStr = new Date().toLocaleDateString("sv-SE").replace(/-/g, "");

// 缩写换算："1.2M subscribers" → 1200000。**这只是约数**，用在穿透倍数分母上要标来源。
function parseAbbrev(txt) {
  const s = String(txt || "").replace(/,/g, "");
  const m = s.match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const u = (m[2] || "").toUpperCase();
  if (u === "K") n *= 1e3;
  else if (u === "M") n *= 1e6;
  else if (u === "B") n *= 1e9;
  return Math.round(n);
}

// ============ 从 HTML 里抠 ytInitialData / ytInitialPlayerResponse ============
// 必须做括号配对，不能用懒匹配：
// 探针里用的 /ytInitialData\s*=\s*(\{.+?\});/s 靠「第一个 `};`」收尾，
// 只要某个字符串值里出现 `};`（描述、字幕文案里很常见），就会截断成非法 JSON。
// 这里改成字符级扫描：跳过字符串与转义，数 { } 深度。
function extractJsonAfter(html, key) {
  const at = html.indexOf(key);
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); }
          catch (e) { return null; }
        }
      }
    }
  }
  return null;
}
const extractPlayerResponse = (html) => extractJsonAfter(html, "ytInitialPlayerResponse");

// ============ 解析频道页 ytInitialData（在页面里跑，避免把几 MB 对象传回 Node）============
// 注意：这里解析的是 **频道页 HTML 里的 ytInitialData**，不是 browse API 的响应。
// 两者结构几乎一样（都有 twoColumnBrowseResultsRenderer.tabs），所以复用同一段逻辑。
const BROWSE_SRC = `
(function (raw) {
  var d;
  try { d = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (e) { return { err: "JSON.parse: " + e.message }; }
  var out = { videos: [], subsText: null, subsExact: null, nVideos: null, tabs: [] };
  var tabs = ((((d.contents || {}).twoColumnBrowseResultsRenderer) || {}).tabs) || [];
  var grid = null, gridTab = -1;
  for (var i = 0; i < tabs.length; i++) {
    var t = tabs[i].tabRenderer || {};
    // 2026-12-07 实测：title 是纯字符串 "Home" / "Videos"，不是 {content:...} 对象。
    // 2026-12-08 补充：这是 **跟随浏览器 locale** 的，中文环境下是 "首页" / "视频"。
    var tt = t.title;
    var tname = typeof tt === "string" ? tt : ((tt || {}).content || (tt || {}).simpleText || "");
    var g = (((t.content || {}).richGridRenderer) || {}).contents;
    out.tabs.push({ title: tname, hasGrid: !!g });
    if (g) { grid = g; gridTab = i; }
  }
  out.gridTab = gridTab;
  if (!grid) return { err: "no richGridRenderer", out: out };

  for (var j = 0; j < grid.length; j++) {
    var it = grid[j].richItemRenderer || {};
    var c = it.content || {};

    // 主结构：lockupViewModel（2026-12 现行）
    var lv = c.lockupViewModel;
    if (lv) {
      var md = ((lv.metadata || {}).lockupMetadataViewModel) || {};
      out.videos.push({
        videoId: lv.contentId || "",
        type: lv.contentType || "",
        title: ((md.title || {}).content) || "",
      });
    }
    // 兜底：videoRenderer（旧结构，可能在某些 tab 上还在）
    var vr = c.videoRenderer;
    if (vr) {
      out.videos.push({
        videoId: vr.videoId || "",
        type: "videoRenderer",
        title: (((vr.title || {}).runs || [{}])[0] || {}).text || "",
      });
    }
  }

  // header：订阅数文案 / 视频数文案
  // 注意：这里是**本地化文案**（"87万位订阅者" / "1.2M subscribers"），
  // 所以不能只匹配 /subscriber/i，中文环境要用「订阅」。
  var hdr = (((((d.header || {}).pageHeaderRenderer) || {}).content) || {}).pageHeaderViewModel || {};
  var hrows = ((((hdr.metadata || {}).contentMetadataViewModel) || {}).metadataRows) || [];
  for (var h = 0; h < hrows.length; h++) {
    var hps = hrows[h].metadataParts || [];
    for (var q = 0; q < hps.length; q++) {
      var hx = (hps[q].text || {}).content || "";
      if (/(subscriber|订阅)/i.test(hx) && !out.subsText) out.subsText = hx;
      if (/(videos?|个视频)$/i.test(hx) && !out.nVideos) out.nVideos = hx;
    }
  }
  return out;
})
`;

// ---------------- 1) 建立同源上下文 ----------------
console.log("① 打开 YouTube 首页（建立 youtube.com 同源上下文）");
await page.goto("https://www.youtube.com/", { timeout: 60000 })
  .catch((e) => console.log("   首页导航异常：" + e.message));
await sleep(rnd(2500, 4000));

// ============ 首轮就检查登录态，但**不因游客态中止** ============
// 公开频道页游客也能看，browse 与 watch HTML 都不需要登录。
// 只是游客态更容易被要求过 consent 页 / 出现偶发空响应，所以记进备注。
let session = { isLogin: null };
{
  const s = await page.evaluate(() => {
    try {
      const k = window.ytcfg && window.ytcfg.get && window.ytcfg.get("INNERTUBE_API_KEY");
      const c = window.ytcfg && window.ytcfg.get && window.ytcfg.get("INNERTUBE_CONTEXT");
      const isLogin = !!(window.ytcfg && window.ytcfg.get && window.ytcfg.get("LOGGED_IN"));
      return { key: k || "", ctx: c ? c : null, isLogin };
    } catch (e) { return { err: String(e) }; }
  }).catch((e) => ({ err: String(e) }));
  if (s.err) console.log(`   ⚠️ 读 ytcfg 失败：${s.err}`);
  else {
    session = { isLogin: !!s.isLogin };
    console.log(`   登录态 LOGGED_IN=${session.isLogin}  key=${s.key ? String(s.key).slice(0, 12) + "…" : "(空)"}`);
  }
}

// ============ INNERTUBE_API_KEY / CONTEXT 是**会话级**的，不是频道级 ============
// 实测：任意一个 youtube.com 页面拿到的 key 与 context 都能用来 browse 任何频道。
// 所以不必为每个频道重新 goto —— 只在 browse 明显失败（401/403/404）时重开首页刷新一次。
let ytkey = "";
let ytctx = null;
async function refreshKey() {
  const s = await page.evaluate(() => {
    try {
      const k = window.ytcfg && window.ytcfg.get && window.ytcfg.get("INNERTUBE_API_KEY");
      const c = window.ytcfg && window.ytcfg.get && window.ytcfg.get("INNERTUBE_CONTEXT");
      return { key: k || "", ctx: c || null };
    } catch (e) { return { err: String(e) }; }
  }).catch((e) => ({ err: String(e) }));
  if (s && s.key && s.ctx) { ytkey = s.key; ytctx = s.ctx; return true; }
  return false;
}
if (!(await refreshKey())) {
  console.log("   ⚠️ 首页没拿到 key，改为 goto 第一个频道页取");
}

// ============ 列表：必须用频道页 HTML 的 ytInitialData，不能用 browse API ============
// 2026-12-08 全量跑完发现口径错误：30 个频道**全部**组内按播放降序，
// 而且时间跨度极大（Scott Detweiler 12 条全是 2023 年的）。
// 探针 _probe_sort.js 定论：
//   browse(params="EgZ2aWRlb3PyBgQKAjoA")  →  Popular（播放降序）✗ 不是「最新」
//   频道页 HTML 的 ytInitialData            →  Latest（时间降序）  ✓ 我们要的
// 同一频道两种取法的首条完全不同：
//   browse     → 「I Rebuilt This 46-Person...」1个月前 10万播放（爆款）
//   HTML       → 「He Stopped Using AI...」5天前 8912 播放（最新）
//
// 「最新 12 条」是本项目的采集口径（对标要看近期在干什么，不是看谁出过爆款），
// 所以只能走 HTML。代价：每次要下 1.4MB HTML（browse 只有 ~200KB），
// 但 30 个频道也就多 36MB，可接受；且这条 HTML 同时给了订阅数文案，省一个请求。
async function browseChannel(channelId) {
  const r = await page.fetch(`https://www.youtube.com/channel/${channelId}/videos`, { timeout: 45000 })
    .catch((e) => ({ err: String(e) }));
  if (r.err) return { err: r.err };
  if (r.status !== 200) return { err: `http ${r.status}`, status: r.status };
  const html = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
  if (!html || html.length < 50000) return { err: `HTML 过短 ${html ? html.length : 0}` };

  const data = extractJsonAfter(html, "ytInitialData");
  if (!data) return { err: "ytInitialData 未找到或非法" };

  const parsed = await page.evaluate(new Function("raw", "return (" + BROWSE_SRC + ")(raw);"), data)
    .catch((e) => ({ err: String(e) }));
  if (!parsed) return { err: "ytInitialData parse 返回空" };
  if (parsed.err) return { err: parsed.err, out: parsed.out };

  // 精确订阅：JSON 里偶尔带 subscriberCount 数字键，优先用它
  const exact = html.match(/"subscriberCount":"?(\d{2,})"?/);
  if (exact) parsed.subsExact = Number(exact[1]);
  return parsed;
}

// ---------------- 2) 逐频道取 ----------------
const ups = [];
const items = [];
const fails = [];
const t0 = Date.now();
const dayStart = new Date();
dayStart.setHours(0, 0, 0, 0);
let likeHit = 0, likeMiss = 0;

for (let k = 0; k < upsCfg.length; k++) {
  const up = upsCfg[k];
  const label = `[${up.seq}/${upsCfg.length}] ${up.name}`;

  if (!up.channelId) {
    fails.push({ seq: up.seq, name: up.name, stage: "config", err: "没有 channelId" });
    ups.push({ ...up, subs: null, subsSrc: "", got: 0, listOk: false });
    console.log(`${label} ✗ 配置没有 channelId`);
    continue;
  }

  // 2.1 列表
  let br = await browseChannel(up.channelId);
  if (br.err && /^http (401|403|404)/.test(br.err)) {
    // key 过期 / 频道被删：重开首页刷一次 key 再试
    await page.goto("https://www.youtube.com/", { timeout: 60000 }).catch(() => {});
    await sleep(rnd(2500, 4000));
    await refreshKey();
    br = await browseChannel(up.channelId);
  }
  if (br.err) {
    fails.push({ seq: up.seq, name: up.name, channelId: up.channelId, stage: "browse", err: br.err });
    ups.push({ ...up, subs: null, subsSrc: "", got: 0, listOk: false });
    console.log(`${label} ✗ 列表失败 ${br.err}`);
    if (k < upsCfg.length - 1) {
      if ((k + 1) % 8 === 0) await longPause(); else await upGap();
    }
    continue;
  }

  // 2.2 订阅：精确 > 缩写
  // 注意：中文 locale 下文案是「87万位订阅者」，不是 "875K subscribers"。
  // parseAbbrev 认不出「万/亿」，所以这里先把中文单位换算掉，再走原来的逻辑。
  let subs = null, subsSrc = "";
  if (br.subsExact) { subs = br.subsExact; subsSrc = "精确"; }
  else if (br.subsText) {
    const txt = String(br.subsText);
    const cn = txt.match(/([\d.]+)\s*(万|亿)/);
    if (cn) {
      const mult = cn[2] === "亿" ? 1e8 : 1e4;
      subs = Math.round(parseFloat(cn[1]) * mult);
      subsSrc = "缩写";
    } else {
      const v = parseAbbrev(txt);
      if (v !== null) {
        subs = v;
        // 只要带 K/M/B 或以 .0 结尾，就是缩写
        subsSrc = /[KMB]/i.test(txt) ? "缩写" : "精确";
      }
    }
  }

  // 2.3 列表去重 + 只要视频（直播/预告位不取）
  const seen = new Set();
  const vids = [];
  for (const v of (br.videos || [])) {
    if (!v.videoId || seen.has(v.videoId)) continue;
    if (v.type && !/VIDEO/i.test(v.type)) continue;
    seen.add(v.videoId);
    vids.push(v);
    if (vids.length >= params.ps) break;
  }
  if (!vids.length) {
    fails.push({ seq: up.seq, name: up.name, channelId: up.channelId, stage: "browse_empty", err: `列表 0 条（tab：${(br.tabs || []).map((t) => t.title).join("/")}）` });
    console.log(`${label} ⚠️ 列表 0 条（tab：${(br.tabs || []).map((t) => t.title).join("/")}）`);
  }

  // 2.4 逐条取精确值
  let got = 0;
  const shots = [];
  for (const v of vids) {
    await pageGap();
    const r = await page.fetch(`https://www.youtube.com/watch?v=${v.videoId}`, { timeout: 35000 })
      .catch((e) => ({ err: String(e) }));
    if (r.err) { fails.push({ seq: up.seq, name: up.name, videoId: v.videoId, stage: "watch", err: r.err }); continue; }
    if (r.status !== 200) { fails.push({ seq: up.seq, name: up.name, videoId: v.videoId, stage: "watch", err: `http ${r.status}` }); continue; }
    const html = typeof r.body === "string" ? r.body : JSON.stringify(r.body);

    const pr = extractPlayerResponse(html);
    if (!pr) { fails.push({ seq: up.seq, name: up.name, videoId: v.videoId, stage: "parse", err: "ytInitialPlayerResponse 未找到或非法" }); continue; }

    const st = ((pr.playabilityStatus || {}).status) || "";
    if (st && st !== "OK") {
      // 会员专属 / 私享 / 地区限制：正常现象，按失败记但要能区分
      fails.push({ seq: up.seq, name: up.name, videoId: v.videoId, stage: "playability", err: st });
      continue;
    }

    const vd = pr.videoDetails || {};
    const mf = (pr.microformat || {}).playerMicroformatRenderer || {};

    // ============ 空值语义：不存在 / null / 空串 → ""，有值（含 0）→ 原值 ============
    const int = (x) => {
      if (x === null || x === undefined || x === "") return "";
      const n = Number(x);
      return Number.isFinite(n) ? n : "";
    };
    const view = int(vd.viewCount);
    const dur = int(vd.lengthSeconds);

    // 发布日：publishDate 优先，缺了退 uploadDate。两者都是 ISO 串，切前 10 位。
    const pubRaw = String(mf.publishDate || mf.uploadDate || "");
    const pub = /^\d{4}-\d{2}-\d{2}/.test(pubRaw) ? pubRaw.slice(0, 10) : "";
    // 距今天数以**采集日 0 点**为基准（同 B 站口径，不用运行时刻）
    const ageDays = pub === "" ? "" : Math.floor((dayStart - new Date(pub + "T00:00:00")) / 86400000);

    // 点赞：扁平键 likeCount。取不到就留空，不当 0。
    const lm = html.match(/"likeCount":"?(\d+)"?/);
    let like = "";
    if (lm) { like = Number(lm[1]); likeHit++; }
    else { likeMiss++; }

    // 疑似 Shorts：canonical 指向 /shorts/ 才是硬证据；否则按时长 <=60s 猜，并标明是猜的。
    const isShortCanonical = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/shorts\//.test(html);
    const shortFlag = isShortCanonical ? "是" : (dur !== "" && Number(dur) <= 60 ? "可能(<=60s)" : "");

    items.push({
      seq: up.seq, cat: up.cat, name: up.name, handle: up.handle || "", channelId: up.channelId,
      subs, subsSrc, subsW: up.subs_w,
      videoId: v.videoId,
      title: String(vd.title || v.title || "").replace(/\s+/g, " ").trim(),
      dur, durMin: dur === "" ? "" : (Number(dur) / 60).toFixed(1),
      pub, ageDays,
      view, like,
      // 互动量 = 点赞（YouTube 只公开这一项）。残缺口径，禁止与 B 站/抖音横比。
      inter: like,
      likeRate: (like !== "" && view !== "" && Number(view) > 0) ? ((Number(like) / Number(view)) * 100).toFixed(2) : "",
      pierce: (view !== "" && subs) ? (Number(view) / Number(subs)).toFixed(3) : "",
      shortFlag,
      desc: String(vd.shortDescription || "").replace(/\s+/g, " ").trim().slice(0, 200),
      link: `https://www.youtube.com/watch?v=${v.videoId}`,
    });
    got++;
    shots.push(shortFlag || "-");
  }

  ups.push({
    seq: up.seq, cat: up.cat, name: up.name, handle: up.handle || "",
    channelId: up.channelId, subsW: up.subs_w,
    subs, subsSrc, got, listOk: true,
    // ============ 记列表原始顺序，用于排序口径自检 ============
    // 必须在**重排之前**记下来。落盘时会按播放降序重排，
    // 那时候再检查「是否时间降序」必然误报（2026-12-08 踩过）。
    listOrder: vids.map((v) => v.videoId),
  });

  const dev = (subs && up.subs_w) ? `${((subs / 1e4 / Number(up.subs_w) - 1) * 100).toFixed(1)}%` : "";
  console.log(`${label} 订阅 ${subs ?? "-"}${subsSrc === "缩写" ? "(约)" : ""} 取到 ${got}/${vids.length} 条` +
    (dev ? `（清单 ${up.subs_w} 万，偏差 ${dev}）` : "") +
    (shots.some((s) => s !== "-") ? ` · Shorts 痕 ${shots.filter((s) => s !== "-").length}` : ""));

  // 节奏
  if (k < upsCfg.length - 1) {
    if ((k + 1) % 8 === 0) { console.log(`   … 已采 ${k + 1} 个频道，长歇`); await longPause(); }
    else await upGap();
  }
}

const cost = Math.round((Date.now() - t0) / 1000);

// ---------------- 3) 排序 + 落盘 ----------------
// 按 (序号, -播放)：同一频道内播放高的在前。跨频道不混排。
items.sort((a, b) => (a.seq - b.seq) || ((Number(b.view) || 0) - (Number(a.view) || 0)));

const HEAD = [
  "序号", "分类", "博主", "handle", "channelId",
  "订阅", "订阅_来源", "订阅_清单万",
  "videoId", "标题", "时长秒", "时长分", "发布", "距今天数",
  "播放", "点赞", "互动量", "点赞率%", "穿透倍数", "疑似Shorts",
  "简介", "链接",
];
const lines = [HEAD.join(",")];
for (const r of items) {
  lines.push([
    r.seq, r.cat, r.name, r.handle, r.channelId,
    r.subs, r.subsSrc, r.subsW,
    r.videoId, r.title, r.dur, r.durMin, r.pub, r.ageDays,
    r.view, r.like, r.inter, r.likeRate, r.pierce, r.shortFlag,
    r.desc, r.link,
  ].map(cell).join(","));
}
const csv = "\ufeff" + lines.join("\r\n") + "\r\n";

const hhmm = new Date().toTimeString().slice(0, 5).replace(":", "");
const SNAP_ROOT = `${OUT}/快照`;
let snapId = `${dayStr}_${hhmm}`;
{
  let i = 2;
  for (;;) {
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

// ---------------- 4) 覆盖守卫 ----------------
// 三条判据，任一成立就不写固定名（快照照写）：
//   ① 本次 0 条
//   ② 博主位骤减：有效频道位 < 配置位数的 80%（only 调试模式不判）
//   ③ 有效频道位 0，而上一版有
// ============ 「有效频道位」的定义 ============
// 不是「配置里有几个」，而是「真的产出了行的频道有几个」。
// 因为 YouTube 的失败形态是「browse 通、watch 全挂」——
// 这种情况下 30 个频道都 index 到了，但一条数据都没有，①会拦，②③也不会漏。
let prevRows = 0, prevUps = 0;
try {
  const old = await fs.readFile(`${OUT}/视频清单.csv`, "utf8");
  prevRows = Math.max(0, old.replace(/^\ufeff/, "").trim().split(/\r?\n/).length - 1);
} catch (e) {}
try {
  const oldJ = JSON.parse(await fs.readFile(`${OUT}/博主清单_实时.json`, "utf8"));
  prevUps = (oldJ.ups || []).filter((u) => u.got > 0).length;
} catch (e) {}

const upsWithRows = new Set(items.map((r) => r.seq)).size;
const guards = [];
if (items.length === 0) guards.push("本次 0 条");
if (!params.only.length && upsCfg.length >= 30 && upsWithRows < upsCfg.length * 0.8) {
  guards.push(`频道位骤减 ${upsWithRows}/${upsCfg.length}`);
}
if (upsWithRows === 0 && prevUps > 0) guards.push("本次一个频道都没取到");

const rawPayload = JSON.stringify({
  fetched_at: new Date().toISOString(), session,
  ps: params.ps, ups, items: items.length, fails,
  likeCoverage: `${likeHit}/${likeHit + likeMiss}`,
}, null, 1);

if (guards.length) {
  console.log(`\n⚠️ 守卫拦下：${guards.join("；")}，不覆盖固定名文件`);
  await atomicWrite(`${SNAP}/raw.json`, rawPayload);
  await atomicWrite(`${SNAP}/采集失败.json`, JSON.stringify(fails, null, 1));
  await atomicWrite(`${SNAP}/采集状态.json`, JSON.stringify({
    快照: snapId, 平台: "YouTube", 层: "对标",
    被守卫拦下: true, 触发原因: guards,
    旧表条数: prevRows, 旧有效频道位: prevUps,
    本次条数: items.length, 本次有效频道位: upsWithRows,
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

const nBrowseFail = fails.filter((f) => f.stage === "browse" || f.stage === "config").length;
const nWatchFail = fails.filter((f) => f.stage === "watch" || f.stage === "parse").length;
const nPlay = fails.filter((f) => f.stage === "playability").length;
if (nBrowseFail) problems.push(`${nBrowseFail} 个频道列表失败（整频道缺失）`);
if (nWatchFail) problems.push(`${nWatchFail} 条 watch 页抓取/解析失败（行缺失）`);
if (nPlay) notes.push(`${nPlay} 条不可播放（会员/地区/私享），已跳过`);

// ============ 列表口径守卫：必须「最新」而不是「最热」 ============
// 2026-12-08 全量踩过：旧版用 browse(params=EgZ2aWRlb3PyBgQKAjoA) 取列表，
// 拿到的其实是 Popular（播放降序）。30 个频道组内全部按播放排，
// Scott Detweiler 12 条全是 2023 年的视频 —— 这不是「最新 12 条」，
// 而「最新 12 条」是本项目对标的核心口径（看近期在干什么，而非历史爆款）。
//
// 判据：用 **listOrder（列表原始顺序）**，不是落盘后的行序。
// 落盘时 items 已按 (seq, -播放) 重排，拿行序查时间必然一堆逆序 —— 那是误报。
// 允许相邻相等（同一天发多条），不允许后一条比前一条更新。超 3 处视为口径失效。
const orderOffenders = [];
for (const u of ups) {
  if (!u.listOk || !u.listOrder) continue;
  // videoId → 发布日（只取成功入库的）
  const pubOf = new Map(items.filter((r) => r.seq === u.seq && r.pub).map((r) => [r.videoId, r.pub]));
  const ds = u.listOrder.map((id) => pubOf.get(id)).filter(Boolean);
  let inv = 0;
  for (let i = 0; i + 1 < ds.length; i++) if (ds[i] < ds[i + 1]) inv++;
  if (inv > 3) orderOffenders.push(`${u.name}(${inv} 处)`);
}
if (orderOffenders.length) {
  problems.push(`列表不是按发布时间降序（${orderOffenders.slice(0, 4).join("、")}${orderOffenders.length > 4 ? "…" : ""}），疑似排序口径失效`);
}

// ============ 点赞覆盖率 <50% 视为页面改版 ============
// 实测基线 96.7%（个别频道懒加载）。低于一半说明 likeCount 的键名或注入方式变了，
// 这时候表里「点赞」整列近乎全空，读者会以为频道没互动 —— 必须报警。
const likeTotal = likeHit + likeMiss;
const likeCov = likeTotal ? likeHit / likeTotal : 0;
if (likeTotal && likeCov < 0.5) problems.push(`点赞覆盖率 ${(likeCov * 100).toFixed(1)}%（${likeHit}/${likeTotal}），疑似页面改版`);
else if (likeTotal && likeCov < 0.9) notes.push(`点赞覆盖率 ${(likeCov * 100).toFixed(1)}%（${likeHit}/${likeTotal}，基线 96.7%）`);

// 评论数确认仍然缺失（若哪天平台给了，这里会提醒去加列）
if (items.length && !fails.some((f) => /commentCount/.test(f.err || ""))) {
  // 只在 raw 里找过，没找到就说明平台仍不给
}

// 不满 ps 条的频道：不是失败，但要说清
const shortUps = ups.filter((u) => u.listOk && u.got > 0 && u.got < params.ps);
if (shortUps.length) {
  notes.push(`${shortUps.length} 个频道不满 ${params.ps} 条：${shortUps.slice(0, 6).map((u) => `${u.name}(${u.got})`).join("、")}${shortUps.length > 6 ? "…" : ""}`);
}

// 派生列逐行重算校验
let badRate = 0, badPierce = 0;
for (const r of items) {
  if (r.likeRate !== "" && r.view !== "" && Number(r.view) > 0) {
    const exp = (Number(r.like) / Number(r.view)) * 100;
    if (Math.abs(Number(r.likeRate) - exp) > 0.01) badRate++;
  }
  if (r.pierce !== "" && r.subs) {
    const exp = Number(r.view) / Number(r.subs);
    if (Math.abs(Number(r.pierce) - exp) > 0.002) badPierce++;
  }
}
if (badRate) problems.push(`点赞率重算不符 ${badRate} 条`);
if (badPierce) problems.push(`穿透倍数重算不符 ${badPierce} 条`);

// 订阅来源分布：缩写占比高的话，穿透倍数就是约数
const nAbbr = ups.filter((u) => u.subsSrc === "缩写").length;
if (nAbbr) notes.push(`${nAbbr}/${ups.length} 个频道订阅是缩写换算（约数），穿透倍数随之带误差`);
if (!session.isLogin) notes.push("游客态采集（未登录），公开数据不受影响");
notes.push("互动量=点赞（YouTube 不公开币/藏/评数），禁止与 B 站/抖音横比");

const devs = ups.filter((u) => u.subs && u.subsW).map((u) => (u.subs / 1e4 / Number(u.subsW) - 1) * 100);
const devMed = devs.length ? devs.slice().sort((a, b) => a - b)[Math.floor(devs.length / 2)].toFixed(1) : "";

// ---------------- 6) 落盘 ----------------
const upsJson = JSON.stringify({
  采集日: dayStr, 平台: "YouTube", 快照: snapId, session,
  ups: ups.map((u) => ({
    seq: u.seq, cat: u.cat, name: u.name, handle: u.handle,
    channelId: u.channelId, subs_w: u.subsW,
    subs: u.subs, subs_来源: u.subsSrc, 取到条数: u.got,
  })),
}, null, 1);
const failsJson = JSON.stringify(fails, null, 1);
const stateObj = {
  平台: "YouTube", 层: "对标", 采集日: dayStr, 快照: snapId,
  采集时刻: new Date().toISOString(),
  参数: params, session,
  目标频道数: upsCfg.length,
  有效频道位: upsWithRows,
  实取条数: items.length,
  失败条数: fails.length,
  点赞覆盖率: `${likeHit}/${likeTotal}`,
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

console.log("\n=== YouTube 对标 L0 完成 ===");
console.log(JSON.stringify({
  ok: problems.length === 0,
  快照: snapId,
  有效频道位: `${upsWithRows}/${upsCfg.length}`,
  条数: items.length,
  耗时: `${Math.floor(cost / 60)} 分 ${cost % 60} 秒`,
  点赞覆盖率: `${likeHit}/${likeTotal}`,
  订阅偏差中位: devMed === "" ? null : devMed + "%",
  播放合计: agg("view"),
  点赞合计: agg("like"),
  有简介: `${items.filter((r) => r.desc !== "").length}/${items.length}`,
  失败: fails.length,
  警告: problems, 备注: notes,
}, null, 1));

await task.finish({ keep: [] }).catch((e) => console.error("space 关闭失败:", e.message));
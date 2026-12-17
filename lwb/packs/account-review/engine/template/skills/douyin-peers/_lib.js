// 抖音对标 · 共用内核
//
// 与 bili-peers / youtube-peers 的差别：
//   那两条能用 page.fetch 自己发请求，这条**不能**——抖音 web 接口带 a_bogus 签名，
//   自己拼 URL 必失败。所以改走 CDP 网络层：
//     Network.enable → 页面自己发请求 → Network.getResponseBody 把原文取回来
//   好处：页面自己发的请求一定带正确签名，我们只做「旁观 + 取文」。
//
// 三个实测坑（2026-12-08 探针实测，别再踩）：
//   1) 页面 JS 层的 fetch/XHR 钩子拿不到抖音响应体：__CAP 有 URL 但 len 恒为 0，
//      且钩子自身不报错。换 CDP 后一次成功。原因未深究，但结论确定。
//   2) page.events() 的长度不单调（实测 2078 → 1793 → 1697），有容量上限会滑出窗口。
//      所以必须每轮立刻把命中的 body 取走，不能攒着最后统一取。
//   3) statistics.play_count 键存在但恒为 0，作品详情页也是 0。
//      抖音 web 端不给播放量，这不是 bug。下游不许把 0 当「真的没人看」。

export const ROOT = "/path/to/account-review";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));

// ---------- 取一个页面（复用，不无限新建）----------
// 2026-12-08 事故：每个脚本都 `task.newPage()` 且从不 close，
// 跑几次诊断就攒到 8 个页面，再跑采集直接报 pageBudgetError
//   「p8 ... active / Close: await task.page('p1').close()」
// 页面是有额度上限的，必须复用。
//
// 用法：const page = await getPage(task);  // 用完不用管，下次自动复用
export async function getPage(task, label = "p1") {
  // 先找已有的
  try {
    const p = await task.page(label);
    if (p) return p;
  } catch (e) { /* 不存在，往下新建 */ }
  try {
    return await task.newPage();
  } catch (e) {
    // 额度满了：关掉除 p1 外的页再试一次
    for (let i = 2; i <= 12; i++) {
      try { const q = await task.page("p" + i); await q.close(); } catch (e2) {}
    }
    return await task.newPage();
  }
}

// ---------- 空值语义（全项目统一，见 数据落盘规范 第 3 节）----------
// 字段不存在 / null / 空串 → ""；有值（含 0）→ 原值
// 绝不用 Number(x || 0)：那会把「平台没给」变成「真的是 0」
export const has = (o, k) =>
  o && Object.prototype.hasOwnProperty.call(o, k) && o[k] != null && o[k] !== "";
export const num = (o, k) =>
  has(o, k) && Number.isFinite(Number(o[k])) ? Number(o[k]) : "";
export const str = (o, k) => (has(o, k) ? String(o[k]) : "");

// ---------- 搜索 URL ----------
// search_channel=aweme_user_web 表示「搜用户」，count=12 是首屏，翻页 offset 递增
export function searchUrl(keyword, offset = 0) {
  const kw = encodeURIComponent(keyword);
  const base = `https://www.douyin.com/search/${kw}?type=user`;
  return offset ? `${base}&offset=${offset}` : base;
}
export function userUrl(secUid) {
  return `https://www.douyin.com/user/${secUid}`;
}

// ---------- 网络抓包器 ----------
// 用法：
//   const net = makeNet(page);
//   await net.enable();
//   await page.goto(...); await net.settle();
//   const bodies = await net.take(/aweme\/post/);   // 取走并清空
export function makeNet(page) {
  const seen = new Set(); // 已经**成功取到** body 的 requestId
  let enabled = false;

  async function enable() {
    await page.cdp("Network.enable", {
      maxTotalBufferSize: 200 * 1024 * 1024,
      maxResourceBufferSize: 40 * 1024 * 1024,
    });
    enabled = true;
  }

  // 等待网络上出现匹配的响应，并把 body 取回来
  // match: RegExp 或 (url)=>bool
  // 返回 [{url, json|text, len}]
  //
  // 关键修正（2026-12-08 实测）：
  //   旧版先 seen.add(id) 再取 body。如果 getResponseBody 失败（响应被浏览器回收），
  //   该 id 已被标记为「见过」，永远不会重试 —— 表现为「接口明明发了，我们却是空」。
  //   全量 30 位时这个问题集中爆发（15 位返空），单独测同一个词却完全正常，
  //   因为单测时 body 还没被回收。
  //   现在只有**成功取到 body**才标记 seen。
  // stopWhen: (bodies)=>bool。给了它就以它为准，忽略 want。
  // 为什么需要：抖音主页首屏会并发发**多个** aweme/post（首屏 + 预加载下一页），
  // 靠「凑够 want 个就返回」会提前收工，把预加载页当成首屏。
  async function take(match, { waitMs = 12000, want = 1, stopWhen = null } = {}) {
    const test = typeof match === "function" ? match : (u) => match.test(u);
    const t0 = Date.now();
    const out = [];
    while (Date.now() - t0 < waitMs) {
      let evs = [];
      try { evs = await page.events(); } catch (e) { /* events 偶发失败，忽略，下一轮再试 */ }
      if (Array.isArray(evs)) {
        // 重要：events() 是带容量的窗口（实测长度会滑出），里面可能还留着
        // 上一个页面/上一个关键词的响应。若那时 body 取失败过，它就不在 seen 里，
        // 这一轮反而会被当成「最新结果」返回 —— 表现为结果串词、空结果乱跳。
        // 所以这里从**最新往最旧**遍历，并且由调用方用关键词再过滤一次。
        for (let ei = evs.length - 1; ei >= 0; ei--) {
          const e = evs[ei];
          if (!e || e.method !== "Network.responseReceived") continue;
          const id = e.params && e.params.requestId;
          const resp = e.params && e.params.response;
          if (!id || !resp || !resp.url) continue;
          if (seen.has(id)) continue;
          if (!test(resp.url)) continue;
          try {
            const b = await page.cdp("Network.getResponseBody", { requestId: id });
            const raw = b.base64Encoded
              ? Buffer.from(b.body || "", "base64").toString("utf8")
              : (b.body || "");
            // 只有真正拿到内容才标记，失败的下轮还能再试
            seen.add(id);
            let json = null;
            try { json = JSON.parse(raw); } catch (e2) { /* 不是 JSON 就留原文 */ }
            out.push({ url: resp.url, json, text: json ? "" : raw, len: raw.length, status: resp.status });
          } catch (e) {
            // body 已被回收：不标记 seen，留给后续轮次重试
            out.push({ url: resp.url, json: null, text: "", len: 0, status: resp.status, err: String(e).slice(0, 120) });
          }
        }
      }
      if (stopWhen) {
        if (stopWhen(out)) break;
      } else if (out.filter((x) => x.json).length >= want) break;
      await sleep(400);
    }
    return out;
  }

  return {
    enable,
    take,
    // 每轮开始前清空 seen，避免上一轮的 id 影响下一轮判断
    reset() { seen.clear(); },
    get enabled() { return enabled; },
  };
}

// ---------- 分页请求的识别（2026-12-08 实测，这是本 skill 最贵的一课）----------
// 抖音主页首屏会**并发发多个** /aweme/post 请求，实测同时看到三个：
//   max_cursor=0             → 19 条，置顶 3 条，最新 2026-11-28   ← 这才是第一页
//   max_cursor=1781149764000 → 17 条，无置顶，最新 2026-06-06     ← 第二页
//   max_cursor=1770034399000 → 18 条，无置顶，最新 2026-01-21     ← 第三页
// 且这些响应在 events() 里的先后顺序**不固定**。
//
// 旧代码 `take({want:1})` 取「第一个匹配」→ 有时拿到第二页，
// 于是同一账号两次采集得到完全不同的一套作品（秋芝2046 就采成了 2-6 月的旧片，
// 漏掉 7-11 月全部 12 条），而且 is_top 全是空、条数少 2 条，看着完全正常。
//
// 结论：**首屏只认 max_cursor=0**，不许用「第一个响应」代替。
export function cursorOf(url) {
  try {
    const v = new URL(url).searchParams.get("max_cursor");
    return v == null ? null : Number(v);
  } catch (e) {
    return null;
  }
}
// 从一批 body 里挑出所有「第一页」（max_cursor=0）的 aweme/post 响应
export function firstPageBodies(bodies) {
  return (bodies || []).filter((b) => b && b.json && /aweme\/post/.test(b.url) && cursorOf(b.url) === 0);
}
// 状态判定，供 take 的 stopWhen 用
export const gotFirstPage = (bodies) => firstPageBodies(bodies).length > 0;

// ---------- 解析：搜索结果的用户列表 ----------
// 响应形状：{ user_list: [ { user_info: {...}, position: ... } ], has_more, cursor }
export function parseSearchUsers(json) {
  if (!json || !Array.isArray(json.user_list)) return [];
  return json.user_list.map((it) => {
    const u = it.user_info || it;
    return {
      nickname: str(u, "nickname"),
      sec_uid: str(u, "sec_uid"),
      uid: str(u, "uid"),
      unique_id: str(u, "unique_id"),           // 抖音号
      // 注意：搜索结果的 follower_count 与主页 profile/other 的 follower_count 不等，
      // 见 pickFollower() 的说明。这里原样保留，不做换算。
      follower_count: num(u, "follower_count"),
      total_favorited: num(u, "total_favorited"),
      aweme_count: num(u, "aweme_count"),
      signature: str(u, "signature"),
      custom_verify: str(u, "custom_verify"),
      enterprise_verify: str(u, "enterprise_verify_reason"),
      follower_count_str: str(u, "follower_count_str"),
    };
  }).filter((u) => u.sec_uid);
}

// ---------- 粉丝数该取哪个字段（2026-12-08 实测，容易搞错）----------
// profile/other 同时返回两个数：
//   follower_count            = 470340    ← 单平台口径
//   mplatform_followers_count = 513260    ← 多平台合计（= 抖音页面上显示的那个数）
// 搜索接口返回的 follower_count 与 mplatform_followers_count 一致（513263）。
//
// 报告要让用户能对上号，所以**统一取 mplatform_followers_count**，
// 并另存 follower_count 便于核对，不许静默二选一。
export function pickFollower(user) {
  if (!user) return { 主: "", 单平台: "", 来源: "" };
  const mp = num(user, "mplatform_followers_count");
  const sp = num(user, "follower_count");
  if (mp !== "") return { 主: mp, 单平台: sp, 来源: "mplatform" };
  if (sp !== "") return { 主: sp, 单平台: sp, 来源: "follower_count" };
  return { 主: "", 单平台: "", 来源: "" };
}

// ---------- 解析：作品列表 ----------
// 响应形状：{ aweme_list: [...], has_more, max_cursor }
//
// 时长口径（2026-12-08 实测，容易写错）：
//   aweme_type=0   / media_type=4   → 普通视频，video.duration 是毫秒整数（如 79873）
//   aweme_type=163 / media_type=43  → 图文/长文类，**duration 恒为 0**
//   对这种作品，0 不是「时长 0 秒」，是「没有视频时长这个概念」。
//   按项目规范（字段不存在 ≠ 0），一律留空，并用「作品类型」列标出来。
//   实测：数字生命卡兹克 12 条里 11 条是 163，直接写 0 会让「时长中位」变成 0，
//   进而污染所有按时长分档的分析。
const VIDEO_TYPES = new Set([0]);          // media_type=4 对应 aweme_type=0
function mediaKind(a) {
  const at = a.aweme_type;
  const mt = a.media_type;
  if (Array.isArray(a.images) && a.images.length) return "图文";
  if (at === 163 || mt === 43) return "图文/长文";
  if (at === 0 || mt === 4) return "视频";
  return `其他(${at}/${mt})`;
}

export function parseAwemeList(json) {
  if (!json || !Array.isArray(json.aweme_list)) return { items: [], hasMore: false, cursor: "" };
  const items = json.aweme_list.map((a) => {
    const st = a.statistics || {};
    const v = a.video || {};
    const kind = mediaKind(a);
    const isVideo = kind === "视频";

    // 只有视频类才取时长；非视频一律 ""（不是 0）
    let durMs = "";
    if (isVideo) {
      if (has(v, "duration") && Number(v.duration) > 0) durMs = Number(v.duration);
      else if (has(a, "duration") && Number(a.duration) > 0) durMs = Number(a.duration);
    }

    return {
      aweme_id: str(a, "aweme_id"),
      desc: str(a, "desc"),
      create_time: num(a, "create_time"),
      duration_ms: durMs,
      作品类型: kind,
      aweme_type: has(a, "aweme_type") ? Number(a.aweme_type) : "",
      media_type: has(a, "media_type") ? Number(a.media_type) : "",
      // 置顶标记：主力是 is_top=1；实测另有 label_top_text 也用于标记置顶，
      // 两个都不认会把「置顶」从数据里丢掉，导致作品看起来「时间乱序」。
      is_top: (a.is_top === 1 || (a.label_top_text != null && a.label_top_text !== 0 && a.label_top_text !== "")) ? "是" : "",
      // 统计：四项是 web 端稳定给的；play_count 恒 0（见文件头说明）
      digg: num(st, "digg_count"),
      comment: num(st, "comment_count"),
      share: num(st, "share_count"),
      collect: num(st, "collect_count"),
      play_raw: num(st, "play_count"),
      // 作者信息（用于核对是不是同一个人的号）
      author_nick: str(a.author || {}, "nickname"),
      author_uid: str(a.author || {}, "uid"),
      is_image: Array.isArray(a.images) && a.images.length ? "是" : "",
    };
  });
  return { items, hasMore: json.has_more === 1 || json.has_more === true, cursor: num(json, "max_cursor") };
}

// ---------- 滑动加载 ----------
// 抖音主页是瀑布流，滚到接近底部才会触发下一页
export async function scrollLoad(page, times = 2, onAfterScroll) {
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, rnd(1200, 1800), { label: "加载更多作品" }).catch(() => {});
    await sleep(rnd(1800, 3000));
    if (onAfterScroll) await onAfterScroll(i);
  }
}
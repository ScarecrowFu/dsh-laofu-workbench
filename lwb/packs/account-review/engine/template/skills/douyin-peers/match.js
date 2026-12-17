// 抖音对标 · 第一步：匹配
//
// 目标：把 B站 30 位博主逐个拿到抖音搜一遍，判断谁在抖音有账号。
//
// 判据（用户明确要求：看视频内容对不对得上，不是看名字像不像）：
//   名字完全相同 不足以确认——抖音上重名极多。实测搜「秋芝2046」，
//   前 12 位里有「秋至」「秋芝」「秋止（无限连创始人）」「秋之百货」等一堆干扰项。
//   所以分两级：
//     L1 可用信号（便宜）：昵称相同 / 抖音号含 B站 mid 或名字拼音 / 简介含相同字样
//     L2 决定性判据（贵）：进主页拉作品，看标题是否与 B 站作品对得上
//   本脚本只做 L1 打分 + 落盘候选，L2 由 match_verify.js 对 Top 候选逐个验。
//
// 产出：
//   数据/douyin-对标/匹配候选.json     每位 B站博主 × 抖音候选（含打分）
//   数据/douyin-对标/匹配报告.csv      一行一位，便于人眼扫
//
// 用法：ego-browser nodejs < skills/douyin-peers/match.js

const ROOT = "/path/to/account-review";
const fs = await import("node:fs/promises");
const L = await import("file://" + ROOT + "/skills/douyin-peers/_lib.js");
const { sleep, rnd, makeNet, searchUrl, userUrl, parseSearchUsers, num, str , getPage } = L;

const CFG = JSON.parse(await fs.readFile(`${ROOT}/配置/博主清单.json`, "utf8"));
const PARAM = JSON.parse(await fs.readFile(`${ROOT}/配置/对标参数.json`, "utf8"));
const DCFG = PARAM.douyin || {};
const ONLY = Array.isArray(DCFG.only) ? DCFG.only : [];
// 默认间隔大幅拉长（2026-12-08 教训：1.4-2.6 秒连打 130 次搜索 → 触发人机验证）
const GAP = DCFG.search_gap || [20000, 45000];
const DWELL = DCFG.search_dwell || [6000, 14000];   // 搜索后停留看结果
const VIEW_HOME = DCFG.view_home_prob === undefined ? 0.6 : Number(DCFG.view_home_prob);
const REST_EVERY = Number(DCFG.rest_every || 5);     // 每 N 位长歇
const REST_GAP = DCFG.rest_gap || [90000, 180000];   // 长歇 1.5-3 分钟
// 单次搜索内翻几轮（每轮滚一屏 = 一页 10-12 人）。
// 这是「减少搜索次数」的主要手段：靠翻页扩池，而不是换关键词重搜。
const PAGING_ROUNDS = Number(DCFG.paging_rounds ?? 2);
// 候选池够这么多就停止翻页（够了就不用继续滚，少发请求）
const POOL_ENOUGH = Number(DCFG.pool_enough || 24);

const OUT = `${ROOT}/数据/douyin-对标`;
const log = (...a) => console.log(...a);
const line = (t) => log("\n" + "=".repeat(8) + " " + t + " " + "=".repeat(8));

// B 站对标实测数据（用于 L1 打分时比对粉丝量级：同一个人两平台粉丝差通常不会差几十倍）
let biliReal = {};
try {
  const r = JSON.parse(await fs.readFile(`${ROOT}/数据/bili-对标/博主清单_实时.json`, "utf8"));
  for (const u of r.ups || []) biliReal[u.mid] = u;
} catch (e) { log("（没读到 B站实时清单，L1 不做粉丝量级比对）"); }

const task = await taskSpace("抖音对标 · 匹配");
const page = await getPage(task);
try { await page.setViewportSize({ width: 1440, height: 900 }); } catch (e) {}
const net = makeNet(page);
await net.enable();

// ---------- L1 打分 ----------
// 只用「不需要进主页」就能拿到的信号，分数只用于排序，不做最终判定
function scoreCandidate(bili, u) {
  const tags = [];
  let s = 0;

  const bn = (bili.name || "").trim();
  const dn = (u.nickname || "").trim();
  if (dn === bn) { s += 40; tags.push("昵称完全一致"); }
  else if (dn.includes(bn) || bn.includes(dn)) { s += 20; tags.push("昵称互相包含"); }

  // 抖音号里带 B站 mid 或名字特征
  const uid = (u.unique_id || "").toLowerCase();
  const nameKey = bn.toLowerCase().replace(/[\s_\-]/g, "").slice(0, 6);
  if (uid && String(bili.mid) && uid.includes(String(bili.mid))) { s += 30; tags.push("抖音号含B站mid"); }
  if (uid && nameKey && uid.includes(nameKey)) { s += 15; tags.push("抖音号含名字片段"); }

  // 简介：B站没有简介可比，但可以看有没有 AI 相关词（这类博主的号通常都写）
  const sig = (u.signature || "").toLowerCase();
  if (/ai|人工智能|大模型|智能体|agent|prompt|提示词|编程|代码/.test(sig)) { s += 10; tags.push("简介含AI词"); }

  // 粉丝量级：同一个人跨平台量级通常相近（允许 50 倍差，放宽，只做弱信号）
  const bf = biliReal[bili.mid] && biliReal[bili.mid].follower;
  const df = u.follower_count;
  if (bf && df !== "" && df > 0) {
    const ratio = Math.max(df / bf, bf / df);
    if (ratio < 3) { s += 15; tags.push("粉丝量级接近(" + ratio.toFixed(1) + "x)"); }
    else if (ratio > 50) { s -= 15; tags.push("粉丝量级差" + Math.round(ratio) + "x"); }
  }

  // 明显是干扰项：粉丝 < 1000 且名字不完全一致
  if (u.follower_count !== "" && u.follower_count < 1000 && dn !== bn) { s -= 20; tags.push("疑似小号/干扰"); }

  return { score: s, tags };
}

// ---------- 搜索一次，返回 {users, status} ----------
// status 必须区分三种，否则会把「平台没有」误当成「我们没采到」：
//   ok       —— 拿到 user_list 且非空
//   empty    —— 平台明确返回 user_list: [] （带 search_nil_info，是真空）
//   noresp   —— 完全没等到响应（我们的问题，要重试）
//
// 2026-12-08 修正（这一条很贵，写在代码里免得再犯）：
//   第一版全量 30 位时，跑了 15 位返 empty，且集中在中间段、夹着几个正常的。
//   我第一反应是「抖音风控」。但单独测同一个词连打 6 次，每次都正常返回 21 人。
//   真因是 net.take 的两个 bug：
//     ① 先 seen.add(id) 再取 body —— 取失败也标记已见，永不重试
//     ② 取「第一个匹配」而非「最新匹配」—— events() 是滑动窗口，
//        里面还留着上一个关键词的响应，被当成本轮结果
//   两个 bug 叠加，表现为「接口明明发了，我们却是空」。
//   **教训：空结果先证明是平台空，再下「风控」结论。**
//
// 2026-12-08 再修正（减少搜索次数的核心手段）：
//   实测**同一个关键词可以翻页**：offset 0 → 12 → 22 → 32（每页 10-12 人），
//   滚动一次就自动并发拉两页，滚两屏能拿到约 42 位候选。
//   所以「候选太少」不再靠换关键词重搜，而是**在同一搜索会话里往下滚**。
//   这样做有两个好处：
//     ① 搜索次数不翻倍（风控算的是请求数，也看行为序列）
//     ② 不必猜降级词，避免「阿P」那类搜错人的事故
//   `searches` 计数用来看清每位实际发了几次搜索。
let searches = 0;

async function searchOnce(kw, { extraRounds = PAGING_ROUNDS } = {}) {
  net.reset();
  searches++;
  await page.goto(searchUrl(kw), { waitUntil: "domcontentloaded", timeout: 60000 })
    .catch(() => {});

  // 真人节奏：进搜索页后不会立刻滚/立刻走，会先看一眼结果。
  // 这一步既降低机器特征，也让接口有时间返回。
  await sleep(rnd(DWELL[0], DWELL[1]));

  // 只认**这个关键词**的响应：首屏会并发处理搜索纠错/联想，
  // 实测搜「技术爬爬虾」会同时返回「爬爬虾」的结果（是另一个词的候选，不能混进来）。
  const belongs = (u) => {
    if (!/discover\/search/.test(u)) return false;
    const m = u.match(/[?&]keyword=([^&]*)/);
    if (!m) return false;
    try { return decodeURIComponent(m[1]) === kw; } catch (e) { return false; }
  };

  const users = [];
  const offsetsSeen = new Set();
  let sawJson = false, sawEmpty = false, nilInfo = false, nilType = "";
  const diag = [];

  const absorb = (bodies, tag) => {
    for (const bd of bodies) {
      if (!bd.json) { diag.push(`${tag} 非JSON len=${bd.len}`); continue; }
      sawJson = true;
      // 按 offset 去重，避免同一页被重复吸收
      let off = "";
      try { off = new URL(bd.url).searchParams.get("offset") || "0"; } catch (e) {}
      if (offsetsSeen.has(off)) continue;
      offsetsSeen.add(off);
      const us = parseSearchUsers(bd.json);
      const rawLen = (bd.json.user_list || []).length;
      diag.push(`${tag} offset=${off} user_list=${rawLen} 解析=${us.length}`);
      if (!us.length && rawLen === 0) {
        sawEmpty = true;
        if (bd.json.search_nil_info) {
          nilInfo = true;
          nilType = String(bd.json.search_nil_info.search_nil_type || "");
        }
      }
      users.push(...us);
    }
  };

  absorb(await net.take(belongs, { waitMs: 12000, want: 2 }), "首屏");

  // 翻页扩池：候选不足时在同一会话里往下滚（不换词、不重新 goto）
  for (let r = 0; r < extraRounds; r++) {
    if (users.length >= POOL_ENOUGH) break;
    if (nilType === "verify_check") break;
    await sleep(rnd(1800, 3200));
    await page.mouse.wheel(0, rnd(900, 1400), { label: "看更多结果" }).catch(() => {});
    await sleep(rnd(2200, 4000));
    const before = users.length;
    absorb(await net.take(belongs, { waitMs: 8000, want: 2 }), `滚${r + 1}`);
    if (users.length === before) break;   // 滚不动了
  }

  // 真人还会点进一两个主页看看。这一步有两个作用：
  //   ① 行为更像人（风控看的是行为序列，不只看请求数）
  //   ② 顺手把候选的主页数据带出来，省掉后续单独访问
  if (users.length && Math.random() < VIEW_HOME) {
    const pickN = rnd(1, 3);
    for (let k = 0; k < pickN && k < users.length; k++) {
      const t = users[k];
      if (!t || !t.sec_uid) continue;
      await sleep(rnd(2000, 4500));
      await page.goto(userUrl(t.sec_uid), { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
      await sleep(rnd(3000, 6000));
      // 停下来看一看，不做任何采集
      await page.mouse.wheel(0, rnd(300, 800), { label: "看一看主页" }).catch(() => {});
      await sleep(rnd(1500, 3500));
      diag.push(`看了主页 ${t.nickname}`);
    }
    // 回到结果页。
    // 注意：ego-browser 的 page **没有 goBack()**（实测 TypeError: page.goBack is not a function）。
    // 可用方法只有 goto / reload / evaluate / cdp 等。这里用 history.back() 实现，
    // 比重新 goto 更像人（浏览器历史前进后退是正常行为）。
    let backOk = false;
    try {
      // 包一层 try，history.back() 在某些上下文会因跨域策略抛异常，
      // 不能让「回退」这个附带动作把整个匹配流程打断（上次就是这样崩的）。
      await page.evaluate(() => { try { history.back(); return 1; } catch (e) { return 0; } });
      backOk = true;
    } catch (e) { backOk = false; }
    if (!backOk) {
      await page.goto(searchUrl(kw), { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    }
    await sleep(rnd(2000, 4000));
  }

  const status = users.length ? "ok" : (sawJson && sawEmpty ? "empty" : "noresp");
  return { users, status, nilInfo, nilType, tried: kw, diag: diag.join(" ; ") || "无响应", offsets: [...offsetsSeen] };
}

// 名字太长/带标点时，抖音搜索会直接返 0。降级策略：
// 去掉后缀修饰（如「手把手教会你AI」「的AI工具箱」），保留核心词再搜一次。
function fallbackKeywords(name) {
  const out = [];
  const n = name.trim();
  // 去掉常见后缀
  const stripped = n.replace(/手把手.*$|的AI.*$|AI工具箱$|实验室$|工作坊$|不写代码$|人不错$/, "").trim();
  if (stripped && stripped !== n && stripped.length >= 2) out.push(stripped);
  // 去掉尾部数字（黑鹤001 → 黑鹤）
  const noNum = n.replace(/\d+$/, "").trim();
  if (noNum && noNum !== n && noNum.length >= 2) out.push(noNum);
  // 只取前 4 个字（阿P手把手教会你AI → 阿P手把）
  // 这个太激进，放在最后，只在前两种都失败时才用
  if (n.length > 6) out.push(n.slice(0, 4));
  return [...new Set(out)];
}

// ---------- 主循环 ----------
const targets = CFG.list.filter((b) => (ONLY.length ? ONLY.includes(b.seq) : true));

// ---------- 断点续跑 ----------
// 搜索额度很贵（被拦一次要等几小时），所以已经拿到 ok 结果的位不再重搜。
// resume: true 时读旧结果；resume: false 时全覆盖重跑。
const RESUME = DCFG.resume === undefined ? true : !!DCFG.resume;
let prevResults = [];
if (RESUME) {
  try {
    const old = JSON.parse(await fs.readFile(`${OUT}/匹配/匹配候选.json`, "utf8"));
    prevResults = (old.结果 || []).filter((r) => r.状态 === "ok" && r.最佳候选);
    if (prevResults.length) {
      log(`断点续跑：已有 ${prevResults.length} 位 ok 结果，将跳过（要全覆盖重跑请把 配置/对标参数.json 里 douyin.resume 设 false）`);
    }
  } catch (e) { /* 没有旧结果就正常全跑 */ }
}
const doneSeq = new Set(prevResults.map((r) => r.seq));
const todo = targets.filter((b) => !doneSeq.has(b.seq));
log(`待匹配 ${targets.length} 位，其中 ${targets.length - todo.length} 位已完成，本次跑 ${todo.length} 位`);

const results = [];
let i = 0;
let halted = null;   // 一旦遇到 verify_check 就置位，立即停

for (const b of todo) {
  i++;
  const t0 = Date.now();
  log(`\n[${i}/${targets.length}] 搜索「${b.name}」`);

  let sr = await searchOnce(b.name);
  let usedKw = b.name;
  const tried = [{ kw: b.name, status: sr.status, 候选数: sr.users.length, diag: sr.diag }];

  // ★ 立刻停：被验证拦了就别再打了，继续打只会加深标记
  if (sr.nilType === "verify_check") {
    halted = { seq: b.seq, name: b.name, at: i };
    log(`  !! 触发人机验证（verify_check）——立即停止，不再发任何搜索`);
    results.push({
      seq: b.seq, cat: b.cat, 名称: b.name, mid: b.mid, 粉丝_清单万: b.fans_w,
      状态: "verify_check", 实际搜索词: b.name, 尝试过: tried,
      候选数: 0, 最高分: "", 最佳候选: null, 候选: [],
      耗时秒: Math.round((Date.now() - t0) / 1000),
    });
    break;
  }

  // 降级只在「平台明确返 0」时才做，而且只换 1 个词。
  //
  // 2026-12-08 收紧（原来最多换 2 个词，搜索次数 3 倍）：
  //   已有翻页扩池兜底后，返空多半是名字带特殊字符（繁体/英文/数字）导致搜不到，
  //   这种只需换一个更宽松的词。候选「不够多」不再触发重搜 —— 滚屏已经解决。
  //
  // 旧版缺陷（仍要记住）：降级「第一个非空就停」。
  //   「阿P手把手教会你AI」首搜空 → 降级「阿P」→ 拿到 22 人（含「阿P」41080粉，是错的人）
  //   就停了，而正确答案「阿P就是想教会你Ai」在这个结果里只排第 9。
  //   现在：候选合并去重后**统一打分**，谁分高谁上。
  if (sr.status === "empty") {
    const alts = fallbackKeywords(b.name).slice(0, 1);
    for (const alt of alts) {
      log(`  平台返空，降级搜「${alt}」（仅此 1 次）`);
      await sleep(rnd(GAP[0], GAP[1]));
      const sr2 = await searchOnce(alt);
      tried.push({ kw: alt, status: sr2.status, 候选数: sr2.users.length, diag: sr2.diag });
      if (sr2.nilType === "verify_check") {
        halted = { seq: b.seq, name: b.name, at: i };
        log(`  !! 降级搜索触发 verify_check ——立即停止`);
        break;
      }
      if (sr2.users.length) {
        sr = { users: sr.users.concat(sr2.users), status: "ok", nilInfo: sr.nilInfo, nilType: "", diag: sr.diag };
        usedKw = usedKw === b.name ? alt : usedKw + " + " + alt;
      }
    }
  }
  if (halted) break;

  // 去重
  const seen = new Set();
  const users = [];
  for (const u of sr.users) {
    if (seen.has(u.sec_uid)) continue;
    seen.add(u.sec_uid);
    users.push(u);
  }

  const scored = users.map((u) => ({ ...u, ...scoreCandidate(b, u) }))
    .sort((a, z) => z.score - a.score);

  const top = scored[0];
  results.push({
    seq: b.seq, cat: b.cat, 名称: b.name, mid: b.mid, 粉丝_清单万: b.fans_w,
    状态: sr.status,
    实际搜索词: usedKw,
    搜索次数: tried.length,
    尝试过: tried,
    候选数: users.length,
    最高分: top ? top.score : "",
    最佳候选: top ? {
      nickname: top.nickname, sec_uid: top.sec_uid, unique_id: top.unique_id,
      follower_count: top.follower_count, signature: top.signature.slice(0, 120),
      score: top.score, tags: top.tags,
    } : null,
    候选: scored.slice(0, 5).map((u) => ({
      nickname: u.nickname, sec_uid: u.sec_uid, unique_id: u.unique_id,
      follower_count: u.follower_count, total_favorited: u.total_favorited,
      aweme_count: u.aweme_count, signature: u.signature.slice(0, 100),
      score: u.score, tags: u.tags,
    })),
    耗时秒: Math.round((Date.now() - t0) / 1000),
  });

  if (top) {
    log(`  候选 ${users.length} 位（搜 ${tried.length} 次）| 最高分 ${top.score} [${top.tags.join("/")}]`);
    log(`  → ${top.nickname} | ${top.follower_count} 粉 | 抖音号 ${top.unique_id}`);
  } else if (sr.status === "empty") {
    log(`  平台明确返回 0 条（search_nil_info${sr.nilInfo ? "有" : "无"}）—— 抖音上确实搜不到`);
  } else {
    log(`  !! 没等到接口响应（是我们的问题，不是平台没有）`);
  }

  // ---------- 节奏 ----------
  if (i < todo.length) {
    // 每 REST_EVERY 位长歇一次：真人不会连续搜 30 个人不停
    if (i % REST_EVERY === 0) {
      const w = rnd(REST_GAP[0], REST_GAP[1]);
      log(`  ——连续 ${REST_EVERY} 位，长歇 ${Math.round(w / 1000)} 秒（真人会去做别的）`);
      await sleep(w);
    } else {
      const w = rnd(GAP[0], GAP[1]);
      log(`  ——歇 ${Math.round(w / 1000)} 秒`);
      await sleep(w);
    }
  }
}

if (halted) {
  line("提前停止");
  log(`在第 ${halted.at} 位「${halted.name}」触发人机验证，后续 ${targets.length - results.length} 位未跑。`);
  log(`已完成的 ${results.filter((r) => r.状态 === "ok").length} 位结果照常落盘。`);
  log(`请人工在浏览器里过一次验证，然后重跑本脚本（已完成的位会被 -- 跳过，见下）。`);
}

// ---------- 落盘 ----------
await fs.mkdir(OUT, { recursive: true });
const stamp = new Date();
const fmt = (n) => String(n).padStart(2, "0");
const snap = `${stamp.getFullYear()}${fmt(stamp.getMonth() + 1)}${fmt(stamp.getDate())}_${fmt(stamp.getHours())}${fmt(stamp.getMinutes())}`;

// 合并旧的 ok 结果（断点续跑），新结果覆盖同名 seq
const merged = [...prevResults.filter((p) => !results.some((r) => r.seq === p.seq)), ...results]
  .sort((a, b) => a.seq - b.seq);

await fs.writeFile(`${OUT}/匹配/匹配候选.json`, JSON.stringify({
  采集时间: snap,
  平台: "抖音",
  判据说明: "L1 打分只用于排序；是否同一人须以作品标题与 B站对得上为准（见 verify.js）",
  本次跑了: results.map((r) => r.seq),
  已完成: merged.filter((r) => r.状态 === "ok").length,
  结果: merged,
}, null, 2), "utf8");

// CSV：一行一位，方便人眼扫
const head = ["序号", "分类", "B站名称", "mid", "粉丝_清单万", "状态", "实际搜索词", "抖音昵称", "抖音号", "抖音粉丝", "获赞", "作品数", "最高分", "命中标签", "sec_uid"];
const esc = (v) => {
  const s = v === "" || v == null ? "" : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const rows = [head.join(",")];
for (const r of merged) {
  const b = r.最佳候选 || {};
  rows.push([
    r.seq, r.cat, r.名称, r.mid, r.粉丝_清单万, r.状态, r.实际搜索词,
    b.nickname || "", b.unique_id || "", b.follower_count ?? "", "", "",
    r.最高分, (b.tags || []).join("/"), b.sec_uid || "",
  ].map(esc).join(","));
}
await fs.writeFile(`${OUT}/匹配/匹配报告.csv`, "\ufeff" + rows.join("\n") + "\n", "utf8");

line("匹配完成");
log(`结果已写：${OUT}/匹配/匹配候选.json 与 匹配报告.csv`);
log(`\n汇总：${merged.length} 位中，最高分 ≥40（昵称完全一致）的有 ${merged.filter((r) => r.最高分 >= 40).length} 位`);
log(`最高分 ≥55（强信号）的有 ${merged.filter((r) => r.最高分 >= 55).length} 位`);
log("注意：≥40 只是「值得进一步核验」，不等于确认。下一步须比对作品标题。");
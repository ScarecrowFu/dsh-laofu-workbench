// 微信视频号（channels.weixin.qq.com）视频发布驱动脚本。
//
// 由 publish_wechat.py 把 publish.json 注入到 __INPUT__ 后交给 ego-browser 跑。
// 不要直接执行这个文件。
//
// 设计原则（和 dy_publish.js / bili_publish.js 一致）：
//   - 不用内部 API，全部走 UI，轨迹要像人
//   - 每个动作前 mouse.move 两段式，随机延迟
//   - 中文用 keyboard.type 逐字（带随机延迟），长文本用 paste
//   - 每个关键步骤都要有「可见的成功信号」再往下走，不靠 sleep
//
// 关键 DOM（2026-12 实测，1908×1162 视口）：
//   ⚠️ 整个页面在 <wujie-app>.shadowRoot 里，普通 querySelector 抓不到！
//      所有查询都要先 document.querySelector("wujie-app").shadowRoot
//
//   入口        列表页右上「发表视频」button @ (1634,205) 120×40
//   上传区      .ant-upload-drag @ (622,186) 186×433，点中心弹文件选择器
//   封面        上传完成后出现「封面预览」，两张：
//                 .vertical-cover-wrap  → 个人主页卡片 3:4，.edit-btn 可点（有 edit-btn-zIndex）
//                 .horizon-cover-wrap   → 分享卡片 4:3，.edit-btn 是 pointer-events:none，
//                                         要点封面图本体 → 弹「使用此素材作为封面?」→「直接编辑」
//   弹窗        .weui-desktop-dialog（标题「编辑个人主页卡片」/「编辑分享卡片」）
//                 真上传热区 .single-cover-uploader-wrap（48×63）
//                 底部「取消 / 确认」两个 button
//   描述        .input-editor（富文本，无 placeholder），话题是 span.topic
//   短标题      input[placeholder*="短标题"]，上限 10 字
//   合集        .post-album-wrap → .common-option-list-wrap > .option-item（40px 高，可滚动）
//   定时        radio：span.weui-desktop-form__check-content 文本「定时」
//                 日期 input[placeholder*="发表时间"]，面板 .weui-desktop-picker__panel__bd（7列日历）
//                 时间 input[placeholder="请选择时间"]，底部「时间」区，可直接改 value（HH:mm）
//   发表        button 文本「发表」@ (1430,1088)
//   原创弹窗    两层：第一层「声明原创的视频有机会获得广告分成」→「声明原创」
//                     第二层「原创权益」→ 勾 input.ant-checkbox-input →「声明原创」
//               ⚠️ 关完弹窗后必须【再点一次发表】才真正提交。
//
// 踩过的坑写在 references/wechat-channels.md，改脚本前先看那篇。

const INPUT = __INPUT__;
const { taskSpace, listTaskSpaces, claimTaskSpace, takeOverTaskSpace } = globalThis;

const WX = {
  home: "https://channels.weixin.qq.com/platform/post/list",
  create: "https://channels.weixin.qq.com/platform/post/create",
  manage: "https://channels.weixin.qq.com/platform/post/list",
};

const bl = (INPUT.platforms || {}).wechat || {};
const SCHEDULE = bl.schedule || null;
// --no-submit：跑到「提交前核对通过」就停，不点「发表」。
// 用来验证脚本的每一步（上传/封面/描述/短标题/合集/定时）而不产生真实稿件。
const NO_SUBMIT = !!INPUT.noSubmit;
const HASHTAGS = (bl.hashtags || INPUT.hashtags || []).slice(0, 10);
const SHORT_TITLE = (bl.shortTitle || INPUT.shortTitle || "").slice(0, 10);
const ALBUM = bl.album || null;
// 视频号要两张封面：3:4 个人主页卡片 + 4:3 分享卡片
const COVER_34 = (INPUT.covers || {})["3:4"] || bl.cover34 || null;
const COVER_43 = (INPUT.covers || {})["4:3"] || bl.cover43 || null;
/**
 * 「链接」区的课程绑定（右侧挂载付费合集课程）。
 *   linkCourse: "Agent与coding实战大师课"  → 走「链接 → 付费合集·课程 → 选课程」
 *   linkType  : 默认「付费合集·课程」，将来要挂商品/小游戏改这里
 *   linkCourseRequired: 默认 true——配了课程就必须挂上，没挂上算失败（不然等于白配）
 */
const LINK_COURSE = (bl.link && bl.link.course) || bl.linkCourse || null;
const LINK_TYPE = (bl.link && bl.link.type) || "付费合集·课程";
const LINK_REQUIRED = !(bl.link && bl.link.required === false);
const VIDEO = INPUT.video;
const TITLE = INPUT.title || "";

/**
 * publish.json 的 description 是全平台共用的，末尾通常挂着一行 `#AI #Agent …`
 * （抖音 / B 站 / YouTube 都靠这行带话题）。但视频号这边话题是**单独逐字输入**的，
 * 正文里再留一遍就会重复出现一行纯文本话题。这里把结尾整行 `#xxx` 剥掉。
 */
function stripTrailingHashtags(s) {
  const lines = (s || "").replace(/\s+$/, "").split("\n");
  while (lines.length) {
    const last = (lines[lines.length - 1] || "").trim();
    if (!last) {
      lines.pop();
      continue;
    }
    // 整行只由「#话题 + 空格」组成才算话题行，正文里夹的 # 不动
    if (/^(#[^\s#]+)(\s+#[^\s#]+)*$/.test(last)) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join("\n").replace(/\s+$/, "");
}

/**
 * 视频号**没有标题输入框**，所以标题必须落在正文里。
 * publish_wechat.py 的 build_wechat_desc() 会把三段拼好塞进 bl.description：
 *     标题（第一行）
 *     空行
 *     正文
 *     空行
 *     话题行 #a #b …
 * 这里优先用它；没有（比如直接手改 json 跑 JS）就退回原始 description。
 */
const DESC_SRC = bl.description || INPUT.description;
const DESC = (bl.description ? DESC_SRC : stripTrailingHashtags(DESC_SRC)) || "";
const DECLARE_ORIGINAL = bl.declareOriginal !== false;

const log = (...a) => console.log(...a);

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

function ri(min, max) {
  return Math.floor(min + Math.random() * (max - min));
}

/** 两段式移动 + 点击：先落到附近停一下，再落点，再点 */
async function humanClick(page, x, y, label) {
  await page.mouse.move(x - ri(8, 24), y - ri(5, 15));
  await page.waitForTimeout(ri(90, 210));
  await page.mouse.move(x, y);
  await page.waitForTimeout(ri(60, 140));
  await page.mouse.click(x, y);
  if (label) log("  点击", label);
}

/** 逐字输入，带随机延迟（模拟真人打字） */
async function typeSlow(page, text, { min = 55, max = 115 } = {}) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(ri(min, max));
  }
}

/** 轮询等待条件成立 */
async function waitFor(page, label, fn, { timeout = 30000, interval = 500 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    try {
      last = await page.evaluate(fn);
      if (last) return last;
    } catch (e) {
      last = { err: e.message };
    }
    await page.waitForTimeout(interval);
  }
  throw new Error(`等待超时: ${label}（最后状态 ${JSON.stringify(last)}）`);
}

/** 在 shadowRoot 里取可见元素的矩形（返回视口坐标） */
const RECT_IN_SHADOW = (selector) => {
  const host = document.querySelector("wujie-app");
  const root = host && host.shadowRoot;
  if (!root) return null;
  const el = root.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
};

/* ------------------------------------------------------------------ *
 * 1. 打开创作中心
 * ------------------------------------------------------------------ */

async function openCreatePage(task) {
  log("STEP 打开创作中心");
  const page = (await task.pages())[0] || (await task.newPage());
  await page.goto(WX.home, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(ri(4000, 5500));

  const ok = await page.evaluate(() => {
    const host = document.querySelector("wujie-app");
    const root = host && host.shadowRoot;
    return !!(root && root.querySelector("button"));
  });
  if (!ok) {
    throw new Error(
      "页面没渲染出内容（wujie-app.shadowRoot 为空）：可能未登录或加载失败，请人工确认后带 --space 续跑"
    );
  }

  // 点右上「发表视频」
  // ⚠️ 不能 goto 后等固定 4~5 秒就直接找：wujie 微前端先挂出骨架（只有「我知道了」
  //    这类按钮），「发表视频」要等列表数据回来才带文字渲染。固定 sleep 会偶发抓空，
  //    报「找不到「发表视频」按钮」。改成轮询等它真正出现。
  const findBtn = () => {
    const root = document.querySelector("wujie-app")?.shadowRoot;
    if (!root) return null;
    const b = [...root.querySelectorAll("button")].find(
      (e) => (e.innerText || "").trim() === "发表视频" && e.getBoundingClientRect().width > 0
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  };
  let btn = null;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      btn = await page.evaluate(findBtn).catch(() => null);
      if (btn) break;
      await page.waitForTimeout(1000);
    }
  }
  if (!btn) throw new Error("找不到「发表视频」按钮（等了 40 秒仍未渲染）");

  await humanClick(page, btn.x, btn.y, "发表视频");
  await waitFor(
    page,
    "进入发表页",
    () => location.href.includes("post/create") && !!document.querySelector("wujie-app")?.shadowRoot?.querySelector(".ant-upload-drag"),
    { timeout: 30000 }
  );
  await page.waitForTimeout(ri(1500, 2500));
  log("  已进入发表页", WX.create);
  return page;
}

/* ------------------------------------------------------------------ *
 * 2. 上传视频
 * ------------------------------------------------------------------ */

/**
 * ⚠️ 判定「上传完成」不能看「封面预览」或 `.input-editor` 有没有出现——
 * 这两个在上传**刚开始**就已经存在了（页面骨架是固定的，封面占位图和描述框
 * 一直在），所以那个条件恒成立，等于没判定。807MB 传到 26% 就被判成完成，
 * 接着点封面「编辑」必然点不动，报「3:4 封面弹窗」超时。
 *
 * 真信号是下面三个同时成立：
 *   - 页面文本里没有「文件上传中，请等待完成后再编辑」
 *   - 没有「取消上传」按钮（上传中才有）
 *   - 没有可见的 .media-progress / .upload-progress 进度条
 */
async function uploadStateOf(page) {
  return page.evaluate(() => {
    const root = document.querySelector("wujie-app")?.shadowRoot;
    if (!root) return { ready: false, why: "shadowRoot 为空" };
    const body = root.body || root.querySelector("body");
    const t = (body ? body.innerText : "").replace(/\s+/g, " ");
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 5 && r.height > 5;
    };
    const bars = [...root.querySelectorAll(".media-progress, .upload-progress")]
      .filter(visible).length;
    const uploading = t.includes("文件上传中") || t.includes("取消上传");
    const pct = (t.match(/(\d{1,3})%/) || [])[1] || null;
    const hasCover = t.includes("封面预览");
    const hasEditor = !!root.querySelector(".input-editor");
    return {
      ready: hasCover && hasEditor && !uploading && bars === 0,
      uploading, bars, pct, hasCover, hasEditor,
      text: t.slice(0, 160),
    };
  });
}

async function uploadVideo(page) {
  log("STEP 上传视频");

  const box = await page.evaluate(RECT_IN_SHADOW, ".ant-upload-drag");
  if (!box) throw new Error("找不到上传区 .ant-upload-drag");

  const chooserPromise = page.waitForFileChooser({ timeout: 30000 });
  await humanClick(page, box.x + box.w / 2, box.y + box.h / 2, "上传区");

  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error("点上传区没弹出文件选择器: " + e.message);
  }
  await chooser.setFiles(VIDEO);
  const mb = INPUT.videoSizeMB || null;
  log("  已提交文件", VIDEO.split("/").pop(), mb ? `(${mb} MB)` : "");

  // 等进度条真正消失。807MB 实测要十几分钟，别把 timeout 设小。
  const t0 = Date.now();
  let lastPct = null;
  let lastLog = 0;
  while (Date.now() - t0 < 45 * 60 * 1000) {
    const st = await uploadStateOf(page);
    if (st.pct && st.pct !== lastPct) {
      lastPct = st.pct;
      const sec = Math.round((Date.now() - t0) / 1000);
      if (sec - lastLog >= 15) {
        lastLog = sec;
        log(`  上传中 ${st.pct}%（${sec}s）`);
      }
    }
    if (st.ready) {
      log(`  上传完成（${Math.round((Date.now() - t0) / 1000)}s）`);
      await page.waitForTimeout(ri(2000, 3000));
      return;
    }
    await page.waitForTimeout(3000);
  }
  const st = await uploadStateOf(page);
  throw new Error(
    `上传 45 分钟仍未完成（当前 ${st.pct || "无进度"}，` +
      `uploading=${st.uploading} bars=${st.bars}）。别重复上传，带 --space 续跑`
  );
}

/* ------------------------------------------------------------------ *
 * 3. 封面（3:4 + 4:3 两张，机制完全不同）
 * ------------------------------------------------------------------ */

/** 通用：把封面文件塞进当前可见弹窗的上传热区，然后点确认 */
async function fillCoverDialog(page, file, label) {
  const up = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const d = [...root.querySelectorAll(".weui-desktop-dialog")].filter(
      (e) => e.getBoundingClientRect().width > 100
    )[0];
    if (!d) return null;
    const u = d.querySelector(".single-cover-uploader-wrap");
    if (!u) return null;
    const r = u.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!up) throw new Error(`${label}: 弹窗里找不到「上传封面」热区`);

  const chooserPromise = page.waitForFileChooser({ timeout: 20000 });
  await humanClick(page, up.x, up.y, `${label} 上传封面`);
  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error(`${label}: 点「上传封面」没弹选择器`);
  }
  await chooser.setFiles(file);
  await page.waitForTimeout(ri(3000, 4000));

  const ok = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const d = [...root.querySelectorAll(".weui-desktop-dialog")].filter(
      (e) => e.getBoundingClientRect().width > 100
    )[0];
    if (!d) return null;
    const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "确认");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!ok) throw new Error(`${label}: 找不到「确认」按钮`);

  await humanClick(page, ok.x, ok.y, `${label} 确认`);
  await page.waitForTimeout(ri(2500, 3500));
}

async function setCover34(page, file) {
  log("STEP 设置 3:4 封面（个人主页卡片）");
  const btn = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const w = root.querySelector(".vertical-cover-wrap");
    if (!w) return null;
    const e = w.querySelector(".edit-btn") || w;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!btn) throw new Error("找不到 3:4 封面的「编辑」");

  await humanClick(page, btn.x, btn.y, "3:4 编辑");
  await waitFor(
    page,
    "3:4 封面弹窗",
    () => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      if (!root) return false;
      return [...root.querySelectorAll(".weui-desktop-dialog")].some((e) => {
        if (e.getBoundingClientRect().width < 100) return false;
        const t = ((e.querySelector(".weui-desktop-dialog__title") || {}).innerText || "").trim();
        return t.includes("个人主页卡片");
      });
    },
    { timeout: 20000 }
  );
  await page.waitForTimeout(ri(1200, 1800));
  await fillCoverDialog(page, file, "3:4");
  log("  3:4 已生效");
}

async function setCover43(page, file) {
  log("STEP 设置 4:3 封面（分享卡片）");
  // ⚠️ 4:3 的 .edit-btn 是 pointer-events:none，点它没用。
  // 正确做法：hover 封面图本体 → 点封面图本体 → 弹「使用此素材作为封面?」→ 点「直接编辑」
  const img = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const w = root.querySelector(".horizon-cover-wrap");
    if (!w) return null;
    w.scrollIntoView({ block: "center" });
    const r = w.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + 40) };
  });
  if (!img) throw new Error("找不到 4:3 封面（.horizon-cover-wrap）");

  await page.mouse.move(img.x - ri(20, 34), img.y - ri(12, 20));
  await page.waitForTimeout(ri(200, 300));
  await page.mouse.move(img.x, img.y);
  await page.waitForTimeout(ri(700, 950));
  await page.mouse.click(img.x, img.y);
  await page.waitForTimeout(ri(2000, 2800));

  const edit = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const b = [...root.querySelectorAll("button")].find(
      (e) => (e.innerText || "").trim() === "直接编辑" && e.getBoundingClientRect().width > 0
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!edit) throw new Error("4:3 封面没弹出「使用此素材作为封面?」浮层（没找「直接编辑」）");

  await humanClick(page, edit.x, edit.y, "直接编辑");
  await waitFor(
    page,
    "4:3 封面弹窗",
    () => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      if (!root) return false;
      return [...root.querySelectorAll(".weui-desktop-dialog")].some((e) => {
        if (e.getBoundingClientRect().width < 100) return false;
        const t = ((e.querySelector(".weui-desktop-dialog__title") || {}).innerText || "").trim();
        return t.includes("分享卡片");
      });
    },
    { timeout: 20000 }
  );
  await page.waitForTimeout(ri(1200, 1800));
  await fillCoverDialog(page, file, "4:3");
  log("  4:3 已生效");
}

/* ------------------------------------------------------------------ *
 * 4. 描述 + 话题
 * ------------------------------------------------------------------ */

/**
 * 视频号的话题必须靠「逐字输入 + 空格收尾」才会变成 span.topic。
 * 直接 paste 一整段带 #xxx 的文本不会触发识别，只会留下纯文本 #xxx；
 * 而输入 # 后立刻接正文，会把正文首段整段吞成话题（"#AI工具怎么操作很快会过时"）。
 * 所以：正文 paste → 换行 → 逐个话题 type + space。
 */
async function setDescription(page) {
  log("STEP 填写描述");

  const box = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = root.querySelector(".input-editor");
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + 40), y: Math.round(r.y + r.height / 2) };
  });
  if (!box) throw new Error("找不到描述编辑器 .input-editor");

  await humanClick(page, box.x, box.y, "描述框");
  await page.waitForTimeout(ri(600, 900));

  /**
   * 清空描述框，并**确认真的清空了**再粘贴。
   *
   * ⚠️ 2026-12-11 实踩：新建页有时会**预填一行默认标题**（来自上一次的短标题/标题），
   * 这时 `Meta+A` + `Backspace` 偶尔只清掉一部分（ProseMirror 的全选时机问题），
   * 于是新标题粘上去就变成「旧标题 + 新标题」两行，页面上看着像两行标题。
   *
   * EP12 / EP05 首发就是这样出了双行标题——描述长度 117/122 字，其中约 20 字是旧标题。
   * 所以这里必须回读长度，非 0 就重来，最多 3 次；3 次还清不掉就抛错，
   * 绝不能在没清干净的编辑器上继续粘贴。
   */
  const readLen = () =>
    page.evaluate(() => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      const e = root?.querySelector(".input-editor");
      return e ? (e.innerText || "").trim().length : -1;
    });

  let cleared = -1;
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.keyboard.press("Meta+A");
    await page.waitForTimeout(ri(250, 400));
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(ri(500, 800));
    cleared = await readLen();
    if (cleared === 0) break;
    if (attempt < 2) {
      log(`  描述框未清空（残留 ${cleared} 字），重试 ${attempt + 2}/3`);
      await page.mouse.click(box.x, box.y);
      await page.waitForTimeout(ri(500, 800));
    }
  }
  if (cleared !== 0) {
    throw new Error(
      `描述框清不干净（残留 ${cleared} 字），继续粘贴会产生双标题，已中止。` +
        `请人工打开发表页看看编辑器里预填了什么。`
    );
  }

  // 正文（末尾留空行，话题另起）
  await page.keyboard.paste(DESC.replace(/\s+$/, "") + "\n\n");
  await page.waitForTimeout(ri(1500, 2200));

  /**
   * 粘贴后立刻校验「标题只有一行」。
   * 万一清空没彻底、或编辑器把标题行复制了一遍，这里能在话题输入前就抓到，
   * 而不是等发出去以后在列表页看到双行标题。见上面清空逻辑的注释。
   */
  {
    const head = await page.evaluate(() => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      const e = root?.querySelector(".input-editor");
      const lines = (e?.innerText || "")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      return { lines: lines.slice(0, 3), count: lines.length, all: lines.slice(0, 5) };
    });
    const descLines = DESC.split("\n").map((s) => s.trim()).filter(Boolean);
    const wantFirst = descLines[0] || "";
    if (head.lines[0] !== wantFirst) {
      throw new Error(
        `描述首行不对。期望「${wantFirst}」，实际「${head.lines[0]}」——` +
          `编辑器里可能残留了旧标题（双标题）。已中止，去页面确认。`
      );
    }
    // 描述本身只要一行标题时（「标题 + 标签」写法），粘贴后就不该多出任何非空行
    if (descLines.length === 1 && head.count > 1) {
      throw new Error(
        `描述只有一行标题，页面上却出现 ${head.count} 行 → ${JSON.stringify(
          head.all
        )}。多半是旧标题没清干净，已中止。`
      );
    }
  }

  // 话题逐个输入
  const okTags = [];
  const failedTags = [];
  for (const tg of HASHTAGS) {
    const want = tg.startsWith("#") ? tg : "#" + tg;
    const before = await page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      const e = root.querySelector(".input-editor");
      return e ? e.querySelectorAll("span.topic").length : 0;
    });
    await typeSlow(page, want, { min: 100, max: 175 });
    await page.waitForTimeout(ri(600, 950));
    await page.keyboard.type(" ");
    await page.waitForTimeout(ri(500, 800));

    const after = await page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      const e = root.querySelector(".input-editor");
      return e
        ? [...e.querySelectorAll("span.topic")].map((x) => (x.innerText || "").trim())
        : [];
    });
    if (after.length > before && after.includes(want)) okTags.push(want);
    else failedTags.push(want);
  }

  const st = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = root.querySelector(".input-editor");
    return {
      len: e ? (e.innerText || "").trim().length : 0,
      topics: e ? [...e.querySelectorAll("span.topic")].map((x) => (x.innerText || "").trim()) : [],
      text: e ? (e.innerText || "").trim() : "",
    };
  });
  log("  描述", st.len, "字");
  log("  话题", okTags.length, "个成功", okTags.join(" "));
  if (failedTags.length) log("  话题失败（多半被吞进正文了，看 references §4 修）:", failedTags.join(" "));
  return { ...st, okTags, failedTags };
}

/* ------------------------------------------------------------------ *
 * 5. 短标题（上限 10 字）
 * ------------------------------------------------------------------ */

async function setShortTitle(page, text) {
  if (!text) {
    log("STEP 短标题（未指定，跳过）");
    return null;
  }
  log("STEP 短标题", text);

  const box = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("短标题")
    );
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + 100), y: Math.round(r.y + r.height / 2) };
  });
  if (!box) throw new Error("找不到短标题输入框");

  await humanClick(page, box.x, box.y, "短标题框");
  await page.waitForTimeout(ri(500, 800));
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(300);
  await typeSlow(page, text, { min: 55, max: 110 });
  await page.waitForTimeout(ri(800, 1200));

  const got = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("短标题")
    );
    return e ? e.value : null;
  });
  if (got !== text) throw new Error(`短标题没填上：${got}（上限 10 字）`);
  log("  短标题", got);
  return got;
}

/* ------------------------------------------------------------------ *
 * 6. 合集
 * ------------------------------------------------------------------ */

async function setAlbum(page, name) {
  log("STEP 加入合集", name);

  /**
   * ⚠️ 每次尝试都必须**重新量坐标**，不能复用第一次的 box。
   *
   * 2026-12-14 实踩：短标题只有 5 个字时，输入框失焦后页面弹出一行红字
   * 「标题至少6个字」，那行提示把下面的「添加到合集 / 链接 / 活动」整段**下推 18px**。
   * 量好的 (1392,470) 在点击发生时已经变成空白处 → 下拉没打开 → 重试又用同一个旧坐标
   * → 三次全错。日志上看起来是「下拉展开后一直没有选项」，跟真实原因毫无关系。
   *
   * 所以：① 坐标在每次点击前重算；② 失败重试时也重算。
   */
  const measure = () =>
    page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      const e = root.querySelector(".post-album-wrap");
      if (!e) return null;
      e.scrollIntoView({ block: "center" });
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.x + 60), y: Math.round(r.y + r.height / 2) };
    });

  let box = await measure();
  if (!box) throw new Error("找不到「添加到合集」");

  /**
   * ⚠️ 2026-12-14 实踩：原来只要 `.common-option-list-wrap.option-list-wrap`
   * **存在**就判展开成功，但容器是先挂上的、选项后填，那一刻 8 个 `.option-item`
   * 宽度全是 0 → 下面的 `width > 100` 过滤把它们全滤掉 → 报「合集不在下拉里。可选: 」
   * （可选列表为空，就是这个症状）。EP13 因此白传了一次 386MB。
   *
   * 正确条件是**目标项真的渲染出来了**：容器里至少有一个带宽度、且文字是目标合集的项。
   */
  const listReady = (want) => {
    const root = document.querySelector("wujie-app")?.shadowRoot;
    if (!root) return false;
    const list = root.querySelector(".common-option-list-wrap.option-list-wrap");
    if (!list) return false;
    const items = [...list.querySelectorAll(".option-item")].filter(
      (e) => e.getBoundingClientRect().width > 100
    );
    if (!items.length) return false;
    return items.some((e) => {
      const t = (e.innerText || "").trim().split("\n")[0].trim();
      return t === want || t.startsWith(want);
    });
  };

  let opened = false;
  for (let attempt = 0; attempt < 3 && !opened; attempt++) {
    box = await measure(); // ← 关键：每轮重新量
    await humanClick(page, box.x, box.y, attempt ? "重新展开合集下拉" : "展开合集下拉");
    try {
      await waitFor(page, "合集下拉展开且有选项", () => {
        const root = document.querySelector("wujie-app")?.shadowRoot;
        if (!root) return false;
        const list = root.querySelector(".common-option-list-wrap.option-list-wrap");
        if (!list) return false;
        const items = [...list.querySelectorAll(".option-item")].filter(
          (e) => e.getBoundingClientRect().width > 100
        );
        return items.length > 0;
      }, { timeout: 8000 });
      opened = true;
    } catch {
      if (attempt < 2) {
        log(`  合集下拉没出选项，重新展开 ${attempt + 2}/3`);
        // 先点空白收一下，避免上一轮其实开着只是没渲染
        await page.mouse.click(700, 300);
        await page.waitForTimeout(ri(600, 1000));
      }
    }
  }
  if (!opened) {
    throw new Error(
      "合集下拉展开后一直没有选项（8s×3，每轮已重算坐标）。" +
        "若页面顶部有红色校验提示（如「标题至少6个字」），多半是它把版式推下去了。"
    );
  }
  await page.waitForTimeout(ri(800, 1400));

  // 先在 list 内部把目标项滚到可见区，再量坐标
  const hit = await page.evaluate((want) => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const list = root.querySelector(".common-option-list-wrap.option-list-wrap");
    if (!list) return { err: "找不到下拉容器" };
    const items = [...list.querySelectorAll(".option-item")].filter(
      (e) => e.getBoundingClientRect().width > 100
    );
    if (!items.length) return { err: "下拉容器在、但一个可点选项都没有（宽度全是 0）" };
    const it = items.find((e) => {
      const t = (e.innerText || "").trim().split("\n")[0].trim();
      return t === want || t.startsWith(want);
    });
    if (!it) return { err: "not-found", all: items.map((e) => (e.innerText || "").trim().split("\n")[0]) };
    const lr = list.getBoundingClientRect();
    const ir = it.getBoundingClientRect();
    const offset = ir.top - lr.top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - lr.height / 2 + ir.height / 2);
    const ir2 = it.getBoundingClientRect();
    return { ok: true, x: Math.round(ir2.x + 100), y: Math.round(ir2.y + ir2.height / 2) };
  }, name);

  if (!hit.ok) {
    throw new Error(
      hit.all && hit.all.length
        ? `合集「${name}」不在下拉里。可选: ${hit.all.join(" / ")}`
        : hit.err
    );
  }

  await humanClick(page, hit.x, hit.y, "选择合集 " + name);
  await page.waitForTimeout(ri(2000, 2600));
  // 点空白处收起下拉
  await humanClick(page, 700, 300, "点空白收起");
  await page.waitForTimeout(ri(1000, 1500));

  const got = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = root.querySelector(".post-album-display");
    return e ? (e.innerText || "").trim() : null;
  });
  if (!got || !got.includes(name)) {
    throw new Error(`合集没选上：当前是「${got}」，期望「${name}」`);
  }
  log("  合集", got);
  return got;
}

/* ------------------------------------------------------------------ *
 * 6.5 链接 → 付费合集·课程
 * ------------------------------------------------------------------ */

/**
 * 「链接」区是两级联动，和合集完全不是一套控件：
 *
 *   1. 点 .link-display-wrap（显示「选择链接」）→ 展开 .link-list-options
 *      里面是固定的 7 个 .link-option-item：公众号文章 / 会员专区 / 红包封面 /
 *      付费合集·课程 / 商品 / 小游戏 / 小程序短剧
 *   2. 点「付费合集·课程」→ 下方长出二级选择框 .link-input-wrap
 *      （placeholder「选择需要添加的课程」）
 *   3. 点它 → 弹 weui-desktop-dialog「选择需要关联的课程」
 *      副标题「仅能选择已经上架的课程」，列表是 .dialog-wrap .list .item
 *      每项：img.cover + .title（课程名）+ .desc-wrap（31节课 / 1人兑换）
 *      点 item 即选中，弹窗自动关闭（没有确认按钮）
 *   4. 回读：一级 .choosen-link-wrap 显示「付费合集·课程」，
 *      二级 .link-input-wrap .choose-content .name 显示课程名
 *
 * ⚠️ 不要用 .weui-desktop-dialog 直接找弹窗就点——页面上还常驻着
 *    「保存草稿 / 手机预览 / 发表」三组 popover，必须先按标题筛。
 */
async function setLinkCourse(page, courseName, typeName) {
  log("STEP 链接 →", typeName, "→", courseName);

  const hit = async (sel, filter) =>
    page.evaluate(
      ({ s, f }) => {
        const root = document.querySelector("wujie-app").shadowRoot;
        let els = [...root.querySelectorAll(s)].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 5 && r.height > 5;
        });
        if (f) els = els.filter((e) => (e.innerText || "").includes(f));
        const e = els[0];
        if (!e) return null;
        e.scrollIntoView({ block: "center", inline: "nearest" });
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      },
      { s: sel, f: filter }
    );

  // 1. 展开一级下拉
  const disp = await hit(".link-display-wrap");
  if (!disp) throw new Error("找不到「链接」选择框 .link-display-wrap");
  await humanClick(page, disp.x, disp.y, "展开链接类型");
  await waitFor(
    page,
    "链接下拉展开",
    () => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      if (!root) return false;
      const l = root.querySelector(".link-list-options");
      return !!(l && getComputedStyle(l).display !== "none"
        && l.querySelectorAll(".link-option-item").length > 0);
    },
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(800, 1300));

  // 2. 点「付费合集·课程」
  const opt = await hit(".link-option-item", typeName);
  if (!opt) {
    const all = await page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      return [...root.querySelectorAll(".link-option-item")].map((e) => (e.innerText || "").trim());
    });
    throw new Error(`链接类型里没有「${typeName}」。可选: ${all.join(" / ")}`);
  }
  await humanClick(page, opt.x, opt.y, typeName);
  await page.waitForTimeout(ri(1800, 2400));

  // 3. 点二级「选择需要添加的课程」
  const picker = await hit(".link-input-wrap");
  if (!picker) throw new Error("选完「" + typeName + "」后没出现课程选择框 .link-input-wrap");
  await humanClick(page, picker.x, picker.y, "打开课程列表");

  const DIALOG_FINDER = (want) => {
    const root = document.querySelector("wujie-app")?.shadowRoot;
    if (!root) return null;
    return (
      [...root.querySelectorAll(".weui-desktop-dialog")].find(
        (e) => e.getBoundingClientRect().width > 200 && ((e.innerText || "").includes(want))
      ) || null
    );
  };

  await waitFor(
    page,
    "课程选择弹窗",
    () => {
      const root = document.querySelector("wujie-app")?.shadowRoot;
      if (!root) return false;
      return [...root.querySelectorAll(".weui-desktop-dialog")].some(
        (e) => e.getBoundingClientRect().width > 200 && (e.innerText || "").includes("选择需要关联的课程")
      );
    },
    { timeout: 20000 }
  );
  await page.waitForTimeout(ri(1500, 2200));

  // 4. 在弹窗里按课程名点 item
  const item = await page.evaluate((want) => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const dlg = [...root.querySelectorAll(".weui-desktop-dialog")].find(
      (e) => e.getBoundingClientRect().width > 200 && (e.innerText || "").includes("选择需要关联的课程")
    );
    if (!dlg) return { err: "弹窗不见了" };
    // 弹窗里有多个 .dialog-wrap（其他类型各有一个 display:none 的），只认可见那个
    const wrap = [...dlg.querySelectorAll(".dialog-wrap")].find(
      (e) => getComputedStyle(e).display !== "none"
    );
    if (!wrap) return { err: "弹窗里没有可见的列表容器" };
    const items = [...wrap.querySelectorAll(".item")].filter(
      (e) => e.getBoundingClientRect().width > 100
    );
    const t = items.find((e) => {
      const title = (e.querySelector(".title") || {}).innerText || "";
      return title.trim() === want;
    }) || items.find((e) => (e.innerText || "").includes(want));
    if (!t) {
      return {
        err: "not-found",
        all: items.map((e) => ((e.querySelector(".title") || {}).innerText || "").trim()),
      };
    }
    // 点标题文字处，避开右侧可能存在的按钮
    const r = t.getBoundingClientRect();
    return { ok: true, x: Math.round(r.x + Math.min(300, r.width * 0.3)), y: Math.round(r.y + r.height / 2) };
  }, courseName);

  if (!item.ok) {
    throw new Error(
      item.all
        ? `课程「${courseName}」不在列表里。可选: ${item.all.join(" / ")}（只能选已上架的课程）`
        : item.err
    );
  }

  await humanClick(page, item.x, item.y, courseName);
  await page.waitForTimeout(ri(2000, 2800));

  // 5. 回读两级状态
  const got = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const row = root.querySelector(".post-with-link");
    if (!row) return null;
    const type = row.querySelector(".choosen-link-wrap");
    const pick = row.querySelector(".link-input-wrap");
    const name = row.querySelector(".link-input-wrap .choose-content .name");
    return {
      type: type ? (type.innerText || "").trim() : null,
      course: name ? (name.innerText || "").trim() : (pick ? (pick.innerText || "").trim() : null),
      rowText: (row.innerText || "").replace(/\s+/g, " ").trim(),
    };
  });

  if (!got || !got.type || !got.type.includes(typeName)) {
    throw new Error(`链接类型没设上：当前是「${got && got.type}」，期望「${typeName}」`);
  }
  if (!got.course || !got.course.includes(courseName)) {
    throw new Error(`课程没挂上：当前是「${got.course}」，期望「${courseName}」`);
  }
  log("  链接", got.rowText);
  return { type: got.type, course: got.course };
}

/* ------------------------------------------------------------------ *
 * 7. 定时发表
 * ------------------------------------------------------------------ */

async function setSchedule(page, s) {
  log("STEP 定时发表", `${s.date} ${s.time}`);

  // 点「定时」radio
  const radio = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("span.weui-desktop-form__check-content")].find(
      (x) => (x.innerText || "").trim() === "定时" && x.getBoundingClientRect().width > 0
    );
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!radio) throw new Error("找不到「定时」radio");

  await humanClick(page, radio.x, radio.y, "定时");
  await page.waitForTimeout(ri(2000, 2800));

  // 打开日期面板
  const dtBox = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("发表时间")
    );
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + 60), y: Math.round(r.y + r.height / 2) };
  });
  if (!dtBox) throw new Error("找不到「发表时间」输入框");
  await humanClick(page, dtBox.x, dtBox.y, "打开日期面板");
  await page.waitForTimeout(ri(2000, 2800));

  // 点日号：按 s.date 的 day 找非 faded 的格子
  const day = String(parseInt(s.date.split("-")[2], 10));
  const cell = await page.evaluate((wantDay) => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const panel = root.querySelector(".weui-desktop-picker__panel__bd");
    if (!panel) return { err: "日历没展开" };
    for (const tr of panel.querySelectorAll("tbody tr")) {
      for (const td of tr.querySelectorAll("td")) {
        const t = (td.innerText || "").trim();
        const a = td.querySelector("a");
        if (t === wantDay && a && !String(a.className).includes("faded")) {
          const r = td.getBoundingClientRect();
          return { ok: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        }
      }
    }
    return { err: `日历里找不到可选的 ${wantDay} 号（可能超出可排期范围）` };
  }, day);
  if (!cell.ok) throw new Error(cell.err);

  await humanClick(page, cell.x, cell.y, `${day} 号`);
  await page.waitForTimeout(ri(1500, 2200));

  // 时间：底部「时间」输入框可直接改值
  const tBox = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("请选择时间")
    );
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!tBox) throw new Error("找不到时间输入框（日期面板底部）");

  await humanClick(page, tBox.x, tBox.y, "时间框");
  await page.waitForTimeout(ri(500, 800));
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(300);
  await typeSlow(page, s.time, { min: 70, max: 130 });
  await page.waitForTimeout(ri(1000, 1500));
  await page.keyboard.press("Enter");
  await page.waitForTimeout(ri(1200, 1800));
  await humanClick(page, 700, 300, "点空白收起面板");
  await page.waitForTimeout(ri(1000, 1500));

  const got = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const e = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("发表时间")
    );
    return e ? e.value : null;
  });
  const want = `${s.date} ${s.time}`;
  if (!got || !got.includes(s.date) || !got.includes(s.time)) {
    throw new Error(`定时时间没设对：得到「${got}」，期望「${want}」`);
  }
  log("  定时", got);
  return got;
}

/* ------------------------------------------------------------------ *
 * 8. 提交前核对
 * ------------------------------------------------------------------ */

async function checkAll(page) {
  const st = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const ed = root.querySelector(".input-editor");
    const shortI = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("短标题")
    );
    const dtI = [...root.querySelectorAll("input.weui-desktop-form__input")].find((x) =>
      (x.placeholder || "").includes("发表时间")
    );
    const alb = root.querySelector(".post-album-display");
    const v = root.querySelector(".vertical-cover-wrap img");
    const h = root.querySelector(".horizon-cover-wrap img");
    const body = root.body || root.querySelector("body");
    const linkRow = root.querySelector(".post-with-link");
    const linkType = root.querySelector(".post-with-link .choosen-link-wrap");
    const linkCourse = root.querySelector(".post-with-link .link-input-wrap .choose-content .name");
    return {
      descLen: ed ? (ed.innerText || "").trim().length : 0,
      descText: ed ? (ed.innerText || "").trim() : "",
      topics: ed ? [...ed.querySelectorAll("span.topic")].map((x) => (x.innerText || "").trim()) : [],
      shortTitle: shortI ? shortI.value : null,
      dateTime: dtI ? dtI.value : null,
      album: alb ? (alb.innerText || "").trim() : null,
      linkType: linkType ? (linkType.innerText || "").trim() : null,
      linkCourse: linkCourse ? (linkCourse.innerText || "").trim() : null,
      linkRow: linkRow ? (linkRow.innerText || "").replace(/\s+/g, " ").trim() : null,
      cover34: v ? v.src : null,
      cover43: h ? h.src : null,
      pageText: body ? body.innerText.slice(0, 200) : "",
    };
  });
  return st;
}

/* ------------------------------------------------------------------ *
 * 9. 提交
 * ------------------------------------------------------------------ */

/**
 * 抓「真正提交出去的请求体」。
 *
 * ⚠️ 为什么必须抓：页面回读（`.choose-content .name`）只证明**表单当时**是填好的，
 * 不证明**提交体里带着 component**。2026-12-12 那条 EP01 就是这样——回读一切正常、
 * 结果 published:true，但事后 post_list 里 `desc.component` 是 null，
 * 课程入口根本没挂上，用户只能手动去补。
 *
 * 唯一可信判据是提交请求体里 `objectDesc.component.title` 等于课程名。
 *
 * ⚠️ 为什么不用 CDP 的 Network 事件：**提交成功后页面会跳回 post/list，
 * 一跳转 CDP 缓冲的事件就没了**，`page.events()` 读回来是空的
 * （2026-12-14 实测：日志「没能抓到提交请求体（没抓到提交请求）」就是这个原因，
 *  而请求其实带得好好的）。改成在页面里 hook `fetch` / `XMLHttpRequest`，
 * 把命中 objectDesc 的请求体写进 **localStorage**——同源跨导航仍然在。
 */
const SUBMIT_PROBE_KEY = "__wx_submit_probe";

async function armSubmitCapture(page) {
  try {
    await page.evaluate((key) => {
      /**
       * ⚠️ 必须装在**子应用 iframe 内部**，不能装在外层 window。
       *
       * 视频号创作中心是 wujie 微前端：整页在 <wujie-app>.shadowRoot 里，
       * 真正的子应用跑在同源 iframe[name="content"]（`/micro/content/...`）中。
       * 所有业务请求都是**那个 iframe 的 window** 发出去的，
       * 外层 window 上一枪也打不到（2026-12-14 实测：装外层，探针永远是空）。
       *
       * 也不能只靠 page.reload() 后重新注入——reload 会清掉 iframe 内部的钩子，
       * 所以注入时机必须在「页面已经进编辑页、但还没点发表」之间。
       */
      const wins = [];
      try {
        const f = document.querySelector('iframe[name="content"]');
        if (f && f.contentWindow) wins.push(f.contentWindow);
      } catch {}
      wins.push(window);

      for (const w of wins) {
        try {
          if (w.__wxProbeArmed) continue;
          w.__wxProbeArmed = true;
          // localStorage 用外层同源存储即可（wujie 的 iframe 与主应用同源，
          // 即便不同源，下面也回退到外层存）
          const store = (() => {
            try {
              w.localStorage.getItem(key);
              return w.localStorage;
            } catch {
              try {
                return localStorage;
              } catch {
                return null;
              }
            }
          })();
          if (store) {
            try {
              store.removeItem(key);
            } catch {}
          }

          const save = (url, body) => {
            if (!body || typeof body !== "string") return;
            if (!body.includes("objectDesc")) return;
            try {
              const payload = JSON.stringify({ url: String(url), body, at: Date.now() });
              if (store) store.setItem(key, payload);
              try {
                localStorage.setItem(key, payload);
              } catch {}
            } catch {}
          };
          // fetch
          if (w.fetch) {
            const orig = w.fetch;
            w.fetch = function (input, init) {
              try {
                save((input && input.url) || input, init && init.body);
              } catch {}
              return orig.apply(this, arguments);
            };
          }
          // XHR
          if (w.XMLHttpRequest) {
            const send = w.XMLHttpRequest.prototype.send;
            w.XMLHttpRequest.prototype.send = function (body) {
              try {
                save(this.__wxUrl || "", body);
              } catch {}
              return send.apply(this, arguments);
            };
            const open = w.XMLHttpRequest.prototype.open;
            w.XMLHttpRequest.prototype.open = function (method, url) {
              try {
                this.__wxUrl = url;
              } catch {}
              return open.apply(this, arguments);
            };
          }
        } catch {}
      }
      return true;
    }, SUBMIT_PROBE_KEY);
    return true;
  } catch (e) {
    log("  ⚠️ 提交体探针注入失败（不影响发布，但无法校验课程）:", e.message);
    return false;
  }
}

/** 从 localStorage 探针里读回提交体，判断 component 是否等于课程名 */
async function readSubmitPayload(page, courseName) {
  let raw = null;
  try {
    // 两边都读：探针主要写进 iframe 的 localStorage；保险起见也看外层主窗口
    raw = await page.evaluate((key) => {
      const tryGet = (store) => {
        try {
          return store && store.getItem(key);
        } catch {
          return null;
        }
      };
      try {
        const f = document.querySelector('iframe[name="content"]');
        if (f && f.contentWindow) {
          const v = tryGet(f.contentWindow.localStorage);
          if (v) return v;
        }
      } catch {}
      return tryGet(localStorage);
    }, SUBMIT_PROBE_KEY);
  } catch (e) {
    return { found: false, err: e.message };
  }
  if (!raw) return { found: false, err: "探针没记录到含 objectDesc 的提交请求" };

  let probe;
  try {
    probe = JSON.parse(raw);
  } catch {
    return { found: false, err: "探针内容不是合法 JSON" };
  }

  let j;
  try {
    j = JSON.parse(probe.body);
  } catch {
    return { found: false, err: "提交体不是 JSON" };
  }

  /**
   * ⚠️ 层级是 `postReq.objectDesc`，不是顶层 `objectDesc`（2026-12-14 实测）。
   * finder_update_post_info 的真实结构：
   *   { displayDraftId, postReq: { objectType, originalFlag, topics,
   *                                objectDesc: { media, shortTitle, description, component ... },
   *                                effectiveTime, objectId, ... } }
   * 早先只读顶层，结果拿到的 desc 是 null，于是误报「提交体里没有 objectDesc」
   * ——而其实课程带得好好的。
   */
  const j2 = (j && j.postReq) || j || {};
  const desc = j2.objectDesc || j2.desc || (j2.object && j2.object.desc) || null;
  if (!desc) {
    return { found: false, err: "提交体里没有 objectDesc（含 postReq 层）", url: probe.url };
  }
  const comp = desc.component || null;
  const title = comp && comp.title;
  log("  提交体 component =", title || "null");
  if (courseName) {
    return {
      found: true,
      component: comp,
      url: probe.url,
      // 顺带记录原创与定时，便于事后核对（这两项也是「静默丢失」高发区）
      originalFlag: j2.originalFlag,
      effectiveTime: j2.effectiveTime,
      mismatch: !(title && title.includes(courseName)),
    };
  }
  return {
    found: true,
    component: comp,
    url: probe.url,
    originalFlag: j2.originalFlag,
    effectiveTime: j2.effectiveTime,
  };
}

async function submit(page, declareOriginal) {
  log("STEP 发表");

  // 先开监听再点，才能抓到真正提交出去的那一次请求
  const captureOn = await armSubmitCapture(page);

  const btn = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const b = [...root.querySelectorAll("button")].find(
      (e) => (e.innerText || "").trim() === "发表" && e.getBoundingClientRect().width > 0
    );
    if (!b) return null;
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!btn) throw new Error("找不到「发表」按钮");

  await humanClick(page, btn.x, btn.y, "发表");
  await page.waitForTimeout(ri(4000, 5500));

  // 原创弹窗是两层的：
  //   第 1 层「声明原创的视频有机会获得广告分成」→ 直接发表 / 声明原创
  //   第 2 层「原创权益」→ 勾同意 → 声明原创
  // 关完弹窗后不会自动提交，必须【再点一次发表】。
  let declared = false;
  for (let k = 0; k < 5; k++) {
    const dlg = await page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      const d = [...root.querySelectorAll(".weui-desktop-dialog")].filter(
        (e) => e.getBoundingClientRect().width > 100
      )[0];
      if (!d) return null;
      const title = ((d.querySelector(".weui-desktop-dialog__title") || {}).innerText || "").trim();
      const btns = [...d.querySelectorAll("button")]
        .filter((e) => e.getBoundingClientRect().width > 10)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { t: (e.innerText || "").trim(), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        });
      const cb = d.querySelector("input.ant-checkbox-input");
      const cbr = cb ? cb.getBoundingClientRect() : null;
      return {
        title,
        btns,
        hasCb: !!cb,
        cbChecked: cb ? cb.checked : null,
        cb: cbr ? { x: Math.round(cbr.x + cbr.width / 2), y: Math.round(cbr.y + cbr.height / 2) } : null,
      };
    });

    if (!dlg) break;
    log("  弹窗：", dlg.title);

    if (!declareOriginal) {
      const skip = dlg.btns.find((b) => b.t === "直接发表") || dlg.btns.find((b) => b.t === "取消");
      if (skip) {
        await humanClick(page, skip.x, skip.y, skip.t);
        await page.waitForTimeout(ri(3000, 4000));
      }
      continue;
    }

    if (dlg.hasCb && !dlg.cbChecked && dlg.cb) {
      await humanClick(page, dlg.cb.x, dlg.cb.y, "勾选同意条款");
      await page.waitForTimeout(ri(1200, 1800));
      continue;
    }
    const go = dlg.btns.find((b) => b.t === "声明原创");
    if (!go) {
      log("  没有「声明原创」按钮，可能是其它确认框，尝试取消");
      const cancel = dlg.btns.find((b) => b.t === "取消");
      if (cancel) await humanClick(page, cancel.x, cancel.y, "取消");
      await page.waitForTimeout(ri(2000, 3000));
      continue;
    }
    await humanClick(page, go.x, go.y, "声明原创");
    declared = true;
    await page.waitForTimeout(ri(5000, 6500));
  }

  // 关键：弹窗关掉后再点一次发表才真正提交
  await page.waitForTimeout(ri(1500, 2500));
  const again = await page.evaluate(() => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const b = [...root.querySelectorAll("button")].find(
      (e) => (e.innerText || "").trim() === "发表" && e.getBoundingClientRect().width > 0
    );
    if (!b) return null;
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });

  if (again && (await page.evaluate(() => location.href)).includes("post/create")) {
    log("  再点一次发表（原创弹窗关闭后不会自动提交）");
    await humanClick(page, again.x, again.y, "发表（二次）");
  }

  // 成功信号：跳到列表页，或页面上出现「已发表」
  await waitFor(
    page,
    "发表成功",
    () => {
      if (!location.href.includes("post/create")) return true;
      const root = document.querySelector("wujie-app")?.shadowRoot;
      const body = root ? root.body || root.querySelector("body") : null;
      return body ? /已发表|发表成功/.test(body.innerText) : false;
    },
    { timeout: 120000, interval: 2000 }
  );
  log("  已发表");

  // 提交体校验：这才是「课程到底有没有跟着发出去」的唯一硬证据。
  // ⚠️ 这里只记录 + 告警，不抛错——视频已经发出去了，抛错会诱导重发。
  let payload = null;
  if (captureOn) {
    await page.waitForTimeout(ri(1500, 2500));
    payload = await readSubmitPayload(page, LINK_COURSE);
    if (!payload.found) {
      log("  ⚠️ 没能抓到提交请求体（" + (payload.err || "未知") + "），课程需人工复核");
      if (payload.seenUrls && payload.seenUrls.length) {
        log("     看到的请求:", payload.seenUrls.join(" | "));
      }
    } else if (LINK_COURSE && payload.mismatch) {
      log(
        "  ❌ 提交体里没有课程（component=" +
          (payload.component ? payload.component.title : "null") +
          "），期望「" + LINK_COURSE + "」——课程入口没挂上！"
      );
    } else {
      log("  ✅ 提交体已带课程:", payload.component && payload.component.title);
    }
  }
  return { declared, payload };
}

/**
 * 收尾。⚠️ 不要用 `finish({ keep: [page] })`：
 *   - keep 里的页面会被**留给用户**，空间所有权随之从 agent 转成 user
 *   - 而这种「因为有保留页所以在用户手里」的空间，finish 后续不会再关它
 *   - 结果每跑一次就永久多一个空间（本次实测一次排查攒了 6 个）
 * 发布/核对都做完后已经没有保留页面的必要，一律 keep: [] 真正关掉。
 * 需要人接手时才用 handOff()，那是另一套语义。
 */
async function closeSpace(task) {
  try {
    const r = await task.finish({ keep: [] });
    if (r && r.closedSpace) log("已关闭浏览器空间", task.spaceId);
    else log("空间未关闭（有保护页）", JSON.stringify(r));
    return r;
  } catch (e) {
    log("关闭空间失败（不影响发布结果）:", e.message);
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 10. 回列表核对
 * ------------------------------------------------------------------ */

/**
 * ⚠️ 视频号列表**不显示 title**，卡片上只有正文（描述）的前几行 + 话题 + 状态。
 * 拿 title 去 indexOf 永远找不到，card 会一直是 null。
 * 所以用三把钥匙依次试：短标题 → 正文首句 → 话题串。
 * 另外「将于YYYY年M月D日 HH:MM发表」是定时成功的硬信号，单独抽出来。
 */
async function verifyManage(page, keys, options = {}) {
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  log("STEP 核对内容管理");
  await page.goto(WX.manage, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(ri(6000, 8000));

  const st = await page.evaluate(({ keys, windowFrom, windowTo }) => {
    const root = document.querySelector("wujie-app").shadowRoot;
    const body = root.body || root.querySelector("body");
    const t = (body ? body.innerText : "").replace(/\s+/g, " ");
    const m = t.match(/视频\s*[（(]\s*(\d+)/);
    const total = m ? parseInt(m[1], 10) : null;
    const dateOf = (text) => {
      const dm = String(text || "").match(/(20\d{2})年(\d{1,2})月(\d{1,2})日\s*(?:(\d{1,2}):(\d{2}))?/);
      if (!dm) return null;
      return new Date(+dm[1], +dm[2] - 1, +dm[3], dm[4] ? +dm[4] : 12, dm[5] ? +dm[5] : 0).getTime();
    };
    const schedOf = (text) => {
      const sm = String(text || "").match(/将于\s*(\d{4}年\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})\s*发表/);
      return sm ? sm[1] : null;
    };
    if (windowFrom === null && windowTo === null) {
      // Normal post-submit verification: preserve the historical first-hit behavior.
      let idx = -1;
      let hitBy = null;
      for (const [label, key] of keys) {
        if (!key) continue;
        const i = t.indexOf(key);
        if (i >= 0) { idx = i; hitBy = label; break; }
      }
      const card = idx >= 0 ? t.slice(idx, idx + 400).replace(/\s+/g, " ") : null;
      return { total, card, hitBy, scheduledLabel: schedOf(t), matchedBy: hitBy, ambiguous: false, sameTitleCount: null };
    }
    // Delayed recheck: a title-only match is not enough. Count every
    // occurrence, apply the approved run window, and refuse ambiguous hits.
    const candidates = [];
    for (const [label, key] of keys) {
      if (!key) continue;
      let from = 0;
      for (let count = 0; count < 25; count += 1) {
        const i = t.indexOf(key, from);
        if (i < 0) break;
        if (!candidates.some((c) => Math.abs(c.start - i) < 12)) {
          const cardText = t.slice(i, i + 400).replace(/\s+/g, " ");
          candidates.push({ start: i, label, cardText, epoch: dateOf(cardText), dateLabel: cardText.slice(0, 0) });
        }
        from = i + Math.max(1, key.length);
      }
    }
    const inWindow = candidates.filter((c) => c.epoch !== null &&
      (windowFrom === null || c.epoch >= windowFrom) && (windowTo === null || c.epoch <= windowTo));
    let hit = null;
    let matchedBy = null;
    let ambiguous = false;
    if (inWindow.length === 1) { hit = inWindow[0]; matchedBy = "title-window"; }
    else if (inWindow.length > 1) { hit = inWindow[0]; matchedBy = "title-window-ambiguous"; ambiguous = true; }
    else if (candidates.length) matchedBy = "title-stale";
    const card = hit && !ambiguous ? hit.cardText : null;
    return {
      total, card, hitBy: hit ? hit.label : null, matchedBy, ambiguous,
      sameTitleCount: candidates.length,
      scheduledLabel: hit ? schedOf(hit.cardText) : null,
    };
  }, { keys, windowFrom, windowTo });

  log("  稿件数", st.total);
  if (st.card) log("  命中", st.hitBy, "→", st.card.slice(0, 220));
  else log("  首条 (没找到)");
  if (st.scheduledLabel) log("  定时", st.scheduledLabel, "发表");
  return st;
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */

/**
 * 打开（或复用）浏览器空间。
 *
 * ⚠️ 2026-12-14 实踩：这里原来只写了 `taskSpace(spaceName)`，**完全忽略 INPUT.spaceId**。
 * `--space <id>` 只是把 id 塞进 publish.json，脚本看都不看 → 每次都新建一个空空间
 * → 视频得重传一遍，「续跑」形同虚设。EP13 的 386MB 因此白传两次。
 * 现在按抖音/YouTube 那套 ownership 分支来认领已有空间。
 */
async function openTaskSpace(spaceName) {
  const id = INPUT.spaceId ?? null;
  if (id !== null && id !== undefined) {
    const entry = (await listTaskSpaces()).find((s) => s.id === id);
    if (entry) {
      log("  复用已有空间", id, entry.ownership);
      if (entry.ownership === "user") return await claimTaskSpace(id);
      if (entry.ownership === "agentDelegatedToUser") return await takeOverTaskSpace(id);
      return await taskSpace(id);
    }
    log("  ⚠️ --space", id, "对应的空间已不存在，改为新建");
  }
  return await taskSpace(spaceName, INPUT.profileId ? { profileId: INPUT.profileId } : {});
}

async function main() {
  const t0 = Date.now();
  const epTag = [INPUT.episode || "", (VIDEO || "").split("/").pop() || ""].filter(Boolean).join(" ");
  const spaceName = ("wechat publish " + epTag + " " + (TITLE || "").slice(0, 12)).trim();
  const task = await openTaskSpace(spaceName);
  log("TaskSpace", task.spaceId, "ownership:", task.ownership);

  let page = null;
  let step = "初始化";
  try {
    if (INPUT.verifyOnly) {
      // 只读复查：先实时核对账号，再只看内容管理列表；不进入投稿页。
      step = "核对";
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      page = (await task.pages())[0] || await task.newPage();
      const keys = [
        ["短标题", SHORT_TITLE],
        ["标题", TITLE],
        ["正文首句", DESC.replace(/\s+/g, " ").trim().slice(0, 16)],
        ["话题", HASHTAGS.slice(0, 3).join(" ")],
      ].filter(([, value]) => value);
      const verify = await verifyManage(page, keys, { window: INPUT.verifyWindow || null });
      const payload = {
        platform: "wechat",
        title: TITLE,
        manageUrl: WX.manage,
        card: verify.card,
        cardHitBy: verify.hitBy || null,
        matchedBy: verify.matchedBy || verify.hitBy || null,
        cardFresh: verify.matchedBy === "title-window",
        ambiguous: verify.ambiguous === true,
        sameTitleCount: verify.sameTitleCount,
        scheduledLabel: verify.scheduledLabel || null,
        totalCount: verify.total,
        unverified: !verify.card || verify.ambiguous === true,
        verifyOnly: true,
        note: verify.ambiguous ? "视频号内容管理有多张同标题卡片落在本次复核窗口内，不能确认是哪一张。"
          : verify.matchedBy === "title-stale" ? "视频号内容管理有同名卡片，但发布时间不在本次复核窗口内；不能当作本次回执。"
          : verify.card ? null : "视频号内容管理列表没有读到匹配这条作品的卡片；原回执保持不变。",
      };
      console.log("VERIFY " + JSON.stringify(payload));
      await closeSpace(task);
      return payload;
    }
    step = "打开创作中心";
    page = await openCreatePage(task);

    // 续跑：视频已上传完就跳过。这里的判定和 uploadVideo 末尾同一套，
// 不能只看「封面预览」有没有出现（上传一开始就有）。
    const uploaded = (await uploadStateOf(page)).ready;

    if (uploaded) {
      log("STEP 视频已上传，跳过上传");
    } else {
      step = "上传视频";
      await uploadVideo(page);
    }

    if (COVER_34) {
      step = "设置 3:4 封面";
      await setCover34(page, COVER_34);
    } else {
      log("STEP 3:4 封面（未提供，用默认截帧）");
    }

    if (COVER_43) {
      step = "设置 4:3 封面";
      await setCover43(page, COVER_43);
    } else {
      log("STEP 4:3 封面（未提供，用默认截帧）");
    }

    step = "填写描述";
    const descInfo = await setDescription(page);

    step = "填写短标题";
    const shortGot = await setShortTitle(page, SHORT_TITLE);

    step = "加入合集";
    const albumGot = ALBUM ? await setAlbum(page, ALBUM) : null;

    // 链接 → 付费合集·课程（右侧挂载，不影响左边的合集）
    step = "挂载所属课程";
    let linkGot = null;
    if (LINK_COURSE) {
      linkGot = await setLinkCourse(page, LINK_COURSE, LINK_TYPE);
    } else {
      log("STEP 链接（未配置课程，跳过）");
    }

    if (SCHEDULE) {
      step = "设置定时";
      await setSchedule(page, SCHEDULE);
    }

    step = "提交前核对";
    const state = await checkAll(page);
    log("  核对", JSON.stringify({
      descLen: state.descLen, topics: state.topics, short: state.shortTitle,
      dt: state.dateTime, album: state.album, link: state.linkRow,
    }));

    if (state.descLen < 20) throw new Error(`提交前核对失败：描述只有 ${state.descLen} 字`);
    if (SHORT_TITLE && state.shortTitle !== SHORT_TITLE) {
      throw new Error(`提交前核对失败：短标题 ${state.shortTitle}，期望 ${SHORT_TITLE}`);
    }
    if (ALBUM && (!state.album || !state.album.includes(ALBUM))) {
      throw new Error(`提交前核对失败：合集 ${state.album}，期望 ${ALBUM}`);
    }
    // 配了课程就必须真挂上——挂载失败视频照样能发出去，但就白配了，
    // 所以在提交前拦下来（--NoSubmit 也会走这一段）。
    if (LINK_COURSE) {
      if (!state.linkType || !state.linkType.includes(LINK_TYPE)) {
        throw new Error(`提交前核对失败：链接类型是「${state.linkType}」，期望「${LINK_TYPE}」`);
      }
      if (!state.linkCourse || !state.linkCourse.includes(LINK_COURSE)) {
        throw new Error(`提交前核对失败：课程是「${state.linkCourse}」，期望「${LINK_COURSE}」`);
      }
    }
    if (SCHEDULE && !(state.dateTime || "").includes(SCHEDULE.date)) {
      throw new Error(`提交前核对失败：定时 ${state.dateTime}，期望 ${SCHEDULE.date} ${SCHEDULE.time}`);
    }
    if (!state.cover34 || !state.cover43) {
      throw new Error("提交前核对失败：封面没都设置成功");
    }

    if (NO_SUBMIT) {
      step = "提交";
    if (!NO_SUBMIT) log("STAGE submit");
      log("  --no-submit：核对通过即停，不点「发表」");
      const result = {
        platform: "wechat",
        episode: INPUT.episode,
        published: false,
        dryRun: true,
        scheduled: !!SCHEDULE,
        scheduledFor: SCHEDULE ? `${SCHEDULE.date} ${SCHEDULE.time}` : null,
        title: TITLE,
        shortTitle: shortGot,
        album: albumGot,
        link: linkGot,
        hashtags: descInfo.okTags,
        hashtagsFailed: descInfo.failedTags,
        descriptionLength: descInfo.len,
        covers: { "3:4": !!COVER_34, "4:3": !!COVER_43 },
        elapsedSec: Math.round((Date.now() - t0) / 1000),
        note: "--no-submit：全流程校验通过，未真实发表",
      };
      log("DONE " + JSON.stringify(result));
      await closeSpace(task);
      return result;
    }

    step = "提交";
    if (!NO_SUBMIT) {
      // 预检之后、点击提交之前再读一次账号；不一致就不提交。
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      log("STAGE submit");
    }
    const sub = await submit(page, DECLARE_ORIGINAL);

    step = "核对";
    const verify = await verifyManage(page, [
      ["短标题", shortGot],
      ["正文首句", (DESC || "").replace(/\s+/g, " ").trim().slice(0, 16)],
      ["话题", (descInfo.okTags || []).slice(0, 3).join(" ")],
    ]);

    const result = {
      platform: "wechat",
      episode: INPUT.episode,
      published: true,
      scheduled: !!SCHEDULE,
      scheduledFor: SCHEDULE ? `${SCHEDULE.date} ${SCHEDULE.time}` : null,
      timezone: SCHEDULE ? SCHEDULE.timezone : null,
      title: TITLE,
      shortTitle: shortGot,
      album: albumGot,
      link: linkGot,
      // 提交体里到底带没带课程 —— 唯一硬证据。
      // 为 null 表示没抓到提交请求体，需要去 post_list 人工复核 desc.component。
      linkInPayload: sub.payload
        ? sub.payload.component
          ? sub.payload.component.title
          : null
        : undefined,
      linkInPayloadOk: sub.payload && sub.payload.found
        ? !LINK_COURSE || !sub.payload.mismatch
        : undefined,
      hashtags: descInfo.okTags,
      hashtagsFailed: descInfo.failedTags,
      descriptionLength: descInfo.len,
      covers: { "3:4": !!COVER_34, "4:3": !!COVER_43 },
      declaredOriginal: sub.declared,
      totalCount: verify.total,
      card: verify.card,
      cardHitBy: verify.hitBy,
      scheduledLabel: verify.scheduledLabel,
      scheduleSource: verify.scheduledLabel ? "platform" : null,
      unverified: !verify.card,
      albumApplied: ALBUM ? true : null,
      manageUrl: WX.manage,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
      note: SCHEDULE
        ? `定时 ${SCHEDULE.date} ${SCHEDULE.time}，到点自动发表；列表显示「将于…发表」`
        : "已立即发表",
    };
    log("DONE " + JSON.stringify(result));

    await closeSpace(task);
    return result;
  } catch (e) {
    const shot = page
      ? await page.screenshot({ path: "/tmp/wechat_publish_fail.png", fullPage: true }).catch(() => null)
      : null;
    log("FAILED_AT " + step);
    log("ERROR " + e.message);
    log("SPACE " + task.spaceId);
    log("SHOT /tmp/wechat_publish_fail.png");

    // 失败时**默认保留**空间：大文件传到一半失败，续跑要靠它（--space <id>），
    // 关掉就得重传几十分钟。但一定要留下明确的收尾指令，否则空间会一直攒着——
    // 这一条就是之前攒了 6 个空间的直接原因（没人知道该去关）。
    if (INPUT.closeSpaceOnFail) {
      await closeSpace(task).catch(() => {});
    } else {
      log(
        `⚠️  空间 ${task.spaceId} 已保留（失败现场）。` +
          `要续跑: --space ${task.spaceId}；不再需要就执行:` +
          ` ego-browser nodejs <<< 'const t=await takeOverTaskSpace(${task.spaceId}); await t.finish({keep:[]});'`
      );
    }
    throw e;
  }
}

main()
  .then((r) => {
    process.exit(0);
  })
  .catch((e) => {
    console.error(e.stack || e.message);
    process.exit(1);
  });

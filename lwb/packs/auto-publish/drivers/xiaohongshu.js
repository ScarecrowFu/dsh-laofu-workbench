// 小红书（creator.xiaohongshu.com）视频笔记发布驱动脚本。
//
// 由 publish_xiaohongshu.py 把 publish.json 注入到 __INPUT__ 后交给 ego-browser 跑。
// 不要直接执行这个文件。
//
// 设计原则（和 dy_publish.js / bili_publish.js / wechat_publish.js 一致）：
//   - 不用内部 API，全部走 UI，轨迹要像人
//   - 每个动作前 mouse.move 两段式，随机延迟
//   - 中文逐字 insertText，长文本用 paste
//   - 每个关键步骤都要有「可见的成功信号」再往下走，不靠 sleep
//
// 关键 DOM（2026-12 实测，1920×1140 视口）：
//   入口        首页左上 .publish-video > .btn-wrapper（208×76）@ (0,64)
//                 点击后跳 /publish/publish?from=menu&target=video
//   上传区      .upload-wrapper > .drag-over（1614×798）；真 input 是
//                 input.upload-input[accept*=".mp4"]（0×0 但 click 能唤起选择器）
//                 上传按钮 .d-button（120×40）@ (1004,586)
//   上传中      全页文案「上传中 N%」「当前速度」「剩余时间」
//   表单        input[placeholder="填写标题会有更多赞哦"]（816 宽，标题）
//                 正文 .tiptap.ProseMirror（ProseMirror 富文本，不是 Quill）
//   封面        悬停缩略图 → .cover-edit-entry（102×34）「编辑封面」
//                 弹窗 .main-cover-editor-modal（1200×660）
//                 弹窗内真上传热区 label.upload-btn（56×56，「上传」）
//                 底部 .bottom「完成」（68×36）@ (1468,654)
//   话题        正文里输入 #xxx → 下拉 .items > .item（344×42）
//                 ⚠️ 第 0 项常常是「#AI 新建话题」，不是真实话题
//   合集        .collection-plugin-button「选择合集」（80×22）
//                 下拉 .item（292×42），名字要和下拉一字不差
//   定时        .post-time-switch-container .custom-switch-switch（40×24）
//                 日期 input.date-picker-container input.d-text（显示 "2026-12-09 17:46"）
//                 弹层 .d-datepicker-calendar（日历）+ .d-timepicker-body（时/分两列滚轮）
//   发布        <xhs-publish-btn submit-text="定时发布" submit-disabled="false">
//                 ⚠️ 自定义元素，内部是 canvas 绘制，innerText 永远为空。
//                    只能按几何位置点，状态读它的 attribute。
//
// 踩过的坑写在 references/xiaohongshu.md，改脚本前先看那篇。

// ⚠️ 不要在顶层 `const fs = require("fs")`：
//    ego-browser 用 ESM 加载这个脚本（顶层有 await），
//    顶层同时出现 require 和 top-level await 会报
//    「Cannot determine intended module format」。
//    只能在函数体内 require（那时是 CJS 上下文，可用）。
let _fs = null;
function nodeFs() {
  if (!_fs) _fs = require("fs");
  return _fs;
}

const INPUT = __INPUT__;

const XHS = {
  home: "https://creator.xiaohongshu.com/new/home",
  publish: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
  manage: "https://creator.xiaohongshu.com/new/note-manager",
};

const xh = (INPUT.platforms || {}).xiaohongshu || {};
const SCHEDULE = xh.schedule || null;
// --no-submit：跑到「提交前核对通过」就停，不点发布。用来验证脚本而不产生真实笔记。
const NO_SUBMIT = !!INPUT.noSubmit;
const TAGS = (xh.hashtags || INPUT.hashtags || []).slice(0, 20);
// collection 允许写成字符串或 { name, required }，这里统一取名字
const COLLECTION_RAW = xh.collection || null;
const COLLECTION = COLLECTION_RAW
  ? (typeof COLLECTION_RAW === "string" ? COLLECTION_RAW : COLLECTION_RAW.name)
  : null;
// required: false 时挂不上只警告不中断；默认 true（配了就必须挂上）
const COLLECTION_REQUIRED = COLLECTION_RAW
  ? !(typeof COLLECTION_RAW === "object" && COLLECTION_RAW.required === false)
  : false;
// 小红书封面是 3:4 竖版（首页瀑布流）。4:3 / 16:9 也能传，但会被裁，不推荐。
const COVER = (INPUT.covers || {})["3:4"] || xh.cover || null;
// 原创声明：默认开（自己的原创内容该标）。--no-original 关掉。
// ⚠️ 视频时长不足 15 秒时页面上这个开关是 disabled 的，点了没反应；
//    这种情况脚本会跳过并告警，不会因此判失败。
const ORIGINAL_OFF = !!(xh.declareOriginal === false);
const ORIGINAL_REQUIRED = !ORIGINAL_OFF;
const VIDEO = INPUT.video;
const TITLE = INPUT.title || "";
// 正文：小红书的正文常常和其他平台不一样（例如「描述里只放标签」= 正文留空，只留话题 chip）。
// platforms.xiaohongshu.description 存在（哪怕是空串）就以它为准，否则回退到共用的 description。
const DESC = (typeof xh.description === "string" ? xh.description : INPUT.description) || "";

const log = (...a) => console.log(...a);

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

/** 随机整数 */
function ri(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

/** 像人一样把鼠标移过去再点：先到附近，停一下，再落到目标点 */
async function humanClick(page, x, y, label) {
  await page.mouse.move(x - ri(14, 42), y - ri(8, 26), { label: label + " 接近" });
  await page.waitForTimeout(ri(90, 210));
  await page.mouse.move(x, y, { label });
  await page.waitForTimeout(ri(60, 140));
  await page.mouse.click(x, y, { label });
}

/**
 * 点一个「Node 侧已经算好的矩形」。
 *
 * 注意：不要写 clickEl(page, () => box, ...) —— page.evaluate 的回调跑在页面里，
 * 拿不到 Node 脚本的变量，会报 ReferenceError。Node 侧有坐标就直接用这个。
 */
async function clickBox(page, box, label, { fy = 0.5 } = {}) {
  if (!box) throw new Error("元素未找到: " + label);
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h * fy);
  await humanClick(page, x, y, label);
  return { x, y };
}

/** 轮询等条件成立 */
async function waitFor(page, label, fn, { timeout = 60000, interval = 800, arg } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    try {
      // 有 arg 时把参数传进页面（page.evaluate 的 fn 是函数源码，闭包变量进不去）
      const v = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg);
      last = v;
      if (v) return v;
    } catch (e) {
      last = "eval error: " + e.message;
    }
    await page.waitForTimeout(interval);
  }
  throw new Error(`等待超时（${Math.round(timeout / 1000)}s）: ${label}；最后状态=${JSON.stringify(last)}`);
}

/** 逐步打字（中文走 insertText，单字间隔随机） */
async function typeSlow(page, text, { min = 55, max = 100 } = {}) {
  for (const ch of text) {
    await page.keyboard.insertText(ch);
    await page.waitForTimeout(ri(min, max));
  }
}

/**
 * 把滚动容器拉回顶部。
 *
 * ⚠️ 小红书发布页的滚动容器是 `.publish-page`（不是 window，也不是 .upload-content）。
 *    滚到别处之后 getBoundingClientRect 会给出负数 y，按坐标点会点到空处。
 */
async function scrollTop(page) {
  await page.evaluate(() => {
    for (const sel of [".publish-page", ".upload-content", ".outarea"]) {
      const el = document.querySelector(sel);
      if (el && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0;
    }
    document.scrollingElement.scrollTop = 0;
  });
  await page.waitForTimeout(ri(500, 800));
}

/** 把某个元素滚到视口中间（点它之前先确保它真的在视口里） */
async function scrollIntoViewByText(page, text) {
  await page.evaluate((t) => {
    const el = [...document.querySelectorAll("*")].find(
      (e) => e.children.length === 0 && (e.innerText || "").trim() === t
    );
    if (el) el.scrollIntoView({ block: "center" });
  }, text);
  await page.waitForTimeout(ri(700, 1100));
}

/* ------------------------------------------------------------------ *
 * 1. 打开发布页
 * ------------------------------------------------------------------ */

async function openPublishPage(task) {
  const pages = await task.pages();
  let page = pages.find((p) => p.label === "p1") || pages[0];
  if (!page) page = await task.newPage();

  log("STEP 打开创作服务平台");
  await page.goto(XHS.home, { timeout: 60000 });
  await page.waitForTimeout(ri(2500, 3500));

  const title = await page.title();
  if (!/小红书/.test(title)) {
    throw new Error("页面标题不对，可能没登录: " + title);
  }

  // 左上角「发布笔记」按钮：.publish-video > .btn-wrapper（176×44 @ 24,80）
  // ⚠️ 首页首屏是异步渲染的，固定 sleep 2500~3500ms 有时不够（实测复跑时会扑空）。
  //    改成轮询等按钮出现，最多 20 秒。
  await waitFor(
    page,
    "首页「发布笔记」按钮出现",
    () => {
      const el = document.querySelector(".publish-video .btn-wrapper");
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 20;
    },
    { timeout: 20000, interval: 500 }
  );

  const btn = await page.evaluate(() => {
    const el = document.querySelector(".publish-video .btn-wrapper");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!btn) throw new Error("找不到左上角「发布笔记」按钮（.publish-video .btn-wrapper）");

  await clickBox(page, btn, "点击发布笔记");
  await page.waitForURL("**/publish/publish**", { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ri(2000, 2800));

  await waitFor(page, "发布页渲染", () => !!document.querySelector("input.upload-input"), { timeout: 40000 });
  log("  已进入发布页", await page.url());
  return page;
}

/* ------------------------------------------------------------------ *
 * 2. 上传视频
 * ------------------------------------------------------------------ */

async function uploadVideo(page) {
  log("STEP 上传视频");

  // 「上传视频」按钮 .d-button（120×40）。真 input 是 0×0 的 input.upload-input，
  // 但它是 accept 正确的 file input，click 也能唤起选择器；先按按钮走，像人一点。
  const box = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".upload-wrapper .d-button, .drag-over .d-button")].find((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 40 && b.height > 20;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });

  const chooserPromise = page.waitForFileChooser({ timeout: 30000 });
  if (box) {
    await clickBox(page, box, "点击上传视频");
  } else {
    // 退路：直接操作 file input
    await page.click("input.upload-input");
  }

  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error("点「上传视频」没弹出文件选择器: " + e.message);
  }
  await chooser.setFiles(VIDEO);
  log("  已提交文件", VIDEO.split("/").pop());

  // 上传中的信号：「上传中 N%」「当前速度」「剩余时间」
  await waitFor(
    page,
    "上传启动",
    () => {
      const t = document.body.innerText || "";
      return /上传中\s*\d+%/.test(t) || t.includes("当前速度") || t.includes("上传完成");
    },
    { timeout: 120000, interval: 1000 }
  );

  // 等上传完。⚠️ 小红书没有「上传完成」这种明确文案，
  // 100% 之后「上传中 N%」整段消失，同时标题框出现（表单展开）。
  const t0 = Date.now();
  let lastPct = null;
  while (Date.now() - t0 < 1800000) {
    const s = await page.evaluate(() => {
      const t = document.body.innerText || "";
      const m = t.match(/上传中\s*(\d+)%/);
      return {
        pct: m ? Number(m[1]) : null,
        uploading: !!m,
        hasTitle: !!document.querySelector('input[placeholder="填写标题会有更多赞哦"]'),
        hasEditor: !!document.querySelector(".tiptap.ProseMirror"),
      };
    });
    if (s.pct !== null && s.pct !== lastPct) {
      lastPct = s.pct;
      log(`  上传 ${s.pct}%`);
    }
    if (!s.uploading && s.hasTitle && s.hasEditor) {
      log("  上传完成，表单已展开");
      break;
    }
    await page.waitForTimeout(2500);
  }

  await waitFor(
    page,
    "发布表单出现",
    () => !!document.querySelector('input[placeholder="填写标题会有更多赞哦"]') &&
      !!document.querySelector(".tiptap.ProseMirror"),
    { timeout: 180000 }
  );
  await page.waitForTimeout(ri(1500, 2200));
}

/* ------------------------------------------------------------------ *
 * 3. 标题
 * ------------------------------------------------------------------ */

async function setTitle(page) {
  log("STEP 填写标题");
  await scrollTop(page);

  const box = await page.evaluate(() => {
    const el = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!box) throw new Error('找不到标题输入框（placeholder="填写标题会有更多赞哦"）');

  // 先点一下再全选清空（续跑时可能已有内容）
  await clickBox(page, box, "点标题输入框");
  await page.waitForTimeout(ri(400, 700));
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForTimeout(ri(120, 200));
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(ri(200, 350));
  await typeSlow(page, TITLE);
  await page.waitForTimeout(ri(500, 800));

  const got = await page.evaluate(() => {
    const el = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
    return el ? el.value : null;
  });
  if (got !== TITLE) {
    throw new Error(`标题没写对：页面是「${got}」，期望「${TITLE}」`);
  }
  log("  标题", TITLE.length, "字");
}

/* ------------------------------------------------------------------ *
 * 4. 正文（富文本，含话题 chips）
 * ------------------------------------------------------------------ */

/**
 * publish.json 的 description 末尾通常挂着一行 `#AI #Agent …`。
 * 小红书的话题是**独立 chip**（点选出来的 `#xxx[话题]#`），
 * 正文里再留一遍就是一串纯文本井号，很难看。这里把结尾整行 `#xxx` 剥掉。
 */
function stripTrailingHashtags(s) {
  const lines = (s || "").replace(/\s+$/, "").split("\n");
  while (lines.length) {
    const last = (lines[lines.length - 1] || "").trim();
    if (!last) {
      lines.pop();
      continue;
    }
    if (/^#[^\s#]+(\s+#[^\s#]+)*$/.test(last)) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join("\n");
}

async function setBody(page) {
  log("STEP 填写正文");
  const body = stripTrailingHashtags(DESC);
  const box = await page.evaluate(() => {
    const el = document.querySelector(".tiptap.ProseMirror");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!box) throw new Error("找不到正文编辑器（.tiptap.ProseMirror）");

  // 点编辑器左侧内边距区域，避开已有的 placeholder 文字
  await humanClick(page, box.x + 40, box.y + 30, "点正文区");
  await page.waitForTimeout(ri(400, 700));

  // 清空旧内容（续跑）
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForTimeout(ri(120, 200));
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(ri(300, 500));

  // description 留空是合法用法（「描述里只填标签」= 正文只放话题 chip）。
  // 这种情况直接返回，不做 10 字下限校验，否则空正文会被误判成「没写进去」。
  if (!body) {
    log("  正文留空（description 为空，正文只放话题 chip）");
    return body;
  }

  // 长文本用 paste（逐字打 4000 字要半小时）
  await page.keyboard.paste(body);
  await page.waitForTimeout(ri(1000, 1500));

  const got = await page.evaluate(() => {
    const el = document.querySelector(".tiptap.ProseMirror");
    return el ? (el.innerText || "").length : 0;
  });
  // paste 会把换行变成多个空段落，长度会偏大，这里按 8 成兜底
  const minLen = Math.max(10, Math.floor(body.length * 0.8));
  if (got < minLen) {
    throw new Error(`正文没写进去：编辑器里只有 ${got} 字，期望约 ${body.length} 字`);
  }
  log("  正文", body.length, "字");
  return body;
}

/* ------------------------------------------------------------------ *
 * 5. 话题（正文里的 #话题 chip）
 * ------------------------------------------------------------------ */

/**
 * 在正文末尾追加一个话题 chip。
 *
 * ⚠️ 两个坑：
 *   1. 输入 #xxx 后下拉第一项常常是「#AI 新建话题」——那是让你**创建新话题**，
 *      点了会变成一个没人看的孤儿话题。必须挑带浏览量的真实话题。
 *   2. 下拉的 x 坐标随输入框光标位置变化（实测从 466 漂到 498），
 *      不能预先算死，每次都要重新读 .item 的 box。
 */
async function addTopic(page, tag) {
  const name = String(tag).replace(/^#/, "").trim();
  if (!name) return { name, picked: null };

  // 光标移到正文末尾
  await page.evaluate(() => {
    const e = document.querySelector(".tiptap.ProseMirror");
    e.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(e);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.waitForTimeout(ri(200, 350));

  await page.keyboard.insertText(" #" + name);
  await page.waitForTimeout(ri(1500, 2000));

  // 读下拉项
  const items = await page.evaluate(() => {
    return [...document.querySelectorAll(".item")]
      .filter((el) => {
        const b = el.getBoundingClientRect();
        return b.width > 300 && b.width < 400 && b.height > 30;
      })
      .map((el) => {
        const b = el.getBoundingClientRect();
        return {
          x: Math.round(b.x),
          y: Math.round(b.y),
          w: Math.round(b.width),
          h: Math.round(b.height),
          t: (el.innerText || "").replace(/\n/g, " ").trim(),
        };
      });
  });

  if (!items.length) {
    return { name, picked: null, error: "输入 #" + name + " 后没有弹出话题下拉" };
  }

  const want = "#" + name;
  // 只认「#名字 数字亿/万浏览」这种真实话题；
  // 「新建话题」的项没有浏览量，一律排除。
  const real = items.filter((i) => {
    const head = (i.t.split(" ")[0] || "").replace(/\[话题\]/g, "");
    const hasViews = /浏览/.test(i.t);
    return head.toLowerCase() === want.toLowerCase() && hasViews;
  });
  if (!real.length) {
    // 精确名没有，退一步找前缀匹配的真实话题
    const loose = items.filter((i) => {
      const head = (i.t.split(" ")[0] || "").replace(/\[话题\]/g, "");
      return head.toLowerCase().startsWith(want.toLowerCase()) && /浏览/.test(i.t);
    });
    if (!loose.length) {
      // 收起下拉，别让它挡着后面的操作
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(400);
      return {
        name,
        picked: null,
        error: `话题「${want}」不存在，候选: ${items.slice(0, 4).map((i) => i.t).join(" / ")}`,
      };
    }
    real.push(loose[0]);
  }

  const hit = real[0];
  const cx = hit.x + 120;
  const cy = hit.y + Math.round(hit.h / 2);
  await humanClick(page, cx, cy, "选话题 " + want);
  await page.waitForTimeout(ri(600, 900));
  return { name, picked: hit.t };
}

async function addTopics(page, tags) {
  log("STEP 添加话题");
  const done = [];
  const failed = [];
  for (const t of tags) {
    const r = await addTopic(page, t);
    if (r.picked) {
      done.push(r.picked);
      log("  ✓", r.picked);
    } else {
      failed.push(t);
      log("  ✗", t, r.error || "");
    }
  }
  log(`  话题 ${done.length}/${tags.length}`);
  return { final: done, failed };
}

/* ------------------------------------------------------------------ *
 * 6. 封面（3:4）
 * ------------------------------------------------------------------ */

async function setCover(page, coverPath) {
  if (!coverPath) {
    log("STEP 封面（未配置，用默认第一帧）");
    return null;
  }
  log("STEP 设置封面");

  await scrollTop(page);

  // 悬停缩略图才会出现「编辑封面」(.cover-edit-entry 102×34)
  const thumb = await page.evaluate(() => {
    const el = document.querySelector(".publish-page-content-cover .default.row");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!thumb) throw new Error("找不到封面缩略图（.publish-page-content-cover .default.row）");

  // 两段式悬停，模拟人手
  await page.mouse.move(thumb.x + Math.round(thumb.w * 0.2), thumb.y + Math.round(thumb.h * 0.5));
  await page.waitForTimeout(ri(200, 320));
  await page.mouse.move(thumb.x + Math.round(thumb.w * 0.5), thumb.y + Math.round(thumb.h * 0.35));
  await page.waitForTimeout(ri(400, 600));

  const entry = await page.evaluate(() => {
    const el = document.querySelector(".cover-edit-entry");
    if (!el) return null;
    const b = el.getBoundingClientRect();
    if (b.width < 20) return null;
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  });
  if (!entry) throw new Error("悬停后没出现「编辑封面」按钮（.cover-edit-entry）");

  await clickBox(page, entry, "点编辑封面");
  await waitFor(page, "封面编辑弹窗", () => !!document.querySelector(".main-cover-editor-modal, .cover-modal"), {
    timeout: 30000,
  });
  await page.waitForTimeout(ri(1200, 1800));

  // 弹窗里真上传热区：label.upload-btn（56×56）
  const uploadLabel = await page.evaluate(() => {
    const el = [...document.querySelectorAll("label.upload-btn")].find((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 30 && b.height > 30;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!uploadLabel) throw new Error("封面弹窗里找不到「上传」（label.upload-btn）");

  const chooserPromise = page.waitForFileChooser({ timeout: 20000 });
  await clickBox(page, uploadLabel, "点上传封面");
  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error("点封面「上传」没弹出文件选择器: " + e.message);
  }
  await chooser.setFiles(coverPath);
  log("  已上传", coverPath.split("/").pop());

  // 上传后弹窗里出现图片且「完成」可点。等 3 秒左右让缩略图渲染出来。
  await page.waitForTimeout(ri(2500, 3500));

  // ⚠️ 必做：把裁剪比例切到 3:4。
  //    封面编辑器的「裁剪」面板默认是 **4:3**（`.ratio-option active` 落在 4:3 上），
  //    3:4 的图直接完成会被塞进 4:3 的裁切框，**上下被裁**——EP03 封面顶部
  //    「AI Agent · 底层认知」和胶囊整块被切掉，笔记管理页里显示 1080×810。
  //    只在文件是 3:4 时切（其他比例的原图会被 3:4 框裁掉另外两边）。
  await forceCropRatio(page, "3:4", coverPath);

  const done = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".cover-modal .bottom button, .main-cover-editor-modal .bottom button")]
      .find((e) => (e.innerText || "").trim() === "完成");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!done) throw new Error("封面弹窗里找不到「完成」按钮");
  await clickBox(page, done, "完成封面编辑");

  await waitFor(page, "封面弹窗关闭", () => !document.querySelector(".main-cover-editor-modal, .cover-modal"), {
    timeout: 20000,
  });
  await page.waitForTimeout(ri(1000, 1600));
  log("  封面已应用");
  return coverPath.split("/").pop();
}

/**
 * 强制把封面编辑器「裁剪 → 比例」切到目标值。
 *
 * ⚠️ 这是 EP03 封面被裁成 4:3 的根因：面板默认 4:3，不点就按 4:3 裁。
 *
 * DOM：
 *   「裁剪」标签（左侧竖排工具栏，文本全等「裁剪」）
 *     → 展开后左侧出现 .crop-section
 *       → .ratio-list > .ratio-option（含 .ratio-label 文本 3:4 / 4:3 / 1:1）
 *       → 选中态是 .ratio-option 上的 `active` 类
 *
 * 注意点：
 *   1. `.ratio-label` 只有 60×14，是文字本身；可点区域在父级 `.ratio-option`（60×80）。
 *   2. 面板刚展开时 `.ratio-option` 的位置和展开后不同，必须点完「裁剪」重新读坐标。
 *   3. 只有文件真的是 3:4 才切；否则会把 4:3 的图裁掉左右两边。
 */
async function forceCropRatio(page, want, coverPath) {
  // 先确认原图比例，避免把 4:3 / 16:9 的图硬裁成 3:4
  let imgRatio = null;
  try {
    const buf = nodeFs().readFileSync(coverPath);
    imgRatio = pngJpegRatio(buf);
  } catch (e) {
    // 读不出来就不做比例保护，照切（3:4 是小红书唯一推荐比例）
  }
  if (imgRatio !== null && Math.abs(imgRatio - 0.75) > 0.02) {
    log(`⚠️  封面原图比例 ${imgRatio.toFixed(3)} 不是 3:4，跳过裁剪比例设置`);
    return;
  }

  const activeNow = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".ratio-option")].find((e) => /active/.test(e.className || ""));
    return el ? (el.innerText || "").trim() : null;
  });
  if (activeNow === want) {
    log(`  裁剪比例已是 ${want}`);
    return;
  }

  // 1. 点左侧「裁剪」工具（文本全等，且是最小节点）
  const cropTab = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".main-cover-editor-modal *")].find(
      (e) => e.children.length <= 1 && (e.innerText || "").trim() === "裁剪"
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!cropTab) throw new Error("封面弹窗里找不到「裁剪」工具");

  // 已经展开过就不用再点（再点可能收起）
  const hasRatio = await page.evaluate(() => !!document.querySelector(".ratio-option"));
  if (!hasRatio) {
    await clickBox(page, cropTab, "点裁剪");
    await page.waitForTimeout(ri(1500, 2200));
  }

  // 2. 点目标比例（可点区域在 .ratio-option，不是 .ratio-label）
  const opt = await page.evaluate((w) => {
    const el = [...document.querySelectorAll(".ratio-option")].find(
      (e) => (e.innerText || "").trim() === w
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  }, want);
  if (!opt) {
    throw new Error(`裁剪面板里找不到比例「${want}」`);
  }
  await clickBox(page, opt, `选裁剪比例 ${want}`);
  await page.waitForTimeout(ri(1800, 2500));

  // 3. 回读确认，切不过去就报错（宁可失败也别发一张被裁的封面）
  const after = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".ratio-option")].find((e) => /active/.test(e.className || ""));
    return el ? (el.innerText || "").trim() : null;
  });
  if (after !== want) {
    throw new Error(`裁剪比例没切成 ${want}，当前是「${after}」`);
  }
  log(`  裁剪比例 ${want}`);
}

/** 从 PNG / JPEG 文件头读宽高，返回 w/h。读不出来返回 null。 */
function pngJpegRatio(buf) {
  // PNG: 89 50 4E 47 0D 0A 1A 0A，后面 IHDR 里 width/height 各 4 字节
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    return h ? w / h : null;
  }
  // JPEG: FF D8 开头，扫 SOFn 段
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = buf.readUInt16BE(i + 5);
        const w = buf.readUInt16BE(i + 7);
        return h ? w / h : null;
      }
      const len = buf.readUInt16BE(i + 2);
      i += 2 + len;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 7. 合集
 * ------------------------------------------------------------------ */

async function setCollection(page, name) {
  log("STEP 加入合集", name);
  await scrollIntoViewByText(page, "加入合集");

  // 「选择合集」按钮（80×22）
  const btn = await page.evaluate(() => {
    const el = document.querySelector(".collection-plugin-button");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!btn) throw new Error("找不到「选择合集」按钮（.collection-plugin-button）");

  // 已经选过就别重复点（再点会弹下拉）
  const current = await page.evaluate(() => {
    const row = [...document.querySelectorAll("*")].find(
      (e) => e.children.length <= 4 && (e.innerText || "").includes("加入合集") && e.getBoundingClientRect().height < 80
    );
    return row ? (row.innerText || "").replace(/\n/g, " | ").trim() : "";
  });
  const picked = current.split("|").map((s) => s.trim()).filter(Boolean);
  const already = picked.find((s) => s !== "加入合集" && s !== "汇集系列视频，有利于连续性观看");
  if (already && already === name) {
    log("  已是该合集，跳过");
    return { collection: name, skipped: true };
  }

  await clickBox(page, btn, "点选择合集");
  await page.waitForTimeout(ri(1800, 2500));

  const hit = await page.evaluate((want) => {
    const items = [...document.querySelectorAll(".item")].filter((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 200 && b.width < 400 && b.height > 30;
    });
    // ⚠️ 用 String() 包一层：如果上游误传了对象（比如 {name, required}），
    //    `(s || "").replace` 会抛 "replace is not a function"，报错信息完全看不出根因。
    const norm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
    const nw = norm(want);
    const el = items.find((e) => norm(e.innerText || "") === nw) ||
      items.find((e) => norm(e.innerText || "").includes(nw));
    if (!el) {
      return { err: `合集下拉里没有「${want}」`, have: items.map((i) => (i.innerText || "").trim()).slice(0, 8) };
    }
    const b = el.getBoundingClientRect();
    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      w: Math.round(b.width),
      h: Math.round(b.height),
      text: (el.innerText || "").trim(),
    };
  }, name);

  if (hit.err) throw new Error(hit.err + "；可选: " + (hit.have || []).join(" / "));

  await clickBox(page, hit, "选合集 " + name);
  await page.waitForTimeout(ri(1500, 2000));

  const after = await page.evaluate(() => {
    const row = [...document.querySelectorAll("*")].find(
      (e) => e.children.length <= 4 && (e.innerText || "").includes("加入合集") && e.getBoundingClientRect().height < 80
    );
    return row ? (row.innerText || "").replace(/\n/g, " | ").trim() : "";
  });
  if (!after.includes(name)) {
    throw new Error(`选完合集后回读不到「${name}」，当前: ${after}`);
  }
  log("  已加入", hit.text);
  return { collection: hit.text };
}

/* ------------------------------------------------------------------ *
 * 8. 原创声明
 * ------------------------------------------------------------------ */

/**
 * 关掉挡路的无关弹窗。
 *
 * ⚠️ 小红书发布页会**自己弹**一个「内容合作 / 暂无数据，请稍后重试」的对话框
 *    （`.el-overlay.el-modal-dialog`，z-index 2005，570×480，居中），
 *    出现时机不固定——实测多在设置完定时发布之后。
 *    它是接口失败后的自动报错窗，跟发布流程无关，但会**盖住整个表单**，
 *    于是后面点「原创声明」开关时，鼠标落在遮罩上：点了没反应、也不报错。
 *
 * 表现极具迷惑性：
 *   - `.d-switch-simulator` 的 `pointerEvents` 是 `auto`、没有 disabled 类 → 看起来完全可点
 *   - `document.elementFromPoint` 返回的是 `DIV.loading`（弹窗里的加载层）
 *   - 真实 `page.mouse.click` 也点不动，因为遮罩 z-index 2005 在最上面
 *
 * 处理：找到可见的 `.el-overlay.el-modal-dialog`，点它右上角的关闭叉
 * （`.el-dialog__headerbtn` / 16×16），点完确认遮罩消失。
 * 只处理**确实挂着 display:block 且尺寸正常**的遮罩，避免误触。
 */
async function dismissBlockingDialogs(page) {
  const dialogs = await page.evaluate(() => {
    const out = [];
    const push = (kind, title, bodyText, btn) => {
      let box = null;
      if (btn) {
        const r = btn.getBoundingClientRect();
        box = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      }
      out.push({ kind, title, bodyText, box });
    };

    // ---- A. element-plus 风格的 .el-overlay > .el-dialog ----
    for (const ov of document.querySelectorAll(".el-overlay")) {
      const cs = getComputedStyle(ov);
      // ⚠️ 不能只按 overlay 自身尺寸过滤：实测遮挡态时 `.el-overlay` 报 1512×775，
      //    但被关掉后是 0×0 且 display:none。真正的判据是 **display 不是 none**。
      if (cs.display === "none") continue;
      if (cs.visibility === "hidden") continue;
      const dlg = ov.querySelector(".el-dialog");
      if (!dlg) continue;
      const db = dlg.getBoundingClientRect();
      if (db.width < 200 || db.height < 150) continue;   // 空壳，不算
      const titleEl = dlg.querySelector(".el-dialog__title");
      const title = titleEl ? (titleEl.innerText || "").trim() : "";
      const bodyText = (dlg.innerText || "").replace(/\n/g, " | ").slice(0, 120);
      const btn =
        dlg.querySelector(".el-dialog__headerbtn") ||
        [...dlg.querySelectorAll("[class*=close]")].find((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 8 && r.width < 60 && r.height > 8 && r.height < 60;
        });
      push("el-dialog", title, bodyText, btn);
    }

    // ---- B. .d-drawer 抽屉（右侧「活动详情」等）----
    // ⚠️ 这个是 2026-12-09 新增的坑：抽屉本身和它的 `.d-drawer-mask`
    //    (z-index 600, 全屏) 会**盖住整页**，`page.click` 直接报
    //    「<div> intercepts pointer events」，连开关都点不到。
    //    而它不带 `.el-overlay` 类，A 段完全看不见它。
    //    触发源：视频关联活动后点「更多」、或页面自己弹出活动详情。
    for (const dr of document.querySelectorAll(".d-drawer")) {
      const cs = getComputedStyle(dr);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const db = dr.getBoundingClientRect();
      if (db.width < 200 || db.height < 200) continue;
      const titleEl = dr.querySelector("[class*=title], .d-drawer-header");
      const title = titleEl ? (titleEl.innerText || "").trim().slice(0, 40) : "";
      const bodyText = (dr.innerText || "").replace(/\n/g, " | ").slice(0, 120);
      // 关闭叉：抽屉头部第一个 8~50px 的小图标
      const btn = [...dr.querySelectorAll(".d-icon, [class*=close]")].find((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 8 && r.width < 50 && r.height > 8 && r.height < 50;
      });
      push("d-drawer", title, bodyText, btn);
    }
    // ---- C. .d-modal 系列（「选择路线生成方式」「添加路线」等）
    // ⚠️ 2026-12-11 新增的坑：鼠标扫过「添加路线」那一行时，页面会自己弹出
    //    `.d-modal.travel-modal`「选择路线生成方式」，带 `.d-modal-mask` 全屏遮罩。
    //    它不是 .el-overlay、也不是 .d-drawer，A/B 两段都看不见它。
    //    表现：`page.click(".original-wrapper .d-switch-simulator")` 报
    //    「matched 1 elements, but none can receive pointer events」，重试 3 次全一样。
    //    关闭叉：`.d-modal-close`（16×16），在弹窗右上角。
    for (const md of document.querySelectorAll(".d-modal")) {
      const cs = getComputedStyle(md);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const db = md.getBoundingClientRect();
      if (db.width < 200 || db.height < 150) continue;
      // 原创声明二次确认框要留给 confirmOriginalDialog 处理，这里不能关
      if (/原创声明/.test(md.innerText || "")) continue;
      const title = (md.innerText || "").replace(/\n/g, " | ").slice(0, 40);
      const btn = md.querySelector(".d-modal-close");
      push("d-modal", title, (md.innerText || "").replace(/\n/g, " | ").slice(0, 120), btn);
    }
    return out;
  });

  if (!dialogs.length) return { dismissed: 0 };

  let n = 0;
  for (const d of dialogs) {
    if (!d.box) {
      log(`  ⚠️  有个弹窗「${d.title}」但找不到关闭叉，先按 Escape`);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(ri(600, 900));
      continue;
    }
    log(`  关掉${d.kind === "d-drawer" ? "抽屉" : "弹窗"}「${d.title}」${d.bodyText ? "：" + d.bodyText : ""}`);
    await clickBox(page, d.box, `关闭${d.kind === "d-drawer" ? "抽屉" : "弹窗"} ${d.title}`);
    await page.waitForTimeout(ri(800, 1200));
    n++;
  }

  // 确认没有可见弹窗/抽屉留下（最多等 6 秒）
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    const left = await page.evaluate(() => {
      let c = 0;
      for (const ov of document.querySelectorAll(".el-overlay")) {
        const cs = getComputedStyle(ov);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const dlg = ov.querySelector(".el-dialog");
        if (!dlg) continue;
        const b = dlg.getBoundingClientRect();
        if (b.width >= 200 && b.height >= 150) c++;
      }
      for (const dr of document.querySelectorAll(".d-drawer")) {
        const cs = getComputedStyle(dr);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const b = dr.getBoundingClientRect();
        if (b.width >= 200 && b.height >= 200) c++;
      }
      for (const md of document.querySelectorAll(".d-modal")) {
        const cs = getComputedStyle(md);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const b = md.getBoundingClientRect();
        if (b.width >= 200 && b.height >= 150 && !/原创声明/.test(md.innerText || "")) c++;
      }
      return c;
    });
    if (!left) break;
    await page.waitForTimeout(600);
  }
  return { dismissed: n };
}

/**
 * 打开「原创声明」开关（内容设置区）。
 *
 * DOM：
 *   .original-wrapper
 *     .custom-switch-wrapper > .custom-switch-card
 *       .custom-switch-icon          盾牌图标 16×16
 *       .custom-switch-text-content  「原创声明」(span.has-tips，hover 出说明)
 *       .custom-switch-switch        开关本体（40×24）
 *         .d-switch > .d-switch-box > .d-switch-top
 *           .d-switch-simulator      真实状态类（checked / unchecked）
 *
 * ⚠️ 四个坑（前三个是老坑，第 4 个是最贵的那个）：
 *   1. **视频时长不足 15 秒时这个开关是 disabled 的**（`.d-switch.disabled` +
 *      `input[disabled]` + `pointer-events:none`），点了完全没反应。
 *      用 3 秒探针视频测的时候一直点不动，换成 6 分 54 秒的真片才可点。
 *      所以这里是「禁用就跳过并告警」，不是「点不动就报错」。
 *   2. 判定状态必须用「空格包裹 + 排除 unchecked」，和定时开关同一个坑
 *      （`unchecked` 里也含 `checked` 子串）。
 *   3. 开关在「内容设置」区，常在视口外（实测 y=1137，视口高 1076），
 *      要先 scrollIntoView。
 *   4. **绝对不要用屏幕绝对坐标点这个开关。** 开关只有 40×24，
 *      上下紧贴的是「加入合集」（上）和「添加内容类型声明」（下），
 *      行间距不到 46px。之前为了躲左侧「原创声明」文字的 tooltip，
 *      我用 `mouse.move(cx, cy + 46)` 做「从正下方垂直接近」，
 *      结果落点正好压进「添加内容类型声明」那一行，hover 把它展开成下拉面板，
 *      面板弹回来盖住开关，紧接着的 click 就落进了面板里——
 *      用户看到的现象是「你打开的都是其他内容，不是原创声明开关」。
 *      更糟的是重试循环每轮重复同一动作，所以次次错、还特别慢。
 *      → 正确做法：`page.click(selector, { position })`，
 *        坐标是**相对元素左上角**的偏移，走 native CDP，
 *        不会先悬停到相邻行，布局变化也不影响。
 */
async function setOriginal(page, want = true) {
  log("STEP 原创声明");
  const t0 = Date.now();

  // 只清「真·遮罩」，全程不做绝对坐标点击（原因见下）
  await dismissBlockingDialogs(page);

  const readState = () =>
    page.evaluate(() => {
      const w = document.querySelector(".original-wrapper");
      if (!w) return null;
      const sim = w.querySelector(".d-switch-simulator");
      const box = w.querySelector(".d-switch");
      const inp = w.querySelector("input");
      const c = " " + (sim ? sim.className || "" : "") + " ";
      return {
        on: c.includes(" checked ") && !c.includes(" unchecked "),
        disabled:
          /disabled/.test(sim ? sim.className || "" : "") ||
          /disabled/.test(box ? box.className || "" : "") ||
          !!(inp && inp.disabled),
      };
    });

  const exists = await page.evaluate(() => {
    const w = document.querySelector(".original-wrapper");
    if (!w) return false;
    w.scrollIntoView({ block: "center" });
    return true;
  });
  if (!exists) {
    log("  ⚠️  页面上找不到「原创声明」，跳过");
    return { original: null, skipped: true, reason: "no-original-wrapper" };
  }
  await page.waitForTimeout(ri(400, 700));

  let st = await readState();
  if (!st) {
    log("  ⚠️  读不到原创开关状态，跳过");
    return { original: null, skipped: true, reason: "no-state" };
  }

  // 典型禁用的原因：视频不足 15 秒。这不是脚本错，不打断发布。
  if (st.disabled) {
    log("  ⚠️  原创声明开关是禁用态（常见原因：视频时长不足 15 秒），跳过");
    return { original: false, skipped: true, reason: "disabled" };
  }

  if (st.on === want) {
    log(`  原创声明已是${want ? "开启" : "关闭"}，跳过`);
    return { original: st.on, skipped: true, reason: "already" };
  }

  // ⚠️⚠️ 核心修正（2026-12-09，用户当场指出「你打开的都是其他内容」）：
  //   之前用 `page.mouse.move(cx, cy + 46)` 做「从下方垂直接近开关」，
  //   想躲开左侧「原创声明」文字的 tooltip。但开关高只有 24px，
  //   下方 46px 正好是**下一行「添加内容类型声明」**——
  //   鼠标一 hover 到那一行，它就展开下拉面板，面板盖住开关，
  //   紧接着的 click 落到面板里 → 界面表现就是「点了别的功能」，
  //   而且重试循环每轮都重复同一个动作，所以次次都错、每次都慢。
  //
  //   正确答案：**按元素点，不用屏幕绝对坐标**。
  //   `page.click(selector, { position })` 走 native CDP，
  //   坐标是**相对元素左上角**的偏移，行高/布局变化都不影响，
  //   也不会先把鼠标悬停到别的行上去。
  //   落点取开关右侧（x=32/40），离左边文字最远，不会触发 tooltip。
  let ok = false;
  let lastErr = null;
  for (let i = 1; i <= 3 && !ok; i++) {
    // 每轮都先清遮挡：除了 el-dialog（内容合作报错窗），
    // 还要清 .d-drawer（活动详情抽屉，z-index 600 全屏遮罩）。
    // 抽屉拦住点击时 page.click 会抛 ElementResolutionError
    // 「<div> intercepts pointer events」，不是这里能硬点的。
    await dismissBlockingDialogs(page);
    await page.evaluate(() => {
      const w = document.querySelector(".original-wrapper");
      if (w) w.scrollIntoView({ block: "center" });
    });
    await page.waitForTimeout(ri(250, 450));

    try {
      await page.click(".original-wrapper .d-switch-simulator", {
        position: { x: 32, y: 12 },
        timeout: 5000,
        label: `点原创声明开关（${want ? "开" : "关"}）`,
      });
      lastErr = null;
    } catch (e) {
      lastErr = e.message || String(e);
      log(`  点击被拦截（第 ${i} 次）：${lastErr.slice(0, 90)}`);
      continue;
    }

    // ⚠️ 开开关会弹二次确认框。不处理它的话：
    //   ① 遮罩盖住整页，后面点发布无效；
    //   ② 开关此时已经是 checked，只看开关状态会误判成功。
    //   所以确认框必须在「判定成功」之前处理掉。
    if (want) {
      const cf = await confirmOriginalDialog(page);
      if (cf.confirmed) log("  二次确认完成");
    }

    // 短轮询确认，不用固定长 sleep
    const ws = Date.now();
    while (Date.now() - ws < 2500) {
      await page.waitForTimeout(200);
      st = await readState();
      if (st && st.on === want) {
        ok = true;
        break;
      }
    }
    if (!ok && i < 3) log(`  开关没生效（on=${st ? st.on : "null"}），重试第 ${i} 次`);
  }

  if (!ok) {
    throw new Error(
      `原创声明没${want ? "打开" : "关闭"}：当前 on=${st ? st.on : "null"}` +
        (lastErr ? `；最后一次点击错误：${lastErr.slice(0, 120)}` : "")
    );
  }

  log(`  原创声明已${want ? "开启" : "关闭"}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
  return { original: st.on, skipped: false };
}

/**
 * 处理打开原创开关后弹出的**二次确认框**。
 *
 * ⚠️ 这一步是必须的，而且极易漏：
 *   点开 `.d-switch-simulator` 后，开关会**立刻变成 checked**，
 *   但同时弹出一个 `.d-modal-mask` 模态框（1500×797 全屏遮罩），
 *   表格不再可操作。不处理的话后面点发布会被遮罩挡住，
 *   而且从表面看「开关已经开了」，很容易误判成功。
 *
 * 弹窗结构（2026-12-09 实测，1500×797 视口）：
 *   .d-modal-mask
 *     「笔记完成原创声明后，将获得以下权益」
 *     footer（668×64 @ 416,497）
 *       input[type=checkbox]          0×0（不能直接点）
 *       label.d-checkbox.d-checkbox-main-label   0×0（也不能点）
 *       span.d-checkbox-simulator     16×16 @ (416,533)   ← 真正可点
 *         span.d-checkbox-indicator   14×14
 *       「我已阅读并同意《原创声明须知》…」
 *     .d-button「声明原创」120×40 @ (964,521)
 *       未勾选时带 `disabled` 类、点击无效
 *
 * 流程：点 checkbox-simulator → 等按钮去掉 disabled → 点按钮 → 等遮罩消失。
 * 用 `page.click(selector)` 按元素点，不用绝对坐标（同上，避免误触相邻行）。
 */
async function confirmOriginalDialog(page) {
  const hasMask = () => page.evaluate(() => !!document.querySelector(".d-modal-mask"));
  if (!(await hasMask())) {
    log("  没有二次确认框，跳过");
    return { confirmed: false, reason: "no-dialog" };
  }

  const text = await page.evaluate(() => {
    const m = document.querySelector(".d-modal-mask");
    return (m.innerText || "").replace(/\n/g, " | ").slice(0, 100);
  });
  if (!/原创声明/.test(text)) {
    // 不是原创弹窗（可能是「内容合作」之类），交给 dismissBlockingDialogs
    log(`  ⚠️  弹窗内容不像原创声明（${text.slice(0, 40)}），跳过`);
    return { confirmed: false, reason: "unexpected-dialog" };
  }
  log("  二次确认框：勾选「我已阅读并同意」→ 点「声明原创」");

  // 1. 勾选（点 16×16 的 simulator，input 和 label 都是 0×0）
  const already = await page.evaluate(() => {
    const i = document.querySelector(".d-modal-mask input[type=checkbox]");
    return !!(i && i.checked);
  });
  if (!already) {
    await page.click(".d-modal-mask .d-checkbox-simulator", { timeout: 5000, label: "勾选已阅读并同意" });
  }

  // 2. 等「声明原创」按钮解除 disabled
  await waitFor(
    page,
    "「声明原创」按钮可点",
    () => {
      const b = document.querySelector(".d-modal-mask .d-button");
      return b ? !/disabled/.test(b.className || "") : false;
    },
    { timeout: 8000, interval: 150 }
  );

  // 3. 点「声明原创」（弹窗里只有一个 .d-button，就是它）
  await page.click(".d-modal-mask .d-button", { timeout: 5000, label: "点声明原创" });

  // 4. 等遮罩消失
  const t = Date.now();
  while (Date.now() - t < 6000) {
    await page.waitForTimeout(150);
    if (!(await hasMask())) break;
  }
  const gone = !(await hasMask());
  if (!gone) throw new Error("原创声明弹窗点完「声明原创」后没关闭");
  return { confirmed: true };
}
/* ------------------------------------------------------------------ *
 * 9. 定时发布
 * ------------------------------------------------------------------ */

/**
 * 设置定时发布时间。
 *
 * ⚠️ 这个日期控件是三块拼起来的：
 *   - 开关    .post-time-switch-container .custom-switch-switch（40×24）
 *   - 输入框  .date-picker-container input.d-text，显示 "2026-12-09 17:46"
 *   - 弹层    .d-datepicker-calendar（左边日历）+ .d-timepicker-body（右边时/分两列滚轮）
 *
 * 时/分列是 **scrollTop 驱动的滚轮**，不是列表点击。必须先 wheel 把目标滚进
 * 可视区（661~945），再点。直接点可视区外的项是点不到的（坐标在容器外）。
 */
async function setSchedule(page, s) {
  log("STEP 设置定时发布", s.date, s.time);
  await scrollIntoViewByText(page, "定时发布");

  // 开关已经打开就跳过（续跑）
  // ⚠️ 判定必须用「空格包裹 + 排除 unchecked」：
  //    className 是 "d-switch-simulator unchecked --color-bg-fill"，
  //    里面也含 "checked" 这个子串，/checked/.test() 会永远返回 true。
  const on = await page.evaluate(() => {
    const sw = document.querySelector(".post-time-switch-container .d-switch-simulator");
    if (!sw) return false;
    const c = " " + (sw.className || "") + " ";
    return c.includes(" checked ") && !c.includes(" unchecked ");
  });
  if (!on) {
    const sw = await page.evaluate(() => {
      const el = document.querySelector(".post-time-switch-container .custom-switch-switch");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    });
    if (!sw) throw new Error("找不到「定时发布」开关（.custom-switch-switch）");
    await clickBox(page, sw, "打开定时发布");
    await waitFor(page, "定时开关生效", () => !!document.querySelector(".date-picker-container input.d-text"), {
      timeout: 15000,
    });
    await page.waitForTimeout(ri(800, 1200));
  }

  // 打开日期弹层
  const input = await page.evaluate(() => {
    const el = document.querySelector(".date-picker-container input.d-text");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!input) throw new Error("找不到定时日期输入框");
  await clickBox(page, input, "打开日期选择器");
  await page.waitForTimeout(ri(1800, 2400));

  const calOpen = await page.evaluate(() => !!document.querySelector(".d-datepicker-calendar"));
  if (!calOpen) throw new Error("点了日期框，但日历面板没出来");

  // --- 选日期 ---
  const target = new Date(s.date + "T00:00:00");
  const wantDay = target.getDate();
  const wantMonth = target.getMonth() + 1;
  const wantYear = target.getFullYear();

  // 翻月：面板顶部有 « < 2026年 12月 > » 四个按钮
  let guard = 0;
  while (guard++ < 24) {
    const head = await page.evaluate(() => {
      const el = document.querySelector(".d-datepicker-calendar, .d-datepicker-body");
      const t = el ? el.innerText || "" : "";
      const m = t.match(/(\d{4})年\s*(\d{1,2})月/);
      return m ? { y: Number(m[1]), m: Number(m[2]) } : null;
    });
    if (!head) break;
    if (head.y === wantYear && head.m === wantMonth) break;

    const dir = head.y * 12 + head.m < wantYear * 12 + wantMonth ? "next" : "prev";
    const arrow = await page.evaluate((dir) => {
      // 月份两侧的箭头：右箭头在「月」右边，左箭头在「年」左边
      const cands = [...document.querySelectorAll(".d-datepicker-suffix, [class*=arrow], [class*=prev], [class*=next], .d-icon")]
        .filter((e) => {
          const b = e.getBoundingClientRect();
          return b.width > 8 && b.width < 40 && b.height > 8 && b.height < 40;
        })
        .map((e) => {
          const b = e.getBoundingClientRect();
          return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), cx: b.x + b.width / 2 };
        })
        .filter((o) => o.y > 330 && o.y < 400);
      if (!cands.length) return null;
      cands.sort((a, b) => a.cx - b.cx);
      return dir === "next" ? cands[cands.length - 1] : cands[0];
    }, dir);
    if (!arrow) break;
    await humanClick(page, arrow.x, arrow.y, dir === "next" ? "下一月" : "上一月");
    await page.waitForTimeout(ri(600, 900));
  }

  const dayBox = await page.evaluate(({ wantDay }) => {
    const cal = document.querySelector(".d-datepicker-calendar");
    if (!cal) return null;
    // 只取「当月」的格子：带 d-datepicker-cell-main 且不带 disabled
    const cells = [...cal.querySelectorAll(".d-datepicker-cell")].filter((c) => !/disabled/.test(c.className || ""));
    for (const c of cells) {
      const span = c.querySelector(".d-datepicker-cell-main span");
      const t = span ? (span.innerText || "").trim() : "";
      if (t === String(wantDay)) {
        const b = c.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
      }
    }
    return null;
  }, { wantDay });
  if (!dayBox) throw new Error(`日历里点不到 ${wantYear}-${wantMonth}-${wantDay}`);
  await clickBox(page, dayBox, `选 ${wantDay} 日`);
  await page.waitForTimeout(ri(1500, 2000));

  // --- 选时、分 ---
  await setClock(page, Number(s.time.split(":")[0]), Number(s.time.split(":")[1]));

  // 收起面板（点面板外空白）
  await page.mouse.move(900, 400);
  await page.waitForTimeout(ri(180, 300));
  await page.mouse.click(900, 400, { label: "收起日期面板" });
  await page.waitForTimeout(ri(1000, 1500));

  const got = await page.evaluate(() => {
    const el = document.querySelector(".date-picker-container input.d-text");
    return el ? el.value : null;
  });
  const want = `${s.date} ${s.time}`;
  if (got !== want) {
    throw new Error(`定时时间没设对：页面是「${got}」，期望「${want}」`);
  }
  log("  定时", got);
}

/**
 * 时/分两列滚轮。
 * 列高 284（可视 661~945），每行 28.6px，scrollTop 直接对应滚到第几行。
 * 先 wheel 滚到目标附近，再点目标行中心。
 */
async function setClock(page, hour, minute) {
  for (const [colIdx, value, label] of [[0, hour, "时"], [1, minute, "分"]]) {
    // 1. 读当前状态 + 目标项相对当前视口的偏移
    const st = await page.evaluate(({ colIdx, value }) => {
      const bars = [...document.querySelectorAll(".d-timepicker-timebar")];
      const b = bars[colIdx];
      if (!b) return null;
      const bb = b.getBoundingClientRect();
      const el = [...b.querySelectorAll("*")].find(
        (x) => x.children.length === 0 && (x.innerText || "").trim() === String(value)
      );
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        st: b.scrollTop,
        box: { x: Math.round(bb.x), y: Math.round(bb.y), w: Math.round(bb.width), h: Math.round(bb.height) },
        // 目标项中心相对列顶的偏移（可正可负 = 在视口上方）
        offsetFromTop: Math.round(r.y + r.height / 2 - bb.y),
        rowH: r.height || 28,
        viewH: Math.round(bb.height),
      };
    }, { colIdx, value });
    if (!st) throw new Error(`找不到${label}列或${label}列里没有 ${value}`);

    const cx = st.box.x + Math.round(st.box.w / 2);
    const cy = st.box.y + Math.round(st.box.h / 2);
    await page.mouse.move(cx, cy);
    await page.waitForTimeout(ri(250, 400));

    // 2. 一次性滚到位：目标要在视口中段（留 1/4 边距），
    //    直接按 delta 换算 wheel 距离，别一轮 80px 磨 10 次。
    const safeTop = Math.round(st.viewH * 0.22);
    const safeBottom = Math.round(st.viewH * 0.78);
    if (st.offsetFromTop < safeTop || st.offsetFromTop > safeBottom) {
      const want = Math.round(st.viewH / 2); // 目标落在列中间
      const delta = st.offsetFromTop - want;
      // wheel 的 scrollTop 与实际像素基本 1:1；分两次给，像人滚的
      const half = Math.round(delta / 2);
      await page.mouse.wheel(0, half, { label: `滚动${label}列` });
      await page.waitForTimeout(ri(450, 700));
      await page.mouse.wheel(0, delta - half, { label: `滚动${label}列补` });
      await page.waitForTimeout(ri(500, 800));
    }

    // 3. 兜底：如果一次没滚准，小步逼近（最多 8 轮）
    let guard = 0;
    while (guard++ < 8) {
      const cur = await page.evaluate(({ colIdx, value }) => {
        const bars = [...document.querySelectorAll(".d-timepicker-timebar")];
        const b = bars[colIdx];
        const bb = b.getBoundingClientRect();
        const el = [...b.querySelectorAll("*")].find(
          (x) => x.children.length === 0 && (x.innerText || "").trim() === String(value)
        );
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          mid: Math.round(r.y + r.height / 2),
          top: Math.round(bb.y),
          bottom: Math.round(bb.y + bb.height),
        };
      }, { colIdx, value });
      if (!cur) throw new Error(`${label}列里找不到 ${value}`);
      if (cur.mid > cur.top + 30 && cur.mid < cur.bottom - 30) break;
      await page.mouse.wheel(0, cur.mid < cur.top ? -120 : 120, { label: `滚动${label}列` });
      await page.waitForTimeout(ri(450, 650));
    }

    // 3. 点目标行
    const pos = await page.evaluate(({ colIdx, value }) => {
      const bars = [...document.querySelectorAll(".d-timepicker-timebar")];
      const b = bars[colIdx];
      const el = [...b.querySelectorAll("*")].find(
        (x) => x.children.length === 0 && (x.innerText || "").trim() === String(value)
      );
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }, { colIdx, value });
    if (!pos) throw new Error(`${label}列里点不到 ${value}`);
    await clickBox(page, pos, `选 ${value} ${label}`);
    await page.waitForTimeout(ri(700, 1100));
    log(`  ${label} = ${value}`);
  }
}

/* ------------------------------------------------------------------ *
 * 9. 提交
 * ------------------------------------------------------------------ */

async function submit(page) {
  log("STEP 提交");

  // 提交前最后核对一遍（防止前面的步骤有静默失败）
  const state = await page.evaluate(() => {
    const ed = document.querySelector(".tiptap.ProseMirror");
    const title = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
    const dp = document.querySelector(".date-picker-container input.d-text");
    const sw = document.querySelector(".post-time-switch-container .d-switch-simulator");
    const row = [...document.querySelectorAll("*")].find(
      (e) => e.children.length <= 4 && (e.innerText || "").includes("加入合集") && e.getBoundingClientRect().height < 80
    );
    const topics = [...document.querySelectorAll(".tiptap.ProseMirror span")]
      .map((s) => (s.innerText || "").trim())
      .filter((t) => t.includes("[话题]"));
    const btn = document.querySelector("xhs-publish-btn");
    return {
      title: title ? title.value : null,
      descLen: ed ? (ed.innerText || "").length : 0,
      descTail: ed ? (ed.innerText || "").slice(-120) : "",
      topicCount: topics.length,
      dateVal: dp ? dp.value : null,
      // ⚠️ 同 setSchedule 的判定：「unchecked」也含 "checked" 子串，必须排除
      timerOn: (() => {
        if (!sw) return false;
        const c = " " + (sw.className || "") + " ";
        return c.includes(" checked ") && !c.includes(" unchecked ");
      })(),
      collectionRaw: row ? (row.innerText || "").replace(/\n/g, " | ").trim() : null,
      // 原创声明的状态（禁用时记为 null，不算失败）
      originalOn: (() => {
        const w = document.querySelector(".original-wrapper");
        if (!w) return null;
        const sim = w.querySelector(".d-switch-simulator");
        const box = w.querySelector(".d-switch");
        const inp = w.querySelector("input");
        const disabled =
          /disabled/.test(sim ? sim.className || "" : "") ||
          /disabled/.test(box ? box.className || "" : "") ||
          !!(inp && inp.disabled);
        if (disabled) return "disabled";
        const c = " " + (sim ? sim.className || "" : "") + " ";
        return c.includes(" checked ") && !c.includes(" unchecked ");
      })(),
      submitText: btn ? btn.getAttribute("submit-text") : null,
      submitDisabled: btn ? btn.getAttribute("submit-disabled") : null,
    };
  });

  if (state.title !== TITLE) throw new Error(`提交前核对失败：标题「${state.title}」`);
  if (state.descLen < Math.max(10, Math.floor(DESC.length * 0.5))) {
    throw new Error(`提交前核对失败：正文只有 ${state.descLen} 字`);
  }
  if (TAGS.length && state.topicCount < Math.min(2, TAGS.length)) {
    throw new Error(`提交前核对失败：话题只插进去 ${state.topicCount} 个`);
  }
  if (SCHEDULE) {
    const want = `${SCHEDULE.date} ${SCHEDULE.time}`;
    if (!state.timerOn) throw new Error("提交前核对失败：定时开关没打开");
    if (state.dateVal !== want) {
      throw new Error(`提交前核对失败：定时「${state.dateVal}」，期望「${want}」`);
    }
    if (state.submitText !== "定时发布") {
      throw new Error(`提交前核对失败：按钮文案是「${state.submitText}」，期望「定时发布」`);
    }
  }
  if (COLLECTION && COLLECTION_REQUIRED) {
    if (!state.collectionRaw || !state.collectionRaw.includes(COLLECTION)) {
      throw new Error(`提交前核对失败：合集没选上（当前「${state.collectionRaw}」）`);
    }
  }
  // 原创声明：要开就必须真开；disabled（视频太短）时放行
  if (ORIGINAL_REQUIRED && state.originalOn !== true && state.originalOn !== "disabled") {
    throw new Error(`提交前核对失败：原创声明没打开（当前 ${JSON.stringify(state.originalOn)}）`);
  }
  if (state.originalOn === "disabled") {
    log("  ⚠️  原创声明开关是禁用态（视频不足 15 秒），已跳过");
  }
  if (state.submitDisabled === "true") {
    throw new Error("提交前核对失败：发布按钮是 disabled 状态");
  }
  log("  核对通过", JSON.stringify({ ...state, descTail: undefined }));

  if (NO_SUBMIT) {
    log("  --no-submit：核对通过即停，不点发布");
    return "skipped";
  }

  /**
   * ⚠️ 发布按钮是自定义元素 <xhs-publish-btn>，内部 canvas 绘制，
   *    innerText 永远为空、querySelector 也找不到内部按钮。
   *    它的外层矩形是 864×90（含左侧「暂存离开」），
   *    真正的「发布」按钮在**右半边约 75% 处**，垂直居中。
   */
  const area = await page.evaluate(() => {
    const el = document.querySelector("xhs-publish-btn");
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!area) throw new Error("找不到发布按钮（xhs-publish-btn）");

  const btnX = area.x + Math.round(area.w * 0.58);
  const btnY = area.y + Math.round(area.h * 0.5);
  await page.waitForTimeout(ri(600, 1000));
  await humanClick(page, btnX, btnY, "点击发布");

  // 成功信号：跳到 /publish/success 或页面出现「发布成功」
  // ⚠️ 同时必须盯着 toast：标题超 20 字这类校验失败**不会报错**，
  //    页面停在发布页、按钮仍可点，只会弹一句「标题最多输入20字哦~」。
  //    只等 success 的话，90 秒后的报错是「等待超时: 发布成功」——完全看不出根因。
  await waitFor(
    page,
    "发布成功",
    () => {
      const toasts = [...document.querySelectorAll("[class*=toast],[class*=message],[class*=notification]")]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 50 && r.height > 10 && (e.innerText || "").trim();
        })
        .map((e) => (e.innerText || "").trim());
      if (toasts.some((t) => /最多|不能超过|上限|请填写|失败/.test(t))) {
        return { blocked: toasts };
      }
      if (location.pathname.includes("/publish/success")) return true;
      const t = document.body.innerText || "";
      return t.includes("发布成功");
    },
    { timeout: 90000, interval: 1500 }
  ).then((r) => {
    if (r && r.blocked) {
      throw new Error("平台拒绝了提交（toast）: " + r.blocked.join(" / "));
    }
  });
  log("  发布成功");
  await page.waitForTimeout(ri(2000, 3000));
}

/* ------------------------------------------------------------------ *
 * 10. 到笔记管理核对
 * ------------------------------------------------------------------ */

async function verifyManage(page) {
  log("STEP 到笔记管理核对");
  await page.goto(XHS.manage, { timeout: 60000 });
  await page.waitForTimeout(ri(3000, 4000));

  await waitFor(page, "笔记列表", () => document.querySelectorAll(".note-card").length > 0, { timeout: 40000 });

  const info = await page.evaluate((wantTitle) => {
    const cards = [...document.querySelectorAll(".note-card")];
    const norm = (s) => String(s || "").replace(/\s+/g, "");
    const wanted = norm(wantTitle).slice(0, 12);
    const hit = cards.find((c) => {
      const t = c.querySelector(".note-card__title");
      return t && norm(t.innerText).includes(wanted);
    });
    const read = (c) => {
      const raw = (c.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const title = ((c.querySelector(".note-card__title") || {}).innerText || "").trim();
      const time = ((c.querySelector(".note-card__time") || {}).innerText || "").trim();
      let noteId = null;
      try { noteId = JSON.parse(c.getAttribute("data-impression") || "{}").noteTarget?.value?.noteId || null; } catch (_) {}
      // 卡片文本结构：「状态标签 / 标题 / 定时时间 / 时长 / 数据…」
      const idx = raw.findIndex((s) => s === title);
      const before = idx > 0 ? raw.slice(0, idx) : [];
      const after = idx >= 0 ? raw.slice(idx + 1) : raw;
      return {
        title,
        createdAt: time || null,
        noteId,
        statusTag: before.find((s) => /^(审核中|已发布|未通过)$/u.test(s)) || null,
        statusText: after.find((s) => /定时发布|^\d{4}-\d{2}-\d{2}/.test(s)) || null,
        raw: raw.slice(0, 6),
      };
    };
    return {
      total: (() => {
        const m = (document.body.innerText || "").match(/全部\s*(\d+)/);
        return m ? parseInt(m[1], 10) : null;
      })(),
      found: hit ? read(hit) : null,
      firstThree: cards.slice(0, 3).map(read),
    };
  }, TITLE);

  if (info.found) {
    log("  笔记卡片", JSON.stringify(info.found));
  } else {
    log("  笔记卡片 (列表前三)", JSON.stringify(info.firstThree));
  }
  log("  全部笔记", info.total);
  return {
    card: info.found ? JSON.stringify(info.found) : null,
    cardInfo: info.found,
    listed: info.firstThree,
    count: info.total,
  };
}

/**
 * 只读复查：先在「全部」里按作品 ID（data-impression 的 noteId）或
 * 原标题+提交窗口找卡片，再只读切换「已发布 / 审核中 / 未通过」筛选页
 * 确认它所在的状态页。只点筛选标签，不点编辑/发布。
 */
async function verifyManaged(page, options = {}) {
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  const wantedWorkId = options.workId ? String(options.workId) : null;
  await page.goto(XHS.manage, { timeout: 60000 });
  await page.waitForTimeout(ri(3000, 4000));
  await waitFor(page, "笔记列表", () => document.querySelectorAll(".note-card").length > 0, { timeout: 40000 });

  const info = await page.evaluate(({ wantTitle, windowFrom, windowTo, wantedWorkId }) => {
    const norm = (s) => String(s || "").replace(/\s+/g, "");
    const wanted = norm(wantTitle).slice(0, 12);
    const parseTime = (text) => {
      const m = String(text || "").match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*(\d{1,2}):(\d{2})/);
      if (!m) return null;
      return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
    };
    const read = (c) => {
      const raw = (c.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const title = ((c.querySelector(".note-card__title") || {}).innerText || "").trim();
      const time = ((c.querySelector(".note-card__time") || {}).innerText || "").trim();
      let noteId = null;
      try { noteId = JSON.parse(c.getAttribute("data-impression") || "{}").noteTarget?.value?.noteId || null; } catch (_) {}
      const idx = raw.findIndex((s) => s === title);
      const before = idx > 0 ? raw.slice(0, idx) : [];
      const after = idx >= 0 ? raw.slice(idx + 1) : raw;
      return {
        title, createdAt: time || null, noteId, epoch: parseTime(time),
        statusTag: before.find((s) => /^(审核中|已发布|未通过)$/u.test(s)) || null,
        statusText: after.find((s) => /定时发布|^\d{4}-\d{2}-\d{2}/.test(s)) || null,
        raw: raw.slice(0, 8),
      };
    };
    const all = [...document.querySelectorAll(".note-card")].map(read);
    const byTitle = all.filter((c) => c.title && norm(c.title).includes(wanted));
    const candidates = wantedWorkId ? all.filter((c) => c.noteId === wantedWorkId) : byTitle;
    const inWindow = candidates.filter((c) => c.epoch !== null &&
      (windowFrom === null || c.epoch >= windowFrom) &&
      (windowTo === null || c.epoch <= windowTo));
    let hit = null;
    let matchedBy = null;
    let ambiguous = false;
    if (wantedWorkId) {
      if (candidates.length === 1) { hit = candidates[0]; matchedBy = "workId"; }
      else if (candidates.length > 1) { hit = candidates[0]; matchedBy = "workId-ambiguous"; ambiguous = true; }
      else matchedBy = "workId-miss";
    } else if (inWindow.length === 1) { hit = inWindow[0]; matchedBy = "title-window"; }
    else if (inWindow.length > 1) { hit = inWindow[0]; matchedBy = "title-window-ambiguous"; ambiguous = true; }
    else if (byTitle.length) matchedBy = "title-stale";
    return {
      found: hit, matchedBy, ambiguous, sameTitleCount: byTitle.length,
      total: all.length, listedTitles: all.slice(0, 3).map((c) => c.title),
    };
  }, { wantTitle: TITLE, windowFrom, windowTo, wantedWorkId });

  let candidate = info.found && !info.ambiguous ? info.found : null;
  let tabStatus = null;
  if (candidate) {
    for (const label of ["已发布", "审核中", "未通过"]) {
      const clicked = await page.evaluate((text) => {
        const el = [...document.querySelectorAll(".tab-item")].find((x) => (x.innerText || "").trim() === text);
        if (!el) return false;
        el.click();
        return true;
      }, label);
      if (!clicked) continue;
      await page.waitForTimeout(2600);
      const contains = await page.evaluate(({ noteId, wanted, when }) => {
        const norm = (s) => String(s || "").replace(/\s+/g, "");
        return [...document.querySelectorAll(".note-card")].some((c) => {
          if (noteId) {
            try { if (JSON.parse(c.getAttribute("data-impression") || "{}").noteTarget?.value?.noteId === noteId) return true; } catch (_) {}
          }
          const title = ((c.querySelector(".note-card__title") || {}).innerText || "").trim();
          const time = ((c.querySelector(".note-card__time") || {}).innerText || "").trim();
          return norm(title).includes(norm(wanted).slice(0, 12)) && (!when || time === when);
        });
      }, { noteId: candidate.noteId || null, wanted: TITLE, when: candidate.createdAt || null });
      if (contains) { tabStatus = label; break; }
    }
  }
  if (candidate) {
    if (tabStatus) {
      candidate = { ...candidate, statusTag: tabStatus, statusText: tabStatus === "已发布" ? null : candidate.statusText };
    }
    log("  笔记卡片", JSON.stringify({ title: candidate.title, createdAt: candidate.createdAt, tabStatus, noteId: candidate.noteId ? candidate.noteId.slice(0, 8) + "…" : null }));
    if (!info.matchedBy.startsWith("workId") && info.matchedBy !== "title-window") log("  ⚠️  没有唯一命中本次复核窗口，不能当作本次回执");
  } else {
    log("  笔记卡片 (列表前三)", JSON.stringify(info.listedTitles));
  }
  const fresh = info.matchedBy === "workId" || info.matchedBy === "title-window";
  const cardInfo = candidate ? { ...candidate } : null;
  return {
    card: cardInfo ? JSON.stringify(cardInfo) : null,
    cardInfo,
    cardFresh: fresh,
    matchedBy: info.matchedBy,
    ambiguous: info.ambiguous === true,
    tabStatus,
    workId: cardInfo?.noteId || null,
    sameTitleCount: info.sameTitleCount,
    count: info.total,
  };
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */

/**
 * 收尾。⚠️ 不要用 `finish({ keep: [page] })`：
 *   keep 里的页面会留给用户，空间所有权随之从 agent 转成 user，
 *   而这种「因保留页在用户手里」的空间后续 finish 不会再关它——
 *   每跑一次就永久多一个（B 站那次一次攒了 6 个）。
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

async function main() {
  const t0 = Date.now();
  // space 名要能区分不同 EP：`episode` 常常就是目录名「成品」，
  // 不同系列都有「成品」目录，同名会撞上已存在的 space。
  const epTag = [INPUT.episode || "", (VIDEO || "").split("/").pop() || ""]
    .filter(Boolean)
    .join(" ");
  const spaceName = INPUT.verifyOnly
    ? ("xiaohongshu verify " + (TITLE || "").slice(0, 16)).trim()
    : ("xiaohongshu publish " + epTag + " " + (TITLE || "").slice(0, 12)).trim();
  const task = await taskSpace(spaceName, INPUT.profileId ? { profileId: INPUT.profileId } : {});
  log("TaskSpace", task.spaceId, "ownership:", task.ownership);

  let page = null;
  let step = "初始化";
  try {
    if (INPUT.verifyOnly) {
      step = "核对";
      try {
        // 只读复查：先实时核对账号，再仅打开笔记管理列表和状态筛选。
        if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
        page = (await task.pages())[0] || await task.newPage();
        const info = await verifyManaged(page, {
          window: INPUT.verifyWindow || null,
          workId: INPUT.verifyWorkId || null,
        });
        const payload = {
          platform: "xiaohongshu", title: TITLE, manageUrl: XHS.manage,
          card: info.card, cardInfo: info.cardInfo, cardFresh: info.cardFresh,
          matchedBy: info.matchedBy, ambiguous: info.ambiguous, tabStatus: info.tabStatus,
          workId: info.workId || null, sameTitleCount: info.sameTitleCount, totalCount: info.count,
          unverified: !info.card || info.cardFresh !== true || info.ambiguous === true,
          verifyOnly: true,
          note: info.ambiguous ? "小红书笔记管理有多张同标题卡片落在复核窗口内，不能确认是哪一张。" : null,
        };
        console.log("VERIFY " + JSON.stringify(payload));
      } finally {
        await closeSpace(task);
      }
      return;
    }

    step = "打开发布页";
    page = await openPublishPage(task);

    // 续跑：视频已经在上传/传完了就跳过上传
    const alreadyUploaded = await page.evaluate(() => {
      const t = document.body.innerText || "";
      const uploading = /上传中\s*\d+%/.test(t);
      return (
        !uploading &&
        !!document.querySelector('input[placeholder="填写标题会有更多赞哦"]') &&
        !!document.querySelector(".tiptap.ProseMirror")
      );
    });

    if (alreadyUploaded) {
      log("STEP 视频已在上传/传完，跳过上传");
    } else {
      step = "上传视频";
      await uploadVideo(page);
    }

    step = "填写标题";
    await setTitle(page);

    step = "填写正文";
    await setBody(page);

    step = "添加话题";
    const tagResult = await addTopics(page, TAGS);

    step = "设置封面";
    const coverName = await setCover(page, COVER);
    let originalResult = null;

    let collectionApplied = null;
    if (COLLECTION) {
      step = "加入合集";
      try {
        await setCollection(page, COLLECTION);
        collectionApplied = true;
      } catch (e) {
        collectionApplied = false;
        if (COLLECTION_REQUIRED) throw e;
        log("⚠️  合集没加上（required=false，继续）:", e.message);
      }
    } else {
      log("STEP 合集（未配置，跳过）");
    }

    if (SCHEDULE) {
      step = "设置定时发布";
      await setSchedule(page, SCHEDULE);
    } else {
      log("STEP 定时（未配置，立即发布）");
    }

    step = "原创声明";
    const orig = await setOriginal(page, ORIGINAL_REQUIRED);
    originalResult = orig;

    step = "提交";
    // 预检之后、点击提交之前再读一次账号；预演也核对，不一致就不继续。
    if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
    if (!NO_SUBMIT) {
      log("STAGE submit");
    }
    const submitResult = await submit(page);

    let verify = { card: null, count: null };
    if (submitResult === "skipped") {
      const snap = await page.evaluate(() => {
        const ed = document.querySelector(".tiptap.ProseMirror");
        const title = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
        const dp = document.querySelector(".date-picker-container input.d-text");
        return {
          title: title ? title.value : null,
          descLen: ed ? (ed.innerText || "").length : 0,
          dateVal: dp ? dp.value : null,
          topics: [...document.querySelectorAll(".tiptap.ProseMirror span")]
            .map((s) => (s.innerText || "").trim())
            .filter((t) => t.includes("[话题]")).length,
        };
      });
      log("DRY_SNAPSHOT " + JSON.stringify(snap));
    } else {
      step = "核对";
      verify = await verifyManage(page);
    }
    const xhsCard = verify.cardInfo || null;
    const xhsScheduleHit = String(xhsCard?.statusText || "").match(/(\d{4}-\d{2}-\d{2}\s*\d{1,2}:\d{2})|(\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})/u);
    const scheduledLabel = SCHEDULE && xhsScheduleHit ? xhsScheduleHit[0] : null;

    const result = {
      platform: "xiaohongshu",
      episode: INPUT.episode,
      title: TITLE,
      published: submitResult !== "skipped",
      dryRun: submitResult === "skipped",
      scheduled: !!SCHEDULE,
      scheduledFor: SCHEDULE ? `${SCHEDULE.date} ${SCHEDULE.time}` : null,
      timezone: SCHEDULE ? SCHEDULE.timezone : null,
      collection: COLLECTION,
      original: originalResult ? originalResult.original : null,
      originalSkipped: originalResult ? originalResult.skipped || false : null,
      originalReason: originalResult ? originalResult.reason || null : null,
      topics: tagResult.final,
      topicsFailed: tagResult.failed,
      cover: coverName,
      descriptionLength: DESC.length,
      titleLength: TITLE.length,
      manageUrl: XHS.manage,
      card: verify.card,
      cardInfo: verify.cardInfo,
      workId: xhsCard?.noteId || null,
      totalCount: verify.count,
      unverified: submitResult !== "skipped" && !xhsCard,
      scheduledLabel,
      scheduleSource: scheduledLabel ? "platform" : null,
      collectionApplied,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
      note: submitResult === "skipped"
        ? "--no-submit：全流程校验通过，未真实发布"
        : SCHEDULE
          ? "到点前在笔记管理里状态为「审核中 + 定时发布」，到点自动发布"
          : "已立即发布",
    };
    log("DONE " + JSON.stringify(result));

    // 收尾一律 keep: []。
    // ⚠️ 别用 keep: [page]：保留页面会让空间所有权转成 user，
    // 而这种空间 finish 不会再关，每跑一次就永久多一个。
    await closeSpace(task);
    return result;
  } catch (e) {
    const shot = page
      ? await page.screenshot({ path: "/tmp/xhs_publish_fail.png", fullPage: true }).catch(() => null)
      : null;
    log("FAILED_AT " + step);
    log("ERROR " + (e && e.message ? e.message : String(e)));
    if (shot) log("SCREENSHOT " + shot);
    if (INPUT.closeSpaceOnFail) {
      await closeSpace(task).catch(() => {});
    } else {
      log(`⚠️  空间 ${task.spaceId} 已保留（失败现场）。要续跑: --space ${task.spaceId}；` +
          `不再需要就执行: ego-browser nodejs <<< 'const t=await takeOverTaskSpace(${task.spaceId}); await t.finish({keep:[]});'`);
    }
    throw e;
  }
}

await main();

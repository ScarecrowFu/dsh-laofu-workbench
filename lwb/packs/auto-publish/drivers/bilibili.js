// B 站（member.bilibili.com）视频投稿驱动脚本。
//
// 由 publish_bilibili.py 把 publish.json 注入到 __INPUT__ 后交给 ego-browser 跑。
// 不要直接执行这个文件。
//
// 设计原则（和 dy_publish.js 一致）：
//   - 不用内部 API，全部走 UI，轨迹要像人
//   - 每个动作前 mouse.move 两段式，随机延迟 70~250ms
//   - 中文用 insertText 逐字，长文本用 paste
//   - 每个关键步骤都要有「可见的成功信号」再往下走，不靠 sleep
//
// 关键 DOM（2026-12 实测，1080p / 1920 宽）：
//   投稿入口    .nav-upload-btn.newApp            @ (100,105) 136×41
//   上传按钮    .upload-btn.no-events             @ (1060,579)
//   标题        input[placeholder="请输入稿件标题"]
//   创作声明    input[placeholder="请选择符合您视频内容的创作声明"]
//   分区        .select-controller → .drop-list-v2-container > .drop-list-v2-item
//   标签        input[placeholder="按回车键Enter创建标签"]，chip 是 .label-item-v2-container
//               默认会带 3 个（电视剧/日剧/影视剪辑），必须先删干净
//   简介        .ql-editor（Quill 富文本，用 paste）
//   封面        .cover-slot 悬停 → 「封面设置」.edit-text → 弹窗
//               弹窗内 .cover-editor-panel-select .upload-area 才是真上传热区
//   定时        .switch-container（32×20）→ 日期 .date-picker-date / 时间 .date-picker-timer
//   合集        .season-enter → .season-item
//   提交        .submit-add
//
// 踩过的坑写在 references/bilibili.md，改脚本前先看那篇。

const INPUT = __INPUT__;

const BILI = {
  home: "https://member.bilibili.com/platform/home",
  upload: "https://member.bilibili.com/platform/upload/video/frame",
  manage: "https://member.bilibili.com/platform/upload-manager/article",
  // 收益管理 → 悬赏带货。投稿后核对商品是否真落库要靠这个页面。
  xsGoods: "https://member.bilibili.com/platform/allowance/mutual_up",
};

const bl = (INPUT.platforms || {}).bilibili || {};
const SCHEDULE = bl.schedule || null;
// --no-submit：跑到「提交前核对通过」就停，不点「立即投稿」。
// 用来验证脚本的每一步（上传/标题/标签/分区/简介/封面/定时/合集）而不产生真实投稿。
const NO_SUBMIT = !!INPUT.noSubmit;
const TAGS = (bl.tags || INPUT.tags || []).slice(0, 10);
const ZONE = bl.zone || "人工智能";
const DECLARE = bl.declare || "内容无需标注";
const SEASON = bl.season || null;
// 商业推广 → 视频带货 → 视频框下 挂商品。
// 形如 "课程名" 或 { name: "课程名", required: true }
const GOODS = bl.goods || null;
const GOODS_NAME = GOODS ? (typeof GOODS === "string" ? GOODS : GOODS.name) : null;
// required: false 时挂不上只警告不中断；默认 true（配了就必须挂上）
const GOODS_REQUIRED = GOODS ? !(typeof GOODS === "object" && GOODS.required === false) : false;
const TZ_LABEL =
  bl.timezone || "(UTC+08:00) Beijing, Chongqing, Hong Kong SAR, Urumqi";
const COVER = (INPUT.covers || {})["4:3"] || bl.cover || null;
const VIDEO = INPUT.video;
const TITLE = INPUT.title || "";
const DESC = INPUT.description || "";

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

/** 点页面元素中心（finderFn 在页面内执行，返回 {x,y,w,h}） */
async function clickEl(page, finderFn, label, { fy = 0.5 } = {}) {
  const box = await page.evaluate(finderFn);
  if (!box) throw new Error("元素未找到: " + label);
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h * fy);
  await humanClick(page, x, y, label);
  return { x, y };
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

/** 元素可交互判定（页面内用） */
const VISIBLE = `(e) => e && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0`;

/* ------------------------------------------------------------------ *
 * 1. 打开投稿页
 * ------------------------------------------------------------------ */

async function openUploadPage(task, space) {
  const pages = await task.pages();
  let page = pages.find((p) => p.label === "p1") || pages[0];
  if (!page) page = await task.newPage();

  log("STEP 打开创作中心");
  await page.goto(BILI.home, { timeout: 60000 });
  await page.waitForTimeout(ri(2500, 3500));

  const title = await page.title();
  if (!/创作中心|哔哩哔哩/.test(title)) {
    throw new Error("页面标题不对，可能没登录: " + title);
  }

  // 左上角入口按钮。2026-12 改版：文案从「投稿」变成「发布」，
  // class 从 .nav-upload-btn → .nav-v2-upload，而且点它只展开下拉（视频投稿/短剧/专栏…），
  // 不再直接跳投稿页。所以先 hover 展开再点「视频投稿」；两者都找不到就直连投稿页兜底。
  const btn = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".nav-v2-upload, .nav-upload-btn")].filter(v)[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );

  let entered = false;
  if (btn) {
    // hover 触发下拉，像人一样先移进去停一下
    await page.mouse.move(btn.x + btn.w / 2, btn.y + btn.h / 2, { label: "hover 发布" });
    await page.waitForTimeout(ri(500, 900));

    const item = await page.evaluate(
      ({ vis }) => {
        const v = eval(vis);
        const el = [...document.querySelectorAll(".nav-upload-item, .nav-v2-upload-item")].filter(
          (e) => v(e) && /视频投稿/.test(e.innerText || "")
        )[0];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      },
      { vis: VISIBLE }
    );

    if (item) {
      await clickBox(page, item, "点击视频投稿");
      await page.waitForURL("**/platform/upload/**", { timeout: 30000 }).catch(() => {});
      entered = /\/platform\/upload\//.test(await page.url());
    }
  }

  if (!entered) {
    // 兜底：下拉结构变了 / 按钮没有，直接打开投稿页（实测可用，省掉一次悬停）
    log("  未走下拉入口，直接打开投稿页 URL");
    await page.goto(BILI.upload, { timeout: 60000 });
  }
  await page.waitForTimeout(ri(2500, 3200));

  // 「本地浏览器存在 N 个未提交的视频」续编辑提示：投稿页会记住上次草稿，
  // 不点「不用了」会直接载入旧草稿，标题/简介被覆盖。每次都从空白开始。
  const discard = await page.evaluate(() => {
    const out = [];
    const walk = (el) => {
      if (!(el instanceof Element)) return;
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join("")
        .trim();
      if (own === "不用了") {
        const r = el.getBoundingClientRect();
        if (r.width > 10 && r.height > 10) out.push({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
      }
      el.childNodes.forEach(walk);
    };
    walk(document.body);
    return out[0] || null;
  });
  if (discard) {
    await clickBox(page, discard, "放弃旧草稿（不用了）");
    await page.waitForTimeout(ri(900, 1500));
    log("  已清掉未提交的旧草稿提示");
  }

  // 上传区出现算成功
  await waitFor(
    page,
    "投稿页渲染",
    () => !!document.querySelector(".upload-btn, .upload-area, input[type=file]"),
    { timeout: 40000 }
  );
  log("  已进入投稿页", await page.url());
  return page;
}

/* ------------------------------------------------------------------ *
 * 2. 上传视频
 * ------------------------------------------------------------------ */

async function uploadVideo(page) {
  log("STEP 上传视频");

  // 「上传视频」大按钮，class 是 upload-btn no-events（no-events 只是禁掉了 CSS 事件）
  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".upload-btn")].filter(v)[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );

  const chooserPromise = page.waitForFileChooser({ timeout: 30000 });
  if (box) {
    await clickBox(page, box, "点击上传视频");
  } else {
    // 退路：直接点 file input
    await page.click('input[type="file"][accept*=".mp4"]');
  }

  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error("点「上传视频」没弹出文件选择器: " + e.message);
  }
  await chooser.setFiles(VIDEO);
  log("  已提交文件", VIDEO.split("/").pop());

  // 等「上传完成」。B 站上传期间按钮文字会从 0% 递增，
  // 完成后出现 .task-status-success（文案「上传完成」）。
  await waitFor(
    page,
    "视频上传完成",
    () => {
      const t = document.body.innerText || "";
      return t.includes("上传完成") || t.includes("转码中") || !!document.querySelector(".task-status-success");
    },
    { timeout: 900000, interval: 3000 }
  );
  log("  上传完成，等待表单展开");

  // 表单展开的标志：标题输入框出现
  await waitFor(
    page,
    "投稿表单出现",
    () => !!document.querySelector('input[placeholder="请输入稿件标题"]'),
    { timeout: 120000 }
  );
  await page.waitForTimeout(ri(1500, 2200));
}

/* ------------------------------------------------------------------ *
 * 3. 标题
 * ------------------------------------------------------------------ */

async function setTitle(page) {
  log("STEP 填写标题");
  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector('input[placeholder="请输入稿件标题"]');
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!box) throw new Error("找不到标题输入框");

  await clickBox(page, box, "聚焦标题输入框");
  await page.waitForTimeout(ri(250, 400));

  // 默认值来自文件名（EP03-全片），全选删掉
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForTimeout(ri(120, 220));
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(ri(250, 400));

  await typeSlow(page, TITLE);

  const got = await page.evaluate(
    () => (document.querySelector('input[placeholder="请输入稿件标题"]') || {}).value
  );
  if ((got || "").trim() !== TITLE.trim()) {
    throw new Error(`标题没写对：得到「${got}」，期望「${TITLE}」`);
  }
  log(`  标题 ${TITLE.length} 字`);
}

/* ------------------------------------------------------------------ *
 * 4. 分区
 * ------------------------------------------------------------------ */

async function setZone(page, zoneName) {
  log("STEP 选择分区", zoneName);

  // 分区控件 = .select-controller（div），点它展开 .drop-list-v2-container
  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".select-controller")].filter(v)[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!box) throw new Error("找不到分区下拉（.select-controller）");

  await clickBox(page, box, "展开分区下拉");
  await waitFor(
    page,
    "分区下拉展开",
    () => {
      const v = (e) => e && e.getBoundingClientRect().width > 0;
      return [...document.querySelectorAll(".drop-list-v2-item")].filter(v).length > 0;
    },
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(400, 700));

  // 列表容器只有 264px 高、一步 40px，30 个分区放不下。
  // scrollIntoView 是必要动作，直接算坐标会点到别的分区。
  const found = await page.evaluate((want) => {
    const v = (e) => e && e.getBoundingClientRect().width > 0;
    const items = [...document.querySelectorAll(".drop-list-v2-item")].filter(v);
    const it = items.find((e) => (e.innerText || "").trim() === want);
    if (!it) return { ok: false, all: items.map((e) => e.innerText.trim()) };
    it.scrollIntoView({ block: "center" });
    return { ok: true };
  }, zoneName);

  if (!found.ok) {
    throw new Error(
      `分区「${zoneName}」不在列表里。可选: ${(found.all || []).join(" / ")}`
    );
  }
  await page.waitForTimeout(ri(500, 800));

  const hit = await page.evaluate((want) => {
    const v = (e) => e && e.getBoundingClientRect().width > 0;
    const items = [...document.querySelectorAll(".drop-list-v2-item")].filter(v);
    const it = items.find((e) => (e.innerText || "").trim() === want);
    if (!it) return null;
    const b = it.getBoundingClientRect();
    const x = Math.round(b.x + 60);
    const y = Math.round(b.y + b.height / 2);
    const el = document.elementFromPoint(x, y);
    return { x, y, hitText: el ? (el.innerText || "").trim().slice(0, 12) : null };
  }, zoneName);

  if (!hit) throw new Error("分区项定位失败");
  if (hit.hitText && hit.hitText !== zoneName && !hit.hitText.includes(zoneName)) {
    // 被别的浮层挡住时不要硬点，直接报出来
    throw new Error(
      `分区「${zoneName}」的目标点被「${hit.hitText}」挡住（x=${hit.x}, y=${hit.y}）`
    );
  }

  await humanClick(page, hit.x, hit.y, "选择分区 " + zoneName);
  await page.waitForTimeout(ri(800, 1200));

  const now = await page.evaluate(() => {
    const e = document.querySelector(".select-item-cont-inserted");
    return e ? e.innerText.trim() : null;
  });
  if (now !== zoneName) {
    throw new Error(`分区没选上：当前是「${now}」，期望「${zoneName}」`);
  }
  log("  分区", now);
}

/* ------------------------------------------------------------------ *
 * 5. 标签
 * ------------------------------------------------------------------ */

/**
 * B 站新建稿件会预填 3 个标签（电视剧 / 日剧 / 影视剪辑），
 * 而标签上限是 10 个 —— 不删干净，后面只能填 7 个。
 * 每个 chip 的删除按钮是 chip 里的 svg.close。
 */
async function clearDefaultTags(page) {
  log("STEP 清理默认标签");
  let removed = 0;
  for (let i = 0; i < 12; i++) {
    const r = await page.evaluate(() => {
      const v = (e) => e && e.getBoundingClientRect().width > 0;
      const chip = [...document.querySelectorAll(".label-item-v2-container")].filter(v)[0];
      if (!chip) return null;
      const x = chip.querySelector("svg.close");
      if (!x) return { noClose: true, text: chip.innerText.trim() };
      x.scrollIntoView({ block: "center" });
      const b = x.getBoundingClientRect();
      return {
        x: Math.round(b.x + b.width / 2),
        y: Math.round(b.y + b.height / 2),
        text: chip.innerText.trim(),
      };
    });
    if (!r) break;
    if (r.noClose) {
      log(`  ⚠️  标签「${r.text}」没有删除按钮，跳过`);
      break;
    }
    await humanClick(page, r.x, r.y, "删除标签 " + r.text);
    removed++;
    await page.waitForTimeout(ri(300, 500));
  }
  log(`  已清掉 ${removed} 个默认标签`);
}

async function addTags(page, tags) {
  log("STEP 添加标签", tags.length, "个");

  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector('input[placeholder="按回车键Enter创建标签"]');
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!box) throw new Error("找不到标签输入框");
  await clickBox(page, box, "聚焦标签输入框");
  await page.waitForTimeout(ri(400, 700));

  const ok = [];
  const failed = [];

  // 每个标签都做「等 chip 真的出现」，不能敲完回车就立刻数数量。
  // EP11 实测：回车后 chip 要 ~1 秒才挂上，原来等 400~600ms 就判定，
  // 把 AI编程 / AI工具 / 千问 三个本来能用的词误判成「词库外」，
  // 一条稿件只填进去 6 个标签（满 10 才能拿到完整推荐权重）。
  const waitChips = async (target) => {
    for (let i = 0; i < 20; i++) {
      const n = await page.evaluate(
        () => document.querySelectorAll(".label-item-v2-container").length
      );
      if (n >= target) return n;
      await page.waitForTimeout(200);
    }
    return await page.evaluate(
      () => document.querySelectorAll(".label-item-v2-container").length
    );
  };

  for (const tag of tags) {
    const before = await page.evaluate(
      () => document.querySelectorAll(".label-item-v2-container").length
    );
    if (before >= 10) break;

    // 每个词给两次机会：第一次失败可能只是下拉没渲染完，不是词库拒绝。
    let created = false;
    for (let attempt = 1; attempt <= 2 && !created; attempt++) {
      const n0 = await page.evaluate(
        () => document.querySelectorAll(".label-item-v2-container").length
      );
      if (n0 >= 10) {
        created = true;
        break;
      }
      await typeSlow(page, tag, { min: 45, max: 85 });
      // 等下拉候选渲染，别急着回车
      await page.waitForTimeout(ri(1200, 1700));
      await page.keyboard.press("Enter");
      const n = await waitChips(n0 + 1);
      created = n > n0;

      if (!created) {
        // 真失败的话输入框会残留这个词，清掉免得污染下一个
        const val = await page.evaluate(
          () =>
            (document.querySelector('input[placeholder="按回车键Enter创建标签"]') || {}).value
        );
        if ((val || "").trim()) {
          await page.keyboard.press("ControlOrMeta+a");
          await page.waitForTimeout(200);
          await page.keyboard.press("Backspace");
          await page.waitForTimeout(450);
        }
      }
    }

    if (created) ok.push(tag);
    else failed.push(tag); // 两次都建不出来，才算词库外 / 需换词
  }

  const final = await page.evaluate(() =>
    [...document.querySelectorAll(".label-item-v2-container")].map((e) => e.innerText.trim())
  );
  log(`  成功 ${ok.length} 个：${ok.join(" ")}`);
  if (failed.length) {
    log(`  ⚠️  未创建（词库外）：${failed.join(" ")} —— 需要换词`);
  }
  log(`  当前标签 ${final.length}/10`);
  return { ok, failed, final };
}

/* ------------------------------------------------------------------ *
 * 6. 简介
 * ------------------------------------------------------------------ */

async function setDescription(page) {
  log("STEP 填写简介");
  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".ql-editor");
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!box) throw new Error("找不到简介编辑器（.ql-editor）");

  // 点靠上的位置，别让光标落到已有内容后面
  await humanClick(page, Math.round(box.x + box.w / 2), Math.round(box.y + 40), "聚焦简介框");
  await page.waitForTimeout(ri(400, 650));

  // Quill 是富文本，逐字 insertText 太慢也没必要，直接 paste
  await page.keyboard.paste(DESC);
  await page.waitForTimeout(ri(1000, 1500));

  const got = await page.evaluate(() => {
    const el = document.querySelector(".ql-editor");
    return el ? (el.innerText || "").trim() : "";
  });
  // 不要再硬编码「必须含 00:00」——只有 AI 方法论那几条才带章节码，
  // 科普向的稿子根本没有。改成按长度判：贴进去的内容至少要到 8 成。
  const minLen = Math.max(10, Math.floor(DESC.length * 0.8));
  if (got.length < minLen) {
    throw new Error(`简介没写进去：编辑器里只有 ${got.length} 字，期望约 ${DESC.length} 字`);
  }
  log(`  简介 ${got.length} 字`);
}

/* ------------------------------------------------------------------ *
 * 7. 封面（4:3）
 * ------------------------------------------------------------------ */

async function setCover(page, coverPath) {
  log("STEP 设置封面", coverPath.split("/").pop());

  // 封面插槽本身不可点，必须先把鼠标移上去，「封面设置」才会出现
  const slot = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".cover-slot");
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!slot) throw new Error("找不到封面插槽（.cover-slot）");

  await page.mouse.move(slot.x + 20, slot.y + 20, { label: "接近封面" });
  await page.waitForTimeout(ri(200, 320));
  await page.mouse.move(
    Math.round(slot.x + slot.w / 2),
    Math.round(slot.y + slot.h / 2),
    { label: "悬停封面" }
  );
  await page.waitForTimeout(ri(900, 1300));

  // 悬停后出现的「封面设置」文字
  const edit = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".cover-img .edit-text");
      if (!v(el)) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!edit) throw new Error("悬停封面后没出现「封面设置」（.cover-img .edit-text）");

  await humanClick(page, Math.round(edit.x + edit.w / 2), Math.round(edit.y + edit.h / 2), "打开封面设置");
  await waitFor(
    page,
    "封面编辑器弹窗",
    () => !!document.querySelector(".cover-editor .upload-area"),
    { timeout: 20000 }
  );
  await page.waitForTimeout(ri(1200, 1800));

  // 弹窗里有两个上传入口，只有 .cover-editor-panel-select .upload-area 绑了 input
  const up = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".cover-editor-panel-select .upload-area");
      if (!v(el)) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!up) throw new Error("封面弹窗里找不到上传区");

  const chooserPromise = page.waitForFileChooser({ timeout: 20000 });
  await humanClick(page, Math.round(up.x + up.w / 2), Math.round(up.y + up.h / 2), "点击上传封面");
  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (e) {
    throw new Error("点封面上传区没弹文件选择器: " + e.message);
  }
  await chooser.setFiles(coverPath);

  // 判定：4:3 画布出现图片。
  // 不要用 backgroundImage（画布是 canvas 或 img），也不要用固定 sleep。
  await waitFor(
    page,
    "封面渲染进画布",
    () => {
      const el = document.querySelector(".cover-editor-panel-canvas-image.editor_4_3");
      if (!el) return false;
      if (el.querySelector("img")) return true;
      if (el.querySelector("canvas")) return true;
      const bg = getComputedStyle(el).backgroundImage;
      return bg && bg !== "none" && !bg.includes("data:image/svg");
    },
    { timeout: 60000, interval: 1200 }
  );
  await page.waitForTimeout(ri(1200, 1800));

  // 「完成」= 保存。按钮是 .cover-editor-button 里最后一个 .button.submit
  const done = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const cands = [...document.querySelectorAll(".cover-editor-button .button")].filter(v);
      const el = cands.find((e) => (e.innerText || "").trim() === "完成") || cands[cands.length - 1];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!done) throw new Error("封面弹窗里找不到「完成」按钮");

  await clickBox(page, done, "保存封面");
  await waitFor(
    page,
    "封面弹窗关闭",
    () => !document.querySelector(".cover-editor"),
    { timeout: 30000 }
  );
  await page.waitForTimeout(ri(1200, 1800));

  // 保存后插槽背景会变成 archive.biliimg.com 的 CDN 地址，用它确认真的换了
  const bg = await page.evaluate(() => {
    const el = document.querySelector(".cover-slot .cover-img");
    return el ? getComputedStyle(el).backgroundImage || "" : "";
  });
  if (!/biliimg\.com/.test(bg)) {
    throw new Error("封面保存后插槽没换成 CDN 图，可能没生效：" + bg.slice(0, 120));
  }
  log("  封面已生效");
}

/* ------------------------------------------------------------------ *
 * 8. 定时发布
 * ------------------------------------------------------------------ */

async function setSchedule(page, s) {
  log("STEP 设置定时发布", s.date, s.time);

  // 开关：.switch-container 32×20，点它（不是点 checkbox）
  const sw = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".switch-container");
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!sw) throw new Error("找不到定时发布开关（.switch-container）");

  await clickBox(page, sw, "打开定时发布开关");
  await waitFor(
    page,
    "定时发布面板展开",
    () => !!document.querySelector(".date-picker-date .date-show"),
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(800, 1200));

  // ---------- 日期 ----------
  const dbox = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".date-picker-date");
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!dbox) throw new Error("找不到日期选择框（.date-picker-date）");

  await clickBox(page, dbox, "展开日期日历");
  await waitFor(
    page,
    "日历面板展开",
    () => {
      const v = (e) => e && e.getBoundingClientRect().width > 0;
      const heads = [...document.querySelectorAll("*")].filter(v)
        .filter((e) => /^\d{4}年\d{1,2}月$/.test((e.innerText || "").trim()));
      return heads.length > 0;
    },
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(600, 900));

  // 页面上可能同时存在 start_date / end_date 两套日历，只认当前可见的那个
  const dateHit = await page.evaluate((wantDay) => {
    const v = (e) => e && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
    const cells = [...document.querySelectorAll(".date-picker-body-item")].filter(v);
    const target = cells.find((e) => (e.innerText || "").trim() === String(wantDay));
    if (!target) {
      return {
        ok: false,
        disabled: true,
        days: cells.map((e) => (e.innerText || "").trim()).filter(Boolean),
      };
    }
    if ((target.className || "").toString().includes("date-item-disabled")) {
      return { ok: false, disabled: true, day: wantDay };
    }
    const b = target.getBoundingClientRect();
    const x = Math.round(b.x + b.width / 2);
    const y = Math.round(b.y + b.height / 2);
    const hit = document.elementFromPoint(x, y);
    return { ok: true, x, y, hitText: hit ? (hit.innerText || "").trim() : null };
  }, parseInt(s.date.slice(8, 10), 10));

  if (!dateHit.ok) {
    throw new Error(
      `日期 ${s.date} 点不了（disabled）。B 站只允许在「≥当前+5 分钟」到「≤15 天」之间选，` +
        `可用日期: ${(dateHit.days || []).filter((d) => d).join(",")}`
    );
  }
  await humanClick(page, dateHit.x, dateHit.y, "选择日期 " + s.date);
  await page.waitForTimeout(ri(1000, 1500));

  const gotDate = await page.evaluate(() => {
    const e = document.querySelector(".date-picker-date .date-show");
    return e ? e.innerText.trim() : null;
  });
  if (gotDate !== s.date) {
    throw new Error(`日期没设对：得到 ${gotDate}，期望 ${s.date}`);
  }

  // ---------- 时间 ----------
  const tbox = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = document.querySelector(".date-picker-timer");
      if (!v(el)) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!tbox) throw new Error("找不到时间选择框（.date-picker-timer）");

  await clickBox(page, tbox, "展开时间面板");
  await waitFor(
    page,
    "时间列出现",
    () => {
      const v = (e) => e && e.getBoundingClientRect().width > 0;
      return [...document.querySelectorAll(".time-picker-panel-select-wrp")].filter(v).length >= 2;
    },
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(600, 900));

  // 两列：第 0 列小时（00-23），第 1 列分钟（00,05,…,55，5 分钟一跳）
  const hh = s.time.slice(0, 2);
  const mm = s.time.slice(3, 5);

  async function pickCol(colIndex, value, label) {
    const prep = await page.evaluate(
      ({ colIndex, value }) => {
        const v = (e) => e && e.getBoundingClientRect().width > 0;
        const wrps = [...document.querySelectorAll(".time-picker-panel-select-wrp")].filter(v);
        const w = wrps[colIndex];
        if (!w) return { ok: false, err: "no col " + colIndex };
        const items = [...w.querySelectorAll(".time-picker-panel-select-item")].filter(v);
        const it = items.find((e) => (e.innerText || "").trim() === value);
        if (!it) {
          return { ok: false, err: "no item", have: items.map((e) => e.innerText.trim()) };
        }
        it.scrollIntoView({ block: "center" });
        return { ok: true };
      },
      { colIndex, value }
    );
    if (!prep.ok) {
      throw new Error(
        `${label} 选不到「${value}」。` +
          (prep.have ? `可选: ${prep.have.join(",")}` : " " + prep.err)
      );
    }
    await page.waitForTimeout(ri(400, 600));

    const b = await page.evaluate(
      ({ colIndex, value }) => {
        const v = (e) => e && e.getBoundingClientRect().width > 0;
        const wrps = [...document.querySelectorAll(".time-picker-panel-select-wrp")].filter(v);
        const w = wrps[colIndex];
        const items = [...w.querySelectorAll(".time-picker-panel-select-item")].filter(v);
        const it = items.find((e) => (e.innerText || "").trim() === value);
        if (!it) return null;
        const r = it.getBoundingClientRect();
        return {
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
        };
      },
      { colIndex, value }
    );
    if (!b) throw new Error(`${label} 定位失败: ${value}`);
    await humanClick(page, b.x, b.y, `${label} ${value}`);
    await page.waitForTimeout(ri(600, 900));
  }

  await pickCol(0, hh, "选择小时");
  await pickCol(1, mm, "选择分钟");

  const gotTime = await page.evaluate(() => {
    const e = document.querySelector(".date-picker-timer .date-show");
    return e ? e.innerText.trim() : null;
  });
  if (gotTime !== s.time) {
    throw new Error(`时间没设对：得到 ${gotTime}，期望 ${s.time}（分钟只能 5 分钟一跳）`);
  }

  // 收起时间面板
  await humanClick(page, 1250, 950, "点击空白收起面板");
  await page.waitForTimeout(ri(600, 900));

  log("  定时", gotDate, gotTime);
}

/* ------------------------------------------------------------------ *
 * 8.5 商业推广 → 视频带货 → 视频框下 添加商品
 * ------------------------------------------------------------------ */

/**
 * ⚠️ 商品选择弹窗是**跨域 iframe**（`cm.bilibili.com/goods-plugin-pc/#/goods-modal`），
 * 不是 portal、不在主文档、也不在 shadow DOM 里。
 * 主文档只能看到 `<iframe>` 这一个元素，`page.evaluate` 进不去。
 * 所以这里全部用 CDP：Page.getFrameTree 找 frameId → Page.createIsolatedWorld
 * 拿 executionContextId → Runtime.evaluate 在 iframe 里读 DOM。
 * 点击仍然用真实鼠标坐标（iframe 的坐标系就是主文档的视口坐标系，能对齐）。
 */
async function setGoodsAd(page, goods) {
  const want = typeof goods === "string" ? goods : goods.name;
  log("STEP 商业推广 → 视频带货 → 添加商品", want);

  // 1. 勾「增加商业推广信息」（label.bcc-checkbox）
  const cbBox = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll("label.bcc-checkbox")]
        .filter(v)
        .find((e) => (e.innerText || "").includes("增加商业推广信息"));
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!cbBox) throw new Error("找不到「增加商业推广信息」（label.bcc-checkbox）");

  const already = await page.evaluate(() => {
    const el = [...document.querySelectorAll("label.bcc-checkbox")]
      .find((e) => (e.innerText || "").includes("增加商业推广信息"));
    return !!(el && el.className.includes("bcc-checkbox-checked"));
  });

  if (already) {
    log("  商业推广已勾选，跳过");
  } else {
    await clickBox(page, cbBox, "勾选 增加商业推广信息");
    await waitFor(
      page,
      "商业推广面板展开",
      () => {
        const el = [...document.querySelectorAll("label.bcc-checkbox")]
          .find((e) => (e.innerText || "").includes("增加商业推广信息"));
        return !!(el && el.className.includes("bcc-checkbox-checked"));
      },
      { timeout: 15000 }
    );
    await page.waitForTimeout(ri(600, 1000));
  }

  // 面板里默认就是「视频带货」tab；如果被切到「其他」要切回来
  const tab = await page.evaluate(({ vis }) => {
    const v = eval(vis);
    const el = [...document.querySelectorAll(".video-porder-tab")].filter(v)
      .find((e) => (e.innerText || "").trim() === "视频带货");
    if (!el) return null;
    return { cls: el.className, active: el.className.includes("active") };
  }, { vis: VISIBLE });
  if (tab && !tab.active) {
    const b = await page.evaluate(({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".video-porder-tab")].filter(v)
        .find((e) => (e.innerText || "").trim() === "视频带货");
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }, { vis: VISIBLE });
    await clickBox(page, b, "切到 视频带货");
    await page.waitForTimeout(ri(700, 1100));
  }

  // 单选必须是「添加商品投稿」（另一个是「投稿后再添加商品」，那样框下就没有商品）
  // ⚠️ 续跑/草稿恢复时复选框可能已经是勾选状态，上面那段会走「跳过」分支，
  //    面板是懒渲染的，此时 .radio 还没挂上 → 必须在这里轮询等，不能直接找。
  let radioOk = null;
  const tRadio = Date.now();
  while (Date.now() - tRadio < 15000) {
    radioOk = await page.evaluate(({ vis }) => {
      const v = eval(vis);
      const radios = [...document.querySelectorAll(".video-porder .radio")].filter(v);
      const target = radios.find((e) => (e.innerText || "").includes("添加商品投稿"));
      if (!target) return { err: "找不到「添加商品投稿」单选", n: radios.length };
      const icon = target.querySelector(".radio__icon");
      const checked = !!(icon && icon.className.includes("checked"));
      return { ok: true, checked };
    }, { vis: VISIBLE });
    if (radioOk.ok) break;
    await page.waitForTimeout(600);
  }
  if (!radioOk || radioOk.err) {
    throw new Error(`${radioOk ? radioOk.err : "带货单选读取失败"}（可见单选 ${radioOk ? radioOk.n : "?"} 个）`);
  }
  if (!radioOk.checked) {
    const b = await page.evaluate(({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".video-porder .radio")].filter(v)
        .find((e) => (e.innerText || "").includes("添加商品投稿"));
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }, { vis: VISIBLE });
    await clickBox(page, b, "选 添加商品投稿");
    await page.waitForTimeout(ri(600, 900));
  }

  // 2. 点「视频框下」那一行的「添加商品 N/5」
  // ⚠️ 不能用 innerText === "添加商品" 匹配——按钮文案自带计数「添加商品 0/5」，
  //    等号匹配会落到外层容器上（找到的是 616×20 的整行），点了没反应。
  const beforeCount = await page.evaluate(() => {
    const blk = [...document.querySelectorAll(".video-porder .list-block")].find((x) => {
      const h = x.querySelector(".list-block-header-text");
      return h && (h.innerText || "").trim() === "视频框下";
    });
    if (!blk) return null;
    const btn = blk.querySelector(".list-block-header-right .btn");
    return btn ? (btn.innerText || "").replace(/\s+/g, " ").trim() : null;
  });
  log("  当前", beforeCount);

  const addBtn = await page.evaluate(({ vis }) => {
    const v = eval(vis);
    const blk = [...document.querySelectorAll(".video-porder .list-block")].filter(v).find((x) => {
      const h = x.querySelector(".list-block-header-text");
      return h && (h.innerText || "").trim() === "视频框下";
    });
    if (!blk) return null;
    const btn = blk.querySelector(".list-block-header-right .btn");
    if (!btn) return null;
    btn.scrollIntoView({ block: "center" });
    const r = btn.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  }, { vis: VISIBLE });
  if (!addBtn) throw new Error("找不到「视频框下」的添加商品按钮");

  await page.waitForTimeout(ri(400, 700));
  await clickBox(page, addBtn, "打开带货商品弹窗");

  // 3. 等跨域 iframe 挂上（src 含 goods-plugin-pc）
  const frameInfo = await waitFor(
    page,
    "带货商品弹窗（跨域 iframe）",
    () => {
      const f = [...document.querySelectorAll("iframe")].find((x) =>
        (x.src || "").includes("goods-plugin-pc")
      );
      if (!f) return null;
      const r = f.getBoundingClientRect();
      if (r.width < 300) return null;
      return { src: f.src.slice(0, 80), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { timeout: 25000, interval: 600 }
  );
  log("  弹窗已加载", JSON.stringify(frameInfo));
  await page.waitForTimeout(ri(1200, 1800));

  // 4. CDP 进 iframe
  const ctx = await goodsFrameCtx(page);

  const cards = await goodsFrameEval(
    page,
    ctx,
    `[...document.querySelectorAll(".btn-panel")].filter(e => e.getBoundingClientRect().width > 0)
       .map(e => {
         const r = e.getBoundingClientRect();
         return {
           text: (e.innerText || "").replace(/\\s+/g, " ").trim(),
           x: Math.round(r.x), y: Math.round(r.y),
           w: Math.round(r.width), h: Math.round(r.height),
         };
       })`
  );
  if (!cards || !cards.length) throw new Error("带货商品弹窗里没有商品卡（.btn-panel）");
  log("  可选商品", cards.map((c) => c.text.slice(0, 30) + "…").join(" | "));

  // 商品名对不上是常态（用户口语「Agent X Vibe coding 实战课」vs 页面「AI Agent×Vibe Coding实战课」），
  // 所以先归一化（去空格/标点、小写、×→x）再做最长公共子序列相似度，≥0.7 就算同一个。
  const norm = (s) =>
    (s || "")
      .toLowerCase()
      .replace(/[×✕]/g, "x")
      .replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
  const lcs = (a, b) => {
    const n = a.length, m = b.length;
    if (!n || !m) return 0;
    let prev = new Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      const cur = new Array(m + 1).fill(0);
      for (let j = 1; j <= m; j++) {
        cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      }
      prev = cur;
    }
    return prev[m];
  };
  const nw = norm(want);
  const scored = cards.map((c) => {
    const nc = norm(c.text);
    return { ...c, score: nc.includes(nw) ? 1 : lcs(nw, nc) / Math.max(1, nw.length) };
  });
  scored.sort((a, b) => b.score - a.score);
  const target = scored[0];
  if (!target || target.score < 0.7) {
    throw new Error(
      `带货商品里找不到「${want}」（最像的是「${(target || {}).text || "无"}」）。` +
        `可选: ${cards.map((c) => c.text).join(" / ")}`
    );
  }
  log("  匹配到", target.text.slice(0, 40), "相似度", target.score.toFixed(2));

  // 已经挂上了就别再点（再点是把勾去掉）
  const curSel = await goodsFrameEval(
    page,
    ctx,
    `(document.body.innerText || "").replace(/\\s+/g, " ")`
  );
  const selMatch = (curSel || "").match(/已选商品\s*(\d+)\s*\/\s*(\d+)/);
  const alreadyPicked = selMatch && Number(selMatch[1]) >= 1;
  const selectedNames = alreadyPicked
    ? norm((curSel || "").split("已选商品")[1] || "")
    : "";
  const holdsTarget = alreadyPicked && lcs(nw, selectedNames) / Math.max(1, nw.length) >= 0.7;

  if (holdsTarget) {
    log("  该商品已在已选列表里，跳过点选");
  } else {
    // 点卡片上半部分（缩略图区，那里才是 checkbox 热区）
    await page.waitForTimeout(ri(500, 800));
    await humanClick(page, target.x + Math.round(target.w / 2), target.y + 60, "选商品 " + want);
  }

  // 5. 确认「已选商品」里出现了它
  // ⚠️ 不能用 waitFor()——它把回调丢进 page.evaluate 里跑，调不到 Node 侧的
  //    goodsFrameEval（会报 ReferenceError: goodsFrameEval is not defined）。
  //    跨域 iframe 只能这么手写轮询。
  let picked = null;
  const tPick = Date.now();
  while (Date.now() - tPick < 20000) {
    const txt = await goodsFrameEval(
      page,
      ctx,
      `(document.body.innerText || "").replace(/\\s+/g, " ")`
    ).catch(() => null);
    const m = (txt || "").match(/已选商品\s*(\d+)\s*\/\s*(\d+)/);
    if (m && Number(m[1]) >= 1) {
      picked = { count: Number(m[1]), text: (txt || "").slice(0, 400) };
      break;
    }
    await page.waitForTimeout(800);
  }
  if (!picked) throw new Error("点了商品卡但「已选商品」还是 0，可能点到空白了");
  log("  已选商品", picked.count, "件");

  // 6. 「确定」——没选中时是 .btn-confirm.disabled，点了不生效
  const conf = await goodsFrameEval(
    page,
    ctx,
    `(() => {
       const b = document.querySelector(".btn-confirm");
       if (!b) return null;
       const r = b.getBoundingClientRect();
       return {
         cls: b.className,
         disabled: b.className.includes("disabled"),
         x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
       };
     })()`
  );
  if (!conf) throw new Error("弹窗里找不到「确定」（.btn-confirm）");
  if (conf.disabled) throw new Error("「确定」还是 disabled 状态，商品没真正选中");
  await page.waitForTimeout(ri(400, 700));
  await humanClick(page, conf.x + Math.round(conf.w / 2), conf.y + Math.round(conf.h / 2), "确定");

  // 7. 回主文档核对：iframe 消失 + 「视频框下」出现 goods-link-item
  const got = await waitFor(
    page,
    "商品回填到视频框下",
    () => {
      const stillOpen = [...document.querySelectorAll("iframe")].some(
        (x) => (x.src || "").includes("goods-plugin-pc") && x.getBoundingClientRect().width > 300
      );
      const blk = [...document.querySelectorAll(".video-porder .list-block")].find((x) => {
        const h = x.querySelector(".list-block-header-text");
        return h && (h.innerText || "").trim() === "视频框下";
      });
      if (!blk) return null;
      const item = blk.querySelector(".goods-link-item");
      if (!item) return null;
      const title = (item.querySelector(".goods-title") || {}).innerText || "";
      const btn = blk.querySelector(".list-block-header-right .btn");
      return {
        closed: !stillOpen,
        title: title.trim(),
        counter: btn ? (btn.innerText || "").replace(/\s+/g, " ").trim() : null,
      };
    },
    { timeout: 20000, interval: 800 }
  );

  if (!got.title) throw new Error("确定之后「视频框下」没出现商品条目");
  log("  已挂商品", JSON.stringify(got));

  return { requested: want, displayed: got.title, counter: got.counter, options: cards.length };
}

/**
 * 投稿后核对带货是否真的落到稿件上。
 *
 * ⚠️ 为什么要单独做这一步：
 *   - 编辑页（type=edit）里整个商业推广区是 **置灰** 的，
 *     文案变成「请在投稿后尽快前往 创作中心—收益管理—悬赏带货 配置商品至稿件」，
 *     `.video-porder .list-block` 根本不存在。拿编辑页判「商品没挂上」是误判。
 *   - 真正的证据在「收益管理 → 悬赏带货 → 视频带货 → 近期带货稿件」：
 *     卡片 class 是 `.good-type-video`，里面有「播放量 / 商品曝光量 / 商品点击量」三列。
 *     只有真挂了商品才会出现在这个列表里。
 *
 * ⚠️ 这个页面的主内容也是**跨域 iframe**（`cm.bilibili.com/quests`），
 *    而且**直接把 URL 敲进去只会渲染左侧菜单**，必须从首页「收益管理 → 悬赏带货」
 *    点进去，才会真正挂载 iframe。所以要两步走：goto home → 点两下菜单 → CDP 进 iframe。
 *
 * 这一步失败不算发布失败（稿件已经投出去了），只报警告。
 */
async function verifyGoodsAttached(page) {
  log("STEP 到悬赏带货核对商品是否落库");
  try {
    // 1. 进悬赏带货（必须走菜单，直接 goto 不挂载内容 iframe）
    await page.goto(BILI.home, { timeout: 60000 });
    await page.waitForTimeout(ri(4000, 5500));

    // 2026-12 改版：左侧顶层已经没有「收益管理」，它被降级成「创作变现」的子项。
    // 新路径 = 点一次「创作变现」展开 → 点「悬赏带货」。
    // 老路径（顶层直接有「收益管理」）仍保留，先试新结构再回退，避免又改版一次就挂。
    const menu1New = await page.evaluate(
      ({ vis }) => {
        const v = eval(vis);
        const el = [...document.querySelectorAll("div,span,a,li")]
          .filter(v)
          .find((e) => (e.innerText || "").trim() === "创作变现" && e.getBoundingClientRect().height < 60);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: 1, h: 1 };
      },
      { vis: VISIBLE }
    );
    if (menu1New) {
      await clickBox(page, menu1New, "展开创作变现");
      await page.waitForTimeout(ri(2200, 3000));
    } else {
      const menu1 = await page.evaluate(
        ({ vis }) => {
          const v = eval(vis);
          const el = [...document.querySelectorAll("div,span,a,li")]
            .filter(v)
            .find((e) => (e.innerText || "").trim() === "收益管理" && e.getBoundingClientRect().height < 60);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: 1, h: 1 };
        },
        { vis: VISIBLE }
      );
      if (!menu1) throw new Error("找不到「创作变现」/「收益管理」菜单");
      await clickBox(page, menu1, "展开收益管理（旧版）");
      await page.waitForTimeout(ri(1800, 2600));
    }

    // 新版里子项不一定带 .menu-title class，按 class 找不到就退回纯文本定位。
    const menu2 = await page.evaluate(
      ({ vis }) => {
        const v = eval(vis);
        let el = [...document.querySelectorAll(".menu-title")]
          .filter(v)
          .find((e) => (e.innerText || "").trim() === "悬赏带货");
        if (!el) {
          el = [...document.querySelectorAll("div,span,a,li")]
            .filter(v)
            .filter((e) => (e.innerText || "").trim() === "悬赏带货" && e.getBoundingClientRect().height < 60)
            .pop(); // 取最内层，避免命中包住整块菜单的容器
        }
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: 1, h: 1 };
      },
      { vis: VISIBLE }
    );
    if (!menu2) throw new Error("找不到「悬赏带货」子菜单");
    await clickBox(page, menu2, "进入悬赏带货");
    await page.waitForTimeout(ri(7000, 9000));

    // 2. 等 quests iframe 挂上
    await waitFor(
      page,
      "悬赏带货内容 iframe",
      () =>
        [...document.querySelectorAll("iframe")].some(
          (f) => (f.src || "").includes("cm.bilibili.com/quests") && f.getBoundingClientRect().width > 500
        ),
      { timeout: 30000, interval: 1000 }
    );

    const ctx = await frameCtxByUrl(page, "cm.bilibili.com/quests");

    // 3. 首次进会有「用户协议已更新」弹窗。它在 iframe 内，坐标要按 iframe 原点换算。
    const agreeLocal = await goodsFrameEval(
      page,
      ctx,
      `(() => {
         const v = (e) => e && e.getBoundingClientRect().width > 0;
         const el = [...document.querySelectorAll("div,button,span")].filter(v)
           .find((e) => (e.innerText || "").trim() === "同意" && e.getBoundingClientRect().height < 60);
         if (!el) return null;
         const r = el.getBoundingClientRect();
         return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
       })()`
    );
    if (agreeLocal) {
      // iframe 铺在主文档 (100, 61) 起的位置，加偏移才是主文档坐标
      const off = await page.evaluate(() => {
        const f = [...document.querySelectorAll("iframe")].find((x) =>
          (x.src || "").includes("cm.bilibili.com/quests")
        );
        const r = f.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y) };
      });
      await clickBox(
        page,
        { x: off.x + agreeLocal.x - 8, y: off.y + agreeLocal.y - 8, w: 16, h: 16 },
        "同意悬赏带货协议"
      );
      log("  已同意协议");
      await page.waitForTimeout(ri(2500, 3500));
    }

    // 4. 在 iframe 里找本条稿件卡片（.good-type-video）
    const want = TITLE.slice(0, 12);
    let hit = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      const raw = await goodsFrameEval(
        page,
        ctx,
        `(() => {
           const v = (e) => e && e.getBoundingClientRect().width > 0;
           const cards = [...document.querySelectorAll(".good-type-video")].filter(v);
           return JSON.stringify(cards.map((e) => (e.innerText || "").replace(/\\s+/g, " ").trim()));
         })()`
      ).catch(() => null);
      const list = raw ? JSON.parse(raw) : [];
      const found = list.find((s) => s.replace(/\s+/g, "").includes(want.replace(/\s+/g, "")));
      if (found) {
        hit = found;
        break;
      }
      await page.waitForTimeout(1500);
    }

    if (!hit) throw new Error(`悬赏带货·近期带货稿件里没找到「${want}…」`);
    log("  带货已落库", hit.slice(0, 120));
    return { attached: true, card: hit };
  } catch (e) {
    log("  ⚠️  带货核对没通过（商品可能还在同步）:", e.message);
    return { attached: false, error: e.message };
  }
}

/** 按 URL 片段拿任意跨域 iframe 的 CDP executionContextId */
async function frameCtxByUrl(page, urlPart) {
  const tree = await page.cdp("Page.getFrameTree");
  const flat = [];
  const walk = (f) => {
    flat.push(f.frame);
    (f.childFrames || []).forEach(walk);
  };
  walk(tree.frameTree);
  const fr = flat.find((f) => (f.url || "").includes(urlPart));
  if (!fr) {
    throw new Error(`CDP 帧树里没有 ${urlPart}，现有: ` + flat.map((f) => f.url).join(" | "));
  }
  const { executionContextId } = await page.cdp("Page.createIsolatedWorld", {
    frameId: fr.id,
    worldName: "bili_frame" + Date.now(),
    grantUniveralAccess: true,
  });
  return executionContextId;
}

/** 拿到带货商品 iframe 的 CDP executionContextId */
async function goodsFrameCtx(page) {
  const tree = await page.cdp("Page.getFrameTree");
  const flat = [];
  const walk = (f) => {
    flat.push(f.frame);
    (f.childFrames || []).forEach(walk);
  };
  walk(tree.frameTree);
  const fr = flat.find((f) => (f.url || "").includes("goods-plugin-pc"));
  if (!fr) {
    throw new Error("CDP 帧树里没有 goods-plugin-pc 帧，现有: " + flat.map((f) => f.url).join(" | "));
  }
  const { executionContextId } = await page.cdp("Page.createIsolatedWorld", {
    frameId: fr.id,
    worldName: "bili_goods" + Date.now(),
    grantUniveralAccess: true,
  });
  return executionContextId;
}

/** 在带货 iframe 里执行表达式（跨域，只能走 CDP） */
async function goodsFrameEval(page, ctx, expr) {
  const r = await page.cdp("Runtime.evaluate", {
    expression: expr,
    contextId: ctx,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r && r.exceptionDetails) {
    throw new Error("iframe 内执行失败: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
  }
  return r && r.result ? r.result.value : null;
}

/* ------------------------------------------------------------------ *
 * 9. 合集（= YouTube 播放列表）
 * ------------------------------------------------------------------ */

async function setSeason(page, seasonName) {
  log("STEP 加入合集", seasonName);

  const box = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".season-enter, .video-season-select")].filter(v)[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!box) throw new Error("找不到「加入合集」（.season-enter）");

  await clickBox(page, box, "展开合集下拉");
  await waitFor(
    page,
    "合集下拉展开",
    () => {
      const v = (e) => e && e.getBoundingClientRect().width > 0;
      return [...document.querySelectorAll(".season-item")].filter(v).length > 0;
    },
    { timeout: 15000 }
  );
  await page.waitForTimeout(ri(600, 900));

  // 把目标项滚进下拉内部的可视区。
  // 坑：下拉 324×250，8 个合集共 369px 高，后 4 项根本不在可视区里；
  // 直接按 getBoundingClientRect 的 y 去点会点到 list 的空白处——不报错、也不生效。
  // （EP01 踩过：elementFromPoint 返回的是 list 容器，innerText 含全部合集名，
  //   于是「命中校验」误判为通过，点了没反应，最后卡在「合集没选上」。）
  const scrolled = await page.evaluate((want) => {
    const list = document.querySelector(".season-list.season-dropdown, .season-list");
    if (!list) return { err: "找不到合集下拉容器" };
    const items = [...list.querySelectorAll(".season-item")];
    const it = items.find((e) => (e.innerText || "").trim() === want);
    if (!it) return { err: "合集不在下拉里", all: items.map((e) => e.innerText.trim()) };
    const lr = list.getBoundingClientRect();
    const ir = it.getBoundingClientRect();
    const offset = ir.top - lr.top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - list.clientHeight / 2 + ir.height / 2);
    return { ok: true, scrollTop: list.scrollTop };
  }, seasonName);

  if (!scrolled.ok) {
    throw new Error(
      scrolled.all
        ? `合集「${seasonName}」不在下拉里。可选: ${scrolled.all.join(" / ")}`
        : scrolled.err
    );
  }
  await page.waitForTimeout(ri(700, 1000));

  const hit = await page.evaluate((want) => {
    const list = document.querySelector(".season-list.season-dropdown, .season-list");
    const it = [...list.querySelectorAll(".season-item")].find(
      (e) => (e.innerText || "").trim() === want
    );
    if (!it) return { ok: false };
    const r = it.getBoundingClientRect();
    const x = Math.round(r.x + 120);
    const y = Math.round(r.y + r.height / 2);
    const el = document.elementFromPoint(x, y);
    return {
      ok: true,
      x,
      y,
      // 命中校验必须确认命中的是 item 本身（或其子节点），
      // 只比对 innerText 会把 list 容器当命中——容器文字包含全部合集名。
      hitIsItem: !!(el && (el === it || it.contains(el))),
      hitText: el ? (el.innerText || "").trim().slice(0, 24) : null,
    };
  }, seasonName);

  if (!hit.ok) throw new Error(`合集「${seasonName}」滚动后仍定位不到`);
  if (!hit.hitIsItem) {
    throw new Error(`合集项被「${hit.hitText}」挡住，不要硬点`);
  }

  await humanClick(page, hit.x, hit.y, "选择合集 " + seasonName);
  await page.waitForTimeout(ri(1200, 1600));

  const got = await page.evaluate(() => {
    const e = document.querySelector(".season-enter-text");
    return e ? e.innerText.trim() : null;
  });
  if (got !== seasonName) {
    throw new Error(`合集没选上：当前是「${got}」，期望「${seasonName}」`);
  }
  log("  合集", got);
}

/* ------------------------------------------------------------------ *
 * 10. 提交
 * ------------------------------------------------------------------ */

async function submit(page) {
  log("STEP 提交稿件");

  // 提交前最后核对一遍（防止前面的步骤有静默失败）
  const state = await page.evaluate(() => {
    const g = (sel) => {
      const e = document.querySelector(sel);
      return e ? (e.value || e.innerText || "").trim() : null;
    };
    return {
      title: g('input[placeholder="请输入稿件标题"]'),
      zone: g(".select-item-cont-inserted"),
      tags: [...document.querySelectorAll(".label-item-v2-container")].map((e) => e.innerText.trim()),
      descLen: ((document.querySelector(".ql-editor") || {}).innerText || "").trim().length,
      date: g(".date-picker-date .date-show"),
      time: g(".date-picker-timer .date-show"),
      season: g(".season-enter-text"),
      coverBg: (document.querySelector(".cover-slot .cover-img") || {}).style
        ? (document.querySelector(".cover-slot .cover-img").style.backgroundImage || "").slice(0, 60)
        : "",
      goodsChecked: (() => {
        const el = [...document.querySelectorAll("label.bcc-checkbox")].find((e) =>
          (e.innerText || "").includes("增加商业推广信息")
        );
        return !!(el && el.className.includes("bcc-checkbox-checked"));
      })(),
      goodsCount: (() => {
        const blk = [...document.querySelectorAll(".video-porder .list-block")].find((x) => {
          const h = x.querySelector(".list-block-header-text");
          return h && (h.innerText || "").trim() === "视频框下";
        });
        return blk ? blk.querySelectorAll(".goods-link-item").length : null;
      })(),
    };
  });

  // 标题尾部空格会被 B 站输入框实时吃掉（存下来是 "…Astra |"，输入是 "…Astra | "），
  // 所以按 trim 后比较；只允许「仅差尾部空白」这一种偏差，别的差异照旧报错。
  const normTitle = (s) => (s || "").replace(/\s+$/, "");
  if (normTitle(state.title) !== normTitle(TITLE)) {
    throw new Error(`提交前核对失败：标题 ${state.title}`);
  }
  if (normTitle(state.title) !== state.title) {
    log(`  提示：标题尾随空格已被平台去掉，实际存「${state.title}」（${state.title.length} 字）`);
  }
  if (state.zone !== ZONE) throw new Error(`提交前核对失败：分区 ${state.zone}`);
  if (state.tags.length < Math.min(3, TAGS.length)) {
    throw new Error(`提交前核对失败：标签只有 ${state.tags.length} 个`);
  }
  if (SCHEDULE && (state.date !== SCHEDULE.date || state.time !== SCHEDULE.time)) {
    throw new Error(
      `提交前核对失败：定时 ${state.date} ${state.time}，期望 ${SCHEDULE.date} ${SCHEDULE.time}`
    );
  }
  if (GOODS_NAME && GOODS_REQUIRED) {
    if (!state.goodsChecked) {
      throw new Error("提交前核对失败：商业推广没勾选");
    }
    if (!state.goodsCount) {
      throw new Error(`提交前核对失败：视频框下没有商品（期望「${GOODS_NAME}」）`);
    }
  }
  log("  核对通过", JSON.stringify({ ...state, coverBg: undefined }));

  if (NO_SUBMIT) {
    log("  --no-submit：核对通过即停，不点「立即投稿」");
    return "skipped";
  }

  const btn = await page.evaluate(
    ({ vis }) => {
      const v = eval(vis);
      const el = [...document.querySelectorAll(".submit-add, .submit-button-anchor")].filter(v)[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    },
    { vis: VISIBLE }
  );
  if (!btn) throw new Error("找不到「立即投稿」按钮（.submit-add）");

  await page.waitForTimeout(ri(700, 1200));
  await clickBox(page, btn, "点击立即投稿");

  // 成功信号：页面出现「稿件投递成功」
  await waitFor(
    page,
    "投稿成功提示",
    () => {
      const t = document.body.innerText || "";
      return t.includes("稿件投递成功") || t.includes("查看进度");
    },
    { timeout: 60000, interval: 1200 }
  );
  log("  投稿成功");

  await page.waitForTimeout(ri(1800, 2500));
}

/* ------------------------------------------------------------------ *
 * 11. 到内容管理页核对
 * ------------------------------------------------------------------ */

async function verifyManage(page, options = {}) {
  const sinceMin = Number.isFinite(options.sinceMin) ? options.sinceMin : 10;
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  const wantedWorkId = options.workId ? String(options.workId) : null;
  log("STEP 到内容管理核对");
  await page.goto(BILI.manage, { timeout: 60000 });
  await page.waitForTimeout(ri(3000, 4000));

  // ⚠️ 不要拿「全页文本里找标题」那套——之前一直返回 card: null，
  //    因为标题在 .meta-title .name 里，而外层容器的 y 判断不可靠。
  //    直接按 .article-card 结构化取：标题 / 创建时间 / 状态标签 / 状态值。
  // ⚠️ 只按标题匹配会撞上同名的旧稿（EP11 就撞到 11月30日那条同名测评，
  //    卡片读出来是旧稿的创建时间，误判成「没发出去」）。
  //    所以再叠一条时间条件：只认「刚投出去」的那张卡，用投递前后几分钟做窗口。
  //    Delayed recheck passes the original submission window, or a known BV id.
  const info = await page.evaluate(({ wantTitle, sinceMin, windowFrom, windowTo, wantedWorkId }) => {
    const cards = [...document.querySelectorAll(".article-card")];
    const norm = (s) => (s || "").replace(/\s+/g, "");
    const wanted = norm(wantTitle).slice(0, 12);
    const parseCn = (s) => {
      const m = (s || "").match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/);
      if (!m) return null;
      return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
    };
    const cutoff = Date.now() - sinceMin * 60000;
    const read = (c) => {
      const links = [...c.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") || "");
      const href = links.find((v) => /BV[0-9A-Za-z]+/u.test(v)) || "";
      const bv = (href.match(/BV[0-9A-Za-z]+/u) || [null])[0];
      const pub = c.querySelector(".pubdate");
      const pubdateClass = pub ? String(pub.className || "") : "";
      const legacyText = ((c.querySelector(".text-content") || {}).innerText || "").trim();
      const infoText = ((c.querySelector(".status-info") || {}).innerText || "").trim();
      const success = /(?:^|\s)is-success(?:\s|$)/u.test(pubdateClass);
      const statusTag = ((c.querySelector(".status-tag") || {}).innerText || "").trim() || null;
      return {
        title: ((c.querySelector(".meta-title .name") || {}).innerText || "").trim(),
        createdAt: ((c.querySelector(".pubdate .date") || {}).innerText || "").trim(),
        statusTag,
        // Current B站 layout exposes a successful publication as `.pubdate.is-success`;
        // older layout used `.text-content`. Keep reading both.
        // Do not let the date's success class overwrite a scheduled/reviewing
        // status tag; only use it when no explicit status was shown.
        statusText: legacyText || infoText || (success && !statusTag ? "已发布" : null),
        pubdateClass: pubdateClass || null,
        ...(bv ? { workId: bv, url: "https://www.bilibili.com/video/" + bv + "/" } : {}),
      };
    };
    const byTitle = cards.filter((c) => {
      const t = c.querySelector(".meta-title .name");
      return t && norm(t.innerText).includes(wanted);
    });
    const inRunWindow = (c) => {
      const ts = parseCn(read(c).createdAt);
      if (ts === null) return false;
      if (windowFrom !== null && ts < windowFrom) return false;
      if (windowTo !== null && ts > windowTo) return false;
      return true;
    };
    let hit = null;
    let matchedBy = null;
    let ambiguous = false;
    let workIdMatches = 0;
    if (wantedWorkId) {
      const same = cards.filter((c) => read(c).workId === wantedWorkId);
      workIdMatches = same.length;
      hit = same[0] || null;
      matchedBy = hit ? "workId" : "workId-miss";
    } else if (windowFrom !== null || windowTo !== null) {
      const inWindow = byTitle.filter(inRunWindow);
      if (inWindow.length === 1) { hit = inWindow[0]; matchedBy = "title-window"; }
      else if (inWindow.length > 1) { hit = inWindow[0]; matchedBy = "title-window-ambiguous"; ambiguous = true; }
      else { hit = byTitle[0] || null; matchedBy = hit ? "title-stale" : null; }
    } else {
      const fresh = byTitle.filter((c) => {
        const ts = parseCn(read(c).createdAt);
        return ts !== null && ts >= cutoff;
      });
      hit = fresh[0] || byTitle[0] || null;
      matchedBy = fresh.length ? "title-fresh" : hit ? "title-stale" : null;
      ambiguous = fresh.length > 1;
    }
    const isFresh = matchedBy === "workId" || matchedBy === "title-window" || matchedBy === "title-fresh";
    return {
      total: (() => {
        const m = (document.body.innerText || "").match(/全部稿件\s*(\d+)/);
        return m ? parseInt(m[1], 10) : null;
      })(),
      found: hit ? read(hit) : null,
      isFresh,
      matchedBy,
      ambiguous,
      workIdMatches,
      sameTitleCount: byTitle.length,
      firstThree: cards.slice(0, 3).map(read),
    };
  }, { wantTitle: TITLE, sinceMin, windowFrom, windowTo, wantedWorkId });

  if (info.found) {
    log("  稿件卡片", JSON.stringify(info.found));
    if (!info.isFresh) {
      log(
        `  ⚠️  没有命中本次复核窗口（同标题共 ${info.sameTitleCount} 条，匹配 ${info.matchedBy || "无"}）——` +
          "列表可能有延迟，或匹配的是旧稿，以「全部稿件」总数变化和编辑页为准"
      );
    }
    if (info.ambiguous) log("  ⚠️  有多张同标题卡片落在复核窗口内，不能确认是哪一张。");
    if (SCHEDULE && info.found.statusTag === "定时发布") {
      log("  定时标签", info.found.statusTag, info.found.statusText);
    }
  } else {
    log("  稿件卡片 (列表前三)", JSON.stringify(info.firstThree));
  }
  log("  全部稿件", info.total);
  return {
    card: info.found ? JSON.stringify(info.found) : null,
    cardInfo: info.found,
    cardFresh: info.isFresh,
    matchedBy: info.matchedBy,
    ambiguous: info.ambiguous === true,
    sameTitleCount: info.sameTitleCount,
    workId: info.found?.workId || null,
    url: info.found?.url || null,
    listed: info.firstThree,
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
 *   每跑一次就永久多一个（本次排查一次攒了 6 个）。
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
  // 不同系列都有「成品」目录，同名会撞上已存在的 space（EP03 复验时踩到：
  // "A task space named bilibili publish 成品 already exists and belongs to the user"）。
  // 带上视频文件名 + 标题前若干字，基本不会重复。
  const epTag = [INPUT.episode || "", (VIDEO || "").split("/").pop() || ""]
    .filter(Boolean)
    .join(" ");
  const spaceName = INPUT.verifyOnly
    ? ("bilibili verify " + (TITLE || "").slice(0, 16)).trim()
    : ("bilibili publish " + epTag + " " + (TITLE || "").slice(0, 12)).trim();
  const task = await taskSpace(spaceName, INPUT.profileId ? { profileId: INPUT.profileId } : {});
  log("TaskSpace", task.spaceId, "ownership:", task.ownership);

  let page = null;
  let step = "初始化";
  try {
    if (INPUT.verifyOnly) {
      // 只读复查：不进入投稿页、不上传、不点提交，只看内容管理列表。
      step = "核对";
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      page = (await task.pages())[0] || await task.newPage();
      const verify = await verifyManage(page, {
        window: INPUT.verifyWindow || null,
        workId: INPUT.verifyWorkId || null,
      });
      const ambiguous = verify.ambiguous === true;
      const payload = {
        platform: "bilibili",
        title: TITLE,
        manageUrl: BILI.manage,
        card: verify.card,
        cardInfo: verify.cardInfo,
        cardFresh: verify.cardFresh,
        sameTitleCount: verify.sameTitleCount,
        totalCount: verify.count,
        matchedBy: verify.matchedBy || null,
        workId: verify.workId || null,
        url: verify.url || null,
        ambiguous,
        unverified: !verify.cardInfo || verify.cardFresh === false || ambiguous,
        verifyOnly: true,
        note: ambiguous ? "B站内容管理有多张同标题卡片落在复核窗口内，不能确认是哪一张。" : null,
      };
      console.log("VERIFY " + JSON.stringify(payload));
      await closeSpace(task);
      return payload;
    }

    step = "打开投稿页";
    page = await openUploadPage(task, task.spaceId);

    // 续跑：如果视频已经在上传/传完了，跳过上传
    const alreadyUploaded = await page.evaluate(() => {
      const t = document.body.innerText || "";
      return t.includes("上传完成") && !!document.querySelector('input[placeholder="请输入稿件标题"]');
    });

    if (alreadyUploaded) {
      log("STEP 视频已在上传/传完，跳过上传");
    } else {
      step = "上传视频";
      await uploadVideo(page);
    }

    step = "填写标题";
    await setTitle(page);

    step = "清理默认标签";
    await clearDefaultTags(page);

    step = "选择分区";
    await setZone(page, ZONE);

    step = "添加标签";
    const tagResult = await addTags(page, TAGS);

    step = "填写简介";
    await setDescription(page);

    step = "设置封面";
    await setCover(page, COVER);

    if (SCHEDULE) {
      step = "设置定时发布";
      await setSchedule(page, SCHEDULE);
    }

    if (SEASON) {
      step = "加入合集";
      await setSeason(page, SEASON);
    }

    let goodsGot = null;
    if (GOODS_NAME) {
      step = "商业推广挂商品";
      try {
        goodsGot = await setGoodsAd(page, GOODS_NAME);
      } catch (e) {
        if (GOODS_REQUIRED) throw e;
        log("⚠️  挂商品失败（required=false，继续投稿）:", e.message);
        goodsGot = { requested: GOODS_NAME, error: e.message };
      }
    } else {
      log("STEP 商业推广（未配置 goods，跳过）");
    }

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
        const g = (sel) => {
          const e = document.querySelector(sel);
          return e ? (e.value || e.innerText || "").trim() : null;
        };
        return {
          title: g('input[placeholder="请输入稿件标题"]'),
          zone: g(".select-item-cont-inserted"),
          tags: [...document.querySelectorAll(".label-item-v2-container")].map((e) => e.innerText.trim()),
          descLen: ((document.querySelector(".ql-editor") || {}).innerText || "").trim().length,
          date: g(".date-picker-date .date-show"),
          time: g(".date-picker-timer .date-show"),
          season: g(".season-enter-text"),
        };
      });
      log("DRY_SNAPSHOT " + JSON.stringify(snap));
    } else {
      step = "核对";
      verify = await verifyManage(page);
    }
    const cardInfo = verify.cardInfo || null;
    const unverified = submitResult !== "skipped" && (!cardInfo || verify.cardFresh === false || verify.ambiguous === true);
    const statusText = cardInfo?.statusText || "";
    const scheduleHit = statusText.match(/(\d{4}年\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})|(\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})/u);
    const scheduledLabel = SCHEDULE && scheduleHit ? scheduleHit[0] : null;

    // 带货落库核对（只有真挂了商品才做）。失败只警告——稿件已经投出去了。
    let goodsVerify = null;
    if (GOODS_NAME && submitResult !== "skipped") {
      step = "核对带货";
      goodsVerify = await verifyGoodsAttached(page);
    }

    const result = {
      platform: "bilibili",
      episode: INPUT.episode,
      title: TITLE,
      published: submitResult !== "skipped",
      dryRun: submitResult === "skipped",
      scheduled: !!SCHEDULE,
      scheduledFor: SCHEDULE ? `${SCHEDULE.date} ${SCHEDULE.time}` : null,
      timezone: SCHEDULE ? SCHEDULE.timezone : null,
      zone: ZONE,
      season: SEASON,
      goods: goodsGot,
      tags: tagResult.final,
      tagsFailed: tagResult.failed,
      cover: COVER ? COVER.split("/").pop() : null,
      descriptionLength: DESC.length,
      titleLength: TITLE.length,
      manageUrl: BILI.manage,
      card: verify.card,
      cardInfo: verify.cardInfo,
      workId: verify.workId || cardInfo?.workId || null,
      url: verify.url || cardInfo?.url || null,
      totalCount: verify.count,
      unverified,
      scheduledLabel,
      scheduleSource: scheduledLabel ? "platform" : null,
      collectionApplied: SEASON ? true : null,
      goodsAttached: goodsVerify ? goodsVerify.attached : null,
      goodsVerifyCard: goodsVerify ? goodsVerify.card || goodsVerify.error : null,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
      note: submitResult === "skipped"
        ? "--no-submit：全流程校验通过，未真实投稿"
        : SCHEDULE
          ? "到点前在内容管理里状态为审核中，到点自动发布"
          : "已立即发布",
    };
    log("DONE " + JSON.stringify(result));

    // 收尾一律 keep: []。
    // ⚠️ 别用 keep: [page]：保留页面会让空间所有权转成 user，
    // 而这种空间 finish 不会再关，每跑一次就永久多一个（曾攒了 6 个）。
    await closeSpace(task);
    return result;
  } catch (e) {
    const shot = await page
      ? page.screenshot({ path: "/tmp/bili_publish_fail.png", fullPage: true }).catch(() => null)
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

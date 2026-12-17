/**
 * 抖音创作者中心 自动发布（ego-browser Node 脚本）
 *
 * 由 publish_douyin.py 注入 INPUT 后通过 stdin 交给 `ego-browser nodejs` 执行。
 * 直接跑也可以：把 __INPUT__ 换成你自己的对象再管道进去。
 *
 * 设计原则（和 yt_publish.js 一致，别改）：
 *  - 只走 UI，不打内部接口；点击用真实鼠标事件 + 运行时算坐标
 *  - 打字带人为延迟，上传后等真实完成信号，不用固定 sleep 顶
 *  - 每一步打印 STAGE，失败打印 FAILED_AT，方便定位和续跑
 */
const INPUT = __INPUT__;
const NO_SUBMIT = !!INPUT.noSubmit;

const { taskSpace, listTaskSpaces } = globalThis;

const log = (...a) => console.log(...a);
const stage = (name, extra) =>
  console.log("STAGE " + name + (extra ? " " + JSON.stringify(extra) : ""));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

/** 轮询等待某个条件成立（条件在页面里跑） */
async function waitFor(page, desc, fn, { timeout = 60000, interval = 500 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    let ok = false;
    try {
      ok = await page.evaluate(fn);
    } catch (_) {}
    if (ok) return true;
    await sleep(interval);
  }
  throw new Error("等待超时: " + desc);
}

/** 真人式两段移动 + 点击 */
async function clickAt(page, x, y, label) {
  await page.mouse.move(x - 28, y - 14);
  await sleep(90);
  await page.mouse.move(x, y);
  await sleep(140);
  await page.mouse.click(x, y, { label });
}

/** 点页面里的元素中心（finderFn 在页面内执行，返回 {x,y,w,h}） */
async function clickEl(page, finderFn, label, { fy = 0.5, arg = undefined } = {}) {
  const box = await page.evaluate(finderFn, arg);
  if (!box) throw new Error("元素未找到: " + label);
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h * fy);
  await clickAt(page, x, y, label);
  return { x, y };
}

/**
 * 点一个「Node 侧已经算好的矩形」。
 *
 * 注意：不要写 clickEl(page, () => box, ...) —— page.evaluate 的回调跑在页面里，
 * 拿不到 Node 脚本的变量，会报 `ReferenceError: box is not defined`。
 * Node 侧有坐标就直接用这个。
 */
async function clickBox(page, box, label, { fy = 0.5 } = {}) {
  if (!box) throw new Error("元素未找到: " + label);
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h * fy);
  await clickAt(page, x, y, label);
  return { x, y };
}

/** 真人打字：中文逐字 insertText，带随机延迟 */
async function humanType(page, text, { delay = 55 } = {}) {
  for (const ch of text) {
    if (/[\u4e00-\u9fa5（）【】「」，。：；？！、…—·“”‘’]/.test(ch)) {
      await page.keyboard.insertText(ch);
    } else {
      await page.keyboard.type(ch);
    }
    await sleep(delay + Math.random() * 40);
  }
}

/** 视口内可见判断 + 滚动到可点位置 */
const VIS_HELPER = `
  const __vis = (x) => x && x.getBoundingClientRect().width > 0;
`;

/* ------------------------------------------------------------------ *
 * space
 * ------------------------------------------------------------------ */
async function pickSpace() {
  const id = INPUT.spaceId || null;
  if (id !== null) {
    const entry = (await listTaskSpaces()).find((s) => s.id === id);
    if (entry) {
      if (entry.ownership === "user") return await claimTaskSpace(id);
      if (entry.ownership === "agentDelegatedToUser") return await takeOverTaskSpace(id);
      return await taskSpace(id);
    }
    throw new Error("上次上传窗口已经关闭，请核实后台记录后再创建新任务。");
  }
  const name = INPUT.verifyOnly
    ? ("douyin verify " + (INPUT.title || "").slice(0, 16)).trim()
    : ("douyin publish " + INPUT.episode).trim();
  return await taskSpace(name, INPUT.profileId ? { profileId: INPUT.profileId } : {});
}

/* ------------------------------------------------------------------ *
 * 上传视频
 * ------------------------------------------------------------------ */
async function uploadVideo(page, videoPath) {
  stage("open_upload");

  // 续跑判断：已经在发布编辑页就别重新导航（导航会丢掉已填的信息）
  const state = await page.evaluate(() => {
    const url = location.href;
    const onEdit = /content\/post\/video/.test(url);
    const hasTitle = !!document.querySelector('input.semi-input[placeholder*="填写作品标题"]');
    const uploading = /上传中|正在上传/.test(document.body.innerText || "");
    return { url, onEdit, hasTitle, uploading };
  });
  log("页面状态 " + JSON.stringify(state));

  if (state.onEdit && state.hasTitle) {
    stage("wait_upload");
    await waitFor(page, "恢复上传完成", () =>
      ![...document.querySelectorAll('[class*="upload-progress"]')].some(el => el.getBoundingClientRect().width > 0)
      && [...document.querySelectorAll("video")].some(v => v.duration > 1 && v.readyState >= 1 && v.videoWidth > 0),
      { timeout: 900000, interval: 3000 });
    log("已在发布编辑页，跳过上传");
    return { skipped: true };
  }

  if (!/content\/upload|content\/post\/video/.test(state.url)) {
    await page.goto(INPUT.platforms.douyin.homeUrl, { timeout: 90000 });
    await sleep(3500);
  }

  // 登录检查
  const login = await page.evaluate(() => {
    const url = location.href;
    const t = (document.body.innerText || "").replace(/\s+/g, " ");
    return {
      url,
      onLogin: /passport|login/i.test(url),
      looksOut: /扫码登录|手机号登录|验证码登录|登录后/.test(t) && !/作品发布|内容管理/.test(t),
    };
  });
  if (login.onLogin || login.looksOut) {
    log(
      "NEED_LOGIN 当前 space 没有抖音登录态（" + login.url + "）。\n" +
        "请在弹出的浏览器里扫码登录，然后带 --space 号重跑（脚本会把 spaceId 打在 STAGE 之前那行）。"
    );
    return { needLogin: true };
  }

  // 从首页点左上角「作品发布」
  const urlNow = await page.evaluate(() => location.href);
  if (!/content\/upload|content\/post\/video/.test(urlNow)) {
    stage("click_publish_entry");
    const box = await page.evaluate(() => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const el = [...document.querySelectorAll("button,a,div")].filter(v).find((x) => {
        const t = (x.innerText || "").replace(/\s+/g, " ").trim();
        const r = x.getBoundingClientRect();
        return t === "作品发布" && r.width > 60 && r.width < 320;
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    if (box) await clickBox(page, box, "作品发布");
    await sleep(3000);
  }

  // 点上传区（等文件选择器）
  stage("choose_video");
  const zone = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 300;
    const el = [...document.querySelectorAll("div,span,button")].filter(v).find((x) => {
      const t = (x.innerText || "").replace(/\s+/g, " ");
      return /点击上传|拖入此区域/.test(t);
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!zone) throw new Error("找不到上传区，页面可能不是上传页");

  const chooserP = page.waitForFileChooser({ timeout: 20000 }).catch(() => null);
  await clickBox(page, zone, "点击上传视频");
  const chooser = await chooserP;
  if (chooser) {
    await chooser.setFiles(videoPath);
    log("FILE_SET via chooser");
  } else {
    await page.setInputFiles("input[type=file]", [videoPath]);
    log("FILE_SET via input");
  }

  // 等跳转到发布编辑页 + 上传进度消失
  stage("wait_upload");
  await waitFor(
    page,
    "跳到发布编辑页",
    () => /content\/post\/video/.test(location.href) &&
          !!document.querySelector('input.semi-input[placeholder*="填写作品标题"]'),
    { timeout: 180000, interval: 1500 }
  );
  await waitFor(
    page,
    "视频上传完成",
    () => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;

      // ⚠️ 2026-12-10 修正：**不能靠页面文案判断**。
      //    抖音现在上传时文字里既没有「上传中」也没有「上传速度」，
      //    进度只体现成一个 `upload-progress-inner-*` 里的 `67%` 纯数字。
      //    旧判据 `!/上传中|正在上传/.test(t) && !/上传速度/.test(t)` 从一开始就成立，
      //    EP12（368MB / 6分23秒）就在视频传到 67% 时被判「上传完成」，
      //    后面填标题封面全部落在半成品页面上，点发布后**作品根本没创建**，
      //    而脚本全程无报错（1分16秒跑完整个流程，日志里只有「上传完成」）。
      //
      //    真信号是「播放器真的拿到了片源」：
      //      · 没有可见的 `[class*=upload-progress]` 进度浮层
      //      · 存在 <video>，且 duration > 1、readyState >= 1、videoWidth > 0
      //        （上传中 duration 一直是 0，转码出片源后才变成真实片长）
      const prog = [...document.querySelectorAll('[class*="upload-progress"]')].filter(v);
      if (prog.length) return false;

      const vids = [...document.querySelectorAll("video")];
      if (!vids.length) return false;
      return vids.some((x) => x.duration > 1 && x.readyState >= 1 && x.videoWidth > 0);
    },
    { timeout: 900000, interval: 3000 }
  );
  const clip = await page.evaluate(() => {
    const x = [...document.querySelectorAll("video")][0];
    return x ? { dur: Math.round(x.duration), w: x.videoWidth, h: x.videoHeight } : null;
  });
  log("上传完成 " + JSON.stringify(clip));
  return { skipped: false };
}

/* ------------------------------------------------------------------ *
 * 标题 / 描述 / 话题
 * ------------------------------------------------------------------ */
async function fillTitle(page, title) {
  stage("fill_title");
  const box = await page.evaluate(() => {
    const el = document.querySelector('input.semi-input[placeholder*="填写作品标题"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, val: el.value };
  });
  if (!box) throw new Error("找不到标题输入框");

  await clickAt(page, Math.round(box.x + box.w / 2), Math.round(box.y + box.h / 2), "标题输入框");
  await sleep(400);
  await page.keyboard.press("ControlOrMeta+a");
  await sleep(250);
  await page.keyboard.press("Backspace");
  await sleep(350);
  await humanType(page, title, { delay: 50 });
  await sleep(600);

  const after = await page.evaluate(() => {
    const el = document.querySelector('input.semi-input[placeholder*="填写作品标题"]');
    return el ? el.value : null;
  });
  log("标题写入 " + JSON.stringify(after) + " (" + (after || "").length + " 字)");
  if (after !== title) throw new Error("标题写入不一致：" + after);
}

/** 读当前话题候选（剥掉「86.2亿」这种热度后缀）
 *
 * ⚠️ 2026-12 修正：旧实现按 `[class*=suggest]` + 「高 20~60px」筛容器，
 *    **只有候选唯一时才能读到**。像 `#AI`（3538.5亿）、`#DeepSeek` 这种
 *    候选一大片的词，容器本身是 552×302，被高度条件直接排除 →
 *    候选明明在屏幕上，函数返回空数组 → 脚本判定「词库外」→ 退化成纯文本。
 *    这就是「最后一个标签没生效」的真正原因，和词库没关系。
 *    现在改成：定位浮层根 `.mention-suggest-mount-dom`（或含 `mention-suggest` 的容器），
 *    再按 `.tag-*` 行抓真正的候选项。
 */
function readSuggestList(page) {
  return page.evaluate(() => {
    const roots = [
      ...document.querySelectorAll(
        ".mention-suggest-mount-dom, [class*=mention-suggest]:not([class*=item])"
      ),
    ].filter((x) => x.getBoundingClientRect().width > 100);

    const rows = [];
    for (const root of roots) {
      for (const n of root.querySelectorAll("[class*=tag-hash], [class*=tag-]")) {
        const r = n.getBoundingClientRect();
        if (r.width > 60 && r.height > 18 && r.height < 60) rows.push(n);
      }
    }
    // 退路：老构建里没有 `.tag-*` 行，仍按原来的紧凑容器抓
    if (!rows.length) {
      for (const x of document.querySelectorAll("[class*=suggest]")) {
        const r = x.getBoundingClientRect();
        if (r.width > 40 && r.height > 20 && r.height < 60) rows.push(x);
      }
    }

    const seen = new Set();
    const out = [];
    for (const n of rows) {
      const raw = (n.innerText || "").replace(/\s+/g, " ").trim();
      if (!/^#/.test(raw)) continue;
      const name = raw.replace(/\s+[\d.]+\s*[亿万千瓦]?$/, "").trim();
      if (seen.has(name)) continue;
      seen.add(name);
      const r = n.getBoundingClientRect();
      out.push({ raw, name, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    }
    return out;
  });
}

/** 读描述编辑器当前纯文本长度（用来算「实际敲进去几个字」） */
function editorTextLen(page) {
  return page.evaluate(() => {
    const e =
      document.querySelector('.zone-container.editor-kit-container [contenteditable="true"]') ||
      document.querySelector('[contenteditable="true"]');
    if (!e) return -1;
    return (e.innerText || "").length;
  });
}

async function addOneHashtag(page, tag) {
  const lenBefore = await editorTextLen(page);
  await page.keyboard.type("#");
  await sleep(1500);
  for (const ch of tag.slice(1)) {
    if (/[\u4e00-\u9fa5]/.test(ch)) await page.keyboard.insertText(ch);
    else await page.keyboard.type(ch);
    await sleep(170);
  }

  let list = [];
  for (let k = 0; k < 8; k++) {
    await sleep(650);
    list = await readSuggestList(page);
    if (list.some((x) => x.name === tag)) break;
  }

  // 必须全等：`#AI` 用 includes 会命中 `#爱笑的人运气不会差`
  const hit = list.find((x) => x.name === tag);
  if (hit) {
    const cx = Math.round(hit.x + Math.min(80, hit.w / 2));
    const cy = Math.round(hit.y + hit.h / 2);
    await clickAt(page, cx, cy, "选话题 " + tag);
    await sleep(1300);
    return "mention";
  }

  // 词库外的话题：退化成纯文本 #话题（抖音照样识别）
  //
  // ⚠️ 2026-12 修正（EP13 踩坑）：旧实现按 `tag.length` 固定退格，
  //    但编辑器会**吞掉某些字符**（`.` 就会被吞：输入 `#GPT6.3` 缓冲区里只有
  //    `#GPT63` 六个字符，退格 7 次 → 多退一次，把**前一个已插入的话题**
  //    （`#抖音精选App知识充电站`）整段删掉，而且不报错。
  //    现在按「实际敲进去的字数」算退格次数：lenAfter - lenBefore。
  const lenAfter = await editorTextLen(page);
  const typedCount = lenAfter - lenBefore; // 含开头的 #
  const backspaces = typedCount > 0 ? typedCount : tag.length;
  log(
    "  词库外 " + tag + "（缓冲区实际 " + typedCount + " 字，按此退格，避免多删前一个话题）"
  );
  for (let k = 0; k < backspaces; k++) {
    await page.keyboard.press("Backspace");
    await sleep(70);
  }
  await page.keyboard.paste(tag);
  await sleep(400);
  return "text";
}

async function fillDescription(page, paragraphs, hashtags) {
  stage("fill_description");
  const pt = await page.evaluate(() => {
    const el =
      document.querySelector('.zone-container.editor-kit-container [contenteditable="true"]') ||
      document.querySelector(".zone-container.editor-kit-container");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // 点左上角内部，点中心会落在空编辑器正中导致光标进不去
    return { x: r.x + 20, y: r.y + 14 };
  });
  if (!pt) throw new Error("找不到描述编辑器");

  await clickAt(page, pt.x, pt.y, "描述区");
  await sleep(700);
  await page.keyboard.press("ControlOrMeta+a");
  await sleep(300);
  await page.keyboard.press("Backspace");
  await sleep(700);

  for (let i = 0; i < paragraphs.length; i++) {
    await page.keyboard.paste(paragraphs[i]);
    await sleep(380);
    if (i < paragraphs.length - 1) {
      await page.keyboard.press("Enter");
      await sleep(100);
      await page.keyboard.press("Enter");
      await sleep(180);
    }
  }

  await page.keyboard.press("Enter");
  await sleep(100);
  await page.keyboard.press("Enter");
  await sleep(280);

  const added = [];
  for (let i = 0; i < hashtags.length; i++) {
    const how = await addOneHashtag(page, hashtags[i]);
    added.push({ tag: hashtags[i], how });
    log("ADD " + hashtags[i] + " " + how);
    if (i < hashtags.length - 1) {
      await page.keyboard.type(" ");
      await sleep(350);
    }
  }

  const snap = await page.evaluate(() => {
    const e =
      document.querySelector('.zone-container.editor-kit-container [contenteditable="true"]') ||
      document.querySelector(".zone-container.editor-kit-container");
    return {
      mentions: [...e.querySelectorAll("[data-mention]")].map((x) => (x.innerText || "").replace(/\s+/g, " ").trim()),
      len: (e.innerText || "").length,
    };
  });
  log("描述写入 " + JSON.stringify(snap));
  return { added, ...snap };
}

/* ------------------------------------------------------------------ *
 * 封面（4:3 横 / 3:4 竖）
 * ------------------------------------------------------------------ */
async function closeInnerConfirm(page) {
  // 上传后会叠一层「设置封面 / 重新上传 / 取消保存」的裁剪确认弹窗，挡住上传区
  const box = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const dlg = [...document.querySelectorAll(".semi-modal")].filter(v).find((x) =>
      /重新上传|取消保存/.test(x.innerText || "")
    );
    if (!dlg) return null;
    const btn = [...dlg.querySelectorAll("button")].filter(v).find((b) => (b.innerText || "").trim() === "取消");
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (box) {
    await clickBox(page, box, "关闭裁剪确认层");
    await sleep(900);
    return true;
  }
  return false;
}

async function setCover(page, kind, filePath) {
  const label = kind === "4:3" ? "横封面4:3" : "竖封面3:4";
  stage("cover_" + kind, { file: filePath });

  // 1. 点基础信息里的封面缩略图，打开设置弹窗
  const ctrl = await page.evaluate((lab) => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll("[class*=coverControl-]")].filter(v).find((x) =>
      (x.innerText || "").replace(/\s+/g, "").includes(lab)
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, label);
  if (!ctrl) throw new Error("找不到封面控件: " + label);
  // 点缩略图上半部分，避开下面的比例说明文字
  await clickAt(
    page,
    Math.round(ctrl.x + ctrl.w / 2),
    Math.round(ctrl.y + ctrl.h * 0.35),
    "打开" + label + "设置"
  );

  await waitFor(
    page,
    label + " 弹窗打开",
    () => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      return [...document.querySelectorAll(".dy-creator-content-modal")].filter(v).length > 0;
    },
    { timeout: 20000, interval: 600 }
  );
  await sleep(1200);

  // 2. 若叠了裁剪确认层，先取消掉
  const closed = await closeInnerConfirm(page);
  if (closed) log("已关闭内层裁剪确认框");

  // 3. 点上传热区 → 文件选择器
  //
  // 关键：绑定了隐藏 input 的只有那个 **图标**（svg），不是整个 drag-area。
  // 点 drag-area 的几何中心（文字区）不一定能触发 —— EP01 那次碰巧点在了
  // 图标上所以过了，AG01 点中心就完全没反应，chooser 一直不弹。
  // 正确做法：逐个候选点做「命中探测」，取 click 能冒泡到 svg 落点。
  const zone = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().height > 0;
    const dlg = [...document.querySelectorAll(".dy-creator-content-modal")].filter(v)[0];
    if (!dlg) return null;
    // 必须排除 `-custom`：那是左侧工具栏「AI生成封面」那个小图标（43×56 @ x≈488），
    // 点它会静默失败。真正的上传区在右侧，宽度约 77、高约 161。
    // 优先取 drag-area 里的 svg 图标 —— 只有它真正绑定了隐藏 input。
    const icon = [...dlg.querySelectorAll('[class*="semi-upload-drag-area"] svg')].filter(v)
      .filter((s) => {
        const box = s.closest('[class*="semi-upload-drag-area"]');
        return box && !(box.className || "").toString().includes("custom");
      })[0];
    if (icon) {
      const r = icon.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), how: "icon" };
    }
    // 退路：drag-area 本体，取上方 1/5 处（图标一带）
    const areas = [...dlg.querySelectorAll('[class*="semi-upload-drag-area"]')].filter(v)
      .filter((x) => {
        const cls = (x.className || "").toString();
        return !/icon|text|tips|custom/.test(cls);
      });
    const area = areas.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0];
    if (!area) return null;
    const r = area.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height * 0.18), how: "area-top" };
  });
  if (!zone) throw new Error("找不到封面上传热区: " + label);
  log("封面热区 " + label + " " + JSON.stringify(zone));

  let chooser = null;
  {
    const chooserP = page.waitForFileChooser({ timeout: 12000 }).catch(() => null);
    await clickAt(page, zone.x, zone.y, "上传" + label + "文件");
    chooser = await chooserP;
  }
  // 兜底：icon 点不动就再试 drag-area 顶部；还不行才报错
  if (!chooser && zone.how === "icon") {
    const box = await page.evaluate(() => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const dlg = [...document.querySelectorAll(".dy-creator-content-modal")].filter(v)[0];
      const a = [...dlg.querySelectorAll('[class*="semi-upload-drag-area"]')].filter(v)
        .filter((x) => !/icon|text|tips|custom/.test((x.className || "").toString()))
        .sort((x, y) => y.getBoundingClientRect().height - x.getBoundingClientRect().height)[0];
      if (!a) return null;
      const r = a.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height * 0.15) };
    });
    if (box) {
      const p2 = page.waitForFileChooser({ timeout: 12000 }).catch(() => null);
      await clickAt(page, box.x, box.y, "上传" + label + "文件（重试）");
      chooser = await p2;
      log("封面热区重试 " + label + " " + JSON.stringify(box) + " chooser=" + !!chooser);
    }
  }
  if (!chooser) throw new Error("封面上传没有弹出文件选择器: " + label);
  await chooser.setFiles(filePath);
  log("封面文件已投递 " + label);

  // 4. 等预览渲染出来
  //
  // ⚠️ 2026-12 实测：**「点击上传文件或拖拽文件到这里」这句提示不会消失**。
  //    上传成功后上传占位框（77×161 的 drag-area）仍然留在工具栏里，
  //    innerText 一直含这句话 —— 拿它当判定会稳定超时（EP11 就卡在这，
  //    实际当时预览早就渲染好了，只是脚本在死等）。
  //    所以主判定改成「画布真的画出内容」：找一个 rect 宽 > 100 的 canvas，
  //    readPixels 采样看是否非空（防止空白新画布也算命中）。
  //    提示文字消失只作为并列条件（老版本会消失，新版不会），满足任一即可。
  await waitFor(
    page,
    label + " 预览渲染",
    () => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const dlg = [...document.querySelectorAll(".dy-creator-content-modal")].filter(v)[0];
      if (!dlg) return false;

      // 画布主判定：宽 > 100 且采样到非透明/非纯白像素
      const cvs = [...dlg.querySelectorAll("canvas")].filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 100 && r.height > 100;
      });
      for (const c of cvs) {
        try {
          const ctx = c.getContext("2d");
          if (!ctx) continue;
          const d = ctx.getImageData(0, 0, c.width, c.height).data;
          let hit = 0;
          for (let i = 0; i < d.length; i += 4 * 997) {
            if (d[i + 3] > 8) hit++;
            if (hit > 20) return true;
          }
        } catch (e) {
          // 跨域/未初始化，跳过这块
        }
      }

      // 并列条件：老版本构建里提示文字会消失
      const t = (dlg.innerText || "").replace(/\s+/g, "");
      return !t.includes("点击上传文件") && !t.includes("拖拽文件到这里");
    },
    { timeout: 60000, interval: 1000 }
  );
  await sleep(1500);

  // 5. 点「完成」保存
  const done = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const btn = [...document.querySelectorAll("button")].filter(v).find(
      (b) => (b.innerText || "").trim() === "完成"
    );
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!done) throw new Error("找不到封面的「完成」按钮: " + label);
  await clickBox(page, done, "保存" + label);
  await sleep(2500);

  const ok = await page.evaluate((k) => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const open = [...document.querySelectorAll(".dy-creator-content-modal")].filter(v).length;
    const t = (document.body.innerText || "").replace(/\s+/g, " ");
    const missing = k === "4:3" ? /横\/竖双封面缺失|横封面缺失/.test(t) : /竖封面缺失/.test(t);
    return { modalsOpen: open, missing };
  }, kind);
  log("封面结果 " + label + " " + JSON.stringify(ok));
  if (ok.modalsOpen > 0) throw new Error(label + " 弹窗没关掉，可能没保存成功");
  return ok;
}

/* ------------------------------------------------------------------ *
 * 合集
 * ------------------------------------------------------------------ */
async function selectCollection(page, name) {
  stage("select_collection", { name });
  const box = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll('[class*="select-collection-"]')].filter(v)[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    el.scrollIntoView({ block: "center" });
    const r2 = el.getBoundingClientRect();
    return { x: r2.x, y: r2.y, w: r2.width, h: r2.height };
  });
  if (!box) throw new Error("找不到合集下拉");

  await clickAt(page, Math.round(box.x + box.w / 2), Math.round(box.y + box.h / 2), "打开合集下拉");
  await sleep(1600);

  // 下拉是绝对定位的浮层，列表可能比可视区高，且会被「视频章节」面板盖住
  // —— 所以要先滚进可视区，再用 elementFromPoint 验证这一行真的能被点到。
  for (let round = 0; round < 12; round++) {
    const probe = await page.evaluate((nm) => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const rows = [...document.querySelectorAll('[class*="semi-select-option"]')].filter(v);
      const row = rows.find((o) => (o.innerText || "").replace(/\s+/g, "").startsWith(nm));
      if (!row) return { found: false, inner: null };
      const list = [...document.querySelectorAll(".semi-portal-inner")].filter(v)
        .find((x) => x.contains(row));
      const lr = list ? list.getBoundingClientRect() : null;
      const r = row.getBoundingClientRect();
      for (const fx of [0.1, 0.2, 0.35, 0.5]) {
        const px = Math.round(r.x + r.width * fx);
        const py = Math.round(r.y + r.height / 2);
        if (py < 0 || py > window.innerHeight) continue;
        const hit = document.elementFromPoint(px, py);
        if (hit && hit.closest('[class*="semi-select-option"]') === row) {
          return { found: true, px, py };
        }
      }
      return {
        found: true,
        px: null,
        rowY: Math.round(r.y),
        listBox: lr ? { x: Math.round(lr.x), y: Math.round(lr.y), w: Math.round(lr.width), h: Math.round(lr.height) } : null,
      };
    }, name);

    if (probe.found && probe.px != null) {
      await clickAt(page, probe.px, probe.py, "选择合集 " + name);
      await sleep(1800);
      const val = await page.evaluate(() => {
        const el = document.querySelector('[class*="select-collection-"]');
        return el ? (el.innerText || "").trim() : null;
      });
      log("合集现值 " + JSON.stringify(val));
      if (val && val.includes(name)) return true;
      throw new Error("点了合集但没生效，现值: " + val);
    }

    // 滚不动了就退出
    const wheelAt = probe.listBox
      ? { x: probe.listBox.x + probe.listBox.w / 2, y: probe.listBox.y + probe.listBox.h / 2 }
      : { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2) };
    await page.mouse.move(wheelAt.x, wheelAt.y);
    await sleep(200);
    await page.mouse.wheel(0, 200, { label: "滚动合集列表" });
    await sleep(900);
  }
  throw new Error("合集列表里没找到: " + name + "（名称要和创作者中心里完全一致）");
}

/* ------------------------------------------------------------------ *
 * 定时发布
 * ------------------------------------------------------------------ */
async function readWheel(page, part) {
  return page.evaluate((p) => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const inner = [...document.querySelectorAll(".semi-portal-inner")].filter(v)
      .find((x) => (x.innerText || "").includes("选择时间"));
    if (!inner) return null;
    const w = inner.querySelector('[class*="list-' + p + '"]');
    if (!w) return null;
    const items = [...w.querySelectorAll('[class*="list-item"], li')];
    const idx = items.findIndex((i) => /item-selected/.test((i.className || "").toString()));
    return idx >= 0 ? (items[idx].innerText || "").trim().replace(/[时分]$/, "") : null;
  }, part);
}

async function wheelColumnTo(page, part, target) {
  const targetNum = parseInt(target, 10);
  for (let i = 0; i < 14; i++) {
    const cur = await readWheel(page, part);
    if (cur === null) throw new Error("读不到" + part + "滚轮");
    const curNum = parseInt(cur, 10);
    if (curNum === targetNum) return true;
    const col = await page.evaluate((p) => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const inner = [...document.querySelectorAll(".semi-portal-inner")].filter(v)
        .find((x) => (x.innerText || "").includes("选择时间"));
      const outer = inner && inner.querySelector('[class*="list-' + p + '"] .semi-scrolllist-list-outer');
      if (!outer) return null;
      const r = outer.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, part);
    if (!col) throw new Error("找不到" + part + "列位置");
    let diff = targetNum - curNum;
    // 跨 0 的处理：小时 23→00、分钟 59→00
    if (part === "hour" && Math.abs(diff) > 12) diff = diff > 0 ? diff - 24 : diff + 24;
    if (part === "minute" && Math.abs(diff) > 30) diff = diff > 0 ? diff - 60 : diff + 60;
    await page.mouse.move(col.x, col.y);
    await sleep(200);
    await page.mouse.wheel(0, diff * 36, { label: "滚动" + part + "到 " + target });
    await sleep(850);
  }
  return false;
}

async function setSchedule(page, sched) {
  stage("set_schedule", { at: sched.at });

  // 1. 选「定时发布」radio
  //
  // 不要点 input：`.radio-native-*` 只有 6×6，有些构建下 rect 直接为 0，
  // scrollIntoView + elementFromPoint 都会拿到 null（AG01 踩过）。
  // 正确做法是点 label.radio-d4zkru 的右侧空白 —— 整块 132×32 都能命中 label。
  // 同一容器里还有「不同时发布 / 公开 / 允许」，所以 innerText 必须全等。
  const label = "定时发布";
  const radio = await page.evaluate((lab) => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll("label.radio-d4zkru")].filter(v)
      .find((x) => (x.innerText || "").trim() === lab);
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    return true;
  }, label);
  if (!radio) throw new Error("找不到「" + label + "」单选");
  await sleep(900);

  const lb = await page.evaluate((lab) => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll("label.radio-d4zkru")].filter(v)
      .find((x) => (x.innerText || "").trim() === lab);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, label);
  if (!lb) throw new Error("找不到「" + label + "」标签位置");

  await clickAt(
    page,
    Math.round(lb.x + lb.w - 30),
    Math.round(lb.y + lb.h / 2),
    "勾选" + label
  );
  await sleep(2000);

  const checked = await page.evaluate((lab) => {
    const el = [...document.querySelectorAll("label.radio-d4zkru")]
      .find((x) => (x.innerText || "").trim() === lab);
    return el ? !!el.querySelector("input")?.checked : null;
  }, label);
  if (!checked) throw new Error(label + "没勾上");
  log(label + "已勾选");

  // 2. 点时间输入框，打开选择面板
  const inp = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll("input.semi-input")].filter(v)
      .find((i) => /^\d{4}-\d{2}-\d{2}/.test(i.value));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, val: el.value };
  });
  if (!inp) throw new Error("找不到定时时间输入框");
  log("默认时间 " + inp.val);

  await clickAt(page, Math.round(inp.x + 40), Math.round(inp.y + inp.h / 2), "打开时间面板");
  await sleep(1600);

  // 3. 先选日期（面板刚打开时是日历视图，点目标日）
  //
  // ⚠️ 2026-12 实测顺序很重要：**先展开时分滚轮，日历就被替换掉了**，
  //    之后 `[class*="date"]` 一个都找不到 → 日期静默沿用「今天」，
  //    后面只报「定时时间没设对」，根因完全看不出来（EP11 就栽在这）。
  //    正确顺序：日期 → 再展开时分 → 再滚。
  if (sched.date) {
    const day = parseInt(sched.date.split("-")[2], 10);
    const month = parseInt(sched.date.split("-")[1], 10);
    const dayBox = await page.evaluate((d) => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const inner = [...document.querySelectorAll(".semi-portal-inner")].filter(v)
        .find((x) => /年/.test(x.innerText || ""));
      if (!inner) return null;
      // 优先用精确类名 `.semi-datepicker-day`，它才是 36×36 的可点格；
      // 兜底的 `[class*="date"]` 会先命中面板容器本身。
      const precise = [...inner.querySelectorAll(".semi-datepicker-day")].filter(v)
        .filter((x) => (x.innerText || "").trim() === String(d));
      const cells = precise.length
        ? precise
        : [...inner.querySelectorAll('[class*="date"], td, [class*="day"]')].filter(v)
            .filter((x) => (x.innerText || "").trim() === String(d));
      if (!cells.length) return null;
      const r = cells[0].getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, day);
    if (!dayBox) throw new Error("日历上找不到 " + sched.date + " 这一天（可能不在当前月）");
    await clickBox(page, dayBox, "选择日期 " + day);
    await sleep(1200);
    log("已选日期 " + sched.date);

    // 复核日期真的变了（点错上下月同号日是最容易的静默失败）
    const gotDay = await page.evaluate(() => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const el = [...document.querySelectorAll("input.semi-input")].filter(v)
        .find((i) => /^\d{4}-\d{2}-\d{2}/.test(i.value));
      return el ? el.value : null;
    });
    const want = sched.date.slice(0, 7) + "-" + String(day).padStart(2, "0");
    if (!gotDay || !gotDay.startsWith(want)) {
      throw new Error("点了日期但没生效：当前 " + gotDay + "，期望 " + want);
    }
  }

  // 4. 再展开时分滚轮
  const sw = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll(".semi-datepicker-switch-time")].filter(v)[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (sw) {
    await clickBox(page, sw, "展开时分选择");
    await sleep(1400);
  }

  // 5. 滚到目标时分
  const [hh, mm] = sched.time.split(":");
  await wheelColumnTo(page, "hour", hh);
  await wheelColumnTo(page, "minute", mm);

  const finalVal = await page.evaluate(() => {
    const v = (x) => x && x.getBoundingClientRect().width > 0;
    const el = [...document.querySelectorAll("input.semi-input")].filter(v)
      .find((i) => /^\d{4}-\d{2}-\d{2}/.test(i.value));
    return el ? el.value : null;
  });
  log("定时时间 " + finalVal);

  // 6. 关掉面板
  await page.mouse.move(620, 520);
  await sleep(300);
  await page.mouse.click(620, 520, { label: "关闭时间面板" });
  await sleep(1000);

  if (!finalVal || !finalVal.includes(sched.time)) {
    throw new Error("定时时间没设对：" + finalVal + "，期望含 " + sched.time);
  }
  // 日期也要核一遍：点日历单元格时可能点到上下月的同号日期（31 号尤其容易）
  const gotDate = (finalVal || "").slice(0, 10);
  if (sched.date && gotDate !== sched.date) {
    throw new Error(
      "定时日期没设对：" + gotDate + "，期望 " + sched.date +
        "。手动在浏览器里点一下日期，然后 --space 续跑"
    );
  }
  return finalVal;
}

/* ------------------------------------------------------------------ *
 * 发布
 * ------------------------------------------------------------------ */
async function clickPublish(page) {
  stage("click_publish");
  // 「发布」是 fixed 底栏，先滚到底再点
  for (let i = 0; i < 10; i++) {
    const box = await page.evaluate(() => {
      const v = (x) => x && x.getBoundingClientRect().width > 0;
      const el = [...document.querySelectorAll("button")].filter(v)
        .find((b) => (b.innerText || "").trim() === "发布");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.y < 0 || r.y > window.innerHeight - 10) return { offscreen: true };
      const cx = Math.round(r.x + r.width / 2);
      const cy = Math.round(r.y + r.height / 2);
      const hit = document.elementFromPoint(cx, cy);
      if (!(hit === el || (hit && el.contains(hit)))) return { offscreen: true };
      return { x: cx, y: cy };
    });
    if (box && box.x) {
      await clickAt(page, box.x, box.y, "点击发布");
      await sleep(3500);
      return true;
    }
    await page.mouse.move(980, 600);
    await sleep(200);
    await page.mouse.wheel(0, 800, { label: "滚动到发布按钮" });
    await sleep(900);
  }
  throw new Error("找不到可点的「发布」按钮");
}

async function verifyPublished(page, title) {
  stage("verify");
  await waitFor(
    page,
    "跳到内容管理页",
    () => /content\/manage/.test(location.href),
    { timeout: 90000, interval: 1500 }
  );
  await sleep(4000);

  // 列表可能是懒加载的，刷新一次更稳
  const found = await page.evaluate((t) => {
    const body = (document.body.innerText || "").replace(/\s+/g, " ");
    const needle = t.slice(0, 12);
    if (!body.includes(needle)) return null;
    const els = [...document.querySelectorAll("*")].filter((x) => {
      const s = x.innerText || "";
      return s.includes(needle) && s.length < 900 && x.getBoundingClientRect().width > 0;
    });
    const el = els.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: (el.innerText || "").replace(/\s+/g, " ").slice(0, 240), y: Math.round(r.y) };
  }, title);

  return { url: await page.evaluate(() => location.href), card: found };
}

/**
 * 只读复查用的作品列表读取：不经过投稿流程，只按原运行的标题与提交窗口
 * 找卡片。抖音卡片没有可用的作品 ID，所以时间窗口是避免同名旧稿的关键。
 */
async function verifyManaged(page, options = {}) {
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  await page.goto("https://creator.douyin.com/creator-micro/content/manage", { timeout: 90000 });
  await page.waitForTimeout(4000);
  await waitFor(page, "作品管理卡片", () => document.querySelectorAll("article").length > 0, { timeout: 30000, interval: 1000 }).catch(() => {});
  const info = await page.evaluate(({ wantTitle, windowFrom, windowTo }) => {
    const norm = (s) => String(s || "").replace(/\s+/g, "");
    const wanted = norm(wantTitle).slice(0, 12);
    const cards = [...document.querySelectorAll("article")].filter((c) => /creator-work-card/.test(String(c.className || "")));
    const parseDate = (text) => {
      const m = String(text || "").match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/);
      if (!m) return { label: null, epoch: null };
      return { label: m[0], epoch: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() };
    };
    const read = (c) => {
      const title = ((c.querySelector('[class*="creator-work-card__title"]') || {}).innerText || "").trim();
      const text = (c.innerText || "").replace(/\s+/g, " ").trim();
      const date = parseDate(text);
      return { title, date: date.label, epoch: date.epoch, text: text.slice(0, 800) };
    };
    const all = cards.map(read);
    const byTitle = all.filter((c) => c.title && norm(c.title).includes(wanted));
    const inWindow = byTitle.filter((c) => c.epoch !== null &&
      (windowFrom === null || c.epoch >= windowFrom) &&
      (windowTo === null || c.epoch <= windowTo));
    let hit = null;
    let matchedBy = null;
    let ambiguous = false;
    if (inWindow.length === 1) { hit = inWindow[0]; matchedBy = "title-window"; }
    else if (inWindow.length > 1) { hit = inWindow[0]; matchedBy = "title-window-ambiguous"; ambiguous = true; }
    else if (byTitle.length) { matchedBy = "title-stale"; }
    return {
      found: hit, matchedBy, ambiguous, sameTitleCount: byTitle.length,
      total: all.length, listedTitles: all.slice(0, 3).map((c) => c.title),
    };
  }, { wantTitle: INPUT.title, windowFrom, windowTo });
  if (info.found) {
    log("  作品卡片", JSON.stringify({ title: info.found.title, date: info.found.date }));
    if (!info.matchedBy?.startsWith("title-window")) log("  ⚠️  没有命中本次复核窗口，不能当作本次回执");
    if (info.ambiguous) log("  ⚠️  多张同标题卡片落在复核窗口内，不能确认是哪一张");
  } else {
    log("  作品卡片 (列表前三)", JSON.stringify(info.listedTitles));
  }
  return {
    card: info.found && !info.ambiguous ? info.found.text : null,
    cardFresh: info.matchedBy === "title-window",
    matchedBy: info.matchedBy,
    ambiguous: info.ambiguous === true,
    sameTitleCount: info.sameTitleCount,
    count: info.total,
  };
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */
(async () => {
  const task = await pickSpace();
  let page = (await task.pages())[0] || null;
  if (!page) {
    try { const tabs = await task.tabs(); if (tabs?.[0]?.page) page = await task.adopt(tabs[0].page); } catch (_) {}
  }
  if (!page && typeof task.newPage === "function") page = await task.newPage();
  log(JSON.stringify({ spaceId: task.spaceId, page: page.label }));

  if (INPUT.verifyOnly) {
    try {
      // 只读复查：先实时核对账号，再仅打开作品管理列表。
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      const info = await verifyManaged(page, { window: INPUT.verifyWindow || null });
      const payload = {
        platform: "douyin", title: INPUT.title, manageUrl: "https://creator.douyin.com/creator-micro/content/manage",
        card: info.card, cardFresh: info.cardFresh, matchedBy: info.matchedBy, ambiguous: info.ambiguous,
        sameTitleCount: info.sameTitleCount, totalCount: info.count,
        unverified: !info.card || info.ambiguous, verifyOnly: true,
        note: info.ambiguous ? "抖音作品管理有多张同标题卡片落在复核窗口内，不能确认是哪一张。" : null,
      };
      console.log("VERIFY " + JSON.stringify(payload));
    } finally {
      try { await task.finish({ keep: [] }); } catch (_) {}
    }
    return;
  }

  const dy = INPUT.platforms.douyin;
  const schedule = dy.schedule || null;
  const hashtags = (dy.hashtags || []).slice(0, 5);

  // 简介正文：去掉末尾那行纯话题，话题统一走 UI 添加（这样才是正式的 [data-mention]）
  const allLines = (INPUT.description || "").split("\n");
  const isTagLine = (s) => {
    const t = s.trim();
    return !!t && t.split(/\s+/).every((w) => w.startsWith("#"));
  };
  const bodyLines = allLines.filter((s, i) => !(isTagLine(s) && i > allLines.length - 4));
  const paragraphs = bodyLines
    .join("\n")
    .split(/\n{2,}/)
    .map((s) => s.replace(/\n/g, "").trim())
    .filter(Boolean);

  log("正文 " + paragraphs.length + " 段，话题 " + hashtags.length + " 个");

  const up = await uploadVideo(page, INPUT.video);
  if (up.needLogin) {
    await task.handOff();
    return;
  }

  await fillTitle(page, INPUT.title);
  const descInfo = await fillDescription(page, paragraphs, hashtags);

  const covers = INPUT.covers || {};
  if (covers["4:3"]) {
    await setCover(page, "4:3", covers["4:3"]);
  } else {
    log("⚠️  没有 4:3 封面，抖音横封面会留空（建议补一张）");
    stage("skip_cover", { reason: "no_4x3" });
  }
  if (covers["3:4"]) {
    await setCover(page, "3:4", covers["3:4"]);
  } else {
    log("⚠️  没有 3:4 封面，抖音竖封面会留空（这一张才是主曝光位，强烈建议补）");
    stage("skip_cover", { reason: "no_3x4" });
  }

  let collectionApplied = null;
  if (dy.collection) {
    try {
      await selectCollection(page, dy.collection);
      collectionApplied = true;
    } catch (e) {
      // 合集是可选项，失败不该拦发布，但要出声
      collectionApplied = false;
      log("⚠️  合集选择失败：" + e.message);
      stage("select_collection_failed", { error: e.message });
    }
  } else {
    log("⚠️  publish.json 没指定 platforms.douyin.collection，本条不进任何合集");
    stage("skip_collection", { reason: "not_provided" });
  }

  let scheduledFor = null;
  if (schedule && schedule.time) {
    scheduledFor = await setSchedule(page, schedule);
  } else {
    log("立即发布（未指定 schedule）");
    stage("immediate_publish");
  }

  // 最后一次只读账号复核：账号在预检后、提交前被切换或登录失效时停在这里。
  if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
  if (NO_SUBMIT) {
    log("  --no-submit：预演核对通过即停，不点「发布」");
    const result = {
      platform: "douyin",
      episode: INPUT.episode,
      published: false,
      dryRun: true,
      noSubmit: true,
      scheduled: !!schedule,
      scheduledFor: scheduledFor || (schedule ? `${schedule.date} ${schedule.time}` : null),
      timezone: schedule ? schedule.timezone : null,
      title: INPUT.title,
      collection: dy.collection || null,
      collectionApplied,
      hashtags,
      mentions: descInfo.mentions,
      descLen: descInfo.len,
      covers: { "4:3": !!covers["4:3"], "3:4": !!covers["3:4"] },
      note: "--no-submit：预演核对通过，未点发布",
    };
    log("DONE " + JSON.stringify(result));
    try { await task.finish({ keep: [] }); } catch (_) {}
    return;
  }
  await clickPublish(page);
  const res = await verifyPublished(page, INPUT.title);

  // ⚠️ 列表是懒加载的，刚跳过来可能还没渲染出来，所以 card=null 不算硬失败。
  //    但**必须显式标记 unverified**，交给 publish_*.py 打印警告 ——
  //    EP12 那次就是 card=null 却一句 DONE 带过，实际上作品压根没创建。
  const unverified = !res.card;
  const cardText = res.card ? res.card.text || "" : "";
  const scheduleHit = cardText.match(/(\d{4}[-年]\d{1,2}[-月]\d{1,2}日?\s*\d{1,2}[:：]\d{2})|(\d{1,2}月\d{1,2}日\s*\d{1,2}[:：]\d{2})/u);
  const scheduledLabel = schedule && scheduleHit ? scheduleHit[0] : null;

  log("RESULT " + JSON.stringify(res));
  if (unverified) {
    log("⚠️  列表里没找到这条作品，发布结果未确认（可能是懒加载，也可能真的没发出去）");
    stage("verify_unconfirmed", { title: INPUT.title });
  }

  console.log(
    "DONE " +
      JSON.stringify({
        spaceId: task.spaceId,
        platform: "douyin",
        title: INPUT.title,
        scheduledFor: scheduledFor,
        timezone: schedule ? schedule.timezone : null,
        collection: dy.collection || null,
        hashtags,
        mentions: descInfo.mentions,
        descLen: descInfo.len,
        manageUrl: res.url,
        card: res.card ? res.card.text : null,
        unverified,
        scheduledLabel,
        scheduleSource: scheduledLabel ? "platform" : null,
        collectionApplied,
      })
  );
})().catch(async (err) => {
  console.log("FAILED_AT " + (err && err.message));
  console.log(err && err.stack);
  process.exit(1);
});

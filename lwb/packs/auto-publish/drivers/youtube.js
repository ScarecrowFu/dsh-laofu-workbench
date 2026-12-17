/**
 * YouTube Studio 自动发布（ego-browser Node 脚本）
 *
 * 由 publish_youtube.py 注入 INPUT 后通过 stdin 交给 `ego-browser nodejs` 执行。
 * 直接跑也可以：把 INPUT 换成你自己的对象再管道进去。
 *
 * 设计原则（别改）：
 *  - 只走 UI，不打内部接口；点击用真实鼠标事件 + 运行时算坐标
 *  - 打字带人为延迟，上传后等真实完成信号，不用固定 sleep 顶
 *  - 每一步打印 STAGE，失败打印 FAILED_AT，方便定位和续跑
 */
const INPUT = __INPUT__;

const {
  taskSpace,
  listTaskSpaces,
} = globalThis;

const log = (...a) => console.log(...a);
const stage = (name, extra) =>
  console.log("STAGE " + name + (extra ? " " + JSON.stringify(extra) : ""));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 真人打字：中文走 insertText（逐字），英文走 type 带延迟 */
async function humanType(page, text, { delay = 60 } = {}) {
  for (const ch of text) {
    if (/[\u4e00-\u9fa5（）【】「」，。：；？！、…—·■]/.test(ch)) {
      await page.keyboard.insertText(ch);
    } else {
      await page.keyboard.type(ch);
    }
    await sleep(delay + Math.random() * 40);
  }
}

/**
 * 在元素上做真实鼠标点击。
 * 先滚进视野，再重新测量，点中心点 —— 不要硬编码坐标。
 */
async function humanClick(page, elHandleFn, label, { offsetY = 0 } = {}) {
  const box = await page.evaluate(elHandleFn);
  if (!box) throw new Error("元素未找到: " + label);
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h / 2 + offsetY);
  // 轻微的两段式移动，更像人
  await page.mouse.move(x - 30, y - 20);
  await sleep(80);
  await page.mouse.move(x, y);
  await sleep(120);
  await page.mouse.click(x, y, { label });
  return { x, y };
}

/** 点击一个已经算好的矩形（中心点），同样走两段式移动 */
async function humanClickAt(page, box, label) {
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h / 2);
  await page.mouse.move(x - 25, y - 15);
  await sleep(80);
  await page.mouse.move(x, y);
  await sleep(120);
  await page.mouse.click(x, y, { label });
  return { x, y };
}

/** 把弹窗里的某个区块滚到视野中间。必须用 scrollIntoView：
 *  这些区块是 shadow DOM 子节点，offsetTop 相对的不是 #scrollable-content，算不准。 */
const scrollDialogTo = (selector) => {
  const dlg = [...document.querySelectorAll("tp-yt-paper-dialog")].find((el) =>
    (el.className || "").toString().includes("ytcp-uploads-dialog")
  );
  const el = dlg && dlg.querySelector(selector);
  if (el) el.scrollIntoView({ block: "center" });
  return !!el;
};

/** 取上传弹窗根节点（shadow DOM 里，靠 className 认） */
const DLG_FIND = () => {
  const d = [...document.querySelectorAll("tp-yt-paper-dialog, ytcp-dialog")].find(
    (el) => (el.className || "").toString().includes("ytcp-uploads-dialog")
  );
  if (!d) return null;
  const r = d.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
};

/** 在弹窗内按文本找按钮/元素并返回中心坐标 */
function findInDialog(matchText, { tagList = ["ytcp-button", "button"] } = {}) {
  return (args) => {
    const dlg = [...document.querySelectorAll("tp-yt-paper-dialog, ytcp-dialog")].find(
      (el) => (el.className || "").toString().includes("ytcp-uploads-dialog")
    );
    if (!dlg) return null;
    const nodes = [...dlg.querySelectorAll(args.tagList.join(","))];
    const hit = nodes.find((n) => {
      const t = (n.textContent || "").trim();
      return t === args.text || (n.getAttribute("aria-label") || "") === args.text;
    });
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    if (!r.width) return null;
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
}

/** 等条件成立 */
async function waitUntil(page, fn, { timeout = 60000, interval = 800, desc = "" } = {}) {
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
  return await taskSpace("publish youtube " + INPUT.episode, INPUT.profileId ? { profileId: INPUT.profileId } : {});
}

/** Read-only delayed recheck: look at the channel content page, never the upload form. */
async function verifyManagedYoutube(page, title, options = {}) {
  const contentUrl = INPUT.platforms.youtube.channelUrl.replace(/\/$/, "") + "/content";
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  await page.goto(contentUrl, { timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(({ title, windowFrom, windowTo }) => {
    const norm = (value) => String(value || "").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
    const wanted = norm(title).slice(0, 16);
    const parseDate = (text) => {
      const absolute = String(text || "").match(/(20\d{2})年(\d{1,2})月(\d{1,2})日\s*(?:(\d{1,2}):(\d{2}))?/);
      if (absolute) {
        return new Date(+absolute[1], +absolute[2] - 1, +absolute[3], absolute[4] ? +absolute[4] : 12, absolute[5] ? +absolute[5] : 0).getTime();
      }
      const relative = String(text || "").match(/(\d+)\s*(分钟|小时|天|周)前/);
      if (relative) {
        const unit = { "分钟": 60_000, "小时": 3_600_000, "天": 86_400_000, "周": 7 * 86_400_000 }[relative[2]];
        return Date.now() - (+relative[1] * unit);
      }
      return null;
    };
    const cards = [
      ...document.querySelectorAll("ytcp-video-row"),
      ...document.querySelectorAll("yt-lockup-view-model"),
    ];
    const read = (card) => {
      const txt = card.innerText || "";
      const attrs = [...card.querySelectorAll("[aria-label], [title]")]
        .map((el) => (el.getAttribute("aria-label") || el.getAttribute("title") || "")).join(" ");
      const combined = txt + " " + attrs;
      const a = card.querySelector('a[href*="/video/"][href*="/edit"]');
      const m = a ? a.getAttribute("href").match(/\/video\/([\w-]+)\/edit/) : null;
      const sched = combined.match(/已排定时间\s*([\d年月日]+)/);
      const pv = combined.match(/私享|不公开列出|公开/);
      return {
        draft: /草稿|Draft/.test(txt),
        titleMatch: Boolean(wanted && norm(txt).includes(wanted)),
        videoId: m ? m[1] : null,
        url: m ? "https://youtu.be/" + m[1] : null,
        visibility: sched ? "scheduled" : pv ? ({ "公开": "public", "私享": "private", "不公开列出": "unlisted" }[pv[0]] || null) : null,
        scheduledFor: sched ? sched[1] : null, scheduledLabel: sched ? sched[1] : null,
        publishedAt: parseDate(txt),
        cardText: txt.replace(/\s+/g, " ").slice(0, 240),
      };
    };
    const all = cards.map(read).filter((card) => !card.draft && card.videoId);
    const byTitle = all.filter((card) => card.titleMatch);
    const inWindow = byTitle.filter((card) => card.publishedAt !== null &&
      (windowFrom === null || card.publishedAt >= windowFrom) &&
      (windowTo === null || card.publishedAt <= windowTo));
    let hit = null;
    let matchedBy = null;
    let ambiguous = false;
    if (inWindow.length === 1) { hit = inWindow[0]; matchedBy = "title-window"; }
    else if (inWindow.length > 1) { hit = inWindow[0]; matchedBy = "title-window-ambiguous"; ambiguous = true; }
    else if (byTitle.length) { matchedBy = "title-stale"; }
    return { hit, matchedBy, ambiguous, sameTitleCount: byTitle.length, total: all.length };
  }, { title, windowFrom, windowTo });
  return { contentUrl, ...info };
}


(async () => {
  const task = await pickSpace();
  const page = (await task.pages())[0] || (await task.adopt((await task.tabs())[0].page));
  log(JSON.stringify({ spaceId: task.spaceId, page: page.label }));

  if (INPUT.verifyOnly) {
    try {
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      const info = await verifyManagedYoutube(page, INPUT.title, { window: INPUT.verifyWindow || null });
      const found = info.hit;
      const payload = {
        platform: "youtube",
        title: INPUT.title,
        manageUrl: info.contentUrl,
        card: found && !info.ambiguous ? found.cardText : null,
        ...(found && !info.ambiguous ? {
          workId: found.videoId, videoId: found.videoId, url: found.url,
          visibility: found.visibility, scheduledFor: found.scheduledFor, scheduledLabel: found.scheduledLabel,
        } : {}),
        matchedBy: info.matchedBy,
        cardFresh: info.matchedBy === "title-window",
        ambiguous: info.ambiguous === true,
        sameTitleCount: info.sameTitleCount,
        totalCount: info.total,
        unverified: !found || !found.videoId || info.ambiguous,
        verifyOnly: true,
        note: info.ambiguous ? "YouTube Studio 内容页有多张同标题视频落在本次复核窗口内，不能确认是哪一张。"
          : info.matchedBy === "title-stale" ? "YouTube Studio 内容页有同名视频，但发布时间不在本次复核窗口内；不能当作本次回执。"
          : found ? null : "YouTube Studio 频道内容页没有读到匹配的已发布视频；原回执保持不变。",
      };
      console.log("VERIFY " + JSON.stringify(payload));
    } finally {
      try { await task.finish({ keep: [] }); } catch (_) {}
    }
    return;
  }

  const yt = INPUT.platforms.youtube;
  const coverPath = INPUT.covers["16:9"];
  if (!coverPath) throw new Error("publish.json 里没有 16:9 封面，YouTube 缩略图必须要");

  // ---------- 1. 打开频道 ----------
  stage("open_studio");
  // 先看当前页是不是已经有上传弹窗。goto 会重载页面、把弹窗关掉，
  // 所以续跑时必须「先看再导航」，不能无脑 goto。
  // 注意：不能只认「有标题输入框」——走到公开范围页后那些输入框已经不存在了，
  // 只认它会导致在公开范围页上误判成「没有弹窗」又重新发一条。
  // 也不能用 innerText 里有没有「公开范围」——步骤条上四个标题一直都在。
  // 可靠信号是步骤条 .step 上的 aria-selected。
  const dialogState = await page.evaluate(() => {
    const d = document.querySelector("ytcp-uploads-dialog");
    if (!d) return { open: false };
    const steps = [...d.querySelectorAll("ytcp-stepper .step, .step")];
    const cur = steps.find((s) => s.getAttribute("aria-selected") === "true");
    const label = cur ? (cur.textContent || "").trim() : "";
    const map = { 详细信息: "details", 视频元素: "elements", 初步检查: "checks", 公开范围: "visibility" };
    // 兜底：用区块标记判断（步骤条读不到时）
    let step = map[label];
    if (!step) {
      if (document.querySelector("#datepicker-trigger") || document.querySelector("ytcp-video-metadata-visibility")) step = "visibility";
      else if (document.querySelector("ytcp-social-suggestions-textbox")) step = "details";
      else step = "unknown";
    }
    return { open: true, step, stepLabel: label };
  });
  const dialogOpenBeforeNav = dialogState.open;

  if (!dialogOpenBeforeNav) {
    await page.goto(yt.channelUrl, { timeout: 90000 });
    await page.waitForTimeout(3000);
  } else {
    log("页面已有上传弹窗，跳过重新导航");
  }

  // 登录检查
  // 注意：全新 space 打开时会被重定向到 accounts.google.com 的「选择账号」页，
  // 那种页面 body 里不一定有「登录」二字，只看文字会漏判，必须同时看 URL。
  const loginState = await page.evaluate(() => {
    const t = document.body.innerText;
    const url = location.href;
    const onGoogleAuth = /accounts\.google\.com|youtube\.com\/signin/.test(url);
    const lookLoggedOut =
      /登录|Sign in|正在加载|选择账号|已退出账号/.test(t) &&
      !/信息中心|Channel dashboard|频道信息中心|创建/.test(t);
    return { url, onGoogleAuth, lookLoggedOut };
  });
  if (loginState.onGoogleAuth || loginState.lookLoggedOut) {
    await task.handOff();
    log(
      "NEED_LOGIN 这个 space 没有登录态（当前在 " + loginState.url + "）。\n" +
      "请在弹出的浏览器里登录，然后带 --space " + task.spaceId + " 重跑；\n" +
      "或者复用一个已经登录过的 space（之前发过的那个 --space 号）。"
    );
    return;
  }

  // Studio 是 SPA，新 space 首屏经常还在骨架屏，3 秒不够。
  // 等「创建」按钮真的出现再往下走，否则会误报「元素未找到」。
  // （已有上传弹窗时「创建」按钮被遮住，跳过这个等待）
  if (!dialogOpenBeforeNav) {
  await waitUntil(
    page,
    () => !!document.querySelector('button[aria-label="创建"], button[aria-label="Create"]'),
    { timeout: 60000, interval: 1000, desc: "Studio 创建按钮出现" }
  );
  await page.waitForTimeout(800);
  }

  // ---------- 2. 创建 → 上传视频 ----------
  // 续跑友好：页面上已经有上传弹窗（上次跑到一半）就别再开一个新的，
  // 直接在现有弹窗上接着做后面的步骤。
  if (dialogOpenBeforeNav) {
    stage("resume_existing_upload", { step: dialogState.step });
    log("检测到已有上传弹窗（当前步骤：" + dialogState.step + "），跳过创建/选文件，接着往下走");
    await sleep(1500);
  } else {
  stage("open_create_menu");
  await humanClick(
    page,
    () => {
      const b = document.querySelector('button[aria-label="创建"], button[aria-label="Create"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    "点击创建按钮"
  );
  await page.waitForTimeout(1200);

  stage("click_upload_item");
  // 菜单弹出也要等，别用固定 1.2s 赌它
  await waitUntil(
    page,
    () => [...document.querySelectorAll('[role="menuitem"], ytcp-ve')].some((n) =>
      /上传视频|Upload videos/.test((n.textContent || "").trim())
    ),
    { timeout: 15000, interval: 400, desc: "创建菜单里的「上传视频」出现" }
  );
  await humanClick(
    page,
    () => {
      const items = [...document.querySelectorAll('[role="menuitem"], ytcp-ve')];
      const hit = items.find((n) => /上传视频|Upload videos/.test((n.textContent || "").trim()));
      if (!hit) return null;
      const r = hit.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    },
    "菜单点击上传视频"
  );
  await sleep(2000);

  // ---------- 3. 选择文件 ----------
  stage("choose_file");
  const chooserPromise = page.waitForFileChooser({ timeout: 20000 });
  await humanClick(
    page,
    () => {
      const btns = [...document.querySelectorAll("ytcp-button, button")];
      const hit = btns.find((n) => /^(选择文件|Select files)$/.test((n.textContent || "").trim()));
      if (!hit) return null;
      const r = hit.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    },
    "点击选择文件"
  );
  const chooser = await chooserPromise;
  await chooser.setFiles(INPUT.video);

  // 等详情表单出现
  await waitUntil(
    page,
    () => !!document.querySelector("ytcp-uploads-dialog"),
    { timeout: 60000, desc: "上传弹窗出现" }
  );
  await page.waitForTimeout(5000);
  }

  // ---------- 4. 标题 ----------
  // 续跑走到「视频元素/初步检查/公开范围」时，详细信息那一页早就填好了，
  // 硬去点标题框会找不到元素直接崩，所以按当前步骤跳过。
  const skipDetails = dialogOpenBeforeNav && dialogState.step !== "details";

  if (skipDetails) {
    stage("fill_title", { skipped: true, reason: "续跑，当前在 " + dialogState.step + " 步骤" });
    stage("fill_description", { skipped: true });
  } else {
  stage("fill_title");
  // 标题框：第一个 social-suggestions-textbox 的 #textbox
  const titleBox = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll("ytcp-social-suggestions-textbox")];
    const b = boxes[0];
    if (!b) return null;
    const t = b.querySelector("#textbox");
    const r = (t || b).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!titleBox) throw new Error("找不到标题输入框");
  await page.mouse.click(Math.round(titleBox.x + 60), Math.round(titleBox.y + titleBox.h / 2), {
    label: "点击标题框",
  });
  await sleep(400);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await sleep(300);
  await humanType(page, INPUT.title, { delay: 55 });
  await sleep(500);

  // ---------- 5. 简介 ----------
  stage("fill_description");
  const descBox = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll("ytcp-social-suggestions-textbox")];
    const b = boxes[1];
    if (!b) return null;
    const t = b.querySelector("#textbox");
    const r = (t || b).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!descBox) throw new Error("找不到简介输入框");
  await page.mouse.click(Math.round(descBox.x + 60), Math.round(descBox.y + 20), {
    label: "点击简介框",
  });
  await sleep(600);
  // 长文本用粘贴，但要保留换行；粘贴比逐字打更接近人复制文案的行为
  await page.keyboard.paste(INPUT.description);
  await sleep(1200);

  // 校验标题/简介真的进去了
  const filled = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll("ytcp-social-suggestions-textbox")];
    return boxes.map((b) => ((b.querySelector("#textbox") || {}).textContent || "").trim());
  });
  if (!filled[0] || filled[0].length < 4) throw new Error("标题没写进去");
  log(JSON.stringify({ titleLen: filled[0].length, descLen: filled[1].length }));
  }  // end skipDetails

  // ---------- 6. 播放列表 ----------
  // 注意：没指定 playlist 时必须出声。早先这里是静默 if，结果 EP10 漏传 --playlist，
  // 整段被跳过、日志里一个 STAGE 都没有，事后完全看不出视频没进任何播放列表。
  if (!yt.playlist) {
    log("");
    log("⚠️  WARN 没有指定播放列表，本条视频不会加入任何播放列表。");
    log("    要加的话：prepare.py ... --playlist \"大模型测评\"（名称需与 Studio 里完全一致）");
    log("    或在 publish.json 里补 platforms.youtube.playlist 后重跑（已发布的可去详情页补勾，不影响排期）。");
    log("");
    stage("skip_playlist", { reason: "playlist_not_provided" });
  }
  if (yt.playlist) {
    stage("select_playlist", { playlist: yt.playlist });
    await page.evaluate(scrollDialogTo, "ytcp-video-metadata-playlists");
    await page.waitForTimeout(900);

    await humanClick(
      page,
      () => {
        const dlg = [...document.querySelectorAll("tp-yt-paper-dialog")].find((el) =>
          (el.className || "").toString().includes("ytcp-uploads-dialog")
        );
        const t = dlg && dlg.querySelector("ytcp-dropdown-trigger");
        if (!t) return null;
        const r = t.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      },
      "展开播放列表下拉"
    );
    await page.waitForTimeout(1800);

    // 下拉展开后要滚到目标项（列表可能比屏幕长）
    await page.evaluate((name) => {
      const rows = [...document.querySelectorAll("ytcp-ve, tp-yt-paper-item")];
      const hit = rows.find((n) => (n.textContent || "").trim() === name);
      if (hit) hit.scrollIntoView({ block: "center" });
    }, yt.playlist);
    await page.waitForTimeout(700);

    // 在下拉里勾选目标播放列表
    const picked = await page.evaluate((name) => {
      const rows = [...document.querySelectorAll("ytcp-ve, tp-yt-paper-item")];
      const hit = rows.find((n) => (n.textContent || "").trim() === name);
      if (!hit) return null;
      const r = hit.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    }, yt.playlist);

    if (!picked) {
      log("WARN 没找到播放列表「" + yt.playlist + "」，跳过。可选值请到频道播放列表页确认。");
    } else {
      await page.mouse.click(Math.round(picked.x + 24), Math.round(picked.y + picked.h / 2), {
        label: "勾选播放列表",
      });
      await page.waitForTimeout(1200);
    }
    // 点弹窗标题这一行关下拉（别点遮罩，会把整个上传弹窗关掉；也别按 Esc）
    await humanClick(
      page,
      () => {
        const dlg = [...document.querySelectorAll("tp-yt-paper-dialog")].find((el) =>
          (el.className || "").toString().includes("ytcp-uploads-dialog")
        );
        if (!dlg) return null;
        // 弹窗顶部标题行（文件名）是安全区，点它只会收起下拉
        const d = dlg.getBoundingClientRect();
        return { x: d.x + 40, y: d.y + 18, w: 200, h: 12 };
      },
      "点击标题行关闭下拉"
    );
    await page.waitForTimeout(900);
  }

  // ---------- 7. 封面 ----------
  stage("upload_cover", skipDetails ? { skipped: true } : {});
  if (skipDetails) {
    log("续跑：封面/儿童内容在详细信息页，跳过");
  } else {
  await page.evaluate(scrollDialogTo, "ytcp-thumbnail-editor");
  await page.waitForTimeout(1000);

  // 缩略图上传：优先走真实的文件选择框（点 #select-button 触发）。
  // 直接 setInputFiles 那个隐藏 input 不可靠，YouTube 会忽略它。
  let coverSet = false;
  try {
    const coverChooser = page.waitForFileChooser({ timeout: 15000 });
    await humanClick(
      page,
      () => {
        const dlg = [...document.querySelectorAll("tp-yt-paper-dialog")].find((el) =>
          (el.className || "").toString().includes("ytcp-uploads-dialog")
        );
        const btn = dlg && dlg.querySelector("ytcp-thumbnail-editor #select-button");
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      },
      "点击上传封面"
    );
    const handle = await coverChooser;
    await handle.setFiles(coverPath);
    coverSet = true;
  } catch (e) {
    log("WARN 文件选择框没弹出，回退到隐藏 input: " + e.message);
  }
  if (!coverSet) {
    await page.setInputFiles(
      'ytcp-thumbnail-uploader input[type=file][accept*="image"]',
      [coverPath]
    );
  }
  // 等封面真正上传完成（「正在上传…」消失），别用固定等待
  await waitUntil(
    page,
    () => {
      const th = document.querySelector("ytcp-thumbnail-uploader");
      if (!th) return false;
      return !/正在上传|Uploading/.test(th.innerText || "");
    },
    { timeout: 120000, interval: 1500, desc: "封面上传完成" }
  );
  await page.waitForTimeout(1500);

  // 判定封面是否生效：上传前自动截图的 src 是 i*.ytimg.com 的视频帧；
  // 上传自定义封面后会变成 blob:/data: 开头。
  const coverOk = await page.evaluate(() => {
    const th = document.querySelector("ytcp-thumbnail-uploader");
    if (!th) return false;
    const imgs = [...th.querySelectorAll("img")].filter(
      (i) => i.getBoundingClientRect().width > 20
    );
    return imgs.some((i) => /^(blob:|data:)/.test(i.getAttribute("src") || ""));
  });
  log(JSON.stringify({ coverUploaded: coverOk }));
  if (!coverOk) throw new Error("封面没上传成功，检查 16:9 封面文件是否有效");

  // ---------- 8. 非儿童内容 ----------
  stage("set_not_for_kids");
  await page.evaluate(() => {
    const radios = [...document.querySelectorAll("tp-yt-paper-radio-button, [role=radio]")];
    const hit = radios.find((n) => /不，内容不是面向儿童的|No, it's not made for kids/.test(n.textContent || ""));
    if (hit) hit.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(900);
  // 找到「不，内容不是面向儿童的」radio
  const kidsBox = await page.evaluate(() => {
    const radios = [...document.querySelectorAll("tp-yt-paper-radio-button, [role=radio]")];
    const hit = radios.find((n) => /不，内容不是面向儿童的|No, it's not made for kids/.test(n.textContent || ""));
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  });
  if (kidsBox) {
    await page.mouse.click(Math.round(kidsBox.x + 14), Math.round(kidsBox.y + kidsBox.h / 2), {
      label: "选择非儿童内容",
    });
    await page.waitForTimeout(800);
  } else {
    log("WARN 没找到儿童内容选项，可能已是默认值");
  }
  }  // end skipDetails（封面 + 儿童内容属于详细信息页）

  // ---------- 9. 等上传完成 ----------
  const needWaitUpload = !dialogOpenBeforeNav || dialogState.step === "details";
  stage("wait_upload_done", needWaitUpload ? {} : { skipped: true });
  if (needWaitUpload) {
  // 完成信号有几个阶段，别只认「检查完毕」：
  //   1) 传输中  → 「正在上传，已完成 99%」
  //   2) 传输完  → 「上传完毕 … 即将开始处理」
  //   3) 处理中  → 「视频处理所花的时间比预期要长。请稍候。」（这条会赖着不走）
  //   4) 处理完  → 「检查完毕。未发现任何问题」，且「继续」按钮可点
  // 第 3 条是个陷阱：视频其实能播了（时长能读出来）、「继续」也能点了，
  // 但文案一直挂着。所以判定以「继续可点」为主，「检查完毕」为辅。
  await waitUntil(
    page,
    () => {
      const t = document.body.innerText;
      if (/检查完毕|Checks complete/.test(t)) return true;
      const bar = document.querySelector(".progress-label, #progress-label");
      const bt = bar ? bar.textContent || "" : "";
      // 真在传输：不能算完
      if (/正在上传|Uploading/.test(bt) && /\d+%/.test(bt)) return false;
      // 明确还没开始处理的
      if (/即将开始处理|Processing will begin/.test(bt)) return false;
      // 没有进度条、且有可点的「继续」→ 说明处理完了
      if (!bar || !bt.trim()) {
        const next = [...document.querySelectorAll("ytcp-button")].filter((b) =>
          /^(继续|Next)$/.test((b.textContent || "").trim())
        );
        const nb = next[next.length - 1];
        if (nb && nb.getAttribute("aria-disabled") !== "true") return true;
      }
      // 「比预期要长」这种残留文案：只要视频时长读得出来且继续可点，就认完成
      if (/处理所花的时间比预期/.test(bt)) {
        const next = [...document.querySelectorAll("ytcp-button")].filter((b) =>
          /^(继续|Next)$/.test((b.textContent || "").trim())
        );
        const nb = next[next.length - 1];
        const playable = /\d+:\d+\s*\/\s*\d+:\d+/.test(t);
        if (playable && nb && nb.getAttribute("aria-disabled") !== "true") return true;
      }
      return /上传完毕|处理完毕|Upload complete/.test(bt);
    },
    { timeout: 1800000, interval: 3000, desc: "视频上传+处理完成" }
  );
  log("上传完成");
  }

  // ---------- 10. 继续 → 视频元素 ----------
  // 续跑时按当前步骤决定还要点几次「继续」：
  //   details   → 元素 → 检查 → 公开范围（但从这里出发，公开范围前那一次由下方 stillOnNext 兜底）
  //   elements  → 检查 → 公开范围
  //   checks    → 公开范围
  //   visibility→ 0 次
  const stepOrder = { details: 2, elements: 1, checks: 0, visibility: 0 };
  const nextClicks = dialogOpenBeforeNav ? (stepOrder[dialogState.step] ?? 2) : 2;

  for (let i = 0; i < nextClicks; i++) {
    stage("next_step_" + (i + 1) + "_of_" + nextClicks);
    await humanClick(
      page,
      () => {
        const btns = [...document.querySelectorAll("ytcp-button")].filter(
          (b) => /^(继续|Next)$/.test((b.textContent || "").trim())
        );
        const b = btns[btns.length - 1];
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      },
      "点击继续"
    );
    await page.waitForTimeout(2500);
  }

  // ---------- 11. 公开范围 ----------
  // schedule 有值 = 定时发布（帮视频排期），此时不要去点「公开/私享」radio，
  // 只展开「安排时间」面板填日期+时间，底部按钮会自动变成「预定」。
  const schedule = yt.schedule && yt.schedule.at ? yt.schedule : null;
  stage("set_visibility", {
    visibility: yt.visibility,
    schedule: schedule ? schedule.at : null,
    timezone: schedule ? schedule.timezone : null,
  });
  // 已经在公开范围页就不需要再点一次「继续」。
  // 判断依据看底部主按钮：到公开范围页后它就不再是「继续」，而是「保存/发布/预定」。
  const stillOnNext = await page.evaluate(() => {
    const btns = [...document.querySelectorAll("ytcp-button")].filter(
      (b) => b.getBoundingClientRect().width > 0
    );
    const primary = btns[btns.length - 1];
    return primary ? /^(继续|Next)$/.test((primary.textContent || "").trim()) : false;
  });
  if (stillOnNext) {
  await humanClick(
    page,
    () => {
      const btns = [...document.querySelectorAll("ytcp-button")].filter(
        (b) => /^(继续|Next)$/.test((b.textContent || "").trim())
      );
      const b = btns[btns.length - 1];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    },
    "点击继续到公开范围"
  );
  await page.waitForTimeout(2500);
  }

  // ---------- 11-a. 定时发布分支 ----------
  // Last read-only account check after all form writes and before either
  // the scheduled or immediate publish button is touched.
  if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
  if (schedule) {
    stage("schedule_open_panel");
    // 「安排时间」默认是折叠的手风琴。判断依据：展开后才会出现 #datepicker-trigger。
    let opened = await page.evaluate(() => !!document.querySelector("#datepicker-trigger"));
    if (!opened) {
      await humanClick(
        page,
        () => {
          const dlg = [...document.querySelectorAll("tp-yt-paper-dialog, ytcp-dialog")].find((el) =>
            (el.className || "").toString().includes("ytcp-uploads-dialog")
          );
          const scope = dlg || document;
          // 只认叶子节点里文字恰好是「安排时间」的那个，再点它的可点击行
          const leaf = [...scope.querySelectorAll("*")].find(
            (n) => n.children.length === 0 && (n.textContent || "").trim() === "安排时间"
          );
          if (!leaf) return null;
          const row = leaf.closest("ytcp-video-metadata-visibility, ytcp-video-visibility-select") || leaf.parentElement;
          const r = (row || leaf).getBoundingClientRect();
          return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
        },
        "展开安排时间"
      );
      await sleep(1500);
      opened = await page.evaluate(() => !!document.querySelector("#datepicker-trigger"));
      if (!opened) throw new Error("展开「安排时间」面板失败");
    }

    // 时区必须是配置的那个。YouTube 默认跟浏览器本地时区，
    // 本机是 +0800 才对；不是就直接报错，绝不猜着发。
    const tzInfo = await page.evaluate(() => {
      const picker = document.querySelector("ytcp-datetime-picker");
      if (!picker) return null;
      const tip = picker.querySelector("ytcp-paper-tooltip, ytcp-icon-tooltip");
      return { text: tip ? (tip.textContent || "").trim() : "" };
    });
    const wantOffset = (schedule.utcOffset || "+0800").replace(":", "").replace("+", "+").trim();
    const tzOk = tzInfo && tzInfo.text.includes(wantOffset);
    log(JSON.stringify({ tz: tzInfo && tzInfo.text, want: wantOffset, tzOk }));
    if (!tzOk) {
      throw new Error(
        "Studio 时区不是 " + wantOffset + "（实际：" + ((tzInfo && tzInfo.text) || "未知") +
        "）。请先把浏览器/系统时区调到目标时区，或手动在「时区」里改，再重跑。"
      );
    }

    // 日期：点 #datepicker-trigger 展开月历，再点具体某天
    stage("schedule_pick_date", { date: schedule.date });
    await humanClick(
      page,
      () => {
        const t = document.querySelector("#datepicker-trigger");
        if (!t) return null;
        const r = t.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      },
      "展开日期选择"
    );
    await sleep(1800);

    const [yy, mm, dd] = schedule.date.split("-").map((n) => parseInt(n, 10));
    const monthLabel = `${yy}年${mm}月`;

    // 月历是 ytcp-scrollable-calendar 里连续渲染的月份，目标月份可能不在首屏，
    // 先找，找不到就往上滚再找（不能假设顺序固定）。
    const findDay = (args) => {
      const cal = document.querySelector("ytcp-scrollable-calendar");
      if (!cal) return null;
      const months = [...cal.querySelectorAll(".calendar-month")].filter((m) => {
        const l = m.querySelector(".calendar-month-label");
        return l && l.textContent.trim().startsWith(args.monthLabel);
      });
      if (!months.length) return { monthMissing: true };
      for (const m of months) {
        const cells = [...m.querySelectorAll(".calendar-day")].filter(
          (d) => !/invisible/.test(d.className || "") && d.textContent.trim() === String(args.day)
        );
        if (!cells.length) continue;
        const d = cells[0];
        d.scrollIntoView({ block: "center" });
        const r = d.getBoundingClientRect();
        if (!r.width) continue;
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }
      return { dayMissing: true };
    };

    let dayBox = await page.evaluate(findDay, { monthLabel, day: dd });
    for (let i = 0; i < 12 && dayBox && (dayBox.monthMissing || dayBox.dayMissing); i++) {
      await page.evaluate(() => {
        const cal = document.querySelector("ytcp-scrollable-calendar");
        if (cal) {
          const sc = cal.querySelector("#scroller, .scroller") || cal;
          sc.scrollTop = sc.scrollTop + 300;
        }
      });
      await sleep(700);
      dayBox = await page.evaluate(findDay, { monthLabel, day: dd });
    }
    if (!dayBox || dayBox.monthMissing || dayBox.dayMissing) {
      throw new Error("日历里找不到 " + monthLabel + dd + " 日，请确认日期在未来 3 个月内");
    }
    await humanClickAt(page, dayBox, "选择日期 " + schedule.date);
    await sleep(1200);

    // 时间：paper-input，先全选再逐字打，打完必须点空白让它失焦提交
    stage("schedule_pick_time", { time: schedule.time });
    const timeBox = await page.evaluate(() => {
      const t = document.querySelector("#time-of-day-container tp-yt-paper-input#textbox");
      if (!t) return null;
      const r = t.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    });
    if (!timeBox) throw new Error("找不到「安排设为公开视频的时间」时间输入框");
    await humanClickAt(page, timeBox, "点击时间输入框");
    await sleep(500);
    await page.keyboard.press("ControlOrMeta+a");
    await sleep(250);
    await page.keyboard.type(schedule.time, { delay: 110 });
    await sleep(900);

    // 打字会弹出时间建议列表，盖住输入框。点弹窗标题行（安全区）让它收起并失焦。
    await humanClick(
      page,
      () => {
        const dlg = [...document.querySelectorAll("tp-yt-paper-dialog, ytcp-dialog")].find((el) =>
          (el.className || "").toString().includes("ytcp-uploads-dialog")
        );
        if (!dlg) return null;
        const d = dlg.getBoundingClientRect();
        return { x: d.x + 40, y: d.y + 18, w: 200, h: 12 };
      },
      "点击标题行收起时间建议"
    );
    await sleep(1200);

    // 复核：日期文案 + 时间值 + 底部按钮必须是「预定」
    const schedState = await page.evaluate(() => {
      const trig = document.querySelector("#datepicker-trigger");
      const t = document.querySelector("#time-of-day-container tp-yt-paper-input#textbox");
      const btns = [...document.querySelectorAll("ytcp-button")].filter((b) => b.getBoundingClientRect().width > 0);
      return {
        date: trig ? (trig.textContent || "").replace(/\s+/g, " ").trim() : null,
        time: t ? t.value : null,
        primary: btns.length ? (btns[btns.length - 1].textContent || "").trim() : null,
        bodyErr: (document.body.innerText.match(/请选择一个未来[^\n]{0,20}|日期无效[^\n]{0,20}/g) || []).slice(0, 2),
      };
    });
    log("SCHED_STATE " + JSON.stringify(schedState));

    const dateOk = schedState.date && schedState.date.includes(`${yy}年${mm}月${dd}日`);
    if (!dateOk) throw new Error("日期没设上，当前是：" + schedState.date);
    // 时间允许被格式化（20:00 / 20:0 / 20 时 00 分），只做宽松校验
    const timeOk = schedState.time && schedState.time.replace(/[^0-9]/g, "").slice(0, 4) === schedule.time.replace(/[^0-9]/g, "");
    if (!timeOk) throw new Error("时间没设上，当前是：" + schedState.time);
    if (!/预定|Schedule/.test(schedState.primary || "")) {
      throw new Error("底部按钮还不是「预定」，当前是：" + schedState.primary + "（公开范围选项可能被误改）");
    }

    // 定时发布不点「公开」radio，直接预定
    stage("schedule_confirm");
    await humanClick(
      page,
      () => {
        const btns = [...document.querySelectorAll("ytcp-button")].filter(
          (b) => /^(预定|Schedule)$/.test((b.textContent || "").trim())
        );
        const b = btns[btns.length - 1];
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      },
      "点击预定"
    );
    await page.waitForTimeout(6000);
  }

  // ---------- 11-b. 立即发布：选公开范围 ----------
  if (!schedule) {
  const visMap = { public: /^公开$/, unlisted: /^不公开列出$/, private: /^私享$/ };
  const visBox = await page.evaluate((pattern) => {
    const re = new RegExp(pattern);
    const radios = [...document.querySelectorAll("tp-yt-paper-radio-button, [role=radio]")];
    const hit = radios.find((n) => re.test((n.textContent || "").trim()));
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  }, visMap[yt.visibility].source);
  if (!visBox) throw new Error("找不到公开范围选项: " + yt.visibility);
  await page.mouse.click(Math.round(visBox.x + 14), Math.round(visBox.y + visBox.h / 2), {
    label: "选择" + yt.visibility
  });
  await page.waitForTimeout(1800);

  // ---------- 12. 发布 ----------
  stage("publish");
  await humanClick(
    page,
    () => {
      const btns = [...document.querySelectorAll("ytcp-button")].filter(
        (b) => /^(发布|Publish|保存|Save)$/.test((b.textContent || "").trim())
      );
      const b = btns[btns.length - 1];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
    },
    "点击发布"
  );
  await page.waitForTimeout(6000);
  }

  // ---------- 13. 读结果 ----------
  stage("read_result");
  // 成功弹窗有时几秒后自动关掉，所以两条路都试：
  // 立即发布弹「视频发布时间」，定时发布弹「已安排好视频发布时间」，两种都读
  let result = await page.evaluate(() => {
    const dlgs = [...document.querySelectorAll("tp-yt-paper-dialog, ytcp-dialog")].filter(
      (el) => el.getBoundingClientRect().width > 100
    );
    const share = dlgs.find((d) =>
      /视频发布时间|Video published|分享链接|已安排好视频发布时间|Video scheduled/.test(d.innerText || "")
    );
    const text = share ? share.innerText : "";
    const m = text.match(/https:\/\/youtu\.be\/([\w-]+)/);
    const dateM = text.match(/发布于\s*([\d年月日]+)/);
    const schedM = text.match(/将于\s*([\d年月日]+\s*[\d:：]+)\s*设为公开/);
    return {
      published: !!share,
      scheduled: !!schedM,
      scheduledFor: schedM ? schedM[1] : null,
      videoId: m ? m[1] : null,
      url: m ? m[0] : null,
      publishedAt: dateM ? dateM[1] : null,
      snippet: text.slice(0, 200),
    };
  });

  if (!result.videoId) {
    stage("read_result_from_content_page");
    await page.goto(
      INPUT.platforms.youtube.channelUrl.replace(/\/$/, "") + "/content",
      { timeout: 60000 }
    );
    await page.waitForTimeout(6000);
    const found = await page.evaluate((title) => {
      // 内容页有两种皮肤：老版表格 ytcp-video-row，新版网格 yt-lockup-view-model
      const cards = [
        ...document.querySelectorAll("ytcp-video-row"),
        ...document.querySelectorAll("yt-lockup-view-model"),
      ];
      for (const card of cards) {
        const txt = card.innerText || "";
        if (/草稿|Draft/.test(txt)) continue;
        if (!txt.includes(title.slice(0, 12))) continue;
        const a = card.querySelector('a[href*="/video/"][href*="/edit"]');
        if (!a) continue;
        const m = a.getAttribute("href").match(/\/video\/([\w-]+)\/edit/);
        if (!m) continue;
        // 定时发布的卡片显示「已排定时间 2026年12月9日」，立即发布的显示「公开/私享/不公开列出」
        const sched = txt.match(/已排定时间\s*([\d年月日]+)/);
        const pv = txt.match(/私享|不公开列出|公开/);
        return {
          published: true,
          scheduled: !!sched,
          scheduledFor: sched ? sched[1] : null,
          videoId: m[1],
          url: "https://youtu.be/" + m[1],
          visibility: sched ? "scheduled" : pv ? pv[0] : null,
        };
      }
      return null;
    }, INPUT.title);
    if (found) result = { ...result, ...found };
  }

  log("RESULT " + JSON.stringify(result));

  if (!result.videoId) {
    throw new Error("没能确认发布结果，请到 Studio 内容页人工核对");
  }

  const scheduledLabel = schedule ? (result.scheduledFor || null) : null;
  console.log("DONE " + JSON.stringify({
    spaceId: task.spaceId,
    videoId: result.videoId,
    url: result.url,
    title: INPUT.title,
    visibility: schedule ? "scheduled" : yt.visibility,
    scheduledFor: result.scheduledFor || (schedule ? `${schedule.date} ${schedule.time}` : null),
    scheduledLabel,
    scheduleSource: scheduledLabel ? "platform" : null,
    timezone: schedule ? schedule.timezone : null,
  }));
})().catch(async (err) => {
  console.log("FAILED_AT " + (err && err.message));
  console.log(err && err.stack);
  process.exit(1);
});

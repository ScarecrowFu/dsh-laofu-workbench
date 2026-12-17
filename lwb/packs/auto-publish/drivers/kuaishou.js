// 快手创作平台（cp.kuaishou.com）视频作品发布驱动脚本。
//
// 由 publish_kuaishou.py 把 publish.json 注入到 __INPUT__ 后交给 ego-browser 跑。
// 不要直接执行这个文件。
//
// 设计原则（和 dy_publish.js / bili_publish.js / wechat_publish.js / xhs_publish.js 一致）：
//   - 不用内部 API，全部走 UI，轨迹要像人
//   - 每个动作前 mouse.move 两段式，随机延迟
//   - 长文本用 paste，短文本逐字 insertText
//   - 每个关键步骤都要有「可见的成功信号」再往下走，不靠死 sleep
//
// 关键 DOM（2026-12 实测，2560×940 视口，.el-main 是滚动容器）：
//   入口         左侧栏「发布作品」@ (52,98) → /article/publish/video
//   上传         第一屏「拖拽视频到此或点击上传」；
//                  真 input 是 input[type=file][accept*="video"]（0×0），
//                  setInputFiles 直接可注入（React 受控但此处有效）
//   上传中       全页文案「上传中 N%」+「重新上传」按钮；
//                  ⚠️ 判定完成要看这两个都消失，别看元素在不在
//   描述         ._description_17g9x_24（contenteditable，不是 textarea）
//                  ⚠️ 快手没有独立标题框，标题要写进描述第一行
//   封面缩略图    ._default-cover_ps02t_86._big_ps02t_95（174×132）
//                  点它开 .ant-modal（1000×681 @ 780,130）
//                  左侧「裁剪比例」：._ratio-item_1i0wh_157 × 5（各 80×87）
//                    原始比例 / 4:3推荐 / 3:4推荐 / 1:1 / 9:16，默认「原始比例」
//                  顶部 tab「封面截取 / 上传封面」
//                  上传区 .ant-modal input[type=file]（0×0，可 setInputFiles）
//                  按钮「确认」@ modal 内，点完缩略图变 blob: 图
//                  判定成功：img[src^=blob:] 且 naturalWidth/naturalHeight ≈ 0.75
//   合集         .ant-select，innerText 含「选择要加入到的合集」（539×36）
//                  ⚠️ Ant Design Select，坐标点无效，必须 page.click(带标记的元素)
//                  选项 .ant-select-item，文本「Agent实战&AI编程 包含17个作品」
//   作者声明     .ant-select「为作品添加补充说明」（539×36），可选
//   下一步       底部「下一步」（1046,994）→ 进入发布设置
//   定时         .ant-radio-wrapper 文本「定时发布」（103×22）
//                  日期 input[placeholder="选择日期时间"]
//                  弹层 .ant-picker-dropdown：日历 + 双列时间滚轮
//                    .ant-picker-time-panel-column × 2（56×226，每列 60/24 个 li，行高 28）
//                  「确定」按钮 .ant-btn-primary
//   发布         DIV._button-primary_3a3lq_60（96×36），不是 <button>
//   成功判定     跳转 /article/manage/video?status=2&from=publish +
//                  作品数 +1 + 卡片出现本条标题
//                  ⚠️ 真正的失败信号只在 toast：「内容发布失败: 话题标签数量超过上限：4」
//                      HTTP 照样 200，不读 toast 会误判成功
//
// 踩过的坑写在 references/kuaishou.md，改脚本前先看那篇。

// ⚠️ 不要在顶层 `const fs = require("fs")`：
//    ego-browser 用 ESM 加载这个脚本（顶层有 await），
//    顶层同时出现 require 和 top-level await 会报
//    「Cannot determine intended module format」。
let _fs = null;
function nodeFs() {
  if (!_fs) _fs = require("fs");
  return _fs;
}

const INPUT = __INPUT__;

const KS = {
  home: "https://cp.kuaishou.com/profile",
  publish: "https://cp.kuaishou.com/article/publish/video",
  manage: "https://cp.kuaishou.com/article/manage/video",
  managePending: "https://cp.kuaishou.com/article/manage/video?status=2",
};

const ks = (INPUT.platforms || {}).kuaishou || {};
const SCHEDULE = ks.schedule || null;
const NO_SUBMIT = !!INPUT.noSubmit;
// 快手话题上限实测是 4 个（超了报「话题标签数量超过上限：4」，但 HTTP 返回 200）
const TAGS = (ks.hashtags || INPUT.hashtags || []).slice(0, 4);

const COLLECTION_RAW = ks.collection || null;
const COLLECTION = COLLECTION_RAW
  ? (typeof COLLECTION_RAW === "string" ? COLLECTION_RAW : COLLECTION_RAW.name)
  : null;
const COLLECTION_REQUIRED = COLLECTION_RAW
  ? !(typeof COLLECTION_RAW === "object" && COLLECTION_RAW.required === false)
  : false;

// 快手封面用 3:4（个人主页 / 发现页竖版卡片）
const COVER = (INPUT.covers || {})["3:4"] || ks.cover || null;
const VIDEO = INPUT.video;
const TITLE = INPUT.title || "";
const DESC = INPUT.description || "";

// 快手「作者声明」可选，publish.json 里给 platforms.kuaishou.declaration 才填
const DECLARATION = ks.declaration || null;

const log = (...a) => console.log(...a);

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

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

/** 点一个「Node 侧已经算好的矩形」{x,y,w,h} */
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

/**
 * 把滚动容器拉回顶部。
 *
 * ⚠️ 快手发布页的滚动容器是 `.el-main`（Element UI 的 main 区），
 *    不是 window、不是 .main-content（那个 overflowY 是 visible，scrollTop 恒为 0）。
 *    滚到底部后描述框会跑到 y=-444，按坐标点会落到空处、而且不报错。
 */
async function scrollMain(page, where = "top") {
  await page.evaluate((w) => {
    const el = document.querySelector(".el-main");
    if (el) el.scrollTop = w === "top" ? 0 : el.scrollHeight;
  }, where);
  await page.waitForTimeout(ri(500, 850));
}

/** 弹出提示里有没有失败字样（快手失败只出现在 toast，HTTP 200） */
async function readToasts(page) {
  return page.evaluate(() => {
    const nodes = [
      ...document.querySelectorAll(
        "[class*='message'], [class*='toast'], [class*='notification'], [class*='Message']"
      ),
    ];
    return nodes
      .map((e) => (e.innerText || "").trim())
      .filter((t) => t && t.length < 200)
      .slice(0, 8);
  });
}

/**
 * 关掉页面自己弹出的「出错了 / 确认」拦截框。
 *
 * ⚠️ 2026-12-10 实测（EP10，487MB）：视频上传成功后页面上会弹一个
 *    `ant-modal-confirm`「出错了 / Failed to fetch / 确定」。它**不是致命错误**
 *    （视频、封面缩略图都正常），但它是一个全屏 `.ant-modal-wrap` 遮罩，
 *    把整页点击全部吞掉 —— 表现是 set_description 里 paste 写入 0 字，
 *    读回 innerText 是空串，报「描述写入不完整：期望 59 字，实际 0 字」，
 *    **看起来像描述框坏了，实际是弹窗挡着**。
 *    判别方法：`document.activeElement` 变成 `ant-modal-wrap` 而不是描述框。
 *    所以每个阶段开头都先扫一遍这种框，看到就点「确定」关掉。
 */
async function dismissBlockers(page) {
  const clicked = await page.evaluate(() => {
    const wraps = [...document.querySelectorAll(".ant-modal-wrap")].filter((w) => {
      const cs = getComputedStyle(w);
      return cs.display !== "none" && cs.visibility !== "hidden" && w.getBoundingClientRect().width > 100;
    });
    if (!wraps.length) return null;
    const txt = wraps.map((w) => (w.innerText || "").trim()).join(" | ");
    // 只处理「出错了/失败」这类可安全确认的提示框，别乱关业务弹窗
    if (!/出错了|失败|Failed to fetch|网络/.test(txt)) return null;
    const btn = [...document.querySelectorAll(".ant-modal-confirm-btns button")]
      .find((b) => /确\s*定|知道了|好/.test(b.innerText || ""));
    if (!btn) return { text: txt.slice(0, 80), closed: false };
    const r = btn.getBoundingClientRect();
    return {
      text: txt.slice(0, 80),
      closed: true,
      pos: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) },
    };
  });
  if (!clicked) return false;
  if (!clicked.closed) {
    log(`  ⚠️ 有拦截弹窗但找不到关闭按钮：${clicked.text}`);
    return false;
  }
  log(`  已关闭拦截弹窗「${clicked.text}」`);
  await humanClick(page, clicked.pos.x, clicked.pos.y, "关闭拦截弹窗");
  await page.waitForTimeout(ri(700, 1100));
  return true;
}

/* ------------------------------------------------------------------ *
 * 1. 打开发布页
 * ------------------------------------------------------------------ */

async function openPublishPage(task, page) {
  log("STAGE open_publish_page");
  await page.goto(KS.publish, { timeout: 60000 });

  // 上传首屏的标志：有 file input 且文案里有「拖拽视频到此」
  await waitFor(page, "发布页上传区出现", () => {
    const inp = document.querySelector('input[type="file"]');
    const txt = document.body.innerText || "";
    return !!inp && /拖拽视频到此|点击上传/.test(txt);
  }, { timeout: 40000, interval: 600 });

  // ⚠️ 新手引导浮层 react-joyride 会盖住整页（z-index 100，pointer-events: auto），
  //    不关掉的话后面每一步点击都会被吞。
  const closed = await page.evaluate(() => {
    const skip = document.querySelector("[data-action=skip]")
      || document.querySelector("._close_d7f44_29");
    if (!skip) return false;
    skip.click();
    return true;
  });
  if (closed) {
    log("  已关闭新手引导浮层");
    await page.waitForTimeout(ri(600, 1000));
  }

  // 兜底：万一还有 overlay，直接移除
  await page.evaluate(() => {
    const ov = document.querySelector(".react-joyride__overlay");
    if (ov) ov.remove();
    const sp = document.querySelector(".react-joyride__spotlight");
    if (sp) sp.remove();
  });
}

/* ------------------------------------------------------------------ *
 * 2. 上传视频
 * ------------------------------------------------------------------ */

async function uploadVideo(page) {
  log("STAGE upload_video");
  const sizeMB = (() => {
    try {
      return Math.round(nodeFs().statSync(VIDEO).size / 1048576);
    } catch (e) {
      return null;
    }
  })();
  log(`  文件 ${VIDEO.split("/").pop()}${sizeMB ? `（${sizeMB}MB）` : ""}`);

  await page.setInputFiles('input[type="file"][accept*="video"]', [VIDEO]);

  // 表单出现的信号：描述框 + 封面缩略图
  await waitFor(page, "发布表单出现", () => {
    return !!document.querySelector('[class*="_description_"]');
  }, { timeout: 90000, interval: 800 });

  // ⚠️⚠️ 判定「上传完成」的两个反直觉点（2026-12-09 实测踩到，卡了 40 分钟）：
  //
  //   1. 「重新上传」不是忙碌态，是**上传成功后才出现的按钮**（换一个视频）。
  //      把它算进 busy 会让循环永远不退出 —— 上传 30 秒就到 98% 并完成，
  //      但因为按钮一直在，脚本空转 40 分钟后误报「上传未完成」。
  //      忙碌态只有一个词：**「上传中」**。
  //
  //   2. 页面上别处也可能出现「上传中」（如封面区的提示），
  //      光看 body.innerText 容易误判。真正的信号是**上传区的进度条**：
  //      `.el-progress` / `[class*="progress"]` 存在且有进度数字。
  //
  //   完成 = 「上传中」消失 + 封面缩略图已出图 + 描述框可编辑。
  //   三者齐了才算完，缺一个继续等。
  const t0 = Date.now();
  let lastPct = null;
  let lastLog = 0;
  while (Date.now() - t0 < 40 * 60 * 1000) {
    const st = await page.evaluate(() => {
      const txt = document.body.innerText || "";
      const m = txt.match(/(\d+)%/);
      // 只认「上传中」，绝不把「重新上传」当忙碌态
      return {
        busy: /上传中/.test(txt),
        reupload: /重新上传/.test(txt),   // 成功了才有，仅作完成信号
        pct: m ? m[1] : null,
        hasDesc: !!document.querySelector('[class*="_description_"]'),
        hasCover: !!document.querySelector('[class*="_default-cover_"]'),
      };
    });
    if (st.pct && st.pct !== lastPct) {
      lastPct = st.pct;
      if (Date.now() - lastLog > 15000) {
        lastLog = Date.now();
        log(`  上传中 ${st.pct}%（${Math.round((Date.now() - t0) / 1000)}s）`);
      }
    }
    if (!st.busy) {
      log(`  上传完成（${Math.round((Date.now() - t0) / 1000)}s）`
        + `${st.reupload ? "，已出「重新上传」" : ""}`
        + `${st.hasCover ? "，封面缩略图已就绪" : ""}`);
      break;
    }
    await page.waitForTimeout(3000);
  }

  const stillBusy = await page.evaluate(() => /上传中/.test(document.body.innerText || ""));
  if (stillBusy) throw new Error("视频上传 40 分钟仍未完成");

  // 再等「封面缩略图 + 描述框」都就绪，避免后面读到半渲染的表单
  await waitFor(page, "上传后表单就绪", () => {
    return !!document.querySelector('[class*="_default-cover_"]')
      && !!document.querySelector('[class*="_description_"]');
  }, { timeout: 60000, interval: 600 });
  await page.waitForTimeout(ri(1200, 2000));
}

/* ------------------------------------------------------------------ *
 * 3. 填描述（含标题与话题）
 * ------------------------------------------------------------------ */

/**
 * 快手没有独立标题框，标题必须写在描述第一行。
 * 描述 = 标题 + 空行 + 正文 + 空行 + 话题串。
 *
 * ⚠️ 快手话题是纯文本，不是 chip：输 `#AI` 不弹下拉、不转组件，
 *    就是个 `<div>#AI</div>`。所以直接把话题串接在末尾即可。
 * ⚠️ 话题上限 4 个，第 5 个开始提交时报「话题标签数量超过上限：4」，
 *    但 HTTP 返回 200，不读 toast 会以为发布成功了。
 */
async function setDescription(page) {
  log("STAGE set_description");

  // ⚠️ 上传完成后常弹「出错了 / Failed to fetch」全屏确认框，会吞掉所有点击
  await dismissBlockers(page);

  const body = stripTrailingHashtags(DESC);
  const parts = [TITLE.trim(), body.trim()];
  if (TAGS.length) parts.push(TAGS.join(" "));
  const full = parts.filter(Boolean).join("\n\n");

  await scrollMain(page, "top");
  const box = await page.evaluate(() => {
    const el = document.querySelector('[class*="_description_"]');
    if (!el) return null;
    el.setAttribute("data-ks-desc", "1");
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!box) throw new Error("找不到作品描述框");
  if (box.y < 0) throw new Error(`描述框在视口外（y=${box.y}），滚动容器没复位`);

  await humanClick(page, box.x + Math.round(box.w / 2), box.y + 40, "聚焦作品描述");
  await page.waitForTimeout(ri(250, 450));

  // 清空已有内容（编辑场景会预填）
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForTimeout(ri(150, 300));
  await page.keyboard.press("Delete");
  await page.waitForTimeout(ri(200, 350));

  // 长文本用 paste（逐字 insertText 388 字要 40 秒）
  await page.keyboard.paste(full);
  await page.waitForTimeout(ri(900, 1400));

  const readDesc = () => page.evaluate(() => {
    const el = document.querySelector('[class*="_description_"]');
    const t = el ? (el.innerText || "").trim() : "";
    const act = document.activeElement;
    return {
      len: t.length,
      tags: t.match(/#[^\s#]+/g) || [],
      head: t.slice(0, 40),
      activeCls: (act && act.className || "").slice(0, 60),
    };
  });

  let got = await readDesc();

  // 写入 0 字基本只有两种原因：① 又被拦截弹窗盖住（activeElement 变成 modal-wrap）
  // ② 点击没落进描述框。两种都重试一次，别直接判失败。
  if (got.len === 0) {
    log(`  ⚠️ 第一次写入 0 字（activeElement=${got.activeCls}），重试`);
    await dismissBlockers(page);
    await scrollMain(page, "top");
    const again = await page.evaluate(() => {
      const el = document.querySelector('[class*="_description_"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    });
    if (again) {
      await humanClick(page, again.x + Math.round(again.w / 2), again.y + 40, "重新聚焦作品描述");
      await page.waitForTimeout(ri(350, 600));
      await page.keyboard.press("ControlOrMeta+a");
      await page.waitForTimeout(ri(120, 240));
      await page.keyboard.press("Delete");
      await page.waitForTimeout(ri(200, 350));
      await page.keyboard.paste(full);
      await page.waitForTimeout(ri(1000, 1500));
      got = await readDesc();
    }
  }

  log(`  描述 ${got.len} 字，话题 ${got.tags.length} 个：${got.tags.join(" ")}`);

  if (got.len < Math.round(full.length * 0.9)) {
    throw new Error(`描述写入不完整：期望 ${full.length} 字，实际 ${got.len} 字`);
  }
  if (TAGS.length && got.tags.length > 4) {
    throw new Error(`话题 ${got.tags.length} 个，快手上限 4 个，继续提交必然失败`);
  }
  return { descLen: got.len, tags: got.tags };
}

/** 只剥「整行都是 #话题」的尾巴，正文里夹的 # 不动 */
function stripTrailingHashtags(s) {
  const lines = (s || "").split("\n");
  while (lines.length) {
    const last = lines[lines.length - 1].trim();
    if (!last) {
      lines.pop();
      continue;
    }
    if (/^(#[^\s#]+\s*)+$/.test(last)) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join("\n").trim();
}

/* ------------------------------------------------------------------ *
 * 4. 封面（3:4）
 * ------------------------------------------------------------------ */

/**
 * 快手封面向导：
 *   点缩略图 → .ant-modal
 *   切「上传封面」tab → setInputFiles 注入 3:4 图
 *   ⚠️ 上传后 canvas 是 282×376（0.750）才算 3:4 生效；
 *      如果停在 原始比例，会按视频 16:9 裁，3:4 图上下被切。
 *   点「确认」→ 弹窗关闭 → 缩略图变 blob: 960×1280
 */
async function setCover(page, coverPath) {
  log("STAGE set_cover");

  await dismissBlockers(page);
  await scrollMain(page, "top");
  const thumb = await page.evaluate(() => {
    const el = document.querySelector('[class*="_default-cover"]')
      || (() => {
        const img = [...document.querySelectorAll("img")].find((i) => {
          const r = i.getBoundingClientRect();
          return r.width > 150 && r.width < 200 && r.height > 110 && r.height < 150;
        });
        return img ? img.parentElement : null;
      })();
    if (!el) return null;
    el.setAttribute("data-ks-coverthumb", "1");
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!thumb) throw new Error("找不到封面缩略图");

  await humanClick(page, thumb.x + Math.round(thumb.w / 2), thumb.y + Math.round(thumb.h / 2), "点封面缩略图");

  await waitFor(page, "封面向导弹窗", () => {
    const m = [...document.querySelectorAll(".ant-modal")].filter((e) => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return cs.display !== "none" && r.width > 400;
    });
    return m.some((e) => /裁剪比例|上传封面/.test(e.innerText || ""));
  }, { timeout: 20000, interval: 500 });

  // 切到「上传封面」
  const tab = await page.evaluate(() => {
    const m = document.querySelector(".ant-modal");
    const t = [...m.querySelectorAll("*")].find(
      (e) => (e.innerText || "").trim() === "上传封面" && e.children.length === 0
    );
    if (!t) return null;
    t.setAttribute("data-ks-uptab", "1");
    const r = t.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (tab) {
    await clickBox(page, tab, "切到上传封面");
    await page.waitForTimeout(ri(900, 1500));
  }

  await page.setInputFiles('.ant-modal input[type="file"]', [coverPath]);
  await page.waitForTimeout(ri(2200, 3200));

  // 判定：canvas 比例
  const crop = await waitFor(page, "封面图进入裁剪区", () => {
    const m = document.querySelector(".ant-modal");
    if (!m) return null;
    const cvs = [...m.querySelectorAll("canvas")].map((c) => {
      const r = c.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), nw: c.width, nh: c.height };
    });
    const big = cvs.find((c) => c.nw >= 800 || c.nh >= 800) || cvs[cvs.length - 1];
    if (!big || !big.nh) return null;
    return { canvas: `${big.nw}x${big.nh}`, ratio: +(big.nw / big.nh).toFixed(3) };
  }, { timeout: 30000, interval: 600 });

  log(`  裁剪 canvas ${crop.canvas}（比例 ${crop.ratio}）`);

  // ⚠️ 3:4 图的 canvas 应当是 0.750。若是 1.778 说明还停在「原始比例」，
  //    这时确认下去封面会被裁掉上下——宁可失败也不发错封面。
  if (Math.abs(crop.ratio - 0.75) > 0.03) {
    // 尝试点「3:4 推荐」
    const r34 = await page.evaluate(() => {
      const items = [...document.querySelectorAll("[class*='_ratio-item']")];
      const t = items.find((e) => /3:4/.test(e.innerText || ""));
      if (!t) return null;
      t.setAttribute("data-ks-r34", "1");
      const r = t.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    });
    if (r34) {
      await clickBox(page, r34, "点 3:4 比例");
      await page.waitForTimeout(ri(1200, 1800));
    }
    const after = await page.evaluate(() => {
      const m = document.querySelector(".ant-modal");
      const cvs = [...m.querySelectorAll("canvas")].map((c) => ({ nw: c.width, nh: c.height }));
      const big = cvs.find((c) => c.nw >= 800 || c.nh >= 800) || cvs[cvs.length - 1];
      return big && big.nh ? +(big.nw / big.nh).toFixed(3) : null;
    });
    if (after === null || Math.abs(after - 0.75) > 0.05) {
      throw new Error(`封面比例 ${after} 不是 3:4，拒绝提交（禁止发裁错的封面）`);
    }
    log(`  切到 3:4 后比例 ${after}`);
  }

  // ⚠️ 记录确认**之前**缩略图的 blob src。
  //    视频首帧生成的默认封面本身就是 blob:，不一字比对 src 的话，
  //    确认后 waitFor 会立刻匹配到那张旧的 1920×1080，误报「封面不是 3:4」。
  const prevSrc = await page.evaluate(() => {
    const el = document.querySelector("[class*='_default-cover_']");
    const im = el && el.querySelector("img");
    return im ? im.src : null;
  });

  // 点确认
  const ok = await page.evaluate(() => {
    const m = document.querySelector(".ant-modal");
    const b = [...m.querySelectorAll("div,span,button")].find(
      (e) => (e.innerText || "").trim() === "确认" && e.children.length === 0
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!ok) throw new Error("封面向导里找不到「确认」");
  await clickBox(page, ok, "确认封面");

  await waitFor(page, "封面向导关闭", () => {
    const m = [...document.querySelectorAll(".ant-modal")].filter((e) => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return cs.display !== "none" && r.width > 400;
    });
    return m.length === 0;
  }, { timeout: 20000, interval: 500 });

  // 判定：缩略图**换了新图**且 3:4
  const applied = await waitFor(page, "封面缩略图更新", (arg) => {
    const el = document.querySelector("[class*='_default-cover_']");
    const im = el && el.querySelector("img");
    if (!im) return null;
    // src 必须变过，否则读到的还是视频首帧那张默认封面
    if (!/^blob:/.test(im.src) || im.src === arg.prev) return null;
    if (!im.naturalWidth) return null;
    return {
      w: im.naturalWidth,
      h: im.naturalHeight,
      ratio: +(im.naturalWidth / im.naturalHeight).toFixed(3),
    };
  }, { timeout: 25000, interval: 600, arg: { prev: prevSrc } });

  log(`  封面 ${applied.w}x${applied.h}（比例 ${applied.ratio}）`);
  if (Math.abs(applied.ratio - 0.75) > 0.05) {
    throw new Error(`落盘封面比例 ${applied.ratio}，不是 3:4`);
  }
  return applied;
}

/* ------------------------------------------------------------------ *
 * 5. 合集 / 作者声明
 * ------------------------------------------------------------------ */

/**
 * Ant Design Select 的通用处理方法。
 * ⚠️ 坐标点打不开 antd Select（它监听 mousedown 在容器上），必须 page.click 元素。
 */
async function pickAntSelect(page, { placeholderRe, optionText, label, required = true }) {
  const found = await page.evaluate((re) => {
    const els = [...document.querySelectorAll(".ant-select")];
    const el = els.find((e) => new RegExp(re).test(e.innerText || ""));
    if (!el) return null;
    el.setAttribute("data-ks-select", "1");
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  }, placeholderRe);
  if (!found) {
    if (required) throw new Error(`找不到下拉：${label}`);
    log(`  ⚠️ 找不到下拉 ${label}，跳过`);
    return null;
  }

  await page.click("[data-ks-select]", { timeout: 8000, label: `打开${label}` });
  await waitFor(page, `${label}下拉展开`, () => {
    const dd = [...document.querySelectorAll(".ant-select-dropdown")].filter(
      (e) => getComputedStyle(e).display !== "none"
    );
    return dd.length > 0 && dd.some((d) => d.querySelectorAll(".ant-select-item").length > 0);
  }, { timeout: 15000, interval: 400 });

  const hit = await page.evaluate((want) => {
    const dd = [...document.querySelectorAll(".ant-select-dropdown")].filter(
      (e) => getComputedStyle(e).display !== "none"
    )[0];
    if (!dd) return { ok: false, reason: "no-dropdown" };
    const items = [...dd.querySelectorAll(".ant-select-item")];
    // ⚠️ 选项文本带「包含 N 个作品」后缀，必须剥掉再比，includes 会撞车
    const norm = (s) => (s || "").replace(/包含\s*\d+\s*个作品?/g, "").replace(/\s+/g, "").trim();
    const wantN = want.replace(/\s+/g, "");
    const it = items.find((i) => norm(i.innerText) === wantN)
      || items.find((i) => norm(i.innerText).includes(wantN));
    if (!it) return { ok: false, reason: "no-match", all: items.map((i) => norm(i.innerText)).slice(0, 12) };
    it.setAttribute("data-ks-option", "1");
    return { ok: true };
  }, optionText);

  if (!hit.ok) {
    if (required) throw new Error(`${label}里没有「${optionText}」：${JSON.stringify(hit)}`);
    log(`  ⚠️ ${label}里没有「${optionText}」，跳过`);
    await page.keyboard.press("Escape");
    return null;
  }

  await page.click("[data-ks-option]", { timeout: 8000, label: `选${optionText}` });
  await page.waitForTimeout(ri(900, 1400));

  // 读回选中值。⚠️ 整个 .ant-select 的 innerText 会把选中项打印两遍
  //   （`.ant-select-selection-item` + 一条隐藏的测量文本），
  //   所以只读「选中项」那个节点，读不到再退回整块并去重。
  const sel = await page.evaluate(() => {
    const el = document.querySelector("[data-ks-select]");
    if (!el) return null;
    const item = el.querySelector(".ant-select-selection-item");
    if (item) {
      const t = (item.innerText || item.getAttribute("title") || "").trim();
      if (t) return t;
    }
    const parts = [...new Set(
      (el.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean)
    )];
    return parts.length ? parts.join("|") : null;
  });
  log(`  ${label} → ${sel}`);
  return sel;
}

async function setCollection(page) {
  log("STAGE set_collection");
  if (!COLLECTION) {
    log("  ⚠️ 未指定合集，本条不进任何合集");
    return null;
  }
  return pickAntSelect(page, {
    placeholderRe: "选择要加入到的合集|加入合集",
    optionText: COLLECTION,
    label: "合集",
    required: COLLECTION_REQUIRED,
  });
}

async function setDeclaration(page) {
  if (!DECLARATION) return null;
  log("STAGE set_declaration");
  return pickAntSelect(page, {
    placeholderRe: "为作品添加补充说明|作者声明",
    optionText: DECLARATION,
    label: "作者声明",
    required: false,
  });
}

/* ------------------------------------------------------------------ *
 * 6. 定时发布
 * ------------------------------------------------------------------ */

/**
 * 定时 = 点「定时发布」radio → 日历选日 → 双列滚轮设时/分 → 点确定。
 *
 * ⚠️ 滚轮的两列是 .ant-picker-time-panel-column，行高 28px，各 24/60 个 li。
 *    目标不在可视区时坐标落在容器外，点了没反应也不报错。
 *    先用 scrollTop 把它滚进可视区再点。
 * ⚠️ 「确定」点完要验证 .ant-picker-dropdown 真的 display:none ——
 *    元素在 DOM 里一直存在，只判存在性会误判面板还开着。
 */
async function setSchedule(page, s) {
  log("STAGE set_schedule");
  log(`  目标 ${s.date} ${s.time}`);

  await scrollMain(page, "bottom");

  const radio = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".ant-radio-wrapper")].find(
      (e) => (e.innerText || "").trim() === "定时发布"
    );
    if (!el) return null;
    el.setAttribute("data-ks-sched", "1");
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!radio) throw new Error("找不到「定时发布」选项");
  await page.click("[data-ks-sched]", { timeout: 8000, label: "选定时发布" });
  await page.waitForTimeout(ri(1500, 2200));

  await waitFor(page, "日期面板展开", () => {
    const inp = [...document.querySelectorAll("input")].find((e) => /选择日期时间/.test(e.placeholder || ""));
    const dd = [...document.querySelectorAll(".ant-picker-dropdown")].filter(
      (e) => getComputedStyle(e).display !== "none"
    );
    return !!inp && dd.length > 0;
  }, { timeout: 15000, interval: 500 });

  // 选日期
  const dayCell = await page.evaluate((date) => {
    const c = document.querySelector(`.ant-picker-cell[title="${date}"]`);
    if (!c) return { ok: false };
    if (/disabled/.test(c.className || "")) return { ok: false, reason: "disabled" };
    c.setAttribute("data-ks-day", "1");
    const r = c.getBoundingClientRect();
    return { ok: true, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  }, s.date);

  if (!dayCell.ok) throw new Error(`日历里选不到 ${s.date}（可能超出可选范围）: ${JSON.stringify(dayCell)}`);
  await clickBox(page, dayCell, `选日期 ${s.date}`);
  await page.waitForTimeout(ri(800, 1300));

  const [hh, mm] = s.time.split(":").map(Number);
  await setClock(page, hh, mm);

  // 点确定
  const ok = await page.evaluate(() => {
    const dd = [...document.querySelectorAll(".ant-picker-dropdown")].filter(
      (e) => getComputedStyle(e).display !== "none"
    )[0];
    if (!dd) return null;
    const b = [...dd.querySelectorAll("button")].find((x) => /确定/.test(x.innerText || ""));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!ok) throw new Error("时间面板里找不到「确定」");
  await clickBox(page, ok, "点确定收起时间面板");

  await waitFor(page, "时间面板收起", () => {
    const dd = [...document.querySelectorAll(".ant-picker-dropdown")].filter((e) => {
      const cs = getComputedStyle(e);
      return cs.display !== "none" && cs.visibility !== "hidden" && e.getBoundingClientRect().height > 10;
    });
    return dd.length === 0;
  }, { timeout: 15000, interval: 400 });

  const val = await page.evaluate(() => {
    const i = [...document.querySelectorAll("input")].find((e) => /选择日期时间/.test(e.placeholder || ""));
    return i ? i.value : null;
  });
  const want = `${s.date} ${s.time}`;
  if (val !== want) throw new Error(`定时时间写入不符：期望 ${want}，页面 ${val}`);
  log(`  定时已设置 ${val}`);
  return val;
}

/**
 * 双列时间滚轮：列 0 = 时，列 1 = 分。
 * 每列 li 行高 28px，容器可视高 226px。
 */
async function setClock(page, hour, minute) {
  const cols = await page.evaluate(() => {
    const cs = [...document.querySelectorAll(".ant-picker-time-panel-column")];
    return cs.map((c) => {
      const r = c.getBoundingClientRect();
      return {
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
        scrollTop: c.scrollTop,
        rowH: (() => {
          const lis = c.querySelectorAll("li");
          if (lis.length < 2) return 28;
          return Math.round(lis[1].getBoundingClientRect().y - lis[0].getBoundingClientRect().y) || 28;
        })(),
      };
    });
  });
  if (cols.length < 2) throw new Error("时间滚轮不是两列");

  for (const [idx, target] of [[0, hour], [1, minute]]) {
    const col = cols[idx];
    const rowH = col.rowH;

    // 先算好 scrollTop 直接滚到位（wheel 需要多次、且 1:1 不一定准）
    await page.evaluate(({ idx, target, rowH }) => {
      const c = document.querySelectorAll(".ant-picker-time-panel-column")[idx];
      // 让目标行落在可视区中部
      c.scrollTop = Math.max(0, target * rowH - Math.round(c.clientHeight / 2) + 14);
    }, { idx, target, rowH });
    await page.waitForTimeout(ri(600, 900));

    const pos = await page.evaluate(({ idx, want }) => {
      const c = document.querySelectorAll(".ant-picker-time-panel-column")[idx];
      const lis = [...c.querySelectorAll("li")];
      const t = lis.find((l) => l.innerText.trim() === String(want).padStart(2, "0"))
        || lis.find((l) => Number(l.innerText.trim()) === want);
      if (!t) return null;
      const r = t.getBoundingClientRect();
      const cr = c.getBoundingClientRect();
      // 必须完整落在列的可视区内才点
      if (r.y < cr.y || r.y + r.height > cr.y + cr.height) return null;
      return {
        x: Math.round(cr.x + cr.width / 2),
        y: Math.round(r.y + r.height / 2),
      };
    }, { idx, want: target });

    if (!pos) throw new Error(`时间滚轮第 ${idx} 列找不到 ${target}（或不在可视区）`);
    await humanClick(page, pos.x, pos.y, `点 ${idx === 0 ? hour + " 时" : minute + " 分"}`);
    await page.waitForTimeout(ri(500, 800));
  }
}

/* ------------------------------------------------------------------ *
 * 7. 提交前核对
 * ------------------------------------------------------------------ */

/**
 * 提交前把所有字段读一遍跟期望值比。有一项不符就抛错，不提交。
 * 投出去再改要重新审核，代价远大于多一次浏览器往返。
 */
async function preflight(page) {
  log("STAGE preflight");
  await scrollMain(page, "bottom");
  await page.waitForTimeout(ri(600, 900));

  const st = await page.evaluate(() => {
    const out = {};
    const d = document.querySelector('[class*="_description_"]');
    const t = d ? (d.innerText || "").trim() : "";
    out.descLen = t.length;
    out.tags = t.match(/#[^\s#]+/g) || [];
    out.descHead = t.slice(0, 40);

    const cov = [...document.querySelectorAll("img")].find(
      (i) => /^blob:/.test(i.src) && i.naturalWidth > 100
    );
    out.cover = cov
      ? { w: cov.naturalWidth, h: cov.naturalHeight, ratio: +(cov.naturalWidth / cov.naturalHeight).toFixed(3) }
      : null;

    out.selects = [...document.querySelectorAll(".ant-select")].map((e) =>
      (e.innerText || "").replace(/\n/g, "|").trim()
    );

    const inp = [...document.querySelectorAll("input")].find((e) => /选择日期时间/.test(e.placeholder || ""));
    out.schedule = inp ? inp.value : null;

    out.checked = [...document.querySelectorAll(".ant-radio-wrapper")]
      .filter((e) => /(^|\s)ant-radio-wrapper-checked/.test(e.className || ""))
      .map((e) => (e.innerText || "").trim());

    const b = document.querySelector("[class*='_button-primary']");
    if (b) {
      const r = b.getBoundingClientRect();
      out.btn = {
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
        text: (b.innerText || "").trim(),
      };
    }
    return out;
  });

  const problems = [];

  if (!st.btn) problems.push("找不到发布按钮");
  else if (st.btn.text !== "发布") problems.push(`发布按钮文案是「${st.btn.text}」，不是「发布」`);

  if (!st.cover) problems.push("封面未设置");
  else if (Math.abs(st.cover.ratio - 0.75) > 0.05) {
    problems.push(`封面比例 ${st.cover.ratio}，不是 3:4`);
  }

  if (st.tags.length > 4) problems.push(`话题 ${st.tags.length} 个，超过快手上限 4 个`);

  if (SCHEDULE) {
    const want = `${SCHEDULE.date} ${SCHEDULE.time}`;
    if (st.schedule !== want) problems.push(`定时时间 ${st.schedule}，期望 ${want}`);
    if (!st.checked.includes("定时发布")) problems.push("「定时发布」没被选中");
  } else if (!st.checked.includes("立即发布")) {
    problems.push("「立即发布」没被选中");
  }

  log(`  描述 ${st.descLen} 字 / 话题 ${st.tags.length} 个 / 封面 ${st.cover ? `${st.cover.w}x${st.cover.h}` : "无"}`);
  log(`  定时 ${st.schedule || "立即"} / 可见 ${st.checked.join(",")}`);
  log(`  下拉 ${JSON.stringify(st.selects)}`);

  if (problems.length) {
    throw new Error("提交前核对未通过：\n  - " + problems.join("\n  - "));
  }
  log("  提交前核对通过");
  return st;
}

/* ------------------------------------------------------------------ *
 * 8. 提交
 * ------------------------------------------------------------------ */

async function submit(page) {
  log("STAGE submit");

  const before = await page.evaluate(() => {
    const m = (document.body.innerText || "").match(/共\s*(\d+)\s*个作品/);
    return m ? Number(m[1]) : null;
  });

  // 清空 toast 记录，便于捕捉本次失败
  await page.evaluate(() => {
    document.querySelectorAll("[class*='message'], [class*='toast']").forEach((e) => e.remove());
  });

  await page.click("[class*='_button-primary']", { timeout: 10000, label: "点发布" });

  // 成功信号：跳转到作品管理页 或 出现 toast
  const outcome = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      const s = await page.evaluate(() => ({
        url: location.href,
        toasts: [...document.querySelectorAll("[class*='message'], [class*='toast'], [class*='notification']")]
          .map((e) => (e.innerText || "").trim())
          .filter(Boolean)
          .slice(0, 6),
      }));
      if (s.toasts.some((t) => /失败|错误|上限|不能|请/.test(t))) {
        return { ok: false, reason: "toast", toasts: s.toasts, url: s.url };
      }
      if (/\/article\/manage\/video/.test(s.url)) {
        return { ok: true, url: s.url, toasts: s.toasts };
      }
      await page.waitForTimeout(800);
    }
    const s = await page.evaluate(() => ({
      url: location.href,
      toasts: [...document.querySelectorAll("[class*='message'], [class*='toast']")]
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 6),
    }));
    return { ok: false, reason: "timeout", toasts: s.toasts, url: s.url };
  })();

  if (!outcome.ok) {
    throw new Error(
      `发布失败（${outcome.reason}）：${outcome.toasts.length ? outcome.toasts.join(" | ") : "无 toast，停留 " + outcome.url}`
    );
  }

  log(`  已跳转 ${outcome.url}`);
  await page.waitForTimeout(ri(2500, 3500));
  return { before, url: outcome.url };
}

/* ------------------------------------------------------------------ *
 * 9. 核对作品管理页
 * ------------------------------------------------------------------ */

async function verifyManage(page, titleHead) {
  log("STAGE verify_manage");

  // 等到列表渲染出本条
  const card = await waitFor(page, "作品列表出现本条", (head) => {
    const items = [...document.querySelectorAll(".video-item")];
    const it = items.find((e) => (e.innerText || "").includes(head));
    if (!it) return null;
    const statusEl = it.querySelector(".video-item__detail__row__status");
    const dateEl = it.querySelector(".video-item__detail__row__date");
    const cov = it.querySelector(".video-item__cover__img");
    return {
      status: statusEl ? (statusEl.innerText || "").trim() : null,
      date: dateEl ? (dateEl.innerText || "").trim() : null,
      cover: cov ? { w: cov.naturalWidth, h: cov.naturalHeight } : null,
      total: (document.body.innerText.match(/共\s*(\d+)\s*个作品/) || [])[1] || null,
    };
  }, { timeout: 60000, interval: 1500, arg: titleHead });

  log(`  卡片状态「${card.status}」` + (card.date ? ` / ${card.date}` : ""));
  log(`  封面 ${card.cover ? `${card.cover.w}x${card.cover.h}` : "无"} / 共 ${card.total} 个作品`);
  return card;
}

/**
 * 只读复查：按原运行的标题 + 提交窗口匹配作品管理卡片。快手卡片明确给出
 * 状态（已发布/审核中/待发布/未通过）与日期（含定时时间），不用作品 ID。
 */
async function verifyManaged(page, options = {}) {
  const windowFrom = options.window?.fromMs ?? null;
  const windowTo = options.window?.toMs ?? null;
  await page.goto(KS.manage, { timeout: 90000 });
  await page.waitForTimeout(4500);
  await waitFor(page, "快手作品卡片", () => document.querySelectorAll(".video-item").length > 0, { timeout: 30000, interval: 1000 }).catch(() => {});
  const info = await page.evaluate(({ wantTitle, windowFrom, windowTo }) => {
    const norm = (s) => String(s || "").replace(/\s+/g, "");
    const wanted = norm(wantTitle).slice(0, 12);
    const items = [...document.querySelectorAll(".video-item")];
    const parseDate = (text) => {
      const m = String(text || "").match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*(\d{1,2}):(\d{2})/);
      if (!m) return { label: null, epoch: null };
      return { label: m[0], epoch: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() };
    };
    const read = (c) => {
      const rawText = c.innerText || "";
      const text = rawText.replace(/\s+/g, " ").trim();
      const titleEl = c.querySelector(".video-item__detail__row__title") || c.querySelector('[class*="title"]');
      const title = ((titleEl ? titleEl.innerText : rawText.split("\n")[0] || "") || "").trim();
      const status = ((c.querySelector(".video-item__detail__row__status") || {}).innerText || "").trim() || null;
      const date = ((c.querySelector(".video-item__detail__row__date") || {}).innerText || "").trim() || null;
      const parsed = parseDate(date || text);
      return { title, status, date, epoch: parsed.epoch, dateLabel: parsed.label, text: text.slice(0, 500) };
    };
    const all = items.map(read);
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
    log("  作品卡片", JSON.stringify({ status: info.found.status, date: info.found.date }));
    if (info.matchedBy !== "title-window") log("  ⚠️  没有唯一命中本次复核窗口，不能当作本次回执");
  } else {
    log("  作品卡片 (列表前三)", JSON.stringify(info.listedTitles));
  }
  const hit = info.found && info.matchedBy === "title-window" ? info.found : null;
  return {
    card: hit ? { status: hit.status, date: hit.date, total: info.total } : null,
    cardFresh: info.matchedBy === "title-window",
    matchedBy: info.matchedBy,
    ambiguous: info.ambiguous === true,
    sameTitleCount: info.sameTitleCount,
    count: info.total,
  };
}

/** 关掉浏览器空间（不留给用户，避免每跑一次多一个 space） */
async function closeSpace(task) {
  try {
    await task.finish({ keep: [] });
    const closed = true;
    log(`已关闭浏览器空间 ${task.spaceId}`);
    return closed;
  } catch (e) {
    log(`⚠️ 关闭浏览器空间失败：${e.message}`);
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */

async function main() {
  const SPACE_ID = INPUT.spaceId || null;
  const entry = SPACE_ID === null ? undefined : (await listTaskSpaces()).find((s) => s.id === SPACE_ID);
  const task = !entry
    ? await taskSpace(INPUT.verifyOnly
      ? ("kuaishou verify " + (INPUT.title || "").slice(0, 16)).trim()
      : ("kuaishou publish " + (INPUT.title || "").slice(0, 12)).trim(),
      INPUT.profileId ? { profileId: INPUT.profileId } : {})
    : entry.ownership === "user"
      ? await claimTaskSpace(SPACE_ID)
      : entry.ownership === "agentDelegatedToUser"
        ? await takeOverTaskSpace(SPACE_ID)
        : await taskSpace(SPACE_ID);

  const pages = await task.pages();
  const page = pages[0] || (await task.adopt((await task.tabs())[0].page));
  log(`SPACE ${task.spaceId} page=${page.label}`);

  if (INPUT.verifyOnly) {
    try {
      // 只读复查：先实时核对账号，再仅打开作品管理列表。
      if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
      const info = await verifyManaged(page, { window: INPUT.verifyWindow || null });
      const payload = {
        platform: "kuaishou", title: INPUT.title, manageUrl: KS.manage,
        card: info.card, cardFresh: info.cardFresh, matchedBy: info.matchedBy, ambiguous: info.ambiguous,
        sameTitleCount: info.sameTitleCount, totalCount: info.count,
        unverified: !info.card || info.ambiguous, verifyOnly: true,
        note: info.ambiguous ? "快手作品管理有多张同标题卡片落在复核窗口内，不能确认是哪一张。" : null,
      };
      console.log("VERIFY " + JSON.stringify(payload));
    } finally {
      await closeSpace(task);
    }
    return;
  }

  const result = {
    platform: "kuaishou",
    title: TITLE,
    tags: TAGS,
    cover: null,
    collection: null,
    schedule: SCHEDULE,
    noSubmit: NO_SUBMIT,
    startedAt: new Date().toISOString(),
  };

  try {
    // resumeAt="form"：视频已传完、表单已渲染，从「填描述」接着走。
    // 大文件（EP10 是 487MB / 7 分钟上传）失败后不必重传，标题等一样会重覆盖。
    const RESUME_AT = INPUT.resumeAt || null;
    if (RESUME_AT === "form") {
      log("STAGE resume_from_form（跳过打开发布页与上传，直接续填表单）");
      await dismissBlockers(page);
      const ok = await page.evaluate(() => !!document.querySelector('[class*="_description_"]'));
      if (!ok) throw new Error("--resume-at form 但页面上没有发布表单（描述框不存在），别带这个参数重跑");
    } else {
      await openPublishPage(task, page);
      await uploadVideo(page);
    }
    const d = await setDescription(page);
    result.description = d;
    result.cover = await setCover(page, COVER);
    result.collection = await setCollection(page);
    result.collectionApplied = COLLECTION ? Boolean(result.collection) : null;
    result.declaration = await setDeclaration(page);

    if (SCHEDULE) {
      result.scheduleApplied = await setSchedule(page, SCHEDULE);
    } else {
      log("STAGE publish_now（立即发布，无需设置时间）");
    }

    const st = await preflight(page);

    // 预检之后、点击提交之前再读一次账号；预演也核对，不一致就不继续。
    if (typeof __lwbGuardIdentity === "function") await __lwbGuardIdentity(task);
    if (NO_SUBMIT) {
      log("--no-submit：提交前核对通过，停在这里，不点发布");
      result.submitted = false;
      result.preflight = {
        descLen: st.descLen,
        tags: st.tags,
        cover: st.cover,
        schedule: st.schedule,
      };
      result.finishedAt = new Date().toISOString();
      log("DONE " + JSON.stringify(result));
      await closeSpace(task);
      return;
    }

    const sub = await submit(page);
    result.submitted = true;
    result.manageUrl = sub.url;
    result.worksBefore = sub.before;
    result.card = await verifyManage(page, TITLE.slice(0, 14));
    const ksStatus = result.card?.status || "";
    const ksDate = result.card?.date || "";
    const scheduledLabel = SCHEDULE && /定时|已排定/.test(ksStatus) && ksDate ? ksDate : null;
    result.scheduledLabel = scheduledLabel;
    result.scheduleSource = scheduledLabel ? "platform" : null;
    result.unverified = !result.card;
    result.finishedAt = new Date().toISOString();

    log("DONE " + JSON.stringify(result));
    await closeSpace(task);
  } catch (e) {
    log("FAILED_AT " + JSON.stringify({
      platform: "kuaishou",
      error: e.message,
      spaceId: task.spaceId,
      keepSpace: !INPUT.closeSpaceOnFail,
    }));
    if (INPUT.closeSpaceOnFail) {
      await closeSpace(task);
    } else {
      log(`浏览器空间 ${task.spaceId} 已保留，可用 --space ${task.spaceId} 续跑`);
      log(`不想留就手动关：ego-browser 里 taskSpace(${task.spaceId}).finish({keep: []})`);
    }
    throw e;
  }
}

await main();

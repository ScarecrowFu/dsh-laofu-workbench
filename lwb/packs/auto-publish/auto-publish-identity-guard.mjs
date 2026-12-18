/**
 * Last line of defence inside a driver, immediately before clicking submit.
 *
 * The host re-reads the account before starting a browser round, but a whole
 * upload can run in that round. This prelude opens a second read-only page in
 * the same browser space, reads the current creator account from the platform
 * home (the selectors calibrated on 2026-12-17), then closes that page. It
 * never fills a form, uploads, clicks or writes; the current form page is left
 * untouched. A mismatch, login loss or unreadable account aborts BEFORE submit.
 *
 * All six platforms now have a real read-only identity calibration. YouTube
 * needs the channel URL from the account defaults; without it the guard stays
 * host-level only (guardExpectedIdentity returns null).
 */
export const GUARDED_PLATFORMS = Object.freeze(['douyin', 'bilibili', 'xiaohongshu', 'kuaishou', 'wechat', 'youtube'])

export const GUARD_HOME_URLS = Object.freeze({
  douyin: 'https://creator.douyin.com/creator-micro/home',
  bilibili: 'https://member.bilibili.com/platform/home',
  xiaohongshu: 'https://creator.xiaohongshu.com/new/home',
  kuaishou: 'https://cp.kuaishou.com/profile',
  wechat: 'https://channels.weixin.qq.com/platform/post/list',
})

function clean(value, max = 120) {
  return String(value == null ? '' : value).trim().slice(0, max)
}

/**
 * What the driver needs to compare at submit time. It is snapshotted from the
 * approved identity record; a stale/mismatched record contributes no account
 * key, so the guard falls back to the expected account name only.
 */
export function guardExpectedIdentity(platform, accounts, expectedOverride = undefined) {
  if (!GUARDED_PLATFORMS.includes(platform)) return null
  // A handoff draft may carry a frozen platform target. That target wins over
  // the account page's global expectation; undefined keeps the old behavior.
  const expected = clean(expectedOverride === undefined ? accounts?.identities?.[platform]?.expected : expectedOverride)
  if (!expected) return null
  const last = accounts?.lastCheck?.[platform]
  const lastExpected = clean(last?.expected)
  const verified = last?.status === 'verified' && lastExpected === expected
  const accountKey = verified && last?.accountKey != null ? String(last.accountKey) : null
  const homeUrl = platform === 'youtube'
    ? clean(accounts?.defaults?.youtube?.channelUrl, 2000)
    : GUARD_HOME_URLS[platform]
  if (!homeUrl) return null
  return { platform, expected, accountKey, homeUrl }
}

/** Runs inside the read-only comparison page in the browser; no outer closure. */
export async function browserIdentitySnapshot(platform) {
  const norm = (value) => String(value == null ? '' : value)
    .normalize('NFKC')
    .replace(/[\u200b\u200c\u200d\ufeff]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  const visible = (el) => {
    if (!el) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1 || rect.top < 0 || rect.top > 260) return false
    const style = window.getComputedStyle(el)
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || '1') > 0
  }
  const url = location.href
  const title = document.title || ''
  const body = String((document.body && document.body.innerText) || '').slice(0, 30000)
  const urlHit = /passport|accounts\.google\.com|\/(?:login|signin|sign-in)(?:[/?#.]|$)|oauth2?\//iu.test(url)
  const textHit = /(扫码登录|手机号登录|验证码登录|请先登录|请登录|登录已失效|登录失效|重新登录|立即登录|账号登录|未登录|登录后(?:继续|即可|查看|使用|可)|Sign in to|Sign in|Log in|登录\s*[\/|｜]\s*注册)/iu.exec(body)
  const titleHit = /(登录|Sign in|Log in)/iu.exec(title)
  let loginRequired = false
  let loginReason = null
  if (urlHit) { loginRequired = true; loginReason = 'URL 指向登录页：' + url } else if (textHit) { loginRequired = true; loginReason = '页面提示：' + textHit[0] } else if (titleHit) { loginRequired = true; loginReason = '页面标题：' + titleHit[0] }

  let account = null
  let accountKey = null
  if (!loginRequired && platform === 'bilibili') {
    try {
      const response = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' })
      const data = await response.json()
      if (data && data.code === 0 && data.data && data.data.isLogin && data.data.uname) {
        account = norm(data.data.uname)
        accountKey = data.data.mid == null ? null : String(data.data.mid)
      } else {
        loginRequired = true
        loginReason = 'B站账号接口显示未登录'
      }
    } catch (error) {
      loginReason = 'B站账号接口读取失败：' + String(error && error.message || error)
    }
  }
  if (!loginRequired && (platform === 'douyin' || platform === 'xiaohongshu' || platform === 'kuaishou')) {
    let selector = ''
    let keyPattern = null
    if (platform === 'douyin') {
      selector = '[class*="name-" i]'
      keyPattern = /抖音号[：:]\s*([A-Za-z0-9._-]{2,80})/u
    } else if (platform === 'xiaohongshu') {
      selector = '[class*="name-box" i]'
      keyPattern = /小红书账号[：:]\s*([0-9A-Za-z._-]{3,80})/u
    } else {
      selector = '[class*="user-info-name" i], [class*="user-info-dpd" i]'
    }
    for (const el of [...document.querySelectorAll(selector)].slice(0, 30)) {
      if (!visible(el)) continue
      if (el.closest('article')) continue
      if (platform !== 'douyin' && el.closest('main') && platform !== 'kuaishou') continue
      const text = norm(el.innerText || el.textContent || '')
      if (!text || text.length < 2 || text.length > 40) continue
      account = text
      break
    }
    if (keyPattern) {
      const match = body.match(keyPattern)
      if (match) accountKey = match[1]
    }
  }
  if (!loginRequired && platform === 'wechat') {
    for (const el of [...document.querySelectorAll('[class*="account-info" i]')].slice(0, 8)) {
      const rect = el.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) continue
      const text = norm(el.innerText || el.textContent || '')
      if (text.length < 2 || text.length > 40) continue
      account = text
      break
    }
  }
  if (!loginRequired && platform === 'youtube') {
    const label = document.querySelector('#entity-label-container')
    if (label) {
      const lines = String(label.innerText || '').split(/\n+/).map(norm).filter(Boolean).filter(text => text !== '我的频道')
      if (lines.length) account = lines[lines.length - 1] || null
    }
    const match = url.match(/\/channel\/(UC[0-9A-Za-z_-]{10,})/)
    if (match) accountKey = match[1]
  }
  return { url, title, account, accountKey, loginRequired, loginReason }
}

export function buildIdentityGuardPrelude() {
  return `
const __lwbGuardNorm = (value) => String(value == null ? "" : value).normalize("NFKC").replace(/^@+/u, "").toLowerCase().replace(/\\s+/gu, "");
function __lwbGuardNameMatch(expected, actual) {
  const a = __lwbGuardNorm(expected), b = __lwbGuardNorm(actual);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.length >= 2 && longer.includes(shorter);
}
const __lwbGuardSnapshot = ${browserIdentitySnapshot.toString()};
async function __lwbGuardIdentity(task) {
  const cfg = (typeof INPUT !== "undefined" && INPUT && INPUT.expectedIdentity) || null;
  if (!cfg || !cfg.expected || !cfg.platform) return;
  let checkPage = null;
  try {
    checkPage = await task.newPage();
    await checkPage.goto(cfg.homeUrl, { timeout: 60000 });
    await checkPage.waitForTimeout(3000);
    const snap = await checkPage.evaluate(__lwbGuardSnapshot, cfg.platform);
    if (!snap) throw new Error("没有读到平台账号页面。");
    if (snap.loginRequired) throw new Error("提交前登录已失效，已停在提交前：" + (snap.loginReason || "需要重新登录") + "。请重新登录后重新核对。");
    if (cfg.accountKey && snap.accountKey) {
      if (String(snap.accountKey) === String(cfg.accountKey)) {
        console.log("IDENTITY_GUARD " + JSON.stringify({ ok: true, platform: cfg.platform, account: snap.account || null, accountKey: snap.accountKey || null }));
        return;
      }
      throw new Error("提交前账号不一致：批准的是账号 " + cfg.expected + "，当前页面账号标识是 " + snap.accountKey + "。已停在提交前。");
    }
    if (snap.account && __lwbGuardNameMatch(cfg.expected, snap.account)) {
      console.log("IDENTITY_GUARD " + JSON.stringify({ ok: true, platform: cfg.platform, account: snap.account, accountKey: snap.accountKey || null }));
      return;
    }
    if (!snap.account) throw new Error("提交前未能读回平台当前账号，无法确认仍是「" + cfg.expected + "」。已停在提交前，请人工核对。");
    throw new Error("提交前账号不一致：批准的是「" + cfg.expected + "」，当前页面读到「" + snap.account + "」。已停在提交前。");
  } catch (error) {
    try { console.log("IDENTITY_GUARD " + JSON.stringify({ ok: false, platform: cfg.platform, message: String(error && error.message || error) })); } catch (_) {}
    if (error && /已停在提交前/u.test(String(error.message || error))) throw error;
    throw new Error("提交前账号核对失败，已停在提交前：" + String(error && error.message || error));
  } finally {
    if (checkPage) { try { await checkPage.close(); } catch (_) {} }
  }
}
`
}

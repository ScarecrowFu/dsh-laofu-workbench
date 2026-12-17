import { contractOf, lockedConflicts } from './auto-publish-task.mjs'
import { checkWork, blockingIssues, PLATFORMS, PLATFORM_ORDER } from './auto-publish-constraints.mjs'
import { buildDriverInput, rehearsalSupported } from './auto-publish-drivers.mjs'
import { VIDEO_EXT, COVER_EXT } from './auto-publish-importer.mjs'
import { digestValue, fileDigest } from './auto-publish-content.mjs'
import { identityGate } from './auto-publish-identity.mjs'

/** The browser profile chosen for a platform: explicit id, else the default. */
export function profileFor(platform, accounts, browser) {
  const wanted = accounts?.profiles?.[platform]
  return (browser?.ego?.profiles || []).find(profile => wanted ? profile.id === wanted : profile.isDefault) || null
}

/**
 * Bind one confirmation to the actual bytes, destination account, mode and
 * wording that will be submitted.
 *
 * Metadata (size/mtime/inode) is kept for diagnostics, but the content digest
 * is what travels into duplicate checks and the durable submission boundary.
 */
export async function preparePlan(task, accounts, browser, mode, { now = new Date() } = {}) {
  const work = contractOf(task)
  const platforms = PLATFORM_ORDER.filter(id => task.platforms[id].enabled)
  if (!platforms.length) throw new Error('请选择发布平台。')
  if (!task.adapt?.at) throw new Error('请先按平台适配并核对最终稿。')
  const problems = blockingIssues(checkWork(work, { now: now.getTime() })).filter(issue => !issue.platform || platforms.includes(issue.platform))
  if (problems.length) throw new Error(problems[0].message)
  if (!browser?.ego?.available || browser.ego.error) throw new Error('请先连接 ego lite 并检查浏览器身份。')
  const video = await fileDigest(work.video, VIDEO_EXT)
  const conflicts = lockedConflicts(task)
  const items = []
  for (const id of platforms) {
    const platform = PLATFORMS[id]
    const rehearsal = mode === 'rehearsal'
    if (rehearsal && !rehearsalSupported(id)) throw new Error(platform.name + ' 不支持预演，请取消勾选。')
    const profile = profileFor(id, accounts, browser)
    if (!profile) throw new Error(platform.name + ' 缺少有效浏览器身份，请在账号页重新选择。')
    const input = buildDriverInput({ work, platform: id, accounts, rehearsal })
    const config = input.platforms[id]
    const covers = []
    const coverDigests = []
    for (const { ratio } of platform.covers) {
      const cover = await fileDigest(work.covers[ratio], COVER_EXT)
      covers.push([cover.path, cover.bytes, cover.mtimeMs, cover.ino, cover.sha256])
      coverDigests.push([ratio, cover.sha256])
    }
    const lockedConflict = conflicts.find(conflict => conflict.platform === id) || null
    const identity = identityGate({ accounts, platform: id, profileId: profile.id, now: now.getTime() })
    items.push({
      id, profileId: profile.id, profile: profile.name || profile.id, title: input.title,
      body: input.description, config, covers,
      visibility: rehearsal ? '上传并填表，不提交' :
        config.schedule ? '定时公开' : id === 'youtube' ? ({ private: '私享', unlisted: '不公开列出', public: '公开' })[config.visibility] : '立即提交，可能公开',
      contentSha256: video.sha256,
      plannedFor: config.schedule?.at || null,
      lockedConflict,
      identity,
    })
  }
  for (const item of items) {
    item.fingerprint = digestValue({
      mode,
      contentSha256: video.sha256,
      covers: item.covers.map(cover => cover[4]),
      platform: item.id,
      profileId: item.profileId,
      title: item.title,
      body: item.body,
      config: item.config,
      identityKey: item.identity?.key || null,
    })
  }
  const digest = digestValue({
    mode,
    task: { id: task.id, revision: task.revision, copy: task.copy, covers: task.covers, video: task.video, platforms: task.platforms, adapt: task.adapt, intake: task.intake },
    items: items.map(item => ({
      id: item.id, fingerprint: item.fingerprint, profileId: item.profileId,
      contentSha256: item.contentSha256, identity: item.identity ? {
        ok: item.identity.ok, status: item.identity.status, expected: item.identity.expected,
        actual: item.identity.actual, key: item.identity.key, profileId: item.identity.profileId,
        evidence: item.identity.evidence,
      } : null,
      lockedConflict: item.lockedConflict ? { platform: item.lockedConflict.platform, digest: item.lockedConflict.digest } : null,
    })),
    contentSha256: video.sha256,
    video,
  })
  return { digest, items, mode, video, contentSha256: video.sha256, lockedConflicts: conflicts, checkedAt: new Date().toISOString() }
}

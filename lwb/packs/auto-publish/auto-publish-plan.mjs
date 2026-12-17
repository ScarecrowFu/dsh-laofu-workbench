import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { extname, isAbsolute } from 'node:path'
import { contractOf } from './auto-publish-task.mjs'
import { checkWork, blockingIssues, PLATFORMS, PLATFORM_ORDER } from './auto-publish-constraints.mjs'
import { buildDriverInput, rehearsalSupported } from './auto-publish-drivers.mjs'
import { VIDEO_EXT, COVER_EXT } from './auto-publish-importer.mjs'

async function fingerprint(file, types) {
  const info = file && isAbsolute(file) && types.has(extname(file).toLowerCase()) && await stat(file).catch(() => null)
  if (!info || !info.isFile() || !info.size) throw new Error('素材不存在、格式不支持或文件为空，请重新选择。')
  return [file, info.size, info.mtimeMs, info.ino]
}

export async function preparePlan(task, accounts, browser, mode) {
  const work = contractOf(task)
  const platforms = PLATFORM_ORDER.filter(id => task.platforms[id].enabled)
  if (!platforms.length) throw new Error('请选择发布平台。')
  if (!task.adapt?.at) throw new Error('请先按平台适配并核对最终稿。')
  const problems = blockingIssues(checkWork(work)).filter(issue => !issue.platform || platforms.includes(issue.platform))
  if (problems.length) throw new Error(problems[0].message)
  if (!browser?.ego?.available || browser.ego.error) throw new Error('请先连接 ego lite 并检查浏览器身份。')
  const video = await fingerprint(work.video, VIDEO_EXT)
  const items = []
  for (const id of platforms) {
    const platform = PLATFORMS[id]
    const rehearsal = mode === 'rehearsal'
    if (rehearsal && !rehearsalSupported(id)) throw new Error(platform.name + ' 不支持预演，请取消勾选。')
    const profile = browser.ego.profiles.find(p => accounts.profiles[id] ? p.id === accounts.profiles[id] : p.isDefault)
    if (!profile) throw new Error(platform.name + ' 缺少有效浏览器身份，请在账号页重新选择。')
    const input = buildDriverInput({ work, platform: id, accounts, rehearsal })
    const config = input.platforms[id]
    const covers = []
    for (const { ratio } of platform.covers) covers.push(await fingerprint(work.covers[ratio], COVER_EXT))
    items.push({ id, profileId: profile.id, profile: profile.name || profile.id, title: input.title,
      body: input.description, config, covers, visibility: rehearsal ? '上传并填表，不提交' :
        config.schedule ? '定时公开' : id === 'youtube' ? ({ private: '私享', unlisted: '不公开列出', public: '公开' })[config.visibility] : '立即提交，可能公开' })
  }
  for (const item of items) {
    item.fingerprint = createHash('sha256').update(JSON.stringify({ mode, video, item })).digest('hex')
  }
  const digest = createHash('sha256').update(JSON.stringify({ mode, task, accounts, items, video })).digest('hex')
  return { digest, items, mode, video }
}

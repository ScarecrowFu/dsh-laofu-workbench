import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildDriverInput, readDriverSource, withInput } from '../auto-publish-drivers.mjs'
import {
  GUARDED_PLATFORMS, buildIdentityGuardPrelude, guardExpectedIdentity,
} from '../auto-publish-identity-guard.mjs'
import { PLATFORM_ORDER } from '../auto-publish-constraints.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'

function accountsWithIdentity() {
  const accounts = defaultAccounts()
  accounts.defaults.youtube.channelUrl = 'https://studio.youtube.com/channel/UC1234567890'
  for (const platform of PLATFORM_ORDER) {
    accounts.identities[platform].expected = '老傅'
    accounts.lastCheck[platform] = {
      platform, profileId: 'one', expected: '老傅', actual: '老傅', accountKey: platform === 'douyin' ? 'dy-1' : null,
      status: 'verified', checkedAt: new Date().toISOString(), reason: '测试',
      evidence: { source: 'platform-page', url: '', title: '', matchedText: '老傅', candidates: ['老傅'] },
    }
  }
  return accounts
}

function work() {
  return {
    id: 'w', revision: 1, episode: 'EP01', title: '标题？', description: '正文。',
    hashtags: ['#AI'], tags: ['AI'], covers: { '16:9': '/c169.png', '4:3': '/c43.png', '3:4': '/c34.png' },
    video: '/v.mp4',
    platforms: {
      youtube: {}, douyin: { hashtags: ['#AI'], collection: '合集' },
      bilibili: { tags: ['AI'], zone: '人工智能', season: '合集' },
      wechat: { hashtags: ['#AI'], shortTitle: '一句短标题', album: '合集' },
      xiaohongshu: { hashtags: ['#AI'], collection: '合集' },
      kuaishou: { hashtags: ['#AI'], collection: '合集' },
    },
  }
}

test('the pre-submit guard is armed for all six calibrated platforms', () => {
  assert.deepEqual([...GUARDED_PLATFORMS], ['douyin', 'bilibili', 'xiaohongshu', 'kuaishou', 'wechat', 'youtube'])
  const accounts = accountsWithIdentity()
  assert.deepEqual(guardExpectedIdentity('douyin', accounts), {
    platform: 'douyin', expected: '老傅', accountKey: 'dy-1',
    homeUrl: 'https://creator.douyin.com/creator-micro/home',
  })
  assert.equal(guardExpectedIdentity('bilibili', accounts).accountKey, null)
  assert.equal(guardExpectedIdentity('wechat', accounts).homeUrl, 'https://channels.weixin.qq.com/platform/post/list')
  assert.equal(guardExpectedIdentity('youtube', accounts).homeUrl, 'https://studio.youtube.com/channel/UC1234567890')
  assert.equal(guardExpectedIdentity('youtube', { ...accounts, defaults: { ...accounts.defaults, youtube: {} } }), null)
  assert.equal(guardExpectedIdentity('douyin', defaultAccounts()), null)
  const stale = accountsWithIdentity()
  stale.identities.douyin.expected = '另一位'
  assert.equal(guardExpectedIdentity('douyin', stale).accountKey, null, 'a record for another expectation must not contribute its key')
})

test('guarded driver scripts carry the read-only guard and still parse', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-guard-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const accounts = accountsWithIdentity()
  for (const platform of PLATFORM_ORDER) {
    const input = buildDriverInput({ work: work(), platform, accounts, spaceId: 7 })
    if (GUARDED_PLATFORMS.includes(platform)) {
      assert.equal(input.expectedIdentity.expected, '老傅', platform)
    } else {
      assert.equal(input.expectedIdentity, null, platform)
    }
    const script = withInput(await readDriverSource(platform), input)
    if (GUARDED_PLATFORMS.includes(platform)) {
      assert.ok(script.includes('__lwbGuardIdentity(task)'), `${platform} must call the guard before submit`)
      assert.ok(script.includes('__lwbGuardSnapshot'), `${platform} must include the snapshot reader`)
    }
    const file = join(dir, `${platform}.mjs`)
    await writeFile(file, script, 'utf8')
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }), `${platform} guard script parse`)
  }
})

test('guard prelude contains only the read-only account snapshot and no submission actions', () => {
  const prelude = buildIdentityGuardPrelude()
  assert.match(prelude, /task\.newPage\(\)/)
  assert.match(prelude, /checkPage\.goto\(cfg\.homeUrl/)
  assert.match(prelude, /checkPage\.close\(\)/)
  assert.doesNotMatch(prelude, /\.click\s*\(|setInputFiles|page\.keyboard|\.type\s*\(|\bPOST\b|XMLHttpRequest/)
  assert.doesNotThrow(() => new Function(prelude))
})

test('each guarded driver calls the account guard before the stage that marks submission', async () => {
  for (const platform of GUARDED_PLATFORMS) {
    const source = await readDriverSource(platform)
    const guard = source.indexOf('__lwbGuardIdentity(task)')
    assert.ok(guard >= 0, platform)
    const marker = platform === 'douyin' ? source.indexOf('await clickPublish(page)')
      : platform === 'kuaishou' ? source.indexOf('const sub = await submit(page)')
        : platform === 'youtube' ? source.indexOf('if (schedule) {')
          : platform === 'wechat' ? source.indexOf('log("STAGE submit")', guard)
            : source.indexOf('log("STAGE submit")')
    assert.ok(marker >= 0, `${platform} submit marker`)
    assert.ok(guard < marker, `${platform}: guard must run before submit is started`)
  }
})

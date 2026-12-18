import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import AccountReviewGateway from '../gateway.mjs'
import { buildReport, runExporter } from '../account-review-engine.mjs'
import { buildReceiptFeedback, parseMappingCsv } from '../account-review-receipts.mjs'

const PACK = dirname(dirname(fileURLToPath(import.meta.url)))
const TEMPLATE = join(PACK, 'engine', 'template')
const PYTHON = process.env.LWB_PYTHON || 'python3'

function visibleHtml(html) {
  const cut = html.indexOf('<script>')
  return cut === -1 ? html : html.slice(0, cut)
}

function pythonAvailable() {
  const result = spawnSync(PYTHON, ['--version'], { encoding: 'utf8' })
  return result.status === 0
}

function python(cwd, args) {
  const result = spawnSync(PYTHON, args, {
    cwd, encoding: 'utf8', timeout: 180_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
  })
  return { ok: result.status === 0, code: result.status, output: `${result.stdout || ''}${result.stderr || ''}`.trim() }
}

function csvLine(cells) {
  return cells.map(value => {
    const raw = String(value ?? '')
    return /[",\n\r]/u.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
  }).join(',')
}

const DOUYIN_HEADER = ['作品ID', '标题', '发布时间', '时长秒', '播放量', '点赞数', '评论数', '分享数', '收藏数', '净涨粉', '播放不可得', '指标完整', '作品状态']
const BILI_HEADER = ['bvid', '标题', '发布', '时长秒', '播放', '点赞', '投币', '收藏', '分享', '评论', '弹幕', '互动量', '涨粉', '状态', '播放不可得', '来源']

function douyinCsv(rows) {
  return '\ufeff' + [
    csvLine(DOUYIN_HEADER),
    ...rows.map(row => csvLine([
      row.id, row.title, row.published, row.duration ?? 60, row.play ?? 1000, row.like ?? 10,
      row.comment ?? 5, row.share ?? 2, row.favorite ?? 4, row.growth ?? 3,
      row.playMissing ?? '', row.completeness ?? '', 2,
    ])),
  ].join('\n') + '\n'
}

function biliCsv(rows) {
  return '\ufeff' + [
    csvLine(BILI_HEADER),
    ...rows.map(row => csvLine([
      row.id, row.title, row.published, row.duration ?? 60, row.play ?? 2000, row.like ?? 20,
      row.coin ?? 5, row.favorite ?? 8, row.share ?? 3, row.comment ?? 4, row.danmaku ?? 2,
      row.interaction ?? 37, row.growth ?? 3, row.status ?? '已发布', row.playMissing ?? '', '数据中心',
    ])),
  ].join('\n') + '\n'
}

async function makeWorkspace(t, { douyin = [], bili = [] } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-m7-feedback-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const project = join(workspace, 'project')
  await cp(TEMPLATE, project, { recursive: true })
  await mkdir(join(project, '报告'), { recursive: true })
  await mkdir(join(workspace, 'state'), { recursive: true })
  if (douyin.length) {
    await mkdir(join(project, '数据', 'douyin'), { recursive: true })
    await writeFile(join(project, '数据', 'douyin', '作品清单.csv'), douyinCsv(douyin), 'utf8')
    await writeFile(join(project, '数据', 'douyin', '账号.json'), JSON.stringify({
      nick: '测试抖音号', follower: 1000, fetched_at: '2026-12-18T00:00:00.000Z', n_works: douyin.length,
    }), 'utf8')
    await writeFile(join(project, '数据', 'douyin', '采集状态.json'), JSON.stringify({ 采集日: '20261218', 快照: '20261218_0000' }), 'utf8')
  }
  if (bili.length) {
    await mkdir(join(project, '数据', 'bili'), { recursive: true })
    await writeFile(join(project, '数据', 'bili', '作品清单.csv'), biliCsv(bili), 'utf8')
    await writeFile(join(project, '数据', 'bili', '账号.json'), JSON.stringify({
      uname: '测试B站号', follower: 45, fetched_at: '2026-12-18T00:00:00.000Z', n_works: bili.length,
    }), 'utf8')
    await writeFile(join(project, '数据', 'bili', '采集状态.json'), JSON.stringify({ 采集日: '20261218', 快照: '20261218_0000' }), 'utf8')
  }
  return { workspace, project }
}

function gatewayFor(workspace) {
  return Object.assign(Object.create(AccountReviewGateway.prototype), {
    ctx: {
      accountReviewScope: { request: operation => operation() },
      accountReviewWorkspace: { workspacePath: workspace },
    },
  })
}

// ---- single-snapshot (首次) data: both platforms, no cross pair, no peers, no L1 detail ----
const firstDouyin = [
  { id: 'dy-a', title: '抖音首采第一条', published: '2026-12-01 12:00:00', play: 5000, like: 50 },
  { id: 'dy-b', title: '抖音首采第二条', published: '2026-12-02 12:00:00', play: 3000, like: 30 },
  { id: 'dy-c', title: '抖音首采第三条', published: '2026-12-03 12:00:00', play: 1000, like: 10 },
]
const firstBili = [
  { id: 'BV-a', title: 'B站首采甲篇', published: '2026-11-20 12:00:00', play: 2000 },
  { id: 'BV-b', title: 'B站首采乙篇', published: '2026-11-21 12:00:00', play: 800 },
]

test('python receipt fingerprint matches Node mappingFingerprint (CJK, quotes, emoji, duplicate content)', async t => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const { project } = await makeWorkspace(t, { douyin: firstDouyin })
  await mkdir(join(project, '数据', '契约'), { recursive: true })
  const mappingCsv = [
    '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
    'C-LONG,bili,BV-long,"长视频, 带逗号",2026-12-10 20:00:00,锚点,,,',
    'C-LONG,douyin,dy-main,🎬 长视频 正片,2026-12-10 20:05:00,标题高置信,0.95,BV-long,',
    'C-LONG,douyin,dy-slice,🎬 长视频 切片,2026-12-11 20:05:00,标题高置信·切片,0.90,BV-long,是',
    'C-OTHER,douyin,dy-other,"另一个""作品""",2026-11-01 10:00:00,单平台,,,',
  ].join('\n')
  await writeFile(join(project, '数据', '契约', '内容映射.csv'), mappingCsv, 'utf8')
  const nodeFingerprint = buildReceiptFeedback({ mapping: parseMappingCsv(mappingCsv), receipts: [], decisions: {} }).mappingFingerprint
  const run = python(project, [join(TEMPLATE, 'scripts', '契约', 'receipt_feedback.py'), project, '--fingerprint'])
  assert.equal(run.ok, true, run.output)
  assert.equal(run.output.trim().split(/\r?\n/u).pop(), nodeFingerprint)
})

test('single-snapshot: overview, douyin, bili, topics and both weekly reports generate with honest empty states', async t => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const { workspace, project } = await makeWorkspace(t, { douyin: firstDouyin, bili: firstBili })

  const overview = await buildReport(workspace, ['overview'])
  assert.equal(overview.ok, true, overview.output)
  assert.match(overview.output, /账号总览\.html 通过/u)
  assert.match(overview.output, /跨平台配对 0 个内容/u)
  const overviewHtml = await readFile(join(project, '报告', '账号总览.html'), 'utf8')
  assert.match(overviewHtml, /本期没有可计算倍数的跨平台同内容配对/u)
  assert.match(overviewHtml, /本期没有对标数据/u)
  assert.match(overviewHtml, /回执反馈与一对多切片地图/u)
  assert.match(overviewHtml, /本期没有已应用的回执反馈/u)
  assert.match(overviewHtml, /本期没有可展示的一对多\/切片关系/u)
  assert.doesNotMatch(visibleHtml(overviewHtml), /\bNone\b/u)
  // No fake zeroed multiplier or fabricated cross-platform conclusion.
  assert.doesNotMatch(overviewHtml, /复更后中位倍数 0\.0/u)
  assert.doesNotMatch(overviewHtml, /同内容跨平台：复更后中位倍数/u)

  const bili = await buildReport(workspace, ['bili'])
  assert.equal(bili.ok, true, bili.output)
  assert.match(bili.output, /平台_B站\.html 通过/u)
  const biliHtml = await readFile(join(project, '报告', '平台_B站.html'), 'utf8')
  assert.match(biliHtml, /本期没有 B站 对标数据/u)
  assert.match(biliHtml, /不填 0、不排名/u)
  assert.match(biliHtml, /回执反馈与切片地图（B站）/u)
  assert.match(biliHtml, /本期没有已应用的回执反馈/u)
  assert.doesNotMatch(visibleHtml(biliHtml), /\bNone\b/u)
  assert.doesNotMatch(biliHtml, /StatisticsError|Traceback/u)

  // 抖音: no peers, no L1 detail, no 90-day review file -> explicit unavailable states.
  const douyin = await buildReport(workspace, ['douyin'])
  assert.equal(douyin.ok, true, douyin.output)
  assert.match(douyin.output, /平台_抖音\.html 通过/u)
  const douyinHtml = await readFile(join(project, '报告', '平台_抖音.html'), 'utf8')
  assert.match(douyinHtml, /位置与差距：本期没有抖音对标数据/u)
  assert.match(douyinHtml, /本期没有抖音 L1 流量来源 \/ 受众画像数据/u)
  assert.match(douyinHtml, /单条复盘\(90天\)：本期没有复盘数据/u)
  assert.match(douyinHtml, /样本不足/u)
  assert.doesNotMatch(visibleHtml(douyinHtml), /\bNone\b/u)
  assert.doesNotMatch(visibleHtml(douyinHtml), /\bnan\b/u)
  assert.doesNotMatch(douyinHtml, /StatisticsError|Traceback/u)
  // The old hardcoded "停更前 0 条 / 停更 0 天 / 28 条" conclusions must not appear.
  assert.doesNotMatch(douyinHtml, /停更前 0 条|停更 0 天|90 天内 28 条|从这 28 条里算出来/u)

  // 选题: three peer tables empty -> explicit empty state, no fabricated topics.
  const topics = await buildReport(workspace, ['topics'])
  assert.equal(topics.ok, true, topics.output)
  assert.match(topics.output, /对标选题报告\.html 通过/u)
  const topicsHtml = await readFile(join(project, '报告', '对标选题报告.html'), 'utf8')
  assert.match(topicsHtml, /本期没有对标数据，无法生成有出处的选题/u)
  assert.match(topicsHtml, /没有对标证据，本期不生成选题/u)
  assert.doesNotMatch(visibleHtml(topicsHtml), /\bNone\b/u)
  assert.doesNotMatch(topicsHtml, /Traceback/u)

  // 周更 / 对标周更: no snapshot directory / no peer config -> explicit empty state, no crash.
  const weeklyReview = await buildReport(workspace, ['weeklyReview'])
  assert.equal(weeklyReview.ok, true, weeklyReview.output)
  assert.match(weeklyReview.output, /全平台账号复盘_\d{8}\.html 通过/u)
  const reportNames = await readdir(join(project, '报告'))
  const weeklyReviewFile = reportNames.find(name => /^全平台账号复盘_\d{8}\.html$/u.test(name))
  assert.ok(weeklyReviewFile, 'weekly review report file written')
  const weeklyReviewHtml = await readFile(join(project, '报告', weeklyReviewFile), 'utf8')
  assert.match(weeklyReviewHtml, /本期没有可用的采集快照/u)
  assert.doesNotMatch(visibleHtml(weeklyReviewHtml), /\bNone\b/u)

  const weeklyPeers = await buildReport(workspace, ['weeklyPeers'])
  assert.equal(weeklyPeers.ok, true, weeklyPeers.output)
  assert.match(weeklyPeers.output, /对标博主数据分析_\d{8}\.html 通过/u)
  const peersFile = (await readdir(join(project, '报告'))).find(name => /^对标博主数据分析_\d{8}\.html$/u.test(name))
  assert.ok(peersFile, 'weekly peers report file written')
  const weeklyPeersHtml = await readFile(join(project, '报告', peersFile), 'utf8')
  assert.match(weeklyPeersHtml, /没有可用快照，本节无法给出本周新片/u)
  assert.doesNotMatch(visibleHtml(weeklyPeersHtml), /\bNone\b/u)

  const factsRun = await runExporter(workspace, 'facts')
  assert.equal(factsRun.ok, true, factsRun.output)
  const facts = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(facts.receiptFeedback.status, 'none')
  assert.equal(facts.receiptFeedback.consumed, false)
  assert.equal(facts.receiptFeedback.appliedCount, 0)
  assert.equal(facts.receiptFeedback.relationSummary.multiWorkContents, 0)
  assert.equal(facts.receiptFeedback.relationSummary.sliceRows, 0)
  assert.equal(facts.receiptFeedback.relationSummary.hasSliceColumn, true)
  assert.equal(facts.receiptFeedback.relationSummary.mappingRows, 5)
  assert.equal(facts.receiptFeedback.appliedCount, 0)

  // Existing performance facts are untouched by the receipt block.
  assert.equal(facts.platforms.douyin.works, 3)
  assert.equal(facts.platforms.bili.works, 2)
  assert.equal(facts.platforms.douyin.playMedian, 3000)
  assert.ok(facts.facts.some(item => item.id === 'receipts.applied' && item.value === 0))
})

test('single-platform first snapshot: overview degrades honestly instead of KeyError + lists receipts', async t => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const { workspace, project } = await makeWorkspace(t, { douyin: firstDouyin })
  const overview = await buildReport(workspace, ['overview'])
  assert.equal(overview.ok, true, overview.output)
  assert.match(overview.output, /账号总览\.html 通过/u)
  const html = await readFile(join(project, '报告', '账号总览.html'), 'utf8')
  assert.match(html, /单平台快照：跨平台总览暂不可得/u)
  assert.match(html, /缺少：B站/u)
  assert.match(html, /回执反馈与一对多切片地图/u)
  assert.match(html, /跨平台同内容倍数/u)
  assert.doesNotMatch(visibleHtml(html), /\bNone\b/u)
  assert.doesNotMatch(html, /KeyError|Traceback/u)

  // bili report with zero B站 rows also builds honestly instead of dividing by zero.
  const bili = await buildReport(workspace, ['bili'])
  assert.equal(bili.ok, true, bili.output)
  assert.match(bili.output, /平台_B站\.html 通过/u)
  const biliHtml = await readFile(join(project, '报告', '平台_B站.html'), 'utf8')
  assert.doesNotMatch(visibleHtml(biliHtml), /\bNone\b/u)
})

test('applied receipt feedback is consumed by overview + facts, keeping slices/one-to-many and performance stats separate', async t => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const { workspace, project } = await makeWorkspace(t, {
    douyin: [
      { id: 'dy-1', title: '长视频一次讲透工作流正片', published: '2026-12-10 20:05:00', play: 1000 },
      { id: 'dy-2', title: '长视频一次讲透工作流切片', published: '2026-12-11 20:05:00', play: 500 },
      { id: 'dy-3', title: '完全不同的单平台作品', published: '2026-11-01 10:00:00', play: 300 },
    ],
    bili: [
      { id: 'BV1', title: '长视频一次讲透工作流', published: '2026-12-10 20:00:00', play: 2000 },
      { id: 'BV2', title: 'B站另一条独有视频', published: '2026-11-25 12:00:00', play: 800 },
    ],
  })
  const gateway = gatewayFor(workspace)
  const mappingFile = join(project, '数据', '契约', '内容映射.csv')
  const worksFile = join(project, '数据', '契约', '统一作品表.csv')
  const feedbackFile = join(workspace, 'state', 'receipt-feedback.json')
  const supplementFile = join(project, '数据', '契约', '回执映射.csv')
  const htmlFile = join(project, '报告', '账号总览.html')

  // First report builds the contract from the raw first snapshot.
  const first = await gateway.buildReport({ kinds: ['overview'] })
  assert.equal(first.ok, true, first.output)
  const mappingBefore = await readFile(mappingFile, 'utf8')
  const worksBefore = await readFile(worksFile, 'utf8')
  const parse = csv => parseMappingCsv(csv)
  const mapping = parse(mappingBefore)
  assert.equal(mapping.length, 5, '4 publicly mapped works + 1 douyin only ... actually 5 rows total')
  assert.equal(mapping.filter(row => row.slice === '是').length, 1)
  assert.equal(new Set(mapping.map(row => row.contentId)).size, 3)
  const sliceRow = mapping.find(row => row.slice === '是')
  const contentId = sliceRow.contentId
  const pair = mapping.filter(row => row.contentId === contentId)
  assert.equal(pair.length, 3, 'one B站 anchor + two 抖音 works (main + slice)')
  const biliAnchor = pair.find(row => row.platform === 'bili')
  assert.ok(biliAnchor)

  const receipts = [
    { runId: 'r-bili', platform: 'bilibili', title: biliAnchor.title, state: 'published', workId: biliAnchor.workId, observedAt: '2026-12-10T12:10:00.000Z' },
    { runId: 'r-dy-slice', platform: 'douyin', title: sliceRow.title, state: 'submitted', observedAt: '2026-12-11T12:10:00.000Z' },
  ]
  const cross = await gateway.receiptCrossCheck({ receipts })
  assert.equal(cross.counts.exact, 1)
  assert.equal(cross.counts.candidates, 1)
  assert.equal(cross.relationSummary.multiWorkContents, 1)
  assert.equal(cross.relationSummary.sliceRows, 1)
  const exact = cross.results.find(row => row.runId === 'r-bili')
  assert.equal(exact.contentId, contentId)
  assert.equal(exact.relatedWorks.length, 3)
  const candidate = cross.results.find(row => row.runId === 'r-dy-slice')
  assert.equal(candidate.status, 'candidate')
  const sliceCandidate = candidate.candidates.find(item => item.workId === sliceRow.workId)
  assert.ok(sliceCandidate, 'the slice candidate must be selectable by its work id')
  assert.equal(sliceCandidate.slice, '是')
  assert.equal(candidate.relatedWorks.length, 3)
  assert.equal(cross.relations.find(item => item.contentId === contentId).workCount, 3)

  // Without a work id the multi-work content is refused; with the work id it confirms that exact slice.
  await assert.rejects(
    gateway.confirmReceiptLink({ runId: 'r-dy-slice', platform: 'douyin', contentId }),
    /多条平台作品/u,
  )
  await gateway.confirmReceiptLink({ runId: 'r-bili', platform: 'bilibili', contentId, workId: biliAnchor.workId })
  const confirmed = await gateway.confirmReceiptLink({ runId: 'r-dy-slice', platform: 'douyin', contentId, workId: sliceRow.workId })
  assert.equal(confirmed.decision.mappingWorkId, sliceRow.workId)
  const afterConfirm = await readFile(mappingFile, 'utf8')
  assert.equal(afterConfirm, mappingBefore, 'confirming never rewrites 内容映射.csv')

  const applied = await gateway.applyReceiptLinks({ receipts })
  assert.equal(applied.counts.applied, 2)
  assert.equal(applied.counts.invalid, 0)
  const appliedSlice = applied.applied.find(row => row.runId === 'r-dy-slice')
  assert.equal(appliedSlice.workId, sliceRow.workId)
  assert.equal(appliedSlice.slice, '是')
  assert.equal(appliedSlice.contentWorkCount, 3)
  assert.equal(appliedSlice.relatedWorks.length, 3)
  const sliceLine = applied.supplementCsv.replace(/^\ufeff/u, '').trimEnd().split('\n').find(line => line.startsWith(`${contentId},douyin,${sliceRow.workId},`))
  assert.match(sliceLine, /,是,bili:.*; douyin:.*; douyin:/u)
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore, 'apply never rewrites 内容映射.csv')

  // Rebuilding the report regenerates the same mapping (fingerprint stays valid) and consumes feedback.
  const built = await gateway.buildReport({ kinds: ['overview'] })
  assert.equal(built.ok, true, built.output)
  assert.match(built.output, /账号总览\.html 通过/u)
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore, 'contract rebuild from the same snapshot keeps 内容映射.csv identical')
  assert.equal(await readFile(worksFile, 'utf8'), worksBefore, '统一作品表.csv is not polluted by receipt feedback')

  const html = await readFile(htmlFile, 'utf8')
  assert.match(html, /已消费 2 条人工确认的回执反馈（全平台）/u)
  assert.match(html, /回执显示已公开/u)
  assert.match(html, /未确认已公开/u)
  assert.match(html, /人工确认来源：human-confirmed（2\/2 条）/u)
  assert.match(html, /能证明/u)
  assert.match(html, /不能证明/u)
  assert.match(html, /已提交（待核实）/u)
  assert.match(html, /一对多与切片地图/u)
  assert.match(html, /\[切片\]/u)
  assert.match(html, /关联平台作品（全部列出）/u)
  assert.match(html, /同一内容多条平台作品 1 个，切片行 1 条/u)
  for (const work of pair) assert.ok(html.includes(work.workId), `relation map must list ${work.workId}`)
  assert.match(html, /不能证明播放、点赞、评论、涨粉等表现数据/u)
  assert.doesNotMatch(visibleHtml(html), /\bNone\b/u)
  assert.doesNotMatch(visibleHtml(html), /\bNaN\b/u)

  const facts = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(facts.receiptFeedback.status, 'applied')
  assert.equal(facts.receiptFeedback.consumed, true)
  assert.equal(facts.receiptFeedback.appliedCount, 2)
  assert.equal(facts.receiptFeedback.stateCounts.published, 1)
  assert.equal(facts.receiptFeedback.stateCounts.submitted, 1)
  assert.equal(facts.receiptFeedback.relationSummary.multiWorkContents, 1)
  assert.equal(facts.receiptFeedback.relationSummary.sliceRows, 1)
  const relation = facts.receiptFeedback.relations.find(item => item.contentId === contentId)
  assert.equal(relation.workCount, 3)
  assert.equal(relation.sliceCount, 1)
  assert.equal(relation.receipts.length, 2)
  const factSlice = facts.receiptFeedback.rows.find(row => row.runId === 'r-dy-slice')
  assert.equal(factSlice.workId, sliceRow.workId)
  assert.equal(factSlice.slice, '是')
  assert.equal(factSlice.receiptState, 'submitted')
  assert.equal(factSlice.source, 'human-confirmed')
  assert.ok(factSlice.cannotProve.some(line => line.includes('不等于已公开')))
  assert.ok(facts.facts.find(item => item.id === 'receipts.applied').value === 2)
  assert.ok(facts.facts.find(item => item.id === 'receipts.published').value === 1)
  assert.ok(facts.facts.find(item => item.id === 'receipts.notPublished').value === 1)
  assert.ok(facts.facts.find(item => item.id === 'receipts.slices').value === 1)
  assert.ok(facts.facts.find(item => item.id === 'receipts.oneToMany').value === 1)
  // Performance statistics still come from the unified table only.
  assert.equal(facts.platforms.douyin.works, 3)
  assert.equal(facts.platforms.douyin.playSum, 1800)
  assert.equal(facts.platforms.bili.works, 2)

  // ---- stale: mapping changed after apply -> feedback is visibly not consumed ----
  const changedMapping = mappingBefore.trimEnd() + '\nC-NEW,douyin,dy-new,新增的一条映射,2026-12-16 10:00:00,单平台,,,\n'
  await writeFile(mappingFile, changedMapping, 'utf8')
  const staleFactsRun = await runExporter(workspace, 'facts')
  assert.equal(staleFactsRun.ok, true, staleFactsRun.output)
  const staleFacts = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(staleFacts.receiptFeedback.status, 'stale')
  assert.equal(staleFacts.receiptFeedback.consumed, false)
  assert.equal(staleFacts.receiptFeedback.appliedCount, 0)
  assert.equal(staleFacts.receiptFeedback.storedAppliedCount, 2)
  assert.ok(staleFacts.receiptFeedback.reasons.some(line => line.includes('内容映射')))
  assert.ok(staleFacts.warnings.some(line => line.includes('过期')))
  assert.equal(staleFacts.facts.find(item => item.id === 'receipts.applied').value, 0)

  const staleReport = python(project, ['scripts/报告/build_report.py', '--only', 'overview', '--skip-contract'])
  assert.equal(staleReport.ok, true, staleReport.output)
  const staleHtml = await readFile(htmlFile, 'utf8')
  assert.match(staleHtml, /已应用的回执反馈已过期，本期不消费/u)
  assert.match(staleHtml, /已应用回执反馈因过期\/不一致未被消费/u)
  assert.doesNotMatch(staleHtml, /已消费 2 条人工确认的回执反馈/u)
  assert.doesNotMatch(visibleHtml(staleHtml), /\bNone\b/u)

  // Restore the mapping: the same applied feedback becomes valid again.
  await writeFile(mappingFile, mappingBefore, 'utf8')
  assert.equal((await runExporter(workspace, 'facts')).ok, true)
  const restored = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(restored.receiptFeedback.status, 'applied')
  assert.equal(restored.receiptFeedback.appliedCount, 2)

  // ---- inconsistent: supplement CSV missing / feedback row tampered -> not consumed ----
  const supplementBefore = await readFile(supplementFile, 'utf8')
  await unlink(supplementFile)
  assert.equal((await runExporter(workspace, 'facts')).ok, true)
  const missingSupplement = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(missingSupplement.receiptFeedback.status, 'inconsistent')
  assert.equal(missingSupplement.receiptFeedback.consumed, false)
  assert.equal(missingSupplement.receiptFeedback.appliedCount, 0)
  assert.ok(missingSupplement.receiptFeedback.reasons.some(line => line.includes('回执映射.csv')))
  const inconsistentReport = python(project, ['scripts/报告/build_report.py', '--only', 'overview', '--skip-contract'])
  assert.equal(inconsistentReport.ok, true, inconsistentReport.output)
  const inconsistentHtml = await readFile(htmlFile, 'utf8')
  assert.match(inconsistentHtml, /不一致，本期不消费/u)
  assert.doesNotMatch(inconsistentHtml, /已消费 2 条人工确认的回执反馈/u)

  await writeFile(supplementFile, supplementBefore, 'utf8')
  const feedbackText = await readFile(feedbackFile, 'utf8')
  const tampered = JSON.parse(feedbackText)
  tampered.applied[0].workId = 'BV-not-in-mapping'
  await writeFile(feedbackFile, JSON.stringify(tampered, null, 2) + '\n', 'utf8')
  assert.equal((await runExporter(workspace, 'facts')).ok, true)
  const tamperedFacts = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
  assert.equal(tamperedFacts.receiptFeedback.status, 'inconsistent')
  assert.equal(tamperedFacts.receiptFeedback.appliedCount, 0)
  assert.ok(tamperedFacts.receiptFeedback.reasons.some(line => line.includes('对不上') || line.includes('找不到')))
  await writeFile(feedbackFile, feedbackText, 'utf8')
})

// A multi-experiment handoff must read as one episode, without inventing
// counts for media or metrics the source never provided.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('the client factory still loads after the multi-evidence card', () => {
  let definition = null
  new Function('window', source)({ __ModuleLoader__: { load: (value) => { definition = value } } })
  assert.ok(definition, 'client must register with the module loader')
  const fakeReact = { createElement: () => null }
  const exported = definition.factory((name) => (name === 'react' ? fakeReact : { ui: { api: () => null } }))
  assert.deepEqual(exported.inject, ['lwbPackClient'])
  assert.equal(typeof exported.apply, 'function')
})

const helperStart = source.indexOf('    /* multi-evidence helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function MultiEvidencePanel(')
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure evidence helpers must stay extractable')
const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return { multiEvidenceView, evidenceMetricText, evidenceStatus };`)()

function detail(evidence, assets = {}) {
  return {
    facts: JSON.stringify({ values: {}, prices: [0, 0, 0], runs: {}, expect: {}, evidence }),
    assets: JSON.stringify(assets),
  }
}

const experiments = [
  {
    id: 'task-1',
    version: 'v1',
    title: '缓存命中题',
    question: { title: '解释缓存命中', prompt: '比较两轮缓存读写。' },
    runs: [
      {
        id: 'run-1',
        model: { model: '模型甲' },
        status: 'succeeded',
        first: { tokens: { uncachedInput: 10, output: 2, cacheRead: 6, cacheWrite: 1 } },
        cumulative: { tokens: { output: 600 } },
        artifacts: ['trace.json'],
        answer: '模型甲的原始回答。',
      },
      {
        id: 'run-2',
        model: '模型乙',
        status: 'failed',
        artifacts: [],
        answer: '失败时的原始记录。',
      },
    ],
  },
  {
    id: 'task-2',
    version: 'v2',
    title: '取消题',
    question: { title: '中途取消', prompt: '用户取消后是否保留上下文？' },
    runs: [
      {
        id: 'run-3',
        model: { id: '模型甲' },
        status: 'cancelled',
        first: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
        cumulative: { total: 12 },
        artifacts: ['screen.mp4'],
        answer: '',
      },
    ],
  },
]

const media = [
  { taskId: 'task-1', runId: 'run-1', path: 'media/run-1.mp4', bytes: 10, sha256: 'a'.repeat(64), alias: '录屏甲' },
  { taskId: 'task-2', runId: 'run-3', path: 'media/run-3.mp4', bytes: 20, sha256: 'b'.repeat(64), alias: '录屏乙' },
]

test('the summary counts questions, models, linked videos and pending footage', () => {
  const view = helpers.multiEvidenceView(detail({ experiments, media }, {
    '录屏甲': { file: 'run-1.mp4', title: '录屏甲' },
  }))
  assert.ok(view, 'an explicit experiments array activates the card')
  assert.deepEqual(view.experiments.map((exp) => exp.title), ['缓存命中题', '取消题'], 'source order is the question order')
  assert.equal(view.runCount, 3)
  assert.equal(view.modelCount, 2, 'the same model is counted once across questions')
  assert.equal(view.failed, 1)
  assert.equal(view.cancelled, 1)
  assert.equal(view.mediaCount, 2)
  assert.equal(view.linkedVideos, 1, 'only media with a real asset is linked')
  assert.equal(view.brokenMedia, 1, 'a media record whose asset is missing is called out')
  assert.equal(view.pending, 2, 'a run whose only alias has no asset is not covered either')
  assert.equal(view.brokenRuns, 1, 'and is reported as needing a check, not as missing footage')
  assert.equal(view.orphanMedia, 0)

  const [first, second] = view.experiments
  assert.equal(first.runs[0].model.label, '模型甲')
  assert.equal(first.runs[0].status.label, '成功')
  assert.match(first.runs[0].firstText, /合计 19/u, 'first-round tokens are shown on their own')
  assert.match(first.runs[0].cumulativeText, /输出 600/u, 'cumulative tokens are shown separately')
  assert.equal(first.runs[0].media[0].alias, '录屏甲')
  assert.equal(first.runs[0].media[0].linked, true)
  assert.equal(first.runs[1].status.label, '失败')
  assert.ok(first.runs[1].missing.includes('首轮数据未提供'))
  assert.ok(first.runs[1].missing.includes('待补画面'))
  assert.equal(second.runs[0].status.label, '取消')
  assert.equal(second.runs[0].answer, '（空回答）')
  assert.ok(second.runs[0].missing.includes('原始回答为空'))
  assert.match(second.runs[0].firstText, /合计 0/u, 'a provided zero is displayed as zero')
  assert.equal(second.runs[0].media[0].linked, false, 'the missing asset is not reported as linked')
  assert.ok(second.runs[0].missing.includes('素材未找到'))
})

test('artifacts are listed but never counted as footage', () => {
  const view = helpers.multiEvidenceView(detail({ experiments, media }, {
    '录屏甲': { file: 'run-1.mp4' },
  }))
  const cancelled = view.experiments[1].runs[0]
  assert.deepEqual(cancelled.artifacts, ['screen.mp4'])
  assert.equal(view.mediaCount, 2, 'the mp4 artifact did not become a third media record')
  assert.equal(view.linkedVideos, 1, 'artifacts do not increase the linked-video count')
  assert.equal(view.pending, 2, 'artifacts never satisfy the uncovered run either')
})

test('a missing media list is unknown, not zero', () => {
  const view = helpers.multiEvidenceView(detail({ experiments }))
  assert.ok(view)
  assert.equal(view.mediaProvided, false)
  assert.equal(view.linkedVideos, null)
  assert.equal(view.pending, null)
  assert.equal(view.brokenMedia, null)
  assert.ok(view.experiments[0].runs[0].missing.includes('视频关联未提供'))
})

test('media that belongs to no selected run is not linked into this episode', () => {
  const view = helpers.multiEvidenceView(detail({
    experiments,
    media: [...media, { taskId: 'other', runId: 'run-x', path: 'media/x.mp4', alias: '无关录屏' }],
  }, {
    '录屏甲': { file: 'run-1.mp4' },
    '无关录屏': { file: 'x.mp4' },
  }))
  assert.equal(view.orphanMedia, 1)
  assert.equal(view.linkedVideos, 1, 'the unrelated asset is excluded')
})

const singleExperiment = [{
  id: 'task-single',
  title: '单轮画面题',
  question: { title: '单轮画面' },
  runs: [{
    id: 'run-single',
    model: '模型甲',
    status: 'succeeded',
    first: { tokens: { output: 1 } },
    cumulative: { tokens: { output: 2 } },
    answer: '单轮回答',
  }],
}]

const singleMedia = [{
  taskId: 'task-single', runId: 'run-single', path: 'media/single.mp4',
  bytes: 10, sha256: 'a'.repeat(64), alias: '单轮录屏',
}]

test('a single broken alias no longer counts as coverage', () => {
  const view = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media: singleMedia }, {}))
  assert.equal(view.linkedVideos, 0)
  assert.equal(view.brokenMedia, 1)
  assert.equal(view.pending, 1, 'the only run is uncovered')
  assert.equal(view.brokenRuns, 1, 'its media record is 待核对, not 画面已齐')
  const run = view.experiments[0].runs[0]
  assert.equal(run.media[0].status, 'missing')
  assert.equal(run.media[0].problem, '素材未找到')
  assert.ok(run.missing.includes('素材未找到'))
})

test('one valid video covers its run while broken aliases stay visible', () => {
  const media = [
    { taskId: 'task-single', runId: 'run-single', path: 'media/a.mp4', bytes: 10, sha256: 'a'.repeat(64), alias: '好的录屏' },
    { taskId: 'task-single', runId: 'run-single', path: 'media/b.mp4', bytes: 10, sha256: 'b'.repeat(64), alias: '缺的录屏' },
    { taskId: 'task-single', runId: 'run-single', path: 'media/c.mp4', bytes: 10, sha256: 'c'.repeat(64), alias: '换过的录屏' },
  ]
  const view = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media }, {
    '好的录屏': { file: 'media/a.mp4', title: '好的录屏' },
    '换过的录屏': { file: 'media/c.mp4', title: '换过的录屏', origin: { kind: 'experiment-video', sha256: '0'.repeat(64) } },
  }))
  assert.equal(view.pending, 0, 'one resolvable video is enough for the run')
  assert.equal(view.brokenRuns, 0)
  assert.equal(view.linkedVideos, 1, 'only the resolvable record is linked')
  assert.equal(view.brokenMedia, 2, 'a missing alias and a hash mismatch stay counted as 待核对')
  const run = view.experiments[0].runs[0]
  assert.equal(run.media.find((item) => item.alias === '好的录屏').status, 'ok')
  assert.equal(run.media.find((item) => item.alias === '缺的录屏').status, 'missing')
  assert.equal(run.media.find((item) => item.alias === '换过的录屏').status, 'hash')
  assert.ok(run.missing.includes('另有画面关联待核对'))
  assert.ok(run.missing.includes('素材未找到'))
})

test('an unknown asset table is not the same as a known, empty one', () => {
  const facts = JSON.stringify({
    values: {}, prices: [0, 0, 0], runs: {}, expect: {},
    evidence: { experiments: singleExperiment, media: singleMedia },
  })
  const unknown = helpers.multiEvidenceView({ facts })
  assert.equal(unknown.assetsKnown, false)
  assert.equal(unknown.linkedVideos, null, 'unknown assets never become zero links')
  assert.equal(unknown.pending, null, 'and never claim 画面已齐')
  assert.equal(unknown.brokenRuns, null)
  assert.equal(unknown.experiments[0].runs[0].media[0].status, 'unknown')
  assert.ok(unknown.experiments[0].runs[0].missing.includes('画面关联待核对'))

  const empty = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media: singleMedia }, {}))
  assert.equal(empty.assetsKnown, true)
  assert.equal(empty.linkedVideos, 0)
  assert.equal(empty.pending, 1, 'a known empty table means the alias truly has no entry')
  assert.ok(empty.experiments[0].runs[0].missing.includes('素材未找到'))
})

test('old samples without a recorded hash are not accused of being swapped', () => {
  const view = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media: singleMedia }, {
    '单轮录屏': { file: 'media/single.mp4', title: '单轮录屏' },
  }))
  const item = view.experiments[0].runs[0].media[0]
  assert.equal(item.status, 'ok', 'a missing asset hash is normal for old native samples')
  assert.equal(item.linked, true)
  assert.equal(view.pending, 0)
})

test('an image or a mismatched hash is not a usable video association', () => {
  const image = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media: singleMedia }, {
    '单轮录屏': { file: 'media/cover.png', kind: 'image' },
  }))
  assert.equal(image.experiments[0].runs[0].media[0].status, 'not-video')
  assert.equal(image.pending, 1)

  const swapped = helpers.multiEvidenceView(detail({ experiments: singleExperiment, media: singleMedia }, {
    '单轮录屏': { file: 'media/single.mp4', origin: { kind: 'experiment-video', sha256: '0'.repeat(64) } },
  }))
  assert.equal(swapped.experiments[0].runs[0].media[0].status, 'hash')
  assert.equal(swapped.pending, 1)
  assert.ok(swapped.experiments[0].runs[0].missing.includes('画面关联待核对'))
})

test('the old single-experiment evidence shape keeps the original page', () => {
  assert.equal(helpers.multiEvidenceView(detail({
    task: 'task',
    version: 'v1',
    runs: [{ id: 'run', model: { model: 'test' } }],
  })), null)
})

test('metrics never turn absent or unreadable values into a number', () => {
  assert.equal(helpers.evidenceMetricText(undefined), null)
  assert.equal(helpers.evidenceMetricText(null), null)
  assert.equal(helpers.evidenceMetricText({}), null)
  assert.match(helpers.evidenceMetricText({ tokens: { output: 0 } }), /合计 0/u)
  assert.equal(helpers.evidenceStatus(undefined).label, '状态未提供')
  assert.equal(helpers.evidenceStatus('cancelled').label, '取消')
})

test('the studio page puts the evidence summary above the fold and links to recording', () => {
  for (const needle of [
    "data-multi-evidence",
    '本期证据 · 多题合并',
    '来自 ${view.experiments.length} 道题',
    '已关联视频',
    '待补画面',
    '首轮',
    '累计',
    '原始回答',
    '视频素材',
    '缺项',
    '失败',
    '取消',
    '补画面 / 录屏',
    "setStage('evidence')",
    "getElementById('rf-evidence-recording')",
    "data-recording-panel",
    '不视为录屏',
    '不会按 0 推断',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
  assert.match(source, /evidenceView \? h\(MultiEvidencePanel/u, 'the card renders only when the handoff parsed')
  assert.match(source, /h\('details', \{ className: 'rf-advanced', 'data-multi-evidence-details': 'true' \}/u,
    'the per-question detail is folded by default')
})

test('the manual picker stays folded until its entry is clicked', () => {
  const panelStart = source.indexOf('    function MultiEvidencePanel(')
  const panelEnd = source.indexOf('    function RecordingPanel(')
  assert.ok(panelStart >= 0 && panelEnd > panelStart)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const React = { useState: (initial) => [initial, () => {}] }
  const footage = {
    mediaProvided: true,
    assetsKnown: true,
    videos: [{ alias: '内部别名', file: 'media/interview-clip.mp4', title: 'interview-clip.mp4' }],
    questions: [{ id: 'task-a', title: '第一题', runs: [{ id: 'run-a', label: '模型甲', status: '成功', mediaCount: 0 }] }],
    manualLinks: [{
      taskId: 'task-a', runId: 'run-a', alias: '内部别名', file: 'media/interview-clip.mp4',
      videoLabel: 'interview-clip.mp4', title: '第一题', model: '模型甲',
    }],
  }
  const panels = new Function('h', 'Chip', 'React', 'footageLinkView', `${source.slice(panelStart, panelEnd)}
    return { MultiEvidencePanel, FootageLinkPanel };`)(h, () => null, React, () => footage)
  const view = {
    experiments: [{ key: '0', title: '第一题', prompt: '', question: true, missing: [], runs: [] }],
    modelCount: 1, unlabeledModels: 0, mediaProvided: true, assetsKnown: true,
    linkedVideos: 0, mediaCount: 0, brokenMedia: 0, orphanMedia: 0,
    pending: 1, brokenRuns: 0, runCount: 1, failed: 0, cancelled: 0,
  }
  const nodes = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    nodes.push(node)
    walk(node.children)
  }
  const textOf = (node) => typeof node === 'string'
    ? node
    : (Array.isArray(node) ? node.map(textOf).join('') : (node?.children || []).map(textOf).join(''))

  let toggles = 0;
  walk(panels.MultiEvidencePanel({
    view, onFillMissing: () => {}, manualOpen: false, onToggleManual: () => { toggles += 1 },
  }))
  const closed = nodes.find((node) => node.props['data-footage-toggle'])
  assert.ok(closed)
  assert.equal(closed.props['aria-expanded'], 'false', 'the folded entry advertises its state')
  assert.equal(textOf(closed), '手动选画面', 'the entry is a short label, not the whole form')
  closed.props.onClick()
  assert.equal(toggles, 1, 'clicking the entry is what opens the form')

  nodes.length = 0
  walk(panels.MultiEvidencePanel({
    view, onFillMissing: () => {}, manualOpen: true, onToggleManual: () => {},
  }))
  assert.equal(textOf(nodes.find((node) => node.props['data-footage-toggle'])), '收起选择')

  nodes.length = 0
  walk(panels.FootageLinkPanel({ view, detail: {}, busy: false, onLink: () => {}, onUnlink: () => {} }))
  const allText = nodes.map(textOf).join('\n')
  for (const label of ['选哪道题', '哪个模型', '用哪段视频', '用这段视频补画面']) {
    assert.ok(allText.includes(label), `the form should say ${label}`)
  }
  assert.match(allText, /选哪道题，哪个模型，用哪段视频/u)
  assert.doesNotMatch(allText, /自动证据|落地/u)
  const videoOption = nodes.find((node) => node.type === 'option' && textOf(node).includes('interview-clip.mp4'))
  assert.ok(videoOption)
  assert.equal(videoOption.children[0], 'interview-clip.mp4 · media/interview-clip.mp4',
    'the file name leads; the alias is only in the option detail')
  assert.match(videoOption.props.title, /别名：内部别名/u)
})
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { SemanticError } from '../engine/semantic.mjs'

const SCRIPT = `### 开场
[a] 先看新版录屏的界面。
[b] 再看操作细节。
### 第一题
[c] 两个版本放在一起对比。
[d] 最后给出结论。
`

const OLD_SHOTS = [
  { line: 'a', layout: '全屏', sources: [{ id: '旧版录屏' }], rationale: '旧草案第一镜', confidence: 'medium' },
  { line: 'c', layout: '全屏', sources: [{ id: '封面图' }], rationale: '旧草案第二镜', confidence: 'medium' },
]

const PROPOSAL = {
  schema: 'lwb.review-film.storyboard-draft/1',
  source: 'auto',
  status: 'proposed',
  summary: '旧确定性草案',
  chapters: [
    { index: 0, name: '开场', lines: 2, shotCount: 1, confidence: 'medium', approved: false },
    { index: 1, name: '第一题', lines: 2, shotCount: 1, confidence: 'medium', approved: false },
  ],
  approvedChapters: [],
  exceptions: [],
  shots: OLD_SHOTS,
}

const VALID_ANSWER = JSON.stringify({
  summary: '优先用新版录屏，对比处左右并排。',
  shots: [
    {
      line: 'a', layout: '全屏', sources: [{ id: '新版录屏', in: '开场' }],
      rationale: '开场先交代新版界面。', confidence: 'high',
    },
    {
      line: 'c', layout: '左右', sources: [{ id: '新版录屏', in: 12.3 }, { id: '旧版录屏', in: 4 }],
      rationale: '两个版本在同一句话并排对照。', confidence: 'medium',
    },
  ],
})

function messageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((item) => (typeof item === 'string' ? item : item?.text ?? '')).join('')
}

/**
 * A minimal fake of the host seam: `ctx.on('session/event')` observers and a
 * `scope.withAgent` child that emits one tool-less turn. No model, no network.
 */
function turnHost(answer, { context, unavailable = null, reason = 'completed', noSeam = false } = {}) {
  const observers = []
  const prompts = []
  let agentOptions = null
  let agentSignal = null
  const ctx = {
    on(type, handler) {
      if (type !== 'session/event') return () => {}
      observers.push(handler)
      return () => {
        const index = observers.indexOf(handler)
        if (index >= 0) observers.splice(index, 1)
      }
    },
  }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
  }
  if (!noSeam) {
    scope.withAgent = async (operation, signal, options) => {
      agentOptions = options
      agentSignal = signal
      if (unavailable) throw unavailable
      let seq = 0
      const agent = {
        id: 'semantic-child-session',
        session: { get seq() { return seq } },
        followup: (message) => {
          prompts.push(messageText(message.content))
          seq += 1
          const reply = typeof answer === 'function' ? answer(message) : answer
          if (reply !== null && reply !== undefined) {
            for (const observer of observers) {
              observer({ id: agent.id }, {
                type: 'assistant/message',
                seq,
                data: { message: { content: [{ type: 'text', text: reply }] } },
              })
            }
          }
          for (const observer of observers) {
            observer({ id: agent.id }, { type: 'turn/end', seq: seq + 1, data: { reason: { kind: reason } } })
          }
        },
        whenIdle: async () => {},
      }
      return operation(agent)
    }
  }
  return {
    ctx,
    scope,
    prompts,
    options: () => agentOptions,
    signal: () => agentSignal,
  }
}

function gatewayFor(store, host) {
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    on: host.ctx.on,
    reviewFilmScope: host.scope,
    reviewFilmStore: store,
    reviewFilmRuns: { active: () => false },
    reviewFilmDoctor: async () => ({}),
  }
  return gateway
}

/**
 * Seed a real episode directory with a cached media probe so no ffprobe,
 * browser or render is involved. The cache layout mirrors `analyze.mjs`.
 */
async function seedEpisode(t, { storyboard = true, proposal = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rf-semantic-gateway-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('AI 选镜集成')
  const id = created.id
  const withScript = await store.saveScript(id, SCRIPT, created.revision)
  const episodeDir = store.episodeDir(id)
  await mkdir(join(episodeDir, 'media'), { recursive: true })
  await mkdir(join(episodeDir, 'build', 'thumbs'), { recursive: true })

  const definitions = [
    {
      alias: '新版录屏', file: 'media/new.mp4', kind: 'video', duration: 40,
      marks: { 开场: 2.5 }, autoMarks: { 对比: 12.3 }, digest: 'a'.repeat(64),
    },
    {
      alias: '旧版录屏', file: 'media/old.mp4', kind: 'video', duration: 30,
      marks: {}, autoMarks: { 老界面: 4 }, digest: 'b'.repeat(64),
    },
    {
      alias: '封面图', file: 'media/cover.png', kind: 'image',
      marks: {}, autoMarks: {}, digest: 'c'.repeat(64),
    },
  ]
  const assets = {}
  const cached = {}
  for (const definition of definitions) {
    const path = join(episodeDir, definition.file)
    await writeFile(path, `fake media for ${definition.alias}`)
    const info = await stat(path)
    assets[definition.alias] = { file: definition.file, title: definition.alias, marks: definition.marks }
    cached[definition.alias] = {
      file: definition.file,
      size: info.size,
      mtimeMs: info.mtimeMs,
      kind: definition.kind,
      width: 1600,
      height: 900,
      ...(definition.kind === 'video' ? { fps: 60, duration: definition.duration } : {}),
      sha256: definition.digest,
      autoMarks: definition.autoMarks,
    }
    await writeFile(join(episodeDir, 'build', 'thumbs', `${definition.alias}-${definition.digest.slice(0, 8)}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
  }
  await writeFile(join(episodeDir, 'build', 'media.json'), JSON.stringify(cached, null, 2))

  let current = await store.saveAssets(id, JSON.stringify(assets, null, 2), withScript.revision)
  if (storyboard) {
    current = await store.saveStoryboard(id, JSON.stringify({ shots: OLD_SHOTS }), current.revision)
  }
  if (proposal) await store.saveProposal(id, PROPOSAL)
  const project = await store.readProject(id)
  assert.equal(project.episode.revision, current.revision)
  return { root, store, id, revision: project.episode.revision }
}

function withContext(root, answer, options = {}) {
  return turnHost(answer, { context: { workspacePath: root }, ...options })
}

test('a fake scene model returns a model suggestion without touching the storyboard or proposal', async (t) => {
  const seed = await seedEpisode(t)
  const host = withContext(seed.root, VALID_ANSWER)
  const gateway = gatewayFor(seed.store, host)
  const before = await seed.store.readProject(seed.id)
  const beforeProposal = await seed.store.readProposal(seed.id)
  assert.equal(await seed.store.readSuggestion(seed.id), null)

  const result = await gateway.suggestStoryboard({ id: seed.id })
  const suggestion = result.suggestion
  assert.equal(suggestion.schema, 'lwb.review-film.storyboard-suggestion/1')
  assert.equal(suggestion.source, 'model')
  assert.equal(suggestion.status, 'suggested')
  assert.equal(suggestion.baseRevision, before.episode.revision)
  assert.equal(suggestion.shots.length, 2)
  assert.equal(suggestion.chapters.every((chapter) => chapter.approved === false), true)
  assert.equal(suggestion.stats.high, 1)
  assert.equal(suggestion.stats.medium, 1)

  const after = await seed.store.readProject(seed.id)
  assert.deepEqual(after.storyboard, before.storyboard, 'suggestion must not become the storyboard')
  assert.equal(after.episode.revision, before.episode.revision, 'suggestion creation is not an episode edit')
  assert.deepEqual(await seed.store.readProposal(seed.id), beforeProposal, 'the deterministic proposal stays separate')

  const loaded = await gateway.getEpisode({ id: seed.id })
  assert.equal(loaded.suggestion.status, 'suggested')
  assert.equal(loaded.plan.shots.length, 2)
  assert.equal(loaded.plan.shots[0].sources[0].id, '旧版录屏', 'plan still uses the confirmed storyboard, not the suggestion')

  assert.equal(host.prompts.length, 1)
  const prompt = host.prompts[0]
  assert.match(prompt, /先看新版录屏的界面/u)
  assert.match(prompt, /"开场"/u)
  assert.match(prompt, /"auto":\[\{"name":"对比","at":12\.3\}\]/u)
  assert.match(prompt, /"draft":/u)
  assert.equal(prompt.includes(seed.root), false, 'workspace path must not be sent')
  assert.equal(prompt.includes('media/new.mp4'), false, 'media paths must not be sent')
  assert.equal(prompt.includes('"file"'), false)
  assert.equal(prompt.includes('sha256'), false)
  assert.equal(prompt.includes('thumb'), false)
  assert.equal(prompt.includes('base64'), false)

  const options = host.options()
  assert.equal(options.policy.tools, 'none')
  assert.match(options.policy.system, /只输出一个 JSON 对象/u)
  assert.equal(options.agentOptions, undefined, 'the host default scene model route is used')
})

test('invalid JSON, invalid shots, empty output and an unavailable model leave previous state intact', async (t) => {
  const seed = await seedEpisode(t)
  const first = await gatewayFor(seed.store, withContext(seed.root, VALID_ANSWER)).suggestStoryboard({ id: seed.id })
  assert.equal(first.suggestion.status, 'suggested')
  const savedSuggestion = await seed.store.readSuggestion(seed.id)
  const savedProject = await seed.store.readProject(seed.id)

  const rejected = [
    ['SEMANTIC_INVALID_JSON', '{not json'],
    ['SEMANTIC_INVALID', JSON.stringify({
      summary: '引用不存在素材',
      shots: [{
        line: 'a', layout: '全屏', sources: [{ id: '不存在' }],
        rationale: '坏引用。', confidence: 'high',
      }],
    })],
    ['SEMANTIC_EMPTY', null],
  ]
  for (const [code, answer] of rejected) {
    const gateway = gatewayFor(seed.store, withContext(seed.root, answer))
    await assert.rejects(gateway.suggestStoryboard({ id: seed.id }), (error) => {
      assert.ok(error instanceof SemanticError)
      assert.equal(error.code, code)
      return true
    })
    assert.deepEqual(await seed.store.readSuggestion(seed.id), savedSuggestion, `${code} must not overwrite the previous suggestion`)
    assert.deepEqual((await seed.store.readProject(seed.id)).storyboard, savedProject.storyboard)
  }

  const unavailable = gatewayFor(seed.store, withContext(seed.root, null, {
    unavailable: new Error('尚未选择场景任务模型，请在“设置 → 场景任务默认模型”中完成配置。'),
  }))
  await assert.rejects(unavailable.suggestStoryboard({ id: seed.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_UNAVAILABLE')
    assert.match(error.message, /场景任务默认模型/u)
    return true
  })
  const noSeam = gatewayFor(seed.store, withContext(seed.root, null, { noSeam: true }))
  await assert.rejects(noSeam.suggestStoryboard({ id: seed.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_UNAVAILABLE')
    return true
  })
  const maxTokens = gatewayFor(seed.store, withContext(seed.root, VALID_ANSWER, { reason: 'max-tokens' }))
  await assert.rejects(maxTokens.suggestStoryboard({ id: seed.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_TURN')
    assert.match(error.message, /max-tokens/u)
    return true
  })
  assert.deepEqual(await seed.store.readSuggestion(seed.id), savedSuggestion)
  assert.deepEqual((await seed.store.readProject(seed.id)).storyboard, savedProject.storyboard)
})

test('only an explicit apply writes the suggestion; the storyboard stays manually editable afterwards', async (t) => {
  const seed = await seedEpisode(t)
  const gateway = gatewayFor(seed.store, withContext(seed.root, VALID_ANSWER))
  const { suggestion } = await gateway.suggestStoryboard({ id: seed.id })
  assert.equal((await seed.store.readProject(seed.id)).storyboard.shots[0].sources[0].id, '旧版录屏')

  const beforeApply = await seed.store.readProject(seed.id)
  const applied = await gateway.applyStoryboardSuggestion({
    id: seed.id,
    expectedRevision: beforeApply.episode.revision,
  })
  assert.equal(applied.suggestion.status, 'applied')
  assert.equal(applied.suggestion.appliedRevision, beforeApply.episode.revision + 1)
  assert.equal(applied.episode.revision, beforeApply.episode.revision + 1)
  assert.deepEqual(applied.plan.shots.map((shot) => shot.sources.map((source) => source.id)), [
    ['新版录屏'],
    ['新版录屏', '旧版录屏'],
  ])

  const stored = await seed.store.readProject(seed.id)
  assert.equal(stored.storyboard.source, 'model')
  assert.equal(stored.storyboard.shots.length, 2)
  assert.equal(stored.storyboard.shots[0].line, 'a')
  assert.equal(stored.storyboard.shots[1].layout, '左右')
  assert.equal(await seed.store.readProposal(seed.id), null, 'adoption supersedes the pending deterministic proposal')
  assert.equal((await seed.store.readSuggestion(seed.id)).status, 'applied')

  const again = await gateway.applyStoryboardSuggestion({
    id: seed.id,
    expectedRevision: applied.episode.revision,
  }).catch((error) => error)
  assert.equal(again.code, 'SUGGESTION_APPLIED')
  assert.equal((await seed.store.readProject(seed.id)).episode.revision, applied.episode.revision)

  const manual = {
    shots: [
      { line: 'a', layout: '全屏', sources: [{ id: '封面图' }], rationale: '人工改过第一镜', confidence: 'high' },
      { line: 'c', layout: '全屏', sources: [{ id: '旧版录屏' }], rationale: '人工改过第二镜', confidence: 'high' },
    ],
  }
  const saved = await gateway.saveStoryboard({
    id: seed.id,
    source: JSON.stringify(manual),
    expectedRevision: applied.episode.revision,
  })
  assert.equal(saved.episode.revision, applied.episode.revision + 1)
  const afterManual = await seed.store.readProject(seed.id)
  assert.equal(afterManual.storyboard.source, undefined)
  assert.equal(afterManual.storyboard.shots[0].sources[0].id, '封面图')
  assert.equal((await seed.store.readSuggestion(seed.id)).appliedRevision, applied.episode.revision)
})

test('a stale suggestion cannot be applied or re-validated against a changed episode', async (t) => {
  const seed = await seedEpisode(t, { storyboard: false, proposal: false })
  const host = withContext(seed.root, VALID_ANSWER)
  const gateway = gatewayFor(seed.store, host)
  await gateway.suggestStoryboard({ id: seed.id })
  const suggestionBefore = await seed.store.readSuggestion(seed.id)

  const manual = { shots: [{ line: 'a', layout: '全屏', sources: [{ id: '封面图' }] }, { line: 'c', layout: '全屏', sources: [{ id: '旧版录屏' }] }] }
  const saved = await gateway.saveStoryboard({
    id: seed.id,
    source: JSON.stringify(manual),
    expectedRevision: seed.revision,
  })
  assert.ok(saved.episode.revision > seed.revision)
  await assert.rejects(gateway.applyStoryboardSuggestion({
    id: seed.id,
    expectedRevision: saved.episode.revision,
  }), (error) => {
    assert.ok(error instanceof SemanticError)
    assert.equal(error.code, 'SUGGESTION_STALE')
    return true
  })
  assert.deepEqual((await seed.store.readProject(seed.id)).storyboard.shots, manual.shots)
  assert.deepEqual(await seed.store.readSuggestion(seed.id), suggestionBefore)

  // A tampered suggestion whose base revision still matches must fail the
  // apply-time validator and must not write the storyboard.
  const tampered = JSON.parse(JSON.stringify(suggestionBefore))
  tampered.baseRevision = saved.episode.revision
  tampered.shots[0].sources[0].id = '不存在'
  await writeFile(join(seed.store.episodeDir(seed.id), 'storyboard.suggestion.json'), JSON.stringify(tampered, null, 2))
  await assert.rejects(gateway.applyStoryboardSuggestion({
    id: seed.id,
    expectedRevision: saved.episode.revision,
  }), (error) => {
    assert.ok(error instanceof SemanticError)
    assert.equal(error.code, 'SUGGESTION_INVALID')
    return true
  })
  assert.deepEqual((await seed.store.readProject(seed.id)).storyboard.shots, manual.shots)

  const discarded = await gateway.discardStoryboardSuggestion({ id: seed.id })
  assert.equal(discarded.suggestion, null)
  assert.equal(await seed.store.readSuggestion(seed.id), null)
  assert.deepEqual((await seed.store.readProject(seed.id)).storyboard.shots, manual.shots)
  await assert.rejects(gateway.applyStoryboardSuggestion({
    id: seed.id,
    expectedRevision: saved.episode.revision,
  }), (error) => {
    assert.equal(error.code, 'SUGGESTION_MISSING')
    return true
  })
})

test('a suggestion is rejected when the model answer exceeds the validated shot shape', async (t) => {
  const seed = await seedEpisode(t, { storyboard: false, proposal: false })
  const bad = JSON.parse(VALID_ANSWER)
  bad.shots[0].bars = { 新版: 50, 旧版: 40 }
  const host = withContext(seed.root, JSON.stringify(bad))
  const gateway = gatewayFor(seed.store, host)
  await assert.rejects(gateway.suggestStoryboard({ id: seed.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_INVALID')
    assert.match(error.message, /不允许的键/u)
    return true
  })
  assert.equal(await seed.store.readSuggestion(seed.id), null)
  assert.deepEqual((await seed.store.readProject(seed.id)).storyboard, { shots: [] })
  assert.equal((await seed.store.readProject(seed.id)).episode.revision, seed.revision)
})

test('no script or no usable asset is an explicit error before any model call', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-semantic-empty-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('空稿件')
  const host = withContext(root, VALID_ANSWER)
  const gateway = gatewayFor(store, host)

  await assert.rejects(gateway.suggestStoryboard({ id: created.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_NO_SCRIPT')
    return true
  })
  const saved = await store.saveScript(created.id, SCRIPT, created.revision)
  await assert.rejects(gateway.suggestStoryboard({ id: created.id }), (error) => {
    assert.equal(error.code, 'SEMANTIC_NO_ASSET')
    return true
  })
  assert.equal(host.prompts.length, 0)
  assert.equal(await store.readSuggestion(created.id), null)
  assert.deepEqual((await store.readProject(created.id)).storyboard, { shots: [] })
  assert.equal((await store.readProject(created.id)).episode.revision, saved.revision)
})

test('the suggestion stored on disk is plain JSON with no raw host paths or model secrets', async (t) => {
  const seed = await seedEpisode(t)
  const gateway = gatewayFor(seed.store, withContext(seed.root, VALID_ANSWER))
  await gateway.suggestStoryboard({ id: seed.id })
  const raw = await readFile(join(seed.store.episodeDir(seed.id), 'storyboard.suggestion.json'), 'utf8')
  const parsed = JSON.parse(raw)
  assert.equal(parsed.source, 'model')
  assert.equal(parsed.status, 'suggested')
  assert.equal(raw.includes(seed.root), false)
  assert.equal(raw.includes('media/new.mp4'), false)
  assert.equal(raw.includes('sha256'), false)
  assert.equal(raw.includes('base64'), false)
})

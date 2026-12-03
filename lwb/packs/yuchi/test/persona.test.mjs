import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HARD_RULES, VOICE_MARK, buildSystemPrompt, describeRelation, firstLinePrompt, heartbeatPrompt, splitVoice } from '../persona.mjs'

const card = {
  spec: 'chara_card_v3',
  spec_version: '3.0',
  data: {
    name: '大肥鱼', nickname: '鱼', description: '一条会记仇的鱼。',
    personality: '嘴硬', scenario: '鱼缸', system_prompt: '少用感叹号。',
    post_history_instructions: '保持短句。',
  },
}

test('硬约束永远在第一段', () => {
  const prompt = buildSystemPrompt({ card, soul: '我是鱼', user: '他叫老傅' })
  assert.ok(prompt.startsWith(HARD_RULES))
  assert.ok(prompt.indexOf('她是谁') > prompt.indexOf('不要自称 AI'))
})

test('分层齐全且顺序稳定', () => {
  const prompt = buildSystemPrompt({
    card, soul: 'SOULBODY', user: 'USERBODY', relation: { stage: 'familiar', fed: 1, activeDays: 5, turns: 40 },
    memory: 'MEMORYBODY', heartbeat: 'HEARTBODY', emotion: 'sulky', situation: '现在是深夜。',
  })
  const order = ['她是谁', '设定补充', '你是谁', '她的自我认知', '你们的关系', '她记得的事', '空闲时她会留意', '此刻']
  const positions = order.map((title) => prompt.indexOf(`## ${title}`))
  assert.ok(positions.every((value) => value > 0), '每一层都在')
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, '层序不能乱')
  assert.ok(prompt.indexOf('保持短句') > prompt.lastIndexOf('## 此刻'), 'post_history 在最末')
})

test('空字段不产生空标题', () => {
  const prompt = buildSystemPrompt({ card: { data: { name: '小鱼' } } })
  const titles = prompt.match(/## .+/gu) || []
  // 关系是运行时的真实状态，空白卡也应该有；其余空层（你是谁、记忆、自我认知）不该出现。
  assert.deepEqual(titles, ['## 她是谁', '## 你们的关系'])
  assert.ok(!prompt.includes('## 你是谁'))
  assert.ok(!prompt.includes('## 她记得的事'))
})

test('没有任何卡片时也有名字兜底', () => {
  assert.ok(buildSystemPrompt({}).includes('名字：她'))
})

test('关系描述只说人话，不泄露具体数字阈值', () => {
  const text = describeRelation({ stage: 'born', fed: 0, activeDays: 1, turns: 2 })
  assert.ok(text.includes('刚出生'))
  assert.ok(text.includes('不要说出具体数字'))
})

test('阶段不同，语气不同', () => {
  const born = describeRelation({ stage: 'born', fed: 0, activeDays: 0, turns: 0 })
  const bonded = describeRelation({ stage: 'bonded', fed: 9e6, activeDays: 90, turns: 900 })
  assert.notEqual(born, bonded)
  assert.ok(bonded.includes('不用客套'))
})

test('第一句话要具体，不要自我介绍', () => {
  const prompt = firstLinePrompt(card)
  assert.ok(prompt.includes('鱼缸'))
  assert.ok(prompt.includes('不要自我介绍'))
  assert.ok(prompt.includes('二十个字'))
})

test('心跳默认允许沉默，被冷落时闭嘴', () => {
  const base = heartbeatPrompt({ silenceMinutes: 180, canSpeak: true, unanswered: 0 })
  assert.ok(base.includes('HEARTBEAT_OK'))
  assert.ok(!base.includes('别再说了'))
  const cold = heartbeatPrompt({ silenceMinutes: 180, canSpeak: true, unanswered: 3 })
  assert.ok(cold.includes('别再说了'))
  const muted = heartbeatPrompt({ silenceMinutes: 10, canSpeak: false, unanswered: 0 })
  assert.ok(muted.includes('不要主动开口'))
})

test('有工具的会话才被告知自己能做事', () => {
  const able = buildSystemPrompt({ card, abilities: true })
  const plain = buildSystemPrompt({ card })
  assert.ok(able.includes('查资料'))
  assert.ok(!plain.includes('查资料'), '没有工具的会话不该被许诺工具')
  assert.ok(plain.startsWith(HARD_RULES), '能力段不抢第一段')
})

test('做视频的规矩里，最后一步是把成片交出去', () => {
  const able = buildSystemPrompt({ card, abilities: true })
  const plain = buildSystemPrompt({ card })
  assert.ok(able.includes('present'), '只写路径主人点不开，得让她调 present')
  assert.match(able, /点不开/u, '要说清不交的后果，否则她会省掉这一步')
  assert.ok(!plain.includes('present'), '没有工具的会话不该提一个她调不到的工具')
})

test('语音标记只在开头生效，正文和语音是同一句', () => {
  assert.deepEqual(splitVoice('面包放这了。'), { text: '面包放这了。', voice: '' })
  assert.deepEqual(splitVoice(`${VOICE_MARK}我给你念。`), { text: '我给你念。', voice: '我给你念。' })
  assert.deepEqual(splitVoice(`  \n${VOICE_MARK} 我给你念。 `), { text: '我给你念。', voice: '我给你念。' }, '前导空白不该让标记失效')
  assert.deepEqual(splitVoice(`我先说一句${VOICE_MARK}再说`), { text: `我先说一句${VOICE_MARK}再说`, voice: '' }, '句中出现的标记不算')
  assert.deepEqual(splitVoice(''), { text: '', voice: '' })
})

test('提示词里真的带着那个不可见字符', () => {
  const able = buildSystemPrompt({ card, abilities: true })
  assert.ok(able.includes(VOICE_MARK), '模型要能原样复制它')
})

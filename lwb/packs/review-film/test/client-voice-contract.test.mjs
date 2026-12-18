// The voice page has two audiences: a signed-in creator who can pay LWB, and
// someone who only wants to see the range or record locally. These source
// contract checks keep the free read-only entry from disappearing behind the
// paid buttons again (the gap found by the side QA browser run).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('the voice page exposes a free range view without an account', () => {
  assert.match(source, /paidBlocked = !account \|\| !account\.authenticated \|\| !account\.configured/u)
  assert.match(source, /'data-voice-range': rangeAction/u)
  assert.match(source, /missing > 0 \? '查看补配范围' : '查看全部范围'/u)
  // The paid primary only fills missing lines; an existing voice is never
  // re-recorded from a one-click entry.
  assert.match(source, /onClick: \(\) => void requestQuote\('fill'\)/u)
  assert.doesNotMatch(source, /全篇重配…/u)
  assert.doesNotMatch(source, /登录 LWB 后配音/u)
  assert.match(source, /label: '查看补配范围'/u)
})

test('the confirmation card is explicitly read-only without an account and names the local option', () => {
  assert.match(source, /只读 · 不能提交/u)
  assert.match(source, /disabled: busy \|\| quote\.blocked/u)
  assert.match(source, /没有可用的 LWB 账号身份/u)
  assert.ok(source.includes('在声音页用每一句的「上传 WAV」补录本地录音'))
  assert.ok(source.includes('查看范围、取消或刷新都不会提交配音，也不产生费用'))
  assert.match(source, /单句上限/u)
})
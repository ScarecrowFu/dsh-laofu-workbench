// The manuscript entry is a real shipped surface: local save and the explicit
// final handoff are separate actions, and an oversized body is refused whole.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function entrySource() {
  const start = source.indexOf('    function StudioScriptEntry({ row, data, mutate, open }) {')
  const end = source.indexOf('    const studioPlatformName =', start)
  assert.ok(start >= 0 && end > start, 'StudioScriptEntry must stay before studioPlatformName')
  return source.slice(start, end)
}

test('manuscript entry supports paste and local txt/md, then an explicit local save', () => {
  const entry = entrySource()
  assert.match(entry, /accept: '\.txt,\.md,text\/plain,text\/markdown'/u)
  assert.match(entry, /await file\.text\(\)/u)
  assert.match(entry, /setScriptText\(text\)/u)
  assert.match(entry, /op: 'script-import'/u)
  assert.match(entry, /保存作品稿/u)
  assert.match(entry, /保存并进入口播配音/u)
  assert.match(entry, /已定稿/u)
  assert.match(entry, /setSavedId\(saved\.brief\.id\)/u, 'repeated saves in a new entry update the same work')
})

test('the body is not truncated and the handoff only runs after finalization', () => {
  const entry = entrySource()
  assert.match(entry, /scriptText\.length > STUDIO_SCRIPT_LIMIT/u)
  assert.match(entry, /超过 \$\{STUDIO_SCRIPT_LIMIT\} 字上限；未保存，也不会截断/u)
  assert.match(entry, /handoff && !finalized/u, 'the save routine refuses to hand off a draft')
  assert.match(entry, /op: 'handoff'/u)
  assert.match(entry, /action: target\.key/u)
  assert.match(entry, /open\?\.\(target\.to, handed\.menu \|\| 'audio-captions', handed\.id\)/u)
  const textarea = entry.match(/h\('textarea', \{([\s\S]*?)\}\)\)/u)?.[1] || ''
  assert.ok(textarea)
  assert.doesNotMatch(textarea, /maxLength/u, 'the manuscript textarea must not silently cap the body')
})
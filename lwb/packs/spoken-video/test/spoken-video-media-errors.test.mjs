import assert from 'node:assert/strict'
import test from 'node:test'

import {
  humanizeMediaError,
  mediaErrorDetail,
  mediaErrorMessage,
  providerFailure,
  retryableUpload,
  transportFailureDetail,
  unreachable,
} from '../spoken-video-media-errors.mjs'

test('a transport rejection keeps the cause chain instead of saying only "fetch failed"', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
    code: 'ECONNREFUSED', address: '127.0.0.1', port: 443, syscall: 'connect',
  })
  const root = new TypeError('fetch failed', { cause: refused })
  const detail = transportFailureDetail(root)
  assert.match(detail, /fetch failed/u)
  assert.match(detail, /ECONNREFUSED/u)
  assert.match(detail, /127\.0\.0\.1/u)
  assert.match(detail, / → /u, 'the chain is joined on one line')
})

test('an unreachable request reports the label, elapsed time and reason', () => {
  const error = unreachable('LWB TTS', new Error('socket hang up'), Date.now() - 1_500)
  assert.equal(error.code, 'SPOKEN_VIDEO_MEDIA_SERVICE_UNREACHABLE')
  assert.match(error.message, /LWB TTS不可访问（耗时 /u)
  assert.match(error.message, /socket hang up/u)
})

test('insufficient points keep their own code and a readable alternative', () => {
  const error = providerFailure('LWB 配音', 'HTTP 402 insufficient points')
  assert.equal(error.code, 'SPOKEN_VIDEO_MEDIA_INSUFFICIENT_POINTS')
  assert.match(error.message, /积分不足/u)
  assert.match(error.message, /百炼 BYOK/u)
})

test('only a transport-shaped upload failure is retried', () => {
  assert.equal(retryableUpload({ code: 'SPOKEN_VIDEO_MEDIA_SERVICE_TIMEOUT' }), true)
  assert.equal(retryableUpload({ code: 'SPOKEN_VIDEO_MEDIA_SERVICE_UNREACHABLE' }), true)
  assert.equal(retryableUpload({ name: 'TimeoutError' }), true)
  assert.equal(retryableUpload({ message: 'socket hang up' }), true)
  assert.equal(retryableUpload({ status: 401, message: 'unauthorized' }), false)
  assert.equal(retryableUpload({ code: 'SPOKEN_VIDEO_MEDIA_SERVICE_FAILED' }), false)
})

test('mediaErrorMessage strips the error-class prefix the page never shows', () => {
  assert.equal(mediaErrorMessage(new Error('普通失败')), '普通失败')
  assert.equal(mediaErrorMessage('Error [SPOKEN_VIDEO_MEDIA_FAILED] 服务失败'), '服务失败')
})

test('a raw Remotion command failure becomes one actionable sentence', () => {
  const raw = [
    'Command failed: /Users/alanfu/Library/Application Support/LaofuWorkbench/runtime/87ee/node_modules/.bin/remotion render src/index.ts SpokenVideo out.mp4',
    'Downloading https://storage.googleapis.com/chrome-for-testing-public/149.0.7790.0/mac-arm64/chrome-headless-shell-mac-arm64.zip failed (will retry): the server sent no data for 20 seconds',
  ].join('\n')
  const message = humanizeMediaError(raw)
  assert.match(message, /渲染浏览器/u)
  assert.match(message, /Google Chrome/u)
  assert.doesNotMatch(message, /Command failed|storage\.googleapis|\/Users\//u)
})

test('an ffmpeg command failure does not leak the command line', () => {
  const message = humanizeMediaError('Command failed: ffmpeg -i /Users/alanfu/a.wav -c:a aac out.m4a\nError: Invalid data found when processing input')
  assert.match(message, /音视频处理命令/u)
  assert.doesNotMatch(message, /Command failed|\/Users\//u)
})

test('an already-readable Chinese failure is preserved', () => {
  const message = '成片未通过技术质检：6 条字幕超过 34 字。'
  assert.equal(humanizeMediaError(message), message)
})

test('the raw error is still available for the execution detail', () => {
  assert.match(mediaErrorDetail(new Error('秘密堆栈')), /秘密堆栈/u)
})

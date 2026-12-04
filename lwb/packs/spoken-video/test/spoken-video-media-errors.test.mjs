import assert from 'node:assert/strict'
import test from 'node:test'

import {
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
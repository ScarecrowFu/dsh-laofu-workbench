import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LwbJobError, audioUrl, awaitLwbJob, downloadAudio, jobId, jobStatus, serviceData,
} from '../media.mjs'

/** A `request` stand-in that answers the poll path from a script, one entry per call. */
function poller(responses) {
  const calls = []
  const request = async (path, init) => {
    calls.push([path, init.method])
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next
  }
  request.calls = calls
  return request
}

test('reads the submission envelope the service actually sends', () => {
  // 202 with `data` is the normal submission; `success: true` is the other shape.
  assert.deepEqual(serviceData({ code: 202, data: { job_id: 'j1' } }, '提交'), { job_id: 'j1' })
  assert.deepEqual(serviceData({ success: true, data: { id: 'j2' } }, '提交'), { id: 'j2' })
  // Anything else carries the service's own message, which is more useful than ours.
  assert.throws(() => serviceData({ code: 402, message: '积分不足' }, '提交'), /积分不足/u)
  assert.throws(() => serviceData(null, '提交'), /没有返回有效数据/u)
})

test('finds the job id and status under every name the service has used', () => {
  assert.equal(jobId({ job_id: 'a' }), 'a')
  assert.equal(jobId({ data: { task_id: ' b ' } }), 'b')
  assert.equal(jobId({ data: { id: 'c' } }), 'c')
  assert.equal(jobId({}), '')
  assert.equal(jobStatus({ data: { status: ' COMPLETED ' } }), 'completed')
  assert.equal(jobStatus({ any: 1 }), '')
})

test('reads the clip URL, and can insist it is https', () => {
  assert.equal(audioUrl({ data: { result: { audio_url: 'https://x/a.mp3' } } }), 'https://x/a.mp3')
  assert.equal(audioUrl({ audio_url: 'http://x/a.mp3' }), 'http://x/a.mp3')
  // A clip URL carries a credential in its query; plain http is refused on request.
  assert.equal(audioUrl({ audio_url: 'http://x/a.mp3' }, { httpsOnly: true }), '')
  assert.equal(audioUrl({ url: 'not-a-url' }), '')
})

test('waits through the queued states and returns the response with the clip', async () => {
  const request = poller([
    { data: { status: 'queued' } },
    { data: { status: 'processing', stage: 'synthesizing' } },
    { data: { status: 'completed', result: { audio_url: 'https://x/a.mp3' } } },
  ])
  const done = await awaitLwbJob({ request, path: '/api/v1/tts/jobs/j1', pollMs: 1 })
  assert.equal(audioUrl(done), 'https://x/a.mp3')
  assert.deepEqual(request.calls, [
    ['/api/v1/tts/jobs/j1', 'GET'],
    ['/api/v1/tts/jobs/j1', 'GET'],
    ['/api/v1/tts/jobs/j1', 'GET'],
  ])
})

test('a status this build does not know keeps waiting instead of failing a real job', async () => {
  const request = poller([
    { data: { status: 'warping' } },
    { data: { status: 'completed', audio_url: 'https://x/a.mp3' } },
  ])
  assert.equal(audioUrl(await awaitLwbJob({ request, path: '/jobs/j1', pollMs: 1 })), 'https://x/a.mp3')
})

test('reports the service reason when the job fails', async () => {
  const request = poller([{ data: { status: 'failed', error_message: '音色不可用' } }])
  await assert.rejects(
    awaitLwbJob({ request, path: '/jobs/j1', pollMs: 1, label: '合成' }),
    error => error.code === 'LWB_JOB_FAILED' && /音色不可用/u.test(error.message),
  )
})

test('times out with the stage it reached, not a bare deadline', async () => {
  const request = poller(Array.from({ length: 50 }, () => ({ data: { status: 'processing', stage: 'enrolling' } })))
  await assert.rejects(
    awaitLwbJob({ request, path: '/jobs/j1', pollMs: 1, timeoutMs: 15, label: '合成' }),
    error => error.code === 'LWB_JOB_TIMEOUT' && error.stage === 'enrolling' && /超时/u.test(error.message),
  )
})

test('refuses a download that is not the clip', async () => {
  const response = (ok, body) => ({ ok, arrayBuffer: async () => body })
  assert.equal((await downloadAudio({ fetch: async () => response(true, new Uint8Array([1, 2])), url: 'https://x/a.mp3' })).length, 2)
  await assert.rejects(downloadAudio({ fetch: async () => response(false, new Uint8Array()), url: 'https://x/a.mp3' }), LwbJobError)
  await assert.rejects(downloadAudio({ fetch: async () => response(true, new Uint8Array()), url: 'https://x/a.mp3' }), /无效/u)
  const huge = new Uint8Array(64)
  await assert.rejects(downloadAudio({ fetch: async () => response(true, huge), url: 'https://x/a.mp3', maxBytes: 8 }), /无效/u)
})
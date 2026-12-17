import { LlmAdapter, LlmError, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { LWB_FALLBACK_OUTPUT_TOKENS, OFFICIAL_PI_AI_DEFAULTS } from './pi-ai-defaults.mjs'
import { ATS_V2 } from '../../pack-sdk/ats-endpoints.mjs'

// Use published DSH/pi-ai APIs. No upstream files or user provider settings are edited.
const ROUTE = 'lwb'
// The model's output capability used only when the ATS catalog omits
// `maxOutputTokens`. ATS owns the request budget: it fills a 131,072 default,
// clamps it to the model ceiling and the remaining context, and freezes points
// against a 32,768 base before settling actual usage. The client must not
// declare a request cap of its own.
const FALLBACK_OUTPUT_TOKENS = LWB_FALLBACK_OUTPUT_TOKENS
// Transient provider failures are retried, the way every other DSH provider route
// already is; the framework default is 5 attempts with 500ms→10s backoff, which is
// too patient for a turn a person is watching, so two. `SERVER` is in the default
// retryable set and is exactly what an upstream engine abort reports: a single one
// ended a 163-step, 28-minute task run with nothing to show for it. ATS settles on
// reported usage, and that attempt reported none, so retrying it costs nothing —
// only a failure after partial output is paid for twice, which two attempts bounds.
const retryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 2 }, 'LWB')
/** The model's own output capability, as advertised by the ATS catalog. */
const modelMaxOutputTokens = item => {
  const declared = Number.isInteger(item?.maxOutputTokens) ? item.maxOutputTokens
    : Number.isInteger(item?.maxTokens) ? item.maxTokens
    : undefined
  return declared !== undefined && declared > 0 ? declared : FALLBACK_OUTPUT_TOKENS
}
/**
 * Rewrite a tool-only assistant message's wire copy so `content` is a string.
 *
 * OpenAI allows an assistant message that carries `tool_calls` to omit content
 * (or send null). A turn that produced reasoning + a tool call but no visible
 * prose replays exactly that shape, and ATS's ingress validator rejected it as
 * `400 messages[n].content must be a string or a non-empty array`. The
 * transcript stays untouched; only this request's payload is normalized, which
 * also covers upstreams that are equally strict.
 * @param params - the OpenAI chat completion body pi-ai built.
 * @returns the same body, or a copy whose tool-only assistant content is `""`.
 */
function normalizeToolOnlyAssistant(params) {
  const messages = params?.messages
  if (!Array.isArray(messages)) return params
  let changed = false
  const normalized = messages.map((message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return message
    if (message.role !== 'assistant') return message
    if (message.content !== null && message.content !== undefined) return message
    if (!Array.isArray(message.tool_calls) || message.tool_calls.length === 0) return message
    changed = true
    return { ...message, content: '' }
  })
  return changed ? { ...params, messages: normalized } : params
}

/** Wrap pi-ai options with the outbound normalization, preserving any caller hook. */
function withNormalizedPayload(options = {}) {
  // pi-ai always sends a numeric max_tokens (it falls back to the model's own
  // ceiling). ATS owns that budget now, so remove the field unless the caller
  // explicitly set one; otherwise the client would still be declaring 131k /
  // 393k / 1M and ATS could not apply its default and base reservation.
  const explicitMaxTokens = Number.isInteger(options.maxTokens) && options.maxTokens > 0
  return {
    ...options,
    onPayload: (params, model) => {
      let normalized = normalizeToolOnlyAssistant(params)
      if (!explicitMaxTokens && ('max_tokens' in normalized || 'max_completion_tokens' in normalized)) {
        normalized = { ...normalized }
        delete normalized.max_tokens
        delete normalized.max_completion_tokens
      }
      if (typeof options.onPayload !== 'function') return normalized
      const next = options.onPayload(normalized, model)
      return next === undefined ? normalized : next
    },
  }
}

/**
 * Build the llm-pi-ai profile for one LWB request.
 *
 * Exported so the defaults guard can compare it against the provider schema
 * without standing up a request. Everything LWB has no opinion on — the stream
 * idle deadline and the image budgets — is inherited from
 * {@link OFFICIAL_PI_AI_DEFAULTS}. The request output budget is ATS's now, so
 * `configuredMaxTokens` stays empty: DSH's call layer must not inject a cap.
 */
export function lwbProfile({ baseURL, modelMaxTokens, piProvider }) {
  return {
    ...OFFICIAL_PI_AI_DEFAULTS,
    displayName: 'LWB 模型服务',
    api: 'openai-completions',
    baseURL,
    retryPolicy,
    // Only a catalog fallback for a model whose entry omits its own ceiling.
    defaultMaxTokens: modelMaxTokens,
    piProvider,
    modelErrors: new Map(),
    configuredMaxTokens: new Map(),
  }
}

export class LwbModelAdapter extends LlmAdapter {
  constructor(client, ctx) { super(); this.client = client; this.ctx = ctx }
  providerInfo() { return { id: ROUTE, name: 'LWB 模型服务' } }
  providerRetryPolicy() { return retryPolicy }
  async listModels() {
    if (!await this.client.readSession()) return []
    return (await this.client.catalog()).models.filter(item => item.available).map(item => this.info(item))
  }
  info(item) {
    return { provider: ROUTE, id: item.id, name: item.name, inputModalities: item.supportsVision ? ['text', 'image'] : ['text'], context: { contextWindow: item.contextWindow }, maxOutputTokens: modelMaxOutputTokens(item) }
  }
  async resolveModel(provider, model) {
    if (provider !== ROUTE) throw new LlmError('无效的 LWB 模型来源。', 'NO_ADAPTER')
    const item = (await this.client.catalog()).models.find(value => value.id === model)
    if (!item?.available) throw new LlmError(item?.reason || 'LWB 模型暂不可用。', 'UNKNOWN_MODEL')
    return this.info(item)
  }
  async prepareCall(provider, model) {
    const generation = this.client.generation
    const info = await this.resolveModel(provider, model)
    this.client.assertGeneration(generation)
    return { model: info, stream: options => this.streamBound(options, generation) }
  }
  stream(options) { return this.streamBound(options, this.client.generation) }
  async *streamBound(options, generation) {
    const assertCurrent = () => { if (generation !== this.client.generation) throw new LlmError('LWB 账号已变更，请重新发起请求。', 'MISSING_CREDENTIAL') }
    assertCurrent()
    const catalog = await this.client.catalog()
    const item = catalog.models.find(entry => entry.id === options.model)
    if (!item?.available) throw new LlmError(item?.reason || 'LWB 模型暂不可用。', 'UNKNOWN_MODEL')
    if (options.tools?.length && !item.supportsTools) throw new LlmError('该 LWB 档位尚未开放工具调用，请先在 ATS 配置模型能力。', 'UNSUPPORTED_OPTION')
    const credential = await this.client.serviceCredential()
    assertCurrent()
    const baseUrl = `${this.client.baseUrl}${ATS_V2.chatBase}`
    // pi-ai sizes the model with the real ceiling; the request budget is ATS's
    // default, so this client deliberately declares no `max_tokens`.
    const modelMaxTokens = modelMaxOutputTokens(item)
    const model = { id: item.id, name: item.name, api: 'openai-completions', provider: ROUTE, baseUrl, reasoning: false, input: item.supportsVision ? ['text', 'image'] : ['text'], contextWindow: item.contextWindow, maxTokens: modelMaxTokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens' } }
    const api = openAICompletionsApi()
    const piProvider = { id: ROUTE, name: 'LWB 模型服务', baseUrl, auth: { apiKey: { name: 'LWB', resolve: async ({ credential: key }) => ({ auth: { apiKey: key?.key }, source: 'LWB' }) } }, getModels: () => [model], stream: (model, context, options) => api.stream(model, context, withNormalizedPayload(options)), streamSimple: (model, context, options) => api.streamSimple(model, context, withNormalizedPayload(options)) }
    const profiles = new Map([[ROUTE, lwbProfile({ baseURL: baseUrl, modelMaxTokens, piProvider })]])
    const adapter = new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => { assertCurrent(); return credential.apiKey },
      auth: { credentials: { get: async () => undefined, list: async () => [], set: async () => { throw new Error('LWB 凭据由宿主管理。') }, delete: async () => {} }, authContext: { getEnv: () => undefined } },
      resolveAttachments: () => this.ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, hostPath => this.ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
    })
    const signal = options.signal ? AbortSignal.any([options.signal, this.client.serviceAbort.signal]) : this.client.serviceAbort.signal
    // ATS owns the output budget: the request omits `max_tokens` unless the
    // caller explicitly set one, and ATS fills/clamps it (131,072 default,
    // 32,768 base reservation).
    try {
      for await (const chunk of adapter.stream({ ...options, signal })) {
        if (chunk.type === 'finish' && chunk.reason?.failure?.code === 'AUTH') await this.client.discardServiceCredential(generation)
        yield chunk
      }
    } finally { this.client.changed('usage') }
  }
}

export function registerLwbModels(ctx, client) {
  const adapter = new LwbModelAdapter(client, ctx)
  ctx.llm.registerAdapter([ROUTE], adapter)
  ctx.effect(() => client.subscribe(kind => { if (kind === 'account' || kind === 'catalog') ctx.emit('llm/adapters-updated') }), 'lwb-model: account changes')
  return adapter
}

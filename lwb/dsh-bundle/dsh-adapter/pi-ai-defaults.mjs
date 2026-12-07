import { Config } from '@deepseek-ai/dsh-llm-pi-ai'

/**
 * The llm-pi-ai profile scalars LWB has no opinion on, resolved by the provider's
 * own config schema instead of restated in this repository.
 *
 * LWB used to spell them out. The profile pinned the stream idle timeout at 90s,
 * the image budgets at 20 MP / 10 MB and the output cap at 32k, while upstream
 * defaulted to 300s, 4.19 MP / 1 MB and 32k. Two of those had already drifted by
 * the time a 47-minute spoken-video run died: the director's time-to-first-token
 * crossed 90s at step 81, every attempt at step 89 timed out as well, and the
 * turn ended as `生成未正常结束（error）`. A copied default is a promise to notice
 * when the upstream one changes; resolving an empty profile through the exported
 * schema keeps that promise for us.
 *
 * The output cap is the exception: it is a product decision, not an upstream
 * default. ATS freezes points against the cap a request declares, and docs/40
 * promises a fixed 32,768 per request. Upstream raised its own default to
 * 128,000 in 0.2.2, so inheriting it would silently quadruple every freeze.
 *
 * `Config` is the only public seam carrying these defaults:
 * `DEFAULT_STREAM_IDLE_TIMEOUT_MS` and `resolveProfiles` are not exported from
 * the package root, and importing `src/` would couple us to unbuilt sources.
 */

/**
 * The per-request output cap LWB always declares, in tokens.
 *
 * Kept at the 0.2.1 value deliberately: ATS reserves points against the
 * declared cap, so this number is billing policy. Callers that need a longer
 * turn pass an explicit `maxTokens`; the ATS catalog still advertises each
 * model's real capability.
 */
export const LWB_REQUEST_OUTPUT_TOKENS = 32_768

/** A schemastery Dict resolves to an accessor object whose `get()` returns the entries. */
function providerProfiles(config) {
  const providers = config?.providers
  return typeof providers?.get === 'function' ? providers.get() : providers
}

function resolveOfficialDefaults() {
  const profile = providerProfiles(Config({ providers: { lwb: {} } }))?.lwb
  // A schema that stopped defaulting the deadline would leave `idleWatchdog`
  // without one and surface on the first request instead of at load; refuse
  // here, where the message can name the upgrade that needs following.
  if (!profile || !Number.isFinite(profile.streamIdleTimeoutMs)) {
    throw new Error('当前 DSH 的 llm-pi-ai 配置 schema 不再提供默认档案（streamIdleTimeoutMs），LWB 适配层需要同步更新。')
  }
  return Object.freeze({ ...profile })
}

/** Profile defaults of the installed llm-pi-ai: deadline, image budgets, output cap. */
export const OFFICIAL_PI_AI_DEFAULTS = resolveOfficialDefaults()

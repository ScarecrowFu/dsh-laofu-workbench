import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { parseStructuredDraft, SCRIPT_WRITER_SYSTEM_PROMPT } from './spoken-video-script.mjs'

/**
 * The writer turn: one prompt in, one JSON manuscript out.
 *
 * Script generation used to run on the workbench's coding-agent preset: the
 * child inherited "You are a coding agent", every tool, and the whole skill
 * catalogue, then drafted into a bash heredoc to count characters before
 * transcribing the result into a schema. That composition is why the personas
 * and the process leaked into the prose. This executor runs the same prompt on
 * a pack-owned, tool-less Session whose *complete* system prompt is
 * {@link SCRIPT_WRITER_SYSTEM_PROMPT}; the answer is JSON text.
 *
 * The turn is owned by `scope.withAgent`, so the Agent is disposed when the
 * generation settles and two script generations never share context. The
 * structured-output tool is gone, so one malformed answer is repaired with a
 * single follow-up turn instead of failing the whole generation.
 */

const REPAIR_PROMPT = '上一条回复没有形成合法的 JSON 对象。请只输出一个 JSON 对象，字段与要求一致；不要代码块，不要解释。'
const PACK_MESSAGE_SOURCE = Object.freeze({ kind: 'lwb' })
const TURN_END_ATTEMPTS = 20

function routeOf(agent) {
  const provider = agent?.options?.provider
  const model = agent?.options?.model
  if (typeof provider !== 'string' || !provider.trim()) return null
  if (typeof model !== 'string' || !model.trim()) return null
  return {
    provider: provider.trim(),
    model: model.trim(),
    ...(agent.options.reasoningEffort === undefined ? {} : { reasoningEffort: agent.options.reasoningEffort }),
  }
}

function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((item) => typeof item === 'string' || !item?.type || item.type === 'text')
    .map((item) => (typeof item === 'string' ? item : item?.text || ''))
    .join('')
    .trim()
}

function lastAssistantText(captured) {
  return messageText(captured.messages[captured.messages.length - 1])
}

function lastTurnEnd(captured, boundary) {
  return captured.ends.findLast((event) => Number(event?.seq) >= boundary) || null
}

async function runTurn(writer, text, captured) {
  const boundary = Number(writer.session?.seq) || 0
  writer.followup(createUserMessage({ content: [{ type: 'text', text }], source: PACK_MESSAGE_SOURCE }))
  await writer.whenIdle()
  let end = lastTurnEnd(captured, boundary)
  for (let attempt = 0; !end && attempt < TURN_END_ATTEMPTS; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    end = lastTurnEnd(captured, boundary)
  }
  if (end) {
    const reason = end?.data?.reason?.kind ?? 'unknown'
    if (reason !== 'completed') throw new Error(`写稿：生成未正常结束（${reason}）。`)
  }
}

async function runWriterSession({ ctx, scope, input }) {
  const { prompt, agent, onDshStarted, onDshEvent } = input
  const captured = { messages: [], ends: [] }
  let childSessionId = null
  const observe = (session, event) => {
    if (!childSessionId || session?.id !== childSessionId) return
    try { onDshEvent?.(event) } catch { /* tracing must never fail a generation */ }
    if (event?.type === 'assistant/message') captured.messages.push(event.data?.message?.content ?? [])
    else if (event?.type === 'turn/end') captured.ends.push(event)
  }
  const disposeObserver = ctx.on('session/event', observe, { global: true })
  const route = routeOf(agent)
  try {
    return await scope.withAgent(async (writer) => {
      childSessionId = String(writer.id)
      await Promise.resolve(onDshStarted?.({ childSessionId, parentSessionId: null })).catch(() => {})
      await runTurn(writer, prompt, captured)
      try {
        return parseStructuredDraft(lastAssistantText(captured))
      } catch {
        await runTurn(writer, REPAIR_PROMPT, captured)
        return parseStructuredDraft(lastAssistantText(captured))
      }
    }, scope.signal, {
      ...(route ? { agentOptions: route } : {}),
      policy: { system: SCRIPT_WRITER_SYSTEM_PROMPT, tools: 'none' },
    })
  } finally {
    disposeObserver()
  }
}

/**
 * Build the pack's script executor.
 *
 * @param ctx - the pack's Cordis context (event seam + pack services).
 * @param packId - capability pack id.
 * @param fallback - structured executor used when the host has no owned-agent
 *   policy seam; keeps older hosts working instead of failing at first write.
 */
export function createScriptWriterExecutor({ ctx, packId, fallback }) {
  return async function scriptWriterExecutor(input) {
    const scope = ctx?.lwbPackServices?.forPack?.(packId)
    if (!scope || typeof scope.withAgent !== 'function' || typeof ctx.on !== 'function') {
      if (typeof fallback === 'function') return fallback(input)
      throw new Error('写稿：当前环境不提供写作会话接缝。')
    }
    return runWriterSession({ ctx, scope, input })
  }
}

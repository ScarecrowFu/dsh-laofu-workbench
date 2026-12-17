/**
 * One tool-less scene-model turn for semantic shot selection.
 *
 * The child session is owned by `scope.withAgent`, so it is disposed when the
 * turn settles and never shares context with another operation. We observe
 * only this child's events and accept only its final text answer; the caller
 * validates that answer before anything is saved.
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SemanticError, SEMANTIC_SYSTEM_PROMPT } from './semantic.mjs'

const PACK_MESSAGE_SOURCE = Object.freeze({ kind: 'lwb' })
const TURN_END_ATTEMPTS = 20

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

/**
 * Ask the configured scene model for a semantic storyboard suggestion.
 *
 * @param ctx - the pack's Cordis context (owns `session/event`).
 * @param scope - the pack scope; `withAgent` runs the tool-less child turn.
 * @param prompt - the complete user turn built by `buildSemanticPrompt`.
 * @param signal - cancellation signal.
 * @returns the final assistant text (may be empty; the caller rejects it).
 */
export async function askSemanticSelector({ ctx, scope, prompt, signal }) {
  if (!ctx || typeof ctx.on !== 'function' || !scope || typeof scope.withAgent !== 'function') {
    throw new SemanticError('当前环境不提供场景模型会话（withAgent），无法生成 AI 语义选镜建议。', 'SEMANTIC_UNAVAILABLE')
  }

  const captured = { messages: [], ends: [] }
  let childSessionId = null
  const observe = (session, event) => {
    if (!childSessionId || session?.id !== childSessionId) return
    if (event?.type === 'assistant/message') captured.messages.push(event.data?.message?.content ?? [])
    else if (event?.type === 'turn/end') captured.ends.push(event)
  }
  const disposeObserver = ctx.on('session/event', observe, { global: true })

  try {
    return await scope.withAgent(async (agent) => {
      childSessionId = String(agent.id)
      const boundary = Number(agent.session?.seq) || 0
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: prompt }],
        source: PACK_MESSAGE_SOURCE,
      }))
      await agent.whenIdle()
      let end = lastTurnEnd(captured, boundary)
      for (let attempt = 0; !end && attempt < TURN_END_ATTEMPTS; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        end = lastTurnEnd(captured, boundary)
      }
      if (end) {
        const reason = end?.data?.reason?.kind ?? 'unknown'
        if (reason !== 'completed') {
          throw new SemanticError(`场景模型没有正常完成选镜（${reason}）。`, 'SEMANTIC_TURN')
        }
      }
      return lastAssistantText(captured)
    }, signal || scope.signal, { policy: { system: SEMANTIC_SYSTEM_PROMPT, tools: 'none' } })
  } finally {
    disposeObserver?.()
  }
}

import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'
import { activeRun } from './tasks.mjs'
import YuchiGateway from './gateway.mjs'
import { allKeys, setHostChannels } from './channel/index.mjs'
import { Pond } from './pond.mjs'

export const inject = ['lwbPackRegistry', 'lwbPackServices', 'llm']

/**
 * What a host that predates {@link hostChannels} accepts.
 *
 * This is a frozen historical fact, not a copy to keep in sync: a host old
 * enough to lack `scope.channels` is by definition the one whose `PACK_CHANNELS`
 * was `['feishu', 'qq']`, and that value will never change again. New hosts
 * publish their own list, so adding a channel here would be wrong — it would
 * claim the oldest hosts accept something they do not.
 */
export const HOST_CHANNELS = Object.freeze(['feishu', 'qq'])

/**
 * The channel names this host will actually admit on `sessions.inbound`.
 *
 * Read from the scope, because a pack that copies the list cannot tell an
 * up-to-date host from a stale one: the copy would say "wecom is fine" on a
 * host that rejects it, and the failure would land mid-turn as «消息渠道无效。»
 * with nobody watching.
 */
export function hostChannels(scope) {
  const published = scope?.channels
  return Array.isArray(published) && published.length ? published : HOST_CHANNELS
}

/**
 * The two ways a shipped channel can be unusable here are not worth telling
 * apart in the UI: current host missing the name, or a host so old it cannot
 * publish its list. The owner's move is the same in both cases — upgrade the
 * workbench — and the registry words it once.
 *
 * What matters is that neither case stops the pack from loading. Refusing to
 * load would take the fish, the tank and a working channel down with a channel
 * the owner may never have configured; see {@link setHostChannels}.
 */
export async function apply(ctx, config = {}) {
  if (config.clientOnly) return
  if (!ctx.lwbPackRegistry || !ctx.lwbPackServices) throw new Error('鱼池必须加载于 LWB Profile。')
  const scope = ctx.lwbPackServices.forPack(manifest.id)
  const admitted = hostChannels(scope)
  setHostChannels(admitted)
  const resting = allKeys().filter((key) => !admitted.includes(key))
  if (resting.length) {
    // The card for each of these says it too, but a settings page the owner
    // never opens is not a place to leave a diagnosis.
    ctx.logger?.warn?.(`yuchi: 渠道 ${resting.join('、')} 在这个工作台上不可用（宿主只认 ${admitted.join('、')}），已跳过。`)
  }
  const context = await scope.context()
  const pond = await new Pond({ scope, root: context.workspacePath }).init()
  ctx.provide('yuchiScope', scope)
  ctx.provide('yuchiPond', pond)
  if (scope.studio) ctx.effect(() => scope.studio({
    list() {
      const count = [...pond.fish.values()].filter(fish => fish.tasks?.list().some(activeRun)).length
      return count ? [{ id: 'work', type: 'running', title: '鱼池委托', menu: 'work', status: count + ' 个角色在工作', updatedAt: new Date().toISOString() }] : []
    },
  }), 'studio: active count only, no memory or prompts')
  ctx.plugin(YuchiGateway)
  ctx.effect(() => registerLwbPack(ctx, manifest), 'yuchi: register capability pack')

  /**
   * The idle clock.
   *
   * She is only alive while the workbench is running, which is also the only time
   * anyone could notice her. The timer is rescheduled from the stored interval on
   * every tick so changing the cadence takes effect without a restart, and one
   * failing turn never stops the clock.
   *
   * One clock for the whole pond, one fish per tick: the background cost stays the
   * same whether one fish lives here or six.
   */
  ctx.effect(() => {
    let timer = null
    let disposed = false
    const arm = () => {
      if (disposed) return
      const minutes = Math.min(720, Math.max(5, Number(pond.state.heartbeatMinutes) || 30))
      timer = setTimeout(async () => {
        try {
          const fish = pond.nextHeartbeat()
          if (fish) {
            const result = await scope.request(() => fish.heartbeat())
            // A line she chose to say is said in her conversation, where the
            // tank shows it, and goes to the phone too. Without the second the
            // idle turn only reaches the app you were ignoring.
            if (result?.spoken) await pond.speakUp(fish, result.spoken)
          }
        } catch { /* a failed idle turn is not an event; the next one will try again */ }
        arm()
      }, minutes * 60_000)
      if (typeof timer?.unref === 'function') timer.unref()
    }
    arm()
    return () => { disposed = true; if (timer) clearTimeout(timer) }
  }, 'yuchi: heartbeat clock')

  /**
   * Task runs and restored Sessions.
   *
   * A run begins and ends where the host says the task Session started and
   * stopped working — whoever started it, the clock or 立即运行. And a Session
   * the host restores on its own (a scheduled run after a restart) is reopened
   * with her prompt and tools rather than the bare preset.
   */
  ctx.effect(() => {
    const stops = [
      scope.sessions.restore?.((sessionId) => pond.restoreOptions(sessionId)),
      scope.sessions.onStatus?.((event) => { scope.background?.(pond.sessionStatus(event).catch(() => {})) }),
    ].filter(Boolean)
    return () => { for (const stop of stops) stop() }
  }, 'yuchi: task sessions')

  /**
   * Bring back the sockets that were on when the workbench last closed.
   *
   * An "enabled" switch that only survives until the next restart is a memory,
   * not a setting. Every channel the fish had switched on comes back, not just
   * the one this build happened to ship first — with several platforms a fish can
   * be reachable on more than one. Delayed a moment so it does not compete with
   * the host boot; a failure is left in `lastError` for the page to show rather
   * than thrown, because one bad app id must not stop the pack from loading.
   */
  ctx.effect(() => {
    let disposed = false
    const timer = setTimeout(async () => {
      for (const fish of pond.list()) {
        if (disposed) return
        for (const channel of pond.channelsOf(fish)) {
          if (disposed) return
          try { await scope.request(() => channel.start()) } catch { /* surfaced in status */ }
        }
      }
    }, 1_500)
    if (typeof timer?.unref === 'function') timer.unref()
    return () => { disposed = true; clearTimeout(timer) }
  }, 'yuchi: reconnect channels')
}

export { manifest }

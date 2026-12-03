/**
 * The channel layer, one entry point.
 *
 * `channel.mjs` re-exports this so callers that imported the old single-adapter
 * module keep working; the split is an internal rearrangement, not a new API.
 *
 * @module yuchi/channel
 */

export { ChannelBase, blankChannelState, credentialRef } from './base.mjs'
export {
  CHANNELS, allKeys, byKey, defaultKey, entryFor, isAdmitted, keys, publicEntry,
  setHostChannels, unsupportedReason,
} from './registry.mjs'
export { FEISHU_ENTRY, FeishuChannel } from './feishu.mjs'
export { WECOM_ENTRY, WecomChannel, openWebSocket, truncateBytes } from './wecom.mjs'

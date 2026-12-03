/**
 * Re-export of the channel layer.
 *
 * The channel used to be one Feishu adapter in this file. It is now a base class
 * plus one adapter per platform under `channel/`, because admission, dedupe, the
 * turn and the voice decision were never about Feishu — they only looked that way
 * while there was one channel.
 *
 * This file stays as the import path three callers already use (`pond.mjs`,
 * `gateway.mjs`, the tests), so the rearrangement does not turn into a rename
 * commit on top of a behaviour change.
 *
 * @module yuchi/channel-entry
 */

export * from './channel/index.mjs'
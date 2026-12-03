/**
 * How many matches are still running.
 *
 * Running turns include the final turn being settled before a requested pause.
 * The dialog that used to live here moved to the host: every pack now asks
 * `ui.useDialog()` for the pending guard, Escape and focus, and keeps only its
 * own markup.
 */
export const activeMatchCount = matches => matches.filter(match => ['running', 'pausing'].includes(match.status)).length

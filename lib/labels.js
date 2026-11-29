// Job labels are whole commands.
//
// A `run_in_background` job's `label` is the command line it was started with —
// for a `pwsh -Command` call that is a multi-line script. Rendering it verbatim
// in a table cell blows the layout apart, and quoting it inside an alert message
// buries the numbers that matter. So one place turns a label into a single-line
// short tag; the full text stays available for the `title` tooltip and the
// expandable area in the panel.

/** Longest short tag, including the ellipsis. 60–80 is the readable range. */
export const SHORT_LABEL_MAX = 72

/**
 * Collapse a command into a one-line tag.
 *
 * - a multi-line command keeps its first non-empty line and gains an ellipsis
 * - runs of whitespace become one space
 * - longer than `max` is cut at a word-ish boundary and gains an ellipsis
 * - an empty/missing label yields '' so callers can fall back to the kind
 */
export function shortLabel(value, max = SHORT_LABEL_MAX) {
  const limit = Number.isFinite(max) ? Math.max(8, Math.floor(max)) : SHORT_LABEL_MAX
  const raw = String(value ?? '').replace(/\r\n?/g, '\n')
  const lines = raw.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
  if (lines.length === 0) return ''
  const first = lines[0].replace(/\s+/g, ' ')
  let text = first
  if (text.length > limit) {
    // Prefer cutting at the last space so a tag reads like a phrase; fall back
    // to a hard cut for commands without spaces.
    const hard = text.slice(0, limit - 1)
    const space = hard.lastIndexOf(' ')
    const cut = space > Math.floor(limit * 0.5) ? hard.slice(0, space) : hard
    text = `${cut.trimEnd()}…`
  }
  // "First line + ellipsis" even when that line is short: there is more text.
  if (lines.length > 1 && !text.endsWith('…')) text = `${text}…`
  return text
}

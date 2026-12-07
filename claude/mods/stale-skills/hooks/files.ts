// The files Claude Code re-attaches after a compaction (attachment type
// `file`, the last five read with the Read tool, in full), turned into a list
// of paths. Pure text handling, no engine in it, so node tests it directly
// (claude/tests/stale-skills-test.mjs).
//
// A restored file's text is two blocks joined by a newline: the call that
// "made" it, `Called the Read tool with the following input: {"file_path":...}`,
// then `Result of calling the Read tool:` and the numbered content.

const CALL = /Called the Read tool with the following input: (\{[^\n]*\})/

export const LEAD =
  'Files read before the compaction, not restored in full; Read any that are still useful when you need the detail:'

export const MAX_LISTED = 15

/** The path a restored file's text was made for, or undefined when it is not in the form this reads. */
export const pathOfRestored = (text: string): string | undefined => {
  const call = CALL.exec(text)?.[1]

  if (call === undefined) return undefined

  try {
    const path = (JSON.parse(call) as { file_path?: unknown }).file_path

    return typeof path === 'string' && path !== '' ? path : undefined
  } catch {
    return undefined
  }
}

/**
 * The paths read with the Read tool in the transcript's latest stretch between
 * two compactions that holds any, most recent first, each once. The stretch
 * is the one since the previous compaction whether or not the boundary of the
 * running one is written yet (then the last stretch is empty and is passed over).
 *
 * @param jsonl the main transcript file's text, one JSON record per line
 */
export const readPaths = (jsonl: string): string[] => {
  const stretches: string[][] = [[]]

  for (const line of jsonl.split('\n')) {
    if (line.includes('"compact_boundary"')) {
      try {
        const row = JSON.parse(line) as { type?: unknown; subtype?: unknown }

        if (row.type === 'system' && row.subtype === 'compact_boundary') stretches.push([])
      } catch {
        // A line that is not JSON is not a boundary.
      }

      continue
    }

    if (!line.includes('"type":"tool_use"') || !line.includes('"name":"Read"')) continue

    try {
      const row = JSON.parse(line) as {
        isSidechain?: unknown
        message?: { content?: { type?: string; name?: string; input?: { file_path?: unknown } }[] }
      }

      if (row.isSidechain === true || !Array.isArray(row.message?.content)) continue

      for (const block of row.message.content) {
        const path = block.input?.file_path

        if (block.type === 'tool_use' && block.name === 'Read' && typeof path === 'string' && path !== '') {
          stretches.at(-1)?.push(path)
        }
      }
    } catch {
      // Not a record this reads.
    }
  }

  const latest = stretches.findLast(s => s.length > 0) ?? []

  return [...new Set(latest.reverse())]
}

/** The list's text: the lead line, then one path per line. */
export const render = (paths: readonly string[]) => [LEAD, ...paths.map(p => `- ${p}`)].join('\n')

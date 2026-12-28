import type { Register } from 'claude-code'

// `/desk-cloud <session id>`: lists the newest events of one cloud session and
// writes them to $DESK_CLOUD_DIR/answer-<id>.json, for the desk's server
// (lib/cloud-read.mjs, which starts this). No model turn, and no other call.
//
// The limit counts events that are not shown too, so a page can hold none and
// only say that there are more: it then reads further back, BACK times at most,
// and after that answers `unseen`. A turn's end found further back says so
// too: what came after it is not shown, so the session has gone on since.
const BACK = 3
const EVENT = /^\[[^\]]* \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC[^\]]*\]\s*$/
const MORE = /^\[more pages · first (\S+) · /
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'desk-cloud', description: 'Read one cloud session' })
    return next(e)
  })

  on('command.run', { command: 'desk-cloud' }, async ($, e) => {
    const id = String((e as { args?: string }).args ?? '').trim()
    const root = await $.env.get('DESK_CLOUD_DIR')
    if (!root || !/^session_[A-Za-z0-9]+$/.test(id)) return { text: 'desk-cloud: no such session' }

    let answer: Record<string, unknown>
    try {
      // The newest page, or the one before event `before`.
      const page = async (before?: string) => {
        const r = await $.tool.call({ tool: 'mcp__claude-code-remote__list_events', session_id: id, limit: 30, ...(before ? { before_id: before } : {}) } as never) as { deny?: string; isError?: boolean; text?: string }
        if (r.deny != null || r.isError) throw new Error(String(r.deny ?? r.text ?? ''))
        const lines = String(r.text ?? '').split('\n')
        const more = lines.map(l => MORE.exec(l)?.[1]).find(Boolean)
        const last = lines.filter(l => EVENT.test(l)).at(-1)
        return { text: lines.join('\n'), last, more }
      }
      let at = await page()
      let back = 0
      for (; back < BACK && !at.last && at.more; back++) at = await page(at.more)
      answer = back && (!at.last || at.last.startsWith('[turn ended ')) ? { unseen: true } : { text: at.text }
    } catch (err) {
      answer = { failed: String((err as Error)?.message ?? err) }
    }
    await $.fs.write(`${root}/answer-${id}.json`, JSON.stringify(answer))
    return { text: 'desk-cloud: done' }
  })
}

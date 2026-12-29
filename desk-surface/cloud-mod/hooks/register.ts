import type { Register } from 'claude-code'

// `/desk-cloud <session id> [<event id>]`: lists events of one cloud session
// and writes the pages to $DESK_CLOUD_DIR/answer-<id>.json, for the desk's
// server (lib/cloud-read.mjs, which starts this). No model turn, and no other
// call.
//
// With an event id, what came after it, FORWARD pages at most. Without one,
// where that is not enough to catch up, or where the id can no longer be read
// from, the newest page and the ones before it,
// BACK in all: `fresh`, which replaces what the server kept. A page holds what
// there is room for, and its limit counts events that are not shown too, so it
// can hold none and only say that there are more.
const LIMIT = 30
const FORWARD = 8
const BACK = 5
const FOOT = /^\[(no )?more pages · first (\S+) · last (\S+)\]\s*$/m
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'desk-cloud', description: 'Read one cloud session' })
    return next(e)
  })

  on('command.run', { command: 'desk-cloud' }, async ($, e) => {
    const [id = '', from] = String((e as { args?: string }).args ?? '').trim().split(' ')
    const root = await $.env.get('DESK_CLOUD_DIR')
    if (!root || !/^session_[A-Za-z0-9]+$/.test(id)) return { text: 'desk-cloud: no such session' }

    let answer: Record<string, unknown>
    try {
      const page = async (cursor: Record<string, string> = {}) => {
        const r = await $.tool.call({ tool: 'mcp__claude-code-remote__list_events', session_id: id, limit: LIMIT, ...cursor } as never) as { deny?: string; isError?: boolean; text?: string }
        if (r.deny != null || r.isError) throw new Error(String(r.deny ?? r.text ?? ''))
        const text = String(r.text ?? '')
        const [, none, first, last] = FOOT.exec(text) ?? []
        return { text, first, last, more: first != null && !none }
      }
      const pages: string[] = []
      let behind = false
      if (from) {
        for (let at = from; pages.length < FORWARD;) {
          let p
          try {
            p = await page({ after_id: at })
          } catch (err) {
            if (pages.length) throw err
            behind = true
            break
          }
          pages.push(p.text)
          behind = p.more
          if (!p.more || !p.last) break
          at = p.last
        }
      }
      const fresh = !from || behind
      if (fresh) {
        pages.length = 0
        let p = await page()
        pages.push(p.text)
        while (p.more && p.first && pages.length < BACK) pages.unshift((p = await page({ before_id: p.first })).text)
      }
      answer = { pages, fresh }
    } catch (err) {
      answer = { failed: String((err as Error)?.message ?? err) }
    }
    await $.fs.write(`${root}/answer-${id}.json`, JSON.stringify(answer))
    return { text: 'desk-cloud: done' }
  })
}

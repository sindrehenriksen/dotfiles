import type { Register } from 'claude-code'

// `/desk-draft <run>`: makes the one connector call the desk's server wrote
// to <run>/call.json (lib/placing.mjs, which starts this and reads the
// answer). No model turn, and nothing but these two calls, which make a
// draft and send nothing.
const ALLOWED = [
  ['claude.ai Slack', 'slack_send_message_draft'],
  ['claude.ai Gmail', 'create_draft'],
]

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'desk-draft', description: 'Place one approved message as a draft' })
    return next(e)
  })

  on('command.run', { command: 'desk-draft' }, async ($, e) => {
    const run = String((e as { args?: string }).args ?? '').trim()
    const root = await $.env.get('DESK_DRAFT_DIR')
    if (!root || !/^[a-z0-9]{8,32}$/.test(run)) return { text: 'desk-draft: no such run' }

    const dir = `${root}/${run}`
    let result: Record<string, unknown>
    try {
      const { server, tool, input } = JSON.parse(await $.fs.read(`${dir}/call.json`))
      if (!ALLOWED.some(([s, t]) => s === server && t === tool)) throw new Error('refused: not a draft tool')
      // From here on, no answer means it may have been placed.
      await $.fs.write(`${dir}/started`, '')
      const r = await $.mcp.call(server, tool, input)
      const said = r.content.map((b: { text?: string }) => b.text ?? '').join('')
      const whole = (r as { structuredContent?: unknown }).structuredContent
      result = { isError: r.isError === true, text: said || (whole ? JSON.stringify(whole) : '') }
    } catch (err) {
      result = { threw: String((err as Error)?.message ?? err) }
    }
    await $.fs.write(`${dir}/result.json`, JSON.stringify(result))
    return { text: 'desk-draft: done' }
  })
}

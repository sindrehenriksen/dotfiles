import type { Register } from 'claude-code'
import { MAX_LISTED, pathOfRestored, readPaths, render } from './files'
import { type Disk, type Filtered, filter } from './sections'

// After a compaction the engine re-attaches the text of every skill invoked
// before it, as it was when loaded. This leaves out the ones that are gone
// from disk, and points at the file for the ones that changed. It also swaps
// the restored text of the last five files read for a list of paths: those
// since the previous compaction when the transcript can be read, else the
// five.
export const register: Register = (on, options) => {
  let hasSaidUnparsed = false
  // The files of one compaction arrive as one attachment each, in a burst.
  // The first carries the whole list; the rest are left out, or add their own
  // line when the list does not name them.
  let batch: { at: number; listed: Set<string> } | undefined

  on('prompt.attachment', { type: 'file' }, async ($, e, next) => {
    if (options.isFileListed === false) return next(e)

    const path = pathOfRestored(e.text)

    if (path === undefined) return next(e)

    const isNew = batch === undefined || Date.now() - batch.at > 30_000

    if (!isNew && batch?.listed.has(path)) return { text: null }
    if (!isNew) {
      batch?.listed.add(path)

      return { text: `- ${path}` }
    }

    const found: string[] = []

    try {
      const { transcriptPath } = await $.session.info()

      if (transcriptPath !== '') {
        for (const candidate of readPaths(await $.fs.read(transcriptPath))) {
          if (found.length >= MAX_LISTED) break
          if (candidate === path || (await $.fs.exists(candidate).catch(() => true)) === true) found.push(candidate)
        }
      }
    } catch {
      $.ui.log('stale-skills: could not read the transcript for the file list; listing the restored files', {
        to: 'debug',
      })
    }

    const paths = found.includes(path) ? found : [path, ...found]

    batch = { at: Date.now(), listed: new Set(paths) }

    return { text: render(paths) }
  })

  on('prompt.attachment', { type: 'invoked_skills' }, async ($, e, next) => {
    let result: Filtered = { status: 'same' }

    try {
      const look = async (dir: string): Promise<Disk> => {
        const isDirThere = await $.fs.exists(dir).catch(() => undefined)

        if (isDirThere !== true) return { isDirThere }

        const path = `${dir}/SKILL.md`
        const isFileThere = await $.fs.exists(path).catch(() => undefined)

        if (isFileThere === false) return { isDirThere, skillText: null }
        if (isFileThere === undefined) return { isDirThere }

        return { isDirThere, skillText: await $.fs.read(path).catch(() => undefined) }
      }

      result = await filter(String(e.text), look, {
        isChangedReplaced: options.isChangedReplaced !== false,
        isListed: options.isSkillListed !== false,
      })

      if (result.status === 'unparsed' && !hasSaidUnparsed) {
        hasSaidUnparsed = true
        $.ui.log('stale-skills: the restored skills text is not in the form this mod reads; left as it is')
      }

      if (result.status === 'rewritten') {
        $.ui.log(
          `stale-skills: left out [${result.dropped.join(', ')}], marked changed [${result.changed.join(', ')}]`,
          { to: 'debug' },
        )
      }
    } catch {
      result = { status: 'same' }
    }

    if (result.status !== 'rewritten') return next(e)
    if (result.text === null) return { text: null }

    return next({ ...e, text: result.text })
  })
}

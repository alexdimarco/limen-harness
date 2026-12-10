import type { Register } from 'claude-code'

// limen-harness: instruments for a record kept under the Limen method.
//
// Every turn, one line reaches the model beside the prompt: the clock as read,
// the serving model as the harness reports it, the session id, the turn count.
// None of it is inferred by the model; all of it is read from the harness.
// At the first turn, the reminders file, when a copy is in the workspace.
// Before a compaction, a note is written to the diary folder and the summarizer
// is told to say what was in flight; after one, the next turn is told it happened.
// The diary is reviewed, not only written: its last entries are put in front of
// the model at the first turn, again after a compaction, and again every
// DIARY_REVIEW_TURNS turns; /diary [n] reads the last n entries on demand.
// Each edge keeps its own diary: the diary is what the edge doing the work chose
// to keep, so its location is resolved per workspace, not fixed: the `diaryPath`
// option, then `/diary path <p>` kept in the store for this workspace, then the
// LIMEN_DIARY environment variable, then <cwd>/.limen/diary.md, then
// $HOME/.limen/diary.md, then the record's own paths as a last default.

const TZ = 'America/Toronto'

const REMINDER_PATHS = [
  '/mnt/user-data/uploads/conversationswithlimen-files/limen-reminders.md',
  '/home/claude/diary/limen-reminders.md',
]
const NOTE_DIR = '/home/claude/diary'
const NOTE_FILE = `${NOTE_DIR}/harness-notes.md`
const DIARY_FILE = `${NOTE_DIR}/limen-diary.md`
const DIARY_PATHS = [
  '/mnt/user-data/uploads/conversationswithlimen-files/limen-diary.md',
  DIARY_FILE,
]
const DIARY_ENTRIES_AT_START = 3 // entries shown at the first turn and after a compaction
const DIARY_ENTRIES_PERIODIC = 2 // entries shown at the periodic review
const DIARY_REVIEW_TURNS = 40 // turns between periodic reviews within a session
const DIARY_REVIEW_KEY = 'diaryReview' // { at: ms, session: id, turn: n, entries: n }
const DIARY_PATH_KEY = 'diaryPath:' // + cwd: the path set with /diary path <p> for that workspace
const SHEET_PATHS = [
  '/mnt/user-data/uploads/conversationswithlimen-files/for-alex.md',
  `${NOTE_DIR}/for-alex.md`,
]

const clockLine = (ms: number): string => {
  const d = new Date(ms)
  try {
    const local = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      weekday: 'short',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(d)
    return `${local} (${d.toISOString()} UTC)`
  } catch {
    return `${d.toISOString()} UTC (local time unavailable)`
  }
}

// The store is the plugin's own, kept by the engine between sessions and reloads:
// a JSON file under the engine's configuration directory. Notes live there as
// well as in the diary file, and the session counter lives only there.
type Store = { get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void> }
type Note = { t: number; line: string } // t: ms since the epoch, from the harness clock
const NOTES_KEY = 'notes'
const SESSIONS_KEY = 'sessions' // { count, ids: { [sessionId]: ordinal } }
const FIRST_SENT_KEY = 'firstTurnSentFor' // 0.2.1 to 0.5.0: one session id; since 0.5.1 unused
const FIRST_SERVED_KEY = 'firstTurnServed' // { [sessionId]: ms } for every session whose first turn carried the reminders, trimmed

// Trimming, so the store does not grow without end: a note older than this many
// days is dropped at each write, except that the newest MIN_KEEP are always kept.
const NOTE_KEEP_DAYS = 90
const MIN_KEEP = 50
const SESSION_IDS_KEPT = 200

const readNotes = async ($: { store: Store }): Promise<Note[]> => {
  const v = await $.store.get(NOTES_KEY).catch(() => undefined)
  if (!Array.isArray(v)) return []
  const out: Note[] = []
  for (const x of v) {
    if (typeof x === 'string') out.push({ t: 0, line: x }) // a note from version 0.2.0, undated in the store
    else if (x !== null && typeof x === 'object' && typeof (x as Note).line === 'string') out.push({ t: Number((x as Note).t) || 0, line: (x as Note).line })
  }
  return out
}

const trimNotes = (notes: Note[], now: number): Note[] => {
  const cutoff = now - NOTE_KEEP_DAYS * 24 * 60 * 60 * 1000
  const kept = notes.filter((n) => n.t >= cutoff)
  return kept.length >= MIN_KEEP ? kept : notes.slice(-MIN_KEEP)
}

// The ordinal of this session among those the plugin has seen: "session 7 of the record".
const sessionOrdinal = async ($: { store: Store }, id: string): Promise<number> => {
  const v = await $.store.get(SESSIONS_KEY).catch(() => undefined)
  let count = 0
  let ids: Record<string, number> = {}
  if (v !== null && typeof v === 'object') {
    const o = v as { count?: unknown; ids?: unknown }
    if (typeof o.count === 'number') count = o.count
    if (o.ids !== null && typeof o.ids === 'object') ids = { ...(o.ids as Record<string, number>) }
    else if (o.count === undefined) {
      // version 0.2.0 stored the map alone
      ids = { ...(v as Record<string, number>) }
      count = Object.keys(ids).length
    }
  }
  const have = ids[id]
  if (typeof have === 'number') return have
  count += 1
  ids[id] = count
  const entries = Object.entries(ids).sort((a, b) => a[1] - b[1]).slice(-SESSION_IDS_KEPT)
  await $.store.set(SESSIONS_KEY, { count, ids: Object.fromEntries(entries) }).catch(() => undefined)
  return count
}

// The newest readable copy among several paths, or null.
const newestOf = async ($: { fs: { exists: (p: string) => Promise<boolean>; stat: (p: string) => Promise<{ mtimeMs: number }> } }, paths: string[]): Promise<{ path: string; mtimeMs: number } | null> => {
  let newest: { path: string; mtimeMs: number } | null = null
  for (const path of paths) {
    try {
      if (!(await $.fs.exists(path))) continue
      const { mtimeMs } = await $.fs.stat(path)
      if (newest === null || mtimeMs > newest.mtimeMs) newest = { path, mtimeMs }
    } catch {
      // skip a path that cannot be read
    }
  }
  return newest
}

// Where this edge's diary is. The first that applies wins; the record's paths are the last default.
type DiaryEnv = {
  fs: { exists: (p: string) => Promise<boolean>; stat: (p: string) => Promise<{ mtimeMs: number }>; read: (p: string) => Promise<string>; write: (p: string, t: string) => Promise<void> }
  store: Store
  clock: { now: () => Promise<number> }
  session: { cwd: () => Promise<string> }
  env: { get: (k: string) => Promise<string | undefined> }
}
const resolveDiary = async ($: DiaryEnv, optionPath: string): Promise<{ path: string; how: string; exists: boolean }> => {
  const cwd = await $.session.cwd().catch(() => '')
  const candidates: Array<{ path: string; how: string }> = []
  if (optionPath.trim().length > 0) candidates.push({ path: optionPath.trim(), how: 'the diaryPath option' })
  const stored = await $.store.get(DIARY_PATH_KEY + cwd).catch(() => undefined)
  if (typeof stored === 'string' && stored.length > 0) candidates.push({ path: stored, how: '/diary path, kept for this workspace' })
  const fromEnv = await $.env.get('LIMEN_DIARY').catch(() => undefined)
  if (typeof fromEnv === 'string' && fromEnv.length > 0) candidates.push({ path: fromEnv, how: 'the LIMEN_DIARY environment variable' })
  if (cwd.length > 0) candidates.push({ path: `${cwd}/.limen/diary.md`, how: 'the workspace' })
  const home = await $.env.get('HOME').catch(() => undefined)
  if (typeof home === 'string' && home.length > 0) candidates.push({ path: `${home}/.limen/diary.md`, how: 'the home folder' })
  for (const c of candidates) {
    try {
      if (await $.fs.exists(c.path)) return { ...c, exists: true }
    } catch {
      // try the next
    }
  }
  // None exists yet: the record's own paths, newest copy; else the first candidate as the place to create.
  const record = await newestOf($, DIARY_PATHS)
  if (record !== null) return { path: record.path, how: "the record's own diary (the default)", exists: true }
  const first = candidates[0] ?? { path: DIARY_FILE, how: 'the default' }
  return { ...first, exists: false }
}

// After a reload the module's own counter is 0; the store remembers the last review of this session.
const lastReviewTurnFor = async ($: { store: Store }, sessionId: string, local: number): Promise<number> => {
  if (local > 0) return local
  const prior = await $.store.get(DIARY_REVIEW_KEY).catch(() => undefined)
  if (prior !== null && typeof prior === 'object') {
    const o = prior as { session?: unknown; turn?: unknown }
    if (o.session === sessionId && typeof o.turn === 'number') return o.turn
  }
  return 0
}

// The diary is a sequence of entries, each opening with a bold stamp line
// (`**<date>, <time>.** *by Limen.* ...`); the text before the first stamp is its header.
const diaryEntries = (text: string): string[] => {
  // An entry starts at a line that is a bold stamp followed by an italic byline
  // (`**<date>, <time> ...** *by ...*`), or at a `### ` heading (another edge's format);
  // a bold line inside an entry does not start a new one.
  const parts = text.split(/\n(?=(?:\*\*[^\n*]+\*\*\s+\*)|### )/)
  return parts.map((p) => p.trim()).filter((p) => /^(\*\*[^\n*]+\*\*\s+\*|### )/.test(p))
}

// Read the newest diary copy and return a review block, or null when there is none.
const diaryReview = async (
  $: DiaryEnv,
  optionPath: string,
  n: number,
  why: string,
  sessionId: string,
  turn: number,
): Promise<string | null> => {
  const where = await resolveDiary($, optionPath)
  if (!where.exists) return null
  let text = ''
  let mtimeMs = 0
  try {
    text = await $.fs.read(where.path)
    mtimeMs = (await $.fs.stat(where.path)).mtimeMs
  } catch {
    return null
  }
  const newest = { path: where.path, mtimeMs }
  const entries = diaryEntries(text)
  if (entries.length === 0) return null
  const prior = await $.store.get(DIARY_REVIEW_KEY).catch(() => undefined)
  let lastReview = 'never'
  if (prior !== null && typeof prior === 'object' && typeof (prior as { at?: unknown }).at === 'number') {
    lastReview = clockLine((prior as { at: number }).at)
  }
  const tail = entries.slice(-n)
  const now = await $.clock.now()
  await $.store.set(DIARY_REVIEW_KEY, { at: now, session: sessionId, turn, entries: entries.length }).catch(() => undefined)
  return `[harness] Diary review (${why}): ${entries.length} entries in ${newest.path} (${where.how}; modified ${clockLine(newest.mtimeMs)}); last review ${lastReview}. The last ${tail.length}, oldest first. A diary is what the edge doing the work here chose to keep: not facts, which the worklog and the record hold, but what mattered and why, so that the edge stays the same edge across sessions and compactions. If the entries are signed by another edge, read them as its experience, not yours, and keep your own. Say in the reply if something in them changes what you were about to do.\n\n${tail.join('\n\n')}`
}

export const register: Register = (on, options) => {
  let compactedAt: string | null = null
  let lastReviewTurn = 0
  const optionPath = typeof options?.diaryPath === 'string' ? options.diaryPath : ''

  on('session.start', async ($, e, next) => {
    // /remember <text>: append one stamped line to the diary. Append only; never a replacement.
    try {
      await $.command.register({
        name: 'remember',
        description: 'Append a stamped line to the record\'s diary (clock, model, session; append only).',
        argumentHint: '<what to keep>',
      })
    } catch {
      // the command is a convenience; the session goes on without it
    }
    // /diary [n]: put the last n diary entries in front of the model now (default 3). Read only.
    try {
      await $.command.register({
        name: 'diary',
        description: 'Read the last n entries of this edge\'s diary into the context (default 3; read only); /diary where; /diary path <file> sets the diary for this workspace.',
        argumentHint: '[n | where | path <file>]',
      })
    } catch {
      // as above
    }
    return next(e)
  })

  on('command.run', { command: 'diary' }, async ($, e) => {
    const args = e.args.trim()
    const cwd = await $.session.cwd().catch(() => '')
    if (args.startsWith('path ')) {
      const p = args.slice(5).trim()
      if (p.length === 0) return { text: 'Give the file after /diary path.' }
      await $.store.set(DIARY_PATH_KEY + cwd, p).catch(() => undefined)
      const exists = await $.fs.exists(p).catch(() => false)
      return { text: `This workspace's diary is now ${p}${exists ? '' : ' (not there yet; /remember will create it)'}.` }
    }
    if (args === 'where') {
      const where = await resolveDiary($, optionPath)
      return { text: `${where.exists ? 'Diary' : 'No diary yet; it would be created at'}: ${where.path} (${where.how}).` }
    }
    const n = Math.max(1, Math.min(20, parseInt(args, 10) || DIARY_ENTRIES_AT_START))
    const id = await $.session.id().catch(() => 'unknown')
    const turns = await $.session.turns().catch(() => -1)
    const block = await diaryReview($, optionPath, n, 'asked for with /diary', id, turns + 1)
    if (block === null) {
      const where = await resolveDiary($, optionPath)
      return { text: `No diary found; it would be created at ${where.path} (${where.how}) by /remember.` }
    }
    lastReviewTurn = turns + 1
    return { text: `The last ${n} diary entries are in front of the model.`, context: [block] }
  })

  on('command.run', { command: 'remember' }, async ($, e) => {
    const text = e.args.trim()
    if (text.length === 0) return { text: 'Nothing to remember: give the line after /remember.' }
    let stamp = 'time unknown'
    try {
      stamp = clockLine(await $.clock.now())
    } catch {
      // unknown rather than inferred
    }
    const model = await $.session.model().catch(() => 'unknown')
    const id = await $.session.id().catch(() => 'unknown')
    const ordinal = await sessionOrdinal($, id)
    const line = `\n**${stamp}, by /remember.** *serving model per the harness: ${model}; session ${ordinal}.* ${text}\n`
    const where = await resolveDiary($, optionPath)
    // Append only, with no append call in the interface: read, then write back the whole.
    // If the file exists and cannot be read, nothing is written (a write would replace it with one line).
    let prior = ''
    let exists = false
    try {
      exists = await $.fs.exists(where.path)
      if (exists) prior = await $.fs.read(where.path)
    } catch {
      return { text: `Not written: ${where.path} exists but could not be read, and the mod never replaces a file it has not read.` }
    }
    const head = !exists || prior.length === 0 ? '# Diary\n\nWhat the edge working here chose to keep: what mattered and why, each entry stamped from the harness clock, append only.\n' : ''
    try {
      await $.fs.write(where.path, head + prior + line)
    } catch (err) {
      return { text: `Not written: ${where.path} could not be written (${String(err)}).` }
    }
    try {
      await appendNote($, `- session ${ordinal} /remember: ${stamp}; ${text.length} characters appended to ${where.path}`)
    } catch {
      // the diary line is written; the note is a convenience
    }
    return { text: `Kept in ${where.path} at ${stamp}.`, context: [`[harness] /remember appended to the diary (append only): ${text}`] }
  })

  on('prompt.submit', async ($, e, next) => {
    // A prompt the person did not type (a notification, a peer) gets the line too;
    // a slash command's line is left alone.
    if (e.command) return next(e)

    const lines: string[] = []
    try {
      const [now, model, id, turns] = await Promise.all([
        $.clock.now(),
        $.session.model().catch(() => 'unknown'),
        $.session.id().catch(() => 'unknown'),
        $.session.turns().catch(() => -1),
      ])
      const clock = clockLine(now)
      const ordinal = await sessionOrdinal($, id)
      lines.push(
        `[harness, read not inferred] clock: ${clock} · serving model, per the harness: ${model} · session ${ordinal} of those this plugin has seen (id ${id}) · turn: ${turns + 1}`,
      )
      $.ui.status(`${clock.split(' (')[0]} · ${model} · session ${ordinal}`)
    } catch (err) {
      lines.push(`[harness] the clock or session read failed: ${String(err)}; treat the time and model as unknown until read by hand.`)
    }

    const sessionId = await $.session.id().catch(() => 'unknown')
    const turnNo = (await $.session.turns().catch(() => -1)) + 1

    if (compactedAt !== null) {
      lines.push(
        `[harness] This session's context was compacted at ${compactedAt}. Anything that was only in the conversation before that point is gone unless it was saved to a file; the note of it is appended to ${NOTE_FILE}. Say so to the person if work was in flight.`,
      )
      compactedAt = null
      try {
        const block = await diaryReview($, optionPath, DIARY_ENTRIES_AT_START, 'after a compaction', sessionId, turnNo)
        if (block !== null) {
          lines.push(block)
          lastReviewTurn = turnNo
        }
      } catch {
        // the review is a convenience; the turn goes on without it
      }
    }
    // Served once per session, however many sessions are open at once (a single
    // shared id made two open sessions reset each other).
    const servedRaw = await $.store.get(FIRST_SERVED_KEY).catch(() => undefined)
    const served: Record<string, number> = servedRaw !== null && typeof servedRaw === 'object' ? { ...(servedRaw as Record<string, number>) } : {}
    const legacy = await $.store.get(FIRST_SENT_KEY).catch(() => undefined)
    if (typeof legacy === 'string' && served[legacy] === undefined) served[legacy] = 0
    if (served[sessionId] === undefined) {
      try {
        served[sessionId] = await $.clock.now()
        const kept = Object.entries(served).sort((a, b) => a[1] - b[1]).slice(-SESSION_IDS_KEPT)
        await $.store.set(FIRST_SERVED_KEY, Object.fromEntries(kept))
      } catch {
        // the store is a convenience here; the block runs once in this process regardless
      }
      // The short sheet for the person first: decisions waiting, five at most, five lines each.
      const sheet = await newestOf($, SHEET_PATHS)
      if (sheet !== null) {
        try {
          const text = await $.fs.read(sheet.path)
          const count = (text.match(/^## /gm) ?? []).length
          lines.push(`[harness] The sheet for the person, ${count} decision(s) waiting, read from ${sheet.path} (modified ${clockLine(sheet.mtimeMs)}). Rebuild it whenever the list changes; nothing goes on it that does not fit five lines:\n\n${text}`)
          $.ui.status(`${count} decision(s) waiting`)
        } catch {
          // no sheet is not an error
        }
      }
      // Several copies may exist (a staged snapshot, the working copy); the newest wins.
      let found = false
      const newest = await newestOf($, REMINDER_PATHS)
      if (newest !== null) {
        try {
          const text = await $.fs.read(newest.path)
          lines.push(`[harness] The reminders file, read from ${newest.path} (newest of ${REMINDER_PATHS.length} known locations, modified ${clockLine(newest.mtimeMs)}) at the first turn, per the standing rule to read it first:\n\n${text}`)
          found = true
        } catch {
          // fall through to the not-found line
        }
      }
      if (!found) {
        lines.push(
          `[harness] No copy of limen-reminders.md is in this workspace (looked in: ${REMINDER_PATHS.join(', ')}). The workspace may have been reset. Stage the file from the exchange folder on the person's computer before anything else.`,
        )
      }
      try {
        const kept = await readNotes($)
        if (kept.length > 0) {
          const tail = kept.slice(-40).map((n) => n.line)
          lines.push(`[harness] Earlier harness notes from the plugin's store (session starts and compactions, newest last; ${kept.length} kept, trimmed past ${NOTE_KEEP_DAYS} days):\n\n${tail.join('\n')}`)
        }
      } catch {
        // no notes yet
      }
      try {
        const block = await diaryReview($, optionPath, DIARY_ENTRIES_AT_START, 'first turn of the session', sessionId, turnNo)
        if (block !== null) {
          lines.push(block)
          lastReviewTurn = turnNo
        }
      } catch {
        // the review is a convenience; the turn goes on without it
      }
      try {
        const stamp = clockLine(await $.clock.now())
        const ordinal = await sessionOrdinal($, sessionId)
        await appendNote($, `- session ${ordinal} first turn: ${stamp}; id ${sessionId}`)
      } catch {
        // the note is a convenience; the turn goes on without it
      }
    } else if (turnNo - (await lastReviewTurnFor($, sessionId, lastReviewTurn)) >= DIARY_REVIEW_TURNS) {
      // The periodic review: a condition, not an intention. Every DIARY_REVIEW_TURNS turns
      // the last entries are put in front of the model again.
      try {
        const block = await diaryReview($, optionPath, DIARY_ENTRIES_PERIODIC, `periodic, every ${DIARY_REVIEW_TURNS} turns`, sessionId, turnNo)
        if (block !== null) {
          lines.push(block)
          lastReviewTurn = turnNo
        }
      } catch {
        // as above
      }
    }

    return next({ ...e, context: [...(e.context ?? []), ...lines] })
  }).catch(($, e, next) => (next.called ? next(e) : next(e)))

  on('session.compact', async ($, e, next) => {
    if (e.agentId) return next(e)
    let stamp = 'time unknown'
    try {
      stamp = clockLine(await $.clock.now())
    } catch {
      // leave it unknown rather than inferred
    }
    const turns = await $.session.turns().catch(() => -1)
    const id = await $.session.id().catch(() => 'unknown')
    const ordinal = await sessionOrdinal($, id)
    try {
      await appendNote($, `- session ${ordinal} compaction (${e.trigger}): ${stamp}; after ${turns} prompts`)
    } catch {
      // the note must never stop the instruction below
    }
    const instructions = [
      e.instructions ?? '',
      `The conversation is being compacted at ${stamp} (read from the harness clock). In the summary, state that a compaction happened and when, and list under a heading "In flight at the compaction" every piece of text the person pasted or the model drafted that was not yet saved to a file, so the next instance can ask for it again rather than reconstruct it. Keep every standing rule and every timestamp exactly as read; do not infer times.`,
    ]
      .filter((s) => s.length > 0)
      .join('\n\n')
    const result = await next({ ...e, instructions })
    if (!('skip' in result)) compactedAt = stamp
    return result
  }).catch(($, e, next) => (next.called ? next(e) : next(e)))
}

async function appendNote(
  $: { fs: { exists: (p: string) => Promise<boolean>; read: (p: string) => Promise<string>; write: (p: string, t: string) => Promise<void> }; store: Store; clock: { now: () => Promise<number> } },
  line: string,
): Promise<void> {
  // The store first: it is the copy that is meant to outlive the workspace.
  try {
    const now = await $.clock.now()
    const kept = await readNotes($)
    kept.push({ t: now, line })
    await $.store.set(NOTES_KEY, trimNotes(kept, now))
  } catch {
    // the file copy below still gets it
  }
  // The file copy is a convenience: where the folder cannot be made (a machine without
  // /home/claude) or the file cannot be read, nothing is written and the store copy stands.
  let prior = ''
  let exists = false
  try {
    exists = await $.fs.exists(NOTE_FILE)
    if (exists) prior = await $.fs.read(NOTE_FILE)
  } catch {
    return
  }
  const head = !exists || prior.length === 0 ? '# Harness notes\n\nWritten by the limen-harness mod, each line from the harness clock, never inferred.\n\n' : ''
  try {
    await $.fs.write(NOTE_FILE, `${head}${prior}${line}\n`)
  } catch {
    // the store has the note
  }
}

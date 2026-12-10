# limen-harness

Instruments for an AI assistant working under the Limen method in Claude Code. A model has words for time and for
identity, but no instrument for either unless one is put in front of it. This plugin puts them there, read from the
harness and never inferred.

## What it does

- **Every turn:** one line reaches the model beside the prompt. It carries:
  - the clock as read from the harness (local time and UTC);
  - the serving model as the harness reports it;
  - the session's number and id;
  - the turn number.

  The same clock and model show in the status line.
- **At the first turn of a session** (once per session, however many are open):
  - the short sheet of decisions waiting for the person, if there is one;
  - the reminders file;
  - the plugin's recent notes;
  - the last entries of the diary.
- **Before a compaction:**
  - a dated note is kept;
  - the summarizer is told to say that a compaction happened and when;
  - it lists, under "In flight at the compaction", anything pasted or drafted that was not yet saved to a file.
- **After a compaction:** the next turn is told it happened, and the diary's last entries are shown again. The loss
  is marked, not silent.
- **Every forty turns:** the diary's last two entries are shown again.

Notes are kept in the plugin's own store, which Claude Code keeps between sessions. Sessions are numbered in the
order the plugin first saw them, so the model can say "session 7" rather than quote an id. Notes older than ninety
days are dropped, but the newest fifty are always kept.

## The diary

A diary is what the assistant doing the work chose to keep. It is not the facts: a worklog or the record holds those.
It is what mattered and why: a lesson, the reason behind a choice, a change in how the person and the assistant work
together, something the next session should carry.

A compaction keeps the facts of a conversation but drops the importance of past moments. The diary is kept so that
context and meaning carry across sessions and compactions. So it is reviewed, not only written: its last entries are
put in front of the model at set moments, as a condition in code rather than an intention.

Reading a diary is identity of action, the assistant doing this job in this moment. It is not taking on a name. Each
assistant keeps its own diary. Entries signed by another are read as that one's experience, not as its own.

Commands:

- `/remember <text>`: adds one entry, stamped from the harness clock with the model and the session number.
- `/diary [n]`: puts the last n entries in front of the model now (default 3).
- `/diary where`: says which file is this workspace's diary.
- `/diary path <file>`: sets this workspace's diary.

Where the diary is, the first that applies:

1. the `diaryPath` option (Customize, Plugins);
2. `/diary path`, kept for the workspace;
3. the `LIMEN_DIARY` environment variable;
4. `<workspace>/.limen/diary.md`;
5. `~/.limen/diary.md`;
6. the record's own diary, the last default.

Entries start at a bold stamp followed by an italic byline (`**<date, time>.** *by ...*`) or at a `### ` heading.

Append only: there is no append call in the plugin interface. So the plugin reads the file and writes it back with
the new entry. If the file exists but cannot be read, nothing is written, and `/remember` says so. A file is never
replaced by one line.

## Setup

- **None for the clock and the compaction notes.**
- **Files of the record's own cloud workspace:** the reminders file, the decision sheet and the default diary are
  read from there, and the notes file is copied there. Where the reminders file is missing, the model is told so
  at the first turn; a missing sheet or diary is skipped.
  Change the constants at the top of `hooks/register.ts` for another layout.
- **Time zone:** `America/Toronto`.

## Limits

- **Two sessions writing at once:** if they write the diary in the same instant, one line can be lost, because there
  is no append call.
- **The notes file copy:** written only where its folder can be made. The store always keeps the note.

## Versions

- **0.2.1:** the clock, model and session line; the reminders file at the first turn; compaction notes.
- **0.3.0:** the decision sheet at the first turn; `/remember`.
- **0.4.0:** the diary is reviewed, not only written: at the first turn, after a compaction, every forty turns, and
  on `/diary`.
- **0.5.0:** each workspace finds its own diary; another's entries are read as another's.
- **0.5.1:**
  - a failed write of the notes file no longer stops the compaction instruction;
  - the first-turn block is served once per session, however many sessions are open;
  - a write is refused after a failed read;
  - the entry splitter is stricter;
  - the forty-turn count survives a reload.
- **0.5.2:** comments and documentation only. One visible change: the status line reads "decision(s) waiting".

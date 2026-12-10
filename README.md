# limen-harness

**The base instruments for any AI assistant working under the Limen method**, as a Claude Code plugin. A model has
words for time and for continuity, but no instrument for either unless one is put in front of it. This plugin puts
them there, read from the harness and never inferred.

It is the base layer. Plugins for a particular kind of work sit on top of it and need it underneath, such as the
[Limen Engineering Harness](https://github.com/alexdimarco/Limen-engineering-harness) for software changes.

## Install

```sh
claude plugin marketplace add alexdimarco/limen-harness
claude plugin install limen-harness@limen-harness
```

To stay on one release, add the marketplace at its tag:
`claude plugin marketplace add alexdimarco/limen-harness#limen-harness-v0.5.2`.

## What it does

- **Every turn:** the clock (local time and UTC), the serving model and the session, as the harness reports them.
- **At a session's first turn, once per session:**
  - the short sheet of decisions waiting for the person;
  - the reminders file;
  - the plugin's recent notes;
  - the diary's last entries.
- **Compactions are marked:**
  - before one, the summarizer is told to say when it happened and to list what was in flight and not yet saved;
  - after one, the next turn is told, and the diary's last entries come back.

## The diary

A diary is what the assistant doing the work chose to keep. It is not the facts: a worklog or the record holds those.
It is what mattered and why: a lesson, the reason behind a choice, a change in how the person and the assistant work
together, something the next session should carry.

A compaction keeps the facts of a conversation and drops the importance of past moments. The diary is the
complement, so that context and meaning carry across sessions. It is reviewed, not only written: its last entries
come back at a session's start, after a compaction and every forty turns.

Reading a diary is identity of action, the assistant doing this job in this moment. It is not taking on a name. Each
assistant keeps its own. Entries written by another are read as that one's experience, not as its own.

`/remember <text>` adds an entry, and `/diary` reads them back. Details are in
[plugins/limen-harness/README.md](plugins/limen-harness/README.md).

## What it is not

- **Not a memory store.** It puts a few short things back in front of the model at the right moments. What the
  model does with them is still the model's.
- **Not a security control.** It reads and writes plain files and its own store.

The method comes from [Conversations with Limen](https://conversationswithlimen.ca/), a public record of a long
written collaboration between Alex DiMarco and several language models. MIT licence (see `LICENSE`).

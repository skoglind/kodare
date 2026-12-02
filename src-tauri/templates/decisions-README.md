<!-- Kodare template decisions-README v4. Kodare creates this file when it is missing and never changes it. -->

# Decisions

This folder holds the questions an AI agent (for example Claude Code in Kodare's Claude terminal) needs a person to
decide, and the person's answers. The agent writes a **decision** file; the user answers it in Kodare's Decision Inbox
(the Decisions widget in the Workspace tab, or the Decision Inbox window); Kodare writes the **answer** file. The files
are the only source of truth: there is no database, and they outlive any agent session.

If you are an AI agent, read this file before you create a decision or act on an answer.

## Rules in short

- You create decisions. You never write, edit, rename or delete an answer file, and you never answer a decision on
  the user's behalf, even when asked — point the user to Kodare's Decision Inbox instead. The one exception is auto
  mode (below), where you may _propose_ an answer.
- Every file here is immutable once created. Never edit a decision after creating it: to change it, create a new
  decision that supersedes it; to drop it, withdraw it.
- Recommendations never count as answers. A decision is answered only when an answer file exists.
- Use the `kodare-decision` command for everything it can do; it validates exactly as Kodare does.

## Files

| File                         | Written by                                     | Content                                  |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `DEC-NNNNNN.decision.yaml`   | you (`kodare-decision new`)                    | a decision                               |
| `DEC-NNNNNN.answer.yaml`     | Kodare                                         | the user's answer (version 1)            |
| `DEC-NNNNNN.answer.<n>.yaml` | Kodare                                         | a corrected answer (version n = 2, 3, …) |
| `DEC-NNNNNN.closed.yaml`     | you (`kodare-decision withdraw` / `supersede`) | the decision withdrawn or superseded     |
| `DEC-NNNNNN.proposed.yaml`   | you (`kodare-decision answer`, auto mode only) | your proposed answer                     |
| `DEC-NNNNNN.used.yaml`       | you (`kodare-decision used`)                   | you have acted on the active answer      |
| `archive/<year>/DEC-NNNNNN/` | Kodare (moves the files)                       | settled decisions, files unchanged       |
| `schema/*.schema.json`       | Kodare                                         | JSON Schemas of the files                |

`NNNNNN` is six digits (`DEC-000001`, …); IDs are never reused, archived ones included. Files are YAML, UTF-8, at most 256 KiB, without custom
tags, anchors or aliases. Unknown fields are rejected, except fields whose name starts with `x_` (your own notes).
Write the option IDs `yes` and `no` quoted (`"yes"`, `"no"`).

## The command

```sh
kodare-decision list [--pending] [--json]      # every decision and its status; shows the auto level
kodare-decision show DEC-000012 [--json]       # one decision, its active answer and earlier versions
kodare-decision new draft.yaml                 # create a decision (or `-` for stdin); prints its ID and path
kodare-decision validate [file …]              # check files (without arguments: the whole folder)
kodare-decision withdraw DEC-000012 [--reason "…"]
kodare-decision supersede DEC-000012 --by DEC-000014 [--reason "…"]
kodare-decision answer DEC-000012 proposal.yaml  # auto mode only: propose an answer
kodare-decision used DEC-000012 [--note "…"]   # you have acted on the active answer: it may be archived
kodare-decision wait DEC-000012 [--timeout 30m]  # until the user answers (run it in the background)
```

It finds this folder from `--dir <path>`, else the `KODARE_PROJECT` or `KODARE_AIWS` environment variable (set in
Kodare's terminals), else from the current directory. It never starts Kodare. Exit codes: 0 ok, 1 problems found or
refused, 2 usage error; `wait` also 3: still not answered when `--timeout` ran out.

## When to create a decision, and blocking

Create a decision when a choice needs the user. Decide how it affects your work:

- **Reversible** (cheap to change later): `priority: normal`, `blocking: []`, give a recommendation, and continue with
  the recommendation without waiting.
- **Hard to reverse**: `priority: blocking`, and list in `blocking` exactly the task IDs that must wait. Do not start
  those tasks until the decision is answered. Tasks not listed are not blocked; keep working on them.

`priority: blocking` requires at least one task ID in `blocking`, and `priority: normal` requires `blocking: []`.

Set `requires_human: true` on a decision the user must answer personally (security, money, data loss, or anything the
user said is theirs to decide); auto mode never applies to it.

## Writing a decision

Write a draft without `id` and `created_at` (the command sets them) and run `kodare-decision new draft.yaml`.

```yaml
schema_version: 1
title: Storage format for exported reports # ≤ 200 characters
category: data_model # product, architecture, security, data_model, persistence, interface,
#                      dependency, compatibility, requirements, maintenance, other
priority: blocking # blocking or normal
blocking: [T-42, T-43] # task IDs that wait; [] when normal
requires_human: false # optional; true = never answered in auto mode
context:
  description: | # Markdown, may contain code blocks
    Reports are exported from the report view; the new exporter needs one format.
  why_human_input: The format is visible to users and hard to change later.
  impact: Decides the exporter (T-42) and the import tool (T-43).
  task_id: T-41 # optional: the task that raised it
  alternatives: Keep plain text. # optional, Markdown
  files: # optional: links to project files, relative to the project root
    - path: src/report/export.rs
      line: 12 # optional
      note: the current exporter # optional
supersedes: [DEC-000007] # optional: decisions this one replaces
related: [DEC-000009] # optional: decisions to read with this one
questions:
  - id: format # [a-z][a-z0-9_]*, unique
    header: Format # short label, ≤ 16 characters
    prompt: Which file format should exported reports use?
    type: single
    options:
      - id: json
        label: JSON
        description: Easy to read back; larger files. # optional, Markdown
        preview: # optional, shown beside the option
          kind: code # code or markdown
          language: json # only with code
          content: |
            { "title": "Q3", "rows": [] }
      - id: csv
        label: CSV
  - id: targets
    header: Targets
    prompt: Where may reports be exported to?
    type: multiple
    min_select: 1 # optional, default 1
    max_select: 2 # optional, default the number of options
    options:
      - { id: disk, label: Local disk }
      - { id: clipboard, label: Clipboard }
      - { id: email, label: E-mail draft }
  - id: compress
    header: Compress
    prompt: Compress exports larger than 1 MiB?
    type: yes_no # options "yes" / "no"; give them only to change their labels
    required: false # optional, default true
  - id: naming
    header: File name
    prompt: How should exported files be named?
    type: text
    multiline: false # optional: true for long text
    max_length: 200 # optional
    placeholder: e.g. report-{date}.json # optional
recommendation: # optional; never counts as an answer
  - question_id: format
    option_ids: [json] # for a text question: text: "…" instead
    rationale: Round-trips without loss.
```

Question types:

| `type`     | The user                                       | Options                 | "Other" (`allow_other`) |
| ---------- | ---------------------------------------------- | ----------------------- | ----------------------- |
| `single`   | picks one option                               | 2–20                    | allowed by default      |
| `multiple` | picks `min_select`..`max_select` options       | 2–20                    | allowed by default      |
| `yes_no`   | picks yes or no                                | `"yes"`, `"no"` implied | off by default          |
| `text`     | writes text (one line, or long with multiline) | none                    | —                       |

With `allow_other`, the user may answer in their own words instead of picking an option. Every question also takes an
optional comment from the user. Several questions in one decision are answered together. Limits: ≤ 20 questions,
`title` ≤ 200 and `header` ≤ 16 characters, text fields ≤ 16 KiB, a preview ≤ 32 KiB. Questions are required unless
`required: false`.

All text is shown as inert Markdown or plain text: no HTML, scripts or remote images, and links are not followed. To
point at project files, use `context.files`.

If the command is not available, write the file by hand: take the next free ID (the highest `DEC-NNNNNN` in this
folder and in `archive/` plus one), add `id` and `created_at` (RFC 3339 with offset), create the file without overwriting anything (for
example `set -o noclobber` in the shell), then run `kodare-decision validate` on it if you can.

## Reading answers

Check for answers:

- at the start of a session (`kodare-decision list`);
- before starting any task listed in a decision's `blocking`;
- when the user says they answered;
- when Kodare tells you (below).

**Kodare tells you.** When the user answers or corrects a decision in Kodare (also when your proposal is accepted,
below), Kodare types one line into your prompt once you are idle with an empty prompt, never while you work or over a
question:

```text
Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`.
```

Several decisions share one line; a correction says `answer corrected (version 2)`. Read the decision, then go on
with what it decides. The user can switch the line off, and it comes only while Kodare runs: the files stay the only
source of truth, so check them as above too.

**Waiting on purpose.** To wait for an answer — a blocking decision and nothing else to do — run
`kodare-decision wait DEC-000012` as a background task (you are told when it ends) or with `--timeout` (`90`, `15m`,
`2h`). It returns as soon as the decision has an active answer and prints it as `show` does (exit 0); it exits 1 when
the decision was withdrawn or superseded without an answer (or is missing or stays invalid) and 3 when it is still
not answered at the timeout. It writes nothing.

An answer looks like this:

```yaml
schema_version: 1
decision_id: DEC-000012
decision_sha256: d3dee04c… # SHA-256 of the decision file when it was answered
answered_at: 2026-11-28T15:20:41+01:00
answer_version: 1
answered_by: user # or claude_auto (an accepted proposal)
answers:
  - question_id: format
    option_ids: [csv] # or other_text: "…" — the user's own answer instead of an option
  - question_id: targets
    option_ids: [disk, clipboard]
    comment: Clipboard only for small reports. # optional on every question
  - question_id: naming
    text: report-{title}-{date}
```

Optional questions the user skipped are missing from `answers`.

**Where an answer came from.** `answered_by` in the file is only a claim. `kodare-decision list` and `show` mark each
answer **answered in Kodare** when Kodare on this machine recorded writing exactly that file, and otherwise
**external — no Kodare record on this machine**: written by hand or by an agent, shipped with the repository, or
answered in Kodare on another machine or in another copy of the project. An external answer is still the answer, but
ask the user to confirm it before you act on it, unless they already told you about it (for example that they
answered on another machine).

**Corrections.** The user can correct an answer in Kodare. A correction is a new file `DEC-NNNNNN.answer.2.yaml`
(then `.3`, …) with `answer_version: 2`, `replaces_sha256` (the hash of the version it replaces) and often a `note`
with the reason. The earlier files stay. Always follow the **active** answer: `kodare-decision show` prints it (it is
the highest valid version whose chain back to version 1 is intact; an invalid or out-of-sequence version is never
active). Before relying on an answer you acted on earlier, check whether a newer version exists; if a correction
changes what you did, tell the user and follow the active answer from then on.

## Statuses

`kodare-decision list` shows each decision as:

- `pending` — waiting for the user (with a proposal: "Claude proposes …");
- `answered` — has an active answer (marked answered in Kodare or external, above);
- `withdrawn` / `superseded` — closed by you (shown with whether it had been answered); it blocks nothing;
- `invalid` — a file is broken, an ID is duplicated, or the decision was edited after it was answered; the reason is
  shown. Nothing is ever hidden or fixed silently.

## When you have acted on an answer: `used`, and the archive

Once you have carried out what the **active** answer decided, run `kodare-decision used DEC-000012` (optionally
`--note "…"` saying what you did). It creates `DEC-000012.used.yaml`, naming that answer version by its hash (one mark
per decision, final). Kodare then moves the decision — every file of it, under the same names, bytes unchanged — into
`archive/<year>/DEC-000012/`. A decision you never mark (and any withdrawn or superseded one) is archived after the
number of days the user set in Kodare. You never move, rename or delete a file yourself, and never write into
`archive/`.

- `kodare-decision list` shows the folder only and counts the archived decisions; `list --archived` lists them too, and
  `show DEC-…` reads an archived decision like any other.
- An archived decision is read-only and its ID stays taken. To reconsider it, create a new decision with
  `supersedes: [DEC-…]`.
- A mark covers the answer version it names. If the user corrects the answer after you marked it, the mark no longer
  counts (`show` says so): act on the active answer; the decision is archived later by its age.

## Withdrawing and superseding

You may close your own pending decisions; every file is kept:

- **Superseded** — the question changed: create a new decision with `supersedes: [DEC-…]`, or run
  `kodare-decision supersede DEC-old --by DEC-new`.
- **Withdrawn** — the question is no longer needed: `kodare-decision withdraw DEC-… --reason "…"`.

Both are final. An answered decision is not withdrawn; to reconsider it, create a new decision that supersedes it.

## Two machines

The files travel with Git; Kodare's record of who answered does not, so an answer given on another machine reads as
external here. Each answer file is created once: the same decision answered on two machines before they meet gives
two different `DEC-NNNNNN.answer.yaml` files, and the merge conflicts. Pull before answering and push after.

If it happens, `kodare-decision validate` names the file (`merge_conflict`) and the decision shows as invalid. Do not
resolve it yourself — it is an answer file. Tell the user: they keep one version (for example `git checkout --ours`
or `--theirs` on that file, then finish the merge) and, if the other should count, give it again in Kodare as a
correction. Two decisions created on two machines can take the same ID and conflict the same way: if neither has an
answer yet, keep one version of the decision file and create the other again with `kodare-decision new` (it takes the
next free ID); otherwise ask the user.

## Auto mode: proposing an answer

The user can switch on auto mode for the project in Kodare (default off). `kodare-decision list` shows the level:

- `auto: off` — never propose;
- `auto: normal` — you may propose answers to pending decisions with `priority: normal`;
- `auto: all_except_locked` — you may propose answers to any pending decision.

Never to a decision with `requires_human: true`. To propose, write the answers you would recommend, with your reason,
and run `kodare-decision answer DEC-000012 proposal.yaml`:

```yaml
answers:
  - question_id: format
    option_ids: [json]
rationale: Round-trips without loss, and the import tool reads it directly.
```

The command checks the level and the answers and creates `DEC-000012.proposed.yaml` (one proposal per decision,
final); it refuses when the level does not allow it. Never write a proposal file by hand. Kodare shows the proposal
with a countdown; if the user does not interrupt it, Kodare writes the answer (`answered_by: claude_auto`). If the user
interrupts, your proposal becomes a suggestion and the user answers. A proposal is not an answer: the decision stays
pending, and its blocked tasks wait, until the answer file exists.

## About this file

Kodare creates this file when it is missing and never changes or deletes it afterwards. Kodare reports when a newer
version of this file is bundled.

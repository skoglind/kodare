<!-- Kodare template decisions-README v9. Kodare creates this file when it is missing and changes it only when the user asks. -->

# Decisions

What an AI agent needs the user to decide. You write a **decision**; the user **answers** it in Kodare's Decision
Inbox, or in the chat when they ask to. The files are the only source of truth. Commands: `kodare-decision --help`;
formats: `schema/*.schema.json`; `kodare-decision validate` checks a draft.

## Rules

- Everything the user must decide goes here, never into the chat. You never write, edit or delete an answer by hand
  and never answer for the user.
- Files are immutable. To change a decision, supersede it; to drop it, withdraw it. Recommendations are not answers.
- Reversible choice: `priority: normal`, `blocking: []`, a recommendation, and go on with it. Hard to reverse:
  `priority: blocking` and list in `blocking` exactly the task IDs that must wait; other work continues.
- `requires_human: true` marks what is the user's alone (security, money, data loss).

## Files

`DEC-NNNNNN.decision.yaml` (you: `new`), `.answer.yaml` (Kodare, or `answer`) and `.answer.<n>.yaml` (corrections;
Kodare), `.closed.yaml` (you: `withdraw`, `supersede`), `.used.yaml` (you: `used`),
`archive/<year>/DEC-NNNNNN/` (Kodare moves settled decisions, unchanged). IDs are never reused. YAML, UTF-8, ≤ 256 KiB,
no tags, anchors or aliases; unknown fields are refused except `x_…`. Quote the option IDs `"yes"` and `"no"`.

## A draft for `new` (without `id` and `created_at`)

```yaml
schema_version: 1
title: Storage format for exported reports # ≤ 200 characters
category: data_model # product, architecture, security, data_model, persistence, interface, dependency, compatibility, requirements, maintenance, other
priority: blocking # or normal
blocking: [TASK-000042] # task IDs that wait; [] when normal
context:
  description: Markdown. The new exporter needs one format.
  why_human_input: Visible to users and hard to change later.
  impact: Decides the exporter (TASK-000042).
questions:
  - id: format # unique, [a-z][a-z0-9_]*
    header: Format # ≤ 16 characters
    prompt: Which file format should reports use?
    type: single # single, multiple (min_select, max_select), yes_no, text (multiline, max_length)
    options:
      - { id: json, label: JSON, description: Easy to read back }
      - { id: csv, label: CSV }
recommendation: # optional
  - { question_id: format, option_ids: [json], rationale: Round-trips without loss. }
```

Optional: `supersedes`, `related`, `context.files` (project paths), `alternatives`, option `preview`, `required: false`,
`allow_other`. Text is shown as inert Markdown: no HTML or scripts.

## Reading answers

Check at the start of a session (`kodare-decision list --pending`), before any task a decision blocks, when the user
says they answered, and when Kodare tells you `Kodare: DEC-… answered — read it with kodare-decision show`. To wait on
purpose run `kodare-decision wait DEC-… [--timeout 30m]` in the background (exit 0 answered, 1 closed without an
answer, 3 timeout). When you have acted on the active answer run `kodare-decision used DEC-…`.

- Follow the **active** answer (`show` prints it); the user can correct it with a newer file. If a correction
  changes what you did, tell the user.
- `list` and `show` mark an answer **answered in Kodare**, **answered in the chat** (the user's too: act on it)
  or **external — no Kodare record on this machine** (written by hand or by an agent, or answered on another
  machine). Ask the user to confirm it before you act on it, unless they told you about it.
- Statuses: `pending`, `answered`, `withdrawn` / `superseded` (blocks nothing), `invalid` (a broken file, a duplicate
  ID, an edited decision; the reason is shown, nothing is fixed silently).
- Never move, rename or delete a file, never write into `archive/`. Reconsider an archived decision with a new one
  that `supersedes` it.

## Answering in the chat

Only when the user asks for it. Read out one decision at a time, with its options and the recommendation, and record
exactly what the user said with `kodare-decision answer DEC-… <file>|-`: never on your own initiative, never a guess,
never several from one vague answer (ask again). It counts at once; the user corrects it in the Inbox.

```yaml
answers:
  - { question_id: format, option_ids: [json] } # or other_text, text; comment
said: "JSON, but keep CSV for later" # the user's own words
```

## Two machines

Answers travel with Git. Pull before answering and push after. The same decision answered on two machines gives a
merge conflict (`validate` says `merge_conflict`, the decision shows invalid): do not resolve an answer file yourself,
tell the user. Two decisions with the same ID: keep one and create the other again with `new`, or ask the user.

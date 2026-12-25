## Kodare

{{#layout}}This project is worked on in Kodare. Its instructions for AI agents — the IDE, the AI workspace, the Decision
Inbox, the working method and what needs the user's approval — are `.kodare/KODARE.md`, imported here:

@../.kodare/KODARE.md

- AI workspace: `{{aiws}}/` — read `{{aiws}}/INDEX.md` and each folder's `INDEX.md` before its files.
{{/layout}}{{^layout}}This project is worked on in Kodare. Read `KODARE.md` in the project root first: it describes the IDE, the AI
workspace, the Decision Inbox and what needs the user's approval.

- AI workspace: `{{aiws}}/`{{#outside}} (outside the project folder; on another machine it may be elsewhere){{/outside}}.
{{/layout}}- Decisions: `{{aiws}}/decisions/` — ask the user with `kodare-decision`; the rules are `{{aiws}}/decisions/README.md`.
- Tasks: `{{aiws}}/tasks/` — use `kodare-task`; the rules are `{{aiws}}/tasks/README.md`.
- Worklog: `{{aiws}}/worklog/worklog.md` — read its "Current state" first and keep it current; the rules are
  `{{aiws}}/worklog/README.md`.

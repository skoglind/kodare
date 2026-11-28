# Security policy

## Reporting a vulnerability

Please report security problems privately by e-mail to <info@kodare.app> — **not** in a public GitHub issue. Include
the Kodare version (About Kodare, or the far right of the statusbar), your distribution, and the steps that show the
problem. You will get an answer as soon as possible; please allow a reasonable time for a fix before you disclose the
problem publicly.

## Scope

Kodare runs terminals, starts Claude Code and reads and writes files in the projects you open, so the important
issues are those where something reaches further than it should: a file read or written outside the project, a
command run that you did not ask for, a web page or document that can call Kodare's backend, a token that leaks into
a log, the clipboard or a network request, or data sent anywhere without your action.

Problems in Claude Code itself should be reported to Anthropic, and problems in a dependency (Tauri, WebKitGTK, …)
to that project — but please tell us too if Kodare is affected.

## Supported versions

Security fixes go into the latest release only.

#!/bin/sh
# Copilot CLI 1.0.129 as it was recorded: its line of state, its screen, the hooks of a plugin and their messages, and going on in a
# session. It works in `.fake` of its folder, where the test says what happens in a turn (`do`). Prompts hold no quotes.
[ "$1" != --version ] || { echo "GitHub Copilot CLI 1.0.129."; exit; }
home=${COPILOT_HOME:-$HOME/.copilot}
me=$PWD/.fake
mkdir -p "$me"
rm -f "$me/do" "$me/input"
printf '%s\n' "$*" >> "$me/started"
session= plugin= prompt=
while [ $# -gt 0 ]; do
  case $1 in
    --plugin-dir) plugin=$2 ;;
    --session-id) session=$2 ;;
    -i) prompt=$2 ;;
    *) echo "error: unknown option '$1'"; exit 1 ;;
  esac
  shift 2
done
# The test's own hook program, in Kodare's line.
KODARE_HOOK=$(printf %s "$KODARE_HOOK" | sed "s|'[^']*'|'$HOOK_PROGRAM'|g")
export KODARE_HOOK

new_session() { session=$(cat /proc/sys/kernel/random/uuid) source=new; }
known() { [ -e "$home/session-state/$session/events.jsonl" ]; }
if [ -z "$session" ]; then new_session; elif known; then source=resume; else source=new; fi

word() { printf '\033]7501;state=%s\033\\' "$1"; }
# The runner's answer to a hook that fails is a refusal.
fire() {
  [ -n "$plugin" ] || return
  command=$(tr -d '\n' < "$plugin/hooks.json" | sed -n "s/.*\"$1\": \[[^]]*\"bash\": \"\([^]]*\)\",[^]]*\].*/\1/p" | sed 's/\\"/"/g')
  [ -n "$command" ] || return
  printf '{"hook_event_name":"%s","session_id":"%s","timestamp":"2026-12-24T22:57:58.797Z","cwd":"%s"%s}' \
    "$1" "${3:-$session}" "$PWD" "$2" > "$me/event"
  bash -c "$command" < "$me/event" > "$me/answer" || echo "$1" >> "$me/failed"
  cat "$me/answer" >> "$me/answers"
}
transcript() { printf ',"transcript_path":"%s"' "$home/session-state/$session/events.jsonl"; }
end() { fire SessionEnd ',"reason":"user_exit"'; }
box() {
  printf '\033[2J\033[H ANSWER\r\n\r\n %s\r\n╻▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄\r\n┃ %s\r\n╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\r\n ← open sidebar · Interactive\r\n' "$PWD" "$1"
}
question() {
  printf '\033[2J\033[H│ Do you want to run this command?\r\n│ ❯ 1. Yes\r\n│   3. No\r\n│ ↑/↓ to navigate · enter to select · esc to cancel\r\n'
}
turn() {
  printf '%s\n' "$1" >> "$me/prompts"
  mkdir -p "$home/session-state/$session"
  echo '{}' >> "$home/session-state/$session/events.jsonl"
  [ -z "$source" ] || fire SessionStart ",\"source\":\"$source\",\"initial_prompt\":\"$1\""
  source=
  fire UserPromptSubmit ",\"prompt\":\"$1\""
  word working:app=copilot
  box
  busy=1
}
rest() { busy=; word "$1:app=copilot"; box; }

stty raw -echo
exec 3<&0
cat <&3 >> "$me/input" &
reader=$!
quit() { kill $reader; stty sane; exit 0; }
# A closed terminal and a signal end it as the user does.
trap 'end; quit' HUP TERM
read=0 busy= asks=
input() { tail -c "+$((read + 1))" "$me/input"; }
word idle:app=copilot
printf '\033[?2004h'
box
if [ -e "$me/untrusted" ]; then asks=1; question; fi
[ -z "$prompt" ] || [ -n "$asks" ] || turn "$prompt"
while :; do
  if [ -e "$me/do" ]; then
    what=$(cat "$me/do")
    rm "$me/do"
    case $what in
      tool) fire PostToolUse ',"tool_use_id":"call_2_0","tool_name":"Bash","tool_input":{"command":"make"},"tool_result":{"result_type":"success","text_result_for_llm":"ok"}' ;;
      ask) asks=1; word blocked:app=copilot:kind=permission; question ;;
      yes) asks=; word working:app=copilot; box ;;
      # No hook tells of either.
      escape) rest idle ;;
    esac
    : > "$me/did"
  elif [ "$(wc -c < "$me/input")" -gt "$read" ]; then
    case $(tail -c 1 "$me/input" | od -An -c | tr -d ' ') in
      '\r')
        line=$(input | tr -d '\r' | sed 's/\x1b\[20[01]~//g')
        read=$(wc -c < "$me/input")
        if [ -n "$asks" ]; then echo approved >> "$me/approved"; asks=; else turn "$line"; fi ;;
      *) [ -n "$asks$busy" ] || box "$(input | tr -d '\033')" ;;
    esac
  fi
  sleep 0.02
done

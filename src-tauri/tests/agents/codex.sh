#!/bin/sh
# Codex 0.180.0 as it was recorded: its line of state, its hooks and their messages, `queue` and `resume`. It works in `.fake` of its
# folder, where the test says what happens in a turn (`do`). Prompts hold no quotes.
home=${CODEX_HOME:-$HOME/.codex}
case $1 in
  --version) echo "codex-cli 0.180.0"; exit ;;
  --help) echo '      --no-daemon'; exit ;;
  queue)
    [ "$2 $4" = '--thread --message' ] && [ -d "$home/known/$3" ] || { echo "no session $3" >&2; exit 1; }
    printf '%s\n' "$5" >> "$home/known/$3/queue"; exit ;;
esac
me=$PWD/.fake
mkdir -p "$me"
rm -f "$me/hooks" "$me/do" "$me/input"
printf '%s\n' "$*" >> "$me/started"
session= source=startup prompt=
while [ $# -gt 0 ]; do
  case $1 in
    -c) printf '%s\n' "$2" >> "$me/hooks"; shift ;;
    --no-daemon | --) ;;
    resume) session=$2; source=resume; shift ;;
    *) prompt=$1 ;;
  esac
  shift
done
if [ -n "$session" ] && [ ! -d "$home/known/$session" ]; then
  echo "ERROR: No saved session found with ID $session. Run \`codex resume\` without an ID to choose from existing sessions."
  exit 1
fi
# The test's own hook program, in Kodare's line.
KODARE_HOOK=$(printf %s "$KODARE_HOOK" | sed "s|'[^']*'|'$HOOK_PROGRAM'|g")
export KODARE_HOOK

osc() { printf '\033]7501;state=%s\033\\' "$1"; }
word() { osc "$1:app=codex"; }
fire() {
  [ -z "$silent" ] || return
  command=$(sed -n "s/^hooks\.$1=.*command='\(.*\)',timeout=.*/\1/p" "$me/hooks")
  [ -n "$command" ] || return
  printf '{"session_id":"%s","turn_id":"01a2aa58-237e-72b1-8a46-255520c1bdbb","transcript_path":"%s","cwd":"%s","hook_event_name":"%s","model":"fake-model","permission_mode":"default"%s}' \
    "$session" "$transcript" "$PWD" "$1" "$2" > "$me/event"
  sh -c "$command" < "$me/event" > "$me/answer"
  cat "$me/answer" >> "$me/answers"
}
turn() {
  word working
  printf '%s\n' "$1" >> "$me/prompts"
  if [ -n "$source" ]; then
    if [ -z "$session" ]; then
      session=01a2aa58-1642-7121-9ecd-$(printf %012d $$)
      mkdir -p "$home/known/$session" "$home/sessions/2026/12/24"
    fi
    transcript=$home/sessions/2026/12/24/rollout-2026-12-24T23-17-09-$session.jsonl
    echo '{}' >> "$transcript"
    fire SessionStart ",\"source\":\"$source\""
    source=
  fi
  fire UserPromptSubmit ",\"prompt\":\"$1\""
  busy=1
}
rest() { busy=; word "$1"; }

stty raw -echo
exec 3<&0
cat <&3 >> "$me/input" &
reader=$!
key() { [ "$(wc -c < "$me/input")" -gt "$read" ]; }
read=0 seen=0 silent= busy=
if [ -s "$me/hooks" ] && ! cmp -s "$me/hooks" "$home/trusted"; then
  osc blocked:app=codex:kind=permission:id=startup/hooks
  echo 'Hooks need review'
  until key; do sleep 0.02; done
  read=1 seen=1
  if [ "$(head -c 1 "$me/input")" = t ]; then cp "$me/hooks" "$home/trusted"; else silent=1; fi
  osc clear:id=startup/hooks
fi
word idle
printf 'ready\r\n'
[ -z "$prompt" ] || turn "$prompt"
while :; do
  if [ -e "$me/do" ]; then
    what=$(cat "$me/do")
    rm "$me/do"
    case $what in
      tool)
        call=',"tool_name":"Bash","tool_input":{"command":"make"},"tool_use_id":"call_e25c7677ccd4"'
        fire PreToolUse "$call"
        fire PostToolUse "$call,\"tool_response\":\"ok\"" ;;
      ask) word blocked:kind=permission ;;
      yes) word working ;;
      escape) fire Interrupt; rest idle ;;
    esac
    : > "$me/did"
  elif [ -z "$busy" ] && [ -n "$session" ] && [ -s "$home/known/$session/queue" ]; then
    line=$(head -n 1 "$home/known/$session/queue")
    sed -i 1d "$home/known/$session/queue"
    turn "$line"
  elif [ -z "$busy" ] && key && [ "$(tail -c 1 "$me/input" | od -An -c | tr -d ' ')" = '\r' ]; then
    line=$(tail -c "+$((read + 1))" "$me/input" | tr -d '\r')
    read=$(wc -c < "$me/input") seen=$read
    turn "$line"
  elif [ -z "$busy" ] && [ "$(wc -c < "$me/input")" -gt "$seen" ]; then
    # The user writes in its prompt.
    seen=$(wc -c < "$me/input")
    rest idle
  fi
  sleep 0.02
done

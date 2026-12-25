#!/bin/sh
# Antigravity CLI 1.6.4 as it was recorded: its line of state, its screen, the hooks of an added folder and their messages, and going
# on in a session. It works in `.fake` of its folder, where the test says what happens in a turn (`do`). Prompts hold no quotes.
case $1 in
  --version) echo 1.6.4; exit ;;
  --help) echo "  --no-server   Run with an embedded language server"; exit ;;
esac
home=${FAKE_HOME:-$HOME/.gemini}
me=$PWD/.fake
mkdir -p "$me"
rm -f "$me/do" "$me/input"
printf '%s\n' "$*" >> "$me/started"
session= folder= prompt= known=
while [ $# -gt 0 ]; do
  case $1 in
    --no-server) shift; continue ;;
    --add-dir) folder=$2 ;;
    --conversation) session=$2 ;;
    -i) prompt=$2 ;;
    *) echo "flags provided but not defined: $1"; exit 2 ;;
  esac
  shift 2
done

transcript() { printf '%s' "$home/antigravity-cli/brain/$1/.system_generated/logs/transcript_full.jsonl"; }
new_session() { session=$(cat /proc/sys/kernel/random/uuid) known=; }
if [ -n "$session" ] && [ -e "$(transcript "$session")" ]; then known=1; else new_session; fi

word() { printf '\033]7501;state=%s:app=antigravity\007' "$1"; }
# A hook that fails is passed over. It may write nothing but its answer.
fire() {
  [ -n "$folder" ] || return
  command=$(tr -d '\n' < "$folder/.agents/hooks.json" | sed -n "s/.*\"$1\": \[[^]]*\"command\": \"\([^]]*\)\",[^]]*\].*/\1/p" | sed 's/\\"/"/g')
  [ -n "$command" ] || return
  of=${3:-$session}
  printf '{"hookEventName":"%s","conversationId":"%s","rootConversationId":"%s","cwd":"%s","modelName":"gemini-4-neon-high","transcriptPath":"%s"%s}' \
    "$1" "$of" "$session" "$PWD" "$(transcript "$of")" "$2" > "$me/event"
  sh -c "$command" < "$me/event" > "$me/answer" || echo "$1" >> "$me/failed"
  cat "$me/answer" >> "$me/answers"
}
box() {
  line=────────────────────────────────────────
  printf '\033[2J\033[H  OK\r\n\r\n%s\r\n> %s\r\n%s\r\n? for shortcuts        Gemini 4 Neon · high\r\n' $line "$1" $line
}
question() {
  printf '\033[2J\033[HRun this command?\r\n> 1. Yes, run command\r\n  4. No, cancel\r\n\r\n  ↑/↓ Navigate · tab Amend\r\n'
}
turn() {
  asked=$1 number=1
  printf '%s\n' "$1" >> "$me/prompts"
  mkdir -p "$(dirname "$(transcript "$session")")"
  echo '{}' >> "$(transcript "$session")"
  word working
  box
  [ -n "$known" ] || fire SessionStart ",\"lastUserInput\":\"$1\""
  known=1
  fire PreInvocation ",\"invocationNum\":0,\"initialNumSteps\":1,\"lastUserInput\":\"$1\""
  busy=1
}
rest() { busy=; word "$1"; box; }

stty raw -echo
exec 3<&0
cat <&3 >> "$me/input" &
reader=$!
# The user's end, a closed terminal and a signal are alike, and no hook tells of them.
quit() { word idle; kill $reader; stty sane; exit 0; }
trap quit HUP TERM
read=0 busy= asks= asked=
input() { tail -c "+$((read + 1))" "$me/input"; }
printf '\033[?2004h'
if [ -e "$me/untrusted" ]; then asks=1; word blocked:kind=permission; question; else word idle; box; fi
[ -z "$prompt" ] || [ -n "$asks" ] || turn "$prompt"
while :; do
  if [ -e "$me/do" ]; then
    what=$(cat "$me/do")
    rm "$me/do"
    case $what in
      # The model is called again after a tool.
      tool) fire PreInvocation ",\"invocationNum\":$number,\"initialNumSteps\":4,\"lastUserInput\":\"$asked\""; number=$((number + 1)) ;;
      ask) asks=1; word blocked:kind=permission; question ;;
      yes) asks=; word working; box ;;
      # No hook tells of it.
      escape) asks=; rest idle ;;
    esac
    : > "$me/did"
  elif [ "$(wc -c < "$me/input")" -gt "$read" ]; then
    case $(tail -c 1 "$me/input" | od -An -c | tr -d ' ') in
      '\r')
        line=$(input | tr -d '\r' | sed 's/\x1b\[20[01]~//g')
        read=$(wc -c < "$me/input")
        if [ -n "$asks" ]; then echo approved >> "$me/approved"; asks=; else turn "$line"; fi ;;
      *) [ -n "$asks$busy" ] || { word idle; box "$(input | tr -d '\033')"; } ;;
    esac
  fi
  sleep 0.02
done

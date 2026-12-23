#!/bin/bash
# Reinicia o manager quando nenhuma conversa (além da que pediu, $1) estiver trabalhando; desiste e reinicia após 30 min.
ROOT=$(dirname "$(dirname "$(readlink -f "$0")")")
TOK=$(cat "$ROOT/state/token")
PORT=${MANAGER_PORT:-7777}
NODE=${NODE_BIN:-$(command -v node)}
for i in $(seq 1 180); do
  n=$(timeout 3 curl -sN -b "mgr=$TOK" "http://127.0.0.1:$PORT/api/events?lite" 2>/dev/null | head -1 | sed 's/^data: //' \
    | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const e=JSON.parse(s);console.log(e.convs.filter(c=>c.running&&c.id!==process.argv[1]).length)}catch{console.log(1)}})' "$1")
  [ "$n" = "0" ] && break
  sleep 10
done
systemctl --user restart "${MANAGER_UNIT:-manager}"

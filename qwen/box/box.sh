#!/usr/bin/env bash
# qwen-box: o Ubuntu do Qwen. Uso: box.sh build | up | scan | fw | tor [on|off] | status | shell | down
# - internet completa (qualquer porta), mas SEM rede local, Tailscale e serviços do host (firewall no netns do container,
#   aplicado por um container auxiliar com NET_ADMIN; o qwen-box em si não tem NET_ADMIN/NET_RAW, então não consegue desfazer).
# - portas 7900-7919 do container publicadas em 127.0.0.1 e no IP Tailscale do host (se houver).
# - /work = <manager>/qwen/sandbox (uma pasta por conversa + _conversas com o histórico exportado). /home/qwen em volume persistente.
set -euo pipefail
NAME=qwen-box IMG=qwen-box:latest NET=qwen-net SUBNET=172.31.250.0/24
BOX_IP=172.31.250.2 TOR_NAME=qwen-tor TOR_IMG=qwen-tor:latest TOR_IP=172.31.250.3
DIR=$(cd "$(dirname "$0")" && pwd); TOR_OFF=$DIR/.tor-off; mkdir -p "$DIR/../sandbox" "$DIR/vazio"; WORK=$(cd "$DIR/../sandbox" && pwd)
TS_IP=$(tailscale ip -4 2>/dev/null | head -1 || true)
PORTS=7900-7919
MASK=$DIR/mascaras.list
# leitura de fora do sandbox: home em /mnt/host/home (ro, com os segredos de mascaras.list escondidos), /opt e /srv em /mnt/host/* (ro)
mounts() {
  local args=(-v "$HOME":/mnt/host/home:ro) p kind rel
  for p in /opt /srv /media /mnt; do [ -d "$p" ] && args+=(-v "$p":/mnt/host$p:ro); done
  while read -r kind rel; do
    [ -n "$rel" ] || continue
    [ -e "$HOME/$rel" ] || continue
    case "$rel" in *:*|*,*) rel=$(dirname "$rel"); kind=d;; esac   # -v não aceita ':' no caminho → esconde a pasta
    if [ "$kind" = d ]; then args+=(-v "$DIR/vazio":"/mnt/host/home/$rel":ro); else args+=(-v /dev/null:"/mnt/host/home/$rel":ro); fi
  done < "$MASK"
  printf '%s\0' "${args[@]}"
}
scan() { python3 "$DIR/scan_mascaras.py" "$MASK"; }
maskhash() { sha1sum "$MASK" | cut -c1-12; }

# Tor (padrão): a rota padrão do box aponta para o qwen-tor, que joga todo TCP no TransPort e o DNS no
# DNSPort e descarta o resto (UDP, ICMP; sem forward). resolv.conf → TOR_IP; o DNS embutido do Docker (127.0.0.11, que
# resolve pelo host e vazaria) fica bloqueado. Desligar/ligar: box.sh tor off|on. Conferir: box.sh tor.
tor_up() {
  [ -e "$TOR_OFF" ] && return 0
  docker image inspect $TOR_IMG >/dev/null 2>&1 || docker build -q -t $TOR_IMG "$DIR/tor" >/dev/null
  if ! docker container inspect $TOR_NAME >/dev/null 2>&1; then
    docker run -d --name $TOR_NAME --network $NET --ip $TOR_IP --restart unless-stopped --cap-add NET_ADMIN \
      -e BOX_IP=$BOX_IP --memory 512m -v qwen-tor-data:/var/lib/tor $TOR_IMG >/dev/null
  fi
  [ "$(docker inspect -f '{{.State.Running}}' $TOR_NAME)" = true ] || docker start $TOR_NAME >/dev/null
}

fw() {
  local gw=${SUBNET%.0/24}.1 dns=127.0.0.11 tor=''
  if [ ! -e "$TOR_OFF" ]; then
    gw=$TOR_IP dns=$TOR_IP
    tor="iptables -A OUTPUT -d 127.0.0.11 -j REJECT; iptables -A OUTPUT -d $TOR_IP -j ACCEPT; iptables -A OUTPUT -d 10.192.0.0/10 -j ACCEPT"
  fi
  local rules="set -e; ip route replace default via $gw dev eth0; iptables -F OUTPUT; iptables -P OUTPUT ACCEPT
    $tor
    iptables -A OUTPUT -o lo -j ACCEPT
    iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 224.0.0.0/4; do iptables -A OUTPUT -d \$n -j REJECT; done
    ip6tables -F OUTPUT; ip6tables -A OUTPUT -o lo -j ACCEPT; ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ip6tables -A OUTPUT -d fc00::/7 -j REJECT; ip6tables -A OUTPUT -d fe80::/10 -j REJECT; true"
  # A rede é só IPv4, então IPv6 nem sai.
  docker run --rm -u root --net container:$NAME --cap-add NET_ADMIN --entrypoint sh $IMG -c "command -v iptables >/dev/null || exit 9; $rules" \
    || docker run --rm --net container:$NAME --cap-add NET_ADMIN alpine:3.20 sh -c "apk add -q iptables ip6tables >/dev/null && $rules"
  docker exec -u root $NAME sh -c "printf 'nameserver $dns\noptions ndots:0\n' > /etc/resolv.conf"
  docker inspect -f '{{.State.StartedAt}}' $NAME > "$DIR/.fw-started"
}

up() {
  docker network inspect $NET >/dev/null 2>&1 || docker network create --subnet $SUBNET $NET >/dev/null
  tor_up
  [ -s "$MASK" ] || scan >/dev/null
  # lista de máscaras mudou → recria (o container guarda o hash num label)
  if docker container inspect $NAME >/dev/null 2>&1 && [ "$(docker inspect -f '{{index .Config.Labels "mask"}}' $NAME)" != "$(maskhash)" ]; then docker rm -f $NAME >/dev/null; fi
  if ! docker container inspect $NAME >/dev/null 2>&1; then
    local pub=(-p 127.0.0.1:$PORTS:$PORTS); [ -n "$TS_IP" ] && pub+=(-p $TS_IP:$PORTS:$PORTS)
    local mnt=(); mapfile -d '' mnt < <(mounts)
    docker run -d --name $NAME --hostname qwen-box --network $NET --ip $BOX_IP --restart unless-stopped --label mask=$(maskhash) \
      --cap-drop NET_ADMIN --cap-drop NET_RAW --memory 12g --memory-swap 12g --cpus 12 --pids-limit 4096 --shm-size 2g \
      -v "$WORK":/work -v qwen-box-home:/home/qwen "${mnt[@]}" "${pub[@]}" $IMG >/dev/null
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' $NAME)" != true ]; then
    docker start $NAME >/dev/null 2>&1 || { [ -n "${RETRY:-}" ] && { echo "qwen-box não iniciou" >&2; exit 1; }; RETRY=1; scan >/dev/null; docker rm -f $NAME >/dev/null; up; return; }  # arquivo escondido sumiu → refaz a lista
  fi
  # regras vivem no netns do container: somem a cada start → reaplica quando o StartedAt muda
  [ "$(docker inspect -f '{{.State.StartedAt}}' $NAME)" = "$(cat "$DIR/.fw-started" 2>/dev/null)" ] || fw
}

case "${1:-status}" in
  build) docker build -t $IMG "$DIR" ;;
  scan) scan; up; echo "qwen-box no ar" ;;
  up) up; echo "qwen-box no ar" ;;
  fw) fw; echo fw aplicado ;;
  tor) case "${2:-}" in
         on) rm -f "$TOR_OFF"; tor_up; fw; echo "Tor ligado" ;;
         off) touch "$TOR_OFF"; fw; docker stop $TOR_NAME >/dev/null 2>&1 || true; echo "Tor desligado" ;;
         *) [ -e "$TOR_OFF" ] && echo "Tor: desligado" || docker exec $NAME curl -s -m 60 https://check.torproject.org/api/ip; echo ;;
       esac ;;
  down) docker rm -f $NAME ;;
  shell) up; exec docker exec -it -u qwen -w /work $NAME bash ;;
  status) docker ps -a --filter name=^$NAME$ --format '{{.Names}} {{.Status}} {{.Ports}}'; [ "$(docker inspect -f '{{.State.StartedAt}}' $NAME 2>/dev/null)" = "$(cat "$DIR/.fw-started" 2>/dev/null)" ] && echo "firewall: ok" || echo "firewall: NÃO aplicado (rode box.sh up)" ;;
esac

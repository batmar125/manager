#!/bin/sh
# gateway Tor do qwen-box: todo TCP que chega do box vai para o TransPort, DNS para o DNSPort; o resto morre (sem forward).
set -e
BOX=${BOX_IP:-172.31.250.2}; ME=$(ip -4 -o addr show eth0 | awk '{print $4}' | cut -d/ -f1)
sysctl -w net.ipv4.ip_forward=0 >/dev/null 2>&1 || true
iptables -t nat -F PREROUTING
iptables -t nat -A PREROUTING -s $BOX -p udp --dport 53 -j REDIRECT --to-ports 5353
iptables -t nat -A PREROUTING -s $BOX -d $ME -j RETURN
iptables -t nat -A PREROUTING -s $BOX -p tcp --syn -j REDIRECT --to-ports 9040
iptables -P FORWARD DROP; iptables -F FORWARD
iptables -F INPUT
iptables -A INPUT -s $BOX -p tcp -m multiport --dports 9040,9050 -j ACCEPT
iptables -A INPUT -s $BOX -p udp --dport 5353 -j ACCEPT
iptables -A INPUT -s $BOX -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A INPUT -s $BOX -j DROP
exec su-exec tor tor -f /etc/tor/torrc

FROM alpine:3.20
RUN apk add --no-cache tor iptables su-exec
COPY torrc /etc/tor/torrc
COPY entry.sh /entry.sh
RUN chmod +x /entry.sh && mkdir -p /var/lib/tor && chown -R tor /var/lib/tor
ENTRYPOINT ["/entry.sh"]

#!/bin/bash
# Plano B opcional: se a sessão do manager não concluir e desligar, desliga a máquina (agende num timer) deixando o modelo fora da GPU.
# sudo: sem senha (sudoers NOPASSWD para systemctl poweroff) ou senha num arquivo apontado por SUDO_PASS_FILE (chmod 600).
DIR=$(cd "$(dirname "$0")" && pwd)
[ -f "$DIR/.desligamento-feito" ] && exit 0
systemctl --user stop qwen-llm 2>/dev/null
sync
if [ -n "${SUDO_PASS_FILE:-}" ] && [ -r "$SUDO_PASS_FILE" ]; then sudo -S -p '' systemctl poweroff < "$SUDO_PASS_FILE"; else sudo -n systemctl poweroff; fi

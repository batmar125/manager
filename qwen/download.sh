#!/bin/bash
# Baixa o GGUF com retomada; repete até completar e conferir o tamanho.
D=${QWEN_MODEL_DIR:-$HOME/models/qwen38-heretic}; mkdir -p "$D"; F=Qwen3.8-27B-TurboFCFusion-735-882-Here-Uncen-NEO-CODER-MAX-IQ4_XS.gguf
URL="https://huggingface.co/DavidAU/Qwen3.8-27B-TURBO-Fable-Cold-Fusion-735-882-Heretic-Uncensored-NEO-CODER-MAX-MTP-GGUF/resolve/main/$F"
SIZE=16582359648
cd "$D"
for i in $(seq 1 200); do
  [ -f "$F.part" ] && [ "$(stat -c %s "$F.part")" -ge $SIZE ] && break
  curl -fL -C - --retry 5 --retry-delay 5 --speed-limit 200000 --speed-time 60 -o "$F.part" "$URL" && break
  echo "tentativa $i falhou, repetindo"; sleep 10
done
[ "$(stat -c %s "$F.part")" -eq $SIZE ] && mv "$F.part" "$F" && rm -rf "$D/.cache" && echo DOWNLOAD_OK || echo DOWNLOAD_FALHOU

#!/bin/bash
set -e
cd "$(dirname "$0")"
CUDA=${CUDA_HOME:-/usr/local/cuda-12.8}; ARCH=${CUDA_ARCH:-86}   # 86 = Ampere (RTX 30xx); ajuste para a sua placa
[ -d llama.cpp ] || git clone --depth 1 https://github.com/ggml-org/llama.cpp
cd llama.cpp && git pull --ff-only || true
export PATH=$CUDA/bin:$PATH
rm -rf build; cmake -B build -DGGML_CUDA=ON -DCMAKE_CUDA_COMPILER=$CUDA/bin/nvcc -DCUDAToolkit_ROOT=$CUDA -DCMAKE_CUDA_ARCHITECTURES=$ARCH -DLLAMA_CURL=OFF -DLLAMA_BUILD_WEBUI=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build build --target llama-server -j "$(nproc)"
echo BUILD_OK

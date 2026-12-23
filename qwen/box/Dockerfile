# Ubuntu do Qwen: mesmo 22.04 do host, com as toolchains de programação. Roda como usuário qwen (uid 1000) com sudo dentro do container.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive TZ=America/Sao_Paulo LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake ninja-build pkg-config autoconf automake libtool gdb valgrind clang \
    git git-lfs curl wget ca-certificates gnupg unzip zip xz-utils p7zip-full jq ripgrep fd-find tree file \
    vim nano less htop tmux screen procps psmisc iproute2 iptables iputils-ping dnsutils netcat-openbsd socat openssh-client rsync \
    sqlite3 postgresql-client redis-tools default-mysql-client \
    python3 python3-pip python3-venv python3-dev python-is-python3 \
    openjdk-17-jdk-headless maven \
    libssl-dev libffi-dev libpq-dev libsqlite3-dev zlib1g-dev libbz2-dev libreadline-dev liblzma-dev \
    imagemagick ffmpeg poppler-utils tesseract-ocr ghostscript pandoc \
    sudo locales tzdata && rm -rf /var/lib/apt/lists/*
# Node 22 + pnpm/yarn/typescript
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/* \
    && npm i -g pnpm yarn typescript ts-node tsx eslint prettier
# Go
RUN curl -fsSL https://go.dev/dl/go1.23.4.linux-amd64.tar.gz | tar -C /usr/local -xz
# Docker CLI não entra (sem acesso ao daemon do host, de propósito).
RUN pip3 install --no-cache-dir \
    requests httpx aiohttp websockets fastapi uvicorn flask django sqlalchemy psycopg2-binary redis pydantic \
    numpy pandas scipy scikit-learn matplotlib seaborn polars pyarrow openpyxl \
    pytest pytest-asyncio pytest-timeout pytest-xdist pytest-cov hypothesis black ruff mypy ipython jupyter \
    beautifulsoup4 lxml pyyaml jsonschema faker rich typer click python-dotenv pillow pypdf pdfplumber \
    playwright && PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright playwright install --with-deps chromium && chmod -R a+rX /opt/ms-playwright && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 -s /bin/bash qwen && echo 'qwen ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/qwen \
    && mkdir -p /work && chown qwen:qwen /work
USER qwen
# Rust (do usuário)
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal -c clippy,rustfmt
ENV PATH=/home/qwen/.cargo/bin:/usr/local/go/bin:/home/qwen/go/bin:/home/qwen/.local/bin:$PATH \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright PYTHONUNBUFFERED=1 MPLBACKEND=Agg
WORKDIR /work
CMD ["sleep", "infinity"]

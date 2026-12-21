# syntax=docker/dockerfile:1.7

ARG RUST_IMAGE=rust:1.98-bookworm
ARG DEBIAN_IMAGE=debian:bookworm-slim
ARG APT_MIRROR=deb.debian.org
ARG CARGO_MIRROR=

# ---- Web frontend: NSH static web bundle ----
FROM ${RUST_IMAGE} AS web-builder
ARG APT_MIRROR
ARG CARGO_MIRROR

ENV NSH_VERSION=v0.10.1
ENV PATH="/root/.local/bin:/root/.cargo/bin:${PATH}"

RUN if [ "${APT_MIRROR}" != "deb.debian.org" ]; then sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list /etc/apt/sources.list.d/* 2>/dev/null || true; fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl clang llvm lld \
    && rm -rf /var/lib/apt/lists/* \
    && if ! command -v llvm-ar >/dev/null 2>&1; then \
         src="$(find /usr/lib/llvm-* /usr/bin -maxdepth 2 -type f -name 'llvm-ar*' 2>/dev/null | head -n1)"; \
         [ -z "$src" ] && src="$(command -v ar || true)"; \
         [ -n "$src" ] && ln -sf "$src" /usr/local/bin/llvm-ar; \
       fi \
    && if ! command -v wasm-ld >/dev/null 2>&1; then \
         src="$(find /usr/lib/llvm-* /usr/bin -maxdepth 2 -type f -name 'wasm-ld*' 2>/dev/null | head -n1)"; \
         [ -n "$src" ] && ln -sf "$src" /usr/local/bin/wasm-ld; \
       fi

RUN set -eux; \
    arch="$(uname -m)"; \
    case "${arch}" in \
      x86_64|amd64) nsh_arch="x86_64" ;; \
      aarch64|arm64) nsh_arch="arm64" ;; \
      *) echo "unsupported architecture: ${arch}" >&2; exit 1 ;; \
    esac; \
    url="https://github.com/longbridge/nsh/releases/download/${NSH_VERSION}/nsh-linux-${nsh_arch}.tar.gz"; \
    mkdir -p /tmp/nsh-install /root/.nsh /root/.local/bin; \
    curl -fL --http1.1 --retry 12 --retry-all-errors --retry-delay 2 -o /tmp/nsh-install/nsh-linux-${nsh_arch}.tar.gz "${url}"; \
    curl -fL --http1.1 --retry 12 --retry-all-errors --retry-delay 2 -o /tmp/nsh-install/nsh-linux-${nsh_arch}.tar.gz.sha256 "${url}.sha256"; \
    (cd /tmp/nsh-install && sha256sum -c "nsh-linux-${nsh_arch}.tar.gz.sha256"); \
    tar -xzf "/tmp/nsh-install/nsh-linux-${nsh_arch}.tar.gz" -C /tmp/nsh-install; \
    rm -rf /root/.nsh; \
    mv /tmp/nsh-install/nsh /root/.nsh; \
    ln -sf /root/.nsh/bin/nsh /root/.local/bin/nsh; \
    rm -rf /tmp/nsh-install; \
    nsh --version; \
    rustup target add wasm32-unknown-unknown

WORKDIR /src

COPY nsh.json nsh.lock icon.svg theme.json tsconfig.json AppWeb.tsx web-host.js ./
COPY locales ./locales
COPY src ./src
COPY ext ./ext
# SopPage.tsx bundles the manual's screenshots from docs/sop.
COPY docs/sop ./docs/sop

RUN --mount=type=cache,id=cargo-registry-web,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git-web,target=/usr/local/cargo/git \
    bash -c 'if [ -n "${CARGO_MIRROR}" ]; then printf "[source.crates-io]\nreplace-with = \"mirror\"\n[source.mirror]\nregistry = \"%s\"\n" "${CARGO_MIRROR}" > /usr/local/cargo/config.toml; fi; export PATH="$(rustc --print sysroot)/lib/rustlib/$(rustc -vV | sed -n "s/^host: //p")/bin:${PATH}"; nsh package --target web AppWeb.tsx --out /web-out'

# ---- Rust HTTP backend ----
FROM ${RUST_IMAGE} AS server-builder
ARG CARGO_MIRROR

WORKDIR /src

COPY server ./server
COPY ext/waveform-viewer-native ./ext/waveform-viewer-native

RUN --mount=type=cache,id=cargo-registry-server,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git-server,target=/usr/local/cargo/git \
    bash -c 'if [ -n "${CARGO_MIRROR}" ]; then printf "[source.crates-io]\nreplace-with = \"mirror\"\n[source.mirror]\nregistry = \"%s\"\n" "${CARGO_MIRROR}" > /usr/local/cargo/config.toml; fi; cargo build --release --manifest-path server/Cargo.toml'

# ---- Runtime image ----
FROM ${DEBIAN_IMAGE}
ARG APT_MIRROR

RUN if [ "${APT_MIRROR}" != "deb.debian.org" ]; then sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list /etc/apt/sources.list.d/* 2>/dev/null || true; fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --home-dir /app --shell /usr/sbin/nologin app \
    && mkdir -p /app/web /data \
    && chown -R app:app /app /data

COPY --from=server-builder /src/server/target/release/waveform-viewer-web /app/waveform-viewer-web
COPY --from=web-builder /web-out/waveform-viewer/. /app/web/
COPY config /app/config

ENV WAVEFORM_DATA_DIR=/data \
    WAVEFORM_UPLOAD_DIR=/data/uploads \
    WEB_DIST_DIR=/app/web \
    WAVEFORM_BIND=0.0.0.0:8080

USER app
WORKDIR /app
VOLUME ["/data"]
EXPOSE 8080

ENTRYPOINT ["/app/waveform-viewer-web"]

# NODE_IMAGE must be the reviewed node:24.22.3-bookworm-slim manifest digest.
# Build with scripts/build-real-dsh.mjs; tags alone are rejected there.
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS toolchain
# The matching devkit supplies the existing reviewed build manager distribution.
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_ENABLE_NETWORK=0
RUN --network=none --mount=type=bind,source=runtime-dependencies,target=/offline \
    corepack install -g --cache-only /offline/corepack.tgz \
    && corepack install -g pnpm@11.28.6 \
    && corepack enable pnpm && test "$(pnpm --version)" = 11.28.6

FROM ${NODE_IMAGE} AS runtime-tooling
WORKDIR /opt/auriga-tools/pnpm
COPY deploy/compose/real-dsh/tooling/package*.json ./
COPY deploy/compose/real-dsh/tooling.mjs /opt/fixture/tooling.mjs
COPY clients/installer/upstream.json /opt/fixture/runtime-pins.json
COPY runtime-tooling/pnpm.tgz /opt/runtime-input/pnpm.tgz
# The original approved tarball is supplied by the matching offline devkit.
# No Corepack/PATH lookup, registry fallback or lifecycle scripts install tools.
RUN --network=none node /opt/fixture/tooling.mjs input /opt/runtime-input/pnpm.tgz \
    && npm cache add /opt/runtime-input/pnpm.tgz --offline --ignore-scripts --cache /tmp/runtime-tool-cache \
    && npm ci --offline --ignore-scripts --bin-links=false --no-audit --no-fund --cache /tmp/runtime-tool-cache \
    && node /opt/fixture/tooling.mjs installed \
    && find /opt/auriga-tools -exec touch -h -d @0 {} +
COPY deploy/compose/real-dsh/postgres-input.mjs /opt/fixture/postgres-input.mjs
COPY clients/installer/locks/postgres-linux-x64.json /opt/runtime-input/postgres-lock.json
RUN --network=none --mount=type=bind,source=runtime-tooling,target=/offline \
    node /opt/fixture/postgres-input.mjs install \
    && find /opt/auriga-tools -exec touch -h -d @0 {} +

FROM toolchain AS client
WORKDIR /build
COPY package.json pnpm-workspace.yaml .npmrc ./
COPY web/pnpm-lock.yaml ./web/
COPY clients/dsh-plugin/package.json ./clients/dsh-plugin/
RUN --network=none --mount=type=bind,source=runtime-dependencies,target=/offline \
    mkdir /tmp/client-cache && tar -xzf /offline/web-cache.tar.gz -C /tmp/client-cache \
    && CI=true XDG_CACHE_HOME=/tmp/client-cache/policy-cache \
       pnpm --filter auriga --filter auriga-dsh install --offline --frozen-lockfile --ignore-scripts --store-dir /tmp/client-cache/store \
    && rm -rf /tmp/client-cache
RUN --network=none --mount=type=bind,target=/source \
    node /source/deploy/compose/real-dsh/client-inputs.mjs /source /build /client-package/client-source.sha256 \
    && node clients/dsh-plugin/scripts/package-ui.mjs

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/dsh
COPY deploy/compose/real-dsh/package*.json ./
COPY deploy/compose/real-dsh/versions.json /opt/fixture/versions.json
COPY deploy/compose/real-dsh/build.mjs deploy/compose/real-dsh/inputs.mjs deploy/compose/real-dsh/runtime.mjs deploy/compose/real-dsh/start.mjs deploy/compose/real-dsh/tooling.mjs /opt/fixture/
COPY clients/installer/upstream.json /opt/fixture/runtime-pins.json
COPY --from=runtime-tooling /opt/auriga-tools /opt/auriga-tools
COPY runtime-dependencies/runtime-dependencies.json /opt/fixture/runtime-dependencies.json
COPY clients/dsh-plugin/package.json /opt/fixture/plugin-package.json
RUN --network=none node /opt/fixture/build.mjs check
RUN --network=none --mount=type=bind,source=runtime-dependencies,target=/offline \
    mkdir /tmp/dsh-npm-cache && tar -xzf /offline/npm-cache.tar.gz -C /tmp/dsh-npm-cache \
    && npm ci --offline --cache /tmp/dsh-npm-cache --omit=dev --include=optional --ignore-scripts --bin-links=false --no-audit --no-fund --os=linux --cpu=x64 --libc=glibc \
    && rm -rf /tmp/dsh-npm-cache \
    && find /opt/dsh -exec touch -h -d @0 {} +
WORKDIR /opt/auriga-dsh
COPY clients/dsh-plugin/package*.json ./
RUN --network=none node /opt/fixture/build.mjs plugin-lock
RUN --network=none --mount=type=bind,source=runtime-dependencies,target=/offline \
    mkdir /tmp/plugin-npm-cache && tar -xzf /offline/npm-cache.tar.gz -C /tmp/plugin-npm-cache \
    && npm ci --offline --cache /tmp/plugin-npm-cache --omit=dev --include=optional --ignore-scripts --bin-links=false --no-audit --no-fund \
    && rm -rf /tmp/plugin-npm-cache
COPY clients/dsh-plugin/src ./src
COPY clients/dsh-plugin/browser-entry.js ./browser-entry.js
COPY clients/dsh-plugin/LICENSE ./LICENSE
COPY clients/dsh-plugin/cordis.patch.yml ./cordis.patch.yml
COPY clients/dsh-plugin/skills ./skills
COPY --from=client /build/clients/dsh-plugin/ui ./ui
COPY deploy/compose/real-dsh/cloud /opt/fixture/cloud
COPY --from=client /client-package/client-source.sha256 /opt/fixture/
RUN --network=none ln -s /opt/auriga-dsh /opt/dsh/node_modules/auriga-dsh && node /opt/fixture/build.mjs manifest \
    && touch -h -d @0 /opt/dsh /opt/dsh/node_modules /opt/dsh/node_modules/auriga-dsh

FROM toolchain
LABEL io.auriga.dsh.cloud="1"
# Keep pinned runtime bytes out of the fast-changing plugin and entry layers.
# A normal COPY also writes /opt's build-time mtime into each layer.
RUN --network=none --mount=type=bind,from=build,source=/opt/dsh,target=/from-dsh \
    test ! -e /opt/dsh && cp -a /from-dsh /opt/dsh && touch -h -d @0 /opt
RUN --network=none --mount=type=bind,from=build,source=/opt/auriga-tools,target=/from-tools \
    test ! -e /opt/auriga-tools && cp -a /from-tools /opt/auriga-tools && touch -h -d @0 /opt
COPY --from=build /opt/auriga-dsh /opt/auriga-dsh
COPY --from=build /opt/fixture /opt/fixture
ENV HOME=/home/dsh DSH_TELEMETRY_DISABLED=1 DSH_TELEMETRY_MODE=DISABLED
WORKDIR /home/dsh
# The independent client runs as this user in both image recipes.
# Register UID/GID 200000 in /etc/passwd and /etc/group so embedded PostgreSQL
# (initdb/postgres) and other tools calling getpwuid() resolve cleanly.
RUN --network=none grep -q '^dsh:' /etc/group || echo 'dsh:x:200000:' >> /etc/group \
    && (grep -q '^dsh:' /etc/passwd || echo 'dsh:x:200000:200000:Auriga DSH:/home/dsh:/bin/sh' >> /etc/passwd) \
    && printf '#!/bin/sh\nexec node /opt/fixture/cloud/pg-cli.mjs "$@"\n' > /usr/local/bin/auriga-pg \
    && chmod 0755 /usr/local/bin/auriga-pg
USER 200000:200000
RUN --network=none node /opt/fixture/runtime.mjs
ENTRYPOINT ["node", "/opt/fixture/start.mjs"]
CMD ["cloud"]

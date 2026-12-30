# Only the integration fixture needs the optional PostgreSQL extensions.
ARG TARGETARCH
FROM scratch AS jsonschema-amd64
ADD --checksum=sha256:0135e1df71032880ff52a5e51a787a08cf724e5c3a4b455bba9a22ecd368fb68 https://github.com/supabase/pg_jsonschema/releases/download/v0.3.4/pg_jsonschema-v0.3.4-pg16-amd64-linux-gnu.deb /extension.deb

FROM scratch AS jsonschema-arm64
ADD --checksum=sha256:28496d630b5c99415e77680d6d5a522f67be43170b30fbef376caeab9966dd74 https://github.com/supabase/pg_jsonschema/releases/download/v0.3.4/pg_jsonschema-v0.3.4-pg16-arm64-linux-gnu.deb /extension.deb

FROM jsonschema-${TARGETARCH} AS extension
FROM postgres:16-bookworm
# The image already ships contrib (hstore, ltree, citext and pg_trgm).
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-16-pgvector postgresql-16-postgis-3 postgresql-16-postgis-3-scripts \
 && rm -rf /var/lib/apt/lists/*
RUN --mount=from=extension,source=/extension.deb,target=/extension.deb dpkg-deb -x /extension.deb /

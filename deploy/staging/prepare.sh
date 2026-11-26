#!/usr/bin/env bash
set -euo pipefail

runtime="${1:?Set a unique absolute staging runtime directory}"
port="${VINTERN_STAGING_HTTPS_PORT:-8443}"
[[ "$runtime" = /* && "$runtime" != / && "$port" =~ ^[0-9]{4,5}$ ]] || exit 2
(( 10#$port >= 1024 && 10#$port <= 65535 )) || exit 2
umask 077
mkdir -p -- "$runtime/certs"

# Rotating only some files would break database access on the next restart.
if [[ -e "$runtime/api.env" ]]; then
  for file in sql.env sql-init.env bootstrap.env release.env certs/ca.pem certs/sql.pem certs/web.pem certs/mail.pem; do
    test -s "$runtime/$file"
  done
  grep -Fxq "VINTERN_STAGING_HTTPS_PORT=$port" "$runtime/release.env"
  printf 'Existing staging credentials and certificates retained.\n'
  exit 0
fi
test ! -e "$runtime/sql.env"
test ! -e "$runtime/certs/ca.key"

openssl req -x509 -nodes -newkey rsa:2048 -sha256 -days 60 \
  -subj /CN=VIntern-Local-Staging-CA -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$runtime/certs/ca.key" -out "$runtime/certs/ca.pem" 2>/dev/null
cert() {
  local name="$1" cn="$2" san="$3"
  openssl req -nodes -newkey rsa:2048 -subj "/CN=$cn" \
    -keyout "$runtime/certs/$name.key" -out "$runtime/certs/$name.csr" 2>/dev/null
  openssl x509 -req -sha256 -days 30 -in "$runtime/certs/$name.csr" \
    -CA "$runtime/certs/ca.pem" -CAkey "$runtime/certs/ca.key" -CAcreateserial \
    -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\n' "$san") \
    -out "$runtime/certs/$name.pem" 2>/dev/null
}
cert sql sql DNS:sql
cert web localhost DNS:localhost,IP:127.0.0.1
cert mail mail DNS:mail
chmod 0644 "$runtime/certs/"*.pem
chown 10001:0 "$runtime/certs/sql.key" "$runtime/certs/mail.key"
chmod 0600 "$runtime/certs/"*.key

sa="St4!$(openssl rand -hex 24)"
db="$(openssl rand -hex 32)"
origin="https://localhost:$port"
printf 'MSSQL_SA_PASSWORD=%s\n' "$sa" > "$runtime/sql.env"
printf 'MSSQL_SA_PASSWORD=%s\nSTAGING_DB_PASSWORD=%s\n' "$sa" "$db" > "$runtime/sql-init.env"
printf 'BOOTSTRAP_ADMIN_EMAIL=admin@vintern.test\nBOOTSTRAP_ADMIN_PASSWORD=St4!%s\n' "$(openssl rand -hex 22)" > "$runtime/bootstrap.env"
cat > "$runtime/api.env" <<ENV
DB_USERNAME=vintern_staging
DB_PASSWORD=V1!$db
JWT_SECRET=$(openssl rand -hex 48)
GITHUB_TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)
MAIL_ENCRYPTION_KEY=$(openssl rand -base64 32)
CORS_ORIGINS=$origin
FRONTEND_ORIGIN=$origin
PUBLIC_WEB_ORIGIN=$origin
APPLICATION_WORKER_ENABLED=true
MAIL_WORKER_ENABLED=true
SMTP_HOST=mail
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_FROM=no-reply@vintern.test
ENV
printf 'VINTERN_STAGING_RUNTIME=%s\nVINTERN_STAGING_ORIGIN=%s\nVINTERN_STAGING_HTTPS_PORT=%s\n' "$runtime" "$origin" "$port" > "$runtime/release.env"
printf 'Generated isolated Local Staging configuration.\n'

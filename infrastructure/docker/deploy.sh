#!/usr/bin/env bash
# Deploys (or rolls back to) an image tag on the single-server setup. Lives in /opt/heyagent on the
# server, next to compose.prod.yml, .env and app.env. Usage: ./deploy.sh <40-character commit sha>
set -euo pipefail
cd "$(dirname "$0")"

tag=${1:-}
[[ $tag =~ ^[0-9a-f]{40}$ ]] || { echo "usage: $0 <40-character commit sha>" >&2; exit 2; }
previous=$(sed -n 's/^TAG=//p' .env)
export TAG=$tag # overrides the value in .env
compose() { docker compose -f compose.prod.yml "$@"; }

fail() {
  echo "Deploy of $tag failed: $1" >&2
  compose ps -a >&2
  compose logs --tail 30 migrate api worker >&2
  [[ -n $previous ]] && echo "Roll back with: $0 $previous" >&2
  exit 1
}

compose pull # stops here, with the running version untouched, if an image is missing
# Returns once migrations have succeeded and the API is healthy.
compose up -d --remove-orphans || fail 'containers did not start'

for _ in {1..15}; do
  code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:8088/api/v1/me || true)
  [[ $code == 401 ]] && break
  sleep 2
done
[[ $code == 401 ]] || fail "expected 401 from /api/v1/me, got $code"
[[ -n $(compose ps -q --status running worker) ]] || fail 'worker is not running'

sed -i "s/^TAG=.*/TAG=$tag/" .env
echo "Deployed $tag (previous: ${previous:-none})"

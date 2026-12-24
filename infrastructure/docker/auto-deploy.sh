#!/usr/bin/env bash
# Cron runs this every minute on the server (/etc/cron.d/heyagent). When main has a new commit and its
# images are built, it deploys them, or goes back to the running version if that fails. Each commit
# is tried once, so a manual ./deploy.sh rollback stays in place until the next push to main.
set -euo pipefail
cd "$(dirname "$0")"
images=ghcr.io/manishnidish123/heyagent

new=$(git ls-remote https://github.com/manishnidish123/HeyAdmin.git refs/heads/main | cut -f1)
[[ -n $new && $new != "$(cat .last-main 2>/dev/null)" ]] || exit 0
for target in api worker migrate web; do
  docker manifest inspect "$images-$target:$new" >/dev/null 2>&1 || exit 0 # still building
done
echo "$new" > .last-main

current=$(sed -n 's/^TAG=//p' .env)
[[ $new != "$current" ]] || exit 0
if ! ./deploy.sh "$new"; then
  [[ -z $current ]] || ./deploy.sh "$current"
  exit 1
fi

# Keep only the new and the previous version on disk.
docker image ls --filter "reference=$images-*" --format '{{.Repository}}:{{.Tag}}' |
  { grep -v -e ":$new\$" -e ":${current:-$new}\$" || true; } | xargs -r docker rmi >/dev/null

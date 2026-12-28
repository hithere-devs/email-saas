#!/bin/bash
# Runs on the server at every deploy. deploy/send.sh sends it there, with REGION, SETTINGS and IMAGE.
# Without an image it starts the current version again, for example with new settings.
# What it prints ends up in public build logs, so it never shows settings or what the app logged.
set -euo pipefail
export HOME=/root
cd /opt/hithere
for i in $(seq 1 60); do [ -f ready ] && break; sleep 5; done
[ -f ready ] || { echo "The server is still being set up."; exit 1; }
IMAGE=${IMAGE:-$(cat image 2>/dev/null || true)}
[ -n "$IMAGE" ] || { echo "Nothing was deployed yet."; exit 1; }

umask 077
aws ssm get-parameter --region "$REGION" --name "$SETTINGS" --with-decryption \
  --query Parameter.Value --output text > .env.new
mv .env.new .env

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${IMAGE%%/*}" >/dev/null
trap 'docker logout "${IMAGE%%/*}" >/dev/null 2>&1 || true' EXIT
export IMAGE
docker compose pull --quiet

# A copy from just before, in case a change to the database goes wrong. The last five are kept.
if docker compose ps --status running --services 2>/dev/null | grep -qx db; then
  docker compose exec -T db pg_dump -U hithere -Fc hithere > "/data/backups/$(date +%Y%m%d-%H%M%S).dump"
  ls -1t /data/backups/*.dump | tail -n +6 | xargs -r rm --
fi

if docker compose up --detach --wait --wait-timeout 150 --remove-orphans; then
  echo "$IMAGE" > image
  docker image prune --all --force --filter until=1h >/dev/null
  echo "Running ${IMAGE##*:}"
else
  docker compose logs --tail 200 app > failed.log 2>&1 || true
  echo "The app did not start. Its log is on the server, in /opt/hithere/failed.log"
  if [ -f image ]; then
    IMAGE=$(cat image) docker compose up --detach --wait --wait-timeout 150
    echo "The new version did not start, so the one before is running again."
  fi
  exit 1
fi

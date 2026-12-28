#!/bin/bash
# Sends the deploy to the server through AWS Systems Manager, and waits for the result.
# Needs MACHINE, REGION and SETTINGS. IMAGE is the version to start, or empty for the current one.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
pack() { base64 < "$1" | tr -d '\n'; }
commands=$(jq --null-input \
  --arg region "$REGION" --arg settings "$SETTINGS" --arg image "${IMAGE:-}" \
  --arg compose "$(pack "$here/compose.yml")" \
  --arg search "$(pack "$here/../docker/searxng.yml")" \
  --arg script "$(pack "$here/server.sh")" \
  '{commands: [
    "set -e",
    "mkdir -p /opt/hithere && cd /opt/hithere",
    "echo \($compose) | base64 -d > compose.yml",
    "echo \($search) | base64 -d > searxng.yml && chmod 644 searxng.yml",
    "echo \($script) | base64 -d > server.sh",
    "REGION=\($region) SETTINGS=\($settings) IMAGE=\($image) bash server.sh"
  ], executionTimeout: ["900"]}')
id=$(aws ssm send-command --region "$REGION" --instance-ids "$MACHINE" \
  --document-name AWS-RunShellScript --parameters "$commands" --query Command.CommandId --output text)
ask() {
  aws ssm get-command-invocation --region "$REGION" --instance-id "$MACHINE" --command-id "$id" \
    --query "$1" --output text 2>/dev/null || true
}
for _ in $(seq 1 200); do
  sleep 4
  state=$(ask Status)
  case "$state" in
    Success) ask StandardOutputContent; exit 0 ;;
    Failed | Cancelled | TimedOut) ask StandardOutputContent; echo "The server says: $state"; exit 1 ;;
  esac
done
echo "The server did not finish in time."
exit 1

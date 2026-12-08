#!/usr/bin/env bash
# Runs a scratch Ratchet for trying a change end to end: its own empty state, a stand-in for OpenCode, Linear,
# incident.io, Buildkite and Spacelift (scripts/fake-outside.ts), and the real GitHub, which it only reads. Nothing reaches a real
# session, issue or incident.
#
#   scripts/scratch.sh [port]     Ratchet on the port (9877), the stand-in on the next one
#
# Stop it with Ctrl-C, and start it again to try a change. The running service and its state are not touched.
set -euo pipefail
cd "$(dirname "$0")/.."
port="${1:-9877}"
fake=$((port + 1))
secrets="${XDG_CONFIG_HOME:-$HOME/.config}/ratchet/secrets.env"

bun scripts/fake-outside.ts "$fake" &
outside=$!
trap 'kill "$outside" 2>/dev/null || true' EXIT

umask 077
{
  echo "RATCHET_PORT=$port"
  echo "OPENCODE_URL=http://127.0.0.1:$fake"
  echo "OPENCODE_PASSWORD=none"
  echo "WAKE_SESSIONS=*"
  echo "LINEAR_MCP_URL=http://127.0.0.1:$fake/linear/mcp"
  echo "INCIDENT_IO_MCP_URL=http://127.0.0.1:$fake/incident/mcp"
  echo "BUILDKITE_MCP_URL=http://127.0.0.1:$fake/buildkite/mcp"
  echo "BUILDKITE_ORGANIZATION=scratch"
  echo "SPACELIFT_URL=http://127.0.0.1:$fake/spacelift"
  echo "WEBHOOK_PROXY_URL=http://127.0.0.1:$fake/proxy"
  # Without a token the scratch Ratchet starts, and reading a pull request fails.
  if [ -f "$secrets" ]; then grep '^GITHUB_TOKEN=' "$secrets" || echo "GITHUB_TOKEN=none"; else echo "GITHUB_TOKEN=none"; fi
} > .env.scratch
rm -rf .alchemy/local .alchemy/state/Ratchet/scratch

# Signs the scratch Ratchet in to the stand-ins for Linear, incident.io, Buildkite, Spacelift and the webhook
# proxy once it answers. The stand-in approves
# without asking, so following the sign-in address to the end is the whole sign-in.
(
  until curl --silent --fail --max-time 2 --output /dev/null "http://127.0.0.1:$port/gateway/sign-ins"; do sleep 1; done
  for system in linear incident-io buildkite spacelift webhook-proxy; do
    curl --silent --location --max-time 20 --output /dev/null \
      "$(curl --silent --max-time 20 "http://127.0.0.1:$port/gateway/sign-ins/$system/login" | jq -r .open)"
  done
  echo "scratch: signed in: $(curl --silent --max-time 20 "http://127.0.0.1:$port/gateway/sign-ins")"
) &

exec node_modules/.bin/alchemy dev --stage scratch --env-file .env.scratch --no-input

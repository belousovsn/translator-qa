#!/usr/bin/env bash
# Forced command of the deploy key (#747). Two callers:
#   deploy-test, after a green deploy:   ... | ssh qa-agents@host "enqueue <sha>"
#     stdin: commit list and diff; the planner decides who looks.
#   qa-release, on a release PR dev -> master:  ... | ssh qa-agents@host "release <pr> <sha>"
#     stdin: the commits of the release; every persona walks the site.
# The script stores the job in the queue and starts a worker; it never runs
# anything the caller names.
#
#   authorized_keys: command="/opt/qa-agents/agents/enqueue.sh",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 ...
set -euo pipefail

QUEUE="${QA_AGENTS_QUEUE:-/var/lib/qa-agents/queue}"
DATA="${QA_AGENTS_HOME:-/var/lib/qa-agents/data}"
read -r verb a b extra <<<"${SSH_ORIGINAL_COMMAND:-}" || true
stamp=$(date -u +%Y%m%dT%H%M%SZ)
if [[ "$verb" == "enqueue" && "$a" =~ ^[0-9a-f]{7,40}$ && -z "${b:-}" ]]; then
  file="$QUEUE/${stamp}-${a:0:12}.txt"
elif [[ "$verb" == "release" && "$a" =~ ^[0-9]{1,6}$ && "${b:-}" =~ ^[0-9a-f]{7,40}$ && -z "${extra:-}" ]]; then
  file="$QUEUE/release-${stamp}-pr${a}-${b:0:12}.txt"
else
  echo "usage: enqueue <sha> | release <pr> <sha>" >&2
  exit 2
fi

mkdir -p "$QUEUE"
# The diff is capped by the sender; this cap guards the disk.
head -c 400000 >"$file.part"
mv "$file.part" "$file"
echo "queued $(basename "$file")"

# The caller sends this only after a green deploy, so it is what the test site
# runs now: findings and replays name the build they saw.
if [[ "$verb" == "enqueue" && -d "$DATA" ]]; then
  printf '{"sha":"%s","at":"%s"}\n' "$a" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >"$DATA/build.json.part"
  mv "$DATA/build.json.part" "$DATA/build.json"
fi

# The worker holds the run lock; when one is already running it picks this job
# up when it finishes, so a busy lock is not an error.
setsid nohup /opt/qa-agents/agents/run.sh --from-queue >>/var/lib/qa-agents/worker.log 2>&1 </dev/null &

#!/usr/bin/env bash
# Resumable, timeout-hardened Colab GPU driver for CellGraft arXiv robustness suite (64 prompts).
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SESS="cg-robust"
LOG="$ROOT/.tmp/robustness_driver.log"
LOCAL_JSONL="$ROOT/.tmp/robustness_results.jsonl"
LOCAL_JSON="$ROOT/.tmp/robustness_results.json"
REMOTE_INC="$ROOT/.tmp/robustness_remote_inc.jsonl"
REMOTE_LOG="$ROOT/.tmp/robustness_remote.log"
MANIFEST="$ROOT/pipeline/manifest_robustness.json"
SCRIPT="$ROOT/pipeline/run_robustness.py"
LAUNCHER="$ROOT/pipeline/launch_robustness.py"
COLAB_PY="${COLAB_PY:-$HOME/.local/share/uv/tools/google-colab-cli/bin/python}"

mkdir -p "$ROOT/.tmp"
touch "$LOCAL_JSONL"
: > "$LOG"

TOTAL_TASKS=$(python3 -c "import json; print(len(json.load(open('$MANIFEST'))['tasks']))")
echo "[driver] Target total tasks: $TOTAL_TASKS" >> "$LOG"

run_to() {
  local secs="$1"; shift
  python3 -c "
import os, signal, subprocess, sys
secs = int(sys.argv[1])
cmd = sys.argv[2:]
p = subprocess.Popen(cmd, start_new_session=True)
try:
    sys.exit(p.wait(timeout=secs))
except subprocess.TimeoutExpired:
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except OSError:
        pass
    p.wait()
    print(f'TIMED_OUT_{secs}S', flush=True)
    sys.exit(124)
" "$secs" "$@"
}

# Snapshot any pre-existing Colab assignments and NEVER unassign them in cleanup()
PRE_EXISTING_EPS=$(run_to 25 "$COLAB_PY" -c "
from colab_cli.common import state
eps = [a.endpoint if hasattr(a, 'endpoint') else a['endpoint'] for a in state.client.list_assignments()]
print(','.join(eps))
" 2>/dev/null || echo "")
export PRE_EXISTING_EPS
echo "[driver] Pre-existing endpoints preserved: '${PRE_EXISTING_EPS}'" >> "$LOG"

cleanup() {
  echo "[driver] Cleaning up Colab session $SESS..." >> "$LOG"
  run_to 25 colab stop -s "$SESS" >> "$LOG" 2>&1 || true
  run_to 25 "$COLAB_PY" -c "
import os
from colab_cli.common import state
keep = set(x for x in os.environ.get('PRE_EXISTING_EPS', '').split(',') if x)
for a in state.client.list_assignments():
    ep = a.endpoint if hasattr(a, 'endpoint') else a['endpoint']
    if ep not in keep:
        print('Cleanup unassign:', ep)
        try: state.client.unassign(ep)
        except Exception as e: print('Unassign ignored:', e)
" >> "$LOG" 2>&1 || true
}
trap cleanup EXIT

merge_jsonl() {
  local remote_tmp="$1"
  python3 -c "
import json, sys, os
master, inc = sys.argv[1], sys.argv[2]
seen = {}
for p in (master, inc):
    if os.path.exists(p):
        for l in open(p, encoding='utf-8'):
            if l.strip():
                try:
                    r = json.loads(l)
                    seen[r['run_id']] = r
                except Exception:
                    pass
with open(master + '.tmp', 'w', encoding='utf-8') as f:
    for r in seen.values():
        f.write(json.dumps(r) + '\n')
os.replace(master + '.tmp', master)
print(len(seen))
" "$LOCAL_JSONL" "$remote_tmp"
}

count_done() {
  python3 -c "
import json
seen = set()
for l in open('$LOCAL_JSONL'):
    if l.strip():
        try: seen.add(json.loads(l)['run_id'])
        except Exception: pass
print(len(seen))
"
}

for LIFE in 1 2 3 4; do
  DONE_NOW=$(count_done)
  echo "[driver] === VM Life $LIFE | Progress: $DONE_NOW / $TOTAL_TASKS ===" >> "$LOG"
  if [ "$DONE_NOW" -ge "$TOTAL_TASKS" ]; then
    break
  fi

  ALLOCATED=""
  for GPU in L4 L4 L4 L4 A100 L4; do
    echo "[driver] Life $LIFE: Trying GPU=$GPU (timeout=35s)..." >> "$LOG"
    if COLAB_CLI_ASSIGN_RETRIES=0 run_to 35 colab new -s "$SESS" --gpu "$GPU" >> "$LOG" 2>&1; then
      ALLOCATED="$GPU"
      echo "[driver] Life $LIFE: Allocated $GPU!" >> "$LOG"
      break
    else
      cleanup
      sleep 12
    fi
  done

  if [ -z "$ALLOCATED" ]; then
    echo "[driver] Life $LIFE: Could not allocate GPU; sleeping 45s before next life..." >> "$LOG"
    sleep 45
    continue
  fi

  run_to 45 colab upload -s "$SESS" "$MANIFEST" /content/manifest_robustness.json >> "$LOG" 2>&1 || { cleanup; continue; }
  run_to 45 colab upload -s "$SESS" "$SCRIPT" /content/run_robustness.py >> "$LOG" 2>&1 || { cleanup; continue; }
  if [ -s "$LOCAL_JSONL" ]; then
    run_to 45 colab upload -s "$SESS" "$LOCAL_JSONL" /content/robustness_results.jsonl >> "$LOG" 2>&1 || { cleanup; continue; }
  fi

  # Pass launcher file cleanly on stdin (no nested heredoc!), retrying up to 3x on transient kernel WS drops
  LAUNCHED=0
  for TRY in 1 2 3; do
    sleep 3
    if run_to 55 bash -c "colab exec -s '$SESS' --timeout 45 < '$LAUNCHER'" >> "$LOG" 2>&1; then
      LAUNCHED=1
      break
    fi
    CHK=$(run_to 25 colab ls -s "$SESS" /content 2>&1 || true)
    if echo "$CHK" | grep -qw "run.log"; then
      echo "[driver] Life $LIFE: run.log appeared despite exec exit; proceeding to poll!" >> "$LOG"
      LAUNCHED=1
      break
    fi
    echo "[driver] Life $LIFE: Launch try $TRY failed; retrying in 8s..." >> "$LOG"
    sleep 8
  done
  if [ "$LAUNCHED" -eq 0 ]; then
    echo "[driver] Life $LIFE: Failed to launch detached job after 3 tries; recycling VM." >> "$LOG"
    cleanup
    continue
  fi

  # Poll via pure HTTP `colab ls` + `colab download` every 60s
  CONSEC_ERR=0
  for iter in $(seq 1 60); do
    sleep 60
    OUT=$(run_to 30 colab ls -s "$SESS" /content 2>&1 || echo "POLL_ERR")
    echo "[driver life=$LIFE iter=$iter] $(echo "$OUT" | tr '\n' ' ' | head -c 260)" >> "$LOG"

    if echo "$OUT" | grep -qiE "not found|appears to be lost"; then
      echo "[driver] Session lost on iter=$iter; will resume on fresh VM." >> "$LOG"
      break
    fi

    if echo "$OUT" | grep -qE "TIMED_OUT|POLL_ERR"; then
      CONSEC_ERR=$((CONSEC_ERR + 1))
      if [ "$CONSEC_ERR" -ge 3 ]; then
        echo "[driver] 3 consecutive poll errors; recycling VM cleanly." >> "$LOG"
        break
      fi
      continue
    fi
    CONSEC_ERR=0

    if [ $((iter % 2)) -eq 0 ] || echo "$OUT" | grep -qwE "DONE|FAILED"; then
      if run_to 30 colab download -s "$SESS" /content/robustness_results.jsonl "$REMOTE_INC" >> "$LOG" 2>&1; then
        MERGED=$(merge_jsonl "$REMOTE_INC")
        echo "[driver life=$LIFE iter=$iter] Synced local checkpoint: $MERGED / $TOTAL_TASKS" >> "$LOG"
      fi
      if run_to 25 colab download -s "$SESS" /content/run.log "$REMOTE_LOG" >> "$LOG" 2>&1; then
        LAST=$(tail -n 1 "$REMOTE_LOG" 2>/dev/null || echo "")
        echo "[driver life=$LIFE iter=$iter log] $LAST" >> "$LOG"
      fi
    fi

    if echo "$OUT" | grep -qw "DONE"; then
      echo "[driver] Remote DONE!" >> "$LOG"
      break
    elif echo "$OUT" | grep -qw "FAILED"; then
      echo "[driver] Remote FAILED!" >> "$LOG"
      run_to 25 colab download -s "$SESS" /content/FAILED "$ROOT/.tmp/robustness_failed.txt" >> "$LOG" 2>&1 || true
      cleanup
      exit 1
    fi
  done

  cleanup
  DONE_NOW=$(count_done)
  if [ "$DONE_NOW" -ge "$TOTAL_TASKS" ]; then
    break
  fi
  sleep 20
done

python3 -c "
import json, sys
manifest = json.load(open(sys.argv[1]))
seen = {}
for l in open(sys.argv[2]):
    if l.strip():
        r = json.loads(l)
        seen[r['run_id']] = r
ordered = [seen[t['run_id']] for t in manifest['tasks'] if t['run_id'] in seen]
open(sys.argv[3], 'w').write(json.dumps(ordered))
print(f'FINALIZED: {len(ordered)} / {len(manifest[\"tasks\"])} tasks -> {sys.argv[3]}')
if len(ordered) < len(manifest['tasks']):
    sys.exit(2)
" "$MANIFEST" "$LOCAL_JSONL" "$LOCAL_JSON"

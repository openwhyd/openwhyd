#!/usr/bin/env bash

# Prints a short summary of the CI checks and reviews of a pull request.
# Usage: $ scripts/check-pr.sh <PR number>
# Exit codes: 0 = all checks succeeded, 1 = some checks failed (others may still be running), 2 = still running
# Requires: gh (GitHub CLI), logged in

set -euo pipefail

PR="${1:?usage: scripts/check-pr.sh <PR number>}"
REPO="repos/openwhyd/openwhyd"

SHA=$(gh api "$REPO/pulls/$PR" --jq '.head.sha')
echo "PR #$PR, commit ${SHA:0:7}"

# one line per check: "<conclusion, or status if not completed> <name> <job id>"
CHECKS=$(gh api "$REPO/commits/$SHA/check-runs?per_page=100" \
  --jq '.check_runs[] | "\(.conclusion // .status)\t\(.name)\t\(.id)"')

FAILED=$(echo "$CHECKS" | grep -vE '^(success|skipped|neutral|queued|in_progress|waiting|pending|requested)' || true)
RUNNING=$(echo "$CHECKS" | grep -E '^(queued|in_progress|waiting|pending|requested)' || true)

if [ -n "$FAILED" ]; then
  echo "--- failed checks:"
  while IFS=$'\t' read -r CONCLUSION NAME ID; do
    echo "$CONCLUSION $NAME $ID"
    # e.g. conditions and issues reported by SonarCloud
    gh api "$REPO/check-runs/$ID" --jq '.output.summary // "" | split("\n")[] | select(test("required"))
      | gsub("!\\[\\]\\([^)]*\\)"; "") | gsub("\\]\\([^)]*\\)"; "]") | "  \(.[0:200])"' || true
    gh api "$REPO/check-runs/$ID/annotations?per_page=10" --jq '.[]
      | "  \(.path):\(.start_line) \((.title // "") + " " + .message | split("\n")[0] | .[0:200])"' || true
  done <<< "$FAILED"
fi

# issues reported by SonarCloud don't always make its check fail, but they must be fixed too
SONAR_ISSUES=$(gh api "$REPO/commits/$SHA/check-runs?per_page=100" \
  --jq '.check_runs[] | select(.app.slug == "sonarqubecloud" and .conclusion == "success" and .output.annotations_count > 0) | .id' \
  | while read -r ID; do
    gh api "$REPO/check-runs/$ID/annotations?per_page=50" --jq '.[]
      | "  \(.path):\(.start_line) \((.title // "") | split("\n")[0] | .[0:200])"' || true
  done)
if [[ -n "$SONAR_ISSUES" ]]; then echo "--- SonarCloud issues (to be fixed, even if the check succeeded):"; echo "$SONAR_ISSUES"; fi

# review comments that nobody answered yet
COMMENTS=$(gh api "$REPO/pulls/$PR/comments?per_page=100" --jq '
  ([.[].in_reply_to_id] | map(select(. != null))) as $answered
  | .[] | select(.in_reply_to_id == null)
  | select(.id as $id | $answered | index($id) | not)
  | "#\(.id) \(.user.login) \(.path):\(.line // .original_line)\n\(.body | gsub("<[^>]*>"; "") | .[0:800])\n"')
if [ -n "$COMMENTS" ]; then echo "--- unanswered review comments:"; echo "$COMMENTS"; fi

# the "Release" job starts last => without it, some checks have not been created yet
if [ -n "$RUNNING" ] || ! echo "$CHECKS" | grep -q $'\tRelease\t'; then
  echo "--- still running: $(echo "$RUNNING" | cut -f2 | paste -sd, -)"
  # don't wait for the other checks if one has failed already, so that it can be investigated early
  if [ -n "$FAILED" ]; then exit 1; fi
  exit 2
fi
if [ -n "$FAILED" ]; then exit 1; fi
echo "--- all checks succeeded"

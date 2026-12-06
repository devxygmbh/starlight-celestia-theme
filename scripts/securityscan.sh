#!/bin/sh
# Scans the repository's dependencies with trivy, mirrors the result into the
# body of the "Vulnerability dashboard" issue, and posts to the shared ntfy
# topic when a scan finds a vulnerability the previous one did not. Runs from
# .crow/securityscan.yaml and needs CI_FORGE_URL, CI_REPO, ISSUE_TOKEN,
# NTFY_URL, NTFY_TOKEN and ISSUE_BOT (the login ISSUE_TOKEN belongs to);
# SKIP_DIRS is optional.
#
# The findings of each scan are stored in a marker comment in the issue body,
# which is how the next scan tells new findings from known ones. A scheduled
# agent reads the "New since the previous scan" section to open fix PRs. The
# alert is sent before the body is updated, so a failed delivery is retried by
# the next scan instead of being lost. The script exits non-zero when it found
# new vulnerabilities, so the pipeline fails as well.
set -eu

title='Vulnerability dashboard'
marker='vuln-ids:'
api="$CI_FORGE_URL/api/v1"
today=$(date -u +%Y-%m-%d)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

forge() {
  # forge METHOD PATH [JSON_FILE]: call the Forgejo API and print the response.
  if [ $# -ge 3 ]; then
    curl --fail --silent --show-error --max-time 60 -X "$1" \
      -H "Authorization: token $ISSUE_TOKEN" -H 'Content-Type: application/json' \
      --data-binary @"$3" "$api$2"
  else
    curl --fail --silent --show-error --max-time 60 -X "$1" \
      -H "Authorization: token $ISSUE_TOKEN" "$api$2"
  fi
}

trivy fs --skip-version-check --scanners vuln \
  --skip-dirs "${SKIP_DIRS:-node_modules}" \
  --format json --output "$work/trivy.json" .

# One finding per vulnerability and package, independent of the installed
# version, so a bump that is still vulnerable does not alert again.
jq -r '[.Results[]?.Vulnerabilities[]? | "\(.VulnerabilityID):\(.PkgName)"] | unique | .[]' \
  "$work/trivy.json" > "$work/ids.txt"
count=$(wc -l < "$work/ids.txt" | tr -d ' ')
commit=${CI_COMMIT_SHA:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}
short_commit=$(echo "$commit" | cut -c1-10)
echo "trivy reported $count finding(s)"

# Only reuse an issue the bot itself opened, so nobody can get the bot to
# overwrite their issue by giving it the same title. The login is configured
# rather than read from /user, because the issue token lacks the user scope.
# Each API call writes to a file first, so a failed call stops the script
# instead of being hidden by a pipe and opening a duplicate issue.
bot_login=$ISSUE_BOT
forge GET "/repos/$CI_REPO/issues?state=open&type=issues&q=Vulnerability%20dashboard" > "$work/issues.json"
jq --arg title "$title" --arg bot "$bot_login" \
  '[.[] | select(.title == $title and .pull_request == null and .user.login == $bot)][0] // empty' \
  "$work/issues.json" > "$work/issue.json"
issue_number=$(jq -r '.number // empty' "$work/issue.json")

jq -r '.body // ""' "$work/issue.json" |
  sed -n "s/^<!-- $marker \(.*\)-->\$/\1/p" | tr ' ' '\n' | sed '/^$/d' | sort -u > "$work/old.txt"
comm -13 "$work/old.txt" "$work/ids.txt" > "$work/new.txt"
new_count=$(wc -l < "$work/new.txt" | tr -d ' ')

# jq helpers: an ID linked to its advisory when trivy has one, a sort key that
# puts the most severe findings first, and the findings whose key is in $ids.
# shellcheck disable=SC2016
jq_defs='def link: if .PrimaryURL then "[\(.VulnerabilityID)](\(.PrimaryURL))" else .VulnerabilityID end;
  def rank: .Severity as $s | ["CRITICAL", "HIGH", "MEDIUM", "LOW"] | index($s) // 4;
  def findings($ids): [.Results[]? | .Target as $t | .Vulnerabilities[]? |
    select(("\(.VulnerabilityID):\(.PkgName)") as $k | $ids | index($k)) | . + {Target: $t}
  ] | unique_by(.VulnerabilityID, .PkgName, .Target) | sort_by(rank, .PkgName, .VulnerabilityID);
  def newids: $new | split("\n") | map(select(. != ""));'

{
  echo "<!-- $marker $(tr '\n' ' ' < "$work/ids.txt")-->"
  if [ "$count" -eq 0 ]; then
    echo "Daily trivy scan of \`$short_commit\` on $today: no vulnerabilities found."
  else
    echo "Daily trivy scan of \`$short_commit\` on $today: $count finding(s), $new_count new."
  fi
  if [ -n "${CI_PIPELINE_URL:-}" ]; then
    echo "Pipeline: $CI_PIPELINE_URL"
  fi
  echo
  if [ "$new_count" -gt 0 ]; then
    echo "## New since the previous scan"
    echo
    jq -r --rawfile new "$work/new.txt" "$jq_defs"'
      findings(newids) | .[] |
      "- \(.Severity) \(link) in `\(.PkgName)` \(.InstalledVersion) (`\(.Target)`), fixed in \(.FixedVersion // "no release yet")"' \
      "$work/trivy.json"
    echo
  fi
  if [ "$count" -gt 0 ]; then
    echo "## All findings"
    echo
  fi
  jq -r "$jq_defs"'
    .Results[]? | select((.Vulnerabilities // []) | length > 0) |
    "### `\(.Target)`\n\n| Package | ID | Severity | Installed | Fixed |\n| --- | --- | --- | --- | --- |\n" +
    (.Vulnerabilities | sort_by(rank, .PkgName) | map(
      "| `\(.PkgName)` | \(link) | \(.Severity) | \(.InstalledVersion) | \(.FixedVersion // "") |"
    ) | join("\n")) + "\n"' "$work/trivy.json"
} > "$work/body.md"

jq -n --arg title "$title" --rawfile body "$work/body.md" \
  '{title: $title, body: $body}' > "$work/payload.json"
if [ -z "$issue_number" ]; then
  # Create the issue before alerting, so the alert can link to it; the new
  # findings are only recorded once the body is written after the alert.
  jq -n --arg title "$title" '{title: $title, body: "The first scan is in progress."}' > "$work/create.json"
  forge POST "/repos/$CI_REPO/issues" "$work/create.json" > "$work/created.json"
  issue_number=$(jq -r '.number' "$work/created.json")
  echo "opened issue #$issue_number"
fi
issue_url="$CI_FORGE_URL/$CI_REPO/issues/$issue_number"

if [ "$new_count" -gt 0 ]; then
  worst=$(jq -r --rawfile new "$work/new.txt" "$jq_defs"'findings(newids) | first | .Severity' "$work/trivy.json")
  case "$worst" in
    CRITICAL) priority=5 ;;
    HIGH) priority=4 ;;
    *) priority=3 ;;
  esac
  # ntfy caps a message at 4096 bytes, so list the most severe findings only.
  jq -r --rawfile new "$work/new.txt" "$jq_defs"'
    findings(newids) | (.[:15][] |
      "- \(.Severity) \(.VulnerabilityID) in \(.PkgName) \(.InstalledVersion), fixed in \(.FixedVersion // "no release yet")"),
    (if length > 15 then "- and \(length - 15) more" else empty end)' "$work/trivy.json" > "$work/alert.txt"
  printf '\nAll %s current findings: %s\n' "$count" "$issue_url" >> "$work/alert.txt"

  curl --fail --silent --show-error --max-time 60 \
    -H "Authorization: Bearer $NTFY_TOKEN" \
    -H "Title: $CI_REPO: $new_count new vulnerabilit$([ "$new_count" -eq 1 ] && echo y || echo ies)" \
    -H "Priority: $priority" \
    -H "Tags: rotating_light" \
    -H "Click: $issue_url" \
    --data-binary @"$work/alert.txt" "$NTFY_URL" > /dev/null
  echo "posted $new_count new finding(s) to ntfy"
fi

forge PATCH "/repos/$CI_REPO/issues/$issue_number" "$work/payload.json" > /dev/null
echo "updated issue #$issue_number"

if [ "$new_count" -gt 0 ]; then
  echo "$new_count new finding(s), see $issue_url" >&2
  exit 1
fi

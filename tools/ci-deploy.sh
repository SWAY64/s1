#!/bin/bash
# Runs ON GITHUB, after the release package has been built there. It uploads
# the package to the release bucket and starts S1-Deploy on the server, then
# waits and reports what the server said.
#
# It signs in to AWS with a short-lived statement from GitHub (no stored keys).
# The permission it gets can only add a release file and start S1-Deploy.
set -euo pipefail
: "${ROLE_ARN:?}" "${RELEASE_BUCKET:?}" "${SERVER_ID:?}" "${AWS_REGION:?}"
export AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=""
for tool in aws jq curl sha256sum; do command -v "$tool" >/dev/null || { echo "::error::This runner has no '$tool'."; exit 1; }; done

file="$(ls release/s1-*.tar.gz)"
[ "$(echo "$file" | wc -l)" -eq 1 ] || { echo "Expected exactly one release package, found: $file"; exit 1; }
name="$(basename "$file")"
sha="$(sha256sum "$file" | cut -d' ' -f1)"
echo "Release:  $name"
echo "SHA-256:  $sha"

# 1. Sign in: GitHub vouches for this run, AWS returns a 30-minute permission.
token="$(curl -sSf -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?}" "${ACTIONS_ID_TOKEN_REQUEST_URL:?}&audience=sts.amazonaws.com" | jq -r .value)"
echo "::add-mask::$token"
creds="$(aws sts assume-role-with-web-identity --role-arn "$ROLE_ARN" --role-session-name "s1-release-${GITHUB_RUN_ID:-manual}" \
  --web-identity-token "$token" --duration-seconds 1800 --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text)"
read -r AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN <<<"$creds"
echo "::add-mask::$AWS_SECRET_ACCESS_KEY"
echo "::add-mask::$AWS_SESSION_TOKEN"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
unset creds token

# 2. Upload the package.
aws s3 cp "$file" "s3://$RELEASE_BUCKET/$name" --only-show-errors
echo "Uploaded to the release bucket."

# 3. Start the install. The server checks the SHA-256 itself before installing.
cmd="$(aws ssm send-command --document-name S1-Deploy --instance-ids "$SERVER_ID" --parameters "Release=$name,Sha256=$sha" \
  --comment "GitHub release ${GITHUB_SHA:-}" --query Command.CommandId --output text)"
echo "Install started on the server."

# 4. Wait for it (up to 15 minutes), then show what the server said.
status="Pending"
for _ in $(seq 1 180); do
  status="$(aws ssm get-command-invocation --command-id "$cmd" --instance-id "$SERVER_ID" --query Status --output text 2>/dev/null || echo Pending)"
  case "$status" in Success|Failed|Cancelled|TimedOut|DeliveryTimedOut|ExecutionTimedOut|Undeliverable|Terminated) break ;; esac
  sleep 5
done
echo "──── Output from the server ────"
aws ssm get-command-invocation --command-id "$cmd" --instance-id "$SERVER_ID" --query StandardOutputContent --output text || true
if [ "$status" != "Success" ]; then
  echo "──── Errors from the server ────"
  aws ssm get-command-invocation --command-id "$cmd" --instance-id "$SERVER_ID" --query StandardErrorContent --output text || true
  echo "::error::The install did not succeed (status: $status). The live site keeps running the previous release."
  exit 1
fi
echo "::notice::$name is live."
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "### ✅ $name is live" >> "$GITHUB_STEP_SUMMARY"

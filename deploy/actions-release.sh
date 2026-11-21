#!/bin/bash
# Installed on the host as the forced command for the Actions SSH key.
set -euo pipefail
umask 077
[[ ${SSH_ORIGINAL_COMMAND:-} =~ ^release\ ([0-9a-f]{40})$ ]] || exit 2
revision=${BASH_REMATCH[1]}
IFS= read -r token
[[ -n $token ]] || exit 2
cd /opt/stria
exec 9>.actions-release.lock
flock -w 1200 9
stage=$(mktemp -d releases/actions.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
git init -q "$stage"
auth=$(printf 'x-access-token:%s' "$token" | base64 -w0)
unset token
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraHeader \
  GIT_CONFIG_VALUE_0="Authorization: Basic $auth" GIT_TERMINAL_PROMPT=0 \
  git -C "$stage" fetch --quiet --no-tags --depth=1 https://github.com/who1900/Stria.git refs/heads/master
unset auth
if [[ $(git -C "$stage" rev-parse FETCH_HEAD) != "$revision" ]]; then
  echo 'Skipped superseded commit. A newer push owns master.'
  exit 0
fi
# The staging directory stays private. Files copied into the container must be readable by pwuser.
umask 022
git -C "$stage" checkout -q --detach FETCH_HEAD
(cd "$stage" && sh deploy/release.sh "$revision")

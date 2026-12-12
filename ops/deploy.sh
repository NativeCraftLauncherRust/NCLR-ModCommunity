#!/bin/bash
set -euo pipefail
root=/opt/nclr
release=${1:?usage: deploy.sh REVISION BUNDLE_DIRECTORY}
bundle=${2:?usage: deploy.sh REVISION BUNDLE_DIRECTORY}
[[ "$release" =~ ^[0-9a-f]{12,64}$ ]]
[[ -f "$bundle/community/server/main.ts" && -f "$bundle/community/apps/community/dist/index.html" && -f "$bundle/website/index.html" ]]
[[ ! -e "$root/current" || -L "$root/current" ]]
old=""
if [[ -L "$root/current" ]]; then old=$(readlink -f "$root/current"); fi
candidate="$root/releases/$release"
[[ ! -e "$candidate" ]]
exec 9>"$root/.release-lock"
flock -n 9
[[ ! -e "$candidate" ]]
tmp=$(mktemp -d "$root/releases/.new-$release.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
cp -a "$bundle/community" "$bundle/website" "$tmp/"
chmod 0755 "$tmp"
mv -T "$tmp" "$candidate"

# Preflight runs the release against an isolated empty database.
node=${NCLR_NODE:-/opt/nclr/runtime/node-v24.19.0-linux-x64/bin/node}
runuser -u nclr -- env NODE_ENV=test DATA_DIR="$root/data/.preflight-$release"   WEBSITE_DIST="$candidate/website" "$node" "$candidate/community/scripts/v2/preflight.ts"
nginx -t

switch_release() {
  local target=$1
  local link="$root/.current-$release"
  ln -s "$target" "$link"
  mv -Tf "$link" "$root/current"
}
systemctl stop nclr-community-worker.service
switch_release "$candidate"
if systemctl restart nclr-community.service && curl --fail --silent --retry 8 --retry-connrefused --max-time 2     "http://127.0.0.1:${NCLR_PORT:-18081}/healthz" >/dev/null && systemctl start nclr-community-worker.service; then
  printf '%s\n' "$release"
else
  if [[ -n "$old" ]]; then
    switch_release "$old"
    systemctl restart nclr-community.service nclr-community-worker.service
  else
    systemctl stop nclr-community.service nclr-community-worker.service
    unlink "$root/current"
  fi
  exit 1
fi

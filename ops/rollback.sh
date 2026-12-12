#!/bin/bash
set -euo pipefail
root=/opt/nclr
revision=${1:?usage: rollback.sh REVISION}
[[ "$revision" =~ ^[0-9a-f]{12,64}$ && -f "$root/releases/$revision/community/server/main.ts" ]]
exec 9>"$root/.release-lock"
flock -n 9
old=$(readlink -f "$root/current")
next="$root/.rollback-$revision"
switch_release() { ln -s "$1" "$next"; mv -Tf "$next" "$root/current"; }
systemctl stop nclr-community-worker.service
switch_release "$root/releases/$revision"
if ! systemctl restart nclr-community.service || ! curl --fail --silent --retry 8 --retry-connrefused --max-time 2     "http://127.0.0.1:${NCLR_PORT:-18081}/healthz" >/dev/null || ! systemctl start nclr-community-worker.service; then
  switch_release "$old"
  systemctl restart nclr-community.service nclr-community-worker.service
  exit 1
fi

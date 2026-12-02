#!/bin/sh
set -eu
registry_dir=${1:-../NCLR-ModRegistry}
revision=c7d223cd7a7f796e5be76c80062a3bbd2b5f98cf
if [ ! -d "$registry_dir/.git" ]; then
  git clone https://github.com/NativeCraftLauncherRust/NCLR-ModRegistry.git "$registry_dir"
  git -C "$registry_dir" switch --detach "$revision"
fi
if [ "$(git -C "$registry_dir" rev-parse HEAD)" != "$revision" ]; then
  echo 'Use a separate checkout of the pinned Registry revision.' >&2
  exit 1
fi
if [ -n "$(git -C "$registry_dir" status --porcelain -- scripts tools requirements.lock)" ]; then
  echo 'The pinned scanner sources contain working tree changes.' >&2
  exit 1
fi
"${PYTHON_BOOTSTRAP:-python3.11}" -m venv "$registry_dir/.venv"
"$registry_dir/.venv/bin/python" -m pip install --disable-pip-version-check --only-binary=:all: --require-hashes -r "$registry_dir/requirements.lock"
cargo build --locked --manifest-path "$registry_dir/tools/validator/Cargo.toml"

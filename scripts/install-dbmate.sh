#!/usr/bin/env bash
# Installs a pinned dbmate (linux-amd64) for CI into the given folder. To update it, change both values:
#   gh api repos/amacneil/dbmate/releases/latest --jq '.assets[] | .name + " " + .digest'
set -euo pipefail

version=v2.39.0
sha256=a11ed8783821c7b43bb00b5e9a25ff01114826576077c496907830d691ed7b5c
target="${1:?a folder}/dbmate"

curl --fail --silent --show-error --location --retry 3 --output "$target" \
  "https://github.com/amacneil/dbmate/releases/download/${version}/dbmate-linux-amd64"
echo "${sha256}  ${target}" | sha256sum --check --quiet
chmod +x "$target"

#!/bin/bash
# Writes the newest Node.js LTS into snap/snapcraft.yaml and prints it.
# snapcraft's npm plugin only reads a literal there: no "lts/*", no environment variable.
set -euo pipefail
cd "$(dirname "$0")/.."

NODE_LTS="$(npx --yes @ster5/node-lts@1 resolve)"
sed -i "s/^\([[:space:]]*npm-node-version:\).*/\1 \"${NODE_LTS}\"/" snap/snapcraft.yaml
# sed succeeds even when it matched nothing: check the file itself
grep -q "^[[:space:]]*npm-node-version: \"${NODE_LTS}\"$" snap/snapcraft.yaml
echo "${NODE_LTS}"

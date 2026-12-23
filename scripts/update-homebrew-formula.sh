#!/usr/bin/env bash
# Points a Homebrew formula at a version of opcua-commander published on npm.
# usage: update-homebrew-formula.sh <version> <path to opcua-commander.rb>
# Only edits the file: committing and pushing is left to the caller.
set -euo pipefail

version="$1"
formula="$2"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a stable version: $version" >&2; exit 1; }

current=$(sed -nE 's|^  url ".*/opcua-commander-([0-9.]+)\.tgz"$|\1|p' "$formula")
[ -n "$current" ] || { echo "no opcua-commander url found in $formula" >&2; exit 1; }
if [ "$(printf '%s\n' "$current" "$version" | sort -V | tail -n 1)" != "$version" ]; then
  echo "the formula is already at $current, newer than $version: left as is"
  exit 0
fi

url="https://registry.npmjs.org/opcua-commander/-/opcua-commander-$version.tgz"
tarball=$(mktemp)
trap 'rm -f "$tarball"' EXIT

# npm takes a few minutes to serve a version it has just accepted
attempts="${ATTEMPTS:-60}"
for ((i = 1; ; i++)); do
  curl -fsSL -o "$tarball" "$url" && break
  [ "$i" -lt "$attempts" ] || { echo "$url is still not available" >&2; exit 1; }
  sleep 15
done

# the right package, and not an error page
found=$(tar -xzOf "$tarball" package/package.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')
[ "$found" = "$version" ] || { echo "expected $version in $url, found $found" >&2; exit 1; }

sha=$(openssl dgst -sha256 -r "$tarball" | cut -d' ' -f1)
URL="$url" SHA="$sha" perl -pi -e 's|^  url ".*"|  url "$ENV{URL}"|; s|^  sha256 ".*"|  sha256 "$ENV{SHA}"|' "$formula"
grep -qF "url \"$url\"" "$formula" && grep -qF "sha256 \"$sha\"" "$formula" || { echo "could not update $formula" >&2; exit 1; }
echo "$formula: $current -> $version ($sha)"

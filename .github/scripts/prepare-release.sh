#!/usr/bin/env bash
# Prepares a release on the PR branch checked out in the current directory: computes the
# version (latest X.Y.Z tag + bump), moves the CHANGELOG Unreleased notes under it and, on
# a major, bumps the SDK user agent. Writes VERSION=X.Y.Z to $GITHUB_OUTPUT and $GITHUB_ENV.
# The release workflow runs it from its master checkout. Usage: prepare-release.sh major|minor|patch
set -euo pipefail
fail() { echo "::error::$*"; exit 1; }

latest=$(git tag --list | { grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; } | sort -V | tail -n 1)
[ -n "$latest" ] || fail "No X.Y.Z tag found"
IFS=. read -r major minor patch <<<"$latest"
case "${1:-}" in
  major) version="$((major + 1)).0.0" ;;
  minor) version="$major.$((minor + 1)).0" ;;
  patch) version="$major.$minor.$((patch + 1))" ;;
  *) fail "Unknown bump '${1:-}', expected major, minor or patch" ;;
esac
if git rev-parse -q --verify "refs/tags/$version" >/dev/null; then fail "Tag $version already exists"; fi
echo "Latest tag $latest, $1 bump: releasing $version"

[ -f CHANGELOG.md ] && [ ! -L CHANGELOG.md ] || fail "CHANGELOG.md is not a regular file"
top=$(sed -nE '0,/^## \[[0-9]+\.[0-9]+\.[0-9]+\]/s/^## \[([0-9]+\.[0-9]+\.[0-9]+)\].*/\1/p' CHANGELOG.md)
entries=$(awk '/^## \[Unreleased\]/ { s = 1; next } /^## \[/ { s = 0 } s && NF' CHANGELOG.md)
if [ "$top" = "$version" ] && [ -z "$entries" ]; then
  echo "CHANGELOG.md already has $version (a retry), leaving it unchanged"
else
  [ "$top" = "$latest" ] || fail "Newest CHANGELOG.md version is $top, expected $latest"
  [ -n "$entries" ] || fail "Nothing to release: ## [Unreleased] in CHANGELOG.md is empty"
  # Bot PRs carry earlier bot PRs' notes: refuse when Unreleased repeats a released "- " line
  repeated=$(awk '
    /^## \[Unreleased\]/ { s = "Unreleased"; next }
    match($0, /^## \[[0-9]+\.[0-9]+\.[0-9]+\]/) { s = substr($0, 5, RLENGTH - 5); next }
    /^- / { if (s == "Unreleased") u[$0] = 1; else if (s != "" && ($0 in u) && !seen[$0]++) print "- " s ": " substr($0, 3) }
  ' CHANGELOG.md)
  [ -z "$repeated" ] || { echo "$repeated"; fail "## [Unreleased] repeats notes of released versions (listed above). Remove them on the PR branch, then re-label the PR"; }
  heading="## [$version](https://github.com/${GITHUB_REPOSITORY:-pipedrive/client-php}/compare/$latest...$version) ($(date -u +%F))"
  tmp=$(mktemp)
  # "## [Unreleased]", a blank line, then the new heading right above the notes
  awk -v heading="$heading" '
    !done && /^## \[Unreleased\]/ { print; print ""; print heading; done = 1; skip = 1; next }
    skip && !NF { next }
    { skip = 0; print }
  ' CHANGELOG.md > "$tmp"
  cat "$tmp" > CHANGELOG.md && rm -f "$tmp"
fi

if [ "$1" = major ]; then
  for file in lib/versions/*/Configuration.php; do
    [ -f "$file" ] && [ ! -L "$file" ] || fail "$file is not a regular file"
    grep -q 'Pipedrive-SDK-PHP-[0-9]*\.x' "$file" || fail "No user agent in $file"
    sed -i -E "s/Pipedrive-SDK-PHP-[0-9]+\.x/Pipedrive-SDK-PHP-${version%%.*}.x/g" "$file"
  done
fi
git --no-pager diff
echo "VERSION=$version" | tee -a "$GITHUB_OUTPUT" >> "$GITHUB_ENV"

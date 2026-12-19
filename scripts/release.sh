#!/usr/bin/env bash
# Read-only release preflight. Versions, commits and tags are managed separately.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "Error: $*" >&2; exit 1; }

if [[ $# == 0 ]]; then
  [[ $(git branch --show-current) == mailflow-m3 ]] || fail 'Run on mailflow-m3'
elif [[ $# != 3 || $1 != --verify ]]; then
  fail 'Usage: scripts/release.sh [--verify <frontend-tag> <backend-tag>]'
fi
[[ -z $(git status --porcelain) ]] || fail 'Commit or set aside local changes before checking a release'

package_version() {
  node - "$1" "$2" <<'JS'
const [, , dir, name] = process.argv;
const pkg = require('./' + dir + '/package.json');
const lock = require('./' + dir + '/package-lock.json');
const root = lock.packages[''];
if (![pkg, lock, root].every(p => p.name === name && p.version === pkg.version)
    || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
  throw Error('Check the package name and root lockfile versions in ' + dir);
}
console.log(pkg.version);
JS
}

web_version=$(package_version frontend-material mailflow-m3)
backend_version=$(package_version backend mailflow-backend)

# Each component can come from a different commit. Both trees must exactly
# match the pair checked out for CI, including their Dockerfiles and locks.
check_tag() {
  local tag=$1 dir=$2 sha
  sha=$(git rev-parse --verify "refs/tags/$tag^{commit}") || fail "Missing tag $tag"
  git merge-base --is-ancestor "$sha" HEAD || fail "$tag is outside the checked-out history"
  git diff --quiet "$sha" HEAD -- "$dir" || fail "$tag does not match the checked-out $dir"
  printf '%s\n' "$sha"
}

if [[ $# == 0 ]]; then
  web_tag="v$web_version"
  # Upstream used some of our version numbers before the fork.
  if git show-ref --verify --quiet "refs/tags/$web_tag" &&
     ! git cat-file -e "refs/tags/$web_tag:frontend-material/package.json" 2>/dev/null; then
    web_tag="$web_tag-m3"
  fi
  backend_sha=$(git log -1 --first-parent --format=%H -- backend)
  backend_tag="backend-${backend_sha:0:7}"
  if git show-ref --verify --quiet "refs/tags/$web_tag"; then
    check_tag "$web_tag" frontend-material >/dev/null
  fi
  if git show-ref --verify --quiet "refs/tags/$backend_tag"; then
    [[ $(check_tag "$backend_tag" backend) == "$backend_sha" ]] || fail 'Backend tag collision'
  fi
  echo "Candidate M3 web $web_tag and backend $backend_version ($backend_tag). No files or tags changed."
  exit 0
fi

[[ $2 == "v$web_version" || $2 == "v$web_version-m3" ]] || fail "Expected M3 web v$web_version or v$web_version-m3"
[[ $3 =~ ^backend-[0-9a-f]{7,12}$ ]] || fail 'Expected backend-<shortsha>'
web_sha=$(check_tag "$2" frontend-material)
backend_sha=$(check_tag "$3" backend)
[[ $backend_sha == "${3#backend-}"* ]] || fail 'Backend tag does not match its commit'
printf 'frontend_sha=%s\nbackend_sha=%s\n' "$web_sha" "$backend_sha"

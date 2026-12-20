#!/usr/bin/env bash
# Runs tools/sync-upstream-publish.sh against a throwaway repository, with gh replaced by a stub.
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/sync-upstream-publish.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export STUB="$TMP/stub" GITHUB_OUTPUT="$TMP/output" SUMMARY='skillnames: 1 updated' RUN_URL='https://example.test/run'
export GIT_CONFIG_GLOBAL="$TMP/gitconfig"
git config --global user.name Owner
git config --global user.email owner@example.test
git config --global init.defaultBranch master
git config --global core.autocrlf false

mkdir -p "$STUB" "$TMP/bin"
cat > "$TMP/bin/gh" <<'GH'
#!/usr/bin/env bash
echo "$*" >> "$STUB/calls"
case "$*" in
	'pr list --state closed'*) cat "$STUB/closed" 2>/dev/null || true ;;
	'pr list --state open'*) cat "$STUB/open" 2>/dev/null || true ;;
esac
GH
chmod +x "$TMP/bin/gh"
export PATH="$TMP/bin:$PATH"

passed=0
check() { if [ "$2" = "$3" ]; then passed=$((passed + 1)); else echo "FAIL: $1: got '$2', expected '$3'"; exit 1; fi; }
called() { grep -c -- "$1" "$STUB/calls" || true; }

git init --quiet --bare "$TMP/origin.git"
git clone --quiet "$TMP/origin.git" "$TMP/repo" 2>/dev/null
cd "$TMP/repo"
mkdir umalator-global
for f in skill_data course_data tracknames not-in-game; do echo '{}' > "umalator-global/$f.json"; done
git add . && git commit --quiet -m base

data() { printf '"source": "%s"\n' "$2" > umalator-global/global-live-skills.json; echo "$1" > umalator-global/skillnames.json; }
data old r1
git add . && git commit --quiet -m names && git push --quiet origin HEAD:master

# Starts from origin's master as a fresh checkout does, then proposes the given data.
propose() {
	git fetch --quiet origin && git checkout --quiet --force -B master origin/master
	: > "$GITHUB_OUTPUT"; : > "$STUB/calls"
	data "$1" "$2"
	bash "$SCRIPT" propose > "$TMP/log"
	SHA=$(sed -n 's/^sha=//p' "$GITHUB_OUTPUT")
}
remote() { git ls-remote origin "refs/heads/$1" | cut -f1; }

propose old r1
check 'unchanged data proposes nothing' "$SHA" ''

propose new r2
check 'the proposal is on the branch' "$(remote sync/upstream-data)" "$SHA"
check 'master waits for CI' "$(git log -1 --format=%s origin/master)" names

bash "$SCRIPT" accept "$SHA" > "$TMP/log" 2>&1
check 'accept moves master to the tested commit' "$(remote master)" "$SHA"
check 'accept deploys' "$(called 'workflow run pages.yml --ref master')" 1
check 'accept removes the branch' "$(remote sync/upstream-data)" ''

git fetch --quiet origin && git checkout --quiet --force -B master origin/master
git revert --no-edit HEAD > /dev/null && git push --quiet origin HEAD:master
propose new r3
check 'reverted data stays out, even from a newer upstream commit' "$SHA" ''

propose bad r3
first=$SHA
bash "$SCRIPT" reject "$SHA" > "$TMP/log"
check 'reject opens a pull request' "$(called 'pr create')" 1
check 'reject leaves master alone' "$(git merge-base --is-ancestor "$SHA" origin/master && echo moved || echo same)" same

echo 'https://example.test/pr/2' > "$STUB/open"
propose bad r4
check 'data waiting in a pull request is not tested again' "$SHA" ''

propose worse r4
check 'newer data replaces the proposal' "$(remote sync/upstream-data)" "$SHA"
check 'the replacement is a new commit' "$([ "$SHA" != "$first" ] && echo new)" new
bash "$SCRIPT" reject "$SHA" > "$TMP/log"
check 'reject refreshes the open pull request' "$(called 'pr edit https://example.test/pr/2')/$(called 'pr create')" 1/0

git checkout --quiet --force -B master origin/master
git commit --quiet --allow-empty -m fix && git push --quiet origin HEAD:master
propose worse r4
check 'the same data is tested again once master changes' "$([ -n "$SHA" ] && echo tested)" tested

git checkout --quiet --force -B master origin/master
git commit --quiet --allow-empty -m 'owner pushes' && git push --quiet origin HEAD:master
before=$(remote master)
bash "$SCRIPT" accept "$SHA" > "$TMP/log" 2>&1
check 'accept never overwrites a newer master' "$(remote master)" "$before"
check 'a refused push does not deploy' "$(called 'workflow run')" 0

git checkout --quiet --force --detach "$SHA"
git commit --quiet --allow-empty -m 'owner fix' && git push --quiet origin HEAD:sync/upstream-data
owner=$(remote sync/upstream-data)
propose newest r5
check 'a branch someone else pushed to is left alone' "$SHA/$(remote sync/upstream-data)" "/$owner"

git push --quiet origin --delete sync/upstream-data
: > "$STUB/open"
propose newest r5
id=$(git log -1 --format=%B "$SHA" | sed -n 's/^Sync-Data: //p')
git push --quiet origin --delete sync/upstream-data
echo "Sync-Data: $id" > "$STUB/closed"
propose newest r6
check 'data whose pull request was closed stays out' "$SHA" ''

echo "$passed checks passed"

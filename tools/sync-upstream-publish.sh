#!/usr/bin/env bash
# The git and GitHub half of .github/workflows/sync-upstream-data.yml.
#
#   propose          commit the synced data on BRANCH and push it for CI to test
#   accept <sha>     CI passed: move master to that commit and deploy it
#   reject <sha>     CI failed: open a pull request, or refresh the open one
#
# Tests: bash tools/sync-upstream-publish.test.sh
set -euo pipefail

BRANCH=sync/upstream-data
BOT_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
FILES=(skill_data skillnames course_data tracknames global-live-skills not-in-game)

out() { echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/stdout}"; }
skip() { echo "::notice::$1"; out sha ''; exit 0; }
data_id() { git log -1 --format=%B "$1" | sed -n 's/^Sync-Data: //p'; }

propose() {
	local f
	for f in "${FILES[@]}"; do git add "umalator-global/$f.json"; done
	if git diff --cached --quiet; then skip 'Nothing differs from master after the build.'; fi

	# Identifies the change by its content. The "source" line names upstream's latest
	# commit, so it moves even when the data does not.
	local id
	id=$(git diff --cached -U0 | grep -E '^[+-]' | grep -v '"source": ' | git hash-object --stdin | cut -c1-12)

	# A change that was reverted, or whose pull request was closed, must not come back.
	if [ -n "$(git log HEAD --format=%h --grep "^Sync-Data: $id")" ]; then
		skip "Data $id was already committed to master once and later undone. Not applying it again."
	fi
	local closed
	closed=$(gh pr list --state closed --head "$BRANCH" --limit 100 --json body,mergedAt \
		--jq '.[] | select(.mergedAt == null) | .body')
	if [[ "$closed" == *"Sync-Data: $id"* ]]; then
		skip "Data $id was proposed in a pull request that was closed. Not applying it again."
	fi

	local tip
	tip=$(git ls-remote --heads origin "$BRANCH" | cut -f1)
	if [ -n "$tip" ]; then
		git fetch --quiet origin "$tip"
		if [ "$(git log -1 --format=%ae "$tip")" != "$BOT_EMAIL" ]; then
			skip "Someone has pushed to $BRANCH. Leaving it alone until its pull request is merged or closed."
		fi
		# Same data on the same master gives the same test result.
		if [ "$(data_id "$tip")" = "$id" ] && [ "$(git rev-parse "$tip^")" = "$(git rev-parse HEAD)" ] \
				&& [ -n "$(open_pr)" ]; then
			skip "Data $id already failed its checks and is waiting in $(open_pr)."
		fi
	fi

	git checkout --quiet --detach
	git -c user.name='github-actions[bot]' -c user.email="$BOT_EMAIL" \
		commit --quiet -m 'data: sync Global data from upstream' -m "$SUMMARY" -m "Sync-Data: $id"
	git push --quiet --force-with-lease="refs/heads/$BRANCH:$tip" origin "HEAD:refs/heads/$BRANCH"
	out sha "$(git rev-parse HEAD)"
}

open_pr() { gh pr list --state open --head "$BRANCH" --json url --jq '.[0].url // empty'; }

accept() {
	# Not forced, so it fails if master moved while CI ran.
	if ! git push origin "$1:refs/heads/master"; then
		echo '::warning::Could not move master to the tested commit. The next run starts again from the new master.'
		exit 0
	fi
	# A push made with the workflow token starts no other workflow, so ask for the deploy.
	gh workflow run pages.yml --ref master
	git push --quiet origin --delete "$BRANCH"
}

reject() {
	local body pr
	body="The daily data update failed its checks, so it was not applied and the live site is unchanged.

$SUMMARY

Failed run: $RUN_URL

If a skill is missing from the race engine, add it to \`globalsim/skills-supplement.json\` on this branch (docs/globalsim-upgrade.md). Merging this pull request deploys it. Closing it stops this data from being proposed again.

Sync-Data: $(data_id "$1")"
	pr=$(open_pr)
	if [ -n "$pr" ]; then
		gh pr edit "$pr" --body "$body"
	else
		gh pr create --base master --head "$BRANCH" --title 'data: sync Global data from upstream' --body "$body"
	fi
}

case "${1:-}" in
	propose) propose ;;
	accept | reject) "$1" "${2:?needs the commit}" ;;
	*) echo "usage: $0 propose | accept <sha> | reject <sha>" >&2; exit 64 ;;
esac

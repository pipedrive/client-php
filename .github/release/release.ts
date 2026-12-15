import { latestChangelogVersion } from './changelog.ts';
import { ReleaseError } from './errors.ts';
import type { Git } from './git.ts';
import { type GitHubClient, GitHubError, type PullRequest } from './github.ts';
import { type PreparedRelease, prepareRelease } from './prepare.ts';
import {
	checkMergedPullRequest,
	checkPullRequest,
	type PollOptions,
	releaseQueue,
	waitForHead,
	waitForMergeability,
} from './pull-request.ts';
import { bumpVersion, compareVersions, formatVersion, latestVersion, versionsEqual } from './version.ts';

export const CLIENT_PHP_REPO = 'pipedrive/client-php';
/** The workflow that runs this release, in client-php itself. */
export const WORKFLOW = 'release-bot-pr.yml';
export const BASE_BRANCH = 'master';
const CHANGELOG = 'CHANGELOG.md';

/** Where messages go. In GitHub Actions warnings become annotations and summary lines the job summary. */
export interface Reporter {
	info(message: string): void;
	warn(message: string): void;
	summary(line: string): void;
}

/** Files of the client-php checkout, by path relative to its root. */
export interface Files {
	read(path: string): Promise<string>;
	write(path: string, content: string): Promise<void>;
}

export interface ReleaseContext {
	github: GitHubClient;
	/** git in a worktree of the client-php checkout whose "origin" is client-php on GitHub. */
	git: Git;
	files: Files;
	reporter: Reporter;
	/** Do everything except push, merge and tag on origin. */
	dryRun: boolean;
	/** Release date, YYYY-MM-DD. Defaults to today in UTC. */
	today?: () => string;
	repo?: string;
	baseBranch?: string;
	botLogin?: string;
	poll?: PollOptions;
}

export type ReleaseOutcome =
	| {
			status: 'released' | 'dry-run';
			number: number;
			version: string;
			previous: string;
	  }
	| {
			status: 'blocked';
			number: number;
			reason:
				| 'conflict'
				| 'repeated-entries'
				| 'unreleased-entries'
				| 'changed'
				| 'tag-exists'
				| 'not-mergeable'
				| 'workflow-changes';
	  }
	| {
			status: 'skipped';
			number: number;
			reason: 'already-merged';
	  };

/**
 * The manual retry, documented in .github/release/README.md and printed in every warning:
 * releases only PR `number`.
 */
export function retryCommand(number: number, repo = CLIENT_PHP_REPO): string {
	return `gh workflow run ${WORKFLOW} --repo ${repo} -f pr_number=${number} -f dry_run=false`;
}

function settings(ctx: ReleaseContext) {
	return {
		repo: ctx.repo ?? CLIENT_PHP_REPO,
		base: ctx.baseBranch ?? BASE_BRANCH,
		today: ctx.today ?? (() => new Date().toISOString().slice(0, 10)),
	};
}

/** Warns, writes the job summary and returns the "blocked" outcome. Never fails the run. */
function blocked(
	ctx: ReleaseContext,
	number: number,
	reason: Extract<ReleaseOutcome, { status: 'blocked' }>['reason'],
	message: string,
): ReleaseOutcome {
	ctx.reporter.warn(message);
	ctx.reporter.summary(
		`:warning: ${message.split('\n')[0]}\n\nRetry once it is fixed: \`${retryCommand(number, settings(ctx).repo)}\``,
	);

	return { status: 'blocked', number, reason };
}

/** Whether tag `version` exists on origin. Throws when the lookup itself fails. */
async function remoteTagExists(git: Git, version: string): Promise<boolean> {
	// --exit-code: 0 the tag exists, 2 it does not, anything else is a failed lookup
	const remoteTag = await git.tryRun(['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${version}`]);
	if (remoteTag.exitCode !== 0 && remoteTag.exitCode !== 2) {
		throw new ReleaseError(
			`Could not check whether tag ${version} exists on origin (git ls-remote exited ${remoteTag.exitCode}): ` +
				`${remoteTag.stderr || remoteTag.stdout}`,
		);
	}

	return remoteTag.exitCode === 0;
}

/**
 * Tags `version` (annotated, no "v" prefix) on the commit the PR was merged as (the squash
 * commit on master, never the release commit on the PR branch) and pushes only the tag.
 * The PR is already merged when this runs, so a failure says how to tag it by re-running.
 */
async function tagMergeCommit(ctx: ReleaseContext, number: number, version: string, mergeSha: string) {
	const { git, reporter } = ctx;
	const { repo, base } = settings(ctx);
	await git.run(['fetch', '--force', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
	if ((await git.tryRun(['merge-base', '--is-ancestor', mergeSha, `origin/${base}`])).exitCode !== 0) {
		throw new ReleaseError(
			`PR #${number} was merged as ${mergeSha.slice(0, 7)}, but that commit is not on ${base}: tag ${version} was not created.`,
		);
	}
	await git.run(['tag', '--force', '-a', version, '-m', `Release v${version}`, mergeSha]);
	const push = await git.tryRun(['push', 'origin', `refs/tags/${version}`]);
	if (push.exitCode !== 0) {
		// Not left behind locally, where a re-run in the same clone would take it as released
		await git.tryRun(['tag', '--delete', version]);
		const message =
			`PR #${number} was merged into ${base} (${mergeSha.slice(0, 7)}), but pushing tag ${version} failed: ${push.stderr}\n` +
			`Re-run to tag it: ${retryCommand(number, repo)}`;
		reporter.summary(`:x: ${message.split('\n')[0]}\n\nRe-run to tag it: \`${retryCommand(number, repo)}\``);
		throw new ReleaseError(message);
	}
	reporter.info(await git.run(['--no-pager', 'log', '--oneline', '--graph', '-5', version]));
}

/**
 * Re-run for a PR that is already merged (its tag push failed, or it was merged by hand):
 * tags the commit GitHub merged it as (merge_commit_sha: the squash commit, or the merge
 * commit of a PR merged by hand) with the newest CHANGELOG.md version when that is the
 * next version and not tagged yet, otherwise there is nothing to do.
 */
async function tagMergedPullRequest(ctx: ReleaseContext, pr: PullRequest): Promise<ReleaseOutcome> {
	const { repo, base } = settings(ctx);
	const { git, reporter } = ctx;
	const { number, mergeSha, bump } = checkMergedPullRequest(pr, base, ctx.botLogin);
	await git.run(['fetch', '--force', '--tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
	if ((await git.tryRun(['merge-base', '--is-ancestor', mergeSha, `origin/${base}`])).exitCode !== 0) {
		throw new ReleaseError(
			`PR #${number} is merged as ${mergeSha.slice(0, 7)}, but that commit is not on ${base}: nothing was tagged.`,
		);
	}
	// Read through git, not the checkout: the merged CHANGELOG.md is data, never followed as a link
	const changelog = await git.run(['show', `${mergeSha}:${CHANGELOG}`]);
	const top = latestChangelogVersion(changelog);
	const latestTag = latestVersion((await git.run(['tag', '--list'])).split('\n'));
	if (!top || !latestTag) {
		throw new ReleaseError(`PR #${number} is merged, but its CHANGELOG.md or the tags have no X.Y.Z version.`);
	}
	const version = formatVersion(top);
	// The exact tag first: a later tag does not mean this PR's version was tagged
	if (await remoteTagExists(git, version)) {
		reporter.info(`PR #${number} is already merged and ${version} is tagged, nothing to release.`);

		return { status: 'skipped', number, reason: 'already-merged' };
	}
	if (compareVersions(top, latestTag) <= 0) {
		throw new ReleaseError(
			`PR #${number} is merged and its newest CHANGELOG.md version ${version} is not tagged, but the later ` +
				`${formatVersion(latestTag)} is. Tag ${version} on ${mergeSha.slice(0, 7)} by hand if it was released from this PR.`,
		);
	}
	const expected = bumpVersion(latestTag, bump);
	if (!versionsEqual(top, expected)) {
		throw new ReleaseError(
			`PR #${number} is merged and untagged, but its newest CHANGELOG.md version is ${version}, ` +
				`expected ${formatVersion(expected)} (${bump} after ${formatVersion(latestTag)}). Tag it by hand.`,
		);
	}
	const outcome = { number, version, previous: formatVersion(latestTag) };
	reporter.info(`PR #${number} is merged (${mergeSha.slice(0, 7)}) but ${version} is not tagged yet.`);
	if (ctx.dryRun) {
		reporter.summary(`Dry run: would tag ${version} on the merge commit ${mergeSha.slice(0, 7)} of PR #${number}.`);

		return { status: 'dry-run', ...outcome };
	}
	await tagMergeCommit(ctx, number, version, mergeSha);
	reporter.summary(`Released ${version} from PR #${number}: https://github.com/${repo}/releases/tag/${version}`);

	return { status: 'released', ...outcome };
}

/**
 * Releases one client-php PR: merges master into it, adds the CHANGELOG heading, commits
 * "Release vX.Y.Z" and pushes it to the PR branch, squash
 * merges the PR through the API into one "Release vX.Y.Z" commit on master and only then
 * tags X.Y.Z on that squash commit and pushes the tag.
 * Only git and file reads run on the PR's content. A merged PR whose tag is missing is
 * tagged (a re-run after a failed tag push).
 */
export async function releasePullRequest(ctx: ReleaseContext, number: number): Promise<ReleaseOutcome> {
	const { repo, base, today } = settings(ctx);
	const { git, files, reporter } = ctx;

	const pr = await waitForMergeability(ctx.github, repo, number, {
		onWait: (attempt) =>
			reporter.info(`Mergeability of #${number} not computed yet (attempt ${attempt}), waiting...`),
		...ctx.poll,
	});
	if (pr.state !== 'open' && pr.merged) {
		return tagMergedPullRequest(ctx, pr);
	}
	const check = checkPullRequest(pr, base, ctx.botLogin);
	reporter.info(
		`PR #${number} "${pr.title}": bump=${check.bump}, mergeable=${String(pr.mergeable)}, ` +
			`mergeable_state=${pr.mergeable_state ?? 'unknown'}`,
	);
	// The release commit is pushed to the head branch in origin, so it must be this repo's branch
	if (pr.head.repo?.full_name !== repo) {
		throw new ReleaseError(
			`PR #${number} is from ${pr.head.repo?.full_name ?? 'a deleted repository'}, expected a branch of ${repo}.`,
		);
	}
	if (check.action === 'conflict') {
		return blocked(ctx, number, 'conflict', `PR #${number} has merge conflicts with ${base} and was not released.`);
	}

	// The head branch itself, not refs/pull/N/head: the release commit is pushed on top of it
	const prRef = `refs/remotes/origin/pr/${number}`;
	await git.run([
		'fetch',
		'--force',
		'--tags',
		'origin',
		`+refs/heads/${base}:refs/remotes/origin/${base}`,
		`+refs/heads/${check.headRef}:${prRef}`,
	]);
	const head = await git.run(['rev-parse', prRef]);
	if (head !== check.headSha) {
		return blocked(
			ctx,
			number,
			'changed',
			`PR #${number} changed while it was being released (${check.headSha.slice(0, 7)} -> ${head.slice(0, 7)}).`,
		);
	}
	if ((await git.tryRun(['merge-base', '--is-ancestor', head, `origin/${base}`])).exitCode === 0) {
		reporter.info(`PR #${number} is already merged into ${base}, nothing to release.`);

		return { status: 'skipped', number, reason: 'already-merged' };
	}

	const latestTag = latestVersion((await git.run(['tag', '--list'])).split('\n'));
	const branch = `release-pr-${number}`;
	await git.run(['checkout', '--force', '-B', branch, head]);
	if ((await git.tryRun(['merge', '--no-ff', '--no-edit', `origin/${base}`])).exitCode !== 0) {
		await git.tryRun(['merge', '--abort']);

		return blocked(ctx, number, 'conflict', `PR #${number} conflicts with ${base} and was not released.`);
	}
	// A squash merged head is never an ancestor of master: a PR GitHub still lists as open
	// right after its squash merge is recognised by adding nothing to master
	if ((await git.tryRun(['diff', '--quiet', `origin/${base}`, 'HEAD'])).exitCode === 0) {
		reporter.info(`PR #${number} changes nothing on ${base} (already merged), nothing to release.`);

		return { status: 'skipped', number, reason: 'already-merged' };
	}
	// GITHUB_TOKEN can never get the workflows permission: GitHub refuses a push that changes
	// .github/workflows, so a merge of master that brings such changes is never pushed
	const workflows = await git.run(['diff', '--name-only', head, 'HEAD', '--', '.github/workflows']);
	if (workflows) {
		return blocked(
			ctx,
			number,
			'workflow-changes',
			`PR #${number} was not released: its branch ${check.headRef} is behind workflow changes on ${base} ` +
				`(${workflows.split('\n').join(', ')}) and the workflow's GITHUB_TOKEN cannot push workflow changes. ` +
				`Merge ${base} into ${check.headRef} by hand (or update the branch on GitHub), then retry.\n` +
				`Retry: ${retryCommand(number, repo)}`,
		);
	}

	let release: PreparedRelease;
	try {
		release = prepareRelease({
			changelog: await files.read(CHANGELOG),
			latestTag: latestTag ? formatVersion(latestTag) : '',
			bump: check.bump,
			date: today(),
		});
	} catch (error) {
		if (error instanceof ReleaseError && error.kind === 'needs-developer') {
			return blocked(
				ctx,
				number,
				error.problem ?? 'repeated-entries',
				`PR #${number} was not released: ${error.message}`,
			);
		}
		throw error;
	}
	release.messages.forEach((message) => reporter.info(message));

	const version = formatVersion(release.version);
	const previous = formatVersion(release.previous);
	if (await remoteTagExists(git, version)) {
		return blocked(
			ctx,
			number,
			'tag-exists',
			`Tag ${version} already exists on origin, PR #${number} was skipped. Check the tags and CHANGELOG.md.`,
		);
	}

	await files.write(CHANGELOG, release.changelog);
	await git.run(['add', CHANGELOG]);
	if ((await git.tryRun(['diff', '--cached', '--quiet'])).exitCode === 0) {
		reporter.info('The release changes are already committed on the PR branch.');
	} else {
		await git.run(['commit', '--quiet', '-m', `Release v${version}`]);
	}
	const releaseSha = await git.run(['rev-parse', 'HEAD']);
	reporter.info(await git.run(['--no-pager', 'log', '--oneline', '--graph', '-5']));
	reporter.info(await git.run(['--no-pager', 'diff', '--stat', `origin/${base}`, 'HEAD']));

	if (ctx.dryRun) {
		reporter.info(await git.run(['--no-pager', 'diff', `origin/${base}`, 'HEAD', '--', CHANGELOG]));
		reporter.summary(
			`Dry run: would release ${version} from PR #${number} (push ${releaseSha.slice(0, 7)} to its branch ` +
				`${check.headRef}, squash merge the PR into ${base} as "Release v${version}", then tag ${version} on the squash commit).`,
		);

		return { status: 'dry-run', number, version, previous };
	}

	// Only to the PR branch, never to master: a fast-forward of the head checked above.
	// A push made with GITHUB_TOKEN does not start other workflows on the PR.
	const push = await git.tryRun(['push', 'origin', `HEAD:refs/heads/${check.headRef}`]);
	if (push.exitCode !== 0) {
		throw new ReleaseError(
			`Failed to push the release commit to ${check.headRef} (PR #${number}), nothing was merged or tagged: ${push.stderr}\n` +
				`If the PR branch moved, re-run: ${retryCommand(number, repo)}. ` +
				'Otherwise check that the workflow has "contents: write".',
		);
	}

	const pushed = await waitForHead(ctx.github, repo, number, releaseSha, {
		onWait: (attempt) => reporter.info(`Waiting for GitHub to update PR #${number} (attempt ${attempt})...`),
		...ctx.poll,
	});
	if (pushed.mergeable === false || pushed.mergeable_state === 'dirty') {
		return blocked(ctx, number, 'conflict', `PR #${number} has merge conflicts with ${base} and was not released.`);
	}
	let mergeSha: string;
	try {
		// sha: GitHub refuses the merge if anything was pushed after the release commit.
		// Squash: master gets one "Release vX.Y.Z" commit with the same tree a merge commit would have.
		// A merge made with GITHUB_TOKEN does not start other workflows (no push run on master).
		const merge = await ctx.github.mergePull(repo, number, {
			sha: releaseSha,
			method: 'squash',
			title: `Release v${version}`,
			message: `${pr.title} (#${number})\n\nhttps://github.com/${repo}/pull/${number}`,
		});
		if (!merge.merged) {
			return notMerged(ctx, number, check.headRef, merge.message);
		}
		mergeSha = merge.sha;
	} catch (error) {
		if (error instanceof GitHubError && (error.status === 405 || error.status === 409)) {
			return notMerged(ctx, number, check.headRef, error.message);
		}
		throw new ReleaseError(
			`Could not merge PR #${number}, nothing was tagged: ${error instanceof Error ? error.message : String(error)}\n` +
				`Check that the workflow has "pull-requests: write", then re-run: ${retryCommand(number, repo)}`,
		);
	}
	reporter.info(`Squash merged PR #${number} into ${base}: ${mergeSha}`);

	await tagMergeCommit(ctx, number, version, mergeSha);
	reporter.summary(`Released ${version} from PR #${number}: https://github.com/${repo}/releases/tag/${version}`);

	return { status: 'released', number, version, previous };
}

/** GitHub refused the merge (not mergeable, branch rules, head moved): nothing is tagged. */
function notMerged(ctx: ReleaseContext, number: number, headRef: string, reason: string): ReleaseOutcome {
	return blocked(
		ctx,
		number,
		'not-mergeable',
		`PR #${number} could not be merged, nothing was tagged: ${reason}\n` +
			`The release commit is on its branch ${headRef}: once the PR can be merged, retry (it is not committed again).`,
	);
}

/**
 * Releases only PR `prNumber` (the PR that was labeled, or the one given to a manual run).
 * Older queued bot PRs are never released here, they are listed in the job summary with
 * the command that releases each of them: GitHub keeps only one pending run per
 * concurrency group, so a run for an older PR may have been cancelled.
 */
export async function releaseRequestedPullRequest(ctx: ReleaseContext, prNumber: number): Promise<ReleaseOutcome> {
	const { repo, base } = settings(ctx);
	const older = releaseQueue(await ctx.github.listOpenPulls(repo, base), base, ctx.botLogin).filter(
		(queued) => queued < prNumber,
	);
	if (older.length > 0) {
		const list = older.map((n) => `#${n}`).join(', ');
		ctx.reporter.warn(`PR #${prNumber} was requested, older queued release PRs are not released by this run: ${list}`);
		ctx.reporter.summary(
			`:warning: Older queued release PRs not released by this run: ${list}. Release each one, oldest first:\n\n` +
				older.map((n) => `- \`${retryCommand(n, repo)}\``).join('\n'),
		);
	}
	ctx.reporter.info(`Releasing PR #${prNumber}`);

	return releasePullRequest(ctx, prNumber);
}

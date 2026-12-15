import { ReleaseError } from './errors.ts';
import type { GitHubClient, PullRequest } from './github.ts';
import { type Bump, isBump } from './version.ts';

export const LABEL_PREFIX = 'php-version-';

/** Author of the "Build N - version-X" release PRs, opened by api-docs. */
export const BOT_LOGIN = 'pipedrive-github-actions-bot[bot]';

export interface PullRequestCheck {
	number: number;
	headSha: string;
	headRef: string;
	bump: Bump;
	/** release: can be released now. conflict: a developer has to resolve merge conflicts. */
	action: 'release' | 'conflict';
}

function bumpLabels(pr: PullRequest): string[] {
	return pr.labels
		.map((label) => label.name)
		.filter((name) => name.startsWith(LABEL_PREFIX))
		.map((name) => name.slice(LABEL_PREFIX.length));
}

/** The bump of a release PR: its one php-version-* label. Throws a ReleaseError otherwise. */
function bumpOf(pr: PullRequest): Bump {
	const bumps = bumpLabels(pr);
	const unknown = bumps.find((bump) => !isBump(bump));
	if (unknown !== undefined) {
		throw new ReleaseError(`Unknown label ${LABEL_PREFIX}${unknown}`);
	}
	if (bumps.length !== 1) {
		throw new ReleaseError(
			`PR #${pr.number} needs exactly one of the labels ${LABEL_PREFIX}patch|minor|major, found: ` +
				(bumps.length === 0 ? 'none' : bumps.join(', ')),
		);
	}

	return bumps[0] as Bump;
}

/**
 * The author is checked here, and not only when the queue is built, because a PR number
 * given by hand must not release somebody else's PR.
 */
function checkAuthor(pr: PullRequest, botLogin: string): void {
	if (pr.user?.login !== botLogin) {
		throw new ReleaseError(
			`PR #${pr.number} was opened by ${pr.user?.login ?? 'an unknown user'}, not by ${botLogin}. Only bot release PRs are released.`,
		);
	}
}

/**
 * Whether a release PR can be released now: open, to the base branch, opened by the
 * release bot, with exactly one php-version-* label and known mergeability. Throws a
 * ReleaseError otherwise.
 */
export function checkPullRequest(pr: PullRequest, baseBranch: string, botLogin = BOT_LOGIN): PullRequestCheck {
	const { number } = pr;
	if (pr.state !== 'open' || pr.base.ref !== baseBranch) {
		throw new ReleaseError(
			`PR #${number} is ${pr.state} with base ${pr.base.ref}, expected an open PR to ${baseBranch}.`,
		);
	}
	checkAuthor(pr, botLogin);
	const bump = bumpOf(pr);

	let action: PullRequestCheck['action'];
	if (pr.mergeable === false || pr.mergeable_state === 'dirty') {
		action = 'conflict';
	} else if (pr.mergeable === true) {
		// "blocked" only means branch rules apply, it is not a conflict
		action = 'release';
	} else {
		throw new ReleaseError(`Could not determine mergeability of PR #${number}, re-run the workflow later.`);
	}

	return { number, headSha: pr.head.sha, headRef: pr.head.ref, bump, action };
}

/**
 * A release PR that is already merged into the base branch, opened by the release bot,
 * with exactly one php-version-* label: a re-run after its tag push failed. Throws a
 * ReleaseError otherwise.
 */
export function checkMergedPullRequest(
	pr: PullRequest,
	baseBranch: string,
	botLogin = BOT_LOGIN,
): { number: number; mergeSha: string; bump: Bump } {
	const { number } = pr;
	if (!pr.merged || !pr.merge_commit_sha || pr.base.ref !== baseBranch) {
		throw new ReleaseError(
			`PR #${number} is ${pr.state} with base ${pr.base.ref}, expected a PR to ${baseBranch} that is open or merged.`,
		);
	}
	checkAuthor(pr, botLogin);

	return { number, mergeSha: pr.merge_commit_sha, bump: bumpOf(pr) };
}

export interface PollOptions {
	attempts?: number;
	intervalMs?: number;
	sleep?: (ms: number) => Promise<void>;
	onWait?: (attempt: number) => void;
}

/**
 * Reads the PR until `ready` holds, for about two minutes by default (12 attempts, 10 s
 * apart). Returns the last PR read, ready or not.
 */
export async function waitForPull(
	github: GitHubClient,
	repo: string,
	number: number,
	ready: (pr: PullRequest) => boolean,
	{ attempts = 12, intervalMs = 10_000, sleep = defaultSleep, onWait }: PollOptions = {},
): Promise<PullRequest> {
	let pr = await github.getPull(repo, number);
	for (let attempt = 1; attempt < attempts && !ready(pr); attempt++) {
		onWait?.(attempt);
		await sleep(intervalMs);
		pr = await github.getPull(repo, number);
	}

	return pr;
}

const mergeabilityKnown = (pr: PullRequest) => pr.mergeable !== null && pr.mergeable !== undefined;

/**
 * GitHub computes mergeability asynchronously: poll while it is null on an open PR (a
 * closed PR never gets one). Returns the last PR read.
 */
export async function waitForMergeability(
	github: GitHubClient,
	repo: string,
	number: number,
	options: PollOptions = {},
): Promise<PullRequest> {
	return waitForPull(github, repo, number, (pr) => pr.state !== 'open' || mergeabilityKnown(pr), options);
}

/**
 * After a push to the PR branch: polls until GitHub shows `sha` as the PR head and has
 * computed its mergeability again. Returns the last PR read.
 */
export async function waitForHead(
	github: GitHubClient,
	repo: string,
	number: number,
	sha: string,
	options: PollOptions = {},
): Promise<PullRequest> {
	return waitForPull(github, repo, number, (pr) => pr.head.sha === sha && mergeabilityKnown(pr), options);
}

export function isQueuedReleasePr(pr: PullRequest, baseBranch: string, botLogin = BOT_LOGIN): boolean {
	return (
		pr.state === 'open' &&
		pr.base.ref === baseBranch &&
		pr.user?.login === botLogin &&
		pr.labels.some((label) => label.name.startsWith(LABEL_PREFIX))
	);
}

/** Open bot release PRs with a php-version-* label, oldest (lowest number) first. */
export function releaseQueue(prs: readonly PullRequest[], baseBranch: string, botLogin = BOT_LOGIN): number[] {
	return prs
		.filter((pr) => isQueuedReleasePr(pr, baseBranch, botLogin))
		.map((pr) => pr.number)
		.sort((a, b) => a - b);
}

export function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

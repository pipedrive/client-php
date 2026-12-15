import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReleaseError } from '../errors.ts';
import {
	checkMergedPullRequest,
	checkPullRequest,
	releaseQueue,
	waitForHead,
	waitForMergeability,
} from '../pull-request.ts';
import { botPr, FakeGitHub } from './helpers.ts';

describe('checkPullRequest', () => {
	it('releases a conflict-free PR', () => {
		assert.deepEqual(checkPullRequest(botPr(), 'master'), {
			number: 331,
			headSha: 'bf20431',
			headRef: '363',
			bump: 'minor',
			action: 'release',
		});
	});

	for (const [name, overrides] of [
		['not mergeable', { mergeable: false, mergeable_state: 'dirty' }],
		['dirty', { mergeable_state: 'dirty' }],
	] as const) {
		it(`reports a conflict: ${name}`, () => {
			assert.equal(checkPullRequest(botPr(overrides), 'master').action, 'conflict');
		});
	}

	for (const [name, user] of [
		['a developer', { login: 'a-developer' }],
		['a bot with a similar name', { login: 'pipedrive-github-actions-bot' }],
		['no user', null],
	] as const) {
		it(`only releases PRs opened by the release bot: ${name}`, () => {
			assert.throws(
				() => checkPullRequest(botPr({ user }), 'master'),
				(error: unknown) =>
					error instanceof ReleaseError &&
					error.kind === 'failed' &&
					/PR #331 was opened by .*, not by pipedrive-github-actions-bot\[bot\]/.test(error.message),
			);
		});
	}

	it('accepts another bot login when it is given', () => {
		assert.equal(checkPullRequest(botPr({ user: { login: 'test-bot' } }), 'master', 'test-bot').action, 'release');
	});

	it('fails when mergeability is still not computed', () => {
		assert.throws(
			() => checkPullRequest(botPr({ mergeable: null, mergeable_state: 'unknown' }), 'master'),
			/Could not determine mergeability of PR #331/,
		);
	});

	for (const [name, labels, message] of [
		['none', [{ name: 'bug' }], /found: none/],
		['two', [{ name: 'php-version-minor' }, { name: 'php-version-major' }], /found: minor, major/],
		['unknown', [{ name: 'php-version-huge' }], /Unknown label php-version-huge/],
	] as const) {
		it(`needs exactly one php-version label: ${name}`, () => {
			assert.throws(
				() => checkPullRequest(botPr({ labels: [...labels] }), 'master'),
				(error: unknown) => error instanceof ReleaseError && message.test(error.message),
			);
		});
	}

	for (const [name, overrides] of [
		['closed', { state: 'closed' }],
		['other base', { base: { ref: 'next' } }],
	] as const) {
		it(`only releases open PRs to the base branch: ${name}`, () => {
			assert.throws(() => checkPullRequest(botPr(overrides), 'master'), /expected an open PR to master/);
		});
	}
});

describe('waitForMergeability', () => {
	it('polls while mergeable is null', async () => {
		const github = new FakeGitHub();
		github.addPull(botPr(), [null, null, true]);
		const sleeps: number[] = [];

		const pr = await waitForMergeability(github, 'pipedrive/client-php', 331, {
			sleep: async (ms) => void sleeps.push(ms),
		});

		assert.equal(pr.mergeable, true);
		assert.deepEqual(sleeps, [10_000, 10_000]);
	});

	it('gives up after about two minutes and the check then fails', async () => {
		const github = new FakeGitHub();
		github.addPull(botPr({ mergeable: null }));
		const sleeps: number[] = [];

		const pr = await waitForMergeability(github, 'pipedrive/client-php', 331, {
			sleep: async (ms) => void sleeps.push(ms),
		});

		assert.equal(github.getPullCalls, 12);
		assert.equal(
			sleeps.reduce((sum, ms) => sum + ms, 0),
			110_000,
		);
		assert.throws(() => checkPullRequest(pr, 'master'), /Could not determine mergeability/);
	});

	it('does not wait for a closed PR, which never gets a mergeability', async () => {
		const github = new FakeGitHub();
		github.addPull(botPr({ state: 'closed', merged: true, mergeable: null, merge_commit_sha: 'm1' }));

		const pr = await waitForMergeability(github, 'pipedrive/client-php', 331, {
			sleep: async () => assert.fail('slept'),
		});

		assert.equal(pr.merged, true);
		assert.equal(github.getPullCalls, 1);
	});
});

describe('waitForHead', () => {
	it('polls until GitHub shows the pushed head with a computed mergeability', async () => {
		const github = new FakeGitHub();
		github.addPull(botPr(), [null, true, true]);
		const heads = ['bf20431', 'r1', 'r1'];
		github.liveHead = async () => heads.shift()!;

		const pr = await waitForHead(github, 'pipedrive/client-php', 331, 'r1', { sleep: async () => {} });

		assert.equal(pr.head.sha, 'r1');
		assert.equal(pr.mergeable, true);
		assert.equal(github.getPullCalls, 2);
	});
});

describe('checkMergedPullRequest', () => {
	const merged = botPr({ state: 'closed', merged: true, mergeable: null, merge_commit_sha: 'm1' });

	it('returns the merge commit and the bump of a merged bot PR', () => {
		assert.deepEqual(checkMergedPullRequest(merged, 'master'), { number: 331, mergeSha: 'm1', bump: 'minor' });
	});

	it('refuses a merged PR that was not opened by the bot', () => {
		assert.throws(
			() => checkMergedPullRequest({ ...merged, user: { login: 'a-developer' } }, 'master'),
			/PR #331 was opened by a-developer/,
		);
	});

	for (const [name, overrides] of [
		['closed without merging', { merged: false, merge_commit_sha: null }],
		['to another base', { base: { ref: 'next' } }],
	] as const) {
		it(`refuses a PR ${name}`, () => {
			assert.throws(
				() => checkMergedPullRequest({ ...merged, ...overrides }, 'master'),
				/expected a PR to master that is open or merged/,
			);
		});
	}
});

describe('releaseQueue', () => {
	it('takes open bot PRs with a php-version label, oldest first', () => {
		const prs = [
			botPr({ number: 332, labels: [{ name: 'php-version-major' }] }),
			botPr({ number: 340, labels: [] }),
			botPr({ number: 335, user: { login: 'a-developer' } }),
			botPr({ number: 336, base: { ref: 'next' } }),
			botPr({ number: 337, state: 'closed' }),
			botPr({ number: 331 }),
		];

		assert.deepEqual(releaseQueue(prs, 'master'), [331, 332]);
	});
});

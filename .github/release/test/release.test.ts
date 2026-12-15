import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Git } from '../git.ts';
import { GitHubError } from '../github.ts';
import { type ReleaseContext, releaseRequestedPullRequest, retryCommand } from '../release.ts';
import {
	botPr,
	ClientPhpRepos,
	FakeGitHub,
	fixture,
	GENERATED_CONTENT,
	GENERATED_FILE,
	RecordingReporter,
} from './helpers.ts';

const DATE = '2026-11-25';
const heading = (version: string, previous: string) =>
	`## [${version}](https://github.com/pipedrive/client-php/compare/${previous}...${version}) (${DATE})`;
/** The squash merge the release asks GitHub for. */
const squash = (number: number, sha: string, version: string, title: string) => ({
	number,
	sha,
	method: 'squash',
	title: `Release v${version}`,
	message: `${title} (#${number})\n\nhttps://github.com/pipedrive/client-php/pull/${number}`,
});

/**
 * End to end with real git against a local bare "origin" and an in-memory GitHub whose
 * merge API merges in that origin. #331 (minor) and #332 (major) mirror the real
 * client-php PRs: both were generated from the same master, so they carry the same
 * CHANGELOG notes and #332 contains #331's changes.
 */
describe('releaseRequestedPullRequest', () => {
	let repos: ClientPhpRepos;
	let github: FakeGitHub;
	let reporter: RecordingReporter;

	const context = (overrides: Partial<ReleaseContext> = {}): ReleaseContext => ({
		github,
		git: repos.work,
		files: repos.workFiles(),
		reporter,
		dryRun: false,
		today: () => DATE,
		poll: { sleep: async () => {} },
		...overrides,
	});
	/** The outcome of releasing PR `number`, in a list to compare with deepEqual. */
	const releasePr = async (ctx: ReleaseContext, number: number) => [await releaseRequestedPullRequest(ctx, number)];

	async function addPr(
		number: number,
		bump: string,
		files: Record<string, string>,
		mergeable?: Array<boolean | null>,
	) {
		const sha = await repos.createPr(number, files);
		github.addPull(
			botPr({
				number,
				title: `Build ${number + 32} - version-${bump}`,
				head: { sha, ref: String(number + 32), repo: { full_name: 'pipedrive/client-php' } },
				labels: [{ name: `php-version-${bump}` }],
			}),
			mergeable,
		);

		return sha;
	}
	const pr331 = async () =>
		addPr(331, 'minor', { 'CHANGELOG.md': await fixture('CHANGELOG.pr331.md'), 'docs/a.md': 'A\n' });
	const pr332 = async () =>
		addPr(332, 'major', {
			'CHANGELOG.md': await fixture('CHANGELOG.pr331.md'),
			'docs/a.md': 'A\n',
			'docs/b.md': 'B\n',
		});

	beforeEach(async () => {
		repos = await ClientPhpRepos.create();
		github = new FakeGitHub();
		// GitHub shows the branch head, also after the release pushed to it
		github.liveHead = async (pr) => {
			const branch = await repos.origin.tryRun(['rev-parse', `refs/heads/${pr.head.ref}`]);

			return branch.exitCode === 0 ? branch.stdout : pr.head.sha;
		};
		github.merger = (pr, merge) => repos.squashBranch(pr.head.ref, merge);
		reporter = new RecordingReporter();
	});
	afterEach(async () => {
		await repos.remove();
	});

	const isAncestor = async (commit: string, of: string) =>
		(await repos.origin.tryRun(['merge-base', '--is-ancestor', commit, of])).exitCode === 0;
	const parents = async (commit: string) =>
		(await repos.origin.run(['rev-list', '--parents', '-n', '1', commit])).split(' ').slice(1);
	const tree = (commit: string) => repos.origin.run(['rev-parse', `${commit}^{tree}`]);

	/** A git that fails `git push` of tags, as a rejected tag push would. */
	const failingTagPush = (): Git => ({
		run: (args) => repos.work.run(args),
		tryRun: async (args) =>
			args[0] === 'push' && args.some((arg) => arg.startsWith('refs/tags/'))
				? { exitCode: 1, stdout: '', stderr: 'remote: Permission to tag denied' }
				: repos.work.tryRun(args),
	});

	it('releases a PR, then blocks the next one that repeats its CHANGELOG entries', async () => {
		const sha332 = await pr332();
		const sha331 = await pr331();

		const outcomes = [...(await releasePr(context(), 331)), ...(await releasePr(context(), 332))];

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
			{ status: 'blocked', number: 332, reason: 'repeated-entries' },
		]);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
		const changelog = await fixture('CHANGELOG.pr331.md');
		assert.equal(
			await repos.originFile('CHANGELOG.md'),
			changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${heading('19.3.0', '19.2.1')}\n`).trim(),
		);
		// The release commit "Release v19.3.0" on the PR head was pushed to the PR branch (not
		// master), the PR squash merged through the API with that sha, and the tag is on the
		// squash commit: one "Release v19.3.0" commit on master with the release commit's tree
		const release = await repos.originBranch('363');
		assert.equal(await repos.origin.run(['log', '-1', '--format=%s', release]), 'Release v19.3.0');
		assert.equal(await repos.origin.run(['rev-parse', `${release}^1`]), sha331);
		assert.deepEqual(github.merges, [squash(331, release, '19.3.0', 'Build 363 - version-minor')]);
		const master = await repos.origin.run(['rev-parse', 'master']);
		assert.equal(
			await repos.origin.run(['log', '-1', '--format=%B', 'master']),
			'Release v19.3.0\n\nBuild 363 - version-minor (#331)\n\nhttps://github.com/pipedrive/client-php/pull/331',
		);
		assert.deepEqual(await parents(master), [await repos.origin.run(['rev-parse', '19.2.1^{commit}'])]);
		assert.equal(await tree(master), await tree(release));
		assert.equal(await isAncestor(release, master), false);
		assert.equal(github.pulls.get(331)!.merge_commit_sha, master);
		assert.equal(await repos.origin.run(['rev-parse', '19.3.0^{commit}']), master);
		assert.equal(await repos.origin.run(['cat-file', '-t', '19.3.0']), 'tag');
		assert.equal(github.pulls.get(331)!.merged, true);
		assert.ok(
			reporter.warnings.some(
				(warning) => warning.includes('PR #332 was not released') && warning.includes('repeats entries'),
			),
		);
		assert.ok(reporter.summaries.some((line) => line.includes(retryCommand(332))));
		assert.notEqual(await repos.origin.run(['rev-parse', 'master']), sha332);
	});

	it('releases only the given PR and leaves older queued PRs untouched', async () => {
		const sha331 = await pr331();
		await pr332();

		const outcomes = await releasePr(context(), 332);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 332, version: '20.0.0', previous: '19.2.1' },
		]);
		// #331 is older and queued: named in a warning, not merged, not tagged, branch untouched
		assert.ok(
			reporter.warnings.some((warning) =>
				warning.includes('PR #332 was requested, older queued release PRs are not released by this run: #331'),
			),
		);
		assert.ok(
			reporter.summaries.some(
				(line) =>
					line.includes('Older queued release PRs not released by this run: #331') &&
					line.includes(retryCommand(331)),
			),
		);
		assert.deepEqual(
			github.merges.map((merge) => merge.number),
			[332],
		);
		assert.equal(github.pulls.get(331)!.state, 'open');
		assert.equal(await repos.originBranch('363'), sha331);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '20.0.0']);
	});

	it('releases only the given PR and does not continue into newer queued PRs', async () => {
		await pr331();
		const sha332 = await pr332();

		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
		]);
		assert.deepEqual(
			github.merges.map((merge) => merge.number),
			[331],
		);
		assert.equal(github.pulls.get(332)!.state, 'open');
		assert.equal(await repos.originBranch('364'), sha332);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
		assert.deepEqual(reporter.warnings, []);
		assert.ok(![...reporter.infos, ...reporter.summaries].some((line) => line.includes('#332')));
	});

	it('is safe to re-run: an already released PR is skipped', async () => {
		await pr331();
		const open = github.pulls.get(331)!;
		await releasePr(context({ git: repos.work }), 331);
		const master = await repos.origin.run(['rev-parse', 'master']);

		// Merged and tagged
		assert.deepEqual(await releasePr(context(), 331), [
			{ status: 'skipped', number: 331, reason: 'already-merged' },
		]);
		// GitHub may still list #331 as open for a moment: its squash merged head is not an
		// ancestor of master, but merging master into it changes nothing
		const release = await repos.originBranch('363');
		github.pulls.set(331, open);
		assert.deepEqual(await releasePr(context(), 331), [
			{ status: 'skipped', number: 331, reason: 'already-merged' },
		]);
		assert.ok(reporter.infos.includes('PR #331 changes nothing on master (already merged), nothing to release.'));

		assert.equal(github.merges.length, 1);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.equal(await repos.originBranch('363'), release);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
	});

	it('releases the next PR on top of a squash released one', async () => {
		await pr331();
		await releasePr(context(), 331);
		const released = await repos.origin.run(['rev-parse', 'master']);
		// Generated after 19.3.0 was released, from the squash commit
		const changelog = (await repos.originFile('CHANGELOG.md')).replace(
			'## [Unreleased]\n',
			'## [Unreleased]\n### Fixed\n- Fixed a later thing\n',
		);
		await addPr(333, 'patch', { 'CHANGELOG.md': `${changelog}\n`, 'docs/c.md': 'C\n' });

		const outcomes = await releasePr(context(), 333);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 333, version: '19.3.1', previous: '19.3.0' },
		]);
		const master = await repos.origin.run(['rev-parse', 'master']);
		assert.deepEqual(await parents(master), [released]);
		assert.equal(await repos.origin.run(['log', '-1', '--format=%s', master]), 'Release v19.3.1');
		assert.equal(await repos.origin.run(['rev-parse', '19.3.1^{commit}']), master);
		assert.match(
			await repos.originFile('CHANGELOG.md'),
			/## \[Unreleased\]\n\n## \[19\.3\.1\][^\n]*\n### Fixed\n- Fixed a later thing\n\n## \[19\.3\.0\]/,
		);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0', '19.3.1']);
	});

	it('refuses a PR from another repository and pushes nothing', async () => {
		const sha = await pr331();
		github.pulls.get(331)!.head.repo = { full_name: 'someone/client-php' };

		await assert.rejects(
			releasePr(context(), 331),
			/PR #331 is from someone\/client-php, expected a branch of pipedrive\/client-php/,
		);

		assert.equal(await repos.originBranch('363'), sha);
		assert.deepEqual(github.merges, []);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	it('refuses a PR number that was not opened by the bot and pushes nothing', async () => {
		const sha = await repos.createPr(335, { 'CHANGELOG.md': await fixture('CHANGELOG.pr331.md') });
		github.addPull(
			botPr({
				number: 335,
				user: { login: 'a-developer' },
				head: { sha, ref: 'feature' },
				labels: [{ name: 'php-version-minor' }],
			}),
		);
		const master = await repos.origin.run(['rev-parse', 'master']);

		await assert.rejects(
			releasePr(context(), 335),
			/PR #335 was opened by a-developer, not by pipedrive-github-actions-bot\[bot\]/,
		);

		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	it('releases a patch after polling mergeability', async () => {
		await addPr(340, 'patch', { 'CHANGELOG.md': await fixture('CHANGELOG.pr331.md') }, [null, null, true]);

		const outcomes = await releasePr(context(), 340);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 340, version: '19.2.2', previous: '19.2.1' },
		]);
		// 3 reads until mergeable, 1 after the push to the PR branch
		assert.equal(github.getPullCalls, 4);
		assert.ok(
			(await repos.originFile('CHANGELOG.md')).includes(
				`## [Unreleased]\n\n${heading('19.2.2', '19.2.1')}\n### Added`,
			),
		);
	});

	it('releases a major with only the CHANGELOG heading: the user agent is left as generated', async () => {
		const head = await pr332();

		const outcomes = await releasePr(context(), 332);

		assert.deepEqual(outcomes, [{ status: 'released', number: 332, version: '20.0.0', previous: '19.2.1' }]);
		const release = await repos.originBranch('364');
		assert.equal(
			await repos.origin.run(['diff', '--name-only', head, release]),
			'CHANGELOG.md',
		);
		assert.equal(await repos.originFile(GENERATED_FILE), GENERATED_CONTENT.trim());
		assert.deepEqual(await repos.originTags(), ['19.2.1', '20.0.0']);
	});

	it('dry run: releases nothing, pushes nothing, merges nothing and tags nothing', async () => {
		await pr331();
		const sha332 = await pr332();
		const master = await repos.origin.run(['rev-parse', 'master']);

		const outcomes = await releasePr(context({ dryRun: true }), 332);

		assert.deepEqual(outcomes, [
			{ status: 'dry-run', number: 332, version: '20.0.0', previous: '19.2.1' },
		]);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.equal(await repos.originBranch('364'), sha332);
		assert.deepEqual(github.merges, []);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
		assert.ok(
			reporter.warnings.some((warning) =>
				warning.includes('older queued release PRs are not released by this run: #331'),
			),
		);
		assert.ok(reporter.summaries.some((line) => line.startsWith('Dry run: would release 20.0.0 from PR #332')));
	});

	it('warns and stops without failing when GitHub reports a conflict', async () => {
		await pr331();
		github.pulls.get(331)!.mergeable = false;
		github.pulls.get(331)!.mergeable_state = 'dirty';

		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'conflict' }]);
		assert.ok(
			reporter.summaries.some(
				(line) => line.includes('PR #331 has merge conflicts') && line.includes(retryCommand(331)),
			),
		);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	it('warns and stops without failing when merging master conflicts', async () => {
		const head = await addPr(331, 'minor', {
			'CHANGELOG.md': await fixture('CHANGELOG.pr331.md'),
			[GENERATED_FILE]: GENERATED_CONTENT.replace('by default', 'by default in 331'),
		});
		const master = await repos.pushToMaster({
			[GENERATED_FILE]: GENERATED_CONTENT.replace('by default', 'by default on master'),
		});

		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'conflict' }]);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.equal(await repos.originBranch('363'), head);
		assert.deepEqual(github.merges, []);
		assert.ok(
			reporter.summaries.some(
				(line) => line.includes('PR #331 conflicts with master') && line.includes(retryCommand(331)),
			),
		);
	});

	it('stops before the push when merging master brings workflow changes', async () => {
		const head = await pr331();
		const master = await repos.pushToMaster({ '.github/workflows/x.yml': 'on: push\n' }, 'Change a workflow');
		let pushed = false;
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) => {
				pushed ||= args[0] === 'push';

				return repos.work.tryRun(args);
			},
		};

		const outcomes = await releasePr(context({ git }), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'workflow-changes' }]);
		assert.equal(pushed, false);
		assert.equal(await repos.originBranch('363'), head);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(github.merges, []);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
		assert.ok(
			reporter.warnings.some(
				(warning) =>
					warning.startsWith(
						'PR #331 was not released: its branch 363 is behind workflow changes on master',
					) &&
					warning.includes('.github/workflows/x.yml') &&
					warning.includes('cannot push workflow changes') &&
					warning.includes(retryCommand(331)),
			),
		);
		assert.ok(
			reporter.summaries.some(
				(line) => line.includes('Merge master into 363 by hand') && line.includes(retryCommand(331)),
			),
		);
	});

	it('releases when only the PR changes a workflow and master moved without workflow changes', async () => {
		await addPr(331, 'minor', {
			'CHANGELOG.md': await fixture('CHANGELOG.pr331.md'),
			'.github/workflows/y.yml': 'on: push\n',
		});
		await repos.pushToMaster({ 'docs/other.md': 'x\n' });
		let pushed = false;
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) => {
				pushed ||= args[0] === 'push';

				return repos.work.tryRun(args);
			},
		};

		const outcomes = await releasePr(context({ git }), 331);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
		]);
		assert.equal(pushed, true);
		assert.equal(await repos.originFile('.github/workflows/y.yml'), 'on: push');
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
	});

	it('skips the PR when the tag already exists on origin', async () => {
		await pr331();
		const master = await repos.origin.run(['rev-parse', 'master']);
		// Someone pushes 19.3.0 after this run fetched the tags
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) => {
				if (args[0] === 'ls-remote') {
					await repos.origin.run(['tag', '19.3.0', 'master']);
				}

				return repos.work.tryRun(args);
			},
		};

		const outcomes = await releasePr(context({ git }), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'tag-exists' }]);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(github.merges, []);
		assert.ok(reporter.warnings.some((warning) => warning.startsWith('Tag 19.3.0 already exists on origin')));
	});

	it('fails when the CHANGELOG does not match the latest tag', async () => {
		await pr331();
		await repos.origin.run(['tag', '19.2.5', 'master']);

		await assert.rejects(
			releasePr(context(), 331),
			/Newest CHANGELOG.md version \(19.2.1\) does not match the latest tag \(19.2.5\)/,
		);
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.2.5']);
	});

	it('stops when the PR changed after it was read', async () => {
		await pr331();
		github.liveHead = undefined;
		github.pulls.get(331)!.head.sha = 'f'.repeat(40);

		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'changed' }]);
	});

	it('squash merges through GitHub and tags the squash commit when master moved after the release commit', async () => {
		await pr331();
		let moved = '';
		// Another merge lands on master between the fetch and the push to the PR branch
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) => {
				if (args[0] === 'push' && !moved) {
					moved = await repos.pushToMaster({ 'docs/other.md': 'Other\n' }, 'Someone else merged');
				}

				return repos.work.tryRun(args);
			},
		};

		const outcomes = await releasePr(context({ git }), 331);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
		]);
		// One squash commit on top of the moved master, with both its change and the release
		const master = await repos.origin.run(['rev-parse', 'master']);
		assert.deepEqual(await parents(master), [moved]);
		assert.equal(await repos.origin.run(['log', '-1', '--format=%s', 'master']), 'Release v19.3.0');
		assert.equal(await repos.originFile('docs/other.md'), 'Other');
		assert.equal(await repos.originFile('docs/a.md'), 'A');
		assert.equal(await repos.originFile('CHANGELOG.md'), await repos.originFile('CHANGELOG.md', '363'));
		assert.equal(await repos.origin.run(['rev-parse', '19.3.0^{commit}']), master);
		assert.equal(await isAncestor(await repos.originBranch('363'), master), false);
	});

	it('fails without merging or tagging when the PR branch moved before the push', async () => {
		await pr331();
		let moved = '';
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) => {
				if (args[0] === 'push') {
					// Someone pushes to the PR branch between the fetch and the push
					moved = await repos.createPr(331, { 'docs/late.md': 'Late\n' }, 'pr-331');
				}

				return repos.work.tryRun(args);
			},
		};
		const master = await repos.origin.run(['rev-parse', 'master']);

		await assert.rejects(releasePr(context({ git }), 331), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /Failed to push the release commit to 363 \(PR #331\), nothing was merged/);
			assert.ok(error.message.includes(retryCommand(331)));

			return true;
		});
		assert.equal(await repos.originBranch('363'), moved);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(github.merges, []);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	for (const status of [405, 409]) {
		it(`tags nothing when GitHub refuses the merge (${status}), and a retry merges without a second commit`, async () => {
			await pr331();
			const master = await repos.origin.run(['rev-parse', 'master']);
			github.mergeError = new GitHubError(
				`PUT repos/pipedrive/client-php/pulls/331/merge failed: ${status} {}`,
				status,
			);

			const outcomes = await releasePr(context(), 331);

			assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'not-mergeable' }]);
			const release = await repos.originBranch('363');
			assert.equal(await repos.origin.run(['log', '-1', '--format=%s', release]), 'Release v19.3.0');
			assert.deepEqual(github.merges, [squash(331, release, '19.3.0', 'Build 363 - version-minor')]);
			assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
			assert.deepEqual(await repos.originTags(), ['19.2.1']);
			assert.ok(
				reporter.summaries.some(
					(line) =>
						line.includes('PR #331 could not be merged, nothing was tagged') &&
						line.includes(retryCommand(331)),
				),
			);

			github.mergeError = undefined;
			const retried = await releasePr(context(), 331);

			assert.deepEqual(retried, [
				{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
			]);
			assert.ok(reporter.infos.includes('The release changes are already committed on the PR branch.'));
			assert.equal(await repos.originBranch('363'), release);
			assert.equal(github.merges.length, 2);
			assert.equal(github.merges[1].sha, release);
			assert.deepEqual(await parents('master'), [master]);
			assert.equal(await tree('master'), await tree(release));
			assert.equal(
				await repos.origin.run(['rev-parse', '19.3.0^{commit}']),
				await repos.origin.run(['rev-parse', 'master']),
			);
			assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
		});
	}

	it('fails without tagging when the merge is refused for permissions', async () => {
		await pr331();
		github.mergeError = new GitHubError('PUT merge failed: 403 Resource not accessible by integration', 403);

		await assert.rejects(
			releasePr(context(), 331),
			/Could not merge PR #331, nothing was tagged: .*403[\s\S]*pull-requests: write/,
		);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	it('reports a failed tag push after the squash merge, and a re-run only tags the squash commit', async () => {
		await pr331();

		await assert.rejects(releasePr(context({ git: failingTagPush() }), 331), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /PR #331 was merged into master \(\w{7}\), but pushing tag 19\.3\.0 failed/);
			assert.ok(error.message.includes(`Re-run to tag it: ${retryCommand(331)}`));

			return true;
		});
		const master = await repos.origin.run(['rev-parse', 'master']);
		assert.equal(await repos.origin.run(['log', '-1', '--format=%s', master]), 'Release v19.3.0');
		assert.equal(github.pulls.get(331)!.merge_commit_sha, master);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
		assert.ok(reporter.summaries.some((line) => line.startsWith(':x: PR #331 was merged')));

		// The PR is merged: a re-run with its number only tags it
		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 331, version: '19.3.0', previous: '19.2.1' },
		]);
		assert.equal(github.merges.length, 1);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		// On the squash commit (merge_commit_sha), not on the release commit left on the PR branch
		assert.equal(await repos.origin.run(['rev-parse', '19.3.0^{commit}']), master);
		assert.notEqual(master, await repos.originBranch('363'));
		assert.equal(await repos.origin.run(['cat-file', '-t', '19.3.0']), 'tag');
	});

	it('dry run of a merged, untagged PR: would only tag it', async () => {
		await pr331();
		await assert.rejects(releasePr(context({ git: failingTagPush() }), 331));

		const outcomes = await releasePr(context({ dryRun: true }), 331);

		assert.equal(outcomes[0].status, 'dry-run');
		assert.ok(reporter.summaries.some((line) => line.startsWith('Dry run: would tag 19.3.0 on the merge commit')));
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	describe('re-run of a merged, untagged PR', () => {
		/** #331 (or #332) squash merged, its tag push failed. */
		async function mergedUntagged(pr: () => Promise<string>, number = 331) {
			await pr();
			await assert.rejects(releasePr(context({ git: failingTagPush() }), number));
			assert.deepEqual(await repos.originTags(), ['19.2.1']);
		}

		it('refuses to tag when the CHANGELOG version is not the label bump of the latest tag', async () => {
			await mergedUntagged(pr331);
			github.pulls.get(331)!.labels = [{ name: 'php-version-patch' }];

			await assert.rejects(
				releasePr(context(), 331),
				/newest CHANGELOG\.md version is 19\.3\.0, expected 19\.2\.2 \(patch after 19\.2\.1\)\. Tag it by hand\./,
			);
			assert.deepEqual(await repos.originTags(), ['19.2.1']);
		});

		it('refuses to tag a merge commit that is not on master', async () => {
			await mergedUntagged(pr331);
			// The release commit on the PR branch: not on master after a squash merge
			const release = await repos.originBranch('363');
			github.pulls.get(331)!.merge_commit_sha = release;

			await assert.rejects(
				releasePr(context(), 331),
				new RegExp(
					`PR #331 is merged as ${release.slice(0, 7)}, but that commit is not on master: nothing was tagged`,
				),
			);
			assert.deepEqual(await repos.originTags(), ['19.2.1']);
		});

		it('fails instead of skipping when a later tag exists but its own version is untagged', async () => {
			await mergedUntagged(pr331);
			await repos.origin.run(['tag', '19.4.0', 'master']);

			await assert.rejects(
				releasePr(context(), 331),
				/newest CHANGELOG\.md version 19\.3\.0 is not tagged, but the later 19\.4\.0 is\. Tag 19\.3\.0 on \w{7} by hand/,
			);
			assert.deepEqual(await repos.originTags(), ['19.2.1', '19.4.0']);
		});

		it('tags a major', async () => {
			await mergedUntagged(pr332, 332);

			assert.deepEqual(await releasePr(context(), 332), [
				{ status: 'released', number: 332, version: '20.0.0', previous: '19.2.1' },
			]);
			assert.equal(
				await repos.origin.run(['rev-parse', '20.0.0^{commit}']),
				await repos.origin.run(['rev-parse', 'master']),
			);
		});
	});

	it('tags nothing when GitHub reports a conflict after the release commit was pushed', async () => {
		// Mergeable when read first, conflicting once the release commit is the head
		await addPr(331, 'minor', { 'CHANGELOG.md': await fixture('CHANGELOG.pr331.md') }, [true, false]);
		const master = await repos.origin.run(['rev-parse', 'master']);

		const outcomes = await releasePr(context(), 331);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 331, reason: 'conflict' }]);
		assert.deepEqual(github.merges, []);
		assert.equal(
			await repos.origin.run(['log', '-1', '--format=%s', await repos.originBranch('363')]),
			'Release v19.3.0',
		);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});

	it('fails when the remote tag lookup fails, instead of treating the tag as absent', async () => {
		await pr331();
		const master = await repos.origin.run(['rev-parse', 'master']);
		const git: Git = {
			run: (args) => repos.work.run(args),
			tryRun: async (args) =>
				args[0] === 'ls-remote'
					? { exitCode: 128, stdout: '', stderr: 'fatal: Authentication failed' }
					: repos.work.tryRun(args),
		};

		await assert.rejects(
			releasePr(context({ git, dryRun: true }), 331),
			/Could not check whether tag 19\.3\.0 exists on origin \(git ls-remote exited 128\): fatal: Authentication failed/,
		);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.ok(!reporter.summaries.some((line) => line.startsWith('Dry run: would release')));
	});

	it('releases a PR whose CHANGELOG already has the release heading, without another commit', async () => {
		const changelog = (await fixture('CHANGELOG.pr331.md')).replace(
			'## [Unreleased]\n',
			`## [Unreleased]\n\n${heading('19.3.0', '19.2.1')}\n`,
		);
		const sha = await addPr(341, 'minor', { 'CHANGELOG.md': changelog });

		const outcomes = await releasePr(context(), 341);

		assert.deepEqual(outcomes, [
			{ status: 'released', number: 341, version: '19.3.0', previous: '19.2.1' },
		]);
		assert.ok(reporter.infos.includes('The release changes are already committed on the PR branch.'));
		// The squash is of the PR head itself: no "Release v19.3.0" commit was added to the branch
		assert.equal(await repos.originBranch('373'), sha);
		assert.deepEqual(github.merges, [squash(341, sha, '19.3.0', 'Build 373 - version-minor')]);
		assert.equal(await tree('master'), await tree(sha));
		assert.equal(await repos.origin.run(['log', '-1', '--format=%s', 'master']), 'Release v19.3.0');
		assert.equal(await repos.originFile('CHANGELOG.md'), changelog.trim());
		assert.deepEqual(await repos.originTags(), ['19.2.1', '19.3.0']);
	});

	it('warns and stops without failing when Unreleased has entries above an existing release heading', async () => {
		const changelog = (await fixture('CHANGELOG.pr331.md')).replace(
			'## [Unreleased]\n',
			`## [Unreleased]\n- Added a late entry\n\n${heading('19.3.0', '19.2.1')}\n`,
		);
		await addPr(342, 'minor', { 'CHANGELOG.md': changelog });
		const master = await repos.origin.run(['rev-parse', 'master']);

		const outcomes = await releasePr(context(), 342);

		assert.deepEqual(outcomes, [{ status: 'blocked', number: 342, reason: 'unreleased-entries' }]);
		assert.equal(await repos.origin.run(['rev-parse', 'master']), master);
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
		assert.ok(reporter.summaries.some((line) => line.includes(retryCommand(342))));
	});

	it('names the retry command of the workflow in client-php', () => {
		assert.equal(
			retryCommand(331),
			'gh workflow run release-bot-pr.yml --repo pipedrive/client-php -f pr_number=331 -f dry_run=false',
		);
		assert.equal(
			retryCommand(7, 'someone/client-php'),
			'gh workflow run release-bot-pr.yml --repo someone/client-php -f pr_number=7 -f dry_run=false',
		);
	});

	it('refuses a PR that turns CHANGELOG.md into a symlink, and writes nothing outside the clone', async () => {
		const outside = join(repos.root, 'outside.md');
		await writeFile(outside, await fixture('CHANGELOG.pr331.md'));
		await repos.createPr(343, {}, 'master', { 'CHANGELOG.md': outside });
		github.addPull(
			botPr({
				number: 343,
				head: {
					sha: await repos.seed.run(['rev-parse', 'HEAD']),
					ref: '375',
					repo: { full_name: 'pipedrive/client-php' },
				},
			}),
		);

		await assert.rejects(releasePr(context(), 343), /Refusing CHANGELOG\.md: it is a symlink/);
		assert.equal(await readFile(outside, 'utf8'), await fixture('CHANGELOG.pr331.md'));
		assert.deepEqual(await repos.originTags(), ['19.2.1']);
	});
});

/**
 * Releases one client-php bot PR ("Build N - version-X"). Run by
 * .github/workflows/release-bot-pr.yml from a checkout of master; safe to run locally from
 * a full clone of client-php, it is a dry run by default.
 *
 *   node .github/release/cli.ts --pr <number> [--dry-run <true|false>] [--workdir <dir>]
 *
 *   --pr        the PR to release (required)
 *   --dry-run   do everything except push, merge and tag on origin (default: true)
 *   --workdir   where to put the git worktree the release works in (default: a new temporary directory)
 *
 * Environment: GH_TOKEN (the workflow's GITHUB_TOKEN, required unless dry run),
 * GITHUB_REPOSITORY (default pipedrive/client-php), GITHUB_STEP_SUMMARY (set by GitHub Actions).
 *
 * Exit codes: 0 done, also when the PR is blocked (conflict, repeated CHANGELOG entries,
 * workflow changes, not mergeable): a warning and the job summary say so; 1 the release failed.
 */

import { appendFileSync, realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ReleaseError } from './errors.ts';
import { createCheckoutFiles } from './files.ts';
import { createGit } from './git.ts';
import { createGitHubClient } from './github.ts';
import { waitForPackagist } from './packagist.ts';
import { CLIENT_PHP_REPO, type Reporter, releaseRequestedPullRequest } from './release.ts';

export interface Options {
	prNumber: number;
	dryRun: boolean;
	workdir?: string;
}

export function parseOptions(argv: string[]): Options {
	const { values } = parseArgs({
		args: argv,
		options: {
			'pr': { type: 'string' },
			'dry-run': { type: 'string', default: 'true' },
			'workdir': { type: 'string' },
		},
	});
	const pr = (values.pr ?? '').trim();
	if (!/^\d+$/.test(pr)) {
		throw new ReleaseError(`--pr must be a PR number, got '${pr}'`);
	}
	const dryRun = String(values['dry-run']).trim().toLowerCase();
	if (dryRun !== 'true' && dryRun !== 'false') {
		throw new ReleaseError(`--dry-run must be true or false, got '${dryRun}'`);
	}

	return { prNumber: Number(pr), dryRun: dryRun === 'true', workdir: values.workdir };
}

const escape = (message: string) => message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

const actionsReporter: Reporter = {
	info: (message) => console.log(message),
	warn: (message) => console.log(`::warning::${escape(message)}`),
	summary: (line) => {
		console.log(line);
		if (process.env.GITHUB_STEP_SUMMARY) {
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
		}
	},
};

/** The author of GITHUB_TOKEN commits and tags. */
const IDENTITY = { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' };

async function main(): Promise<void> {
	const options = parseOptions(process.argv.slice(2));
	const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || undefined;
	if (!options.dryRun && !token) {
		throw new ReleaseError('GH_TOKEN is required unless --dry-run true');
	}
	const repo = process.env.GITHUB_REPOSITORY || CLIENT_PHP_REPO;
	actionsReporter.info(`${repo} release of PR #${options.prNumber}${options.dryRun ? ' (dry run: nothing is pushed, merged or tagged)' : ''}`);

	// The script runs from the checkout of master. The PR branch is checked out in a separate
	// worktree, as data only: its hooks are disabled and none of its code runs.
	const checkout = createGit({ cwd: process.cwd(), token });
	const root = await checkout.run(['rev-parse', '--show-toplevel']);
	const workdir = options.workdir ?? (await mkdtemp(join(tmpdir(), 'client-php-release-')));
	const dir = join(workdir, 'worktree');
	await checkout.run(['worktree', 'add', '--quiet', '--detach', dir, 'HEAD']);
	try {
		await release(options, token, repo, dir);
	} finally {
		await checkout.tryRun(['-C', root, 'worktree', 'remove', '--force', dir]);
		await checkout.tryRun(['-C', root, 'branch', '-D', `release-pr-${options.prNumber}`]);
		if (!options.workdir) {
			await rm(workdir, { recursive: true, force: true });
		}
	}
}

async function release(options: Options, token: string | undefined, repo: string, dir: string): Promise<void> {
	const reporter = actionsReporter;
	const outcome = await releaseRequestedPullRequest(
		{
			github: createGitHubClient(token),
			git: createGit({ cwd: dir, token, identity: IDENTITY }),
			reporter,
			dryRun: options.dryRun,
			repo,
			// The PR branch is untrusted: symlinks and paths outside the worktree are refused
			files: createCheckoutFiles(dir),
		},
		options.prNumber,
	);

	if (outcome.status !== 'released') {
		return;
	}
	const { version } = outcome;
	const missing = await waitForPackagist([version], {
		onWait: (_versions, attempt) =>
			reporter.info(`${version} is not on Packagist yet (attempt ${attempt}/20), waiting 30s...`),
	});
	if (missing.length === 0) {
		reporter.summary(`${version} is on Packagist: https://packagist.org/packages/pipedrive/pipedrive#${version}`);
	} else {
		reporter.warn(
			`${version} is not on Packagist after 10 minutes. Check https://packagist.org/packages/pipedrive/pipedrive and its GitHub hook.`,
		);
	}
}

/** True when this file is the script being run, not imported (by the tests). */
function isMain(): boolean {
	try {
		return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (isMain()) {
	main().catch((error: unknown) => {
		console.log(`::error::${escape(error instanceof Error ? error.message : String(error))}`);
		process.exit(1);
	});
}

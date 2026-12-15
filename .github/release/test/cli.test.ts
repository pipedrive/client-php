import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { parseOptions } from '../cli.ts';
import { REPO_ROOT } from './helpers.ts';

// Importing the CLI must not start a release: main() only runs when cli.ts is the script
describe('parseOptions', () => {
	it('is a dry run by default', () => {
		assert.deepEqual(parseOptions(['--pr', '331']), { prNumber: 331, dryRun: true, workdir: undefined });
	});

	it('parses a PR number, a real run and a workdir', () => {
		assert.deepEqual(parseOptions(['--pr', '12', '--dry-run', 'false', '--workdir', '/tmp/x']), {
			prNumber: 12,
			dryRun: false,
			workdir: '/tmp/x',
		});
		assert.equal(parseOptions(['--pr', '12', '--dry-run', ' FALSE ']).dryRun, false);
	});

	for (const [args, message] of [
		[[], /--pr must be a PR number, got ''/],
		[['--pr', ''], /--pr must be a PR number, got ''/],
		[['--pr', 'abc'], /--pr must be a PR number, got 'abc'/],
		[['--pr=-1'], /--pr must be a PR number, got '-1'/],
		[['--pr', '1.5'], /--pr must be a PR number, got '1.5'/],
		[['--pr', '1', '--dry-run', 'yes'], /--dry-run must be true or false, got 'yes'/],
		[['--pr', '1', '--dry-run', ''], /--dry-run must be true or false/],
		[['--unknown'], /Unknown option '--unknown'/],
	] as const) {
		it(`rejects ${args.join(' ') || 'no --pr'}`, () => {
			assert.throws(() => parseOptions([...args]), message);
		});
	}
});

describe('cli.ts as a script', () => {
	// Exactly how the workflow starts it: if main() did not run, the workflow would go green
	// having released nothing
	it('runs main(), and a bad option fails the run with an ::error:: annotation', async () => {
		const run = promisify(execFile)(process.execPath, [join(REPO_ROOT, '.github', 'release', 'cli.ts'), '--pr', 'abc'], {
			cwd: REPO_ROOT,
			env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
		});

		await assert.rejects(run, (error: { code?: number; stdout?: string }) => {
			assert.equal(error.code, 1);
			assert.match(error.stdout ?? '', /::error::--pr must be a PR number, got 'abc'/);

			return true;
		});
	});
});

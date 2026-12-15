import assert from 'node:assert/strict';
import { access, chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createGit, gitEnv } from '../git.ts';

describe('gitEnv', () => {
	const pairs = (env: Record<string, string>) =>
		Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, index) => [
			env[`GIT_CONFIG_KEY_${index}`],
			env[`GIT_CONFIG_VALUE_${index}`],
		]);

	it('disables hooks, ignores global and system config, and sends the token as a header', () => {
		const env = gitEnv('tok');

		assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
		assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
		assert.equal(env.GIT_TERMINAL_PROMPT, '0');
		assert.deepEqual(pairs(env), [
			['core.hooksPath', '/dev/null'],
			[
				'http.https://github.com/.extraheader',
				`AUTHORIZATION: basic ${Buffer.from('x-access-token:tok').toString('base64')}`,
			],
		]);
		assert.equal(Object.keys(env).filter((key) => key.startsWith('GIT_CONFIG_KEY_')).length, 2);
	});

	it('sends no auth header without a token', () => {
		const env = gitEnv();

		assert.deepEqual(pairs(env), [['core.hooksPath', '/dev/null']]);
		assert.ok(!Object.values(env).some((value) => value.includes('AUTHORIZATION')));
	});
});

describe('createGit', () => {
	let dir: string;
	let globalConfig: string;
	const saved = process.env.GIT_CONFIG_GLOBAL;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'release-git-test-'));
		globalConfig = join(dir, 'global.gitconfig');
		await writeFile(globalConfig, '[user]\n\tname = From Global Config\n');
		process.env.GIT_CONFIG_GLOBAL = globalConfig;
	});
	afterEach(async () => {
		if (saved === undefined) {
			delete process.env.GIT_CONFIG_GLOBAL;
		} else {
			process.env.GIT_CONFIG_GLOBAL = saved;
		}
		await rm(dir, { recursive: true, force: true });
	});

	it('never runs the repository hooks', async () => {
		const repo = join(dir, 'repo');
		const marker = join(dir, 'hook-ran');
		await createGit({ cwd: dir }).run(['init', '--quiet', '--initial-branch=master', repo]);
		const git = createGit({ cwd: repo });
		for (const hook of ['pre-commit', 'commit-msg', 'post-commit']) {
			await writeFile(join(repo, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`);
			await chmod(join(repo, '.git', 'hooks', hook), 0o755);
		}
		await writeFile(join(repo, 'a.txt'), 'a\n');
		await git.run(['add', 'a.txt']);
		await git.run(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'A']);

		assert.equal(await git.run(['log', '-1', '--format=%s']), 'A');
		await assert.rejects(access(marker), { code: 'ENOENT' });
	});

	it('ignores the global git config', async () => {
		const git = createGit({ cwd: dir });

		const result = await git.tryRun(['config', '--get', 'user.name']);

		assert.equal(result.exitCode, 1);
		assert.equal(result.stdout, '');
	});

	it('run throws with the git error, tryRun does not', async () => {
		const git = createGit({ cwd: dir });

		await assert.rejects(git.run(['rev-parse', 'HEAD']), /git rev-parse HEAD failed \(128\)/);
		assert.equal((await git.tryRun(['rev-parse', 'HEAD'])).exitCode, 128);
	});
});

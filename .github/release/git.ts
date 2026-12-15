import { spawn } from 'node:child_process';

export interface GitResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

/** Runs git in one repository. */
export interface Git {
	/** Throws when git exits non-zero. Returns trimmed stdout. */
	run(args: string[]): Promise<string>;
	/** Never throws on a non-zero exit. */
	tryRun(args: string[]): Promise<GitResult>;
}

export interface GitOptions {
	cwd: string;
	/** GitHub token, sent as an HTTP header so it never shows up in URLs, argv or logs. */
	token?: string;
	/** Author and committer of the commits and tags git creates. */
	identity?: { name: string; email: string };
}

/**
 * Environment for every git call. The global and system git config are ignored: CI setup
 * steps add url.insteadOf rules with other tokens there, and nothing from outside may
 * install hooks. Hooks are disabled so no code from the checked out PR branch ever runs.
 */
export function gitEnv(token?: string, identity?: GitOptions['identity']): Record<string, string> {
	const config: Array<[string, string]> = [['core.hooksPath', '/dev/null']];
	if (token) {
		const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
		config.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic}`]);
	}
	if (identity) {
		config.push(['user.name', identity.name], ['user.email', identity.email]);
	}
	const env: Record<string, string> = {
		GIT_CONFIG_GLOBAL: '/dev/null',
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_TERMINAL_PROMPT: '0',
		GIT_CONFIG_COUNT: String(config.length),
	};
	config.forEach(([key, value], index) => {
		env[`GIT_CONFIG_KEY_${index}`] = key;
		env[`GIT_CONFIG_VALUE_${index}`] = value;
	});

	return env;
}

export function createGit({ cwd, token, identity }: GitOptions): Git {
	const env = { ...process.env, ...gitEnv(token, identity) };
	const tryRun = (args: string[]): Promise<GitResult> =>
		new Promise((resolve, reject) => {
			const child = spawn('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
			const stdout: Buffer[] = [];
			const stderr: Buffer[] = [];
			child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
			child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
			child.on('error', reject);
			child.on('close', (code) =>
				resolve({
					exitCode: code ?? 1,
					stdout: Buffer.concat(stdout).toString('utf8').trim(),
					stderr: Buffer.concat(stderr).toString('utf8').trim(),
				}),
			);
		});

	return {
		tryRun,
		async run(args) {
			const result = await tryRun(args);
			if (result.exitCode !== 0) {
				throw new Error(`git ${args.join(' ')} failed (${result.exitCode}): ${result.stderr || result.stdout}`);
			}

			return result.stdout;
		},
	};
}

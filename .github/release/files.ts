import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { ReleaseError } from './errors.ts';
import type { Files } from './release.ts';

/**
 * Reads and writes regular files of an untrusted checkout (the bot PR branch).
 * A path that is a symlink, is not a regular file, or resolves outside `root` is refused,
 * so the PR cannot make the release read or write anything outside the clone.
 */
export function createCheckoutFiles(root: string): Files {
	async function resolve(path: string): Promise<string> {
		const clean = normalize(path);
		if (isAbsolute(clean) || clean === '..' || clean.startsWith(`..${sep}`)) {
			throw new ReleaseError(`Refusing path outside the checkout: ${path}`);
		}
		const realRoot = await realpath(root);
		const full = join(realRoot, clean);
		// A symlinked parent directory (lib -> /somewhere) must not lead outside the clone
		const parent = relative(realRoot, await realpath(dirname(full)));
		if (parent === '..' || parent.startsWith(`..${sep}`) || isAbsolute(parent)) {
			throw new ReleaseError(`Refusing ${path}: it resolves outside the checkout`);
		}
		const stats = await lstat(full);
		if (!stats.isFile()) {
			throw new ReleaseError(
				`Refusing ${path}: it is ${stats.isSymbolicLink() ? 'a symlink' : 'not a regular file'} on the PR branch`,
			);
		}

		return full;
	}

	return {
		async read(path) {
			const handle = await open(await resolve(path), constants.O_RDONLY | constants.O_NOFOLLOW);
			try {
				return await handle.readFile('utf8');
			} finally {
				await handle.close();
			}
		},
		async write(path, content) {
			const handle = await open(
				await resolve(path),
				constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
			);
			try {
				await handle.writeFile(content, 'utf8');
			} finally {
				await handle.close();
			}
		},
	};
}

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCheckoutFiles } from '../files.ts';

describe('createCheckoutFiles', () => {
	let root: string;
	let clone: string;
	let outside: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'release-files-test-'));
		clone = join(root, 'clone');
		outside = join(root, 'outside');
		await mkdir(join(clone, 'lib'), { recursive: true });
		await mkdir(outside);
		await writeFile(join(clone, 'CHANGELOG.md'), 'changelog\n');
		await writeFile(join(clone, 'lib', 'Configuration.php'), 'config\n');
		await writeFile(join(outside, 'secret'), 'secret\n');
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('reads and writes regular files of the checkout', async () => {
		const files = createCheckoutFiles(clone);

		assert.equal(await files.read('CHANGELOG.md'), 'changelog\n');
		await files.write('lib/Configuration.php', 'new\n');
		assert.equal(await readFile(join(clone, 'lib', 'Configuration.php'), 'utf8'), 'new\n');
	});

	it('refuses a file that is a symlink, for reads and writes', async () => {
		await rm(join(clone, 'CHANGELOG.md'));
		await symlink(join(outside, 'secret'), join(clone, 'CHANGELOG.md'));
		const files = createCheckoutFiles(clone);

		await assert.rejects(files.read('CHANGELOG.md'), /Refusing CHANGELOG\.md: it is a symlink/);
		await assert.rejects(files.write('CHANGELOG.md', 'pwned\n'), /Refusing CHANGELOG\.md: it is a symlink/);
		assert.equal(await readFile(join(outside, 'secret'), 'utf8'), 'secret\n');
	});

	it('refuses a file under a symlinked directory that leads outside the checkout', async () => {
		await rm(join(clone, 'lib'), { recursive: true });
		await writeFile(join(outside, 'Configuration.php'), 'outside\n');
		await symlink(outside, join(clone, 'lib'));
		const files = createCheckoutFiles(clone);

		await assert.rejects(files.write('lib/Configuration.php', 'pwned\n'), /resolves outside the checkout/);
		assert.equal(await readFile(join(outside, 'Configuration.php'), 'utf8'), 'outside\n');
	});

	it('refuses paths outside the checkout and anything that is not a regular file', async () => {
		const files = createCheckoutFiles(clone);

		await assert.rejects(files.read('../outside/secret'), /Refusing path outside the checkout/);
		await assert.rejects(files.read(join(outside, 'secret')), /Refusing path outside the checkout/);
		await assert.rejects(files.write('lib', 'x'), /Refusing lib: it is not a regular file/);
	});
});

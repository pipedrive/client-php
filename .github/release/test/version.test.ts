import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bumpVersion, formatVersion, latestVersion, parseVersion } from '../version.ts';

describe('version', () => {
	for (const [bump, expected] of [
		['patch', '19.2.2'],
		['minor', '19.3.0'],
		['major', '20.0.0'],
	]) {
		it(`bumps ${bump}`, () => {
			assert.equal(formatVersion(bumpVersion(parseVersion('19.2.1'), bump)), expected);
		});
	}

	it('rejects an unknown bump', () => {
		assert.throws(() => bumpVersion(parseVersion('19.2.1'), 'huge'), /Unknown version bump 'huge'/);
	});

	for (const value of ['v19.2.1', '19.2', '5.0.0-beta.1', '']) {
		it(`rejects '${value}'`, () => {
			assert.throws(() => parseVersion(value), /is not an X.Y.Z version/);
		});
	}

	it('finds the latest X.Y.Z tag, comparing numerically and ignoring pre-releases', () => {
		const tags = ['5.0.0-beta.1', '19.9.0', '19.10.0', '2.0.0', 'not-a-version'];

		assert.equal(formatVersion(latestVersion(tags)!), '19.10.0');
		assert.equal(latestVersion(['5.0.0-beta.1']), null);
	});
});

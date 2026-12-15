import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { packagistVersions, waitForPackagist } from '../packagist.ts';

const metadata = (...versions: string[]) => ({
	packages: { 'pipedrive/pipedrive': versions.map((version) => ({ version })) },
});

describe('packagistVersions', () => {
	it('lists the versions of the package', () => {
		assert.deepEqual(packagistVersions(metadata('19.3.0', '19.2.1')), ['19.3.0', '19.2.1']);
	});

	for (const [name, value] of [
		['null', null],
		['an empty object', {}],
		['another package only', { packages: { 'other/package': [{ version: '1.0.0' }] } }],
	] as const) {
		it(`returns no versions for ${name}`, () => {
			assert.deepEqual(packagistVersions(value), []);
		});
	}
});

describe('waitForPackagist', () => {
	const noSleep = async () => {};

	it('returns nothing missing when every version is listed on the first poll', async () => {
		let calls = 0;
		const missing = await waitForPackagist(['19.3.0'], {
			sleep: noSleep,
			fetch: async (url) => {
				calls++;
				assert.equal(url, 'https://repo.packagist.org/p2/pipedrive/pipedrive.json');

				return metadata('19.3.0');
			},
		});

		assert.deepEqual(missing, []);
		assert.equal(calls, 1);
	});

	it('polls again until a version appears, and retries a failed fetch', async () => {
		const answers: Array<() => unknown> = [
			() => {
				throw new Error('GET failed: 503');
			},
			() => metadata('19.3.0'),
			() => metadata('19.3.0', '19.3.1'),
		];
		const waits: Array<[string[], number]> = [];

		const missing = await waitForPackagist(['19.3.0', '19.3.1'], {
			sleep: noSleep,
			fetch: async () => answers.shift()!(),
			onWait: (versions, attempt) => waits.push([versions, attempt]),
		});

		assert.deepEqual(missing, []);
		assert.deepEqual(waits, [
			[['19.3.0', '19.3.1'], 1],
			[['19.3.1'], 2],
		]);
	});

	it('returns the versions still missing once the attempts are used up', async () => {
		let calls = 0;
		const missing = await waitForPackagist(['19.3.0', '19.3.1'], {
			attempts: 3,
			sleep: noSleep,
			fetch: async () => {
				calls++;

				return metadata('19.3.0');
			},
		});

		assert.deepEqual(missing, ['19.3.1']);
		assert.equal(calls, 3);
	});
});

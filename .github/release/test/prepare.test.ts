import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReleaseError } from '../errors.ts';
import { prepareRelease, prepareReleaseForVersion } from '../prepare.ts';
import { formatVersion, parseVersion } from '../version.ts';
import { fixture } from './helpers.ts';

const DATE = '2026-11-25';

describe('prepareRelease', () => {
	for (const version of ['19.2.1', '18.0.0']) {
		it(`refuses version ${version}, not after the latest tag 19.2.1`, async () => {
			assert.throws(
				() =>
					prepareReleaseForVersion({
						changelog: '',
						previous: parseVersion('19.2.1'),
						version: parseVersion(version),
						date: DATE,
					}),
				new RegExp(`Version ${version.replace(/\./g, '\\.')} is not after the latest tag 19\\.2\\.1`),
			);
		});
	}

	for (const [bump, version] of [
		['patch', '19.2.2'],
		['minor', '19.3.0'],
	]) {
		it(`prepares a ${bump} release: one heading and nothing else`, async () => {
			const changelog = await fixture('CHANGELOG.md');
			const release = prepareRelease({
				changelog,
				latestTag: '19.2.1',
				bump,
				date: DATE,
			});
			const heading = `## [${version}](https://github.com/pipedrive/client-php/compare/19.2.1...${version}) (${DATE})`;

			assert.equal(formatVersion(release.version), version);
			assert.equal(formatVersion(release.previous), '19.2.1');
			assert.equal(release.changelog, changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${heading}\n`));
		});
	}

	it('prepares a major release: only the heading, nothing else', async () => {
		const changelog = await fixture('CHANGELOG.md');
		const release = prepareRelease({ changelog, latestTag: '19.2.1', bump: 'major', date: DATE });
		const heading = `## [20.0.0](https://github.com/pipedrive/client-php/compare/19.2.1...20.0.0) (${DATE})`;

		assert.equal(formatVersion(release.version), '20.0.0');
		assert.deepEqual(Object.keys(release).sort(), ['changelog', 'messages', 'previous', 'version']);
		assert.equal(release.changelog, changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${heading}\n`));
	});

	it('prepares the minor release of client-php #331 from its real CHANGELOG', async () => {
		const changelog = await fixture('CHANGELOG.pr331.md');
		const release = prepareRelease({
			changelog,
			latestTag: '19.2.1',
			bump: 'minor',
			date: DATE,
		});
		const heading = `## [19.3.0](https://github.com/pipedrive/client-php/compare/19.2.1...19.3.0) (${DATE})`;

		assert.equal(release.changelog, changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${heading}\n`));
	});

	for (const bump of ['minor', 'major']) {
		it(`is a no-op when re-run on its own result (${bump})`, async () => {
			const first = prepareRelease({
				changelog: await fixture('CHANGELOG.md'),
				latestTag: '19.2.1',
				bump,
				date: DATE,
			});
			const second = prepareRelease({
				changelog: first.changelog,
				latestTag: '19.2.1',
				bump,
				date: '2026-11-26',
			});

			assert.equal(second.changelog, first.changelog);
			assert.deepEqual(second.version, first.version);
			assert.equal(second.changelog.split(`## [${formatVersion(first.version)}]`).length - 1, 1);
		});
	}

	it('fails when the CHANGELOG does not match the latest tag', async () => {
		const changelog = await fixture('CHANGELOG.md');
		assert.throws(
			() => prepareRelease({ changelog, latestTag: '19.1.0', bump: 'patch', date: DATE }),
			(error: unknown) =>
				error instanceof ReleaseError &&
				error.kind === 'failed' &&
				error.message.startsWith('Newest CHANGELOG.md version (19.2.1) does not match the latest tag (19.1.0)'),
		);
	});

	it('fails when Unreleased is empty: nothing to release', () => {
		const changelog = '## [Unreleased]\n\n## [19.2.1](x) (2026-11-06)\n- Fixed\n';

		assert.throws(
			() => prepareRelease({ changelog, latestTag: '19.2.1', bump: 'patch', date: DATE }),
			/Nothing to release/,
		);
	});

	it('needs a developer when Unreleased repeats released entries', async () => {
		// #332 after #331 was released: git merges it cleanly but repeats the 19.3.0 notes
		const changelog = '## [Unreleased]\n- Added A\n\n## [19.3.0](x) (2026-11-25)\n- Added A\n';

		assert.throws(
			() => prepareRelease({ changelog, latestTag: '19.3.0', bump: 'major', date: DATE }),
			(error: unknown) =>
				error instanceof ReleaseError &&
				error.kind === 'needs-developer' &&
				error.problem === 'repeated-entries' &&
				error.message.includes('- Added A'),
		);
	});

	it('needs a developer when Unreleased has entries above an existing heading for the version', () => {
		// A developer added the 19.3.0 heading by hand but left an entry under Unreleased
		const changelog =
			'## [Unreleased]\n- Added B\n\n## [19.3.0](x) (2026-11-25)\n- Added A\n\n## [19.2.1](x) (2026-11-06)\n- Fixed\n';

		assert.throws(
			() => prepareRelease({ changelog, latestTag: '19.2.1', bump: 'minor', date: DATE }),
			(error: unknown) =>
				error instanceof ReleaseError &&
				error.kind === 'needs-developer' &&
				error.problem === 'unreleased-entries' &&
				error.message.includes('already has a heading for 19.3.0'),
		);
	});

	for (const [name, tag, date, message] of [
		['no tags fetched', '', DATE, /Latest tag '' is not X.Y.Z/],
		['bad date', '19.2.1', '25.11.2026', /Date '25.11.2026' is not YYYY-MM-DD/],
	] as const) {
		it(`rejects ${name}`, async () => {
			const changelog = await fixture('CHANGELOG.md');

			assert.throws(
				() => prepareRelease({ changelog, latestTag: tag, bump: 'patch', date }),
				message,
			);
		});
	}
});

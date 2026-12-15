import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	CLIENT_PHP_REPO_URL,
	hasUnreleasedEntries,
	hasUnreleasedSection,
	latestChangelogVersion,
	repeatedEntries,
	withReleaseHeading,
} from '../changelog.ts';
import { formatVersion, parseVersion } from '../version.ts';
import { fixture } from './helpers.ts';

describe('changelog', () => {
	it('reads the newest released version', async () => {
		const changelog = await fixture('CHANGELOG.md');

		assert.equal(formatVersion(latestChangelogVersion(changelog)!), '19.2.1');
		assert.equal(hasUnreleasedSection(changelog), true);
		assert.equal(hasUnreleasedEntries(changelog), true);
	});

	it('sees an empty Unreleased section', () => {
		assert.equal(hasUnreleasedEntries('## [Unreleased]\n\n## [19.2.1](x) (2026-11-06)\n- Fixed\n'), false);
	});

	it('adds the heading like the 19.2.1 manual release did (client-php 6d2b3fc)', () => {
		// Release v19.2.1: the only change was these two lines under Unreleased
		const before =
			'## [Unreleased]\n### Fixed\n- Corrected the `is_deleted` field\n\n## [19.2.0](x) (2026-11-06)\n';
		const after =
			'## [Unreleased]\n\n' +
			'## [19.2.1](https://github.com/pipedrive/client-php/compare/19.2.0...19.2.1) (2026-11-06)\n' +
			'### Fixed\n- Corrected the `is_deleted` field\n\n## [19.2.0](x) (2026-11-06)\n';

		assert.equal(withReleaseHeading(before, parseVersion('19.2.1'), parseVersion('19.2.0'), '2026-11-06'), after);
	});

	it('drops blank lines between Unreleased and its first entry', () => {
		const result = withReleaseHeading(
			'## [Unreleased]\n\n\n### Added\n- New\n',
			parseVersion('1.1.0'),
			parseVersion('1.0.0'),
			'2026-11-25',
		);

		assert.equal(
			result,
			`## [Unreleased]\n\n## [1.1.0](${CLIENT_PHP_REPO_URL}/compare/1.0.0...1.1.0) (2026-11-25)\n### Added\n- New\n`,
		);
	});

	it('fails without an Unreleased heading', () => {
		assert.throws(
			() => withReleaseHeading('## [1.0.0](x)\n', parseVersion('1.1.0'), parseVersion('1.0.0'), '2026-11-25'),
			/no '## \[Unreleased\]' heading/,
		);
	});

	it('finds Unreleased entries that were already released, ignoring sub-bullets', () => {
		const text =
			'## [Unreleased]\n- Added A\n- Added B\n  - `deal-fields:full`\n\n' +
			'## [1.1.0](x) (2026-11-25)\n- Added A\n  - `deal-fields:full`\n';

		assert.deepEqual(repeatedEntries(text), ['- Added A']);
	});

	it('finds no repeated entries in a normal CHANGELOG', async () => {
		assert.deepEqual(repeatedEntries(await fixture('CHANGELOG.md')), []);
		assert.deepEqual(repeatedEntries(await fixture('CHANGELOG.pr331.md')), []);
	});

	it('finds the repeated #331 notes in #332 after #331 was released', async () => {
		// What git produces when master (with 19.3.0 from #331) is merged into #332: both PRs
		// carry the same Unreleased notes, so they end up both under Unreleased and under 19.3.0
		const pr = await fixture('CHANGELOG.pr331.md');
		const released = withReleaseHeading(pr, parseVersion('19.3.0'), parseVersion('19.2.1'), '2026-11-25');
		const start = pr.indexOf('## [Unreleased]\n') + '## [Unreleased]\n'.length;
		const notes = pr.slice(start, pr.indexOf('## [19.2.1]'));
		const merged = released.slice(0, start) + notes + released.slice(start + 1);

		assert.deepEqual(
			repeatedEntries(merged),
			notes.split('\n').filter((line) => line.startsWith('- ')),
		);
		assert.equal(repeatedEntries(merged).length, 3);
	});
});

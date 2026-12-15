import {
	CLIENT_PHP_REPO_URL,
	hasUnreleasedEntries,
	hasUnreleasedSection,
	latestChangelogVersion,
	releaseHeading,
	repeatedEntries,
	withReleaseHeading,
} from './changelog.ts';
import { ReleaseError } from './errors.ts';
import {
	bumpVersion,
	compareVersions,
	formatVersion,
	isVersion,
	parseVersion,
	type Version,
	versionsEqual,
} from './version.ts';

/** What to write and what to report for one release. Nothing here touches the disk. */
export interface PreparedRelease {
	version: Version;
	previous: Version;
	/** New CHANGELOG.md contents (unchanged when the heading was already there). */
	changelog: string;
	messages: string[];
}

export interface PrepareInput {
	/** Contents of CHANGELOG.md. */
	changelog: string;
	/** Newest X.Y.Z tag. */
	latestTag: string;
	/** patch, minor or major (the php-version-* label without its prefix). */
	bump: string;
	/** Release date, YYYY-MM-DD. */
	date: string;
	repoUrl?: string;
}

/** Next version from the latest tag and the bump, then {@link prepareReleaseForVersion}. */
export function prepareRelease(input: PrepareInput): PreparedRelease {
	if (!isVersion(input.latestTag)) {
		throw new ReleaseError(`Latest tag '${input.latestTag}' is not X.Y.Z (are tags fetched? git fetch --tags)`);
	}
	const previous = parseVersion(input.latestTag);

	return prepareReleaseForVersion({
		changelog: input.changelog,
		previous,
		version: bumpVersion(previous, input.bump),
		date: input.date,
		repoUrl: input.repoUrl,
	});
}

export interface PrepareForVersionInput {
	changelog: string;
	previous: Version;
	version: Version;
	date: string;
	repoUrl?: string;
}

/**
 * The CHANGELOG heading for the version. Re-running it on its own result is a no-op, so a
 * re-run after a partial failure is safe.
 */
export function prepareReleaseForVersion(input: PrepareForVersionInput): PreparedRelease {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
		throw new ReleaseError(`Date '${input.date}' is not YYYY-MM-DD`);
	}
	if (compareVersions(input.version, input.previous) <= 0) {
		throw new ReleaseError(
			`Version ${formatVersion(input.version)} is not after the latest tag ${formatVersion(input.previous)}`,
		);
	}
	const release: PreparedRelease = {
		version: input.version,
		previous: input.previous,
		changelog: input.changelog,
		messages: [],
	};

	addChangelogHeading(release, input.date, input.repoUrl ?? CLIENT_PHP_REPO_URL);

	return release;
}

function addChangelogHeading(release: PreparedRelease, date: string, repoUrl: string): void {
	const { changelog } = release;
	const version = formatVersion(release.version);
	const previous = formatVersion(release.previous);
	if (!hasUnreleasedSection(changelog)) {
		throw new ReleaseError("CHANGELOG.md has no '## [Unreleased]' heading");
	}
	const top = latestChangelogVersion(changelog);
	if (!top) {
		throw new ReleaseError('CHANGELOG.md has no released version heading (## [X.Y.Z])');
	}
	release.messages.push(
		`Latest tag: ${previous}, newest CHANGELOG version: ${formatVersion(top)}, next version: ${version}`,
	);

	if (versionsEqual(top, release.version)) {
		// Already prepared: a re-run, or a developer added the heading by hand. Entries still
		// under Unreleased would be left out of the release, so a developer has to place them.
		if (hasUnreleasedEntries(changelog)) {
			throw ReleaseError.needsDeveloper(
				`CHANGELOG.md already has a heading for ${version}, but '## [Unreleased]' still has entries above it. ` +
					`Move them under ${version} (or remove the ${version} heading) on the PR branch, then retry.`,
				'unreleased-entries',
			);
		}
		release.messages.push(`CHANGELOG.md already has a heading for ${version}, leaving it unchanged`);

		return;
	}
	if (!versionsEqual(top, release.previous)) {
		throw new ReleaseError(
			`Newest CHANGELOG.md version (${formatVersion(top)}) does not match the latest tag (${previous}): ` +
				`expected ${previous}, or ${version} if the heading was already added. ` +
				'Fix CHANGELOG.md or the tags, then re-run.',
		);
	}
	if (!hasUnreleasedEntries(changelog)) {
		throw new ReleaseError("Nothing to release: '## [Unreleased]' in CHANGELOG.md has no entries");
	}
	const repeated = repeatedEntries(changelog);
	if (repeated.length > 0) {
		throw ReleaseError.needsDeveloper(
			"'## [Unreleased]' in CHANGELOG.md repeats entries of an already released version. " +
				`Remove them on the PR branch, then retry:\n${repeated.join('\n')}`,
			'repeated-entries',
		);
	}

	release.changelog = withReleaseHeading(changelog, release.version, release.previous, date, repoUrl);
	release.messages.push(
		`CHANGELOG.md: added heading: ${releaseHeading(release.version, release.previous, date, repoUrl)}`,
	);
}

import { ReleaseError } from './errors.ts';
import { formatVersion, parseVersion, type Version } from './version.ts';

export const CLIENT_PHP_REPO_URL = 'https://github.com/pipedrive/client-php';

const UNRELEASED = /^## \[Unreleased\]/;
const RELEASED = /^## \[(\d+\.\d+\.\d+)\]/;
const ANY_SECTION = /^## \[/;

function lines(text: string): string[] {
	return text.split('\n');
}

function unreleasedIndex(all: string[]): number {
	return all.findIndex((line) => UNRELEASED.test(line));
}

/** Lines between "## [Unreleased]" and the next "## [" heading. */
function unreleasedLines(all: string[]): string[] {
	const index = unreleasedIndex(all);
	if (index === -1) {
		return [];
	}
	const result: string[] = [];
	for (const line of all.slice(index + 1)) {
		if (ANY_SECTION.test(line)) {
			break;
		}
		result.push(line);
	}

	return result;
}

export function hasUnreleasedSection(changelog: string): boolean {
	return unreleasedIndex(lines(changelog)) !== -1;
}

/** Newest released version, from the first "## [X.Y.Z]" heading. */
export function latestChangelogVersion(changelog: string): Version | null {
	for (const line of lines(changelog)) {
		const match = RELEASED.exec(line);
		if (match) {
			return parseVersion(match[1]);
		}
	}

	return null;
}

export function hasUnreleasedEntries(changelog: string): boolean {
	return unreleasedLines(lines(changelog)).some((line) => line.trim() !== '');
}

/**
 * Top-level "- " entries under Unreleased that already exist under a released version.
 * This happens when two bot PRs were generated from the same master: git merges the
 * second one cleanly, but its Unreleased section repeats the notes of the first.
 */
export function repeatedEntries(changelog: string): string[] {
	const unreleased = new Set<string>();
	const released = new Set<string>();
	let section: Set<string> | null = null;
	for (const line of lines(changelog)) {
		if (UNRELEASED.test(line)) {
			section = unreleased;
		} else if (ANY_SECTION.test(line)) {
			section = released;
		} else if (section && line.startsWith('- ')) {
			section.add(line);
		}
	}

	return [...unreleased].filter((entry) => released.has(entry));
}

export function releaseHeading(
	version: Version,
	previous: Version,
	date: string,
	repoUrl = CLIENT_PHP_REPO_URL,
): string {
	const v = formatVersion(version);

	return `## [${v}](${repoUrl}/compare/${formatVersion(previous)}...${v}) (${date})`;
}

/**
 * Adds the version heading the way the manual releases did (client-php 6d2b3fc,
 * "Release v19.2.1"): "## [Unreleased]", a blank line, then the heading directly above
 * the entries that were under Unreleased. Blank lines before the first entry are dropped.
 */
export function withReleaseHeading(
	changelog: string,
	version: Version,
	previous: Version,
	date: string,
	repoUrl = CLIENT_PHP_REPO_URL,
): string {
	const all = lines(changelog);
	const index = unreleasedIndex(all);
	if (index === -1) {
		throw new ReleaseError("CHANGELOG.md has no '## [Unreleased]' heading");
	}
	const rest = all.slice(index + 1);
	while (rest.length > 0 && rest[0].trim() === '') {
		rest.shift();
	}

	return [...all.slice(0, index + 1), '', releaseHeading(version, previous, date, repoUrl), ...rest].join('\n');
}

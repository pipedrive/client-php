import { ReleaseError } from './errors.ts';

/** A release version, X.Y.Z. client-php tags have no "v" prefix. */
export interface Version {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
}

export type Bump = 'patch' | 'minor' | 'major';

export const BUMPS: readonly Bump[] = ['patch', 'minor', 'major'];

const VERSION = /^\d+\.\d+\.\d+$/;

export function isVersion(value: string): boolean {
	return VERSION.test(value);
}

export function isBump(value: string): value is Bump {
	return (BUMPS as readonly string[]).includes(value);
}

export function parseVersion(value: string): Version {
	if (!isVersion(value)) {
		throw new ReleaseError(`'${value}' is not an X.Y.Z version`);
	}
	const [major, minor, patch] = value.split('.').map(Number);

	return { major, minor, patch };
}

export function formatVersion(version: Version): string {
	return `${version.major}.${version.minor}.${version.patch}`;
}

export function compareVersions(a: Version, b: Version): number {
	return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function versionsEqual(a: Version, b: Version): boolean {
	return compareVersions(a, b) === 0;
}

/** Highest X.Y.Z tag, compared numerically. Tags like 5.0.0-beta.1 are ignored. */
export function latestVersion(tags: readonly string[]): Version | null {
	const versions = tags.filter(isVersion).map(parseVersion).sort(compareVersions);

	return versions.length === 0 ? null : versions[versions.length - 1];
}

export function bumpVersion(version: Version, bump: string): Version {
	switch (bump) {
		case 'major':
			return { major: version.major + 1, minor: 0, patch: 0 };
		case 'minor':
			return { major: version.major, minor: version.minor + 1, patch: 0 };
		case 'patch':
			return { major: version.major, minor: version.minor, patch: version.patch + 1 };
		default:
			throw new ReleaseError(`Unknown version bump '${bump}', expected patch, minor or major`);
	}
}

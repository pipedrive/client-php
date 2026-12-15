import { defaultSleep } from './pull-request.ts';

export const PACKAGIST_PACKAGE = 'pipedrive/pipedrive';

/** Returns the parsed JSON of a URL. */
export type FetchJson = (url: string) => Promise<unknown>;

export const fetchJson: FetchJson = async (url) => {
	const response = await fetch(url, { headers: { 'User-Agent': 'client-php-release' } });
	if (!response.ok) {
		throw new Error(`GET ${url} failed: ${response.status}`);
	}

	return response.json();
};

/** Versions Packagist lists for a package (Composer v2 metadata). */
export function packagistVersions(metadata: unknown, packageName = PACKAGIST_PACKAGE): string[] {
	const packages = (metadata as { packages?: Record<string, Array<{ version?: string }>> } | null)?.packages;

	return (packages?.[packageName] ?? []).map((entry) => String(entry.version ?? ''));
}

export interface PackagistOptions {
	packageName?: string;
	attempts?: number;
	intervalMs?: number;
	sleep?: (ms: number) => Promise<void>;
	fetch?: FetchJson;
	onWait?: (missing: string[], attempt: number) => void;
}

/**
 * Best effort: waits until Packagist lists all versions (by default up to 10 minutes) and
 * returns the ones it still does not list. Network errors count as "not listed yet".
 */
export async function waitForPackagist(
	versions: readonly string[],
	{
		packageName = PACKAGIST_PACKAGE,
		attempts = 20,
		intervalMs = 30_000,
		sleep = defaultSleep,
		fetch: get = fetchJson,
		onWait,
	}: PackagistOptions = {},
): Promise<string[]> {
	let missing = [...versions];
	for (let attempt = 1; missing.length > 0; attempt++) {
		try {
			const listed = new Set(
				packagistVersions(await get(`https://repo.packagist.org/p2/${packageName}.json`), packageName),
			);
			missing = missing.filter((version) => !listed.has(version));
		} catch {
			// Not reachable right now, try again
		}
		if (missing.length === 0 || attempt >= attempts) {
			break;
		}
		onWait?.(missing, attempt);
		await sleep(intervalMs);
	}

	return missing;
}

/** The fields of a GitHub REST "pulls" object the release uses. */
export interface PullRequest {
	number: number;
	state: string;
	title: string;
	user: { login: string } | null;
	base: { ref: string };
	/** `repo` is null when the head repository was deleted. */
	head: { sha: string; ref: string; repo?: { full_name: string } | null };
	labels: Array<{ name: string }>;
	/** null while GitHub is still computing it, and once the PR is closed. */
	mergeable?: boolean | null;
	mergeable_state?: string;
	merged?: boolean;
	/** Once merged, the commit the merge created on the base branch. */
	merge_commit_sha?: string | null;
}

export interface MergeResult {
	merged: boolean;
	/** The commit the merge created on the base branch (the squash commit for a squash merge). */
	sha: string;
	message: string;
}

export interface SquashMerge {
	/** The PR head the merge is for. */
	sha: string;
	method: 'squash';
	title: string;
	message: string;
}

/** The GitHub calls the release makes. `repo` is always "owner/name". */
export interface GitHubClient {
	listOpenPulls(repo: string, base: string): Promise<PullRequest[]>;
	getPull(repo: string, number: number): Promise<PullRequest>;
	/**
	 * Squash merges a PR (PUT pulls/N/merge) into one commit with `title` and `message`.
	 * GitHub refuses with 409 when the head is no longer `sha`, and with 405 when the PR is
	 * not mergeable (conflicts, branch rules).
	 */
	mergePull(repo: string, number: number, merge: SquashMerge): Promise<MergeResult>;
}

export class GitHubError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = 'GitHubError';
		this.status = status;
	}
}

type Fetch = typeof fetch;

/** GitHub REST client. Without a token it can only read public repositories. */
export function createGitHubClient(token: string | undefined, fetchImpl: Fetch = fetch): GitHubClient {
	async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
		const headers: Record<string, string> = {
			'Accept': 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'client-php-release',
		};
		if (token) {
			headers.Authorization = `Bearer ${token}`;
		}
		if (body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}
		const response = await fetchImpl(`https://api.github.com/${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (!response.ok) {
			const text = await response.text();
			throw new GitHubError(`${method} ${path} failed: ${response.status} ${text}`, response.status);
		}

		return (await response.json()) as T;
	}

	return {
		async listOpenPulls(repo, base) {
			const pulls: PullRequest[] = [];
			for (let page = 1; ; page++) {
				const batch = await request<PullRequest[]>(
					'GET',
					`repos/${repo}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100&page=${page}`,
				);
				pulls.push(...batch);
				if (batch.length < 100) {
					return pulls;
				}
			}
		},
		getPull: (repo, number) => request<PullRequest>('GET', `repos/${repo}/pulls/${number}`),
		mergePull: (repo, number, merge) =>
			request<MergeResult>('PUT', `repos/${repo}/pulls/${number}/merge`, {
				sha: merge.sha,
				merge_method: merge.method,
				commit_title: merge.title,
				commit_message: merge.message,
			}),
	};
}

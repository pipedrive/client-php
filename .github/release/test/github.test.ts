import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubClient, GitHubError } from '../github.ts';

/** A fetch that records the requested URLs and answers with `body`. */
function fakeFetch(body: unknown, status = 200) {
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init });

		return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
	}) as typeof fetch;

	return { calls, fetchImpl };
}

describe('createGitHubClient', () => {
	describe('mergePull', () => {
		it('squash merges with the given title and message only if the head is still the given sha', async () => {
			const { calls, fetchImpl } = fakeFetch({
				merged: true,
				sha: 'm1',
				message: 'Pull Request successfully merged',
			});

			const result = await createGitHubClient('t', fetchImpl).mergePull('pipedrive/client-php', 331, {
				sha: 'r1',
				method: 'squash',
				title: 'Release v19.3.0',
				message: 'Build 363 - version-minor (#331)',
			});

			assert.deepEqual(result, { merged: true, sha: 'm1', message: 'Pull Request successfully merged' });
			assert.equal(calls[0].url, 'https://api.github.com/repos/pipedrive/client-php/pulls/331/merge');
			assert.equal(calls[0].init?.method, 'PUT');
			assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
				sha: 'r1',
				merge_method: 'squash',
				commit_title: 'Release v19.3.0',
				commit_message: 'Build 363 - version-minor (#331)',
			});
		});

		it('throws a GitHubError with the status when GitHub refuses the merge', async () => {
			const { fetchImpl } = fakeFetch({ message: 'Pull Request is not mergeable' }, 405);

			await assert.rejects(
				createGitHubClient('t', fetchImpl).mergePull('pipedrive/client-php', 331, {
					sha: 'r1',
					method: 'squash',
					title: 'Release v19.3.0',
					message: '',
				}),
				(error: unknown) => error instanceof GitHubError && error.status === 405,
			);
		});
	});

	describe('listOpenPulls', () => {
		it('asks for open PRs to the base with the token, and pages until a short page', async () => {
			const calls: string[] = [];
			const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
				calls.push(String(url));
				assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer t');
				const page = Number(new URL(String(url)).searchParams.get('page'));
				const body = Array.from({ length: page === 1 ? 100 : 3 }, (_, index) => ({ number: page * 1000 + index }));

				return new Response(JSON.stringify(body), { status: 200 });
			}) as typeof fetch;

			const pulls = await createGitHubClient('t', fetchImpl).listOpenPulls('pipedrive/client-php', 'master');

			assert.equal(pulls.length, 103);
			assert.deepEqual(calls, [
				'https://api.github.com/repos/pipedrive/client-php/pulls?state=open&base=master&per_page=100&page=1',
				'https://api.github.com/repos/pipedrive/client-php/pulls?state=open&base=master&per_page=100&page=2',
			]);
		});

		it('throws on an API error instead of reporting no PRs', async () => {
			const { fetchImpl } = fakeFetch({ message: 'Resource not accessible by integration' }, 403);

			await assert.rejects(
				createGitHubClient('t', fetchImpl).listOpenPulls('pipedrive/client-php', 'master'),
				/failed: 403/,
			);
		});
	});
});

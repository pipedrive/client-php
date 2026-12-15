/**
 * A release cannot go ahead.
 *
 * - `failed`: something is wrong (bad tags, bad labels, push rejected): the run fails.
 * - `needs-developer`: the PR has to be fixed by a developer (merge conflict, repeated
 *   CHANGELOG entries, entries left under Unreleased above an existing release heading): the run warns, writes the step summary and stops without failing.
 */
export type ReleaseErrorKind = 'failed' | 'needs-developer';

/** Why a developer has to fix the PR's CHANGELOG.md. */
export type ChangelogProblem = 'repeated-entries' | 'unreleased-entries';

export class ReleaseError extends Error {
	readonly kind: ReleaseErrorKind;
	readonly problem?: ChangelogProblem;

	constructor(message: string, kind: ReleaseErrorKind = 'failed', problem?: ChangelogProblem) {
		super(message);
		this.name = 'ReleaseError';
		this.kind = kind;
		this.problem = problem;
	}

	static needsDeveloper(message: string, problem: ChangelogProblem): ReleaseError {
		return new ReleaseError(message, 'needs-developer', problem);
	}
}

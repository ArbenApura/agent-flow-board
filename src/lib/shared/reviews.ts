// REVIEW MARKS: WHICH REVIEWS OF A PLAN RAN AND WHETHER EACH IS STILL CURRENT (AFB-20261128-1233)
// Pure rules, shared by the server that computes the marks and the pages that draw them. Only reviews that ran are returned, in
// the fixed order Plan, Code, Mockup, Screens: a kind with no row is never shown, and there is no rule of which reviews a plan
// should have (settled 2 and 8). The state of each is computed when it is read, never stored (ADR 2).

// -- CONSTANTS -- //

export const REVIEW_KINDS = ['plan', 'code', 'mockup', 'screens'] as const;
export const REVIEW_VERDICTS = ['approved', 'revised'] as const;
export const REVIEW_STATES = ['clean', 'open', 'stale'] as const;
/** The name a person reads for each kind. */
export const REVIEW_NAMES: Record<ReviewKind, string> = {
	plan: 'Plan',
	code: 'Code',
	mockup: 'Mockup',
	screens: 'Screens'
};
/** What each state means, in the words of a mark's title. */
export const REVIEW_STATE_NAMES: Record<ReviewState, string> = {
	clean: 'reviewed, nothing open',
	open: 'reviewed, findings left open',
	stale: 'work changed since the review'
};

// -- TYPES -- //

export type ReviewKind = (typeof REVIEW_KINDS)[number];
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export type ReviewState = (typeof REVIEW_STATES)[number];

/** One stored review row, as the rules read it. */
export type ReviewRow = {
	id: string;
	kind: ReviewKind;
	critics: number;
	pass: number;
	found: number;
	fixed: number;
	open: number;
	advisory: number;
	verdict: ReviewVerdict;
	summary: string;
	mockupId: string | null;
	mockupVersion: number | null;
	createdAt: Date;
};

/** The facts of one plan the stale rules read. Only created stamps of steps and phases, never updated stamps (ops/steps.ts bumps those). */
export type ReviewFacts = {
	phases: { createdAt: Date }[];
	steps: { createdAt: Date; doneAt: Date | null; phaseCreatedAt: Date }[];
	/** The plan's linked mockups that are not in the trash. */
	mockups: { id: string; currentVersion: number }[];
	/** When the latest after picture was pushed, or null. */
	lastAfterScreenAt: Date | null;
};

/** The full mark of one review that ran, for the plan page and item_get. */
export type ReviewMark = {
	kind: ReviewKind;
	state: ReviewState;
	at: Date;
	critics: number;
	pass: number;
	found: number;
	fixed: number;
	open: number;
	advisory: number;
	verdict: ReviewVerdict;
	/** Written by an agent: untrusted, shown as plain text. */
	summary: string;
	mockupVersion: number | null;
	/** For a mockup review: the newest current version among the plan's linked mockups, so a stale mark can say `v3, reviewed v2`. */
	mockupCurrent: number | null;
};

/** The short mark of a board card and a list row: kind and state only. */
export type ReviewChip = { kind: ReviewKind; state: ReviewState };

// -- FUNCTIONS -- //

const after = (a: Date, b: Date) => a.getTime() > b.getTime();

/** The latest row of each kind, by created_at, then id (critic pass 1). */
export function latestByKind(rows: readonly ReviewRow[]): Map<ReviewKind, ReviewRow> {
	const latest = new Map<ReviewKind, ReviewRow>();
	for (const r of rows) {
		const have = latest.get(r.kind);
		const newer =
			!have ||
			after(r.createdAt, have.createdAt) ||
			(r.createdAt.getTime() === have.createdAt.getTime() && r.id > have.id);
		if (newer) latest.set(r.kind, r);
	}
	return latest;
}

/** The first moment a step of the plan was done, or null when none is done. */
function firstDoneAt(facts: ReviewFacts): Date | null {
	let first: Date | null = null;
	for (const s of facts.steps) if (s.doneAt && (!first || after(first, s.doneAt))) first = s.doneAt;
	return first;
}

/** Plan: a step or a phase created after the review and before the first done step (or while none is done). */
function planStale(review: ReviewRow, facts: ReviewFacts) {
	const first = firstDoneAt(facts);
	const unreviewed = (created: Date) =>
		after(created, review.createdAt) && (!first || after(first, created));
	return (
		facts.phases.some((p) => unreviewed(p.createdAt)) ||
		facts.steps.some((s) => unreviewed(s.createdAt))
	);
}

/**
 * Code: a step done after the review, not counting a step added after the review into a phase that already existed then (a
 * follow-up fix, settled 6). A step of a phase created after the review counts.
 */
function codeStale(review: ReviewRow, facts: ReviewFacts) {
	return facts.steps.some((s) => {
		if (!s.doneAt || !after(s.doneAt, review.createdAt)) return false;
		const fix = after(s.createdAt, review.createdAt) && !after(s.phaseCreatedAt, review.createdAt);
		return !fix;
	});
}

/**
 * Mockup: a linked mockup has a current version newer than the version last reviewed, or was never reviewed. A row whose
 * mockup is gone (null id) is ignored.
 */
function mockupStale(rows: readonly ReviewRow[], facts: ReviewFacts) {
	const reviewed = new Map<string, number>();
	for (const r of rows) {
		if (r.kind !== 'mockup' || !r.mockupId || r.mockupVersion === null) continue;
		reviewed.set(r.mockupId, Math.max(reviewed.get(r.mockupId) ?? 0, r.mockupVersion));
	}
	return facts.mockups.some((m) => (reviewed.get(m.id) ?? 0) < m.currentVersion);
}

/** Screens: an after picture pushed after the review. */
function screensStale(review: ReviewRow, facts: ReviewFacts) {
	return facts.lastAfterScreenAt !== null && after(facts.lastAfterScreenAt, review.createdAt);
}

/** The state of the latest review of one kind; first match wins: stale, open, clean. */
export function reviewState(
	review: ReviewRow,
	rows: readonly ReviewRow[],
	facts: ReviewFacts
): ReviewState {
	const stale =
		review.kind === 'plan'
			? planStale(review, facts)
			: review.kind === 'code'
				? codeStale(review, facts)
				: review.kind === 'mockup'
					? mockupStale(rows, facts)
					: screensStale(review, facts);
	if (stale) return 'stale';
	return review.open > 0 ? 'open' : 'clean';
}

/** The marks of one plan: one per kind that ran, in the fixed order. An empty list when none ran. */
export function reviewMarks(rows: readonly ReviewRow[], facts: ReviewFacts): ReviewMark[] {
	const latest = latestByKind(rows);
	const marks: ReviewMark[] = [];
	for (const kind of REVIEW_KINDS) {
		const r = latest.get(kind);
		if (!r) continue;
		marks.push({
			kind,
			state: reviewState(r, rows, facts),
			at: r.createdAt,
			critics: r.critics,
			pass: r.pass,
			found: r.found,
			fixed: r.fixed,
			open: r.open,
			advisory: r.advisory,
			verdict: r.verdict,
			summary: r.summary,
			mockupVersion: r.mockupVersion,
			mockupCurrent:
				kind === 'mockup' && facts.mockups.length
					? Math.max(...facts.mockups.map((m) => m.currentVersion))
					: null
		});
	}
	return marks;
}

/** The short form of a card and a list row. */
export const reviewChips = (marks: readonly Pick<ReviewMark, 'kind' | 'state'>[]): ReviewChip[] =>
	marks.map((m) => ({ kind: m.kind, state: m.state }));

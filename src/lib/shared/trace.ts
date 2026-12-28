// THE TRACE OF A PLAN (AFB-20261228-0205): WHAT A HANDED-OVER DESIGN SHOWS AND WHAT A HANDOVER ASKS, AS COUNTED LINES
// Two lists share one set of rules. A design line is one thing the design shows, a requirement line is one thing a handover file
// asks, word for word. Each line ends as met with proof, or as a difference with its full reason and the person's words. This file
// holds the rules only: no database, no server import, so the server, its tests and the tools read the same ones.

// -- CONSTANTS -- //

export const TRACE_LISTS = ['design', 'requirement'] as const;
/** The kinds of a design line. `unchecked` could not be read or opened by the collector, `extra` is in the built page only. */
export const DESIGN_CLASSES = [
	'text',
	'control',
	'picture',
	'region',
	'row',
	'unchecked',
	'extra'
] as const;
/** The kinds of a requirement line. `reference` is a document the handover points to, `unlisted` is a row the server makes itself. */
export const REQUIREMENT_CLASSES = [
	'agreed',
	'drawn',
	'proposed',
	'stage-later',
	'background',
	'reference',
	'unlisted'
] as const;
export const TRACE_CLASSES = [...DESIGN_CLASSES, ...REQUIREMENT_CLASSES] as const;
export const TRACE_STATES = [
	'open',
	'met',
	'allowed',
	'asked',
	'differs',
	'excluded',
	'superseded',
	'retired'
] as const;
/** `measured` comes from the comparison, `stated` is written by an agent and is listed as such at the end. */
export const MET_HOW = ['measured', 'stated'] as const;
/** The only reasons a requirement may not be followed. Taste, ease and "it was already so" are not among them. */
export const TRACE_REASONS = [
	'technical',
	'safety-privacy',
	'repo-never',
	'missing-data',
	'cost'
] as const;
/** The variations a design allows without a requirement line that grants them. */
export const ALLOWED_KINDS = [
	'real-data',
	'undrawn-state',
	'accessibility',
	'brand-tokens'
] as const;
export const SOURCE_STATUSES = ['loading', 'complete', 'abandoned'] as const;

/** Size limits, checked by the verbs, the Zod schemas and the table's own length checks. */
export const TRACE_LIMITS = {
	batch: 500,
	// A real design of 18 boards with every state found by the search came to 19,900 lines (28 December 2026)
	linesPerPlan: 60_000,
	text: 2_000,
	place: 200,
	path: 1_000,
	field: 2_000,
	words: 1_000,
	statesPerSource: 60
} as const;

// -- TYPES -- //

export type TraceList = (typeof TRACE_LISTS)[number];
export type TraceClass = (typeof TRACE_CLASSES)[number];
export type TraceState = (typeof TRACE_STATES)[number];
export type MetHow = (typeof MET_HOW)[number];
export type TraceReason = (typeof TRACE_REASONS)[number];
export type AllowedKind = (typeof ALLOWED_KINDS)[number];
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

/** What one run of the comparison said about one line at one width and state. */
export type TraceResult = {
	ok: boolean;
	/** What differed, in short facts (property, wanted, found). Empty when ok. */
	diffs: string[];
	designVersion: number | null;
	host: string;
	/** A hash of the pair file, so a reviewer can tell which waivers were in force. */
	pairs: string | null;
	/** True when the pair file calls the value a sample, so only its kind was compared. */
	sample?: boolean;
	/** True when the design itself does not show the line at this width, so there was nothing to compare. */
	absent?: boolean;
	at: string;
};
/** By `${width}|${state}`. */
export type TraceResults = Record<string, TraceResult>;

/** The words of the person that settle a line, quoted, with the day they were given. */
export type Approval = { words: string; on: string };

/** What a caller sends to settle one line. Only the fields the new state needs are kept. */
export type TraceMark = {
	state: TraceState;
	evidence?: string | null;
	reason?: TraceReason | null;
	tried?: string | null;
	instead?: string | null;
	effect?: string | null;
	allowedKind?: AllowedKind | null;
	/** The key or id of the requirement line that grants a variation or wins over this one. */
	winner?: string | null;
	approval?: Approval | null;
	note?: string | null;
};

/** What the rules need to know of the line being marked. */
export type MarkedLine = {
	list: TraceList;
	class: TraceClass;
	state: TraceState;
	/** True when a run of the comparison found a difference. */
	differs?: boolean;
};

export type TraceCounts = {
	total: number;
	open: number;
	asked: number;
	/** Lines settled on an agent's word and not by the comparison. */
	stated: number;
	byState: Partial<Record<TraceState, number>>;
};

// -- FUNCTIONS -- //

const filled = (v: string | null | undefined) => typeof v === 'string' && v.trim().length >= 3;

/** The day of an approval must be a real calendar day written as YYYY-MM-DD. */
export function isDay(v: string | null | undefined): boolean {
	if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
	const d = new Date(`${v}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const approved = (a: Approval | null | undefined) =>
	Boolean(a && filled(a.words) && isDay(a.on));

export const classesOf = (list: TraceList): readonly TraceClass[] =>
	list === 'design' ? DESIGN_CLASSES : REQUIREMENT_CLASSES;

/** A requirement that is stage-later or background may be left out with a reason; everything else needs the person's words. */
export const freelyExcluded = (line: Pick<MarkedLine, 'list' | 'class'>) =>
	line.list === 'requirement' && (line.class === 'stage-later' || line.class === 'background');

/** Which lines hold a phase and the last step, and which hold COMPLETED. */
export const holdsWork = (state: TraceState) => state === 'open';
export const holdsCompleted = (state: TraceState) => state === 'open' || state === 'asked';

/**
 * Says in one plain sentence why a mark is refused, or null when the line may take it. `worked` is true once building began
 * (read from the plan's history by the caller): before that a list is still being written, so leaving a line out is planning.
 */
export function markProblem(line: MarkedLine, mark: TraceMark, worked: boolean): string | null {
	const full =
		filled(mark.evidence) &&
		filled(mark.tried) &&
		filled(mark.instead) &&
		filled(mark.effect) &&
		Boolean(mark.reason && TRACE_REASONS.includes(mark.reason));
	switch (mark.state) {
		case 'retired':
			return 'A line is retired by a newer version of its source, never by hand.';
		case 'open':
			return null;
		case 'met':
			if (line.list === 'design' && line.class !== 'unchecked')
				return 'A design line is met by the comparison (agent-flow-board mockup compare), never by hand.';
			if (line.class === 'unlisted')
				return 'List the requirements of this file instead of marking it met.';
			return filled(mark.evidence)
				? null
				: 'Name the evidence: a file and line, a result, or a capture.';
		case 'allowed':
			if (line.list !== 'design') return 'Only a design line can be an allowed variation.';
			if (!filled(mark.evidence)) return 'Say what differs and where it was measured (evidence).';
			// Nothing is waved through before it was built and measured
			if (!line.differs && line.class !== 'unchecked')
				return 'Compare the page first (agent-flow-board mockup compare): only a difference it measured can be allowed.';
			if (mark.allowedKind === 'brand-tokens' && !filled(mark.winner) && !approved(mark.approval))
				return "The look of a handed-over design binds. Other colours or sizes need the requirement line that grants them (winner) or the person's own words and their day (approval).";
			return mark.allowedKind || filled(mark.winner)
				? null
				: `Name what allows it: the requirement line that grants it (winner), or one of ${ALLOWED_KINDS.join(', ')}.`;
		case 'asked':
			return full
				? null
				: `A difference needs a reason (${TRACE_REASONS.join(', ')}), evidence, what was tried, what is built instead and what the user will notice (effect).`;
		case 'differs':
			if (!full)
				return `A difference needs a reason (${TRACE_REASONS.join(', ')}), evidence, what was tried, what is built instead and what the user will notice (effect).`;
			return approved(mark.approval)
				? null
				: "A difference is accepted only with the person's own words and their day (approval). Until then mark it asked.";
		case 'excluded':
			if (line.class === 'unlisted') return 'A handover file cannot be left out whole. List it.';
			if (!filled(mark.note)) return 'Say why the line is left out (note).';
			if (freelyExcluded(line) || !worked) return null;
			return approved(mark.approval)
				? null
				: "Leaving out this line needs the person's own words and their day (approval).";
		case 'superseded':
			if (approved(mark.approval)) return null;
			return filled(mark.winner)
				? null
				: "Name what wins: the key of a requirement line (winner), or the person's own words and their day (approval).";
	}
}

/** The key of one result. */
export const resultKey = (width: number, state: string) => `${width}|${state}`;

/** True when every required width has a clean result in every state that shows the line, all of the current design version. */
export function measuredClean(
	results: TraceResults,
	widths: readonly number[],
	states: readonly string[],
	designVersion: number | null,
	/** A state only some widths have (a phone menu) names them; every other state has them all. */
	only: Readonly<Record<string, readonly number[] | undefined>> = {}
): boolean {
	if (!widths.length || !states.length) return false;
	const has = (w: number, s: string) => only[s]?.includes(w) ?? true;
	// A thing only the phone layout has is not on show at the other width, but it was measured somewhere or it was never measured
	const seen = widths.some((w) =>
		states.some((s) => {
			const r = results[resultKey(w, s)];
			return Boolean(r && !r.absent);
		})
	);
	if (!seen) return false;
	return widths.every((w) =>
		states.every((s) => {
			if (!has(w, s)) return true;
			const r = results[resultKey(w, s)];
			return Boolean(r && r.ok && r.designVersion === designVersion);
		})
	);
}

/** The state a line has after a run of the comparison. A line somebody settled another way is never touched. */
export function stateAfterCompare(current: TraceState, clean: boolean): TraceState {
	if (current !== 'open' && current !== 'met') return current;
	return clean ? 'met' : 'open';
}

/** Counts a list of (state, how it was met, number) rows, as the database groups them. */
export function countTrace(
	rows: readonly { state: TraceState; metHow: MetHow | null; n: number }[]
): TraceCounts {
	const out: TraceCounts = { total: 0, open: 0, asked: 0, stated: 0, byState: {} };
	for (const r of rows) {
		// A retired line belongs to an older version of its source, so it is history and not part of the count
		if (r.state === 'retired') continue;
		out.total += r.n;
		out.byState[r.state] = (out.byState[r.state] ?? 0) + r.n;
		if (r.state === 'open') out.open += r.n;
		if (r.state === 'asked') out.asked += r.n;
		if (r.state === 'met' && r.metHow === 'stated') out.stated += r.n;
	}
	return out;
}

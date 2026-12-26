// HOW AN ITEM STATUS, A PROJECT COLOUR AND A TIME ARE SHOWN, SHARED BY EVERY BOARD PAGE

// -- TYPES -- //
export type Status = 'PLANNED' | 'IN PROGRESS' | 'IN REVIEW' | 'ON HOLD' | 'COMPLETED' | 'REMOVED';
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'running';

// -- CONSTANTS -- //

export const VIEWS = ['board', 'areas', 'list'] as const;
export type View = (typeof VIEWS)[number];

export const STATUSES: Status[] = [
	'PLANNED',
	'IN PROGRESS',
	'IN REVIEW',
	'ON HOLD',
	'COMPLETED',
	'REMOVED'
];

/** The columns of the board view. REMOVED items live in the trash and the list view, not on the board. */
export const BOARD_COLUMNS: Status[] = [
	'PLANNED',
	'IN PROGRESS',
	'IN REVIEW',
	'ON HOLD',
	'COMPLETED'
];

export const STATUS_TONE: Record<Status, Tone> = {
	PLANNED: 'neutral',
	'IN PROGRESS': 'accent',
	'IN REVIEW': 'warning',
	'ON HOLD': 'neutral',
	COMPLETED: 'success',
	REMOVED: 'danger'
};

/** The dot and the top edge of a status on the board. Fixed status tokens, never the org accent. */
export const STATUS_STYLE: Record<Status, { dot: string; top: string; rail: string }> = {
	PLANNED: { dot: 'bg-muted', top: 'border-t-muted', rail: 'bg-muted' },
	'IN PROGRESS': { dot: 'bg-info', top: 'border-t-info', rail: 'bg-info' },
	'IN REVIEW': { dot: 'bg-warning', top: 'border-t-warning', rail: 'bg-warning' },
	'ON HOLD': { dot: 'bg-hold', top: 'border-t-hold', rail: 'bg-hold' },
	COMPLETED: { dot: 'bg-success', top: 'border-t-success', rail: 'bg-success' },
	REMOVED: { dot: 'bg-danger', top: 'border-t-danger', rail: 'bg-danger' }
};

/**
 * The column widths of the list view, shared by its header and its rows so they line up. A phone (below sm) has no columns: a row is three
 * lines. From sm the columns are reference, title, status and updated; progress joins from lg, made by from xl and area from 2xl, so the
 * title keeps at least 200 px at 768 (640 wide), 1024 (896) and 1280 (1152): 640 - 40 padding - 36 gaps - 352 columns = 212.
 */
export const LIST_COLS = {
	// Room for a stamped reference such as HAPR-20261017-0950-b (about 20 characters in mono); it wraps at its dashes when it must
	ref: 'min-w-0 sm:w-40 sm:shrink-0',
	status: 'sm:w-28 sm:shrink-0',
	progress: 'w-36 shrink-0 max-lg:hidden',
	area: 'w-36 shrink-0 max-2xl:hidden',
	by: 'w-36 shrink-0 max-xl:hidden',
	updated: 'w-20 shrink-0 text-right max-sm:hidden'
};

/** The side padding and the gap between columns, for the header and the rows alike. */
export const LIST_LINE = 'px-5 max-sm:px-4 sm:gap-3 lg:gap-4';

/** A phone shows the list rows three lines tall. The same query and heights drive the row, the header and the virtual list. */
export const LIST_NARROW_QUERY = '(max-width: 639px)';
export const LIST_ROW_HEIGHT = { narrow: 96, wide: 72 } as const;
/** The row height for a screen, from the narrow flag. */
export const listRowHeight = (narrow: boolean) =>
	narrow ? LIST_ROW_HEIGHT.narrow : LIST_ROW_HEIGHT.wide;

// -- FUNCTIONS -- //

/** A status as a person reads it: `In progress`, never all lowercase. */
export const statusLabel = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function ago(value: string | Date, now = Date.now()): string {
	const t = new Date(value).getTime();
	const s = Math.max(0, Math.round((now - t) / 1000));
	if (s < 45) return 'just now';
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
	if (s < 14 * 86_400) return `${Math.round(s / 86_400)} d ago`;
	return new Date(t).toISOString().slice(0, 10);
}

/** The full local date and time for a hover text: "28 Nov 2026, 13:42". */
export const fullDate = (value: string | Date) =>
	new Date(value).toLocaleString('en-GB', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});

/** What each drift warning means, in plain words. The warnings never block anything. */
export const DRIFT_TEXT: Record<string, string> = {
	'planned-with-done-steps': 'Steps are done but the status is still planned.',
	'complete-not-in-review':
		'Every step is done, so the status should be in review. Set it, or add the steps still missing.',
	'in-review-with-open-steps':
		'This item is in review but a step is open. Set it back to in progress if more work is coming.',
	'ready-for-sign-off': 'Every step is closed. It is ready for sign-off.'
};

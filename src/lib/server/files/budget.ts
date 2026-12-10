// THE TEXT BUDGET OF ONE AGENT COPY (AFB-20261210-1641): COUNTED WHILE TEXT IS WRITTEN, NEVER AFTER
// A converter writes its text line by line through a PartWriter, and every line is counted against one budget before it is
// kept. When the budget runs out the converter stops and the copy says truncated, so a small file whose text expands (one long
// shared string repeated in a million cells) can never build a string larger than the budget.

// -- TYPES -- //

/** One readable piece of a document: a page, a slide, a sheet or a heading's section. */
export type Part = { label: string; text: string };

/** What every converter answers. */
export type Converted = { parts: Part[]; emptyParts: string[]; truncated: boolean };

// -- CONSTANTS -- //

/** The most characters one agent copy keeps. */
export const TEXT_BUDGET = 2_000_000;

// -- FUNCTIONS -- //

/** Characters left for one copy. Once a line does not fit, nothing more fits. */
export class TextBudget {
	truncated = false;
	constructor(public left: number = TEXT_BUDGET) {}

	/** True when n more characters fit, and counts them; false (and truncated from then on) when they do not. */
	take(n: number): boolean {
		if (this.truncated || n > this.left) {
			this.truncated = true;
			return false;
		}
		this.left -= n;
		return true;
	}
}

/** Collects the lines of a document into labelled parts, each line counted against the budget before it is kept. */
export class PartWriter {
	private readonly done: Part[] = [];
	private label = '';
	private lines: string[] = [];
	/** Set when a converter skipped content for a reason other than the budget (a row or column cap). */
	cut = false;
	readonly emptyParts: string[] = [];

	constructor(readonly budget: TextBudget) {}

	/** True once the budget ran out: the converter stops reading. */
	get full() {
		return this.budget.truncated;
	}

	/** Starts a new part; the lines written so far go into the one before it. */
	start(label: string) {
		this.flush();
		this.label = label;
	}

	/** Keeps one line when it fits. Answers false when the budget ran out. */
	line(text: string): boolean {
		if (!this.budget.take(text.length + 1)) return false;
		this.lines.push(text);
		return true;
	}

	/** Records the current part as having no text (a scanned page, an empty slide or sheet). */
	markEmpty() {
		// Counted like text, so a file of countless empty slides cannot grow the list without limit
		if (this.budget.take(this.label.length + 1)) this.emptyParts.push(this.label);
	}

	/** The parts written, with `fallback` as the label of unlabelled text before the first part. */
	finish(fallback: string): Converted {
		this.flush(fallback);
		return { parts: this.done, emptyParts: this.emptyParts, truncated: this.full || this.cut };
	}

	private flush(fallback = 'Start') {
		while (this.lines.length && this.lines[this.lines.length - 1] === '') this.lines.pop();
		if (this.lines.length)
			this.done.push({ label: this.label || fallback, text: this.lines.join('\n') });
		this.lines = [];
	}
}

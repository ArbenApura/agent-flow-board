// WHICH LINES OF THE BOARD'S SETUP CHECK ARE SHOWN NOW (AFB-20261227-0929)
// The board says what is out of date. This computer remembers what it showed today, so a person with ten conversations hears it once.
// The file holds hashes and times only: no path, no address and no text.

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// -- TYPES -- //

export type SetupAnswer = {
	say?: unknown;
	lines?: unknown;
};
type Line = { part: string; level: string; key: string; repo: boolean; text: string };

// -- CONSTANTS -- //

const FILE = 'setup-notices.json';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 7 * DAY_MS;
const MAX_LINES = 6;
const MAX_TEXT = 500;
const MAX_SAY = 1000;

// -- FUNCTIONS -- //

/** The lines of an answer that have the expected shape, each on one line and cut to a length. */
function linesOf(answer: SetupAnswer): Line[] {
	if (!Array.isArray(answer.lines)) return [];
	return (answer.lines as unknown[]).slice(0, MAX_LINES).flatMap((raw) => {
		const l = (raw ?? {}) as Record<string, unknown>;
		if (typeof l.key !== 'string' || typeof l.text !== 'string' || !l.text) return [];
		const text = l.text.replace(/\s+/g, ' ').slice(0, MAX_TEXT);
		return [
			{ part: String(l.part), level: String(l.level), key: l.key, repo: l.repo === true, text }
		];
	});
}

/** What was shown and when. A missing or damaged file is an empty one. */
function readShown(file: string): Record<string, number> {
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === 'number')
		);
	} catch {
		return {};
	}
}

/** Written whole beside the old file and moved over it. Two starts at once can lose a mark, which shows a line once more at worst. */
function writeShown(dir: string, shown: Record<string, number>) {
	const temp = join(dir, `${FILE}.${process.pid}.tmp`);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(temp, JSON.stringify(shown), { mode: 0o600 });
		renameSync(temp, join(dir, FILE));
	} catch {
		rmSync(temp, { force: true });
	}
}

/**
 * The lines to show now, marked as shown. A needed line is always shown. An available one is shown once a day for each board and
 * organisation, and for each repo when it is about the repo, and not at all with AFB_UPDATE_NOTICES=off. Never throws.
 */
export function linesToShow(
	answer: SetupAnswer,
	o: {
		dir: string;
		/** The board and the organisation the answer came from. */
		from: string;
		/** The coding tool. Each has skills and a rule file of its own, so only the bridge line is shared between them. */
		tool: string;
		/** The folder of the repo, only hashed. */
		root: string | null;
		off: boolean;
		now?: number;
	}
): string[] {
	try {
		const now = o.now ?? Date.now();
		const shown = readShown(join(o.dir, FILE));
		const kept = Object.fromEntries(
			Object.entries(shown).filter(([, at]) => at <= now && now - at < KEEP_MS)
		);
		let marked = false;
		const out = linesOf(answer).filter((l) => {
			if (l.level === 'needed') return true;
			if (o.off) return false;
			const key = createHash('sha256')
				.update(
					JSON.stringify([
						o.from,
						l.part === 'bridge' ? null : o.tool,
						l.repo ? o.root : null,
						l.key
					])
				)
				.digest('hex')
				.slice(0, 32);
			if (key in kept && now - kept[key] < DAY_MS) return false;
			kept[key] = now;
			marked = true;
			return true;
		});
		if (marked) writeShown(o.dir, kept);
		return out.map((l) => l.text);
	} catch {
		return [];
	}
}

/** The text the agent reads: the board's instruction, then one line for each finding. */
export function noticeForAgent(answer: SetupAnswer, lines: string[]): string {
	const say = typeof answer.say === 'string' ? answer.say.slice(0, MAX_SAY) : '';
	return [say, ...lines.map((l) => `- ${l}`)].filter(Boolean).join('\n');
}

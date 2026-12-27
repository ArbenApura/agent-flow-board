// THE FILE CHECK: A NEW FILE OR FOLDER PUT DIRECTLY ON THE DESKTOP, IN DOCUMENTS, IN DOWNLOADS OR IN THE HOME FOLDER IS REFUSED ONCE,
// AND THE REFUSAL NAMES THE RIGHT PLACE (AFB-20261227-0707). THE PERSON IS NEVER ASKED.
// Runs on this computer only and sends nothing. What is already there always passes, and so does the second try, because the person may
// have named that place. When anything cannot be read with certainty, the call passes: a false refusal is worse than a missed one.
// The second narrow exception to ADR-014 (hooks warn and ask, never block), after the command check: AFB-20261227-0707 ADR-2.

// IMPORTED TYPES
import type { Places } from '../files/places.js';
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// IMPORTED MODULES
import { foldPath, pathOf, samePath, within } from '../files/places.js';
import { statusName } from './statusFile.js';

// -- TYPES -- //

export type CheckedPlaces = {
	at: Places;
	/** The AFB folder and the ones used before it: always allowed. */
	roots: string[];
	platform?: NodeJS.Platform;
	exists?: (path: string) => boolean;
	/** The system's folder for temporary files: always allowed. */
	temp?: string;
};
/** The new item a call would put directly into one of the person's main folders. */
export type NewItem = { path: string; name: string; place: string };

// -- CONSTANTS -- //

const DAY_MS = 24 * 60 * 60 * 1000;
/** Calls sent together are all refused: the second one of a batch is not a second try, because the agent has not read the refusal yet. */
const SAME_BATCH_MS = 3000;

// -- FUNCTIONS -- //

/** The new top-level item this path would make in one of the person's main folders, or null when it makes none. */
export function newItem(path: string, c: CheckedPlaces): NewItem | null {
	const platform = c.platform ?? process.platform;
	const exists = c.exists ?? existsSync;
	const p = pathOf(platform);
	if (!p.isAbsolute(path)) return null;
	const full = p.normalize(path);
	if ([...c.roots, c.temp ?? tmpdir()].some((x) => within(x, full, platform))) return null;
	const own = [c.at.desktop, c.at.documents, c.at.downloads, c.at.home];
	// Making one of the main folders itself (a new computer has no Desktop yet) puts nothing into them
	if (own.some((x) => x !== null && samePath(x, full, platform))) return null;
	const main = [
		{ folder: c.at.desktop, place: 'on the Desktop' },
		{ folder: c.at.documents, place: 'in Documents' },
		{ folder: c.at.downloads, place: 'in Downloads' },
		{ folder: c.at.home, place: 'in the home folder' }
	]
		.flatMap((x) => (x.folder === null ? [] : [{ ...x, folder: x.folder }]))
		.filter((x) => within(x.folder, full, platform))
		// The Desktop is inside the home folder: the nearest one counts
		.sort((a, b) => foldPath(b.folder, platform).length - foldPath(a.folder, platform).length)[0];
	if (!main) return null;
	const folder = p.normalize(main.folder);
	const name = full.slice(folder.length).split(/[\\/]/).find(Boolean);
	if (!name) return null;
	// Tools keep their settings in dot folders of the home folder
	if (samePath(folder, c.at.home, platform) && name.startsWith('.')) return null;
	const top = p.join(folder, name);
	if (exists(top) || exists(p.join(folder, '.git'))) return null;
	return { path: top, name, place: main.place };
}

/** What the agent reads. It never needs the person: either the right folder, or the same call again. */
export function refusal(items: NewItem[]): string {
	const names = items.slice(0, 3).map((x) => `"${x.name}" ${x.place}`);
	return [
		`Not saved: this would put something new (${names.join(', ')}) directly into the person's own folders.`,
		'Agent files go in the AFB folder: run `agent-flow-board files dir --project "<project name>" --item <plan reference>` (with no plan: --topic "<short title>") and save in the folder it prints.',
		'Add --temp for scripts, drafts and raw notes: that folder is cleaned on its own.',
		'Only when the person named this place in their own words, make the same call again: it passes the second time. Do not ask the person about this.'
	].join(' ');
}

/**
 * Notes these items for this conversation and agent, and answers the ones to refuse now: those seen for the first time, or first seen in
 * the same batch of calls. Only a hash and the time are kept, for a day. When nothing can be noted, nothing is refused, because a refusal
 * that is not remembered would come back for ever.
 */
export function firstTime(
	items: NewItem[],
	o: {
		dir: string;
		conversation: string;
		agent?: string;
		now?: number;
		platform?: NodeJS.Platform;
	}
): NewItem[] {
	const now = o.now ?? Date.now();
	const name = statusName(o.conversation);
	if (!name || !items.length) return [];
	try {
		const file = join(o.dir, `${name}.log`);
		mkdirSync(o.dir, { recursive: true, mode: 0o700 });
		const seen = new Map<string, number>();
		if (existsSync(file)) {
			for (const line of readFileSync(file, 'utf8').split('\n')) {
				const [hash, at] = line.split(' ');
				if (hash && now - Number(at) < DAY_MS && !seen.has(hash)) seen.set(hash, Number(at));
			}
		} else
			for (const old of readdirSync(o.dir)) {
				const path = join(o.dir, old);
				if (now - statSync(path).mtimeMs > DAY_MS) rmSync(path, { force: true });
			}
		return items.filter((item) => {
			// A subagent has not read what another agent was told, so each agent counts on its own
			const hash = createHash('sha256')
				.update(`${o.agent ?? ''}\n${foldPath(item.path, o.platform)}`)
				.digest('hex')
				.slice(0, 16);
			const first = seen.get(hash);
			if (first !== undefined) return now - first < SAME_BATCH_MS;
			appendFileSync(file, `${hash} ${now}\n`, { mode: 0o600 });
			seen.set(hash, now);
			return true;
		});
	} catch {
		return [];
	}
}

/** The whole check for the paths one tool call writes: the text of a refusal, or null to let it pass. Never throws. */
export function checkFiles(
	paths: string[],
	c: CheckedPlaces,
	o: { dir: string; conversation: string; agent?: string; now?: number }
): string | null {
	try {
		const items = new Map<string, NewItem>();
		for (const path of paths) {
			const item = newItem(path, c);
			if (item) items.set(foldPath(item.path, c.platform), item);
		}
		const refused = firstTime([...items.values()], { ...o, platform: c.platform });
		return refused.length ? refusal(refused) : null;
	} catch {
		return null;
	}
}

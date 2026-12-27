// WHERE THE PERSON'S OWN FOLDERS ARE, AND WHERE AGENT FILES GO, ON WINDOWS, MACOS AND LINUX (AFB-20261227-0707)
// Local only: nothing here asks the board or sends anything. The system is asked at most once a day, so a hook that runs before every
// tool call never starts a system program each time.

// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
// IMPORTED MODULES
import { configDir } from '../tokenStore.js';

// -- TYPES -- //

/** The person's own folders. `documents` is null on a computer that has none (a server, a container). */
export type Places = {
	home: string;
	desktop: string;
	documents: string | null;
	downloads: string;
};
export type FileSettings = {
	/** The AFB folder: every project folder is inside it. */
	root: string;
	/** How many days a temporary file stays after its last change. */
	keepDays: number;
	/** AFB folders used before, still cleaned after the folder was moved. */
	previous: string[];
};
export type System = {
	platform: NodeJS.Platform;
	env: Record<string, string | undefined>;
	home: string;
	/** Runs a system program and answers its output, or null when it fails. */
	run: (program: string, args: string[]) => string | null;
	exists: (path: string) => boolean;
};

// -- CONSTANTS -- //

export const KEEP_DAYS = 30;
const MAX_KEEP_DAYS = 3650;
const MAX_PREVIOUS = 10;
const PLACES_FRESH_MS = 24 * 60 * 60 * 1000;
const SETTINGS_FILE = 'files.json';
const PLACES_FILE = 'files-places.json';
/**
 * Asks Windows for the three folders, one a line. Through PowerShell and in UTF-8, because `reg query` writes in the old code page of the
 * console and breaks a folder name with an accent. Windows gives the Downloads folder an id instead of a name.
 */
const WINDOWS_FOLDERS = [
	'[Console]::OutputEncoding = [Text.Encoding]::UTF8',
	"'desktop=' + [Environment]::GetFolderPath('Desktop')",
	"'documents=' + [Environment]::GetFolderPath('MyDocuments')",
	"'downloads=' + (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders').'{374DE290-123F-4565-9164-39C4925E467B}'"
].join('; ');

// -- FUNCTIONS -- //

/** The path rules of a system, so the Windows rules can be tested on Linux and the other way round. */
export const pathOf = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix);

/** This computer. */
export function thisSystem(): System {
	return {
		platform: process.platform,
		env: process.env,
		home: homedir(),
		run: (program, args) => {
			try {
				return execFileSync(program, args, {
					encoding: 'utf8',
					timeout: 6000,
					windowsHide: true,
					stdio: ['ignore', 'pipe', 'ignore']
				});
			} catch {
				return null;
			}
		},
		exists: existsSync
	};
}

/** One folder of the Windows answer. */
function windowsFolder(text: string | null, name: string): string | null {
	const line = text?.split(/\r?\n/).find((x) => x.startsWith(`${name}=`));
	const at = line?.slice(name.length + 1).trim();
	return at && win32.isAbsolute(at) && !at.includes('%') ? win32.normalize(at) : null;
}

/** One folder of the Linux user folders. The program answers the home folder itself when that folder is switched off. */
function linuxFolder(sys: System, name: string): string | null {
	const said = sys.run('xdg-user-dir', [name])?.trim();
	if (!said || !posix.isAbsolute(said)) return null;
	const at = posix.normalize(said);
	return at.replace(/\/+$/, '') === sys.home.replace(/\/+$/, '') ? null : at;
}

/** Asks the system for the person's folders. Falls back to the usual names in the home folder. */
export function findPlaces(sys: System): Places {
	const p = pathOf(sys.platform);
	const usual = (name: string) => p.join(sys.home, name);
	let desktop: string | null = null;
	let documents: string | null = null;
	let downloads: string | null = null;
	if (sys.platform === 'win32') {
		const text = sys.run(
			`${sys.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
			['-NoProfile', '-NonInteractive', '-Command', WINDOWS_FOLDERS]
		);
		desktop = windowsFolder(text, 'desktop');
		documents = windowsFolder(text, 'documents');
		downloads = windowsFolder(text, 'downloads');
	} else if (sys.platform !== 'darwin') {
		desktop = linuxFolder(sys, 'DESKTOP');
		documents = linuxFolder(sys, 'DOCUMENTS');
		downloads = linuxFolder(sys, 'DOWNLOAD');
	}
	const docs = documents ?? usual('Documents');
	return {
		home: sys.home,
		desktop: desktop ?? usual('Desktop'),
		documents: sys.exists(docs) ? docs : null,
		downloads: downloads ?? usual('Downloads')
	};
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function readJson(file: string): Record<string, unknown> {
	try {
		const read: unknown = JSON.parse(readFileSync(file, 'utf8'));
		return read && typeof read === 'object' && !Array.isArray(read)
			? (read as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

/** The person's folders, asked from the system at most once a day and kept in the bridge's own folder. */
export function places(sys = thisSystem(), dir = configDir(), now = Date.now()): Places {
	const file = join(dir, PLACES_FILE);
	const kept = readJson(file);
	const age = now - Number(kept.at);
	if (
		age >= 0 &&
		age < PLACES_FRESH_MS &&
		kept.home === sys.home &&
		isText(kept.desktop) &&
		isText(kept.downloads) &&
		(kept.documents === null || isText(kept.documents))
	)
		return {
			home: sys.home,
			desktop: kept.desktop,
			documents: kept.documents,
			downloads: kept.downloads
		};
	let answered = true;
	const found = findPlaces({
		...sys,
		run: (program, args) => {
			const said = sys.run(program, args);
			if (said === null) answered = false;
			return said;
		}
	});
	// A Windows that did not answer is asked again: the usual names may be wrong for a whole day otherwise
	if (sys.platform === 'win32' && !answered) return found;
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(file, JSON.stringify({ at: now, ...found }), { mode: 0o600 });
	} catch {
		/* Not kept: the next call asks the system again */
	}
	return found;
}

/** The AFB folder when the person chose none: in Documents, or in the home folder of a computer with no Documents. */
export function defaultRoot(at: Places, platform: NodeJS.Platform = process.platform): string {
	return pathOf(platform).join(at.documents ?? at.home, 'AFB');
}

const validDays = (v: unknown): v is number =>
	typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_KEEP_DAYS;

/** The settings of this computer. A missing or damaged file, or a value that makes no sense, means the default. */
export function readSettings(
	at: Places,
	dir = configDir(),
	platform: NodeJS.Platform = process.platform
): FileSettings {
	const p = pathOf(platform);
	const kept = readJson(join(dir, SETTINGS_FILE));
	return {
		root: isText(kept.root) && p.isAbsolute(kept.root) ? kept.root : defaultRoot(at, platform),
		keepDays: validDays(kept.keepDays) ? kept.keepDays : KEEP_DAYS,
		previous: Array.isArray(kept.previous)
			? kept.previous.filter((x): x is string => isText(x) && p.isAbsolute(x))
			: []
	};
}

/** Whether two paths are the same place. Windows and macOS do not tell upper and lower case apart. */
export function samePath(
	a: string,
	b: string,
	platform: NodeJS.Platform = process.platform
): boolean {
	return foldPath(a, platform) === foldPath(b, platform);
}

/** A path as it is compared: normal form, no slash at the end, one case where the system does not tell cases apart. */
export function foldPath(path: string, platform: NodeJS.Platform = process.platform): string {
	const p = pathOf(platform);
	const at = p.normalize(path);
	const cut = at.length > p.parse(at).root.length ? at.replace(/[\\/]+$/, '') : at;
	return platform === 'win32' || platform === 'darwin' ? cut.toLowerCase() : cut;
}

/** True when `path` is `folder` or inside it, by name only (no disk is read). */
export function within(
	folder: string,
	path: string,
	platform: NodeJS.Platform = process.platform
): boolean {
	const p = pathOf(platform);
	const a = foldPath(folder, platform);
	const b = foldPath(path, platform);
	return a === b || b.startsWith(a.endsWith(p.sep) ? a : a + p.sep);
}

/** Changes the settings. The AFB folder it moves away from is remembered, so its temporary files are still cleaned. */
export function writeSettings(
	change: { root?: string; keepDays?: number },
	at: Places,
	dir = configDir(),
	platform: NodeJS.Platform = process.platform
): FileSettings {
	const p = pathOf(platform);
	const old = readSettings(at, dir, platform);
	const next: FileSettings = { ...old };
	if (change.keepDays !== undefined) {
		if (!validDays(change.keepDays))
			throw new Error(`--keep-days takes a whole number from 1 to ${MAX_KEEP_DAYS}.`);
		next.keepDays = change.keepDays;
	}
	if (change.root !== undefined) {
		if (!p.isAbsolute(change.root))
			throw new Error('Name the AFB folder with its full path, for example a folder in Documents.');
		const root = p.normalize(change.root);
		// The AFB folder is a folder of its own: a sweep never works in the whole of Documents, a drive or the home folder
		const own = [at.home, at.desktop, at.documents, at.downloads, p.parse(root).root];
		if (own.some((x) => x !== null && samePath(x, root, platform)))
			throw new Error('Name a folder of its own for AFB, not one of your own main folders.');
		next.root = root;
		next.previous = [old.root, ...old.previous]
			.filter((x, i, all) => all.findIndex((y) => samePath(x, y, platform)) === i)
			.filter((x) => !samePath(x, root, platform))
			.slice(0, MAX_PREVIOUS);
	}
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
	return next;
}

/** The real place behind any link on a path, or null when it is not there. */
export function realOf(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

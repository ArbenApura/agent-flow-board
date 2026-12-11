// RULES SYNC (AFB-20261211-0641): yarn rules:sync
// CLAUDE.md is the only place the repo rulebook is edited. AGENTS.md, the file Codex, Gemini CLI and Antigravity read, is a
// tracked copy of it, so every checkout and every harness gets the same rules. An AGENTS.md that is still a link (the old
// setup pointed it at an absolute path on one machine) is unlinked first: never written through, never removed recursively.

// IMPORTED DEP-MODULES
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// -- TYPES -- //

export type SyncResult = 'written' | 'unchanged';

// -- FUNCTIONS -- //

/** The text with Windows line endings made plain, so a checkout with autocrlf compares equal. */
export function normaliseEol(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

/** Writes AGENTS.md as a copy of CLAUDE.md in the given folder. */
export function syncRules(root: string): SyncResult {
	const source = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
	const target = join(root, 'AGENTS.md');
	let stat: ReturnType<typeof lstatSync> | null;
	try {
		stat = lstatSync(target);
	} catch {
		stat = null;
	}
	// A link is removed on its own (unlinkSync never follows it), so the write below cannot land in CLAUDE.md
	if (stat?.isSymbolicLink()) unlinkSync(target);
	else if (stat?.isFile() && normaliseEol(readFileSync(target, 'utf8')) === normaliseEol(source))
		return 'unchanged';
	writeFileSync(target, source, 'utf8');
	return 'written';
}

// -- RUN -- //

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	console.log(`AGENTS.md ${syncRules(process.cwd())}`);
}

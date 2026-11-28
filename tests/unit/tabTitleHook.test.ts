// THE LOCAL HOOK THAT NAMES THE CLAUDE CODE TAB FROM THE displayTitle OF work_start

// IMPORTED DEP-MODULES
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// -- TYPES -- //

type Hook = {
	latestTitle: (text: string) => string | null;
	titleLine: (input: Record<string, unknown>, dir: string) => string | null;
};

// -- CONSTANTS -- //

// .claude/ is gitignored, so a clone without the local hook skips these tests
const SCRIPT = resolve('.claude/hooks/afb-tab-title.mjs');
const HOOK: Hook | null = existsSync(SCRIPT)
	? ((await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href)) as Hook)
	: null;

const TITLE = 'TAB_TITLE: AFB-20261128-2319';

// The work_start reply sits inside the transcript as escaped JSON
const TRANSCRIPT = `{"type":"user","content":"{\\"displayTitle\\":\\"${TITLE}\\",\\"ref\\":\\"AFB-20261128-2319\\"}"}\n`;

// -- STATES -- //

let dir = '';
let transcript = '';

// -- FUNCTIONS -- //

function latestTitle(text: string) {
	return HOOK ? HOOK.latestTitle(text) : null;
}

function titleLine(value: Record<string, unknown>, at: string) {
	return HOOK ? HOOK.titleLine(value, at) : null;
}

function input(event: string, source?: string, session = 's-1') {
	return { hook_event_name: event, source, session_id: session, transcript_path: transcript };
}

function sent(line: string | null) {
	return line ? JSON.parse(line).hookSpecificOutput : null;
}

// -- LIFECYCLES -- //

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'afb-tab-title-'));
	transcript = join(dir, 'transcript.jsonl');
	writeFileSync(transcript, TRANSCRIPT);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!HOOK)('afb-tab-title hook', () => {
	it('reads the last displayTitle of the transcript', () => {
		expect(latestTitle(TRANSCRIPT + TRANSCRIPT.replace('2319', '2320'))).toBe(
			'TAB_TITLE: AFB-20261128-2320'
		);
		expect(latestTitle('no title here')).toBeNull();
	});

	it('forces the title on SessionStart resume and fork', () => {
		for (const source of ['resume', 'fork']) {
			const out = sent(titleLine(input('SessionStart', source, `s-${source}`), dir));
			expect(out).toEqual({ hookEventName: 'SessionStart', sessionTitle: TITLE });
		}
	});

	it('sends nothing on SessionStart startup, compact or clear', () => {
		for (const source of ['startup', 'compact', 'clear'])
			expect(titleLine(input('SessionStart', source, `s-${source}`), dir)).toBeNull();
	});

	it('sends a new title once on UserPromptSubmit, then stays quiet', () => {
		expect(sent(titleLine(input('UserPromptSubmit'), dir))).toEqual({
			hookEventName: 'UserPromptSubmit',
			sessionTitle: TITLE
		});
		expect(titleLine(input('UserPromptSubmit'), dir)).toBeNull();
	});
});

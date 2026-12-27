// THE RECYCLE BIN AND THE TRASH: WHAT IS NOT CERTAIN STAYS, AND NOTHING IS DELETED FOR GOOD (AFB-20261227-0707)

// IMPORTED TYPES
import type { TrashSystem } from './trash.js';
// IMPORTED DEP-MODULES
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { toTrash, WINDOWS_SCRIPT } from './trash.js';

// -- STATES -- //

let home = '';

// -- FUNCTIONS -- //

const file = (name: string) => {
	const at = join(home, name);
	writeFileSync(at, 'draft');
	return at;
};
const system = (over: Partial<TrashSystem>): TrashSystem => ({
	platform: 'linux',
	env: {},
	home,
	run: () => ({ status: 1, stdout: '' }),
	...over
});

// -- LIFECYCLES -- //

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'afb-trash-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('Windows', () => {
	it('gives the paths as data on stdin, never in the command', () => {
		const path = file("a'; Remove-Item x.txt");
		let seen: { args: string[]; input?: string } = { args: [] };
		toTrash(
			[{ path, size: 5 }],
			system({
				platform: 'win32',
				run: (_p, args, input) => {
					seen = { args, input };
					return { status: 0, stdout: '' };
				}
			})
		);
		const script = Buffer.from(seen.args.at(-1) ?? '', 'base64').toString('utf16le');
		expect(script).toBe(WINDOWS_SCRIPT);
		expect(JSON.parse(Buffer.from(seen.input ?? '', 'base64').toString('utf8'))).toEqual([
			{ path, size: 5 }
		]);
	});

	it('keeps the file and says why for each case in which Windows would delete for good', () => {
		const paths = ['a', 'b', 'c', 'd', 'e'].map(file);
		const words = ['not-local', 'bin-off', 'too-large', 'bin-unknown', 'refused'];
		const did = toTrash(
			paths.map((path) => ({ path, size: 1 })),
			system({
				platform: 'win32',
				run: () => ({ status: 0, stdout: words.map((w, i) => `${i} ${w}`).join('\r\n') })
			})
		);
		expect(did.every((x) => !x.ok && x.reason)).toBe(true);
		expect(new Set(did.map((x) => x.reason)).size).toBe(5);
		expect(paths.every((p) => existsSync(p))).toBe(true);
	});

	it('does not believe an ok for a file that is still there, or a script that said nothing', () => {
		const path = file('a.txt');
		for (const stdout of ['0 ok', '', 'some error text'])
			expect(
				toTrash(
					[{ path, size: 1 }],
					system({ platform: 'win32', run: () => ({ status: 0, stdout }) })
				)[0].ok
			).toBe(false);
	});

	it('looks at every one of those cases before it calls the shell', () => {
		const call = WINDOWS_SCRIPT.indexOf('SendToRecycleBin');
		for (const check of [
			"if ($off) { $why = 'bin-off' }",
			"-ne 'Fixed') { $why = 'not-local' }",
			"{ $why = 'bin-unknown' }",
			"if ($bin.NukeOnDelete) { $why = 'bin-off' }",
			"$bin.MaxCapacity * 1MB)) { $why = 'too-large' }",
			"catch { $why = 'in-use'; break }"
		]) {
			expect(WINDOWS_SCRIPT.indexOf(check), check).toBeGreaterThan(-1);
			expect(WINDOWS_SCRIPT.indexOf(check), check).toBeLessThan(call);
		}
	});

	it('keeps a folder with a path that is too long, without asking the shell', () => {
		const path = file('a.txt');
		let asked = 0;
		const did = toTrash(
			[{ path, size: 1, longest: 300 }],
			system({
				platform: 'win32',
				run: () => {
					asked++;
					return { status: 0, stdout: '0 ok' };
				}
			})
		);
		expect(asked).toBe(0);
		expect(did[0].reason).toContain('too long');
	});
});

describe('Linux', () => {
	it('uses gio first', () => {
		const path = file('a.txt');
		const did = toTrash(
			[{ path, size: 1 }],
			system({
				run: (program, args) => {
					expect([program, ...args]).toEqual(['gio', 'trash', path]);
					rmSync(path);
					return { status: 0, stdout: '' };
				}
			})
		);
		expect(did).toEqual([{ path, ok: true }]);
	});

	it('else fills the standard Trash, with a note each, and two files of one name are both kept', () => {
		const now = new Date(2026, 11, 27, 9, 5, 3);
		for (let n = 0; n < 2; n++) {
			const path = file('my report.txt');
			expect(toTrash([{ path, size: 1 }], system({}), now)[0].ok).toBe(true);
			expect(existsSync(path)).toBe(false);
		}
		const trash = join(home, '.local', 'share', 'Trash');
		expect(readdirSync(join(trash, 'files')).sort()).toEqual(['my report.2.txt', 'my report.txt']);
		const note = readFileSync(join(trash, 'info', 'my report.txt.trashinfo'), 'utf8');
		expect(note).toMatch(
			/^\[Trash Info\]\nPath=\S*my%20report\.txt\nDeletionDate=2026-12-27T09:05:03\n$/
		);
	});

	it('moves a whole folder', () => {
		const path = join(home, 'run');
		mkdirSync(join(path, 'raw'), { recursive: true });
		writeFileSync(join(path, 'raw', 'a.txt'), 'x');
		expect(toTrash([{ path, size: 1 }], system({}))[0].ok).toBe(true);
		expect(existsSync(join(home, '.local', 'share', 'Trash', 'files', 'run', 'raw', 'a.txt'))).toBe(
			true
		);
	});
});

describe('macOS', () => {
	it('asks Finder with the path as an argument, and keeps the file when Finder says no', () => {
		const path = file('a "quoted" name.txt'.replace(/"/g, "'"));
		const seen: string[][] = [];
		const did = toTrash(
			[{ path, size: 1 }],
			system({
				platform: 'darwin',
				run: (program, args) => {
					seen.push([program, ...args]);
					return { status: 1, stdout: '' };
				}
			})
		);
		expect(seen.at(-1)?.[0]).toBe('/usr/bin/osascript');
		expect(seen.at(-1)?.at(-1)).toBe(path);
		expect(did[0].ok).toBe(false);
		expect(existsSync(path)).toBe(true);
	});
});

// THE FILE CHECK: WHAT IS REFUSED ONCE, AND EVERYTHING THAT MUST PASS (AFB-20261227-0707)

// IMPORTED TYPES
import type { CheckedPlaces } from './fileCheck.js';
// IMPORTED DEP-MODULES
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { checkFiles, newItem } from './fileCheck.js';

// -- CONSTANTS -- //

const CONVERSATION = '11111111-2222-3333-4444-555555555555';
const LINUX: CheckedPlaces = {
	at: {
		home: '/home/ann',
		desktop: '/home/ann/Desktop',
		documents: '/home/ann/Documents',
		downloads: '/home/ann/Downloads'
	},
	roots: ['/home/ann/Documents/AFB'],
	platform: 'linux',
	temp: '/tmp',
	exists: (p) =>
		['/home/ann/Desktop/shop', '/home/ann/projects', '/home/ann/Documents/notes.md'].includes(p)
};
const WINDOWS: CheckedPlaces = {
	at: {
		home: 'C:\\Users\\Ann',
		desktop: 'D:\\Cloud\\Desktop',
		documents: 'C:\\Users\\Ann\\Documents',
		downloads: 'C:\\Users\\Ann\\Downloads'
	},
	roots: ['C:\\Users\\Ann\\Documents\\AFB'],
	platform: 'win32',
	temp: 'C:\\Users\\Ann\\AppData\\Local\\Temp',
	exists: (p) => p === 'C:\\Users\\Ann\\AppData'
};

// -- STATES -- //

let dir = '';

// -- LIFECYCLES -- //

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'afb-filecheck-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('what counts as a new item', () => {
	it('is a new file or folder directly in one of the four main folders', () => {
		expect(newItem('/home/ann/Desktop/run/raw/a.png', LINUX)).toEqual({
			path: '/home/ann/Desktop/run',
			name: 'run',
			place: 'on the Desktop'
		});
		expect(newItem('/home/ann/Documents/report.md', LINUX)?.place).toBe('in Documents');
		expect(newItem('/home/ann/Downloads/x.zip', LINUX)?.place).toBe('in Downloads');
		expect(newItem('/home/ann/out.txt', LINUX)?.place).toBe('in the home folder');
	});

	it('is nothing in a folder or file that is there, the AFB folder, the temp folder or anywhere else', () => {
		for (const path of [
			'/home/ann/Desktop/shop/src/new.ts',
			'/home/ann/projects/new/readme.md',
			'/home/ann/Documents/notes.md',
			'/home/ann/Documents/AFB/Shop/x/report.md',
			'/home/ann/Documents/AFB',
			'/home/ann/.config/tool/settings.json',
			'/home/ann/Desktop',
			'/tmp/x',
			'/srv/app/x',
			'relative/x'
		])
			expect(newItem(path, LINUX), path).toBeNull();
	});

	it('is nothing in a main folder that is a repository itself', () => {
		expect(
			newItem('/home/ann/dotfile', { ...LINUX, exists: (p) => p === '/home/ann/.git' })
		).toBeNull();
	});

	it('knows moved folders, both slashes and any letter case on Windows', () => {
		expect(newItem('d:/cloud/desktop/Run 1/a.txt', WINDOWS)?.name).toBe('Run 1');
		expect(newItem('C:\\Users\\Ann\\AppData\\Local\\Temp\\x.txt', WINDOWS)).toBeNull();
		expect(newItem('c:\\users\\ann\\documents\\afb\\Shop\\x.txt', WINDOWS)).toBeNull();
		expect(newItem('C:\\work\\x.txt', WINDOWS)).toBeNull();
	});
});

describe('refusing once', () => {
	const ask = (path: string, now: number, agent?: string, conversation = CONVERSATION) =>
		checkFiles([path], LINUX, { dir, conversation, agent, now });

	it('refuses the first try with the right place, and lets the second one pass', () => {
		const said = ask('/home/ann/Desktop/run/a.txt', 1000);
		expect(said).toContain('"run" on the Desktop');
		expect(said).toContain('agent-flow-board files dir');
		// Another file of the same new folder is the same item
		expect(ask('/home/ann/Desktop/run/b.txt', 60_000)).toBeNull();
		expect(ask('/home/ann/Desktop/other', 60_000)).not.toBeNull();
	});

	it('refuses every call of one batch, because the refusal was not read yet', () => {
		expect(ask('/home/ann/Desktop/run/a.txt', 1000)).not.toBeNull();
		expect(ask('/home/ann/Desktop/run/b.txt', 1200)).not.toBeNull();
		expect(ask('/home/ann/Desktop/run/a.txt', 9000)).toBeNull();
	});

	it('counts each agent and each conversation on its own', () => {
		expect(ask('/home/ann/x.txt', 1000)).not.toBeNull();
		expect(ask('/home/ann/x.txt', 9000, 'helper-1')).not.toBeNull();
		expect(ask('/home/ann/x.txt', 9000, undefined, `${CONVERSATION}-b`)).not.toBeNull();
	});

	it('forgets after a day', () => {
		const day = 24 * 60 * 60 * 1000;
		expect(ask('/home/ann/x.txt', 1000)).not.toBeNull();
		expect(ask('/home/ann/x.txt', 1000 + day)).not.toBeNull();
	});

	it('keeps no path on disk', () => {
		ask('/home/ann/secret-plan.txt', 1000);
		const [file] = readdirSync(dir);
		expect(readFileSync(join(dir, file), 'utf8')).toMatch(/^[0-9a-f]{16} 1000\n$/);
	});

	it('never refuses when it cannot remember, or does not know the conversation', () => {
		writeFileSync(join(dir, 'file'), '');
		expect(
			checkFiles(['/home/ann/x.txt'], LINUX, {
				dir: join(dir, 'file'),
				conversation: CONVERSATION
			})
		).toBeNull();
		expect(ask('/home/ann/x.txt', 1000, undefined, '../x')).toBeNull();
	});
});

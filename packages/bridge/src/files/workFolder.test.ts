// THE FOLDER OF ONE PIECE OF WORK: ONE PLAN, ONE FOLDER, AND NAMES EVERY SYSTEM TAKES (AFB-20261227-0707)

// IMPORTED DEP-MODULES
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	findPlanFolder,
	MARKER,
	projectFrom,
	safeName,
	tempFolder,
	workFolder
} from './workFolder.js';

// -- CONSTANTS -- //

const ITEM = 'PRJ-20261017-0520';
const DAY = new Date(2026, 11, 27, 9, 30);

// -- STATES -- //

let root = '';

// -- LIFECYCLES -- //

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'afb-work-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('safe names', () => {
	it('takes out what a system refuses', () => {
		expect(safeName('Q3: price/tax "check"?')).toBe('Q3 price tax check');
		expect(safeName('..\\..\\etc')).toBe('etc');
		expect(safeName('  report. ')).toBe('report');
		expect(safeName('CON')).toBe('CON files');
		expect(safeName('nul.txt')).toBe('nul files');
		expect(safeName('***')).toBe('');
	});

	it('cuts a long title between whole characters', () => {
		const name = safeName('😀'.repeat(200));
		expect([...name]).toHaveLength(45);
		expect([...safeName('a'.repeat(200))]).toHaveLength(72);
		expect(name).not.toContain('\ufffd');
	});
});

describe('the folder of a plan', () => {
	it('is the same for every session, whatever title or project name it gives', () => {
		const first = workFolder(root, { project: 'Shop', item: ITEM, title: 'Landing QA' });
		expect(basename(first)).toBe(`${ITEM} Landing QA`);
		expect(workFolder(root, { project: 'Shop', item: ITEM, title: 'New title' })).toBe(first);
		expect(workFolder(root, { project: 'PRJ', item: ITEM })).toBe(first);
		expect(readdirSync(root)).toEqual(['Shop']);
	});

	it('does not take a longer reference for the same plan', () => {
		const letter = workFolder(root, { project: 'Shop', item: `${ITEM}-b`, title: 'Other' });
		expect(findPlanFolder(root, ITEM)).toBeNull();
		expect(workFolder(root, { project: 'Shop', item: ITEM })).not.toBe(letter);
	});

	it('refuses a reference that is not one, so it can never name a path', () => {
		for (const item of ['../x', 'PRJ', '', 'prj-20261017-0520'])
			expect(() => workFolder(root, { project: 'Shop', item })).toThrow(/plan reference/);
	});
});

describe('work with no plan', () => {
	it('is named by the day and the topic, and two topics get two folders', () => {
		const a = workFolder(root, { project: 'Shop', topic: 'Price check' }, DAY);
		const b = workFolder(root, { project: 'shop', topic: 'Tax check' }, DAY);
		expect(basename(a)).toBe('2026-12-27 Price check');
		expect(basename(b)).toBe('2026-12-27 Tax check');
		expect(readdirSync(root)).toEqual(['Shop']);
		expect(workFolder(root, { project: 'Shop', topic: 'Price check' }, DAY)).toBe(a);
	});

	it('asks for a topic, and makes nothing without one', () => {
		expect(() => workFolder(root, { project: 'Shop' })).toThrow(/--topic/);
		expect(() => workFolder(root, { project: '...', topic: 'x' })).toThrow(/project/);
		expect(readdirSync(root)).toEqual([]);
	});
});

describe('the folder for temporary files', () => {
	it('is marked when AFB made it, and never when it was there before', () => {
		const a = workFolder(root, { project: 'Shop', topic: 'A' }, DAY);
		expect(existsSync(join(tempFolder(a), MARKER))).toBe(true);
		const b = workFolder(root, { project: 'Shop', topic: 'B' }, DAY);
		mkdirSync(join(b, '_temp'));
		writeFileSync(join(b, '_temp', 'mine.txt'), 'x');
		expect(existsSync(join(tempFolder(b), MARKER))).toBe(false);
	});
});

describe('the project when nobody names one', () => {
	it('is the working folder outside a repository', () => {
		const at = join(root, 'price-tool');
		mkdirSync(at);
		expect(projectFrom(at)).toBe('price-tool');
	});

	it('is the main repository, also from a folder inside it', () => {
		const at = join(root, 'shop');
		mkdirSync(join(at, 'src'), { recursive: true });
		mkdirSync(join(at, '.git', 'objects'), { recursive: true });
		mkdirSync(join(at, '.git', 'refs'));
		writeFileSync(join(at, '.git', 'HEAD'), 'ref: refs/heads/main\n');
		expect(projectFrom(join(at, 'src'))).toBe('shop');
	});
});

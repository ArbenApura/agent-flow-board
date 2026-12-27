// THE CLEANUP TOUCHES ONLY OLD FILES IN A MARKED _temp FOLDER (AFB-20261227-0707)
// The clock is moved forward instead of the files' times back: a file's arrival time cannot be set, and that is the point of the rule.

// IMPORTED DEP-MODULES
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { realOf } from './places.js';
import { dueIn, filesSweepDue, sweepFiles } from './sweep.js';
import { MARKER, tempFolder, workFolder } from './workFolder.js';

// -- CONSTANTS -- //

const DAY = 24 * 60 * 60 * 1000;

// -- STATES -- //

let base = '';
let root = '';
let work = '';
let temp = '';

// -- FUNCTIONS -- //

const later = (days: number) => Date.now() + days * DAY;
const due = (days: number) => dueIn(root, 30, later(days)).map((x) => x.path);

// -- LIFECYCLES -- //

beforeEach(() => {
	base = realOf(mkdtempSync(join(tmpdir(), 'afb-sweep-'))) ?? '';
	root = join(base, 'AFB');
	work = workFolder(root, { project: 'Shop', topic: 'Price check' });
	temp = tempFolder(work);
	writeFileSync(join(work, 'report.txt'), 'finished');
	writeFileSync(join(temp, 'draft.txt'), 'draft');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('what is due', () => {
	it('is a temporary file past its days, and never the marker or a finished file', () => {
		expect(due(29)).toEqual([]);
		expect(due(31)).toEqual([join(temp, 'draft.txt')]);
	});

	it('is not an old file that arrived today', () => {
		const old = new Date(Date.now() - 400 * DAY);
		utimesSync(join(temp, 'draft.txt'), old, old);
		expect(due(1)).toEqual([]);
	});

	it('is a folder as a whole, and only when nothing in it is newer', () => {
		mkdirSync(join(temp, 'unzipped', 'deep'), { recursive: true });
		writeFileSync(join(temp, 'unzipped', 'deep', 'a.txt'), 'a');
		expect(due(31).sort()).toEqual([join(temp, 'draft.txt'), join(temp, 'unzipped')]);
		const soon = new Date(later(20));
		utimesSync(join(temp, 'unzipped', 'deep', 'a.txt'), soon, soon);
		expect(due(31)).toEqual([join(temp, 'draft.txt')]);
	});

	it('is nothing in a _temp folder without the marker, or outside a piece of work', () => {
		rmSync(join(temp, MARKER));
		mkdirSync(join(root, '_temp'));
		writeFileSync(join(root, '_temp', MARKER), '');
		writeFileSync(join(root, '_temp', 'x.txt'), 'x');
		expect(due(400)).toEqual([]);
	});

	it('is nothing behind a link, and never a link', () => {
		const outside = join(base, 'mine');
		mkdirSync(join(outside, '_temp'), { recursive: true });
		writeFileSync(join(outside, '_temp', MARKER), '');
		writeFileSync(join(outside, '_temp', 'keep.txt'), 'x');
		// A junction needs no special right on Windows; elsewhere the type is ignored
		symlinkSync(outside, join(root, 'Shop', 'linked'), 'junction');
		symlinkSync(outside, join(temp, 'linked'), 'junction');
		expect(due(400)).toEqual([join(temp, 'draft.txt')]);
	});

	it('is nothing when the AFB folder is not there', () => {
		expect(dueIn(join(base, 'none'), 30)).toEqual([]);
	});
});

describe('a sweep', () => {
	it('moves nothing in a dry run, and reports what the Trash did not take', () => {
		const settings = { root, keepDays: 30, previous: [] };
		let asked = 0;
		const trash = (items: { path: string }[]) => {
			asked++;
			return items.map(({ path }) => ({ path, ok: false, reason: 'the bin is off' }));
		};
		const dry = sweepFiles(settings, { dryRun: true, now: later(31), trash });
		expect(asked).toBe(0);
		expect(dry.kept.map((x) => x.path)).toEqual([join(temp, 'draft.txt')]);
		const did = sweepFiles(settings, { now: later(31), trash });
		expect(did).toEqual({
			moved: [],
			kept: [{ path: join(temp, 'draft.txt'), reason: 'the bin is off' }]
		});
		expect(existsSync(join(temp, 'draft.txt'))).toBe(true);
	});

	it('also cleans the folder used before', () => {
		const did = sweepFiles(
			{ root: join(base, 'new'), keepDays: 30, previous: [root] },
			{ now: later(31), trash: (items) => items.map(({ path }) => ({ path, ok: true })) }
		);
		expect(did.moved).toEqual([join(temp, 'draft.txt')]);
	});

	it('is started once a day', () => {
		const dir = join(base, 'config');
		expect(filesSweepDue(dir)).toBe(true);
		expect(filesSweepDue(dir)).toBe(false);
		expect(filesSweepDue(dir, later(1.1))).toBe(true);
	});
});

// THE PERSON'S FOLDERS ON THREE SYSTEMS, AND THE SETTINGS OF THE AFB FOLDER (AFB-20261227-0707)

// IMPORTED TYPES
import type { System } from './places.js';
// IMPORTED DEP-MODULES
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	defaultRoot,
	findPlaces,
	places,
	readSettings,
	samePath,
	thisSystem,
	within,
	writeSettings
} from './places.js';

// -- STATES -- //

let dir = '';

// -- FUNCTIONS -- //

const system = (over: Partial<System>): System => ({
	platform: 'linux',
	env: {},
	home: '/home/ann',
	run: () => null,
	exists: () => true,
	...over
});
const SAID =
	'desktop=C:\\Users\\Ann\\OneDrive\\Área de Trabalho\r\ndocuments=D:\\Cloud Drive\\Документы\r\ndownloads=\r\n';

// -- LIFECYCLES -- //

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'afb-places-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the folders of the person', () => {
	it('reads moved folders on Windows, and falls back for one it cannot read', () => {
		const at = findPlaces(system({ platform: 'win32', home: 'C:\\Users\\Ann', run: () => SAID }));
		expect(at).toEqual({
			home: 'C:\\Users\\Ann',
			desktop: 'C:\\Users\\Ann\\OneDrive\\Área de Trabalho',
			documents: 'D:\\Cloud Drive\\Документы',
			downloads: 'C:\\Users\\Ann\\Downloads'
		});
		expect(defaultRoot(at, 'win32')).toBe('D:\\Cloud Drive\\Документы\\AFB');
	});

	it('asks xdg-user-dir on Linux, and a folder that is switched off (the home folder) counts as none', () => {
		const at = findPlaces(
			system({
				run: (_p, [name]) =>
					name === 'DOCUMENTS'
						? '/home/ann/Dokumente\n'
						: name === 'DESKTOP'
							? '/home/ann/\n'
							: null
			})
		);
		expect(at.documents).toBe('/home/ann/Dokumente');
		expect(at.desktop).toBe('/home/ann/Desktop');
		expect(at.downloads).toBe('/home/ann/Downloads');
	});

	it('uses the usual names on macOS and asks no program', () => {
		let asked = 0;
		const at = findPlaces(
			system({
				platform: 'darwin',
				home: '/Users/ann',
				run: () => {
					asked++;
					return null;
				}
			})
		);
		expect(at.documents).toBe('/Users/ann/Documents');
		expect(asked).toBe(0);
	});

	it('puts AFB in the home folder of a computer with no Documents', () => {
		const at = findPlaces(system({ exists: () => false }));
		expect(at.documents).toBeNull();
		expect(defaultRoot(at, 'linux')).toBe('/home/ann/AFB');
	});

	it('reads this Windows for real', () => {
		if (process.platform !== 'win32') return;
		const said = thisSystem();
		let asked: string | null = null;
		findPlaces({ ...said, run: (p, a) => (asked = said.run(p, a)) });
		expect(asked).toMatch(/^desktop=[A-Z]:\\/i);
	});

	it('does not keep an answer Windows did not give', () => {
		const sys = system({ platform: 'win32', home: 'C:\\Users\\Ann' });
		places(sys, dir, 1000);
		expect(places({ ...sys, run: () => SAID }, dir, 2000).desktop).toContain('Área de Trabalho');
	});

	it('asks the system once a day', () => {
		let asked = 0;
		const sys = system({
			run: () => {
				asked++;
				return null;
			}
		});
		const day = 24 * 60 * 60 * 1000;
		places(sys, dir, 1000);
		places(sys, dir, 2000);
		expect(asked).toBe(3);
		places(sys, dir, 1000 + day);
		expect(asked).toBe(6);
	});
});

describe('the settings', () => {
	const at = {
		home: '/home/ann',
		desktop: '/home/ann/Desktop',
		documents: '/home/ann/Documents',
		downloads: '/home/ann/Downloads'
	};

	it('falls back to the default for a damaged file and for days that make no sense', () => {
		writeFileSync(join(dir, 'files.json'), '{ broken');
		expect(readSettings(at, dir, 'linux')).toEqual({
			root: '/home/ann/Documents/AFB',
			keepDays: 30,
			previous: []
		});
		for (const keepDays of [0, -1, 1.5, '7', null]) {
			writeFileSync(join(dir, 'files.json'), JSON.stringify({ keepDays, root: 'not/full' }));
			expect(readSettings(at, dir, 'linux')).toMatchObject({
				keepDays: 30,
				root: '/home/ann/Documents/AFB'
			});
		}
	});

	it('remembers the folder it moved away from, and forgets it when the person goes back', () => {
		writeSettings({ root: '/data/afb', keepDays: 7 }, at, dir, 'linux');
		expect(readSettings(at, dir, 'linux')).toEqual({
			root: '/data/afb',
			keepDays: 7,
			previous: ['/home/ann/Documents/AFB']
		});
		writeSettings({ root: '/home/ann/Documents/AFB' }, at, dir, 'linux');
		expect(readSettings(at, dir, 'linux').previous).toEqual(['/data/afb']);
	});

	it("refuses one of the person's main folders, a whole drive, a short path and days below one", () => {
		for (const root of ['/home/ann', '/home/ann/Documents/', '/home/ann/Desktop', '/', 'afb'])
			expect(() => writeSettings({ root }, at, dir, 'linux')).toThrow();
		expect(() => writeSettings({ keepDays: 0 }, at, dir, 'linux')).toThrow(/whole number/);
	});
});

describe('comparing paths', () => {
	it('ignores letter case on Windows and macOS only', () => {
		expect(samePath('C:\\Users\\Ann\\', 'c:/users/ann', 'win32')).toBe(true);
		expect(samePath('/Users/Ann', '/users/ann', 'darwin')).toBe(true);
		expect(samePath('/home/Ann', '/home/ann', 'linux')).toBe(false);
	});

	it('does not take a longer name for a folder inside', () => {
		expect(within('/home/ann/AFB', '/home/ann/AFB/x', 'linux')).toBe(true);
		expect(within('/home/ann/AFB', '/home/ann/AFB', 'linux')).toBe(true);
		expect(within('/home/ann/AFB', '/home/ann/AFB2/x', 'linux')).toBe(false);
	});
});

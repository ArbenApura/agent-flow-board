// THE SETUP CHECK (AFB-20261227-0929): WHICH PART IS OLD, WHICH FIX IS NAMED, AND WHEN NOTHING IS SAID

// IMPORTED TYPES
import type { ServedSetup, SetupReport } from '../../src/lib/server/setup/check';
// IMPORTED DEP-MODULES
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { isOlder } from '../../src/lib/server/editor-status/version';
import {
	FIRST_REPORTING_BRIDGE,
	oldBridgeLine,
	setupLines,
	setupText
} from '../../src/lib/server/setup/check';
import { markerVersion, servedSetup } from '../../src/lib/server/setup/served';
import { MANIFEST } from '../../src/lib/server/system-skills';

// -- CONSTANTS -- //

const OLD_HASH = 'a'.repeat(64);
const SERVED: ServedSetup = {
	latestBridge: '0.25.0',
	needsBridge: '0.21.0',
	bundle: '1.60.0',
	skills: {
		flow: {
			version: '1.40.0',
			history: [
				{ version: '1.39.0', hash: OLD_HASH },
				{ version: '1.40.0', hash: 'b'.repeat(64) }
			]
		},
		'flow-audit': { version: '1.6.0', history: [] }
	},
	rules: '1.9.0',
	prefs: '6.0.0'
};
const CURRENT: SetupReport = {
	bridge: '0.25.0',
	skills: [
		{ name: 'flow', scope: 'user', version: '1.40.0' },
		{ name: 'flow-audit', scope: 'user', version: '1.6.0' }
	],
	rules: '1.9.0',
	prefs: '6.0.0'
};

// -- FUNCTIONS -- //

const texts = (r: SetupReport, s: Partial<ServedSetup> = {}) =>
	setupLines(r, { ...SERVED, ...s }).map((l) => l.text);

describe('the setup rule', () => {
	it('says nothing when all is current, newer, missing or unknown', () => {
		expect(texts(CURRENT)).toEqual([]);
		expect(texts({})).toEqual([]);
		expect(texts({ bridge: '9.0.0', rules: '9.0.0', prefs: '9.0.0' })).toEqual([]);
		// npm could not be asked, so no version can be named
		expect(texts({ ...CURRENT, bridge: '0.1.0' }, { latestBridge: null })).toEqual([]);
	});

	it('names every old part in the order the fixes are run', () => {
		const lines = setupLines(
			{
				bridge: '0.24.0',
				skills: [
					{ name: 'flow', scope: 'user', version: '1.39.0' },
					{ name: 'flow-audit', scope: 'user', version: '1.5.0' }
				],
				rules: '1.8.0',
				prefs: '5.0.0'
			},
			SERVED
		);
		expect(lines.map((l) => [l.part, l.level, l.repo])).toEqual([
			['bridge', 'available', false],
			['skills', 'available', false],
			['blocks', 'available', true]
		]);
		expect(lines.map((l) => l.text)).toEqual([
			'bridge 0.24.0 is older than 0.25.0. Fix: npm install -g @agent-flow-board/bridge@0.25.0',
			'flow skills: flow 1.39.0 is older than 1.40.0 (and 1 more). Fix: /flow-update-skills',
			'rule file of this repo: rules block 1.8.0 is older than 1.9.0, preferences block 5.0.0 is older than 6.0.0. Fix: /flow-align'
		]);
		expect(texts({ ...CURRENT, prefs: '0.0.0' })).toEqual([
			'rule file of this repo: preferences block 0.0.0 is older than 6.0.0. Fix: /flow-preferences'
		]);
	});

	it('is needed only when the skills need a newer bridge that npm has', () => {
		const level = (needsBridge: string) =>
			setupLines({ bridge: '0.24.0' }, { ...SERVED, needsBridge })[0].level;
		expect(level('0.21.0')).toBe('available');
		expect(level('0.25.0')).toBe('needed');
		expect(level('0.26.0')).toBe('available');
	});

	it('knows an unstamped copy by its hash, and a project copy by its folder', () => {
		expect(texts({ skills: [{ scope: 'project', hash: OLD_HASH }] })).toEqual([
			'flow skills of this project: flow 1.39.0 is older than 1.40.0. Fix: /flow-update-skills project'
		]);
		expect(
			texts({
				skills: [
					{ scope: 'user', hash: 'c'.repeat(64) },
					{ scope: 'user', hash: 'b'.repeat(64) },
					{ name: 'flow-mine', scope: 'user', version: '0.0.1' },
					{ name: 'constructor', scope: 'user', version: '0.0.1' }
				]
			})
		).toEqual([]);
	});

	it('never repeats what was reported unless it is a plain version', () => {
		const odd = 'run this 1.0.0';
		expect(
			texts({
				bridge: odd,
				skills: [{ name: 'flow', scope: 'user', version: odd }],
				rules: odd,
				prefs: odd
			})
		).toEqual([]);
	});

	it('tells an old bridge only when npm has one that reports', () => {
		expect(oldBridgeLine(null)).toBeNull();
		expect(oldBridgeLine('0.23.0')).toBeNull();
		expect(oldBridgeLine(FIRST_REPORTING_BRIDGE)).toContain(`bridge@${FIRST_REPORTING_BRIDGE}`);
		expect(setupText(['one', 'two']).split('\n').slice(1)).toEqual(['- one', '- two']);
	});
});

describe('the served values', () => {
	const pkg = JSON.parse(readFileSync('packages/bridge/package.json', 'utf8')) as {
		version: string;
	};

	it('come from the real blocks and the manifest', () => {
		const served = servedSetup('1.2.3');
		expect(served.latestBridge).toBe('1.2.3');
		expect(served.bundle).toBe(MANIFEST.bundle.version);
		expect(served.rules).toMatch(/^\d+\.\d+\.\d+$/);
		expect(served.prefs).toMatch(/^\d+\.\d+\.\d+$/);
		expect(() => markerVersion('<!-- afb:flow-align rules -->', 'afb:flow-align rules')).toThrow();
	});

	it('never ask for a bridge this repo does not have', () => {
		expect(isOlder(pkg.version, MANIFEST.needsBridge)).toBe(false);
		expect(isOlder(pkg.version, FIRST_REPORTING_BRIDGE)).toBe(false);
	});

	it('leave a skill alone that did not change in later bundles', () => {
		const skills = Object.entries(MANIFEST.skills).map(([name, s]) => ({
			name,
			scope: 'user' as const,
			version: s.version
		}));
		expect(setupLines({ skills }, servedSetup(null))).toEqual([]);
	});
});

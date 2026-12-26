// THE HOOK THAT KEEPS THE AFB BROWSER CLEAN (AFB-20261226-0140): WHEN IT LOOKS, AND THAT IT DOES NOT LOOK TOO OFTEN

// IMPORTED DEP-MODULES
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
// IMPORTED MODULES
import { sweepBrowserWhenDue, SWEEP_EVERY_MS, sweepDue } from './browserSweep.js';

it('looks only while a browser was started, and once in five minutes over all sessions', () => {
	const home = mkdtempSync(join(tmpdir(), 'afb-sweep-'));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	expect(sweepDue(home)).toBe(false);
	expect(sweepDue(join(home, 'missing'))).toBe(false);
	writeFileSync(join(home, 'state.json'), '{}');
	expect(sweepDue(home)).toBe(true);
	expect(sweepDue(home)).toBe(false);
	const old = new Date(Date.now() - SWEEP_EVERY_MS - 1000);
	utimesSync(join(home, 'swept'), old, old);
	expect(sweepDue(home)).toBe(true);
	expect(sweepDue(home)).toBe(false);
});

it('never fails the hook when the sweep cannot be started', async () => {
	const home = mkdtempSync(join(tmpdir(), 'afb-sweep-'));
	const node = process.execPath;
	onTestFinished(() => {
		process.execPath = node;
		rmSync(home, { recursive: true, force: true });
	});
	writeFileSync(join(home, 'state.json'), '{}');
	process.execPath = join(home, 'no-such-program');
	expect(() => sweepBrowserWhenDue(home, 'cli.js')).not.toThrow();
	// An error event nobody listens to would fail the run here
	await new Promise((r) => setTimeout(r, 200));
});

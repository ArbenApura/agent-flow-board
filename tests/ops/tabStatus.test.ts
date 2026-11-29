import { describe, expect, it } from 'vitest';
import { tabStatuses, type TabStatusInput } from '../../src/lib/connect/tabStatus';

const base: TabStatusInput = {
	connections: 0,
	skillsVersion: '1.15.0',
	signIn: { state: 'none' }
};
const of = (over: Partial<TabStatusInput>) => tabStatuses({ ...base, ...over });

describe('the status pills of the Connect tab cards', () => {
	it('counts the connected apps with the right plural and says None yet for none', () => {
		expect(of({ connections: 0 }).tools.text).toBe('None yet');
		expect(of({ connections: 1 }).tools.text).toBe('1 app');
		expect(of({ connections: 3 }).tools.text).toBe('3 apps');
	});

	it('shows the release number in mono, and a danger pill when the bundle could not be read', () => {
		expect(of({}).skills).toEqual({ text: '1.15.0', tone: 'neutral', mono: true });
		expect(of({ skillsVersion: null }).skills).toMatchObject({
			text: 'Not loaded',
			tone: 'danger'
		});
	});

	it('follows the bridge sign in for the Bridge pill, with a fixed status tone, never the accent', () => {
		expect(of({ signIn: null }).bridge).toEqual({ text: 'Not read', tone: 'danger' });
		expect(of({ signIn: { state: 'none' } }).bridge).toEqual({
			text: 'Not signed in',
			tone: 'neutral'
		});
		expect(of({ signIn: { state: 'signed-in' } }).bridge).toEqual({
			text: 'Signed in',
			tone: 'success'
		});
		expect(of({ signIn: { state: 'expired' } }).bridge).toEqual({
			text: 'Expired',
			tone: 'warning'
		});
		for (const s of [{ state: 'signed-in' as const }, { state: 'expired' as const }, null])
			expect(['neutral', 'success', 'warning', 'danger']).toContain(of({ signIn: s }).bridge.tone);
	});

	it('has no Editor status pill any more: the editor line lives on the Bridge tab', () => {
		expect(Object.keys(of({}))).toEqual(['tools', 'skills', 'bridge']);
	});
});

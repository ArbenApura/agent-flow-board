// CLOSING A TAB WAITS UNTIL IT HAS LEFT THE BROWSER'S LIST: THE BROWSER ANSWERS "CLOSING" BEFORE THE TAB IS GONE

// IMPORTED TYPES
import type { PageInfo } from './cdp.js';
// IMPORTED DEP-MODULES
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// IMPORTED MODULES
import { listPages } from './cdp.js';
import { closeTarget } from './service.js';

vi.mock('./cdp.js', () => ({ listPages: vi.fn() }));

// -- CONSTANTS -- //

const TAB: PageInfo = { id: 'T1', url: 'http://127.0.0.1:1/', title: '' };
const OTHER: PageInfo = { id: 'T2', url: 'about:blank', title: '' };

// -- FUNCTIONS -- //

describe('closing a tab', () => {
	const list = vi.mocked(listPages);
	beforeEach(() => {
		list.mockReset();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('Target is closing'))
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('returns only once the tab is out of the list', async () => {
		list
			.mockResolvedValueOnce([TAB, OTHER])
			.mockResolvedValueOnce([TAB, OTHER])
			.mockResolvedValue([OTHER]);
		expect(await closeTarget(1, 'T1')).toBe(true);
		expect(list).toHaveBeenCalledTimes(3);
	});

	it('does not wait for ever for a tab that stays', async () => {
		vi.useFakeTimers();
		list.mockResolvedValue([TAB]);
		const closed = closeTarget(1, 'T1');
		await vi.advanceTimersByTimeAsync(3000);
		expect(await closed).toBe(true);
	});

	it('takes a browser that stopped with its last tab for closed, and a refusal for not closed', async () => {
		list.mockRejectedValue(new Error('The browser did not answer.'));
		expect(await closeTarget(1, 'T1')).toBe(true);
		list.mockClear();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('No such target', { status: 404 }))
		);
		expect(await closeTarget(1, 'T1')).toBe(false);
		expect(list).not.toHaveBeenCalled();
	});
});

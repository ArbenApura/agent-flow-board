// THE NEWEST BRIDGE ON NPM (AFB-20261227-0929): ONE LOOKUP A DAY, NEVER WAITED FOR, AND SILENT WHEN IT FAILS

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { FRESH_MS, RETRY_MS, latestBridgeReader } from '../../src/lib/server/setup/latestBridge';

// -- FUNCTIONS -- //

/** A reader over a made-up registry and clock. No test here reaches the network. */
function world(answer: () => Promise<Response>) {
	const o = { now: 1_000_000, calls: 0, answer };
	const read = latestBridgeReader(
		(async () => {
			o.calls++;
			return o.answer();
		}) as unknown as typeof fetch,
		() => o.now
	);
	return { o, read };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const says =
	(body: string, status = 200) =>
	async () =>
		new Response(body, { status });

describe('the newest bridge', () => {
	it('answers at once, then knows the version, and asks once a day', async () => {
		const { o, read } = world(says('{"version":"0.25.0"}'));
		expect(read()).toBeNull();
		read();
		await settle();
		expect(read()).toBe('0.25.0');
		expect(o.calls).toBe(1);
		o.now += FRESH_MS - 1;
		read();
		expect(o.calls).toBe(1);
		o.now += 1;
		read();
		expect(o.calls).toBe(2);
	});

	it('keeps the last known version after a failure and tries again after an hour', async () => {
		const { o, read } = world(says('{"version":"0.25.0"}'));
		read();
		await settle();
		o.answer = async () => {
			throw new Error('offline');
		};
		o.now += FRESH_MS;
		expect(read()).toBe('0.25.0');
		await settle();
		o.answer = says('{"version":"0.26.0"}');
		o.now += RETRY_MS - 1;
		read();
		expect(o.calls).toBe(2);
		o.now += 1;
		read();
		await settle();
		expect(read()).toBe('0.26.0');
	});

	it('takes nothing from an error, an odd body or a huge one', async () => {
		for (const answer of [
			says('{"version":"0.25.0"}', 503),
			says('not json'),
			says('null'),
			says('{"version":"0.25.0-beta"}'),
			says('{"version":7}'),
			says(`{"version":"0.25.0","pad":"${'x'.repeat(300 * 1024)}"}`)
		]) {
			const { read } = world(answer);
			read();
			await settle();
			expect(read()).toBeNull();
		}
	});

	it('does not wait for a registry that never answers', () => {
		const { read } = world(() => new Promise<Response>(() => undefined));
		expect(read()).toBeNull();
		expect(read()).toBeNull();
	});
});

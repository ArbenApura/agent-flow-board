// THE QUIET DOOR OF THE AFB BROWSER (AFB-20261128-1126): WHAT IT ANSWERS ITSELF, WHAT IT CHANGES, AND THAT EVERYTHING ELSE GOES THROUGH UNTOUCHED

// IMPORTED DEP-MODULES
import { createServer, connect, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
// IMPORTED MODULES
import { FrameReader, quiet, runProxy, textFrame } from './proxy.js';

// -- STATES -- //

const open: (Server | Socket)[] = [];

// -- FUNCTIONS -- //

const listen = (server: Server) =>
	new Promise<number>((resolve) =>
		server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
	);

// -- LIFECYCLES -- //

afterEach(() => {
	for (const thing of open.splice(0)) {
		if ('destroy' in thing) thing.destroy();
		else thing.close();
	}
});

describe('the quiet door: which messages it touches', () => {
	it('answers a request to come to the front itself, with the id and the session it was asked on', () => {
		expect(quiet('{"id":7,"method":"Page.bringToFront","sessionId":"S1"}')).toEqual({
			answer: '{"id":7,"result":{},"sessionId":"S1"}'
		});
		expect(quiet('{"id":8,"method":"Target.activateTarget","params":{"targetId":"T"}}')).toEqual({
			answer: '{"id":8,"result":{}}'
		});
	});

	it('opens a new tab in the background, and leaves a window of its own alone', () => {
		const made = quiet(
			'{"id":3,"method":"Target.createTarget","params":{"url":"about:blank","browserContextId":"C"}}'
		);
		expect(made && 'forward' in made && JSON.parse(made.forward)).toEqual({
			id: 3,
			method: 'Target.createTarget',
			params: { url: 'about:blank', browserContextId: 'C', background: true }
		});
		expect(
			quiet('{"id":4,"method":"Target.createTarget","params":{"url":"a","newWindow":true}}')
		).toBeNull();
	});

	it('lets everything else through, also text that only mentions those words', () => {
		expect(
			quiet('{"id":1,"method":"Page.navigate","params":{"url":"https://x.test/"}}')
		).toBeNull();
		expect(
			quiet('{"id":2,"method":"Runtime.evaluate","params":{"expression":"\'Page.bringToFront\'"}}')
		).toBeNull();
		// An event has no id, and broken text is not ours to judge
		expect(quiet('{"method":"Page.bringToFront"}')).toBeNull();
		expect(quiet('bringToFront {')).toBeNull();
	});
});

describe('the quiet door: frames', () => {
	it('reads a frame that arrives in pieces, of every length form, masked or not', () => {
		for (const size of [5, 126, 70_000]) {
			const text = 'x'.repeat(size);
			for (const masked of [true, false]) {
				const frame = textFrame(text, masked);
				const reader = new FrameReader();
				const cut = Math.floor(frame.length / 2);
				expect(reader.push(frame.subarray(0, cut))).toEqual([]);
				const [got] = reader.push(frame.subarray(cut));
				expect(got.fin && got.opcode === 1 && !got.rsv).toBe(true);
				expect(got.payload.toString('utf8')).toBe(text);
				expect(got.raw.equals(frame)).toBe(true);
			}
		}
	});

	it('reads two frames that arrive in one piece', () => {
		const both = Buffer.concat([textFrame('one', true), textFrame('two', false)]);
		expect(new FrameReader().push(both).map((f) => f.payload.toString())).toEqual(['one', 'two']);
	});
});

describe('the quiet door: between a session and the browser', () => {
	it('passes the handshake and other messages on, answers the front request and never sends it to the browser', async () => {
		// A stand-in for the browser: it answers the upgrade and remembers every message it was sent
		const seen: string[] = [];
		const browser = createServer((socket) => {
			open.push(socket);
			const reader = new FrameReader();
			let up = false;
			socket.on('data', (chunk: Buffer) => {
				if (!up) {
					up = true;
					socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
					chunk = chunk.subarray(chunk.indexOf('\r\n\r\n') + 4);
				}
				for (const frame of reader.push(chunk)) {
					const text = frame.payload.toString('utf8');
					seen.push(text);
					socket.write(
						textFrame(
							`{"id":${(JSON.parse(text) as { id: number }).id},"result":{"from":"browser"}}`,
							false
						)
					);
				}
			});
		});
		open.push(browser);
		const browserPort = await listen(browser);
		// The door is ended with the test, so no listening socket or timer outlives it
		const stop = new AbortController();
		onTestFinished(() => stop.abort());
		const port = await new Promise<number>((resolve) => {
			void runProxy({
				browserPort,
				ready: resolve,
				alive: async () => true,
				tabs: () => [],
				signal: stop.signal
			});
		});
		const client = connect(port, '127.0.0.1');
		open.push(client);
		const answers: string[] = [];
		const reader = new FrameReader();
		let head = Buffer.alloc(0);
		let up = false;
		client.on('data', (chunk: Buffer) => {
			if (!up) {
				head = Buffer.concat([head, chunk]);
				const end = head.indexOf('\r\n\r\n');
				if (end < 0) return;
				up = true;
				chunk = head.subarray(end + 4);
			}
			for (const frame of reader.push(chunk)) answers.push(frame.payload.toString('utf8'));
		});
		client.write(
			'GET /devtools/browser/x HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
		);
		// Like a real client, it speaks only after the handshake was answered
		await expect.poll(() => up, { timeout: 5000 }).toBe(true);
		client.write(
			textFrame('{"id":1,"method":"Page.navigate","params":{"url":"https://x.test/"}}', true)
		);
		client.write(textFrame('{"id":2,"method":"Page.bringToFront","sessionId":"S"}', true));
		client.write(
			textFrame('{"id":3,"method":"Target.createTarget","params":{"url":"about:blank"}}', true)
		);
		await expect.poll(() => answers.length, { timeout: 5000 }).toBe(3);
		expect(up).toBe(true);
		expect(seen.map((t) => (JSON.parse(t) as { method: string }).method)).toEqual([
			'Page.navigate',
			'Target.createTarget'
		]);
		expect((JSON.parse(seen[1]) as { params: { background: boolean } }).params.background).toBe(
			true
		);
		expect(answers).toContain('{"id":2,"result":{},"sessionId":"S"}');
		expect(answers).toContain('{"id":1,"result":{"from":"browser"}}');
	});
});

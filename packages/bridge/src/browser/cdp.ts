// A SMALL CLIENT FOR ONE DEBUGGING REQUEST TO THE AFB BROWSER (AFB-20261226-0140)
// Connecting Playwright for one question attaches it to every tab of the browser, also the heavy ones of other sessions. These calls open
// one WebSocket, ask, read the one answer and close. The WebSocket is written out by hand with the frames of the quiet door, because the
// bridge runs on Node versions that have none built in. Every call has a time limit: a page that hangs never answers.

// IMPORTED DEP-MODULES
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
// IMPORTED MODULES
import { FrameReader, textFrame } from './proxy.js';

// -- TYPES -- //

/** One page of the browser with the page that opened it, as the browser itself knows it. */
export type PageInfo = {
	id: string;
	url: string;
	title: string;
	/** The stable id of the page that opened this one. Missing for a page nobody's page opened, and for a link that hides its opener. */
	openerId?: string;
};

// -- CONSTANTS -- //

const HEAD_END = Buffer.from('\r\n\r\n');
const TEXT = 1;
const CONTINUATION = 0;
const CALL_TIMEOUT_MS = 5_000;

// -- FUNCTIONS -- //

/** Sends one request to the debugging address `path` of the browser and returns its result. The error never names the port or the address. */
function call(
	port: number,
	path: string,
	method: string,
	params: Record<string, unknown>,
	timeoutMs = CALL_TIMEOUT_MS
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, '127.0.0.1');
		let settled = false;
		const finish = (error: Error | null, result: Record<string, unknown> = {}) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			socket.destroy();
			if (error) reject(error);
			else resolve(result);
		};
		const timer = setTimeout(
			() => finish(new Error(`The browser did not answer ${method} in time.`)),
			timeoutMs
		);
		let head: Buffer | null = Buffer.alloc(0);
		const frames = new FrameReader();
		// A long answer may come in several frames
		let parts: Buffer[] = [];
		socket.on('connect', () =>
			socket.write(
				`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
					`Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`
			)
		);
		socket.on('data', (chunk: Buffer) => {
			if (head) {
				head = Buffer.concat([head, chunk]);
				const end = head.indexOf(HEAD_END);
				if (end < 0) return;
				const answer = head.subarray(0, end + 4).toString('latin1');
				chunk = head.subarray(end + 4);
				head = null;
				if (!/^HTTP\/1\.1 101/i.test(answer))
					return finish(new Error(`The browser refused ${method}.`));
				socket.write(textFrame(JSON.stringify({ id: 1, method, params }), true));
			}
			for (const frame of frames.push(chunk)) {
				if (frame.opcode !== TEXT && frame.opcode !== CONTINUATION) continue;
				parts.push(frame.payload);
				if (!frame.fin) continue;
				const text = Buffer.concat(parts).toString('utf8');
				parts = [];
				try {
					const message = JSON.parse(text) as {
						id?: number;
						result?: Record<string, unknown>;
						error?: unknown;
					};
					// Events may arrive before the answer
					if (message.id !== 1) continue;
					finish(
						message.error ? new Error(`The browser refused ${method}.`) : null,
						message.result
					);
				} catch {
					finish(new Error(`The browser's answer to ${method} could not be read.`));
				}
			}
		});
		socket.on('error', () => finish(new Error('The browser did not answer.')));
		socket.on('close', () => finish(new Error('The browser closed the connection.')));
	});
}

/** One request to the browser as a whole. */
async function browserCall(
	port: number,
	method: string,
	params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
	let path: string;
	try {
		const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
			signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
		});
		const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl?: unknown };
		path = new URL(String(webSocketDebuggerUrl)).pathname;
	} catch {
		throw new Error('The browser did not answer.');
	}
	return call(port, path, method, params);
}

/** Every page of the browser with its opener. */
export async function listPages(port: number): Promise<PageInfo[]> {
	const { targetInfos } = await browserCall(port, 'Target.getTargets');
	if (!Array.isArray(targetInfos)) return [];
	return (targetInfos as Record<string, unknown>[])
		.filter((t) => t.type === 'page' && !t.subtype && typeof t.targetId === 'string')
		.map((t) => ({
			id: String(t.targetId),
			url: String(t.url ?? ''),
			title: String(t.title ?? ''),
			...(typeof t.openerId === 'string' && t.openerId ? { openerId: t.openerId } : {})
		}));
}

/** Makes one tab and returns its stable id. It never takes the front. */
export async function createPage(
	port: number,
	url: string,
	browserContextId?: string
): Promise<string> {
	const { targetId } = await browserCall(port, 'Target.createTarget', {
		url,
		background: true,
		...(browserContextId ? { browserContextId } : {})
	});
	if (typeof targetId !== 'string' || !targetId) throw new Error('The tab could not be opened.');
	return targetId;
}

/** Makes an isolated context that outlives this connection. */
export async function createContext(port: number): Promise<string> {
	const { browserContextId } = await browserCall(port, 'Target.createBrowserContext', {
		disposeOnDetach: false
	});
	if (typeof browserContextId !== 'string' || !browserContextId)
		throw new Error('The clean tab could not be opened.');
	return browserContextId;
}

export const disposeContext = async (port: number, browserContextId: string): Promise<void> => {
	await browserCall(port, 'Target.disposeBrowserContext', { browserContextId });
};

/** Puts a one-time mark in one page, by its stable id, so the CLI's own tab can be proved to be that page. */
export async function markPage(port: number, targetId: string, mark: string): Promise<void> {
	await call(port, `/devtools/page/${encodeURIComponent(targetId)}`, 'Runtime.evaluate', {
		expression: `globalThis.__afbTab = ${JSON.stringify(mark)}`
	});
}

/** The process ids of the browser and everything it started. */
export async function browserPids(port: number): Promise<number[]> {
	const { processInfo } = await browserCall(port, 'SystemInfo.getProcessInfo');
	if (!Array.isArray(processInfo)) return [];
	return (processInfo as { id?: unknown }[])
		.map((p) => Number(p.id))
		.filter((id) => Number.isInteger(id) && id > 0);
}

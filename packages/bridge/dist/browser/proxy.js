// THE QUIET DOOR OF THE AFB BROWSER: A SMALL FILTER BETWEEN THE AGENT SESSIONS AND A BROWSER THAT HAS A WINDOW (AFB-20261128-1126)
// The agent CLI that Playwright bundles asks the browser to come to the front whenever it opens or selects a tab. A window that is not
// the person's foreground window cannot come forward, so the system flashes its taskbar button instead: measured on 2026-11-28, every
// `open` and every `tab-select` flashed, and nothing else did. The CLI has no switch for it, so the sessions connect through this
// filter, which passes everything on untouched except three requests:
// - Page.bringToFront and Target.activateTarget are answered here and never reach the browser;
// - Target.createTarget is sent on with `background: true`, so a new tab does not take the front either.
// The tab the person looks at therefore changes only when the person clicks one. It is a plain TCP pipe: the WebSocket handshake goes
// through as it is, and only whole frames are read, so nothing here speaks HTTP or negotiates anything.
// IMPORTED DEP-MODULES
import { randomBytes } from 'node:crypto';
import { connect, createServer } from 'node:net';
// -- CONSTANTS -- //
const TEXT = 1;
const HEAD_END = Buffer.from('\r\n\r\n');
const EMPTY = Buffer.alloc(0);
/** How long a tab whose connection ended is left alone before it is tried again. */
const RETRY_MS = 5000;
/** Requests that only bring a tab or a window to the front. */
const FRONT = new Set(['Page.bringToFront', 'Target.activateTarget']);
// -- FUNCTIONS -- //
/** Cuts a byte stream into whole WebSocket frames. What is left of a frame that has not fully arrived waits for the next chunk. */
export class FrameReader {
    payloads;
    parts = [];
    size = 0;
    /** How many bytes must have arrived before another frame can be whole. Pieces only wait until then, and are joined once. */
    want = 2;
    /** `payloads` false leaves the payload empty: a side that is only passed on needs the frame, not what is in it. */
    constructor(payloads = true) {
        this.payloads = payloads;
    }
    push(chunk) {
        this.parts.push(chunk);
        this.size += chunk.length;
        // A large message (a screenshot) arrives in many pieces: joining them on every piece would copy it again and again
        if (this.size < this.want)
            return [];
        let b = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.size);
        const frames = [];
        for (;;) {
            this.want = 2;
            if (b.length < 2)
                break;
            const masked = (b[1] & 0x80) !== 0;
            let length = b[1] & 0x7f;
            let at = 2;
            if (length === 126) {
                this.want = 4;
                if (b.length < 4)
                    break;
                length = b.readUInt16BE(2);
                at = 4;
            }
            else if (length === 127) {
                this.want = 10;
                if (b.length < 10)
                    break;
                // A debugging message is far below what 32 bits hold; the high half is read so a wrong stream is not misread
                length = b.readUInt32BE(2) * 2 ** 32 + b.readUInt32BE(6);
                at = 10;
            }
            const key = masked ? at : -1;
            if (masked)
                at += 4;
            this.want = at + length;
            if (b.length < at + length)
                break;
            let payload = EMPTY;
            if (this.payloads) {
                payload = Buffer.from(b.subarray(at, at + length));
                if (masked)
                    for (let i = 0; i < length; i++)
                        payload[i] ^= b[key + (i & 3)];
            }
            frames.push({
                raw: b.subarray(0, at + length),
                fin: (b[0] & 0x80) !== 0,
                rsv: (b[0] & 0x70) !== 0,
                opcode: b[0] & 0x0f,
                payload
            });
            b = b.subarray(at + length);
        }
        this.parts = b.length ? [b] : [];
        this.size = b.length;
        return frames;
    }
}
/** One whole text frame. A frame from a client to a server is masked, as the protocol asks. */
export function textFrame(text, masked) {
    const payload = Buffer.from(text, 'utf8');
    const n = payload.length;
    const head = n < 126
        ? Buffer.from([0x80 | TEXT, n])
        : n < 65536
            ? Buffer.from([0x80 | TEXT, 126, n >> 8, n & 0xff])
            : (() => {
                const h = Buffer.alloc(10);
                h[0] = 0x80 | TEXT;
                h[1] = 127;
                h.writeUInt32BE(Math.floor(n / 2 ** 32), 2);
                h.writeUInt32BE(n >>> 0, 6);
                return h;
            })();
    if (!masked)
        return Buffer.concat([head, payload]);
    head[1] |= 0x80;
    const key = randomBytes(4);
    for (let i = 0; i < n; i++)
        payload[i] ^= key[i & 3];
    return Buffer.concat([head, key, payload]);
}
/**
 * What to do with one message of a session. `answer` is sent back to the session and nothing reaches the browser; `forward` is sent to
 * the browser in place of the message; null means the message goes on as it is.
 */
export function quiet(text) {
    // Cheap test first: almost every message is none of the three
    if (!text.includes('bringToFront') &&
        !text.includes('activateTarget') &&
        !text.includes('createTarget'))
        return null;
    let message;
    try {
        message = JSON.parse(text);
    }
    catch {
        return null;
    }
    if (typeof message.method !== 'string' || typeof message.id !== 'number')
        return null;
    if (FRONT.has(message.method))
        return {
            answer: JSON.stringify({
                id: message.id,
                result: {},
                ...(typeof message.sessionId === 'string' ? { sessionId: message.sessionId } : {})
            })
        };
    if (message.method === 'Target.createTarget') {
        const params = message.params && typeof message.params === 'object'
            ? message.params
            : {};
        // A window of its own is the caller's plain wish and is left alone
        if (params.newWindow === true || params.background === true)
            return null;
        return { forward: JSON.stringify({ ...message, params: { ...params, background: true } }) };
    }
    return null;
}
/** Joins one session's connection to the browser, filtering the session's messages once the WebSocket handshake is through. */
function join(client, browserPort) {
    const browser = connect(browserPort, '127.0.0.1');
    const close = () => {
        client.destroy();
        browser.destroy();
    };
    client.on('error', close);
    browser.on('error', close);
    client.on('close', close);
    browser.on('close', close);
    // THE BROWSER'S SIDE: PASSED ON AS IT IS, BUT ONLY IN WHOLE FRAMES ONCE THE HANDSHAKE IS OVER, SO AN ANSWER OF OURS NEVER LANDS INSIDE A FRAME
    let browserHead = Buffer.alloc(0);
    const fromBrowser = new FrameReader(false);
    browser.on('data', (chunk) => {
        if (browserHead) {
            browserHead = Buffer.concat([browserHead, chunk]);
            const end = browserHead.indexOf(HEAD_END);
            if (end < 0)
                return;
            const head = browserHead.subarray(0, end + 4);
            const after = browserHead.subarray(end + 4);
            browserHead = null;
            client.write(head);
            // An answer that is no upgrade (a plain HTTP request) is piped through for good
            if (!/^HTTP\/1\.1 101/i.test(head.toString('latin1'))) {
                client.write(after);
                browser.removeAllListeners('data');
                browser.pipe(client);
                return;
            }
            chunk = after;
        }
        for (const frame of fromBrowser.push(chunk))
            client.write(frame.raw);
    });
    // THE SESSION'S SIDE: THE HANDSHAKE GOES THROUGH, THEN EVERY WHOLE TEXT FRAME IS LOOKED AT
    let clientHead = Buffer.alloc(0);
    let plain = false;
    const fromClient = new FrameReader();
    client.on('data', (chunk) => {
        if (plain) {
            browser.write(chunk);
            return;
        }
        if (clientHead) {
            clientHead = Buffer.concat([clientHead, chunk]);
            const end = clientHead.indexOf(HEAD_END);
            if (end < 0)
                return;
            const head = clientHead.subarray(0, end + 4);
            const after = clientHead.subarray(end + 4);
            clientHead = null;
            browser.write(head);
            if (!/\r\nupgrade:\s*websocket/i.test(head.toString('latin1'))) {
                plain = true;
                browser.write(after);
                return;
            }
            chunk = after;
        }
        for (const frame of fromClient.push(chunk)) {
            // A split, compressed or binary frame is not ours to read
            const verdict = frame.opcode === TEXT && frame.fin && !frame.rsv
                ? quiet(frame.payload.toString('utf8'))
                : null;
            if (!verdict)
                browser.write(frame.raw);
            else if ('answer' in verdict)
                client.write(textFrame(verdict.answer, false));
            else
                browser.write(textFrame(verdict.forward, true));
        }
    });
}
/**
 * Keeps one tab working while it is not the tab in front. A tab that never comes to the front gets no animation frames, so a click
 * waits for a repaint that does not come (measured on 2026-11-28: the page said `hidden`, a frame never ran, a click failed after its
 * time limit). The browser's own focus emulation makes the page behave as the tab in front (frames run, the page says `visible`), and it
 * lasts for as long as the connection that asked for it. So this holds one connection on the tab's own debugging address, asks for that
 * and for a tiny screencast, and ends with the tab or when `stop` is called. Each alone was tried and is not enough: a screencast gives
 * no frames to the page, and focus emulation alone leaves a screenshot waiting. The connection is a plain WebSocket client written out
 * here, because the bridge runs on Node versions that have none built in.
 */
export function keepRendering(browserPort, targetId, gone) {
    const socket = connect(browserPort, '127.0.0.1');
    let head = Buffer.alloc(0);
    socket.on('connect', () => socket.write(`GET /devtools/page/${encodeURIComponent(targetId)} HTTP/1.1\r\nHost: 127.0.0.1:${browserPort}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`));
    const frames = new FrameReader();
    let next = 1;
    const send = (method, params) => socket.write(textFrame(JSON.stringify({ id: next++, method, params }), true));
    socket.on('data', (chunk) => {
        if (head) {
            head = Buffer.concat([head, chunk]);
            const end = head.indexOf(HEAD_END);
            if (end < 0)
                return;
            const answer = head.subarray(0, end + 4).toString('latin1');
            chunk = head.subarray(end + 4);
            head = null;
            if (!/^HTTP\/1\.1 101/i.test(answer)) {
                socket.destroy();
                return;
            }
            send('Emulation.setFocusEmulationEnabled', { enabled: true });
            // Frames run with the line above, but a screenshot also waits for the browser to paint the tab, and a tab behind another is
            // painted only while something watches it: a screencast of a few pixels does that (a look-screenshot timed out without it)
            send('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 });
        }
        // Every frame of the screencast is acknowledged, or the browser sends no further one
        for (const frame of frames.push(chunk)) {
            if (frame.opcode !== TEXT)
                continue;
            const text = frame.payload.toString('utf8');
            if (!text.includes('Page.screencastFrame'))
                continue;
            try {
                const message = JSON.parse(text);
                if (message.method === 'Page.screencastFrame')
                    send('Page.screencastFrameAck', { sessionId: message.params?.sessionId });
            }
            catch {
                /* Not a frame notice after all */
            }
        }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', gone);
    return () => socket.destroy();
}
/**
 * Listens on a loopback port of the system's choice and joins every connection to the browser's debugging port. It reports its port once
 * through `ready`, keeps the tabs that `tabs` names rendering, and ends by itself when `alive` says no (the browser is gone, or another
 * filter took over).
 */
export function runProxy(o) {
    return new Promise((resolve, reject) => {
        const server = createServer((client) => join(client, o.browserPort));
        const kept = new Map();
        // A tab the browser no longer has is not tried again at once: the session that owned it drops it on its next command
        const notBefore = new Map();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            if (!address || typeof address === 'string')
                return reject(new Error('no port'));
            o.ready(address.port);
            // A tab is kept rendering from the moment a session owns it until it is closed or given back
            const keep = setInterval(() => {
                let owned;
                try {
                    owned = new Set(o.tabs());
                }
                catch {
                    // The list is being written this moment: the next look reads it
                    return;
                }
                const now = Date.now();
                for (const id of owned)
                    if (!kept.has(id) && (notBefore.get(id) ?? 0) <= now)
                        kept.set(id, keepRendering(o.browserPort, id, () => {
                            kept.delete(id);
                            notBefore.set(id, Date.now() + RETRY_MS);
                        }));
                for (const [id, stop] of kept)
                    if (!owned.has(id))
                        stop();
                for (const id of notBefore.keys())
                    if (!owned.has(id))
                        notBefore.delete(id);
            }, 400);
            let ended = false;
            const end = () => {
                if (ended)
                    return;
                ended = true;
                clearInterval(watch);
                clearInterval(keep);
                for (const stop of kept.values())
                    stop();
                server.close();
                resolve();
            };
            // One "no" can be a file that was being written at that moment: it ends only when it is told so twice in a row
            let noes = 0;
            const watch = setInterval(() => {
                void o
                    .alive()
                    .catch(() => true)
                    .then((yes) => {
                    noes = yes ? 0 : noes + 1;
                    if (noes >= 2)
                        end();
                });
            }, 5000);
            o.signal?.addEventListener('abort', end, { once: true });
        });
    });
}

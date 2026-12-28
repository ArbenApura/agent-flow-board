// OPENING A HANDED-OVER DESIGN ON THIS COMPUTER (AFB-20261228-0205): NO NETWORK, NO SIGN-INS, A FRESH CONTEXT, AND EVERY STATE ON DEMAND
// The page was made by somebody else, so it runs in a context of its own that can reach nothing: its HTML is answered from memory
// under a made-up address and every other request is stopped. The clock and the random numbers are fixed and animations are ended, so
// the same page read twice gives the same list. The prepared page is answered with the very policy the board serves (serve.ts).

// IMPORTED TYPES
import type { Browser, BrowserContext, ElementHandle, Page } from 'playwright-core';
import type { PageList } from '../inspect/collect.js';
// IMPORTED MODULES
import { ensureBrowser, loadPlaywright } from '../inspect/browser.js';
import { acquireBrowser } from '../inspect/browserpool.js';
import { MAX_NODES, collectSource } from '../inspect/collect.js';

// -- TYPES -- //

export type Setting = string | number | boolean;
export type StateAction = {
	do: 'click' | 'fill' | 'press' | 'hover';
	target?: string;
	value?: string;
};
/** How one state of a design is opened, and a text that is on show only then. */
export type DesignState = {
	name: string;
	settings?: Record<string, Setting>;
	actions: StateAction[];
	proof: string;
	/** The widths it can be opened at, when that is not all of them: a menu only the phone layout has. */
	widths?: number[];
};
export type DesignPage = { page: Page; errors: string[]; close: () => Promise<void> };

// -- CONSTANTS -- //

/** The policy the board serves a mockup with. Pinned against src/lib/server/mockups/serve.ts by tests/unit/importPolicy.test.ts. */
export const BOARD_POLICY =
	"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
const NO_CONNECTIONS = "connect-src data: blob:; webrtc 'block'";
const ADDRESS = 'http://design.invalid/';
const LOAD_TIMEOUT_MS = 20_000;
/** A Monday morning: a design that shows today's date shows the same one every time. */
const FIXED_TIME = new Date('2026-01-05T09:00:00Z');
const STILL =
	'*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important;caret-color:transparent!important}';
// A bundler that keeps function names (the tests run through one) calls __name inside a page function, so the page gets one
const INIT =
	'(()=>{globalThis.__name=globalThis.__name||((f)=>f);let s=1;Math.random=()=>{s=(s*16807)%2147483647;return s/2147483647};window.open=()=>null;window.print=()=>{};' +
	// A link to another board or site would leave the page empty: its handlers run, the page stays
	"addEventListener('click',(e)=>{const a=e.composedPath().find((n)=>n instanceof Element&&n.matches('a[href]'));if(a&&!a.getAttribute('href').startsWith('#'))e.preventDefault()},true);" +
	"addEventListener('submit',(e)=>e.preventDefault(),true);})()";

// -- FUNCTIONS -- //

/** One browser of the bridge's own for a whole import, closed at the end. */
export async function withDesignBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
	await ensureBrowser(() => undefined);
	const lease = await acquireBrowser({ hosts: [], dedicated: false });
	try {
		const { chromium } = await loadPlaywright();
		const browser = await chromium.connect(lease.wsEndpoint());
		try {
			return await fn(browser as unknown as Browser);
		} finally {
			await browser.close().catch(() => undefined);
		}
	} finally {
		await lease.release().catch(() => undefined);
	}
}

/** Waits for some work on a page, but never for ever: a page that never rests again must not hold up an import. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, no) => {
		timer = setTimeout(() => no(new Error('the page did not answer in time')), ms);
	});
	// Whichever comes second is nobody's any more
	work.catch(() => undefined);
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** Opens one page of a design and waits until it has drawn itself. */
export async function openDesign(
	browser: Browser,
	o: { html: string; sandboxed: boolean; width: number; height: number }
): Promise<DesignPage> {
	const context: BrowserContext = await browser.newContext({
		viewport: { width: o.width, height: o.height },
		reducedMotion: 'reduce',
		colorScheme: 'light',
		locale: 'en-GB',
		timezoneId: 'UTC',
		serviceWorkers: 'block',
		acceptDownloads: false
	});
	const errors: string[] = [];
	try {
		await context.addInitScript(INIT);
		await context.route('**/*', (route) => {
			const url = route.request().url();
			if (url === ADDRESS)
				return route.fulfill({
					status: 200,
					contentType: 'text/html; charset=utf-8',
					// The original may run its own code, but it reaches nothing: a socket is not a request, so the routes below never see it
					headers: { 'content-security-policy': o.sandboxed ? BOARD_POLICY : NO_CONNECTIONS },
					body: o.html
				});
			if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
			return route.abort();
		});
		const page = await context.newPage();
		await page.clock.setFixedTime(FIXED_TIME);
		page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
		page.on('pageerror', (e) => errors.push(String(e.message ?? e).slice(0, 300)));
		page.on('console', (m) => {
			// A script the policy refuses is the one thing that must never be missed; a font that does not load is named elsewhere
			if (
				m.type() === 'error' &&
				/Content Security Policy/i.test(m.text()) &&
				/script|eval/i.test(m.text()) &&
				!/font/i.test(m.text())
			)
				errors.push(m.text().slice(0, 300));
		});
		await page.goto(ADDRESS, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS });
		await page.addStyleTag({ content: STILL }).catch(() => undefined);
		await settle(page);
		return { page, errors, close: () => context.close().catch(() => undefined) };
	} catch (e) {
		await context.close().catch(() => undefined);
		throw e;
	}
}

/** Waits until the page has something on show and stops changing: two looks in a row are the same, for at most eight seconds. */
export async function settle(page: Page): Promise<void> {
	await page
		.evaluate(() =>
			Promise.race([
				document.fonts.ready.then(() => true),
				new Promise((r) => setTimeout(() => r(true), 3000))
			])
		)
		.catch(() => undefined);
	let last = '';
	for (let i = 0; i < 80; i++) {
		const now = await page
			.evaluate(
				() =>
					`${document.body.querySelectorAll('*').length}|${document.body.innerText.length}|${document.documentElement.scrollHeight}`
			)
			.catch(() => '');
		// A packed page starts empty and draws itself once its scripts ran
		if (now === last && !now.includes('|0|') && i > 1) return;
		last = now;
		await page.waitForTimeout(100);
	}
}

/** Reads what is on show. */
export const readPage = (page: Page, within?: string): Promise<PageList> =>
	page.evaluate(collectSource({ within, max: MAX_NODES })) as Promise<PageList>;

/**
 * `role|words|2`: the second control of that role with those words. A packed design numbers its parts, and that number may stand as a
 * fourth part: the phone layout gives the same button shorter words, and it is still found.
 */
export const targetOf = (role: string, words: string, nth = 1, part = '') =>
	`${role}|${words.replace(/\|/g, ' ').slice(0, 200)}|${nth}${/^\d+$/.test(part) ? `|${part}` : ''}`;

/** Runs in the page: finds a control by its role, words and number, the way the collector names it. */
function findControl(target: string): Element | null {
	const [role, words, nth, part] = target.split('|');
	const plain = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase();
	const CONTROL = 'button,a[href],input:not([type=hidden]),select,textarea,summary,[role]';
	const roleOf = (el: Element) => {
		const own = el.getAttribute('role');
		if (own) return own.split(' ')[0].toLowerCase();
		const t = el.tagName.toLowerCase();
		if (t === 'a') return 'link';
		if (t === 'button' || t === 'summary') return 'button';
		if (t === 'select') return 'combobox';
		if (t === 'textarea') return 'textbox';
		const type = (el.getAttribute('type') ?? 'text').toLowerCase();
		if (type === 'checkbox' || type === 'radio') return type;
		if (type === 'range') return 'slider';
		return ['button', 'submit', 'reset'].includes(type) ? 'button' : 'textbox';
	};
	const want = plain(words);
	const found: Element[] = [];
	const look = (root: ParentNode) => {
		for (const el of Array.from(root.querySelectorAll('*'))) {
			if (el.shadowRoot) look(el.shadowRoot);
			if (!el.matches(CONTROL) || roleOf(el) !== role) continue;
			const r = el.getBoundingClientRect();
			if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === 'hidden') continue;
			const names = [
				(el as HTMLElement).innerText,
				el.getAttribute('aria-label'),
				el.getAttribute('title'),
				el.getAttribute('placeholder')
			].map(plain);
			if (
				want
					? names.some((n) => n === want || (want.length > 24 && n.startsWith(want)))
					: names.every((n) => !n)
			)
				found.push(el);
		}
	};
	look(document);
	const named = found[(Number(nth) || 1) - 1];
	if (named || !/^\d+$/.test(part ?? '')) return named ?? null;
	return (
		Array.from(document.querySelectorAll(`[data-dc-tpl="${part}"]`)).find((el) => {
			const r = el.getBoundingClientRect();
			return r.width >= 2 && r.height >= 2 && getComputedStyle(el).visibility !== 'hidden';
		}) ?? null
	);
}

const findSource = (target: string) =>
	`(()=>{const __name=(f)=>f;return (${findControl.toString()})(${JSON.stringify(target)})})()`;

/** Opens a state: its settings first, then its actions in order. Returns why it could not, or null. */
export async function enterState(page: Page, state: DesignState): Promise<string | null> {
	if (state.settings && Object.keys(state.settings).length) {
		const done = await page.evaluate((props) => {
			const w = window as unknown as {
				__dcSetProps?: (name: string, props: unknown) => void;
				__dcRootName?: () => string;
			};
			if (!w.__dcSetProps || !w.__dcRootName) return false;
			w.__dcSetProps(w.__dcRootName(), props);
			return true;
		}, state.settings);
		if (!done) return 'this design takes no settings from outside';
		await settle(page);
	}
	for (const [i, a] of state.actions.entries()) {
		const nth = `action ${i + 1}`;
		if (a.do === 'press') {
			await page.keyboard.press(a.value ?? 'Escape');
			await settle(page);
			continue;
		}
		const handle = await page.evaluateHandle(findSource(a.target ?? ''));
		const el = handle.asElement() as ElementHandle<HTMLElement> | null;
		if (!el) return `${nth}: nothing on the page is "${a.target ?? ''}"`;
		try {
			if (a.do === 'hover') await el.hover({ timeout: 3000 });
			else if (a.do === 'fill') await el.fill(a.value ?? '', { timeout: 3000 });
			else {
				await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
				await el.click({ timeout: 3000 });
			}
		} catch {
			return `${nth}: "${a.target ?? ''}" cannot be used`;
		} finally {
			await handle.dispose().catch(() => undefined);
		}
		await settle(page);
	}
	await page.evaluate(() => scrollTo({ left: 0, top: 0, behavior: 'instant' }));
	if (state.proof) {
		const there = await page.evaluate(
			// Spaces do not count: two parts of a line side by side have none between them in one reading and a break in another
			(t) => document.body.innerText.replace(/\s+/g, '').toLowerCase().includes(t),
			state.proof.replace(/\s+/g, '').toLowerCase()
		);
		if (!there) return `its proof text "${state.proof.slice(0, 80)}" is not on the page`;
	}
	return null;
}

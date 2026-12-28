// UNPACKING AND PREPARING A HANDED-OVER DESIGN (AFB-20261228-0205): BOTH LEVELS OF THE PACKED EXPORT, THE ONE NAMED TRANSFORM, AND
// PLAIN REFUSALS FOR WHAT WOULD BE TAKEN IN HALF

// IMPORTED DEP-MODULES
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { RUNTIME_SITE, inlineScript, patchRuntime, prepareBoard } from './prepare.js';
import { boardKey, unpackDesign } from './unpack.js';

// -- CONSTANTS -- //

const RUNTIME = `// GENERATED from dc-runtime
var te=1;function U(){return 2}${RUNTIME_SITE}...n?["__dcGotScope"]:[],e+\`
;return (typeof Component!=="undefined"&&\`+(n?"x":"Component")+")||undefined;")(te,te,U(),n)}var Uo=1;`;
const PROPS =
	'{&quot;stage&quot;:{&quot;editor&quot;:&quot;enum&quot;,&quot;options&quot;:[&quot;live&quot;,&quot;before&quot;],&quot;default&quot;:&quot;live&quot;},&quot;$preview&quot;:{&quot;width&quot;:1440,&quot;height&quot;:900}}';

// -- FUNCTIONS -- //

const bytes = (s: string) => new TextEncoder().encode(s);
const entry = (mime: string, body: string, compressed = true) => ({
	mime,
	compressed,
	data: (compressed ? gzipSync(body) : Buffer.from(body)).toString('base64')
});
const bundle = (parts: Record<string, unknown>) =>
	`<!DOCTYPE html><html><head></head><body>${Object.entries(parts)
		.map(
			([k, v]) =>
				`<script type="__bundler/${k}">${JSON.stringify(v).replace(/</g, '\\u003c')}</script>`
		)
		.join('')}</body></html>`;
const template = (title: string, extra = '') =>
	`<!DOCTYPE html><html><head><title>${title}</title><script src="rt-1"></script></head><body><x-dc><style>@font-face{src:url("font-1")}@font-face{src:url(https://fonts.example/a.woff2)}</style>${extra}<h1>{{t}}</h1></x-dc><script type="text/x-dc" data-dc-script="" data-props="${PROPS}">class Component extends DCLogic{renderVals(){return{t:"</b>"}}}</script></body></html>`;
const page = (title: string, extra = '', runtime = RUNTIME) =>
	bundle({
		manifest: {
			'rt-1': entry('text/javascript', runtime),
			'lib-1': entry('text/javascript', 'window.React={}'),
			'font-1': entry('font/woff2', 'FONT', false)
		},
		ext_resources: [['https://cdn.example/react.js', 'lib-1']],
		template: template(title, extra)
	});
const canvas = (...pages: string[]) =>
	bundle({
		manifest: Object.fromEntries(pages.map((p, i) => [`p-${i}`, entry('text/html', p)])),
		ext_resources: [],
		page_order: pages.map((_, i) => `p-${i}`),
		template: '<html></html>'
	});

describe('unpackDesign', () => {
	it('reads both levels of a packed export, in its own order, and keeps the original of each page', () => {
		const u = unpackDesign(bytes(canvas(page('Hotel Overview'), page('Hotel Overview'))));
		expect(u.format).toBe('packed');
		expect(u.boards.map((b) => b.key)).toEqual(['hotel-overview', 'hotel-overview-2']);
		expect(u.boards[0].original).toContain('__bundler/template');
		expect(u.boards[0].bundle?.resources.size).toBe(3);
		expect(u.boards[0].bundle?.outside.get('https://cdn.example/react.js')).toBe('lib-1');
	});

	it('takes a plain page as one board', () => {
		const u = unpackDesign(bytes('<!doctype html><title>Sign &amp; in</title><p>x</p>'));
		expect(u).toMatchObject({ format: 'html', boards: [{ key: 'sign-in', title: 'Sign & in' }] });
	});

	it('refuses what it does not know, and a file that is cut off', () => {
		expect(() => unpackDesign(bytes('%PDF-1.7'))).toThrow(/not an HTML design/);
		const cut = canvas(page('A'));
		expect(() => unpackDesign(bytes(cut.slice(0, cut.indexOf('</script>'))))).toThrow(/cut off/);
		expect(() =>
			unpackDesign(bytes(bundle({ manifest: {}, page_order: ['gone'], template: 'x' })))
		).toThrow(/missing/);
	});

	it('gives short keys that never repeat', () => {
		const taken = new Set<string>();
		expect(boardKey('Bid form: hotel manager after a hand-over', taken)).toBe(
			'bid-form-hotel-manager-after-a-hand'
		);
		expect(boardKey('***', taken)).toBe('board');
		expect(boardKey('***', taken)).toBe('board-2');
	});
});

describe('prepareBoard', () => {
	const board = (html: string) => unpackDesign(bytes(canvas(html))).boards[0];

	it('puts everything inline, declares the tier and makes only the named transform', () => {
		const p = prepareBoard(board(page('Overview')));
		expect(p.html).toContain('"fidelity":"handover"');
		expect(p.html).toContain('data:font/woff2;base64,');
		expect(p.html).not.toContain('src="rt-1"');
		expect(p.html.indexOf('window.React={}')).toBeLessThan(p.html.indexOf('data-part="runtime"'));
		expect(p.html).toContain('if(window.__boardLogic)return window.__boardLogic(te,te,U());');
		expect(p.html).toContain('window.__boardLogic=function(DCLogic,StreamableLogic,React)');
		// The visible markup is word for word the template's
		expect(p.html).toContain('<h1>{{t}}</h1>');
		expect(p.missing).toEqual(['https://fonts.example/a.woff2']);
		expect(p.settings).toEqual({ stage: { options: ['live', 'before'], default: 'live' } });
		expect(p.preview).toEqual({ width: 1440, height: 900 });
	});

	it('refuses another runtime, parts from other files, and files beside a plain page', () => {
		expect(() =>
			prepareBoard(board(page('A', '', '// dc-runtime\nnew Function("Other")')))
		).toThrow(/another version/);
		expect(() => patchRuntime(RUNTIME + RUNTIME)).toThrow(/another version/);
		expect(() => prepareBoard(board(page('A', '<x-import src="b"></x-import>')))).toThrow(
			/x-import/
		);
		const plain = unpackDesign(bytes('<!doctype html><link rel="stylesheet" href="a.css">'));
		expect(() => prepareBoard(plain.boards[0])).toThrow(/a\.css/);
	});

	it('writes script text that cannot end its tag', () => {
		expect(inlineScript('a="</script><!--"')).toBe('a="<\\/script>\\x3C!--"');
	});

	it('replaces a tier a plain page gave itself', () => {
		const plain = unpackDesign(
			bytes(
				`<!doctype html><html><head><meta name="afb-config" content='{"fidelity":"high"}'></head></html>`
			)
		);
		const html = prepareBoard(plain.boards[0]).html;
		expect(html.match(/afb-config/g)).toHaveLength(1);
		expect(html).toContain('"fidelity":"handover"');
	});
});

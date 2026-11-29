// IMPORTED TYPES
import type { ReportKit } from './html';
import type { ReportSpecInput } from './spec';
// IMPORTED DEP-MODULES
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { generatePalette } from '../theme/palette';
import { REPORT_FONT_FACES, REPORT_FONT_FAMILIES, fontFacesOf, reportFontCss } from './fonts';
import { reportHtml, safeKit } from './html';
import { parseReportSpec } from './spec';
import { REPORT_LAYOUT_SOURCE } from './template.css';

// -- CONSTANTS -- //

const SCREEN_ID = '11111111-2222-4333-8444-555555555555';
const kit: ReportKit = {
	logo: null,
	accent: '#1f6f5c',
	accentInk: '#ffffff',
	accentSoft: '#e3f2ee',
	accentText: '#17594a',
	byline: 'Prepared by the test team',
	footer: 'Test company'
};
const input: ReportSpecInput = {
	title: 'Reports <b>for</b> every plan',
	summary: 'One "short" document & nothing else.',
	date: '28 November 2026',
	sections: {
		summary: [
			{ type: 'p', text: '<script>alert(1)</script>' },
			{
				type: 'before-now',
				rows: [{ detail: 'Sharing', before: '<i>By hand</i>', now: 'One file' }]
			}
		],
		looks: [
			{
				type: 'figure',
				screen: 'item-report-tab',
				caption: 'The tab',
				marks: [
					{ n: 2, x: 50, y: 40, w: 20.126, h: 10, label: 'Second <mark>' },
					{ n: 1, x: 10, y: 12.5, w: 30, h: 10, label: 'First' }
				]
			}
		],
		notes: [{ type: 'callout', tone: 'caution', title: 'Note', text: "It's ready." }]
	}
};
const figures = { 'item-report-tab': { id: SCREEN_ID } };
const html = (over: Partial<ReportKit> = {}, spec = input) =>
	reportHtml(parseReportSpec(spec), { ...kit, ...over }, figures, '/* fonts */');

describe('the HTML of a report', () => {
	it('escapes every string of the spec and of the kit', () => {
		const out = html({ byline: '<img src=x onerror=1>', footer: '"quoted" & <b>' });
		expect(out).not.toContain('<script>alert');
		expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(out).toContain('Reports &lt;b&gt;for&lt;/b&gt; every plan');
		expect(out).toContain('&lt;i&gt;By hand&lt;/i&gt;');
		expect(out).toContain('Second &lt;mark&gt;');
		expect(out).toContain('It&#39;s ready.');
		expect(out).toContain('&lt;img src=x onerror=1&gt;');
		expect(out).toContain('data-footer="&quot;quoted&quot; &amp; &lt;b&gt;"');
	});

	it('forbids scripts and carries none', () => {
		const out = html();
		expect(out).toContain("script-src 'none'");
		expect(out).not.toMatch(/<script/i);
		expect(out).not.toMatch(/\son\w+=/i);
	});

	it('places the marks by percent, in number order, with a legend', () => {
		const out = html();
		expect(out).toContain(`<img src="pictures/${SCREEN_ID}" alt="">`);
		expect(out).toContain('style="left:10%;top:12.5%;width:30%;height:10%"><b>1</b>');
		expect(out).toContain('style="left:50%;top:40%;width:20.13%;height:10%"><b>2</b>');
		expect(out.indexOf('<b>1</b>')).toBeLessThan(out.indexOf('<b>2</b>'));
		expect(out).toContain('<ol class="legend">');
	});

	it('numbers only the sections that have blocks', () => {
		const out = html();
		expect(out).toContain('<span class="num">01</span><span>Summary</span>');
		expect(out).toContain('<span class="num">02</span><span>How it looks</span>');
		expect(out).toContain('<span class="num">03</span><span>Good to know</span>');
		expect(out).not.toContain('What changed');
	});

	it('prints no logo, byline or footer when the kit has none', () => {
		const out = html({ byline: ' ', footer: '' });
		expect(out).not.toContain('class="logo"');
		expect(out).toContain('<div class="meta">28 November 2026</div>');
		expect(out).toContain('data-footer=""');
	});

	it('uses a colour or a logo only in the form the board makes', () => {
		const safe = safeKit({
			...kit,
			accent: 'red;background:url(x)',
			logo: 'javascript:alert(1)'
		});
		expect(safe.accent).toBe('#2563eb');
		expect(safe.logo).toBeNull();
		expect(safeKit({ ...kit, logo: 'data:image/png;base64,AAAA' }).logo).toBe(
			'data:image/png;base64,AAAA'
		);
	});

	it('keeps a very long title as text that wraps', () => {
		const long = 'A'.repeat(120);
		expect(html({}, { ...input, title: long })).toContain(`<h1>${long}</h1>`);
	});

	it('refuses a figure whose screen has no picture', () => {
		expect(() => reportHtml(parseReportSpec(input), kit, {}, '')).toThrow(/has no picture/);
	});
});

describe('the style of a report (AFB-20261129-0041)', () => {
	it('keeps English, A4 and the organisation colour when the spec has no style', () => {
		const out = html();
		expect(out).toContain('<html lang="en">');
		expect(out).toContain('@page{size:210mm 297mm;margin:0}');
		expect(out).toContain('data-page-width="210" data-page-height="297"');
		expect(out).toContain('data-page-label="Page {n} of {total}"');
		expect(out).toContain('<th>Before</th><th>Now</th>');
		expect(out).toContain(`background:${kit.accent}`);
		expect(out).toContain("font-family:'Poppins',sans-serif");
	});

	it('prints Letter paper in exact millimetres', () => {
		const out = html({}, { ...input, style: { paper: 'letter' } });
		expect(out).toContain('@page{size:215.9mm 279.4mm;margin:0}');
		expect(out).toContain('data-page-width="215.9" data-page-height="279.4"');
		expect(out).toContain('.page{position:relative;width:215.9mm;height:279.4mm');
	});

	it('prints the headings and labels of another language, escaped', () => {
		const out = html(
			{},
			{
				...input,
				style: {
					language: 'sq',
					headings: {
						summary: 'Përmbledhje <b>',
						changed: 'Çfarë ndryshoi',
						looks: 'Si duket',
						checked: 'Si u kontrollua',
						notes: 'Mirë të dihet'
					},
					labels: { before: 'Më parë', now: 'Tani', page: 'Faqja {n} nga {total}' }
				}
			}
		);
		expect(out).toContain('<html lang="sq">');
		expect(out).toContain('<span>Përmbledhje &lt;b&gt;</span>');
		expect(out).toContain('<th>Më parë</th><th>Tani</th>');
		expect(out).toContain('data-page-label="Faqja {n} nga {total}"');
		expect(out).not.toContain('<span>Summary</span>');
	});

	it('makes a preset or a colour of its own readable through the palette generator', () => {
		const preset = html({}, { ...input, style: { colour: 'teal' } });
		const own = html({}, { ...input, style: { colour: '#0D9488' } });
		const pal = generatePalette('#0d9488').light;
		for (const out of [preset, own]) {
			expect(out).toContain(`background:${pal.accent};color:${pal.accentInk}`);
			expect(out).not.toContain(`background:${kit.accent}`);
		}
		expect(html({}, { ...input, style: { colour: 'org' } })).toContain(`background:${kit.accent}`);
	});
});

describe('the fonts and the layout function of a report', () => {
	it('lists exactly the font faces src/app.css declares, so a renamed file cannot be missed', () => {
		const app = fontFacesOf(readFileSync(join(process.cwd(), 'src', 'app.css'), 'utf8'));
		// Each family is more than one file, and every one of them is carried
		expect(app.length).toBeGreaterThanOrEqual(12);
		expect(REPORT_FONT_FACES).toEqual(app);
		for (const family of REPORT_FONT_FAMILIES)
			expect(app.some((f) => f.family === family)).toBe(true);
	});

	it('writes the faces with their ranges and makes the print wait for them', () => {
		const css = reportFontCss();
		for (const family of REPORT_FONT_FAMILIES) expect(css).toContain(`'${family}'`);
		expect(css).toContain('font-display:block');
		expect(css).not.toContain('swap');
		// What it writes reads back as the same list
		expect(fontFacesOf(css)).toEqual(REPORT_FONT_FACES);
	});

	it('is one self-contained function', () => {
		const layout = new Function(`return (${REPORT_LAYOUT_SOURCE})`)() as unknown;
		expect(typeof layout).toBe('function');
		expect(REPORT_LAYOUT_SOURCE).not.toMatch(/\bimport\b|\brequire\b/);
	});
});

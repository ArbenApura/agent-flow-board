// THE REPORT THEME OF A PROJECT (AFB-20261201-0048): A CLOSED SET, THE CONTRAST GUARD AND THE ORDER A REPORT'S LOOK IS RESOLVED IN

// IMPORTED TYPES
import type { ReportKit } from './html';
import type { ReportThemeInput } from './theme';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { reportHtml } from './html';
import { parseReportSpec } from './spec';
import { guardTheme, parseReportTheme, themeAssets, themedKit, themePairs } from './theme';

// -- CONSTANTS -- //

const LOGO = '11111111-2222-4333-8444-555555555555';
const FONT = '22222222-2222-4333-8444-555555555555';
/** A theme like the Dokoli one of the request: blue primary, green accent, Nunito Sans headings. */
const dokoli: ReportThemeInput = {
	name: 'Dokoli',
	colours: {
		primary: '#0B57A4',
		accent: '#16A34A',
		ink: '#0B2545',
		tint: '#E6F0FA',
		warn: '#B45309',
		danger: '#B91C1C',
		line: '#D6E2EE'
	},
	fonts: { heading: { family: 'Nunito Sans', weight: 800, assets: [FONT] } },
	logo: { asset: LOGO, maxHeightMm: 14, clearSpaceMm: 4 },
	header: { style: 'light-hero', rule: 'gradient' },
	footer: { left: 'Prepared by Mangoman Innovations', showPageNumber: true },
	sectionNumber: { shape: 'square', fill: 'primary' },
	table: { headerFill: 'primary', headerInk: '#FFFFFF', zebra: true, radius: 0 },
	callout: { radius: 12, borderLeft: 3 },
	voice: { audienceDefault: 'client', forbidSecondPerson: true, forbiddenWords: [] }
};
const base: ReportKit = {
	logo: null,
	accent: '#1f6f5c',
	accentInk: '#ffffff',
	accentSoft: '#e3f2ee',
	accentText: '#17594a',
	byline: 'Old byline',
	footer: 'Old footer'
};
const spec = parseReportSpec({
	title: 'Go-live checklist',
	summary: 'What was checked.',
	date: '1 December 2026',
	sections: [
		{
			id: 'list',
			title: 'Checklist',
			blocks: [{ type: 'table', headers: ['Check', 'Result'], rows: [['Backups', 'Done']] }]
		}
	]
});

// -- FUNCTIONS -- //

describe('the report theme of a project', () => {
	it('takes the Dokoli theme and names the files it needs, each with its kind', () => {
		const t = parseReportTheme(dokoli);
		expect(t.colours.primary).toBe('#0b57a4');
		expect(themeAssets(t)).toEqual([
			{ id: LOGO, kind: 'logo' },
			{ id: FONT, kind: 'font' }
		]);
	});

	it('is a closed set: code in any string field is refused or printed as text', () => {
		const evil = '}</style><script>alert(1)</script>';
		expect(() =>
			parseReportTheme({ ...dokoli, colours: { ...dokoli.colours, ink: 'red;}' } })
		).toThrow();
		expect(() =>
			parseReportTheme({
				...dokoli,
				fonts: { heading: { family: evil, weight: 700, assets: [FONT] } }
			})
		).toThrow(/letters, digits, spaces and dashes/);
		expect(() => parseReportTheme({ ...dokoli, logo: { asset: '../etc/passwd' } })).toThrow();
		expect(() => parseReportTheme({ ...dokoli, extra: 1 })).toThrow();
		expect(() =>
			parseReportTheme({ ...dokoli, logo: { asset: LOGO, maxHeightMm: 500 } })
		).toThrow();
		// The name and the footer are words a person wrote: they reach the page only as escaped text
		const t = parseReportTheme({ ...dokoli, name: evil, footer: { left: evil } });
		const html = reportHtml(
			spec,
			themedKit(base, t, { [FONT]: { id: FONT, mime: 'font/woff2' } }, null),
			{}
		);
		expect(html).not.toContain('<script>alert');
		expect(html.match(/<\/style>/g)).toHaveLength(1);
		expect(html).toContain('&lt;/style&gt;&lt;script&gt;');
	});

	it('refuses a colour pair below 4.5 to 1 and names it, or moves it in lightness when asked', () => {
		const pale = parseReportTheme({
			...dokoli,
			colours: { ...dokoli.colours, primary: '#8fb8e8' }
		});
		const refused = guardTheme(pale, false);
		expect(refused.failing.map((p) => p.name)).toContain('Table header text on its fill');
		expect(refused.changed).toEqual([]);
		const fixed = guardTheme(pale, true);
		expect(fixed.failing).toEqual([]);
		expect(fixed.changed.join('\n')).toMatch(/primary #8fb8e8 became #/);
		// The Dokoli colours pass as they are, status pills included: a status always prints its word
		const ok = guardTheme(parseReportTheme(dokoli), false);
		expect(ok.failing).toEqual([]);
		expect(themePairs(parseReportTheme(dokoli)).map((p) => p.name)).toContain('Status: open');
	});

	it('resolves the look in order: the report style, then the theme, then the organisation kit', () => {
		// No theme: the organisation's look as before
		expect(themedKit(base, null, {}, null)).toBe(base);
		const t = parseReportTheme(dokoli);
		const kit = themedKit(base, t, { [FONT]: { id: FONT, mime: 'font/woff2' } }, null);
		// The theme wins over the organisation: its logo, its colours, its footer; its byline is unset, so the old one stays
		expect(kit.logo).toBe(`assets/${LOGO}`);
		expect(kit.accent).toBe('#0b57a4');
		expect(kit.footer).toBe('Prepared by Mangoman Innovations');
		expect(kit.byline).toBe('Old byline');
		expect(kit.theme?.fontFaces).toEqual([
			{ family: 'Nunito Sans', weight: 800, src: `assets/${FONT}`, format: 'woff2' }
		]);
		// The report's own colour wins over the theme's primary
		const own = themedKit(base, t, {}, '#7c3aed');
		expect(own.accent).not.toBe('#0b57a4');
		// A font file the board does not know is left out, never guessed
		expect(themedKit(base, t, {}, null).theme?.fontFaces).toEqual([]);
	});

	it('prints the Dokoli look with no styling in the report: logo, heading font, blue table header, blue to green rule', () => {
		const html = reportHtml(
			spec,
			themedKit(base, parseReportTheme(dokoli), { [FONT]: { id: FONT, mime: 'font/woff2' } }, null),
			{}
		);
		expect(html).toContain(`<img class="logo" src="assets/${LOGO}"`);
		expect(html).toContain(`font-family:'Nunito Sans'`);
		expect(html).toContain(`src:url('assets/${FONT}') format('woff2')`);
		expect(html).toMatch(/th\{background:#0b57a4;color:#ffffff/);
		expect(html).toContain('linear-gradient(90deg,#0b57a4,#16a34a)');
		expect(html).toContain('Prepared by Mangoman Innovations');
	});
});

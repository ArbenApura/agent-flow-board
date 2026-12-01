// THE REPORT THEME COMMANDS (AFB-20261201-0048): A PROPOSAL FROM TOKENS AND NOTES, AND A PUSH THAT READS ONLY ITS OWN FILES
// The board is a stand-in here; the theme checks themselves are the board's and are tested in src/lib/report/theme.test.ts.

// IMPORTED DEP-MODULES
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { importTheme, pushTheme } from './theme.js';

// -- CONSTANTS -- //

const WOFF2 = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 9, 9, 9, 9]);

// -- FUNCTIONS -- //

describe('the report theme commands', () => {
	let dir = '';
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'afb-theme-'));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('proposes a theme from design tokens and brand notes, never pushing it', () => {
		const tokens = join(dir, 'tokens.json');
		writeFileSync(
			tokens,
			JSON.stringify({
				color: { brand: { primary: '#0B57A4' }, text: { default: '#0B2545' }, border: '#D6E2EE' }
			})
		);
		const notes = join(dir, 'branding-handover.md');
		writeFileSync(
			notes,
			'# Brand\n\nAccent green: #16A34A\nSoft background tint #E6F0FA\n\nHeading font: Nunito Sans\nBody font: Inter\n'
		);
		const out = join(dir, 'proposed.json');
		const made = importTheme({ from: [tokens, notes], out, name: 'Dokoli' });
		const theme = JSON.parse(readFileSync(out, 'utf8'));
		expect(theme.colours).toMatchObject({
			primary: '#0b57a4',
			accent: '#16a34a',
			ink: '#0b2545',
			tint: '#e6f0fa',
			line: '#d6e2ee'
		});
		expect(theme.fonts.heading.family).toBe('Nunito Sans');
		expect(theme.fonts.body.family).toBe('Inter');
		expect(made.defaulted).toEqual([]);
	});

	it('uploads the font files next to the theme and refuses one that leads outside its folder', async () => {
		const folder = join(dir, 'brand');
		mkdirSync(join(folder, 'fonts'), { recursive: true });
		writeFileSync(join(folder, 'fonts', 'NunitoSans.woff2'), WOFF2);
		writeFileSync(join(dir, 'outside.woff2'), WOFF2);
		const theme = {
			name: 'Dokoli',
			colours: {
				primary: '#0b57a4',
				accent: '#16a34a',
				ink: '#0b2545',
				tint: '#e6f0fa',
				line: '#d6e2ee'
			},
			fonts: { heading: { family: 'Nunito Sans', weight: 800, files: ['fonts/NunitoSans.woff2'] } }
		};
		const file = join(folder, 'report-theme.json');
		writeFileSync(file, JSON.stringify(theme));
		const calls: { method: string; path: string; body: unknown }[] = [];
		const options = {
			server: 'https://board.test',
			org: 'acme',
			token: 'afb_token',
			project: 'DOK',
			log: () => undefined,
			wait: async () => undefined,
			fetch: async (url: string, init?: RequestInit) => {
				const u = new URL(url);
				calls.push({ method: String(init?.method), path: u.pathname + u.search, body: init?.body });
				if (u.pathname.endsWith('/report-assets'))
					return new Response(
						JSON.stringify({ asset: { id: '22222222-2222-4333-8444-555555555555' } })
					);
				return new Response(JSON.stringify({ version: 1, changed: [], pairs: [] }));
			}
		};
		await pushTheme({ ...options, file });
		expect(calls[0].path).toContain('/projects/DOK/report-assets?kind=font&name=NunitoSans.woff2');
		const sent = JSON.parse(String(calls[1].body)) as {
			theme: { fonts: { heading: { assets: string[] } } };
		};
		expect(sent.theme.fonts.heading.assets).toEqual(['22222222-2222-4333-8444-555555555555']);
		// A file named outside the theme's own folder is never read or sent
		writeFileSync(
			file,
			JSON.stringify({
				...theme,
				fonts: { heading: { ...theme.fonts.heading, files: ['../outside.woff2'] } }
			})
		);
		calls.length = 0;
		await expect(pushTheme({ ...options, file })).rejects.toThrow(
			/outside the theme file's folder/
		);
		expect(calls).toEqual([]);
	});
});

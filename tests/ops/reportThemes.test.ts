// REPORT THEMES (AFB-20261201-0048): WHO MAY SET A THEME, THE CONTRAST GUARD, THE THEME FILES AND THEIR WALLS, THE ORDER A
// REPORT'S LOOK IS RESOLVED IN, AN OLD BRIDGE, THE THEME A REPORT RECORDS, AND THE FILES A PURGE ERASES

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { createItem } from '../../src/lib/server/ops/items';
import { deleteProject } from '../../src/lib/server/ops/projects';
import { reportHtmlFor, saveReport } from '../../src/lib/server/ops/reports';
import {
	getReportTheme,
	listThemeVersions,
	previewReportTheme,
	readProjectAsset,
	removeProjectAsset,
	restoreReportTheme,
	setReportTheme,
	uploadProjectAsset
} from '../../src/lib/server/ops/reportThemes';
import { ORG_DELETE_GRACE_DAYS } from '../../src/lib/shared/orgDeletion';
import { purgeProject } from '../../src/lib/server/orgs/purge';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const DAY = 24 * 60 * 60 * 1000;
/** The first bytes of a WOFF2 font and of a PNG picture, with a little more after them. */
const woff2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 1, 2, 3, 4]);
const png = new Uint8Array([
	137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1
]);
const svg = new Uint8Array(
	Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
);
const colours = {
	primary: '#0b57a4',
	accent: '#16a34a',
	ink: '#0b2545',
	tint: '#e6f0fa',
	line: '#d6e2ee'
};
const spec = {
	title: 'Go-live checklist',
	summary: 'What was checked before the move.',
	date: '1 December 2026',
	sections: [
		{ id: 'list', title: 'Checklist', blocks: [{ type: 'p', text: 'Every check passed.' }] }
	]
};
const b64 = (s: string | Uint8Array) => Buffer.from(s).toString('base64');

// -- FUNCTIONS -- //

describe('report themes', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('themes-test-secret-0123456789');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (who: keyof World['people'], requestId?: string) => ({
		...w.ctx(who, requestId ? { requestId } : {}),
		services
	});

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('answers a starter when there is none, and lets only project admins save one', async () => {
		const none = await getReportTheme(as('viewer'), w.projectKey);
		expect(none.theme).toBeNull();
		expect(none.starter?.colours).toBeDefined();
		expect(none.canManage).toBe(false);
		await expect(
			setReportTheme(as('member'), { project: w.projectKey, theme: { name: 'Dokoli', colours } })
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(getReportTheme(as('guest'), w.projectKey)).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		const saved = await setReportTheme(as('admin'), {
			project: w.projectKey,
			theme: { name: 'Dokoli', colours }
		});
		expect(saved.version).toBe(1);
		expect((await getReportTheme(as('viewer'), w.projectKey)).version).toBe(1);
	});

	it('refuses a weak colour pair and names it, or moves it when asked to adjust', async () => {
		const pale = { name: 'Pale', colours: { ...colours, primary: '#9cc3ee' } };
		await expect(
			setReportTheme(as('admin'), { project: w.projectKey, theme: pale })
		).rejects.toThrow(/Table header text on its fill/);
		const fixed = await setReportTheme(as('admin'), {
			project: w.projectKey,
			theme: pale,
			adjust: true
		});
		expect(fixed.changed.length).toBeGreaterThan(0);
		expect(fixed.pairs.every((p) => p.ok)).toBe(true);
	});

	it('stores theme files by their bytes, never an SVG, and keeps each to its own project', async () => {
		await expect(
			uploadProjectAsset(
				as('member'),
				{ project: w.projectKey, kind: 'font', name: 'x.woff2' },
				woff2
			)
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			uploadProjectAsset(
				as('admin'),
				{ project: w.projectKey, kind: 'logo', name: 'logo.svg' },
				svg
			)
		).rejects.toThrow(/PNG, JPEG or WebP/);
		await expect(
			uploadProjectAsset(as('admin'), { project: w.projectKey, kind: 'font', name: 'x.woff2' }, png)
		).rejects.toThrow(/not a font file/);
		const font = await uploadProjectAsset(
			as('admin'),
			{ project: w.projectKey, kind: 'font', name: 'NunitoSans.woff2' },
			woff2
		);
		expect(font.asset).toMatchObject({ kind: 'font', mime: 'font/woff2' });
		const logo = await uploadProjectAsset(
			as('admin'),
			{ project: w.projectKey, kind: 'logo', name: 'logo.png' },
			png
		);
		// A viewer reads them, which the bridge needs to print
		expect(
			(await readProjectAsset(as('viewer'), { project: w.projectKey, asset: font.asset.id })).mime
		).toBe('font/woff2');
		// A theme may name only this project's files, each as the kind it is
		await expect(
			setReportTheme(as('admin'), {
				project: w.projectKey,
				theme: { name: 'Mixed', colours, logo: { asset: font.asset.id } }
			})
		).rejects.toThrow(/is a font, but the theme uses it as a logo/);
		const themed = await setReportTheme(as('admin'), {
			project: w.projectKey,
			theme: {
				name: 'Dokoli',
				colours,
				logo: { asset: logo.asset.id },
				fonts: { heading: { family: 'Nunito Sans', weight: 800, assets: [font.asset.id] } }
			}
		});
		// A file the theme in use names is kept
		await expect(
			removeProjectAsset(as('admin'), { project: w.projectKey, asset: logo.asset.id })
		).rejects.toMatchObject({ code: 'CONFLICT' });
		// Another project's file id reads as nothing, from a project of another organisation too
		const other = { ...as('admin'), orgId: w.other.orgId };
		await expect(
			readProjectAsset(other, {
				project: `OTH${w.projectKey.replace(/\D/g, '')}`,
				asset: font.asset.id
			})
		).rejects.toBeTruthy();
		await expect(
			readProjectAsset(as('viewer'), {
				project: w.projectKey,
				asset: '99999999-2222-4333-8444-555555555555'
			})
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(themed.version).toBeGreaterThan(1);
	});

	it('builds with the theme: refuses an old bridge, answers the files and records the version on the report', async () => {
		const p = await createItem(as('member'), {
			project: w.projectKey,
			title: 'Themed plan',
			...PLAN
		});
		// A bridge that cannot fetch theme files says nothing about them, and is told to update
		await expect(reportHtmlFor(as('member'), { item: p.ref, spec })).rejects.toThrow(
			/Update the bridge/
		);
		const ok = await reportHtmlFor(as('member'), { item: p.ref, spec, bridge: { assets: true } });
		expect(ok.ok).toBe(true);
		if (!ok.ok) return;
		expect(ok.assets).toHaveLength(2);
		expect(ok.families).toEqual(['Nunito Sans']);
		expect(ok.theme?.name).toBe('Dokoli');
		expect(ok.html).toContain(`font-family:'Nunito Sans'`);
		const save = {
			item: p.ref,
			spec,
			pdf: b64('%PDF-1.7 themed'),
			pages: [b64(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1]))]
		};
		await expect(
			saveReport(as('member'), { ...save, theme: { name: 'Dokoli', version: 999 } })
		).rejects.toMatchObject({ code: 'INVALID' });
		const made = await saveReport(as('member'), { ...save, theme: ok.theme });
		expect(made.report.theme).toEqual(ok.theme);
		// A pinned older version builds with that version's look
		const pinned = await reportHtmlFor(as('member'), {
			item: p.ref,
			spec: { ...spec, themeVersion: 1 }
		});
		expect(pinned.ok && pinned.theme?.version).toBe(1);
	});

	it('previews a theme with its files inlined, refuses a weak one and adjusts it when asked', async () => {
		const shown = await previewReportTheme(as('viewer'), { project: w.projectKey, inline: true });
		expect(shown.html).toContain('data:font/woff2;base64,');
		expect(shown.html).toContain("script-src 'none'");
		expect(shown.html).not.toMatch(/assets\/[0-9a-f-]{36}/);
		const pale = { name: 'Pale', colours: { ...colours, primary: '#9cc3ee' } };
		await expect(
			previewReportTheme(as('viewer'), { project: w.projectKey, theme: pale, inline: true })
		).rejects.toMatchObject({ code: 'INVALID' });
		const adjusted = await previewReportTheme(as('viewer'), {
			project: w.projectKey,
			theme: pale,
			adjust: true,
			inline: true
		});
		expect(adjusted.html).not.toContain('#9cc3ee');
		// For the bridge the files stay addresses it fulfils itself, with the layout function
		const forBridge = await previewReportTheme(as('viewer'), { project: w.projectKey });
		expect('layout' in forBridge && forBridge.assets.length).toBe(2);
	});

	it('lists the versions newest first and puts an old one back as a new version', async () => {
		const before = await listThemeVersions(as('viewer'), w.projectKey);
		expect(before.versions[0].inUse).toBe(true);
		const back = await restoreReportTheme(as('admin'), { project: w.projectKey, version: 1 });
		expect(back.version).toBe(before.versions[0].version + 1);
		expect((await getReportTheme(as('viewer'), w.projectKey)).theme?.name).toBe('Dokoli');
	});

	it('reads nothing of a deleted project, and its purge erases the theme files', async () => {
		const files = () => [...storage.files.keys()].filter((k) => k.startsWith('project-assets/'));
		expect(files().length).toBe(2);
		await deleteProject(w.ctx('owner'), { project: w.projectKey, typedName: w.projectKey });
		await expect(getReportTheme(as('admin'), w.projectKey)).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		const later = new Date(Date.now() + (ORG_DELETE_GRACE_DAYS + 1) * DAY);
		expect(await purgeProject({ handle: db, storage }, w.orgId, w.projectId, later)).toBe('purged');
		expect(files()).toEqual([]);
	});
});

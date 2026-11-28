// SCREEN MARKERS (AFB-20261128-1126): STORED WITH A PICTURE, REPLACED WITH IT, CHECKED AGAINST ITS REAL SIZE, AND HIDDEN WITH ITS PLAN

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { createItem, updateItem } from '../../src/lib/server/ops/items';
import {
	addScreen,
	listScreens,
	removeScreen,
	setScreenMarks
} from '../../src/lib/server/ops/screens';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
/** A small PNG-looking file with a real header (its width and height), made different by its last bytes. */
const png = (n: number, width = 1440, height = 900) => {
	const b = new Uint8Array(33);
	b.set(SIG);
	b[11] = 13;
	b.set([0x49, 0x48, 0x44, 0x52], 12);
	new DataView(b.buffer).setUint32(16, width);
	new DataView(b.buffer).setUint32(20, height);
	b[29] = Math.floor(n / 256);
	b[30] = n % 256;
	return b;
};
const sum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const base = (screenKey = 'topbar') => ({ screenKey, mode: 'light' as const, width: 1440 });
const mark = (
	n: number,
	over: Partial<{
		kind: 'change' | 'look' | 'problem';
		x: number;
		y: number;
		w: number;
		h: number;
		text: string;
	}> = {}
) => ({
	n,
	kind: 'change' as const,
	x: 16,
	y: 12,
	w: 180,
	h: 40,
	text: `Marker ${n}`,
	...over
});

// -- FUNCTIONS -- //

describe('screen markers', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('screen-marks-test-secret-0123456789');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (who: keyof World['people'], requestId?: string) => ({
		...w.ctx(who, requestId ? { requestId } : {}),
		services
	});
	const plan = (title: string) =>
		createItem(as('member'), { project: w.projectKey, title, ...PLAN });
	const markersOf = async (ref: string, who: keyof World['people'] = 'member') =>
		(await listScreens(as(who), ref)).screens.map((s) => s.markers);

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('stores the markers that come with a picture, with the size of the picture', async () => {
		const p = await plan('Marks with the picture');
		const made = await addScreen(as('member'), { item: p.ref, ...base() }, png(1), {
			marks: [mark(2, { kind: 'problem', text: '  Label is cut  ' }), mark(1)]
		});
		expect(made.markers).toBe(2);
		const [s] = (await listScreens(as('viewer'), p.ref)).screens;
		expect(s.pixelWidth).toBe(1440);
		expect(s.pixelHeight).toBe(900);
		expect(s.markers).toEqual([
			{ n: 1, kind: 'change', x: 16, y: 12, w: 180, h: 40, text: 'Marker 1' },
			{ n: 2, kind: 'problem', x: 16, y: 12, w: 180, h: 40, text: 'Label is cut' }
		]);
		// The marker rows carry the org and the project of their picture
		const rows = await db.admin.query<{ same: boolean }>(
			`select (m.org_id = s.org_id and m.project_id = s.project_id) as same from screen_mark m join screen s on s.id = m.screen_id where s.id = '${made.screen.id}'`
		);
		expect(rows.map((r) => r.same)).toEqual([true, true]);
	});

	it('replaces, clears and refuses markers sent on their own, tied to the picture by its checksum', async () => {
		const p = await plan('Marks on their own');
		const bytes = png(2);
		const { screen: s, markers } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		expect(markers).toBe(0);
		expect(
			await setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks: [mark(1), mark(2)] })
		).toEqual({ id: s.id, markers: 2 });
		expect(
			await setScreenMarks(as('member'), s.id, {
				checksum: sum(bytes),
				marks: [mark(1, { text: 'Only one now' })]
			})
		).toEqual({ id: s.id, markers: 1 });
		expect(await markersOf(p.ref)).toEqual([
			[expect.objectContaining({ n: 1, text: 'Only one now' })]
		]);
		// Markers made for another picture are never drawn on this one
		await expect(
			setScreenMarks(as('member'), s.id, { checksum: sum(png(99)), marks: [mark(1)] })
		).rejects.toMatchObject({ code: 'CONFLICT' });
		await expect(
			setScreenMarks(as('viewer'), s.id, { checksum: sum(bytes), marks: [] })
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(await setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks: [] })).toEqual({
			id: s.id,
			markers: 0
		});
		expect(await markersOf(p.ref)).toEqual([[]]);
	});

	it('answers a repeated request with the first result and writes nothing twice', async () => {
		const p = await plan('Marks replay');
		const bytes = png(3);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		const first = await setScreenMarks(as('member', 'marks-replay-0001'), s.id, {
			checksum: sum(bytes),
			marks: [mark(1)]
		});
		await setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks: [] });
		expect(
			await setScreenMarks(as('member', 'marks-replay-0001'), s.id, {
				checksum: sum(bytes),
				marks: [mark(1)]
			})
		).toEqual(first);
		expect(await markersOf(p.ref)).toEqual([[]]);
	});

	it('clears the markers when the picture changes, and leaves them when the same picture comes again', async () => {
		const p = await plan('Marks and retakes');
		const first = png(4);
		await addScreen(as('member'), { item: p.ref, ...base() }, first, { marks: [mark(1)] });
		// The same picture with no markers named leaves them; with markers named it replaces them
		expect((await addScreen(as('member'), { item: p.ref, ...base() }, first)).markers).toBe(1);
		expect(
			(
				await addScreen(as('member'), { item: p.ref, ...base() }, first, {
					marks: [mark(1), mark(2)]
				})
			).markers
		).toBe(2);
		// A second picture becomes the latest: the first keeps its own markers, the new one starts with none
		const latest = png(5);
		const made = await addScreen(as('member'), { item: p.ref, ...base() }, latest, {
			marks: [mark(1, { kind: 'look' })]
		});
		expect(made.screen.role).toBe('after');
		expect(await markersOf(p.ref)).toEqual([
			[expect.objectContaining({ n: 1, kind: 'look' })],
			[expect.objectContaining({ n: 1 }), expect.objectContaining({ n: 2 })]
		]);
		// A retake replaces the latest picture in place: its old markers must not stay on the new picture
		const retake = await addScreen(as('member'), { item: p.ref, ...base() }, png(6));
		expect(retake.screen.id).toBe(made.screen.id);
		expect(retake.markers).toBe(0);
		expect((await markersOf(p.ref))[0]).toEqual([]);
		// Removing a picture removes its markers with it
		await removeScreen(as('member'), retake.screen.id);
		const left = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from screen_mark where screen_id = '${retake.screen.id}'`
		);
		expect(left[0].n).toBe(0);
	});

	it('refuses too many markers, a repeated number, an empty text and a box outside the picture', async () => {
		const p = await plan('Marks bounds');
		const bytes = png(7, 2880, 1800);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		const set = (marks: ReturnType<typeof mark>[]) =>
			setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks });
		await expect(set(Array.from({ length: 41 }, (_, i) => mark(i + 1)))).rejects.toThrow();
		await expect(set([mark(1), mark(1)])).rejects.toMatchObject({ code: 'INVALID' });
		await expect(set([mark(1, { text: ' \u0001 ' })])).rejects.toMatchObject({ code: 'INVALID' });
		// The picture is 2880 by 1800 at a claimed width of 1440, so the page is 1440 by 900 CSS pixels
		expect((await set([mark(1, { x: 1240, w: 200, y: 850, h: 50 })])).markers).toBe(1);
		await expect(set([mark(1, { x: 1241, w: 200 })])).rejects.toMatchObject({
			code: 'INVALID',
			message: 'Marker 1 is outside the picture.'
		});
		await expect(set([mark(1, { y: 851, h: 50 })])).rejects.toMatchObject({ code: 'INVALID' });
		await expect(set([mark(1, { w: 0 })])).rejects.toThrow();
		await expect(set([mark(1, { x: -1 })])).rejects.toThrow();
		expect(
			(await set(Array.from({ length: 40 }, (_, i) => mark(i + 1, { text: 'x'.repeat(200) }))))
				.markers
		).toBe(40);
	});

	it('checks a box through an odd scale too', async () => {
		const p = await plan('Marks at scale one and a half');
		const bytes = png(8, 2160, 900);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		const set = (m: ReturnType<typeof mark>) =>
			setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks: [m] });
		expect((await set(mark(1, { x: 0, w: 1440, y: 0, h: 600 }))).markers).toBe(1);
		await expect(set(mark(1, { y: 0, h: 601 }))).rejects.toMatchObject({ code: 'INVALID' });
	});

	it('accepts a box that ends on the last pixel at a scale that is not a round number', async () => {
		// 1584 / 1440 is 1.1, which a floating point product can push one unit past the edge
		const p = await plan('Marks at scale one point one');
		const bytes = png(10, 1584, 990);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		const set = (m: ReturnType<typeof mark>) =>
			setScreenMarks(as('member'), s.id, { checksum: sum(bytes), marks: [m] });
		expect((await set(mark(1, { x: 0, w: 1440, y: 0, h: 900 }))).markers).toBe(1);
		await expect(set(mark(1, { x: 1, w: 1440 }))).rejects.toMatchObject({ code: 'INVALID' });
		await expect(set(mark(1, { y: 1, h: 900 }))).rejects.toMatchObject({ code: 'INVALID' });
	});

	it('gives a picture stored before markers existed its size when the same picture comes again with markers', async () => {
		const p = await plan('Marks on an older picture');
		const bytes = png(11);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes);
		await db.admin.query(
			`update screen set pixel_width = null, pixel_height = null where id = '${s.id}'`
		);
		const again = await addScreen(as('member'), { item: p.ref, ...base() }, bytes, {
			marks: [mark(1)]
		});
		expect(again.markers).toBe(1);
		const [listed] = (await listScreens(as('member'), p.ref)).screens;
		expect(listed.pixelWidth).toBe(1440);
		expect(listed.pixelHeight).toBe(900);
	});

	it('hides the markers of a private plan, and another organisation reaches nothing', async () => {
		const p = await plan('Private marks');
		const bytes = png(9);
		const { screen: s } = await addScreen(as('member'), { item: p.ref, ...base() }, bytes, {
			marks: [mark(1)]
		});
		await updateItem(as('member'), { item: p.ref, visibility: 'private' });
		await expect(listScreens(as('admin'), p.ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(
			setScreenMarks(as('admin'), s.id, { checksum: sum(bytes), marks: [] })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(await markersOf(p.ref)).toEqual([[expect.objectContaining({ n: 1 })]]);
		const other = {
			...w.ctx('owner'),
			orgId: w.other.orgId,
			actor: { userId: w.other.userId, kind: 'person' as const },
			services
		};
		await expect(
			setScreenMarks(other, s.id, { checksum: sum(bytes), marks: [] })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});
});

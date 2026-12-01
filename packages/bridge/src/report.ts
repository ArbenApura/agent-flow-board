// THE REPORT COMMANDS (AFB-20261128-1144): `report init` WRITES A DRAFT AND THE PLAN'S PICTURES INTO A SCRATCH FOLDER, `report build` PRINTS IT
// The board owns the report: its shape, its wording checks, its HTML and the function that lays its pages out. This file only
// carries things between the board and this machine. The browser that prints lives in reportRender.ts and is loaded only by a
// build, so `report init` and the hooks never load it.

// IMPORTED TYPES
import type { PushOptions } from './mockup.js';
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
// IMPORTED MODULES
import { call, failure, insideRepo } from './mockup.js';

// -- TYPES -- //

export type ReportOptions = Pick<PushOptions, 'server' | 'org' | 'token' | 'fetch' | 'wait'> & {
	item: string;
	log: (line: string) => void;
};
export type ReportInitResult = {
	file: string;
	pictures: { screen: string; file: string }[];
	sections: string[];
};
/** What the printing browser answers. */
export type ReportRender = {
	pdf: Uint8Array;
	pages: Uint8Array[];
	/** Each page as a PNG at least 1,240 pixels across, for this machine only; empty when they were not asked for. */
	sharp?: Uint8Array[];
	contactSheet: Uint8Array | null;
	/** What the layout function of the board measured in the page. */
	layout: {
		pages: number;
		wide: number;
		overflow: number;
		broken: number;
		fonts: string[];
		/** Marks that sit below the cut of a tall picture, so they are not seen. */
		cut: number;
		/** What a person should know about the pages, as the board's own lines (a page more than a third empty, a heading last on a page). */
		warnings: string[];
		/** What would print wrong (a row or a page cut off): the build stops before anything is saved. */
		errors: string[];
	};
	/** Fonts embedded in the PDF that are not one of the report's own families. */
	strayFonts: string[];
};
export type ReportRenderer = (o: {
	server: string;
	html: string;
	layout: string;
	picture: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>;
	/** A file of the project's report theme (a logo or a font), read with the person's sign in. None when the report has no theme files. */
	asset?: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>;
	/** The font families the report may embed besides the board's own three: the theme's. */
	families?: string[];
	/** Also make the sharp page pictures kept on this machine. */
	sharp?: boolean;
	log: (line: string) => void;
}) => Promise<ReportRender>;
export type ReportBuildResult =
	| { ok: false; refusals: string[] }
	| {
			ok: true;
			pages: number;
			bytes: number;
			warnings: string[];
			pdf: string;
			/** One PNG of each page, at least 1,240 pixels across, beside the PDF. */
			pagePictures: string[];
			contactSheet: string | null;
			tab: string | null;
	  };

// -- CONSTANTS -- //

/** A report spec is text of at most 200,000 characters; anything much larger is not one. */
const MAX_SPEC_BYTES = 1024 * 1024;
/** A PDF put on the Report tab from this machine: the same cap as a built one (AFB-20261201-0048). */
const MAX_ATTACH_BYTES = 10 * 1024 * 1024;
const PICTURE_EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/avif': 'avif'
};
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,59}$/;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

// -- FUNCTIONS -- //

function signedIn(o: ReportOptions): void {
	if (!o.token)
		throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
	if (!o.item) throw new Error('Name the plan (--item).');
}

const itemQuery = (o: ReportOptions, more: Record<string, string> = {}) =>
	new URLSearchParams({ item: o.item, ...more }).toString();

/** A short request id made from what the request is about, so a retry of the same thing is the same request. */
const keyOf = (prefix: string, ...parts: string[]) =>
	`${prefix}-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 48)}`;

/** One screen picture of the plan, read from the board with this sign in. */
async function fetchPicture(o: ReportOptions, id: string) {
	const res = await call(
		o,
		'GET',
		`/orgs/${encodeURIComponent(o.org)}/report/picture?${itemQuery(o, { screen: id })}`,
		undefined,
		{},
		keyOf('report-picture', o.item, id)
	);
	if (!res.ok) throw new Error(await failure(res));
	const body = (await res.json()) as { mime: string; base64: string };
	return { bytes: new Uint8Array(Buffer.from(body.base64, 'base64')), mime: body.mime };
}

/** One file of a project's report theme (a logo or a font), read from the board with this sign in. */
export async function fetchAsset(
	o: Pick<ReportOptions, 'server' | 'org' | 'token' | 'fetch' | 'wait'>,
	project: string,
	id: string
) {
	const res = await call(
		o,
		'GET',
		`/orgs/${encodeURIComponent(o.org)}/projects/${encodeURIComponent(project)}/report-assets/${encodeURIComponent(id)}`,
		undefined,
		{},
		keyOf('report-asset', project, id)
	);
	if (!res.ok) throw new Error(await failure(res));
	const body = (await res.json()) as { mime: string; base64: string };
	return { bytes: new Uint8Array(Buffer.from(body.base64, 'base64')), mime: body.mime };
}

/**
 * Writes `report.json` (a report to start from) and the plan's screen pictures into a folder outside any repository. The
 * pictures are for looking at, to place the marks of a figure; they are never part of the repo.
 */
export async function initReport(
	o: ReportOptions & { dir: string; template?: 'changelog' | 'checklist' }
): Promise<ReportInitResult> {
	signedIn(o);
	const dir = resolve(o.dir);
	// A draft and its pictures are scratch work: saved inside a repository they would end up committed
	if (insideRepo(dir))
		throw new Error(
			`The folder ${dir} is inside a git repository, so the draft, its pictures and the PDF would end up in a commit. Give --dir a new folder outside any repository, for example ${join(tmpdir(), 'afb-report')}.`
		);
	const res = await call(
		o,
		'GET',
		`/orgs/${encodeURIComponent(o.org)}/report/draft?${itemQuery(o, o.template ? { template: o.template } : {})}`,
		undefined,
		{},
		keyOf('report-draft', o.item, String(Date.now()))
	);
	if (!res.ok) throw new Error(await failure(res));
	const draft = (await res.json()) as {
		spec: unknown;
		sections: { title: string }[];
		screens: { screen: string; id: string; mime: string }[];
	};
	mkdirSync(dir, { recursive: true });
	const file = join(dir, 'report.json');
	writeFileSync(file, JSON.stringify(draft.spec, null, '\t') + '\n');
	const pictures: ReportInitResult['pictures'] = [];
	for (const s of draft.screens) {
		// The name comes from the board, so it is checked before it becomes a file name
		// (a device name of Windows such as "con" or "nul" would open a device, not a file)
		if (!SAFE_NAME.test(s.screen) || DEVICE_NAME.test(s.screen)) continue;
		const picture = await fetchPicture(o, s.id);
		const to = join(dir, `${s.screen}.${PICTURE_EXTENSIONS[picture.mime] ?? 'png'}`);
		writeFileSync(to, picture.bytes);
		pictures.push({ screen: s.screen, file: to });
	}
	return { file, pictures, sections: draft.sections.map((s) => s.title) };
}

/** What a person should know about the printed pages, as plain lines: the board's own layout lines first. */
export function renderWarnings(r: ReportRender): string[] {
	const out: string[] = [...r.layout.warnings];
	if (r.layout.wide > 0)
		out.push(`${r.layout.wide} block(s) are wider than the page, so part of them is cut off.`);
	// A board too old to say its own layout errors still counts the pages that hold more than fits
	if (r.layout.overflow > 0 && !r.layout.errors.length)
		out.push(
			`${r.layout.overflow} page(s) hold more than fits; shorten the longest block on them.`
		);
	if (r.layout.cut > 0)
		out.push(
			`${r.layout.cut} mark(s) sit below the part of a tall picture that is shown, so they are not seen. Mark something in the upper part, or leave those marks out.`
		);
	if (r.layout.fonts.length)
		out.push(`These fonts did not load: ${[...new Set(r.layout.fonts)].join(', ')}.`);
	if (r.strayFonts.length)
		out.push(
			`The PDF uses a font outside the report's own three families (${r.strayFonts.join(', ')}), so some text printed in a fallback font.`
		);
	return out;
}

/**
 * Builds the report of a plan from a spec file: the board checks it and answers the HTML, this machine prints it, and the
 * PDF with a picture of each page goes back to the board. A refused wording answers the refusals and stores nothing.
 */
export async function buildReport(
	o: ReportOptions & {
		file: string;
		render: ReportRenderer;
		/** Words the wording checks let through for this build (--allow-term), added to the spec's own allowTerms. */
		allowTerms?: string[];
	}
): Promise<ReportBuildResult> {
	signedIn(o);
	const file = resolve(o.file);
	if (!existsSync(file)) throw new Error(`There is no file at ${file}.`);
	// The PDF and the contact sheet are written beside the spec, so the spec may not sit inside a repository either
	if (insideRepo(dirname(file)))
		throw new Error(
			`The file ${file} is inside a git repository, and the PDF and page pictures are written beside it. Keep the report spec in a folder outside any repository, for example ${join(tmpdir(), 'afb-report')}.`
		);
	if (statSync(file).size > MAX_SPEC_BYTES)
		throw new Error('That file is too large to be a report spec.');
	let spec: unknown;
	try {
		spec = JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		throw new Error(`The file ${file} is not valid JSON.`);
	}
	if (o.allowTerms?.length && spec && typeof spec === 'object' && !Array.isArray(spec)) {
		const own = (spec as { allowTerms?: unknown }).allowTerms;
		const terms = [...(Array.isArray(own) ? own : []), ...o.allowTerms];
		spec = { ...spec, allowTerms: [...new Set(terms)] };
	}
	const asked = await call(
		o,
		'POST',
		`/orgs/${encodeURIComponent(o.org)}/report/html?${itemQuery(o)}`,
		// This bridge fetches the files of a project's report theme itself (AFB-20261201-0048)
		JSON.stringify({ spec, bridge: { assets: true } }),
		{ 'content-type': 'application/json' },
		keyOf('report-html', o.item, JSON.stringify(spec))
	);
	if (!asked.ok) throw new Error(await failure(asked));
	const answer = (await asked.json()) as
		| { ok: false; refusals: string[] }
		| {
				ok: true;
				html: string;
				layout: string;
				pictures: string[];
				maxPages: number;
				project?: string | null;
				assets?: string[];
				families?: string[];
				theme?: { name: string; version: number } | null;
		  };
	if (!answer.ok) return { ok: false, refusals: answer.refusals };
	// Only the pictures and theme files the board named for this report are ever asked for
	const allowed = new Set(answer.pictures);
	const themeFiles = new Set(answer.assets ?? []);
	const failed = new Set<string>();
	const rendered = await o.render({
		server: o.server,
		html: answer.html,
		layout: answer.layout,
		log: o.log,
		sharp: true,
		families: answer.families ?? [],
		picture: (id) => {
			if (!allowed.has(id))
				throw new Error('The report asked for a picture the board did not name.');
			return fetchPicture(o, id);
		},
		asset: async (id) => {
			if (!themeFiles.has(id) || !answer.project)
				throw new Error('The report asked for a theme file the board did not name.');
			try {
				return await fetchAsset(o, answer.project, id);
			} catch (e) {
				failed.add(id);
				throw e;
			}
		}
	});
	if (rendered.layout.broken > 0)
		throw new Error(
			`${rendered.layout.broken} picture(s) of the report did not load, so nothing was saved. Run the build again.`
		);
	// A themed report missing its logo or a font would print off-brand: it is never saved that way. A font file the page
	// never asked for (a range of letters the report does not use) is fine; one that was asked for and failed is not
	const themeFonts = new Set((answer.families ?? []).map((f) => f.toLowerCase()));
	const fontFailed = rendered.layout.fonts.some((f) =>
		themeFonts.has(f.replace(/['"]/g, '').toLowerCase())
	);
	if (failed.size || fontFailed)
		throw new Error(
			"A file of the project's report theme (its logo or a font) did not load, so nothing was saved. Run the build again."
		);
	// Text that would be cut off (a row or a block taller than a page) is never saved as the plan's report (AFB-20261201-0048)
	if (rendered.layout.errors.length)
		throw new Error(
			`The report would print with part of it cut off, so nothing was saved:\n${rendered.layout.errors.map((e) => `- ${e}`).join('\n')}`
		);
	if (rendered.pages.length === 0 || rendered.pages.length > answer.maxPages)
		throw new Error(
			`The report came out at ${rendered.pages.length} pages; it may have 1 to ${answer.maxPages}. Shorten it and build again.`
		);
	const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
	const pdfSum = createHash('sha256').update(rendered.pdf).digest('hex');
	const saved = await call(
		o,
		'PUT',
		`/orgs/${encodeURIComponent(o.org)}/report?${itemQuery(o)}`,
		JSON.stringify({
			spec,
			pdf: b64(rendered.pdf),
			pages: rendered.pages.map(b64),
			// The theme the HTML was made with, so the report records the look it was printed in
			...(answer.theme ? { theme: answer.theme } : {})
		}),
		{ 'content-type': 'application/json' },
		keyOf('report', o.item, pdfSum)
	);
	if (!saved.ok) throw new Error(await failure(saved));
	const made = (await saved.json()) as {
		report: { pages: number; bytes: number };
		replaced?: string | null;
		tab: string | null;
	};
	// The PDF and the contact sheet stay beside the spec, in the scratch folder, for the one look a warning asks for
	const pdf = join(dirname(file), 'report.pdf');
	writeFileSync(pdf, rendered.pdf);
	let contactSheet: string | null = null;
	if (rendered.contactSheet) {
		contactSheet = join(dirname(file), 'contact-sheet.jpg');
		writeFileSync(contactSheet, rendered.contactSheet);
	}
	// One sharp picture of each page, to read at full size (AFB-20261201-0048)
	const pagePictures = (rendered.sharp ?? []).map((png, i) => {
		const to = join(dirname(file), `page-${String(i + 1).padStart(2, '0')}.png`);
		writeFileSync(to, png);
		return to;
	});
	const warnings = renderWarnings(rendered);
	if (made.replaced === 'external')
		warnings.push('This build replaced a PDF that had been attached to the plan from elsewhere.');
	return {
		ok: true,
		pages: made.report.pages,
		bytes: made.report.bytes,
		warnings,
		pdf,
		pagePictures,
		contactSheet,
		tab: made.tab
	};
}

/**
 * Puts a PDF made elsewhere on the plan's Report tab (AFB-20261201-0048). Only a plain PDF file of at most 10 MB is read,
 * and it goes up as it is, as the request body; the board checks its bytes again. The request id comes from the file, so a
 * retry of the same file never stores it twice.
 */
export async function attachReport(
	o: ReportOptions & { file: string; caption?: string; replace?: boolean }
): Promise<{ pages: number; bytes: number; replaced: string | null; tab: string | null }> {
	signedIn(o);
	const file = resolve(o.file);
	const st = lstatSync(file, { throwIfNoEntry: false });
	if (!st) throw new Error(`There is no file at ${file}.`);
	if (!st.isFile()) throw new Error(`${file} is not a plain file.`);
	if (extname(file).toLowerCase() !== '.pdf') throw new Error('Name a .pdf file to attach.');
	if (st.size === 0 || st.size > MAX_ATTACH_BYTES)
		throw new Error(
			`The PDF is ${st.size === 0 ? 'empty' : 'larger than 10 MB'}; it cannot be attached.`
		);
	const pdf = readFileSync(file);
	if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-')
		throw new Error(`${file} does not start like a PDF, so it was not sent.`);
	const sum = createHash('sha256').update(pdf).digest('hex');
	const res = await call(
		o,
		'PUT',
		`/orgs/${encodeURIComponent(o.org)}/report/attach?${itemQuery(o, {
			...(o.caption ? { caption: o.caption } : {}),
			...(o.replace ? { replace: 'true' } : {})
		})}`,
		new Uint8Array(pdf),
		{ 'content-type': 'application/pdf' },
		keyOf('report-attach', o.item, sum, o.replace ? 'replace' : '')
	);
	if (!res.ok) throw new Error(await failure(res));
	const made = (await res.json()) as {
		report: { pages: number; bytes: number };
		replaced: string | null;
		tab: string | null;
	};
	return {
		pages: made.report.pages,
		bytes: made.report.bytes,
		replaced: made.replaced,
		tab: made.tab
	};
}

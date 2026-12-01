// THE REPORT THEME COMMANDS (AFB-20261201-0048): PULL, PUSH, IMPORT AND PREVIEW A PROJECT'S REPORT THEME
// The board owns the theme: its checks, its contrast guard and the look it makes. This file carries it between the board
// and this machine: it writes the theme to a file, uploads a theme file and its logo and fonts, proposes a theme from a
// repo's design tokens and brand notes, and prints a sample report in a theme. The printing browser is loaded by preview only.

// IMPORTED TYPES
import type { ReportOptions, ReportRenderer } from './report.js';
// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
// IMPORTED MODULES
import { call, failure, insideRepo } from './mockup.js';
import { fetchAsset } from './report.js';

// -- TYPES -- //

export type ThemeOptions = Omit<ReportOptions, 'item'> & { project: string };
type Json = Record<string, unknown>;
/** A file the theme names on this machine, to upload or to serve to a preview. */
type LocalFile = { path: string; kind: 'logo' | 'font'; mime: string; bytes: Uint8Array };

// -- CONSTANTS -- //

/** The theme file of a repo, relative to its root. */
export const REPO_THEME_FILE = join('.afb', 'report-theme.json');
const MAX_THEME_FILE_BYTES = 64 * 1024;
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_BYTES = 1024 * 1024;
const HEX = /#[0-9a-fA-F]{6}\b/g;
const FAMILY = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Which theme colour a token or a line of brand notes is, by the words around it. The first match wins. */
const COLOUR_WORDS: [keyof ThemeColours, RegExp][] = [
	['danger', /danger|error|destructive|critical/i],
	['warn', /warn|caution|amber/i],
	['tint', /tint|soft|subtle|surface|muted.?bg|background.?light|light.?bg/i],
	['line', /line|border|divider|stroke|outline/i],
	['ink', /ink|text|foreground|body|heading.?colou?r|dark|navy/i],
	['accent', /accent|secondary|highlight|success|green/i],
	['primary', /primary|brand|main|blue/i]
];

type ThemeColours = {
	primary: string;
	accent: string;
	ink: string;
	tint: string;
	line: string;
	warn: string;
	danger: string;
};

// -- FUNCTIONS -- //

const projectPath = (o: ThemeOptions, rest = '') =>
	`/orgs/${encodeURIComponent(o.org)}/projects/${encodeURIComponent(o.project)}/report-theme${rest}`;
const keyOf = (prefix: string, ...parts: string[]) =>
	`${prefix}-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 48)}`;

function signedIn(o: ThemeOptions) {
	if (!o.token)
		throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
	if (!o.project) throw new Error('Name the project (--project <key>).');
}

/** The root of the git repository this folder is in, or null. */
function repoRoot(start: string): string | null {
	for (let at = resolve(start); ; at = dirname(at)) {
		if (existsSync(join(at, '.git'))) return at;
		if (dirname(at) === at) return null;
	}
}

/** The project's report theme as the board answers it, written to a file: the repo's theme file unless --out names one. */
export async function pullTheme(o: ThemeOptions & { out?: string; cwd: string }) {
	signedIn(o);
	const res = await call(
		o,
		'GET',
		projectPath(o),
		undefined,
		{},
		keyOf('theme-pull', o.project, String(Date.now()))
	);
	if (!res.ok) throw new Error(await failure(res));
	const body = (await res.json()) as {
		version: number | null;
		theme: Json | null;
		starter: Json | null;
	};
	const root = repoRoot(o.cwd);
	const file = o.out ? resolve(o.out) : root ? join(root, REPO_THEME_FILE) : null;
	if (!file)
		throw new Error('This folder is not in a repository; name the file to write with --out.');
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(body.theme ?? body.starter, null, '\t') + '\n');
	return { file, version: body.version, starter: body.theme === null };
}

/** The theme file read as JSON, with a sane size. */
function readThemeFile(file: string): Json {
	const st = lstatSync(file, { throwIfNoEntry: false });
	if (!st || !st.isFile()) throw new Error(`There is no theme file at ${file}.`);
	if (st.size > MAX_THEME_FILE_BYTES)
		throw new Error('That file is too large to be a report theme.');
	try {
		const json = JSON.parse(readFileSync(file, 'utf8')) as unknown;
		if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object');
		return json as Json;
	} catch {
		throw new Error(`The file ${file} is not a theme in JSON.`);
	}
}

/** The type of a logo or font file, read from its first bytes. */
function sniff(bytes: Uint8Array, kind: 'logo' | 'font'): string | null {
	const head = Buffer.from(bytes.subarray(0, 12));
	if (kind === 'font') {
		const tag = head.subarray(0, 4).toString('latin1');
		if (tag === 'wOF2') return 'font/woff2';
		if (tag === 'wOFF') return 'font/woff';
		if (tag === 'OTTO') return 'font/otf';
		if (tag === 'true' || head.readUInt32BE(0) === 0x00010000) return 'font/ttf';
		return null;
	}
	if (head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
		return 'image/png';
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
	if (
		head.subarray(0, 4).toString('latin1') === 'RIFF' &&
		head.subarray(8, 12).toString('latin1') === 'WEBP'
	)
		return 'image/webp';
	return null;
}

/**
 * One file a theme names, read only when it sits inside the theme file's own folder (its real path, so a link cannot lead
 * out), is a plain file of at most 2 MB and is the kind of file its bytes say.
 */
function readLocalFile(folder: string, name: unknown, kind: 'logo' | 'font'): LocalFile {
	if (typeof name !== 'string' || !name.trim())
		throw new Error(`A ${kind} file of the theme has no name.`);
	const root = realpathSync(folder);
	const path = resolve(root, name);
	const st = lstatSync(path, { throwIfNoEntry: false });
	if (!st) throw new Error(`The ${kind} file ${name} does not exist next to the theme file.`);
	if (!st.isFile()) throw new Error(`The ${kind} file ${name} is not a plain file.`);
	const real = realpathSync(path);
	if (!real.startsWith(root + sep))
		throw new Error(`The ${kind} file ${name} is outside the theme file's folder.`);
	if (st.size === 0 || st.size > MAX_ASSET_BYTES)
		throw new Error(`The ${kind} file ${name} is empty or larger than 2 MB.`);
	const bytes = new Uint8Array(readFileSync(real));
	const mime = sniff(bytes, kind);
	if (!mime)
		throw new Error(
			kind === 'logo'
				? `The logo ${name} must be a PNG, JPEG or WebP picture.`
				: `The font ${name} is not a woff2, woff, ttf or otf file.`
		);
	return { path: real, kind, mime, bytes };
}

/**
 * The local files a theme file names (`logo.file` and `fonts.<role>.files`), each turned into an id: a new one for a
 * preview, which this machine serves itself, or the board's id once it is uploaded. Returns the theme the board takes.
 */
async function resolveLocalFiles(
	theme: Json,
	folder: string,
	idFor: (f: LocalFile) => Promise<string>
): Promise<Json> {
	const out = structuredClone(theme);
	const logo = out.logo as Json | undefined;
	if (logo && logo.file !== undefined) {
		logo.asset = await idFor(readLocalFile(folder, logo.file, 'logo'));
		delete logo.file;
	}
	const fonts = out.fonts as Record<string, Json | undefined> | undefined;
	for (const role of ['heading', 'body'] as const) {
		const f = fonts?.[role];
		if (!f || f.files === undefined) continue;
		if (!Array.isArray(f.files) || f.files.length === 0 || f.files.length > 12)
			throw new Error(`fonts.${role}.files lists 1 to 12 font files.`);
		const ids: string[] = Array.isArray(f.assets) ? (f.assets as string[]) : [];
		for (const name of f.files) ids.push(await idFor(readLocalFile(folder, name, 'font')));
		f.assets = ids;
		delete f.files;
	}
	return out;
}

/**
 * Uploads a theme file: first the logo and font files it names on this machine, then the theme itself as a new version.
 * The board checks it and answers its colour pairs, refusing a weak one unless `adjust` lets it move the colour.
 */
export async function pushTheme(o: ThemeOptions & { file: string; adjust?: boolean }) {
	signedIn(o);
	const file = resolve(o.file);
	const theme = await resolveLocalFiles(readThemeFile(file), dirname(file), async (f) => {
		const res = await call(
			o,
			'POST',
			`/orgs/${encodeURIComponent(o.org)}/projects/${encodeURIComponent(o.project)}/report-assets?${new URLSearchParams({ kind: f.kind, name: basename(f.path).slice(0, 120) })}`,
			// A copy on its own ArrayBuffer, the form a request body takes
			new Uint8Array(f.bytes),
			{ 'content-type': f.mime },
			keyOf('theme-asset', o.project, createHash('sha256').update(f.bytes).digest('hex'))
		);
		if (!res.ok) throw new Error(await failure(res));
		return ((await res.json()) as { asset: { id: string } }).asset.id;
	});
	const body = JSON.stringify({ theme, adjust: o.adjust === true });
	const res = await call(
		o,
		'PUT',
		projectPath(o),
		body,
		{ 'content-type': 'application/json' },
		keyOf('theme-push', o.project, body)
	);
	if (!res.ok) throw new Error(await failure(res));
	return (await res.json()) as {
		version: number;
		changed: string[];
		pairs: { name: string; ratio: number; min: number; ok: boolean }[];
	};
}

/** The words around a value: its key path in a tokens file, or its line in brand notes. */
const colourOf = (words: string): keyof ThemeColours | null =>
	COLOUR_WORDS.find(([, re]) => re.test(words))?.[0] ?? null;

/** Every hex colour of a tokens file, with the key path it sits under. Values only: nothing in it is run or followed. */
function tokenColours(
	json: unknown,
	path: string[] = [],
	out: { words: string; hex: string }[] = []
) {
	if (out.length > 500) return out;
	if (typeof json === 'string') {
		const m = json.match(HEX);
		if (m) out.push({ words: path.join(' '), hex: m[0].toLowerCase() });
	} else if (json && typeof json === 'object')
		for (const [k, v] of Object.entries(json as Json)) tokenColours(v, [...path, k], out);
	return out;
}

/** Font families named in a tokens file or brand notes: for headings and for body text. */
function familiesIn(text: string): { heading?: string; body?: string } {
	const found: { heading?: string; body?: string } = {};
	const pick = (role: 'heading' | 'body', re: RegExp) => {
		const m = re.exec(text);
		const name = m?.[1]?.trim().replace(/\s+/g, ' ');
		if (name && FAMILY.test(name) && !found[role]) found[role] = name;
	};
	pick(
		'heading',
		/(?:heading|display|title)[^\n:"]*["']?\s*[:=]\s*["'`*]*([A-Z][A-Za-z0-9 -]{1,40}?)["'`*,;\n]/i
	);
	pick(
		'body',
		/(?:body|text|paragraph|sans)[^\n:"]*["']?\s*[:=]\s*["'`*]*([A-Z][A-Za-z0-9 -]{1,40}?)["'`*,;\n]/i
	);
	return found;
}

/**
 * Proposes a theme from a repo's design tokens (JSON) and brand notes (Markdown): the colours by the words around them and
 * the font families by name. The sources are read as data only; nothing in them names a file to read. The proposal is
 * written to a file for a person to look at and change, never pushed: `theme push` does that once they are happy with it.
 */
export function importTheme(o: { from: string[]; out?: string; name?: string }) {
	if (!o.from.length)
		throw new Error('Name at least one source with --from <tokens.json> or --from <branding.md>.');
	const colours: Partial<ThemeColours> = {};
	const fonts: { heading?: string; body?: string } = {};
	const seen: string[] = [];
	for (const source of o.from) {
		const file = resolve(source);
		const st = lstatSync(file, { throwIfNoEntry: false });
		if (!st || !st.isFile()) throw new Error(`There is no file at ${file}.`);
		if (st.size > MAX_SOURCE_BYTES)
			throw new Error(`${file} is larger than 1 MB; name a smaller tokens or notes file.`);
		const text = readFileSync(file, 'utf8');
		const pairs: { words: string; hex: string }[] = [];
		if (extname(file).toLowerCase() === '.json') {
			try {
				tokenColours(JSON.parse(text), [], pairs);
			} catch {
				throw new Error(`${file} is not valid JSON.`);
			}
		} else
			for (const line of text.split('\n'))
				for (const m of line.matchAll(HEX)) pairs.push({ words: line, hex: m[0].toLowerCase() });
		for (const p of pairs) {
			const key = colourOf(p.words);
			if (key && !colours[key]) colours[key] = p.hex;
		}
		const f = familiesIn(text);
		fonts.heading ??= f.heading;
		fonts.body ??= f.body;
		seen.push(file);
	}
	// What the sources did not say is left to the board's defaults, and the person is told which those are
	const missing = (['primary', 'accent', 'ink', 'tint', 'line'] as const).filter(
		(k) => !colours[k]
	);
	const theme: Json = {
		name: (o.name ?? 'Report theme').slice(0, 60),
		colours: {
			primary: colours.primary ?? colours.accent ?? '#2563eb',
			accent: colours.accent ?? colours.primary ?? '#1d4ed8',
			ink: colours.ink ?? '#14171c',
			tint: colours.tint ?? '#eceff3',
			line: colours.line ?? '#d5d9e0',
			...(colours.warn ? { warn: colours.warn } : {}),
			...(colours.danger ? { danger: colours.danger } : {})
		},
		...(fonts.heading || fonts.body
			? {
					fonts: {
						...(fonts.heading
							? { heading: { family: fonts.heading, weight: 700, files: [] } }
							: {}),
						...(fonts.body ? { body: { family: fonts.body, weight: 400, files: [] } } : {})
					}
				}
			: {}),
		header: { style: 'solid', rule: colours.accent ? 'gradient' : 'none' },
		table: { headerFill: 'primary', headerInk: '#ffffff', zebra: true, radius: 0 }
	};
	// A proposal is scratch work until a person keeps it: outside any repository unless --out names a place
	const out = o.out
		? resolve(o.out)
		: join(tmpdir(), 'afb-theme', `report-theme.proposed-${randomUUID().slice(0, 8)}.json`);
	if (!o.out && insideRepo(dirname(out)))
		throw new Error('Name where to write the proposal with --out.');
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, JSON.stringify(theme, null, '\t') + '\n');
	return {
		file: out,
		sources: seen,
		colours: theme.colours,
		fonts,
		defaulted: missing,
		next:
			fonts.heading || fonts.body
				? 'Put the font files next to the proposal, list them in fonts.<role>.files, look at it with "theme preview --file", then "theme push".'
				: 'Look at it with "theme preview --file", then "theme push".'
	};
}

/**
 * Prints a sample report in a theme into a scratch folder: a theme file on this machine (its logo and fonts served from
 * here, nothing stored), else the theme in use. The PDF and a PNG of each page are written there, to judge the theme.
 */
export async function previewTheme(
	o: ThemeOptions & { file?: string; dir?: string; render: ReportRenderer }
): Promise<{ pdf: string; pages: string[]; warnings: string[] }> {
	signedIn(o);
	const dir = resolve(o.dir ?? join(tmpdir(), 'afb-theme', `preview-${randomUUID().slice(0, 8)}`));
	if (insideRepo(dir))
		throw new Error(
			`The folder ${dir} is inside a git repository; give --dir a scratch folder outside it.`
		);
	const local = new Map<string, LocalFile>();
	let theme: Json | undefined;
	if (o.file) {
		const file = resolve(o.file);
		theme = await resolveLocalFiles(readThemeFile(file), dirname(file), async (f) => {
			const id = randomUUID();
			local.set(id, f);
			return id;
		});
	}
	const body = JSON.stringify({
		...(theme
			? { theme, files: [...local.entries()].map(([id, f]) => ({ id, mime: f.mime })) }
			: {}),
		inline: false
	});
	const res = await call(
		o,
		'POST',
		projectPath(o, '/preview'),
		body,
		{ 'content-type': 'application/json' },
		keyOf('theme-preview', o.project, body)
	);
	if (!res.ok) throw new Error(await failure(res));
	const answer = (await res.json()) as {
		html: string;
		layout: string;
		assets: string[];
		families: string[];
		project: string;
	};
	const allowed = new Set(answer.assets);
	const rendered = await o.render({
		server: o.server,
		html: answer.html,
		layout: answer.layout,
		log: o.log,
		sharp: true,
		families: answer.families,
		picture: async () => {
			throw new Error('A theme preview has no pictures.');
		},
		asset: async (id) => {
			if (!allowed.has(id) || !ASSET_ID.test(id))
				throw new Error('The preview asked for a file the board did not name.');
			const mine = local.get(id);
			return mine ? { bytes: mine.bytes, mime: mine.mime } : fetchAsset(o, answer.project, id);
		}
	});
	mkdirSync(dir, { recursive: true });
	const pdf = join(dir, 'theme-preview.pdf');
	writeFileSync(pdf, rendered.pdf);
	const pages = (rendered.sharp ?? []).map((png, i) => {
		const to = join(dir, `page-${String(i + 1).padStart(2, '0')}.png`);
		writeFileSync(to, png);
		return to;
	});
	return { pdf, pages, warnings: [...rendered.layout.warnings, ...rendered.layout.errors] };
}

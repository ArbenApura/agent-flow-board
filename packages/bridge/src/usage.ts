// agent-flow-board usage: WHAT THE CODING SESSIONS ON THIS COMPUTER COST IN TOKENS (AFB-20261226-0520)
// It reads Claude Code's own transcripts, on this computer only: nothing here calls the network. The result holds numbers and fixed
// words, never a prompt, an answer, a description or a line that could not be read. Only fileReads answers paths, for the one agent
// a person names. Transcripts can be tens of megabytes, so they are streamed line by line and old ones are never opened.

// IMPORTED DEP-MODULES
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';

// -- TYPES -- //

export type Tokens = {
	requests: number;
	input: number;
	cacheWrite5m: number;
	cacheWrite1h: number;
	cacheRead: number;
	output: number;
	/** The tokens in units of one plain input token, by the published price ratios (WEIGHTS). */
	weighted: number;
};

export type FileUsage = Tokens & {
	/** The project folder and the conversation id, so a session and its subagents add up together. */
	session: string;
	/** The agent id of a subagent, or null for the main conversation. */
	agent: string | null;
	kind: Kind;
	/** The size of the first request: what is loaded before any work. */
	start: number;
	/** The size of the largest request. */
	peak: number;
	compactions: number;
	/** The requests that did nothing but Agent Flow Board calls. */
	afbRequests: number;
	afbWeighted: number;
	/** The plan references this file's Agent Flow Board calls named. */
	items: string[];
};

export const KINDS = [
	'main',
	'critic',
	'builder',
	'screens',
	'research',
	'check',
	'other'
] as const;
export type Kind = (typeof KINDS)[number];

export type UsageRow = Tokens & { kind: Kind; count: number; medianStart: number };

export type UsageReport = {
	days: number | null;
	sessions: number;
	total: Tokens;
	rows: UsageRow[];
	afb: { requests: number; weighted: number };
	compactions: number;
};

export type UsageQuery = {
	projectsDir: string;
	/** Only transcripts written in the last days. */
	days?: number;
	/** A conversation id. */
	session?: string;
	/** A plan reference: only sessions whose Agent Flow Board calls named it. */
	item?: string;
	now?: number;
};

type Request = { at: Tokens; size: number; calls: string[] };
type Json = Record<string, unknown>;

// -- CONSTANTS -- //

/** Price ratios to one plain input token: cache writes 1.25 (5 minutes) and 2 (1 hour), output 5. Cache reads depend on the model. */
export const WEIGHTS = { cacheWrite5m: 1.25, cacheWrite1h: 2, output: 5 } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const REFERENCE = /^[A-Z][A-Z0-9]{0,11}-\d{8}-\d{4}(?:-?[a-z])?$/;
const AFB_TOOL = /^mcp__(?:afb-|agent-flow-board)/;
/** The first fixed word a subagent's description matches names its kind; the description itself is never kept. */
const KIND_WORDS: [Kind, RegExp][] = [
	['critic', /\bcritic|\blens\b|refut|adversar/i],
	['check', /\breview|\bverif|\bcheck/i],
	['builder', /\blane\b|\bworker\b|\bwave\b|\bbuild|\bimplement|\bfix|\badd\b|\bwrite\b/i],
	['screens', /screen|captur|mockup|\bshots?\b/i],
	['research', /\bread\b|\bfind\b|\bmap\b|research|explor|\baudit|\bscout|\btrace\b/i]
];
/** A word of a shell command that may be a file: absolute, or relative with a file ending. shellFiles checks each on the disk. */
const SHELL_PATH =
	/(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[\w@()[\]+.-]+[\\/])*[\w@()[\]+.-]+\.[A-Za-z][A-Za-z0-9]{0,7}\b/g;

// -- FUNCTIONS -- //

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const none = (): Tokens => ({
	requests: 0,
	input: 0,
	cacheWrite5m: 0,
	cacheWrite1h: 0,
	cacheRead: 0,
	output: 0,
	weighted: 0
});

/** Adds the second count to the first. */
function add(to: Tokens, t: Tokens): void {
	for (const k of Object.keys(none()) as (keyof Tokens)[]) to[k] += t[k];
}

/** Where Claude Code keeps its transcripts on this computer. */
export function projectsFolder(env: NodeJS.ProcessEnv = process.env): string {
	return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
}

/** The price of one cached token read, as a part of a plain input token (Anthropic's prompt caching page, 2026-12-26). */
export function cacheReadWeight(model: string): number {
	if (/fable-5-[12]|mythos-5-[12]/.test(model)) return 0.025;
	return /(?:opus|sonnet)-5-[56]/.test(model) ? 0.05 : 0.1;
}

/** The fixed kind of a subagent from its description. */
export function kindOf(description: string): Kind {
	return KIND_WORDS.find(([, words]) => words.test(description))?.[0] ?? 'other';
}

/** The tokens of one request, from the usage block of its answer. */
function tokensOf(usage: Json, model: string): Tokens {
	const split = isJson(usage.cache_creation) ? usage.cache_creation : {};
	const written = num(usage.cache_creation_input_tokens);
	const cacheWrite1h = Math.min(written, num(split.ephemeral_1h_input_tokens));
	const t: Tokens = {
		requests: 1,
		input: num(usage.input_tokens),
		cacheWrite5m: written - cacheWrite1h,
		cacheWrite1h,
		cacheRead: num(usage.cache_read_input_tokens),
		output: num(usage.output_tokens),
		weighted: 0
	};
	t.weighted =
		t.input +
		t.cacheWrite5m * WEIGHTS.cacheWrite5m +
		t.cacheWrite1h * WEIGHTS.cacheWrite1h +
		t.cacheRead * cacheReadWeight(model) +
		t.output * WEIGHTS.output;
	return t;
}

/** Every object line of a transcript that `wanted` lets through. A line that cannot be read (a live session's last one) is skipped. */
async function* records(file: string, wanted: (line: string) => boolean): AsyncGenerator<Json> {
	const lines = createInterface({
		input: createReadStream(file, { highWaterMark: 1 << 20 }),
		crlfDelay: Infinity
	});
	for await (const line of lines) {
		if (!wanted(line)) continue;
		let read: unknown;
		try {
			read = JSON.parse(line);
		} catch {
			continue;
		}
		if (isJson(read)) yield read;
	}
}

/** The tool calls of an assistant record. */
function callsOf(message: Json): { name: string; input: Json }[] {
	if (!Array.isArray(message.content)) return [];
	return message.content
		.filter((b): b is Json => isJson(b) && b.type === 'tool_use')
		.map((b) => ({ name: String(b.name ?? ''), input: isJson(b.input) ? b.input : {} }));
}

/** True for a call of a board tool, or of the bridge on the command line. */
const isAfbCall = (name: string, input: Json) =>
	AFB_TOOL.test(name) ||
	((name === 'Bash' || name === 'PowerShell') &&
		/(?:^|[\s;&|(])agent-flow-board\s/.test(String(input.command ?? '')));

/** The description Claude Code saved beside a subagent's transcript, or an empty text. */
function descriptionOf(file: string): string {
	try {
		const read: unknown = JSON.parse(readFileSync(file.replace(/\.jsonl$/i, '.meta.json'), 'utf8'));
		return isJson(read) && typeof read.description === 'string' ? read.description : '';
	} catch {
		return '';
	}
}

/** The conversation a transcript belongs to and, for a subagent, its agent id. */
export function whose(
	projectsDir: string,
	file: string
): { session: string; agent: string | null } {
	const parts = relative(projectsDir, file).split(sep);
	const name = basename(file).replace(/\.jsonl$/i, '');
	if (parts.length <= 2) return { session: name, agent: null };
	return { session: parts[1] ?? name, agent: name.replace(/^agent-/, '') };
}

/**
 * Counts one transcript. One answer is written on several lines with the same message id, so it is counted once, at its last size.
 * `counted` holds the ids of the files before it: a conversation that was continued or copied into a second file is paid for once.
 */
export async function countFile(
	projectsDir: string,
	file: string,
	counted = new Set<string>()
): Promise<FileUsage> {
	const requests = new Map<string, Request>();
	const items = new Set<string>();
	let compactions = 0;
	let unnamed = 0;
	const wanted = (l: string) => l.includes('"usage"') || l.includes('"compact_boundary"');
	for await (const r of records(file, wanted)) {
		if (r.type === 'system' && r.subtype === 'compact_boundary') {
			compactions++;
			continue;
		}
		const m = r.message;
		if (r.type !== 'assistant' || !isJson(m) || !isJson(m.usage)) continue;
		const model = String(m.model ?? '');
		// A message the harness made up (an error, an interruption) was never sent to a model
		if (model === '<synthetic>') continue;
		const at = tokensOf(m.usage, model);
		const id = typeof m.id === 'string' ? m.id : `unnamed-${unnamed++}`;
		const seen = requests.get(id);
		const request = seen ?? { at, size: 0, calls: [] };
		if (!seen) requests.set(id, request);
		else if (at.output > request.at.output) request.at = at;
		request.size = at.input + at.cacheWrite5m + at.cacheWrite1h + at.cacheRead;
		for (const c of callsOf(m)) {
			const afb = isAfbCall(c.name, c.input);
			request.calls.push(afb ? 'afb' : 'other');
			if (afb && typeof c.input.item === 'string' && REFERENCE.test(c.input.item))
				items.add(c.input.item);
		}
	}
	const { session, agent } = whose(projectsDir, file);
	const out: FileUsage = {
		...none(),
		session,
		agent,
		kind: agent === null ? 'main' : kindOf(descriptionOf(file)),
		start: 0,
		peak: 0,
		compactions,
		afbRequests: 0,
		afbWeighted: 0,
		items: [...items]
	};
	for (const [id, r] of requests) {
		if (counted.has(id)) continue;
		if (!id.startsWith('unnamed-')) counted.add(id);
		add(out, r.at);
		if (!out.start) out.start = r.size;
		out.peak = Math.max(out.peak, r.size);
		if (r.calls.length && r.calls.every((c) => c === 'afb')) {
			out.afbRequests++;
			out.afbWeighted += r.at.weighted;
		}
	}
	return out;
}

/** The transcripts under a folder, newest rules applied before any is opened. */
export function transcriptFiles(q: UsageQuery): string[] {
	const since = q.days === undefined ? 0 : (q.now ?? Date.now()) - q.days * DAY_MS;
	const out: string[] = [];
	// One folder that cannot be opened never hides the others
	const entries = (dir: string) => {
		try {
			return readdirSync(dir, { withFileTypes: true });
		} catch {
			return [];
		}
	};
	const walk = (dir: string) => {
		for (const e of entries(dir)) {
			const full = join(dir, e.name);
			if (e.isDirectory()) walk(full);
			else if (e.isFile() && /\.jsonl$/i.test(e.name)) {
				if (q.session && whose(q.projectsDir, full).session !== q.session) continue;
				if (since && (statSync(full, { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) continue;
				out.push(full);
			}
		}
	};
	walk(q.projectsDir);
	return out;
}

const median = (values: number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[sorted.length >> 1] ?? 0;
};

/** Adds the counted files up, by kind. */
export function summarise(files: FileUsage[], days: number | null = null): UsageReport {
	const used = files.filter((f) => f.requests > 0);
	const total = none();
	for (const f of used) add(total, f);
	const rows = KINDS.flatMap((kind) => {
		const mine = used.filter((f) => f.kind === kind);
		if (!mine.length) return [];
		const row = {
			...none(),
			kind,
			count: mine.length,
			medianStart: median(mine.map((f) => f.start))
		};
		for (const f of mine) add(row, f);
		return [row];
	});
	return {
		days,
		sessions: new Set(used.map((f) => f.session)).size,
		total,
		rows: rows.sort((a, b) => b.weighted - a.weighted),
		afb: {
			requests: used.reduce((n, f) => n + f.afbRequests, 0),
			weighted: used.reduce((n, f) => n + f.afbWeighted, 0)
		},
		compactions: used.reduce((n, f) => n + f.compactions, 0)
	};
}

/** Counts the sessions a query names, each with its subagents. Throws a plain sentence when there is no transcript folder. */
export async function measureUsage(q: UsageQuery): Promise<UsageReport> {
	if (!existsSync(q.projectsDir))
		throw new Error(
			`No Claude Code transcripts at ${q.projectsDir}. This command reads Claude Code sessions only; set CLAUDE_CONFIG_DIR when yours are elsewhere.`
		);
	const counted: FileUsage[] = [];
	const ids = new Set<string>();
	for (const file of transcriptFiles(q)) {
		try {
			counted.push(await countFile(q.projectsDir, file, ids));
		} catch {
			// A file that went away or cannot be opened is left out of the count
		}
	}
	const named = q.item
		? new Set(counted.filter((f) => f.items.includes(q.item ?? '')).map((f) => f.session))
		: null;
	return summarise(named ? counted.filter((f) => named.has(f.session)) : counted, q.days ?? null);
}

/**
 * The files a shell command names. A word counts only when a file of that name is on the disk now, from the folder the command ran
 * in or one it changes to: a password, a token or an address looks like a file name too, and must never be printed.
 */
function shellFiles(command: string, cwd: string): string[] {
	// Git Bash writes a drive as /c/...
	const here = (p: string) =>
		process.platform === 'win32' ? p.replace(/^\/([a-z])\//i, '$1:/') : p;
	const moved = [...command.matchAll(/(?:^|[\s;&|(])(?:cd|-C)\s+["']?([^"'\s;&|)]+)/g)].map((m) =>
		here(m[1] ?? '')
	);
	const folders = [cwd, ...moved.map((m) => (isAbsolute(m) ? m : join(cwd, m)))].filter(isAbsolute);
	const isFile = (p: string) => {
		try {
			return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
		} catch {
			return false;
		}
	};
	return [...command.matchAll(SHELL_PATH)]
		.map((m) => here(m[0]))
		.filter((p) => (isAbsolute(p) ? isFile(p) : folders.some((f) => isFile(join(f, p)))))
		.map((p) => p.replace(/\\/g, '/'));
}

/** The paths one subagent opened, sorted, each once: the file tools' own paths and the files named in its shell commands. */
export async function fileReads(q: UsageQuery, agent: string): Promise<string[]> {
	const id = agent.replace(/^agent-/, '');
	const file = transcriptFiles(q).find((f) => whose(q.projectsDir, f).agent === id);
	if (!file) throw new Error('No subagent with that id in these transcripts.');
	const out = new Set<string>();
	for await (const r of records(file, (l) => l.includes('"tool_use"'))) {
		if (r.type !== 'assistant' || !isJson(r.message)) continue;
		for (const { name, input } of callsOf(r.message)) {
			for (const key of ['file_path', 'path'])
				if (/^(?:Read|Grep|Glob)$/.test(name) && typeof input[key] === 'string')
					out.add(String(input[key]).replace(/\\/g, '/'));
			if (name !== 'Bash' && name !== 'PowerShell') continue;
			for (const path of shellFiles(String(input.command ?? ''), String(r.cwd ?? '')))
				out.add(path);
		}
	}
	return [...out].sort();
}

const short = (n: number) =>
	n >= 1e6
		? `${(n / 1e6).toFixed(1)}M`
		: n >= 1e3
			? `${(n / 1e3).toFixed(1)}K`
			: String(Math.round(n));

/** The report as a plain table for a person. */
export function usageText(r: UsageReport): string {
	if (!r.total.requests) return 'No sessions match.';
	const share = (n: number) => `${((n / r.total.weighted) * 100).toFixed(0)}%`;
	const head = [
		'kind',
		'agents',
		'requests',
		'start',
		'cache read',
		'cache write',
		'output',
		'share'
	];
	const lines = r.rows.map((x) => [
		x.kind,
		String(x.count),
		String(x.requests),
		short(x.medianStart),
		short(x.cacheRead),
		short(x.cacheWrite5m + x.cacheWrite1h),
		short(x.output),
		share(x.weighted)
	]);
	const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i]?.length ?? 0)));
	const row = (cells: string[]) =>
		cells.map((c, i) => (i ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0))).join('  ');
	return [
		`${r.sessions} session${r.sessions === 1 ? '' : 's'}${r.days ? `, last ${r.days} days` : ''}: ${r.total.requests} requests, ${short(r.total.weighted)} weighted tokens, ${r.compactions} compactions`,
		'',
		row(head),
		...lines.map(row),
		'',
		`Requests that did nothing but Agent Flow Board calls: ${r.afb.requests} (${share(r.afb.weighted)}).`,
		'Weighted: one plain input token is 1, a cache read 0.025 to 0.1, a cache write 1.25 or 2, an output token 5. A subscription may count differently.',
		'Kinds are read from the subagent descriptions, so they are approximate.'
	].join('\n');
}

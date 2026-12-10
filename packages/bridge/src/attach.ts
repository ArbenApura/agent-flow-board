// agent-flow-board attach <file...>: SAVES THE FILES A PERSON HANDS AN AGENT ON THE PLAN, READ FROM DISK (AFB-20261210-1227)
// The bytes go from the disk to /api/v1 with the bridge's own sign in, so a handover or a picture never passes through a model's
// output as base64. A file the person only mentions is not a handover: names and folders that look like secrets, links and files
// inside the current repository are refused before anything is read. The same bytes on the same plan are sent once.

// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
	createReadStream,
	lstatSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
// IMPORTED MODULES
import type { Fetch } from './device.js';
import {
	ATTACH_TYPES,
	SECRET_FOLDERS,
	SECRET_NAMES,
	conversationOfSession,
	transcriptOf
} from './hooks/handover.js';
import { call, failure, insideRepo } from './mockup.js';

// -- TYPES -- //

export type AttachTarget = {
	server: string;
	org: string;
	token: string;
	fetch: Fetch;
	/** The plan's reference. */
	item: string;
	/** For tests: how long to wait between tries. */
	wait?: (ms: number) => Promise<unknown>;
};

export type AttachOptions = AttachTarget & {
	files: string[];
	caption?: string;
	kind?: string;
	refs?: string[];
	public?: boolean;
	/** A file inside the current repository is sent only with this. */
	allowRepo?: boolean;
	/** The folders the files are checked against: the configuration folder of the bridge is never sent. */
	configDir?: string;
};

export type PastedOptions = AttachTarget & {
	caption?: string;
	kind?: string;
	refs?: string[];
	public?: boolean;
	/** The board session id of this conversation, its conversation id, or the transcript file itself. */
	session?: string;
	conversation?: string;
	transcript?: string;
	/** Every picture pasted in the conversation, not only the newest message that has pictures. */
	all?: boolean;
	configDir: string;
};

/** One picture the person pasted, as a transcript holds it. */
export type PastedImage = { ext: string; bytes: Uint8Array; at: string; prompt: number };

/** One file to send, already in memory: a file read from disk, a pasted picture or a picture from the clipboard. */
export type Upload = { name: string; bytes: Uint8Array; caption: string; source: string };

export type AttachResult = {
	source: string;
	name: string;
	size?: number;
	id?: string;
	/** True when the plan already held these exact bytes, so nothing was sent. */
	already?: boolean;
	error?: string;
};

// -- CONSTANTS -- //

/** The board's limit for one file. */
export const MAX_ATTACH_BYTES = 100 * 1024 * 1024;
export const MAX_CAPTION = 200;
const MAX_KIND = 40;
const MAX_REF = 40;
const MAX_REFS = 20;
/** The picture types a pasted image may have, with the extension it is saved under. */
const PASTED_TYPES: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

/** One id per run of the command, part of every request id it sends (uploadKey). */
const RUN = randomBytes(8).toString('hex');
/** The flags of `attach` that take a value; the other words that do not start with -- are the files. */
const VALUE_FLAGS = new Set([
	'--item',
	'--server',
	'--org',
	'--caption',
	'--kind',
	'--ref',
	'--session',
	'--conversation',
	'--transcript'
]);

// -- FUNCTIONS -- //

/** The file paths of an `attach` command line: every word that is neither a flag nor a flag's value. */
export function attachPaths(args: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i] ?? '';
		if (VALUE_FLAGS.has(a)) i++;
		else if (!a.startsWith('--')) out.push(a);
	}
	return out;
}

/** The extension of a file name, without the dot, in lower case. */
export const extOf = (name: string) => extname(name).slice(1).toLowerCase();

/** Why a file at this path is not sent, or null when it may be. Nothing is read here. */
export function refusal(
	path: string,
	o: { allowRepo?: boolean; configDir?: string }
): string | null {
	const full = resolve(path);
	const name = basename(full);
	// The path as written and the real path behind any link or junction on it are both checked, case-blind where the disk is
	let real = full;
	try {
		real = realpathSync.native(full);
	} catch {
		/* A missing file is reported below */
	}
	const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
	for (const at of new Set([full, real])) {
		const base = basename(at);
		if (SECRET_NAMES.some((r) => r.test(base)))
			return `${name} looks like a file that holds a secret, so it is never attached.`;
		const secretFolder = at.split(/[\\/]+/).find((p) => SECRET_FOLDERS.has(p.toLowerCase()));
		if (secretFolder) return `${name} is in a folder that is never attached (${secretFolder}).`;
		if (o.configDir) {
			const conf = fold(resolve(o.configDir));
			if (fold(at) === conf || fold(at).startsWith(conf + sep))
				return `${name} is in the bridge's own folder, which is never attached.`;
		}
	}
	if (!ATTACH_TYPES.includes(extOf(name)))
		return `Files of type .${extOf(name) || 'none'} are not accepted. Accepted: ${ATTACH_TYPES.join(', ')}.`;
	const st = lstatSync(full, { throwIfNoEntry: false });
	if (!st) return `There is no file at ${full}.`;
	if (st.isSymbolicLink()) return `${name} is a link; attach the file it points to.`;
	if (!st.isFile()) return `${full} is not a plain file.`;
	if (st.size === 0) return `${name} is empty.`;
	if (st.size > MAX_ATTACH_BYTES)
		return `${name} is ${Math.ceil(st.size / 1024 / 1024)} MB, more than the 100 MB limit.`;
	if (!o.allowRepo && insideRepo(dirname(full)))
		return `${name} is inside a git repository. A handover comes from outside the repo; add --allow-repo when the person handed over this file.`;
	return null;
}

/** The caption a file gets when none is given, cut to the board's limit. */
export const captionOf = (given: string | undefined, fallback: string) =>
	(given?.trim() || fallback).slice(0, MAX_CAPTION);

/** Checks kind and refs against the board's limits before anything is sent. */
export function checkLabels(kind: string | undefined, refs: string[] | undefined) {
	if (kind !== undefined && (!kind.trim() || kind.length > MAX_KIND))
		throw new Error(`--kind takes 1 to ${MAX_KIND} characters.`);
	// The board keeps kind evidence for annotated screenshots of findings (AFB-20261210-1221-b)
	if (kind?.trim().toLowerCase() === 'evidence')
		throw new Error(
			'A screenshot of a finding goes through agent-flow-board evidence push, not attach.'
		);
	if (refs && (refs.length > MAX_REFS || refs.some((r) => !r || r.length > MAX_REF)))
		throw new Error(`--ref takes at most ${MAX_REFS} names of 1 to ${MAX_REF} characters.`);
}

const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/**
 * The request id of one upload. It carries the hash of the bytes and of the name and kind, so a retry of the same file never stores
 * it twice and two files of one run never share an id (the server replays a reused id with its first answer).
 */
export function uploadKey(item: string, bytes: Uint8Array, name: string, kind: string, run = RUN) {
	const plan = item.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 30);
	// The run id makes a later run a new request: the board keeps request ids for good, so a file trashed and handed over
	// again would otherwise get the old answer and not be stored. Within a run the checksum list sends each file once.
	return `attach-${plan}-${sha256(bytes).slice(0, 20)}-${sha256(`${name}|${kind}|${run}`).slice(0, 10)}`.slice(
		0,
		80
	);
}

/** The checksums of the files the plan already holds, so the same bytes are not sent twice. */
export async function heldChecksums(t: AttachTarget): Promise<Set<string>> {
	const res = await call(
		t,
		'GET',
		`/orgs/${encodeURIComponent(t.org)}/items/${encodeURIComponent(t.item)}/attachments`,
		undefined,
		{},
		`attach-list-${sha256(`${t.item}|${Date.now()}`).slice(0, 24)}`
	);
	if (!res.ok) throw new Error(await failure(res));
	const rows = (await res.json()) as { checksum?: unknown }[];
	return new Set(
		(Array.isArray(rows) ? rows : [])
			.map((r) => r.checksum)
			.filter((c): c is string => typeof c === 'string')
	);
}

/** Sends files that are already in memory, one request each, and says for each what happened. */
export async function sendUploads(
	t: AttachTarget,
	uploads: Upload[],
	o: { kind: string; refs?: string[]; public?: boolean }
): Promise<AttachResult[]> {
	if (!t.token)
		throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
	const held = await heldChecksums(t);
	const out: AttachResult[] = [];
	for (const u of uploads) {
		const sum = sha256(u.bytes);
		if (held.has(sum)) {
			out.push({ source: u.source, name: u.name, size: u.bytes.byteLength, already: true });
			continue;
		}
		const q = new URLSearchParams({
			filename: u.name,
			caption: u.caption,
			kind: o.kind,
			visibility: o.public ? 'public' : 'private'
		});
		if (o.refs?.length) q.set('refs', o.refs.join(','));
		try {
			const res = await call(
				t,
				'POST',
				`/orgs/${encodeURIComponent(t.org)}/items/${encodeURIComponent(t.item)}/attachments?${q}`,
				u.bytes as BodyInit,
				// The board takes the type from the extension, never from this header
				{ 'content-type': 'application/octet-stream' },
				uploadKey(t.item, u.bytes, u.name, o.kind)
			);
			if (!res.ok) {
				out.push({ source: u.source, name: u.name, error: await failure(res) });
				continue;
			}
			const made = (await res.json()) as { attachment?: { id?: string; size?: number } };
			held.add(sum);
			out.push({
				source: u.source,
				name: u.name,
				id: made.attachment?.id,
				size: made.attachment?.size ?? u.bytes.byteLength
			});
		} catch (e) {
			out.push({
				source: u.source,
				name: u.name,
				error: e instanceof Error ? e.message : String(e)
			});
		}
	}
	return out;
}

/**
 * The pictures the person pasted, read from a Claude Code transcript one line at a time (a transcript can be tens of MB). Only a
 * person's own message counts: a user record with paste ids or a human origin, not a harness copy (isMeta), not a subagent
 * (isSidechain), and never a tool result, which is how the agent's own screenshots come back. Each message is one prompt number.
 */
export async function pastedImages(transcript: string): Promise<PastedImage[]> {
	const out: PastedImage[] = [];
	const lines = createInterface({
		input: createReadStream(transcript, { encoding: 'utf8' }),
		crlfDelay: Infinity
	});
	let prompt = 0;
	for await (const line of lines) {
		if (!line.includes('"image"')) continue;
		let rec: Record<string, unknown>;
		try {
			rec = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue;
		}
		if (rec.type !== 'user' || rec.isMeta === true || rec.isSidechain === true) continue;
		const human =
			Array.isArray(rec.imagePasteIds) ||
			(rec.origin as { kind?: unknown } | undefined)?.kind === 'human';
		const content = (rec.message as { content?: unknown } | undefined)?.content;
		if (!human || !Array.isArray(content)) continue;
		const blocks = content as { type?: unknown; source?: Record<string, unknown> }[];
		if (blocks.some((b) => b?.type === 'tool_result')) continue;
		prompt++;
		for (const b of blocks) {
			if (b?.type !== 'image' || b.source?.type !== 'base64') continue;
			const ext = PASTED_TYPES[String(b.source.media_type)];
			if (!ext || typeof b.source.data !== 'string') continue;
			const bytes = new Uint8Array(Buffer.from(b.source.data, 'base64'));
			if (bytes.byteLength)
				out.push({
					ext,
					bytes,
					at: typeof rec.timestamp === 'string' ? rec.timestamp : '',
					prompt
				});
		}
	}
	return out;
}

/** The transcript of this conversation: named, recorded by the prompt hook, or found through the board session id. */
function transcriptFor(o: PastedOptions): string {
	if (o.transcript) {
		if (!/\.jsonl$/i.test(o.transcript)) throw new Error('--transcript takes a .jsonl file.');
		return resolve(o.transcript);
	}
	const conversation =
		o.conversation ?? (o.session ? conversationOfSession(o.configDir, o.session) : null);
	if (!conversation)
		throw new Error(
			"Say which conversation: --session <your board session id>, --conversation <id> or --transcript <file.jsonl>. The board session was not found in this computer's status files."
		);
	const path = transcriptOf(o.configDir, conversation);
	if (!path)
		throw new Error(
			'This conversation has no recorded transcript yet: the prompt hook records it with the next message, or name it with --transcript <file.jsonl>. Pasted pictures are read from Claude Code transcripts only; elsewhere copy the picture and use attach --clipboard.'
		);
	return path;
}

/** A stamp for a file name from a transcript time: 20261210-1304. */
const stamp = (at: string) =>
	(at.replace(/[^0-9]/g, '').slice(0, 12) || 'now').replace(/^(\d{8})/, '$1-');

/** agent-flow-board attach --pasted: the pictures of the newest message that has any, or every one with --all. */
export async function attachPasted(o: PastedOptions): Promise<AttachResult[]> {
	checkLabels(o.kind, o.refs);
	const path = transcriptFor(o);
	const found = await pastedImages(path).catch((e: unknown) => {
		throw new Error(
			`The transcript could not be read: ${e instanceof Error ? e.message : String(e)}`,
			{ cause: e }
		);
	});
	if (!found.length)
		throw new Error(
			'No pasted picture was found in this conversation (or its transcript format is not one this bridge knows).'
		);
	const last = found[found.length - 1].prompt;
	const chosen = o.all ? found : found.filter((p) => p.prompt === last);
	const uploads = chosen.map((p, i) => {
		const name = `pasted-${stamp(p.at)}-${i + 1}.${p.ext}`;
		return {
			name,
			bytes: p.bytes,
			caption: captionOf(
				o.caption && chosen.length > 1 ? `${o.caption.trim()} (${i + 1})` : o.caption,
				`Pasted picture ${i + 1}${p.at ? ` (${p.at.slice(0, 16).replace('T', ' ')} UTC)` : ''}`
			),
			source: `pasted #${i + 1}`
		};
	});
	return sendUploads(o, uploads, { kind: o.kind ?? 'image', refs: o.refs, public: o.public });
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (b: Uint8Array) => b.byteLength > 8 && PNG_SIGNATURE.every((v, i) => b[i] === v);

/**
 * The picture on the clipboard as PNG bytes. Each system's own tool is run with an argument list (never a shell string) and a time
 * limit; the output path reaches the script through an environment variable, so no quoting can break it. The temporary folder is
 * removed whatever happens. A clipboard with no picture, or no tool to read it, is one plain error.
 */
export function readClipboardImage(): Uint8Array {
	const run = (cmd: string, args: string[], env?: Record<string, string>) =>
		execFileSync(cmd, args, {
			timeout: 15_000,
			windowsHide: true,
			maxBuffer: MAX_ATTACH_BYTES,
			stdio: ['ignore', 'pipe', 'pipe'],
			env: { ...process.env, ...env }
		});
	if (process.platform === 'linux') {
		for (const [cmd, args] of [
			['wl-paste', ['--no-newline', '--type', 'image/png']],
			['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']]
		] as const) {
			try {
				const out = new Uint8Array(run(cmd, [...args]));
				if (isPng(out)) return out;
			} catch {
				/* Not installed, or no picture: the next tool is tried */
			}
		}
		throw new Error(
			'No picture on the clipboard (read with wl-paste or xclip, one of which must be installed).'
		);
	}
	const dir = mkdtempSync(join(tmpdir(), 'afb-clipboard-'));
	const out = join(dir, 'clipboard.png');
	try {
		try {
			if (process.platform === 'win32')
				run(
					'powershell.exe',
					[
						'-NoProfile',
						'-NonInteractive',
						'-STA',
						'-Command',
						'Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $i = [System.Windows.Forms.Clipboard]::GetImage(); if ($null -eq $i) { exit 3 }; $i.Save($env:AFB_CLIP_OUT, [System.Drawing.Imaging.ImageFormat]::Png)'
					],
					{ AFB_CLIP_OUT: out }
				);
			else if (process.platform === 'darwin')
				run(
					'osascript',
					[
						'-e',
						'set f to open for access (POSIX file (system attribute "AFB_CLIP_OUT")) with write permission',
						'-e',
						'try',
						'-e',
						'write (the clipboard as «class PNGf») to f',
						'-e',
						'end try',
						'-e',
						'close access f'
					],
					{ AFB_CLIP_OUT: out }
				);
			else throw new Error(`Reading the clipboard is not supported on ${process.platform}.`);
		} catch (e) {
			if (e instanceof Error && /not supported/.test(e.message)) throw e;
			throw new Error(
				'No picture on the clipboard. Copy the picture again, then run attach --clipboard.',
				{ cause: e }
			);
		}
		const bytes = lstatSync(out, { throwIfNoEntry: false })?.isFile()
			? new Uint8Array(readFileSync(out))
			: new Uint8Array();
		if (!isPng(bytes))
			throw new Error(
				'No picture on the clipboard. Copy the picture again, then run attach --clipboard.'
			);
		return bytes;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** agent-flow-board attach --clipboard: the picture the person copied, saved on the plan as a PNG. */
export async function attachClipboard(
	o: AttachTarget & { caption?: string; kind?: string; refs?: string[]; public?: boolean }
): Promise<AttachResult[]> {
	checkLabels(o.kind, o.refs);
	const bytes = readClipboardImage();
	const name = `clipboard-${stamp(new Date().toISOString())}.png`;
	return sendUploads(
		o,
		[
			{
				name,
				bytes,
				caption: captionOf(o.caption, 'Picture from the clipboard'),
				source: 'clipboard'
			}
		],
		{ kind: o.kind ?? 'image', refs: o.refs, public: o.public }
	);
}

export type PullResult = {
	id: string;
	name: string;
	path?: string;
	/** True when the same bytes were already in the folder. */
	already?: boolean;
	error?: string;
};

/** A signed address with its signature taken out, for an error that may be shown or logged. */
export const redactLink = (s: string) =>
	s.replace(/([?&](?:sig|exp|signature|expires|x-amz-[a-z-]+|se|sp|sv|st)=)[^&\s"']+/gi, '$1…');

/**
 * Whether a file link may be fetched: the board's own signed file route on the same host, or a signed address of an outside storage
 * over https. A page route that needs a browser sign in is not a file and is refused.
 */
export function pullable(link: string, server: string): boolean {
	try {
		const u = new URL(link);
		const own = new URL(server);
		if (u.host === own.host) return u.pathname.startsWith('/api/v1/files/');
		return u.protocol === 'https:' && !/\/attachment\//.test(u.pathname);
	} catch {
		return false;
	}
}

/** agent-flow-board files pull: the plan's files saved into a folder outside any repository, each checked against its checksum. */
export async function pullFiles(
	t: AttachTarget & { dir: string; kind?: string }
): Promise<PullResult[]> {
	if (!t.token)
		throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
	const dir = resolve(t.dir);
	if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
		throw new Error(`The folder ${dir} does not exist.`);
	if (insideRepo(dir))
		throw new Error(
			'Files are never pulled into a git repository. Name a scratch folder outside the repo.'
		);
	const res = await call(
		t,
		'GET',
		`/orgs/${encodeURIComponent(t.org)}/items/${encodeURIComponent(t.item)}/attachments`,
		undefined,
		{},
		`files-pull-${sha256(`${t.item}|${Date.now()}`).slice(0, 24)}`
	);
	if (!res.ok) throw new Error(await failure(res));
	const rows = (
		(await res.json()) as { id: string; filename: string; checksum: string; kind: string }[]
	).filter((r) => !t.kind || r.kind === t.kind);
	const out: PullResult[] = [];
	for (const r of rows) {
		// The board cleans names already; the bridge does not trust them either
		const name = `${String(r.id).slice(0, 8)}-${String(r.filename)
			.replace(/[^A-Za-z0-9._-]+/g, '_')
			.replace(/^\.+/, '')}`;
		const path = join(dir, name);
		try {
			const at = await call(
				t,
				'GET',
				`/orgs/${encodeURIComponent(t.org)}/attachments/${encodeURIComponent(r.id)}/link`,
				undefined,
				{},
				`files-link-${sha256(`${r.id}|${Date.now()}`).slice(0, 24)}`
			);
			if (!at.ok) throw new Error(await failure(at));
			const { url } = (await at.json()) as { url: string };
			if (!pullable(url, t.server))
				throw new Error('This file is not served as a download, so it cannot be pulled.');
			// The signed address carries its own permission: the board's token is never sent with it
			const got = await t.fetch(url);
			if (!got.ok) throw new Error(`The file could not be downloaded (${got.status}).`);
			const bytes = new Uint8Array(await got.arrayBuffer());
			if (sha256(bytes) !== r.checksum)
				throw new Error('The downloaded bytes do not match the file on the board.');
			const there = lstatSync(path, { throwIfNoEntry: false });
			if (there) {
				if (there.isFile() && sha256(new Uint8Array(readFileSync(path))) === r.checksum) {
					out.push({ id: r.id, name, path, already: true });
					continue;
				}
				throw new Error(`${path} already exists with other content.`);
			}
			writeFileSync(path, bytes, { flag: 'wx' });
			out.push({ id: r.id, name, path });
		} catch (e) {
			out.push({ id: r.id, name, error: redactLink(e instanceof Error ? e.message : String(e)) });
		}
	}
	return out;
}

/** agent-flow-board attach <file...>: every file is checked first, then the ones that may go are read and sent. */
export async function attachFiles(o: AttachOptions): Promise<AttachResult[]> {
	if (!o.files.length) throw new Error('Name at least one file to attach.');
	checkLabels(o.kind, o.refs);
	const results: AttachResult[] = [];
	const uploads: Upload[] = [];
	for (const file of o.files) {
		const why = refusal(file, o);
		const name = basename(resolve(file));
		if (why) {
			results.push({ source: file, name, error: why });
			continue;
		}
		uploads.push({
			name,
			// The real path is read, the one refusal() checked
			bytes: new Uint8Array(readFileSync(realpathSync.native(resolve(file)))),
			// One caption names one file; with several, each caption also says which file it is
			caption: captionOf(
				o.caption && o.files.length > 1 ? `${o.caption.trim()}: ${name}` : o.caption,
				name
			),
			source: file
		});
	}
	if (uploads.length)
		results.push(
			...(await sendUploads(o, uploads, {
				kind: o.kind ?? 'file',
				refs: o.refs,
				public: o.public
			}))
		);
	return results;
}

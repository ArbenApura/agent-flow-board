// ONE DOOR FOR AN AGENT'S FILE READS (AFB-20261210-1641): ANY FILE BY ID, AND THE CACHED AGENT COPY OF A DOCUMENT
// readAnyFile finds a file by id among the three kinds a plan holds (an attachment, evidence included; a screenshot; a note
// picture) through each kind's own verb, so each keeps its own role and visibility checks, and every refusal of all three is
// one NOT_FOUND with one message: an id never tells whether it exists or what kind it is.
// agentCopyOf converts a document once and keeps the copy beside the file (files/keys.ts). It is bounded: a file over the
// conversion cap is never loaded, one conversion runs at a time in this process, two first reads of one file share one
// conversion, a failure is kept like a copy, a damaged record is a miss, and a record whose file was deleted meanwhile is
// removed again. File names, captions and the text of a copy are untrusted data.

// IMPORTED TYPES
import type { Storage } from '../adapters/storage';
import type { CopyResult } from '../files/agentCopy';
import type { Ctx } from './context';
// IMPORTED CONSTANTS
import { CONVERTER_VERSION, CONVERT_MAX_BYTES } from '../files/agentCopy';
// IMPORTED DEP-MODULES
import { eq } from 'drizzle-orm';
// IMPORTED MODULES
import { attachment } from '../db/schema';
import { documentFormat, makeAgentCopy } from '../files/agentCopy';
import { agentCopyKey } from '../files/keys';
import { readAttachmentBytes, readAttachmentMeta } from './attachments';
import { OpError, run } from './context';
import { readNoteFile } from './notes';
import { readScreenFile } from './screens';

// -- TYPES -- //

export type FileSource = 'attachment' | 'screen' | 'note';

/** The facts of one file an agent may read, whatever its kind. */
export type AnyFileMeta = {
	id: string;
	source: FileSource;
	filename: string;
	caption: string;
	kind: string;
	mime: string;
	size: number;
	checksum: string;
};

/** A found file: its facts, the storage key of an attachment, and the bytes when the kind's verb already read them. */
export type FoundFile = { meta: AnyFileMeta; storageKey: string | null; bytes: Uint8Array | null };

/** The stored record of an agent copy: the converter that made it, the file it came from, and the copy or the reason. */
type CopyRecord = { converter: number; sourceChecksum: string; result: CopyResult };

// -- CONSTANTS -- //

/** The one answer for an id that is missing, hidden or not the caller's to read. */
export const NO_SUCH_FILE = 'No such file.';
/** The picture extensions of note pictures, for a file name to show. */
const NOTE_EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

// -- STATES -- //

/**
 * Conversions under way, by the copy's key: a second first read of the same file waits for the first instead of converting
 * again. Only one conversion runs at a time in this process; a read of another file meanwhile is answered "busy" instead of
 * queued, so no caller holds its database connection while it waits for someone else's file.
 */
const inflight = new Map<string, Promise<CopyResult>>();

// -- FUNCTIONS -- //

/** True for the refusals of a kind's verb that only mean "not this kind, or not yours". */
const isRefusal = (e: unknown) =>
	e instanceof OpError && (e.code === 'NOT_FOUND' || e.code === 'FORBIDDEN');

/**
 * Finds a file by id among attachments, screenshots and note pictures. Each kind's own verb checks the caller; any refusal
 * of all three is one NOT_FOUND. A note picture's verb reads its bytes, which are kept so they are never read twice.
 */
export async function readAnyFile(ctx: Ctx, id: string): Promise<FoundFile> {
	try {
		const m = await readAttachmentMeta(ctx, id);
		return {
			meta: {
				id: m.id,
				source: 'attachment',
				filename: m.filename,
				caption: m.caption,
				kind: m.kind,
				mime: m.mime,
				size: m.size,
				checksum: m.checksum
			},
			storageKey: m.storageKey,
			bytes: null
		};
	} catch (e) {
		if (!isRefusal(e)) throw e;
	}
	try {
		const s = await readScreenFile(ctx, id, false);
		return { meta: { ...s.meta, source: 'screen', kind: 'screen' }, storageKey: null, bytes: null };
	} catch (e) {
		if (!isRefusal(e)) throw e;
	}
	try {
		const n = await readNoteFile(ctx, id);
		return {
			meta: {
				id,
				source: 'note',
				filename: `note-picture.${NOTE_EXT[n.mime] ?? 'bin'}`,
				caption: '',
				kind: 'note-picture',
				mime: n.mime,
				size: n.bytes.byteLength,
				checksum: n.checksum
			},
			storageKey: null,
			bytes: n.bytes
		};
	} catch (e) {
		if (!isRefusal(e)) throw e;
	}
	throw new OpError('NOT_FOUND', NO_SUCH_FILE);
}

/** The bytes of a found file, read through its kind's verb again (so a file removed meanwhile is NOT_FOUND). */
export async function readFoundBytes(ctx: Ctx, found: FoundFile): Promise<Uint8Array> {
	if (found.bytes) return found.bytes;
	try {
		if (found.meta.source === 'screen') {
			const s = await readScreenFile(ctx, found.meta.id, true);
			if (s.bytes) return s.bytes;
		} else return (await readAttachmentBytes(ctx, found.meta.id)).bytes;
	} catch (e) {
		if (!isRefusal(e)) throw e;
	}
	throw new OpError('NOT_FOUND', NO_SUCH_FILE);
}

/** The stored copy of a file when it is whole, made by this converter, from these exact bytes; else null (a miss). */
async function readRecord(
	store: Storage,
	key: string,
	checksum: string
): Promise<CopyResult | null> {
	const raw = await store.get(key).catch(() => null);
	if (!raw) return null;
	try {
		const rec = JSON.parse(new TextDecoder().decode(raw)) as Partial<CopyRecord>;
		const r = rec.result as Partial<CopyResult> | undefined;
		if (rec.converter !== CONVERTER_VERSION || rec.sourceChecksum !== checksum || !r) return null;
		if (r.ok === true && 'copy' in r && Array.isArray(r.copy?.parts)) return r as CopyResult;
		if (r.ok === false && 'reason' in r && typeof r.reason === 'string') return r as CopyResult;
		return null;
	} catch {
		return null;
	}
}

/**
 * Keeps a copy beside its file. Written whole or not at all (putStream renames when complete); a failure to write is only
 * logged, because the reader already has its answer. If the file was deleted while it was converted, the copy goes too.
 */
async function writeRecord(ctx: Ctx, store: Storage, key: string, id: string, rec: CopyRecord) {
	try {
		const bytes = new TextEncoder().encode(JSON.stringify(rec));
		await store.putStream(
			key,
			(async function* () {
				yield bytes;
			})(),
			'application/json'
		);
	} catch (e) {
		console.error('agent copy not kept', e instanceof Error ? e.name : 'unknown error');
		return;
	}
	let gone: boolean;
	try {
		const [row] = await run(ctx, (tx) =>
			tx.select({ id: attachment.id }).from(attachment).where(eq(attachment.id, id))
		);
		gone = !row;
	} catch {
		// The org or project may be purged under the conversion: a copy that cannot be checked is not kept
		gone = true;
	}
	if (gone) await store.delete(key).catch(() => undefined);
}

/**
 * The agent copy of a document attachment the caller has already been allowed to read (`found` from readAnyFile), with
 * `fresh` true when this call converted it. A copy not made yet answers `pending` instead of converting when `convert` is
 * false (one reply converts at most one file) or when another file is being converted in this process.
 */
export async function agentCopyOf(
	ctx: Ctx,
	found: FoundFile,
	convert: boolean
): Promise<{ result: CopyResult; fresh: boolean } | { pending: 'later' | 'busy' }> {
	const { meta, storageKey } = found;
	if (meta.source !== 'attachment' || !storageKey || !documentFormat(meta.mime))
		return { result: { ok: false, reason: 'unsupported' }, fresh: false };
	if (meta.size > CONVERT_MAX_BYTES)
		return { result: { ok: false, reason: 'too large' }, fresh: false };
	const store = ctx.services?.storage;
	if (!store) throw new OpError('INVALID', 'File storage is not configured on this server.');
	const key = agentCopyKey(storageKey);
	const kept = await readRecord(store, key, meta.checksum);
	if (kept) return { result: kept, fresh: false };
	const running = inflight.get(key);
	if (running) return { result: await running, fresh: false };
	if (!convert) return { pending: 'later' };
	if (inflight.size > 0) return { pending: 'busy' };
	const work = (async () => {
		const bytes = await readFoundBytes(ctx, found);
		const result = await makeAgentCopy(bytes, meta.mime);
		// A failure the server caused (a timeout under load) is not the file's answer: the next read tries again
		if (result.ok || !result.transient)
			await writeRecord(ctx, store, key, meta.id, {
				converter: CONVERTER_VERSION,
				sourceChecksum: meta.checksum,
				result
			});
		return result;
	})().finally(() => inflight.delete(key));
	inflight.set(key, work);
	return { result: await work, fresh: true };
}

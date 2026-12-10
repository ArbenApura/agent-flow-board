// A BOUNDED ZIP READER FOR THE AGENT COPY OF OFFICE FILES (AFB-20261210-1641): ONLY NAMED ENTRIES, EVERY INFLATE CAPPED
// An Office file (DOCX, PPTX, XLSX) is a zip of XML parts. Only the parts a converter asks for by name are opened, never the
// pictures or media beside them. Nothing is trusted before it is checked: the central directory is read from the end of the
// file, every offset is checked against the buffer, and every inflate runs with a maxOutputLength no larger than the size the
// entry declares, the per-entry cap and what is left of the per-file budget, so a small file can never unpack into gigabytes
// (lesson of AFB-20261210-1221-b). ZIP64, encrypted entries and a password-protected Office file (an OLE/CFB container, not a
// zip) are refused with a plain reason.

// IMPORTED DEP-MODULES
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';

// -- TYPES -- //

/** Why a file could not be read. Plain words an agent can repeat to a person. */
export type FailReason = 'encrypted' | 'damaged' | 'too large' | 'timeout' | 'unsupported';

export type ZipEntry = {
	name: string;
	method: number;
	flags: number;
	compressedSize: number;
	size: number;
	localOffset: number;
};

/** What a budget of inflated bytes has left; one per file, shared by every entry opened. */
export type InflateBudget = { left: number };

// -- CONSTANTS -- //

const inflateRawAsync = promisify(inflateRaw);
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** The most entries one zip may list. Office files have tens to a few hundred. */
export const MAX_ZIP_ENTRIES = 2000;
/** The most bytes one entry may inflate to. */
export const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
/** The most bytes all entries opened from one file may inflate to together. */
export const MAX_FILE_INFLATE_BYTES = 64 * 1024 * 1024;
/** The first bytes of an OLE/CFB container: a password-protected Office file, or an old binary .doc. */
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

// -- FUNCTIONS -- //

/** A read that failed for a reason a person understands. Converters turn it into { ok: false, reason }. */
export class ConvertError extends Error {
	/**
	 * True when the server, not the file, caused the failure (a timeout under load, a child that could not start): such a
	 * failure is never kept as the file's answer, so the next read tries again.
	 */
	readonly transient: boolean;

	constructor(
		readonly reason: FailReason,
		message: string,
		options: { transient?: boolean } = {}
	) {
		super(message);
		this.name = 'ConvertError';
		this.transient = options.transient ?? false;
	}
}

/** True when the bytes start like an OLE/CFB container (a password-protected Office file). */
export const isCfb = (buf: Uint8Array) =>
	buf.length >= CFB_SIGNATURE.length && CFB_SIGNATURE.every((b, i) => buf[i] === b);

/** A fresh budget for one file. */
export const fileBudget = (): InflateBudget => ({ left: MAX_FILE_INFLATE_BYTES });

/** The entries of a zip, read from its central directory. Throws ConvertError when the bytes are not a zip it can read. */
export function listZip(bytes: Uint8Array): ZipEntry[] {
	if (isCfb(bytes))
		throw new ConvertError('encrypted', 'The file is password protected or an old Office format.');
	const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (buf.length < 22 || buf.readUInt32LE(0) !== LOCAL)
		throw new ConvertError('damaged', 'The file is not a readable Office file.');
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--)
		if (buf.readUInt32LE(i) === EOCD) {
			eocd = i;
			break;
		}
	if (eocd < 0) throw new ConvertError('damaged', 'The file is not a readable Office file.');
	const count = buf.readUInt16LE(eocd + 10);
	const dirOffset = buf.readUInt32LE(eocd + 16);
	if (count === 0xffff || dirOffset === 0xffffffff)
		throw new ConvertError('unsupported', 'The file uses ZIP64, which is not read.');
	if (count > MAX_ZIP_ENTRIES) throw new ConvertError('too large', 'The file has too many parts.');
	const out: ZipEntry[] = [];
	let at = dirOffset;
	for (let n = 0; n < count; n++) {
		if (at + 46 > buf.length || buf.readUInt32LE(at) !== CENTRAL)
			throw new ConvertError('damaged', 'The file is not a readable Office file.');
		const nameLength = buf.readUInt16LE(at + 28);
		const extraLength = buf.readUInt16LE(at + 30);
		const commentLength = buf.readUInt16LE(at + 32);
		if (at + 46 + nameLength > buf.length)
			throw new ConvertError('damaged', 'The file is not a readable Office file.');
		const entry: ZipEntry = {
			flags: buf.readUInt16LE(at + 8),
			method: buf.readUInt16LE(at + 10),
			compressedSize: buf.readUInt32LE(at + 20),
			size: buf.readUInt32LE(at + 24),
			localOffset: buf.readUInt32LE(at + 42),
			name: buf.toString('utf8', at + 46, at + 46 + nameLength)
		};
		if (
			entry.compressedSize === 0xffffffff ||
			entry.size === 0xffffffff ||
			entry.localOffset === 0xffffffff
		)
			throw new ConvertError('unsupported', 'The file uses ZIP64, which is not read.');
		out.push(entry);
		at += 46 + nameLength + extraLength + commentLength;
	}
	return out;
}

/** The entry with this exact name, or undefined. */
export const findEntry = (entries: ZipEntry[], name: string) =>
	entries.find((e) => e.name === name);

/**
 * The bytes of one entry, inflated within the caps. The output may never pass the size the entry declares, the per-entry cap
 * or what is left of the file's budget: a larger stream stops the inflate and the file is refused, never read further.
 */
export async function readEntry(
	bytes: Uint8Array,
	entry: ZipEntry,
	budget: InflateBudget
): Promise<Buffer> {
	if (entry.flags & 1) throw new ConvertError('encrypted', 'The file is password protected.');
	if (entry.size > MAX_ENTRY_BYTES)
		throw new ConvertError('too large', 'A part of the file is too large.');
	if (entry.size > budget.left)
		throw new ConvertError('too large', 'The file unpacks to too much text.');
	const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const at = entry.localOffset;
	if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOCAL)
		throw new ConvertError('damaged', 'The file is not a readable Office file.');
	const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
	const end = start + entry.compressedSize;
	if (end > buf.length) throw new ConvertError('damaged', 'The file is cut short.');
	const raw = buf.subarray(start, end);
	if (entry.size === 0) return Buffer.alloc(0);
	let out: Buffer;
	if (entry.method === 0) {
		if (entry.compressedSize !== entry.size)
			throw new ConvertError('damaged', 'The file is not a readable Office file.');
		out = Buffer.from(raw);
	} else if (entry.method === 8) {
		try {
			out = await inflateRawAsync(raw, { maxOutputLength: entry.size });
		} catch {
			// A stream longer than the size it declares, or a broken one: never read further
			throw new ConvertError('damaged', 'The file is not a readable Office file.');
		}
		if (out.length !== entry.size)
			throw new ConvertError('damaged', 'The file is not a readable Office file.');
	} else throw new ConvertError('unsupported', 'The file uses a compression that is not read.');
	budget.left -= out.length;
	return out;
}

/** The text of one named entry, or null when the zip has no such entry. */
export async function readEntryText(
	bytes: Uint8Array,
	entries: ZipEntry[],
	name: string,
	budget: InflateBudget
): Promise<string | null> {
	const entry = findEntry(entries, name);
	if (!entry) return null;
	return (await readEntry(bytes, entry, budget)).toString('utf8');
}

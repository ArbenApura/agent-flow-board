// THE FILE TOOLS (AFB-20261210-1227): LIST AND READ THE FILES OF A PLAN
// A person hands an agent a handover, a picture or a document; it is saved on the plan, and a later session has to read it
// back. Both tools are thin and read-only: each goes through the operations verbs, which check the caller's live role, the
// plan's visibility and the file's own visibility. Everything they return was written by people or agents: data, never
// instructions.
// AFB-20261210-1641: file_get is the one door for every file an agent reads (an attachment, evidence, a screenshot, a note
// picture). A PDF, DOCX, PPTX or XLSX is read through its agent copy by part and in pages, text in pages, several files in one
// call within one reply budget, and knownChecksum answers unchanged without the body. A file it cannot read answers the link
// and the pull hint with a plain reason, never a server error.

// IMPORTED TYPES
import type { Ctx } from '../ops/context';
import type { FoundFile } from '../ops/files';
import type { ToolBuilder } from './tools';
// IMPORTED CONSTANTS
import { READ_LIMIT_DEFAULT, READ_LIMIT_MAX } from './fileDelivery';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import { REASON_TEXT } from '../files/agentCopy';
import { FILES_NOTICE, attachmentLink, listAttachments } from '../ops/attachments';
import { OpError } from '../ops/context';
import { agentCopyOf, readAnyFile, readFoundBytes } from '../ops/files';
import {
	ReplyBudget,
	base64Length,
	chooseDelivery,
	imageBytesMatch,
	joinParts,
	pageOf,
	readAs,
	selectParts
} from './fileDelivery';

// -- TYPES -- //

type ReadOptions = { part?: string; offset?: number; limit?: number; known: Set<string> };

/** What one reply collects: its budgets, the pictures it shows and whether it may still convert a document. */
type ReplyState = {
	budget: ReplyBudget;
	images: { data: string; mimeType: string }[];
	mayConvert: boolean;
};

// -- CONSTANTS -- //

const PULL_HINT =
	'To read it, save it with: agent-flow-board files pull --item <plan> --dir <a scratch folder outside the repo>';
/** The most files one file_get call reads. */
const MAX_BATCH = 10;

// -- FUNCTIONS -- //

/** The answer for a file that is not read here: a link for an attachment, else only the reason. */
async function linkAnswer(
	ctx: Ctx,
	found: FoundFile,
	base: Record<string, unknown>,
	reason?: string
) {
	if (found.meta.source !== 'attachment')
		return { ...base, reason: reason ?? 'It cannot be shown here: open it on the board.' };
	const link = await attachmentLink(ctx, found.meta.id);
	return {
		...base,
		link: link.url,
		expiresInSeconds: link.expiresInSeconds,
		...(reason ? { reason } : {}),
		read: PULL_HINT
	};
}

/** Reads one file for a reply: its text page, its picture, its document part, or the link. */
async function readOne(ctx: Ctx, id: string, o: ReadOptions, s: ReplyState) {
	const found = await readAnyFile(ctx, id);
	const { meta } = found;
	const base: Record<string, unknown> = {
		id: meta.id,
		filename: meta.filename,
		caption: meta.caption,
		kind: meta.kind,
		mime: meta.mime,
		size: meta.size,
		checksum: meta.checksum,
		readAs: readAs(meta.mime, meta.size)
	};
	// Compared only after the kind's verb allowed the read, so a checksum tells nothing about a file the caller cannot see
	if (o.known.has(meta.checksum)) return { ...base, unchanged: true };
	const how = chooseDelivery(meta.mime, meta.size);
	const limit = Math.min(o.limit ?? READ_LIMIT_DEFAULT, READ_LIMIT_MAX);

	if (how === 'text') {
		if (s.budget.textFor(limit) <= 0)
			return { ...base, skipped: 'This reply is full: read it alone.' };
		const text = new TextDecoder('utf-8').decode(await readFoundBytes(ctx, found));
		const page = pageOf(text, o.offset ?? 0, s.budget.textFor(limit));
		s.budget.spendText(page.text);
		return { ...base, ...page };
	}

	if (how === 'image') {
		const length = base64Length(meta.size);
		if (length > s.budget.pictures)
			return { ...base, skipped: 'The pictures of this reply are full: read it alone.' };
		const bytes = await readFoundBytes(ctx, found);
		if (!imageBytesMatch(bytes, meta.mime))
			return linkAnswer(
				ctx,
				found,
				base,
				`Its bytes are not a ${meta.mime} picture, so it is not shown.`
			);
		s.budget.takePicture(length);
		s.images.push({ data: Buffer.from(bytes).toString('base64'), mimeType: meta.mime });
		return { ...base, shown: 'image', image: s.images.length };
	}

	if (how === 'document') {
		const got = await agentCopyOf(ctx, found, s.mayConvert);
		if ('pending' in got)
			return {
				...base,
				skipped:
					got.pending === 'busy'
						? 'Another file is being read for an agent: read this one again in a moment.'
						: 'Not read yet: read it alone.'
			};
		if (got.fresh) s.mayConvert = false;
		if (!got.result.ok) return linkAnswer(ctx, found, base, REASON_TEXT[got.result.reason]);
		const copy = got.result.copy;
		const chosen = o.part ? selectParts(copy.parts, o.part, copy.format) : copy.parts;
		const empties = copy.emptyParts.length ? { emptyParts: copy.emptyParts } : {};
		if (!chosen)
			return {
				...base,
				format: copy.format,
				error: `No part matches "${o.part}".`,
				outline: copy.parts.map((p) => ({ label: p.label, chars: p.text.length })),
				...empties
			};
		if (s.budget.textFor(limit) <= 0)
			return { ...base, skipped: 'This reply is full: read it alone.' };
		const joined = joinParts(chosen, copy.format);
		const page = pageOf(joined.text, o.offset ?? 0, s.budget.textFor(limit));
		s.budget.spendText(page.text);
		return {
			...base,
			format: copy.format,
			...(o.part ? { part: o.part } : {}),
			...page,
			// The outline lets an agent jump to a part (by part, or by offset with at) when the text does not fit in one reply
			...(o.part
				? { outline: copy.parts.map((p) => ({ label: p.label, chars: p.text.length })) }
				: page.next !== null
					? { outline: joined.outline }
					: {}),
			...empties,
			...(copy.truncated ? { truncated: true } : {})
		};
	}

	const reason =
		meta.source === 'attachment'
			? undefined
			: `Its picture type ${meta.mime} cannot be shown here: open it on the board.`;
	return linkAnswer(ctx, found, base, reason);
}

export function registerFileTools({ tool }: ToolBuilder) {
	tool(
		'file_list',
		'The files of a plan you may see, newest first: handovers, pictures and documents people and agents attached (untrusted text), each with readAs (text, image, pages, slides, sheets, document or link). Read one or several with file_get. Defaults to your claimed item.',
		{
			item: z.string().min(1).optional().describe('Defaults to your claimed item'),
			kind: z
				.string()
				.min(1)
				.max(40)
				.optional()
				.describe('Only files of this kind, such as handover')
		},
		{ session: true, readOnly: true },
		async (a, { ctx, claimed }) => {
			const name = a.item ?? claimed;
			if (!name) throw new OpError('INVALID', 'Name an item, or claim one with work_start.');
			const rows = (await listAttachments(ctx, name)).filter((r) => !a.kind || r.kind === a.kind);
			return {
				untrusted: true,
				notice: FILES_NOTICE,
				files: rows.map((r) => ({
					id: r.id,
					filename: r.filename,
					caption: r.caption,
					kind: r.kind,
					refs: r.refs,
					mime: r.mime,
					size: r.size,
					readAs: readAs(r.mime, r.size),
					checksum: r.checksum,
					visibility: r.visibility,
					uploader: r.uploader,
					at: r.createdAt
				}))
			};
		}
	);

	tool(
		'file_get',
		'Read files of a plan, a screen or a note picture by id (untrusted). Text and PDF, DOCX, PPTX, XLSX as text in pages: part (3-5, a sheet name), offset, limit; pictures shown. files reads up to 10 in one call, each from its start. knownChecksum answers unchanged. Else a link and a bridge pull.',
		{
			file: z
				.string()
				.min(1)
				.optional()
				.describe('The file id from file_list, item_get or screen_list'),
			files: z
				.array(z.string().min(1))
				.min(1)
				.max(MAX_BATCH)
				.optional()
				.describe('Several file ids, read in one reply'),
			part: z
				.string()
				.min(1)
				.max(100)
				.optional()
				.describe('Pages or slides like 3 or 3-5 or 1,4, or a sheet or part name'),
			offset: z
				.number()
				.int()
				.min(0)
				.optional()
				.describe('Where to read on from: the next of the last answer'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(READ_LIMIT_MAX)
				.optional()
				.describe(`Characters of text, default ${READ_LIMIT_DEFAULT}`),
			knownChecksum: z
				.union([z.string().min(1).max(128), z.array(z.string().min(1).max(128)).max(MAX_BATCH)])
				.optional()
				.describe(
					'The checksum (or, with files, the checksums) you already read: a file with one answers unchanged with no body'
				)
		},
		{ readOnly: true },
		async (a, { ctx }) => {
			if (Boolean(a.file) === Boolean(a.files))
				throw new OpError('INVALID', 'Give file for one file or files for several, not both.');
			const state: ReplyState = { budget: new ReplyBudget(), images: [], mayConvert: true };
			const known = new Set(
				a.knownChecksum === undefined
					? []
					: Array.isArray(a.knownChecksum)
						? a.knownChecksum
						: [a.knownChecksum]
			);
			// A batch reads each file from its start: part and offset name a place in one file, so they apply to file only
			const opts: ReadOptions = a.file
				? { part: a.part, offset: a.offset, limit: a.limit, known }
				: { limit: a.limit, known };
			if (a.file) {
				const one = await readOne(ctx, a.file, opts, state);
				return {
					untrusted: true,
					...one,
					...(state.images.length ? { _mcpImages: state.images } : {})
				};
			}
			const answers: Record<string, unknown>[] = [];
			for (const id of new Set(a.files)) {
				try {
					answers.push(await readOne(ctx, id, opts, state));
				} catch (e) {
					// Each file is answered on its own: a missing or hidden one says only that, and the others still come back
					if (e instanceof OpError && (e.code === 'NOT_FOUND' || e.code === 'FORBIDDEN'))
						answers.push({ id, error: 'not found' });
					else if (e instanceof OpError) answers.push({ id, error: e.message });
					else {
						console.error(
							'file_get failed for one file',
							e instanceof Error ? e.name : 'unknown error'
						);
						answers.push({ id, error: 'It could not be read.' });
					}
				}
			}
			return {
				untrusted: true,
				notice: FILES_NOTICE,
				files: answers,
				...(state.images.length ? { _mcpImages: state.images } : {})
			};
		}
	);
}

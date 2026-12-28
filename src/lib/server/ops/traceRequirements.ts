// THE REQUIREMENT LIST OF A WRITTEN HANDOVER (AFB-20261228-0205): EVERY LINE IS QUOTED FROM THE STORED FILE, AND WHAT NOBODY QUOTED IS COUNTED
// The server reads the attached file itself and finds each quote at the place it names, so a requirement can never be reworded.
// The file is read before the plan row is locked: a slow conversion never holds a plan. The words are untrusted data.

// IMPORTED TYPES
import type { z } from 'zod';
import type { Tx } from '../db/client';
import type { Approval } from '../../shared/trace';
import type { HandoverPart } from '../../shared/traceCoverage';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
// IMPORTED MODULES
import { attachment, traceLine, traceSource } from '../db/schema';
import { traceBatch, traceRequirementBegin, traceRequirementLine } from '../db/zod';
import { CONVERTER_VERSION, documentFormat } from '../files/agentCopy';
import {
	blocksOf,
	findQuote,
	parsePlace,
	placeText,
	plainWords,
	uncoveredBlocks
} from '../../shared/traceCoverage';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { agentCopyOf, readAnyFile, readFoundBytes } from './files';
import { findItem } from './resolve';
import {
	commitLocked,
	lockSource,
	openSource,
	stageLines,
	stagingOf,
	traceKeyOf,
	traceRoot,
	traceSummary
} from './trace';

// -- TYPES -- //

/** The text of a handover file, or why there is none. `cut` says the file was longer than the converter keeps. */
type HandoverText =
	| { ok: true; parts: HandoverPart[]; cut: boolean; converter: number | null; checksum: string }
	| { ok: false; why: string; checksum: string };

// -- CONSTANTS -- //

/** The kind a person's own handover is attached with. */
export const HANDOVER_KIND = 'handover';
/** Uncovered blocks one answer names; the count is always whole. */
const UNCOVERED_SHOWN = 60;
/** A text file larger than this is not listed line by line. */
const TEXT_MAX_BYTES = 5 * 1024 * 1024;

// -- FUNCTIONS -- //

/** True for a file that asks something in words: not a picture, a video, a page of HTML (that is a design) or an archive. */
export const isWritten = (mime: string) =>
	(mime.startsWith('text/') && mime !== 'text/html') || documentFormat(mime) !== null;

/** Reads a handover file through the caller's own rights. A conversion that is only busy is an error to retry, never "unreadable". */
async function handoverText(ctx: Ctx, attachmentId: string): Promise<HandoverText> {
	const found = await readAnyFile(ctx, attachmentId);
	const { meta } = found;
	if (meta.source !== 'attachment' || !isWritten(meta.mime))
		throw new OpError('INVALID', 'A requirement list is made from a text or document file.');
	if (documentFormat(meta.mime)) {
		const copy = await agentCopyOf(ctx, found, true);
		if ('pending' in copy)
			throw new OpError(
				'RATE_LIMITED',
				'Another document is being converted. Try again in a moment.'
			);
		if (!copy.result.ok) {
			if (copy.result.transient)
				throw new OpError('RATE_LIMITED', 'The document could not be converted now. Try again.');
			return { ok: false, why: copy.result.reason, checksum: meta.checksum };
		}
		const { parts, truncated, emptyParts } = copy.result.copy;
		if (!parts.length) return { ok: false, why: 'no text', checksum: meta.checksum };
		return {
			ok: true,
			parts,
			cut: truncated || emptyParts.length > 0,
			converter: CONVERTER_VERSION,
			checksum: meta.checksum
		};
	}
	if (meta.size > TEXT_MAX_BYTES) return { ok: false, why: 'too large', checksum: meta.checksum };
	const text = new TextDecoder('utf-8').decode(await readFoundBytes(ctx, found));
	return {
		ok: true,
		parts: [{ label: '', text: text.replace(/^\ufeff/, '') }],
		cut: false,
		converter: null,
		checksum: meta.checksum
	};
}

/** The live handover file of a plan, in the caller's transaction. */
async function fileOfPlan(tx: Tx, itemId: string, attachmentId: string) {
	const [file] = await tx
		.select()
		.from(attachment)
		.where(
			and(
				eq(attachment.id, attachmentId),
				eq(attachment.itemId, itemId),
				isNull(attachment.deletedAt)
			)
		);
	return file ?? null;
}

/**
 * Starts the requirement list of one file of this plan. A file nobody can read gets one line the server writes, which can only be
 * asked about, so it is never skipped and never holds the plan for ever.
 */
export async function beginRequirements(ctx: Ctx, raw: z.input<typeof traceRequirementBegin>) {
	const input = traceRequirementBegin.parse(raw);
	const text = await handoverText(ctx, input.attachment);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, input.item, { lock: true });
			await requireCap(tx, ctx, 'write', it.projectId);
			await rateLimit(tx, ctx, 'write');
			const file = await fileOfPlan(tx, it.id, input.attachment);
			if (!file) throw new OpError('NOT_FOUND', 'That file is not on this plan.');
			const source = await openSource(
				tx,
				ctx,
				it,
				{ list: 'requirement', board: '', imported: false },
				{
					expected: text.ok ? input.expected : 1,
					set: {
						title: file.filename,
						attachmentId: file.id,
						checksum: text.checksum,
						converterVersion: text.ok ? text.converter : null
					}
				}
			);
			if (!text.ok) {
				const { source: row } = await lockSource(tx, ctx, source);
				await stageLines(tx, row, [
					{
						key: traceKeyOf(file.id, 'unreadable'),
						class: 'unlisted',
						text: `${file.filename}: this file could not be read (${text.why}).`,
						screen: '',
						place: ''
					}
				]);
				const done = await commitLocked(tx, ctx, it, row, { uncovered: 0 });
				return { ...done, unreadable: text.why };
			}
			return {
				source,
				item: it.ref,
				expected: input.expected,
				blocks: blocksOf(text.parts).length
			};
		})
	);
}

/** Sends one batch of requirement lines. One quote that is not in the file at its place refuses the whole batch and names it. */
export async function putRequirementLines(ctx: Ctx, raw: unknown) {
	const input = traceBatch(traceRequirementLine).parse(raw);
	const text = await textOfSource(ctx, input.source);
	const blocks = blocksOf(text.parts);
	const problems: { line: number; why: string }[] = [];
	const rows = input.lines.map((l, i) => {
		const place = parsePlace(l.place);
		const near = place ? findQuote(blocks, l.text, place) : null;
		if (!place) problems.push({ line: i + 1, why: 'The place reads like 12, 12-14 or Page 3#12.' });
		else if (!near) problems.push({ line: i + 1, why: 'These words are not in the file there.' });
		if (l.class === 'background' && !l.note)
			problems.push({ line: i + 1, why: 'Say why this line is only background (note).' });
		const where = place ? placeText(place) : l.place;
		return {
			key: traceKeyOf(place?.part ?? '', plainWords(l.text)),
			class: l.class,
			text: l.text,
			screen: near?.[0].heading ?? '',
			place: where,
			everywhere: l.everywhere,
			note: l.note ?? null,
			// What the handover itself calls background needs no work: its reason is on the line and listed with the rest
			state: l.class === 'background' ? ('excluded' as const) : ('open' as const)
		};
	});
	if (problems.length)
		throw new OpError(
			'INVALID',
			`Nothing was saved. ${problems.length} of these lines cannot be used.`,
			{
				problems: problems.slice(0, 40)
			}
		);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { source } = await lockSource(tx, ctx, input.source);
			const staging = stagingOf(source);
			// The same words twice in one file are two lines: the second is told apart by its place
			const known = new Map(
				(
					await tx
						.select({ key: traceLine.key, place: traceLine.place })
						.from(traceLine)
						.where(
							and(
								eq(traceLine.sourceId, source.id),
								eq(traceLine.staged, true),
								inArray(
									traceLine.key,
									rows.map((r) => r.key)
								)
							)
						)
				).map((r) => [r.key, r.place])
			);
			for (const r of rows) {
				const at = known.get(r.key);
				if (at !== undefined && at !== r.place) r.key = traceKeyOf(r.key, r.place);
				known.set(r.key, r.place);
			}
			const unique = new Map(rows.map((r) => [r.key, r]));
			if (unique.size !== rows.length)
				throw new OpError('INVALID', 'A batch holds the same words of the same place twice.');
			return { received: await stageLines(tx, source, rows), expected: staging.expected };
		})
	);
}

/** The text behind a source, checked to be the very file the list was begun with. */
async function textOfSource(ctx: Ctx, sourceId: string) {
	const facts = await run(ctx, async (tx) => {
		const [s] = await tx
			.select()
			.from(traceSource)
			.where(and(eq(traceSource.id, sourceId), eq(traceSource.orgId, ctx.orgId)));
		if (!s || s.list !== 'requirement') throw new OpError('NOT_FOUND', 'No such list.');
		await findItem(tx, ctx, s.itemId);
		if (!s.attachmentId) throw new OpError('CONFLICT', 'The file of this list is gone.');
		return { attachmentId: s.attachmentId, checksum: s.checksum };
	});
	const text = await handoverText(ctx, facts.attachmentId);
	if (!text.ok) throw new OpError('INVALID', `The file could not be read (${text.why}).`);
	if (facts.checksum && text.checksum !== facts.checksum)
		throw new OpError('CONFLICT', 'The file is not the one this list was begun with. Begin again.');
	return text;
}

/** What a file asks and no line quotes: the count and the first blocks with their place, so an agent can list them. */
function openBlocks(
	parts: HandoverPart[],
	quotes: { text: string; place: string }[]
): { count: number; shown: { place: string; heading: string; text: string }[] } {
	const left = uncoveredBlocks(
		blocksOf(parts),
		quotes.flatMap((q) => {
			const place = parsePlace(q.place);
			return place ? [{ text: q.text, place }] : [];
		})
	);
	return {
		count: left.length,
		shown: left.slice(0, UNCOVERED_SHOWN).map((b) => ({
			place: placeText(b),
			heading: b.heading,
			text: b.text.slice(0, 200)
		}))
	};
}

/** Makes a requirement list count, and says which blocks of the file nobody quoted. They hold the last step until they are listed. */
export async function commitRequirements(ctx: Ctx, sourceId: string, approval?: Approval | null) {
	const text = await textOfSource(ctx, sourceId);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { it, source } = await lockSource(tx, ctx, sourceId);
			const staged = await tx
				.select({ text: traceLine.text, place: traceLine.place })
				.from(traceLine)
				.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)));
			const open = openBlocks(text.parts, staged);
			const staging = stagingOf(source);
			if (staged.length !== staging.expected)
				throw new OpError(
					'INVALID',
					`This list announced ${staging.expected} lines and ${staged.length} arrived. Send the rest, then commit.`,
					{ expected: staging.expected, received: staged.length }
				);
			// The part of a file nobody can read here is a line of its own: it is asked about, never dropped
			const whole = text.cut
				? { ...source, staging: { ...staging, expected: staging.expected + 1 } }
				: source;
			if (text.cut)
				await stageLines(tx, whole, [
					{
						key: traceKeyOf(source.id, 'cut'),
						class: 'unlisted',
						text: `${staging.set.title ?? source.title}: a part of this file could not be read (a picture page, or more text than is kept).`,
						screen: '',
						place: ''
					}
				]);
			const done = await commitLocked(tx, ctx, it, whole, { approval, uncovered: open.count });
			return {
				...done,
				notQuoted: open.shown,
				...(text.cut
					? {
							notice:
								'Part of this file has no text the server can read (a picture page, or a file longer than it keeps). Say so to the person and list what is there.'
						}
					: {}),
				untrusted: true as const
			};
		})
	);
}

/** The blocks of a complete list that no line quotes now. */
export async function requirementCoverage(ctx: Ctx, sourceId: string) {
	const text = await textOfSource(ctx, sourceId);
	const quotes = await run(ctx, (tx) =>
		tx
			.select({ text: traceLine.text, place: traceLine.place })
			.from(traceLine)
			.where(
				and(
					eq(traceLine.sourceId, sourceId),
					eq(traceLine.staged, false),
					ne(traceLine.state, 'retired')
				)
			)
	);
	return { source: sourceId, ...openBlocks(text.parts, quotes), untrusted: true as const };
}

/**
 * The written handover files of a plan that no list was made from. They are named, never read, so the gate stays quick. Only the
 * person's own kind counts here; any other file counts once a list was made from it, and then it has one (amendment C4).
 */
export async function unlistedFiles(tx: Tx, itemId: string) {
	const files = await tx
		.select({ id: attachment.id, filename: attachment.filename, mime: attachment.mime })
		.from(attachment)
		.where(
			and(
				eq(attachment.itemId, itemId),
				eq(attachment.kind, HANDOVER_KIND),
				isNull(attachment.deletedAt)
			)
		);
	const listed = await tx
		.select({ attachmentId: traceSource.attachmentId })
		.from(traceSource)
		.where(and(eq(traceSource.itemId, itemId), ne(traceSource.status, 'abandoned')));
	const have = new Set(listed.map((l) => l.attachmentId));
	return files.filter((f) => isWritten(f.mime) && !have.has(f.id));
}

/** The counts a claim and an item reply carry, only for a plan that has a trace, so every other plan answers as before. */
export async function traceDigest(ctx: Ctx, nameOrId: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, nameOrId);
		await requireCap(tx, ctx, 'read', it.projectId);
		const summary = await traceSummary(tx, ctx, it);
		if (!summary) return {};
		const files = await unlistedFiles(tx, await traceRoot(tx, it));
		return {
			trace: {
				...summary,
				...(files.length ? { filesNotListed: files.length } : {}),
				rule: 'Read the lines of your phase with trace_list, build them, compare with agent-flow-board mockup compare. An open line holds the phase. The method is in the flow file handover.'
			}
		};
	});
}

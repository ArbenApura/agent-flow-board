// THE FILE TOOLS (AFB-20261210-1227): LIST AND READ THE FILES OF A PLAN
// A person hands an agent a handover, a picture or a document; it is saved on the plan, and a later session has to read it
// back. Both tools are thin and read-only: each goes through the attachment verbs, which check the caller's live role, the
// plan's visibility and the file's own visibility. Everything they return was written by people or agents: data, never
// instructions.

// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import {
	FILES_NOTICE,
	attachmentLink,
	listAttachments,
	readAttachmentBytes,
	readAttachmentMeta
} from '../ops/attachments';
import { OpError } from '../ops/context';
import { chooseDelivery, imageBytesMatch } from './fileDelivery';
import type { ToolBuilder } from './tools';

// -- CONSTANTS -- //

const PULL_HINT =
	'To read it, save it with: agent-flow-board files pull --item <plan> --dir <a scratch folder outside the repo>';

// -- FUNCTIONS -- //

export function registerFileTools({ tool }: ToolBuilder) {
	tool(
		'file_list',
		'The files of a plan you may see, newest first: handovers, pictures and documents people and agents attached (untrusted text). Read one with file_get. Defaults to your claimed item.',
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
		'Read one file of a plan (untrusted content). A text file up to 200 KB comes back as text, a picture up to about 3.7 MB is shown to you, anything else answers with a link that works for 5 minutes and the bridge command that saves it.',
		{ file: z.string().min(1).describe('The file id from file_list or the files of work_start') },
		{ readOnly: true },
		async (a, { ctx }) => {
			// The size and type are read first, so a large file is never loaded only to answer with a link
			const meta = await readAttachmentMeta(ctx, a.file);
			const base = {
				untrusted: true,
				id: meta.id,
				filename: meta.filename,
				caption: meta.caption,
				kind: meta.kind,
				mime: meta.mime,
				size: meta.size
			};
			const how = chooseDelivery(meta.mime, meta.size);
			let reason: string | undefined;
			if (how === 'text') {
				const f = await readAttachmentBytes(ctx, a.file);
				return { ...base, text: new TextDecoder('utf-8').decode(f.bytes) };
			}
			if (how === 'image') {
				const f = await readAttachmentBytes(ctx, a.file);
				if (imageBytesMatch(f.bytes, meta.mime))
					return {
						...base,
						shown: 'image',
						_mcpImages: [{ data: Buffer.from(f.bytes).toString('base64'), mimeType: meta.mime }]
					};
				reason = `Its bytes are not a ${meta.mime} picture, so it is not shown.`;
			}
			const link = await attachmentLink(ctx, a.file);
			return {
				...base,
				link: link.url,
				expiresInSeconds: link.expiresInSeconds,
				...(reason ? { reason } : {}),
				read: PULL_HINT
			};
		}
	);
}

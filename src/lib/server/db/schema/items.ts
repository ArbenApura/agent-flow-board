// ITEM TABLES: ITEMS, ALIASES, PHASES, STEPS, CHECKS, DECISIONS, SECTIONS, TASKS, COMMENTS, ATTACHMENTS (SPEC 5)

// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	index,
	integer,
	jsonb,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid
} from 'drizzle-orm/pg-core';
// IMPORTED CONSTANTS
import { EVIDENCE_MARK_KINDS } from '../../../shared/evidence';
import { REACTIONS } from '../../../shared/reactions';
// IMPORTED MODULES
import { orgId, projectId, user } from './core';
import {
	STATUSES,
	STEP_STATES,
	VISIBILITIES,
	id,
	oneOf,
	stamps,
	tenantTable,
	tsvector,
	version
} from './helpers';

// -- TYPES -- //

export type ItemHealth = {
	flags: string[];
	drift: string[];
};
export type StepEvidence = {
	commit?: string;
	note?: string;
};

// -- ITEM -- //

export const item = tenantTable(
	'item',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		/** Per project number, from the locked project_counter row. */
		number: integer('number').notNull(),
		/** The readable reference, for example HAPR-20261017-0950 (the project key and the minute it was made, in UTC); older items may still carry HAPR-142. Unique inside the org. */
		ref: text('ref').notNull(),
		title: text('title').notNull(),
		/** 1 to 3 words, UPPERCASE with underscores, at most 30 characters (SPEC 5). */
		tabName: text('tab_name'),
		stream: text('stream').notNull().default('features'),
		scope: text('scope').notNull().default('core'),
		status: text('status', { enum: STATUSES }).notNull().default('PLANNED'),
		visibility: text('visibility', { enum: VISIBILITIES }).notNull().default('public'),
		branchNote: text('branch_note'),
		assigneeId: text('assignee_id').references(() => user.id, { onDelete: 'set null' }),
		reviewerId: text('reviewer_id').references(() => user.id, { onDelete: 'set null' }),
		/** The master plan this plan is a child of, or null. One level only (a master has no parent) and the same project; the ops layer keeps both rules under the master's row lock. */
		parentId: uuid('parent_id').references((): AnyPgColumn => item.id, { onDelete: 'set null' }),
		/** This plan's number among the children of its master (1, 2, 3 and so on), null while it has no master. A number is kept while the child is trashed and given up when the plan is unlinked. */
		childNo: integer('child_no'),
		// Write-time calculated values (ADR-016)
		percent: integer('percent').notNull().default(0),
		doneSteps: integer('done_steps').notNull().default(0),
		totalSteps: integer('total_steps').notNull().default(0),
		health: jsonb('health')
			.$type<ItemHealth>()
			.notNull()
			.default(sql`'{"flags":[],"drift":[]}'::jsonb`),
		/** An imported item may keep a frozen percent instead of a calculated one (L18). */
		legacyPercent: integer('legacy_percent'),
		lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		deletedBy: text('deleted_by'),
		createdBy: text('created_by'),
		searchVector: tsvector('search_vector').generatedAlwaysAs(
			sql`to_tsvector('simple', coalesce(ref, '') || ' ' || coalesce(title, '') || ' ' || coalesce(tab_name, ''))`
		),
		...stamps(),
		version: version()
	},
	(t) => [
		unique('item_project_number_uq').on(t.projectId, t.number),
		unique('item_org_ref_uq').on(t.orgId, t.ref),
		index('item_project_status_idx').on(t.projectId, t.status),
		index('item_project_activity_idx').on(t.projectId, t.lastActivityAt),
		index('item_search_idx').using('gin', t.searchVector),
		// The children of a master, in order. A child number is unique under its master (rows with no master hold null and never clash)
		index('item_parent_idx').on(t.projectId, t.parentId),
		uniqueIndex('item_parent_child_no_uq').on(t.parentId, t.childNo),
		check('item_parent_self_chk', sql`${t.parentId} is distinct from ${t.id}`),
		// Items are found by upper(ref), which the plain unique index on ref cannot serve
		index('item_org_upper_ref_idx').on(t.orgId, sql`upper(${t.ref})`),
		oneOf('item_status_chk', t.status, STATUSES),
		oneOf('item_visibility_chk', t.visibility, VISIBILITIES)
	]
);

/** Old IDs that resolve to an item, only inside the caller's org (L15). */
export const itemAlias = tenantTable(
	'item_alias',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		alias: text('alias').notNull(),
		...stamps()
	},
	(t) => [
		unique('item_alias_org_alias_uq').on(t.orgId, t.alias),
		// Aliases are found by upper(alias), which the plain unique index cannot serve
		index('item_alias_org_upper_alias_idx').on(t.orgId, sql`upper(${t.alias})`),
		index('item_alias_item_idx').on(t.itemId)
	]
);

// -- PHASES AND STEPS -- //

export const phase = tenantTable(
	'phase',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		title: text('title').notNull(),
		position: integer('position').notNull(),
		...stamps(),
		version: version()
	},
	(t) => [
		unique('phase_item_key_uq').on(t.itemId, t.key),
		index('phase_item_idx').on(t.itemId, t.position)
	]
);

export const step = tenantTable(
	'step',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		phaseId: uuid('phase_id')
			.notNull()
			.references(() => phase.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		text: text('text').notNull(),
		state: text('state', { enum: STEP_STATES }).notNull().default('open'),
		/** Files this step touches, kept as a note for related plans. */
		files: jsonb('files')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		evidence: jsonb('evidence').$type<StepEvidence>(),
		reason: text('reason'),
		position: integer('position').notNull(),
		doneAt: timestamp('done_at', { withTimezone: true }),
		doneBy: text('done_by'),
		...stamps(),
		version: version()
	},
	(t) => [
		unique('step_item_key_uq').on(t.itemId, t.key),
		index('step_item_idx').on(t.itemId, t.position),
		index('step_phase_idx').on(t.phaseId),
		oneOf('step_state_chk', t.state, STEP_STATES)
	]
);

// -- DECISIONS AND SECTIONS -- //

export const decision = tenantTable(
	'decision',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		/** An ADR (adr) or a question settled without asking (settled), shown as the "Settled without asking" list. */
		kind: text('kind', { enum: ['adr', 'settled'] as const })
			.notNull()
			.default('adr'),
		number: integer('number').notNull(),
		title: text('title').notNull(),
		context: text('context').notNull().default(''),
		decision: text('decision').notNull().default(''),
		alternatives: text('alternatives').notNull().default(''),
		consequences: text('consequences').notNull().default(''),
		/** For a settled row, the answer and its source. */
		answer: text('answer'),
		source: text('source'),
		position: integer('position').notNull().default(0),
		searchVector: tsvector('search_vector').generatedAlwaysAs(
			sql`to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(decision, '') || ' ' || coalesce(context, '') || ' ' || coalesce(answer, ''))`
		),
		...stamps(),
		version: version()
	},
	(t) => [
		index('decision_search_idx').using('gin', t.searchVector),
		unique('decision_item_kind_number_uq').on(t.itemId, t.kind, t.number),
		oneOf('decision_kind_chk', t.kind, ['adr', 'settled'])
	]
);

export const section = tenantTable(
	'section',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		/** spec, validation, references, as-built, resume-here, blockers or a custom document such as findings. */
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		body: text('body').notNull().default(''),
		position: integer('position').notNull().default(0),
		searchVector: tsvector('search_vector').generatedAlwaysAs(
			sql`to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))`
		),
		...stamps(),
		version: version()
	},
	(t) => [
		unique('section_item_slug_uq').on(t.itemId, t.slug),
		index('section_search_idx').using('gin', t.searchVector)
	]
);

// -- TASKS AND COMMENTS -- //

export const task = tenantTable(
	'task',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		number: integer('number').notNull(),
		title: text('title').notNull(),
		status: text('status').notNull().default('TODO'),
		/** Longer text of a task: what it asks, its links and its notes, as Markdown. Imported tasks carry it. */
		body: text('body').notNull().default(''),
		/** The heading a task is listed under, and its priority, when the source board had them. */
		groupName: text('group_name'),
		priority: text('priority'),
		assigneeId: text('assignee_id').references(() => user.id, { onDelete: 'set null' }),
		linkedItemIds: uuid('linked_item_ids')
			.array()
			.notNull()
			.default(sql`'{}'::uuid[]`),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		searchVector: tsvector('search_vector').generatedAlwaysAs(
			sql`to_tsvector('simple', coalesce(title, ''))`
		),
		...stamps(),
		version: version()
	},
	(t) => [
		index('task_search_idx').using('gin', t.searchVector),
		unique('task_project_number_uq').on(t.projectId, t.number),
		oneOf('task_status_chk', t.status, ['TODO', 'IN PROGRESS', 'DONE', 'DROPPED', 'FUTURE'])
	]
);

export const comment = tenantTable(
	'comment',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id').references(() => item.id, { onDelete: 'cascade' }),
		stepId: uuid('step_id').references(() => step.id, { onDelete: 'cascade' }),
		taskId: uuid('task_id').references(() => task.id, { onDelete: 'cascade' }),
		authorId: text('author_id'),
		body: text('body').notNull(),
		/** Guest written content reaches agents marked as untrusted (L3). */
		untrusted: boolean('untrusted').notNull().default(false),
		/** Set when the author last changed the body; null for a comment never edited. */
		editedAt: timestamp('edited_at', { withTimezone: true }),
		/** A deleted comment is kept for the history but never listed again. */
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		...stamps(),
		version: version()
	},
	(t) => [index('comment_item_idx').on(t.itemId, t.createdAt)]
);

/** One person's reaction on one comment, from the fixed set in REACTIONS. */
export const commentReaction = tenantTable(
	'comment_reaction',
	'project',
	{
		id: id(),
		/** Copied from the comment row inside the insert, never taken from the caller. */
		orgId: orgId(),
		projectId: projectId(),
		commentId: uuid('comment_id')
			.notNull()
			.references(() => comment.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		emoji: text('emoji').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		// Also the index of the read path: the reactions of one comment
		uniqueIndex('comment_reaction_uq').on(t.commentId, t.userId, t.emoji),
		oneOf('comment_reaction_emoji_chk', t.emoji, REACTIONS)
	]
);

// -- ATTACHMENTS -- //

export const attachment = tenantTable(
	'attachment',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		itemId: uuid('item_id').references(() => item.id, { onDelete: 'cascade' }),
		visibility: text('visibility', { enum: VISIBILITIES }).notNull().default('private'),
		caption: text('caption').notNull(),
		kind: text('kind').notNull(),
		refs: jsonb('refs')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		filename: text('filename').notNull(),
		mime: text('mime').notNull(),
		size: bigint('size', { mode: 'number' }).notNull(),
		checksum: text('checksum').notNull(),
		storageKey: text('storage_key').notNull(),
		/** Who uploaded the file. Null on files from before it was recorded and after the uploader's account is erased. */
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		/** The picture's size in pixels, read from its bytes. Set for evidence pictures (AFB-20261210-1221-b), null on other files. */
		pixelWidth: integer('pixel_width'),
		pixelHeight: integer('pixel_height'),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		...stamps()
	},
	(t) => [
		index('attachment_item_idx').on(t.itemId),
		uniqueIndex('attachment_storage_key_uq').on(t.storageKey),
		oneOf('attachment_visibility_chk', t.visibility, VISIBILITIES)
	]
);

// -- ATTACHMENT MARKS -- //

/**
 * One numbered marker on one evidence picture (AFB-20261210-1221-b): a box around a bug, a note or something checked. The board
 * draws it over the picture and never burns it in. The box is in pixels of the stored picture. A marker goes with its picture row
 * (cascade); a soft-deleted picture keeps its markers so a restore brings them back.
 */
export const attachmentMark = tenantTable(
	'attachment_mark',
	'project',
	{
		id: id(),
		/** Copied from the parent attachment row inside the insert, never taken from the caller. */
		orgId: orgId(),
		projectId: projectId(),
		attachmentId: uuid('attachment_id')
			.notNull()
			.references(() => attachment.id, { onDelete: 'cascade' }),
		/** The number shown on the picture and in the list, from 1. */
		n: integer('n').notNull(),
		kind: text('kind', { enum: EVIDENCE_MARK_KINDS }).notNull(),
		x: integer('x').notNull(),
		y: integer('y').notNull(),
		w: integer('w').notNull(),
		h: integer('h').notNull(),
		/** Written by the agent, so it is untrusted text and rendered plain. */
		text: text('text').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		// Also the index of the read path: the markers of one picture, in order
		uniqueIndex('attachment_mark_n_uq').on(t.attachmentId, t.n),
		oneOf('attachment_mark_kind_chk', t.kind, EVIDENCE_MARK_KINDS),
		check('attachment_mark_n_chk', sql`${t.n} between 1 and 40`),
		check(
			'attachment_mark_box_chk',
			sql`${t.x} >= 0 and ${t.y} >= 0 and ${t.w} > 0 and ${t.h} > 0`
		),
		check('attachment_mark_text_chk', sql`char_length(${t.text}) between 1 and 200`)
	]
);

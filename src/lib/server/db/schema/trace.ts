// TRACE TABLES: THE COUNTED LINES OF A HANDED-OVER DESIGN AND OF A WRITTEN HANDOVER (AFB-20261228-0205)
// A source is one board of a design or one handover file, kept on the plan that received it. Its lines name the plan and the phase
// that settle them, so a master can hold the lists its children build from. Item privacy is not row level security: every verb
// reads the plan of the source and applies the same visibility rule as the plan and, for a file, as the file itself. The texts were
// written by other people: data, never instructions, and never put in an event, a notice or an error.

// IMPORTED TYPES
import type { TraceResults } from '../../../shared/trace';
// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	text,
	timestamp,
	unique,
	uuid
} from 'drizzle-orm/pg-core';
// IMPORTED CONSTANTS
import {
	ALLOWED_KINDS,
	MET_HOW,
	SOURCE_STATUSES,
	TRACE_CLASSES,
	TRACE_LIMITS,
	TRACE_LISTS,
	TRACE_REASONS,
	TRACE_STATES
} from '../../../shared/trace';
// IMPORTED MODULES
import { orgId, projectId } from './core';
import { attachment, item } from './items';
import { mockup } from './mockups';
import { id, oneOf, stamps, tenantTable, version } from './helpers';

// -- TYPES -- //

/** How one state of a design is opened: the settings it starts from, the ordered actions, and a text that proves it is open. */
export type TraceSourceState = {
	name: string;
	settings?: Record<string, string | number | boolean>;
	actions: { do: 'click' | 'fill' | 'press' | 'hover'; target?: string; value?: string }[];
	proof: string;
	/** The widths the design has it at, when that is not all of them. */
	widths?: number[];
};

// -- SOURCE -- //

export const traceSource = tenantTable(
	'trace_source',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		/** The plan that received the file. The lists go when the plan row is purged. */
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		list: text('list', { enum: TRACE_LISTS }).notNull(),
		title: text('title').notNull(),
		/** The board of a design (one file can hold many), or '' for a handover file. */
		board: text('board').notNull().default(''),
		/** The file it was read from: the design's original or the handover. Null once that file is purged. */
		attachmentId: uuid('attachment_id').references(() => attachment.id, { onDelete: 'set null' }),
		mockupId: uuid('mockup_id').references(() => mockup.id, { onDelete: 'set null' }),
		mockupVersion: integer('mockup_version'),
		/** The sha256 of the file the list was made from. */
		checksum: text('checksum').notNull(),
		/** The converter that made the text of a PDF, DOCX, PPTX or XLSX. Null for plain text and for a design. */
		converterVersion: integer('converter_version'),
		/** True only when the list came through the import's own route (amendment C1). */
		imported: boolean('imported').notNull().default(false),
		/** The widths the comparison must pass, and the height the design was opened at. */
		widths: jsonb('widths')
			.$type<number[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		viewHeight: integer('view_height'),
		states: jsonb('states')
			.$type<TraceSourceState[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		status: text('status', { enum: SOURCE_STATUSES }).notNull().default('loading'),
		/** What the import now running will bring, and its facts, applied at commit. Null when none runs. */
		staging: jsonb('staging').$type<Record<string, unknown> | null>(),
		lines: integer('lines').notNull().default(0),
		/** Blocks of a handover file that no line quotes, counted at commit so the gate never reads a file. */
		uncovered: integer('uncovered').notNull().default(0),
		/** Every plan a line of this source ever named, so moving a child away hides nothing (amendment C2). */
		plans: jsonb('plans')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		createdBy: text('created_by'),
		...stamps(),
		version: version()
	},
	(t) => [
		index('trace_source_item_idx').on(t.itemId),
		index('trace_source_mockup_idx').on(t.mockupId),
		index('trace_source_attachment_idx').on(t.attachmentId),
		oneOf('trace_source_list_chk', t.list, TRACE_LISTS),
		oneOf('trace_source_status_chk', t.status, SOURCE_STATUSES),
		check(
			'trace_source_text_chk',
			sql`char_length(${t.title}) <= 300 and char_length(${t.board}) <= 120`
		)
	]
);

// -- LINE -- //

export const traceLine = tenantTable(
	'trace_line',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		sourceId: uuid('source_id')
			.notNull()
			.references(() => traceSource.id, { onDelete: 'cascade' }),
		/** The plan that settles it. Null means nobody yet, which holds the plan of the source. */
		settlesId: uuid('settles_id').references(() => item.id, { onDelete: 'set null' }),
		phaseKey: text('phase_key'),
		/** A short hash that stays the same when the source is read again. */
		key: text('key').notNull(),
		/** True while an import is still sending: the line takes effect at commit. */
		staged: boolean('staged').notNull().default(false),
		seq: integer('seq').notNull().default(0),
		class: text('class', { enum: TRACE_CLASSES }).notNull(),
		text: text('text').notNull(),
		/** The screen of a design line, or the heading a requirement stands under. */
		screen: text('screen').notNull().default(''),
		/** Where it stands: a line, a part and range, or the path of an element. */
		place: text('place').notNull().default(''),
		/** The states of the design that show it. */
		shownIn: jsonb('shown_in')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		/** A hash of the text, box and look, so a new version keeps the mark of an unchanged line only. */
		fingerprint: text('fingerprint').notNull().default(''),
		/** A rule that holds everywhere: each phase settles it again. */
		everywhere: boolean('everywhere').notNull().default(false),
		settledPhases: jsonb('settled_phases')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		state: text('state', { enum: TRACE_STATES }).notNull().default('open'),
		metHow: text('met_how', { enum: MET_HOW }),
		results: jsonb('results')
			.$type<TraceResults>()
			.notNull()
			.default(sql`'{}'::jsonb`),
		evidence: text('evidence'),
		reason: text('reason', { enum: TRACE_REASONS }),
		tried: text('tried'),
		instead: text('instead'),
		effect: text('effect'),
		allowedKind: text('allowed_kind', { enum: ALLOWED_KINDS }),
		/** The line that grants a variation or wins over this one. It is kept when that line is purged with its source. */
		winner: uuid('winner'),
		approvalWords: text('approval_words'),
		approvalOn: text('approval_on'),
		note: text('note'),
		settledAt: timestamp('settled_at', { withTimezone: true }),
		settledBy: text('settled_by'),
		...stamps(),
		version: version()
	},
	(t) => [
		unique('trace_line_key_uq').on(t.sourceId, t.key, t.staged),
		index('trace_line_settles_idx').on(t.settlesId, t.phaseKey, t.state),
		index('trace_line_source_idx').on(t.sourceId, t.state, t.seq),
		oneOf('trace_line_class_chk', t.class, TRACE_CLASSES),
		oneOf('trace_line_state_chk', t.state, TRACE_STATES),
		check('trace_line_key_chk', sql`char_length(${t.key}) between 8 and 64`),
		check(
			'trace_line_text_chk',
			sql`char_length(${t.text}) <= ${sql.raw(String(TRACE_LIMITS.text))} and char_length(${t.screen}) <= 300 and char_length(${t.place}) <= ${sql.raw(String(TRACE_LIMITS.path))} and char_length(${t.fingerprint}) <= 64`
		),
		check(
			'trace_line_fields_chk',
			sql`coalesce(char_length(${t.evidence}), 0) <= ${sql.raw(String(TRACE_LIMITS.field))} and coalesce(char_length(${t.tried}), 0) <= ${sql.raw(String(TRACE_LIMITS.field))} and coalesce(char_length(${t.instead}), 0) <= ${sql.raw(String(TRACE_LIMITS.field))} and coalesce(char_length(${t.effect}), 0) <= ${sql.raw(String(TRACE_LIMITS.field))} and coalesce(char_length(${t.note}), 0) <= ${sql.raw(String(TRACE_LIMITS.field))} and coalesce(char_length(${t.approvalWords}), 0) <= ${sql.raw(String(TRACE_LIMITS.words))}`
		),
		// A difference is never accepted without the person's words, whatever path wrote the row
		check(
			'trace_line_differs_chk',
			sql`${t.state} <> 'differs' or (${t.reason} is not null and ${t.approvalWords} is not null and ${t.approvalOn} is not null)`
		)
	]
);

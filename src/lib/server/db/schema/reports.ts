// REPORT TABLE: THE ONE PDF REPORT OF A PLAN (AFB-20261128-1144)
// A report is one general-audience PDF of a plan's result, with one picture of each page. A plan has at most one: a new build
// replaces it. Item privacy is not row level security: every verb reads the parent plan and applies the same visibility rule as
// the plan itself, as the screens do.

// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	integer,
	jsonb,
	text,
	timestamp,
	uniqueIndex,
	uuid
} from 'drizzle-orm/pg-core';
// IMPORTED MODULES
import { orgId, projectId } from './core';
import { item } from './items';
import { id, tenantTable } from './helpers';

// -- CONSTANTS -- //

/** Every report file lives under this prefix, so the general file route can refuse it. */
export const REPORT_KEY_PREFIX = 'reports';
/** A report never has more pages than this. */
export const MAX_REPORT_PAGES = 20;

// -- REPORT -- //

export const report = tenantTable(
	'report',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		/** The plan it belongs to, one report for each plan. The row goes when the plan row is purged. */
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		/** Written by the agent, so it is untrusted text. */
		title: text('title').notNull(),
		/** What the report was built from, kept so it can be read again. Agent-written, untrusted. */
		spec: jsonb('spec').$type<unknown>().notNull(),
		storageKey: text('storage_key').notNull(),
		/** One stored picture for each page, in reading order. */
		pageKeys: jsonb('page_keys')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		pages: integer('pages').notNull(),
		size: bigint('size', { mode: 'number' }).notNull(),
		checksum: text('checksum').notNull(),
		createdBy: text('created_by'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('report_item_uq').on(t.itemId),
		uniqueIndex('report_key_uq').on(t.storageKey),
		check('report_pages_chk', sql`${t.pages} between 1 and 20`)
	]
);

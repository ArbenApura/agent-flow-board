// REPORT TABLE: THE ONE PDF REPORT OF A PLAN (AFB-20261128-1144)
// A report is one general-audience PDF of a plan's result, with one picture of each page. A plan has at most one: a new build
// replaces it. Item privacy is not row level security: every verb reads the parent plan and applies the same visibility rule as
// the plan itself, as the screens do.

// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	index,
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
import { id, oneOf, tenantTable } from './helpers';

// -- CONSTANTS -- //

/** Every report file lives under this prefix, so the general file route can refuse it. */
export const REPORT_KEY_PREFIX = 'reports';
/** A report never has more pages than this. */
export const MAX_REPORT_PAGES = 20;
/** A PDF made elsewhere and attached may have this many pages. */
export const MAX_EXTERNAL_REPORT_PAGES = 200;
export const REPORT_SOURCES = ['built', 'external'] as const;
/** Every file of a project's report theme lives under this prefix, so the general file route can refuse it. */
export const PROJECT_ASSET_KEY_PREFIX = 'project-assets';
export const PROJECT_ASSET_KINDS = ['logo', 'font'] as const;
/** A project keeps at most this many versions of its report theme. */
export const MAX_THEME_VERSIONS = 100;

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
		/**
		 * `built` by the board from a spec, or `external`: a PDF made elsewhere and put on the plan with `report attach`
		 * (AFB-20261201-0048), which has no spec and no page pictures.
		 */
		source: text('source', { enum: REPORT_SOURCES }).notNull().default('built'),
		/** What the report was built from, kept so it can be read again. Agent-written, untrusted. None for an attached PDF. */
		spec: jsonb('spec').$type<unknown>(),
		/** The project report theme the PDF was printed with, so a rebuild is reproducible. None when no theme was set. */
		themeName: text('theme_name'),
		themeVersion: integer('theme_version'),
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
		oneOf('report_source_chk', t.source, REPORT_SOURCES),
		// A built report has its spec and at most 20 pages; an attached PDF has no spec and may be longer
		check(
			'report_pages_chk',
			sql`(${t.source} = 'built' and ${t.pages} between 1 and 20 and ${t.spec} is not null) or (${t.source} = 'external' and ${t.pages} between 1 and 200)`
		)
	]
);

// -- REPORT THEME -- //

/**
 * One version of a project's report theme (AFB-20261201-0048): the look every report of the project prints in. Versions only
 * grow; the highest is the one in use, and going back to an older one writes it again as a new version. The theme is
 * written by a project admin and is checked as a closed set before it is stored (src/lib/report/theme.ts).
 */
export const reportTheme = tenantTable(
	'report_theme',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		version: integer('version').notNull(),
		/** The checked theme. Its strings are written by a person and printed escaped. */
		theme: jsonb('theme').$type<unknown>().notNull(),
		createdBy: text('created_by'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('report_theme_version_uq').on(t.projectId, t.version),
		check(
			'report_theme_version_chk',
			sql`${t.version} between 1 and ${sql.raw(String(MAX_THEME_VERSIONS))}`
		)
	],
	// Rows only grow: the runtime role gets no UPDATE or DELETE; the project cascade runs as a foreign key action
	{ appendOnly: true }
);

// -- PROJECT ASSET -- //

/**
 * A file of a project's report theme: its logo or a font file (AFB-20261201-0048). Stored once under its own prefix, which the
 * general file route refuses, and read by the bridge that prints a report and by the theme preview. Its type is read from
 * its bytes.
 */
export const projectAsset = tenantTable(
	'project_asset',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		kind: text('kind', { enum: PROJECT_ASSET_KINDS }).notNull(),
		mime: text('mime').notNull(),
		storageKey: text('storage_key').notNull(),
		size: bigint('size', { mode: 'number' }).notNull(),
		sha256: text('sha256').notNull(),
		/** The file name it was uploaded with, for a person to recognise it. Untrusted text. */
		name: text('name').notNull(),
		createdBy: text('created_by'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('project_asset_key_uq').on(t.storageKey),
		index('project_asset_project_idx').on(t.projectId, t.createdAt),
		oneOf('project_asset_kind_chk', t.kind, PROJECT_ASSET_KINDS),
		check('project_asset_name_chk', sql`char_length(${t.name}) between 1 and 120`)
	]
);

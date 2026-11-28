// REVIEW TABLE: ONE ROW FOR EACH FINISHED REVIEW OF A PLAN (AFB-20261128-1233)
// The four reviews of /flow-critic (plan, code, mockup, screens) end with one structured record, written by the critic skill
// through the review_done tool. Rows only grow; the latest row of a kind is the one a plan shows. Item privacy is not row level
// security: every verb reads the parent plan and applies the same visibility rule as the plan itself, as the screens do.

// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import { check, index, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
// IMPORTED CONSTANTS
import { REVIEW_KINDS, REVIEW_VERDICTS } from '../../../shared/reviews';
// IMPORTED MODULES
import { orgId, projectId } from './core';
import { item } from './items';
import { mockup } from './mockups';
import { id, oneOf, tenantTable } from './helpers';

// -- CONSTANTS -- //

export { REVIEW_KINDS, REVIEW_VERDICTS };
/** A review summary is one plain line of at most this many characters. */
export const MAX_REVIEW_SUMMARY = 240;
export const MAX_REVIEW_CRITICS = 20;
export const MAX_REVIEW_COUNT = 999;

// -- ITEM REVIEW -- //

export const itemReview = tenantTable(
	'item_review',
	'project',
	{
		id: id(),
		/** Copied from the plan row inside the insert, never taken from the caller. */
		orgId: orgId(),
		projectId: projectId(),
		/** The plan it belongs to. The rows go when the plan row is purged. */
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: REVIEW_KINDS }).notNull(),
		critics: integer('critics').notNull(),
		pass: integer('pass').notNull(),
		/** BLOCKER and HIGH findings confirmed. */
		found: integer('found').notNull().default(0),
		fixed: integer('fixed').notNull().default(0),
		/** Left for the person. */
		open: integer('open').notNull().default(0),
		/** MEDIUM and LOW findings. */
		advisory: integer('advisory').notNull().default(0),
		verdict: text('verdict', { enum: REVIEW_VERDICTS }).notNull(),
		/** Written by the agent, so it is untrusted text and rendered plain. */
		summary: text('summary').notNull().default(''),
		/** The mockup a mockup review read. It becomes null when that mockup is purged from the trash, so the purge is never stopped. */
		mockupId: uuid('mockup_id').references(() => mockup.id, { onDelete: 'set null' }),
		mockupVersion: integer('mockup_version'),
		createdBy: text('created_by'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		// The read path: the latest row of each kind of a page of plans
		index('item_review_item_idx').on(t.itemId, t.kind, t.createdAt.desc()),
		oneOf('item_review_kind_chk', t.kind, REVIEW_KINDS),
		oneOf('item_review_verdict_chk', t.verdict, REVIEW_VERDICTS),
		check('item_review_pass_chk', sql`${t.pass} in (1, 2)`),
		check('item_review_critics_chk', sql`${t.critics} between 1 and 20`),
		check(
			'item_review_counts_chk',
			sql`${t.found} between 0 and 999 and ${t.fixed} between 0 and 999 and ${t.open} between 0 and 999 and ${t.advisory} between 0 and 999`
		),
		check('item_review_resolved_chk', sql`${t.fixed} + ${t.open} <= ${t.found}`),
		check('item_review_summary_chk', sql`char_length(${t.summary}) <= 240`),
		// One way only (critic pass 1): a mockup review keeps its version even after its mockup is gone
		check(
			'item_review_other_mockup_chk',
			sql`${t.kind} = 'mockup' or (${t.mockupId} is null and ${t.mockupVersion} is null)`
		),
		check(
			'item_review_mockup_version_chk',
			sql`${t.kind} <> 'mockup' or ${t.mockupVersion} is not null`
		)
	],
	// Rows only grow (code critic, LOW 1): the runtime role gets no UPDATE or DELETE; the plan cascade and the mockup SET NULL run as foreign key actions
	{ appendOnly: true }
);

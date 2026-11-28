// SCREEN TABLE: THE SCREENSHOTS OF A PLAN'S FINISHED SCREENS (AFB-20261124-0926; THE ANNOTATION TABLE WAS DROPPED IN AFB-20261125-0625)
// A screen is one picture of one changed screen of a plan, in one colour mode and at one width. The first capture is kept as
// the before picture and the latest as the after picture. Item privacy is not row level security: every verb reads the parent plan
// and applies the same visibility rule as the plan itself.

// IMPORTED DEP-MODULES
import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	index,
	integer,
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

/** Every screenshot file lives under this prefix, so the general file route can refuse it. */
export const SCREEN_KEY_PREFIX = 'screens';
export const SCREEN_MODES = ['light', 'dark'] as const;
export const SCREEN_ROLES = ['before', 'after'] as const;
/** The picture types a screenshot may be (the sniffer in ops/imageType.ts reads the same four from the bytes). */
export const SCREEN_PICTURE_MIMES = [
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/avif'
] as const;
/** What a marker points at: something the plan changed, an Acceptance look to check, or a problem found and not fixed. */
export const SCREEN_MARK_KINDS = ['change', 'look', 'problem'] as const;
/** PROPOSED numbers (AFB-20261128-1126, settled 5): the owner has not confirmed them, so each is one line to change. The table's checks carry the same two. */
export const MAX_MARKS_PER_SCREEN = 40;
export const MAX_MARK_TEXT = 200;
export type ScreenMarkKind = (typeof SCREEN_MARK_KINDS)[number];
export type ScreenMode = (typeof SCREEN_MODES)[number];
export type ScreenRole = (typeof SCREEN_ROLES)[number];

// -- SCREEN -- //

export const screen = tenantTable(
	'screen',
	'project',
	{
		id: id(),
		orgId: orgId(),
		projectId: projectId(),
		/** The plan it belongs to. The pictures go when the plan row is purged. */
		itemId: uuid('item_id')
			.notNull()
			.references(() => item.id, { onDelete: 'cascade' }),
		/** The phase key it shows, when the capture names one. */
		phaseKey: text('phase_key'),
		/** A short slug that names the screen across captures (for example 'settings-members'). */
		screenKey: text('screen_key').notNull(),
		mode: text('mode', { enum: SCREEN_MODES }).notNull(),
		width: integer('width').notNull(),
		role: text('role', { enum: SCREEN_ROLES }).notNull(),
		/** Written by the agent or a person, so it is untrusted text. */
		caption: text('caption').notNull().default(''),
		note: text('note').notNull().default(''),
		storageKey: text('storage_key').notNull(),
		/** The picture type, read from its bytes when it was stored (AFB-20261125-1628). Rows made before it are PNG. */
		mime: text('mime').notNull().default('image/png'),
		size: bigint('size', { mode: 'number' }).notNull(),
		checksum: text('checksum').notNull(),
		/** The picture's own size in pixels, read from its bytes (AFB-20261128-1126). A picture at pixel ratio 2 is twice its `width`. Null for rows stored before it. */
		pixelWidth: integer('pixel_width'),
		pixelHeight: integer('pixel_height'),
		createdBy: text('created_by'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		// One before and one after for each screen, mode and width, so first and latest cannot duplicate
		uniqueIndex('screen_slot_uq').on(t.itemId, t.screenKey, t.mode, t.width, t.role),
		uniqueIndex('screen_key_uq').on(t.storageKey),
		index('screen_item_idx').on(t.itemId),
		oneOf('screen_mode_chk', t.mode, SCREEN_MODES),
		oneOf('screen_role_chk', t.role, SCREEN_ROLES),
		oneOf('screen_mime_chk', t.mime, SCREEN_PICTURE_MIMES),
		check('screen_width_chk', sql`${t.width} between 200 and 4000`)
	]
);

// -- SCREEN MARK -- //

/**
 * One numbered marker on one picture (AFB-20261128-1126): a box around what the plan changed, what an Acceptance look names, or a problem
 * the agent found. The agent writes them with the capture; the board draws them over the picture and never burns them into it.
 * The box is in CSS pixels of the whole page at the picture's `width`, so it is the same box whatever the pixel ratio of the picture.
 * A marker belongs to the picture row it was written for: it goes with the row (cascade) and is replaced whenever the picture is.
 */
export const screenMark = tenantTable(
	'screen_mark',
	'project',
	{
		id: id(),
		/** Copied from the parent screen row inside the insert, never taken from the caller. */
		orgId: orgId(),
		projectId: projectId(),
		screenId: uuid('screen_id')
			.notNull()
			.references(() => screen.id, { onDelete: 'cascade' }),
		/** The number shown on the picture and in the list, from 1. */
		n: integer('n').notNull(),
		kind: text('kind', { enum: SCREEN_MARK_KINDS }).notNull(),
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
		uniqueIndex('screen_mark_n_uq').on(t.screenId, t.n),
		oneOf('screen_mark_kind_chk', t.kind, SCREEN_MARK_KINDS),
		check('screen_mark_n_chk', sql`${t.n} between 1 and 40`),
		check('screen_mark_box_chk', sql`${t.x} >= 0 and ${t.y} >= 0 and ${t.w} > 0 and ${t.h} > 0`),
		check('screen_mark_text_chk', sql`char_length(${t.text}) between 1 and 200`)
	]
);

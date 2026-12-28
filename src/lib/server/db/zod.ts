// ZOD SCHEMAS GENERATED FROM THE DRIZZLE TABLES (drizzle-zod), SHARED BY THE API, THE MCP TOOL INPUTS AND THE FORMS
// Refinements add the rules a column type cannot hold: the tab name pattern.

// IMPORTED DEP-MODULES
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod';
import { z } from 'zod';
// IMPORTED MODULES
import { MOCKUP_FIDELITIES } from '../../board/mockups';
import {
	MAX_EVIDENCE_MARK_TEXT,
	MAX_EVIDENCE_MARKS,
	MAX_EVIDENCE_REDACTS,
	MAX_EVIDENCE_SIDE
} from '../../shared/evidence';
import { NOTE_LIMITS, NOTE_PICTURE_TYPES } from '../../shared/notes';
import { TAB_NAME } from '../../shared/tabName';
import {
	ALLOWED_KINDS,
	DESIGN_CLASSES,
	REQUIREMENT_CLASSES,
	TRACE_LIMITS,
	TRACE_REASONS,
	TRACE_STATES
} from '../../shared/trace';
import {
	apiToken,
	attachment,
	attachmentMark,
	authMethodSetting,
	comment,
	connectSetupMark,
	decision,
	item,
	member,
	mockup,
	mockupKit,
	mockupKitAsset,
	mockupPart,
	mockupPin,
	mockupProject,
	mockupRead,
	mockupTemplate,
	mockupVersion,
	note,
	noteFile,
	noteFolder,
	noteLink,
	noteVersion,
	org,
	phase,
	project,
	projectPin,
	PITFALL_PATH_MAX,
	PITFALL_TEXT_MAX,
	projectPitfall,
	MAX_MARK_TEXT,
	MAX_MARKS_PER_SCREEN,
	itemReview,
	MAX_REVIEW_COUNT,
	MAX_REVIEW_CRITICS,
	MAX_REVIEW_SUMMARY,
	screen,
	screenMark,
	SETUP_KEYS,
	SETUP_STATES,
	section,
	session,
	step,
	traceLine,
	traceSource
} from './schema';

// -- CONSTANTS -- //

const tabName = z
	.string()
	.max(30, 'A tab name is at most 30 characters')
	.regex(TAB_NAME, 'Use 1 to 3 words in UPPERCASE joined by underscores, for example ROOM_TYPES');

// -- SELECT SCHEMAS (what a read returns) -- //

export const orgSelect = createSelectSchema(org);
export const memberSelect = createSelectSchema(member);
export const projectSelect = createSelectSchema(project);
export const itemSelect = createSelectSchema(item);
export const phaseSelect = createSelectSchema(phase);
export const stepSelect = createSelectSchema(step);
export const decisionSelect = createSelectSchema(decision);
export const sectionSelect = createSelectSchema(section);
export const commentSelect = createSelectSchema(comment);
export const attachmentSelect = createSelectSchema(attachment);
export const sessionSelect = createSelectSchema(session);
/** The fidelity tier of a mockup version, as the tool and API replies carry it. */
export const mockupFidelitySchema = z.enum(MOCKUP_FIDELITIES);
export const mockupSelect = createSelectSchema(mockup);
export const mockupVersionSelect = createSelectSchema(mockupVersion);
export const mockupPinSelect = createSelectSchema(mockupPin);
/** The read record. The ranges are sorted [start, end) pairs that never overlap and never pass the HTML length. */
export const mockupReadRanges = z
	.array(z.tuple([z.number().int().min(0), z.number().int().min(0)]))
	.refine((r) => r.every(([a, b], i) => a < b && (i === 0 || r[i - 1][1] < a)), {
		message: 'The ranges must be sorted and must not overlap or touch.'
	});
export const mockupReadSelect = createSelectSchema(mockupRead, { ranges: mockupReadRanges });
export const mockupProjectSelect = createSelectSchema(mockupProject);
export const mockupTemplateSelect = createSelectSchema(mockupTemplate);
export const mockupKitSelect = createSelectSchema(mockupKit);
export const mockupKitAssetSelect = createSelectSchema(mockupKitAsset);
export const mockupPartSelect = createSelectSchema(mockupPart);
export const screenSelect = createSelectSchema(screen);

// -- SCREENS (AFB-20261124-0926): THE ONE INPUT SCHEMA OF THE UI, /api/v1, MCP AND THE BRIDGE -- //

/** A short slug that names a screen across captures. */
export const SCREEN_SLUG = /^[a-z0-9][a-z0-9._-]{0,59}$/;
export const screenAddInput = createInsertSchema(screen, {
	screenKey: (s) =>
		s.regex(SCREEN_SLUG, 'Use a short slug of lowercase letters, digits, dots, dashes'),
	width: (s) => s.int().min(200).max(4000),
	caption: (s) => s.max(200).optional(),
	note: (s) => s.max(1000).optional(),
	phaseKey: (s) => s.max(40).nullish()
})
	.pick({ screenKey: true, mode: true, width: true, caption: true, note: true, phaseKey: true })
	.extend({ item: z.string().min(1) });

// -- SCREEN MARKERS (AFB-20261128-1126): ONE NUMBERED BOX ON ONE PICTURE, THE SAME SCHEMA FOR /api/v1, MCP AND THE BRIDGE -- //

/** The largest coordinate a box may name. The real bound is the picture's own size, checked in the operation. */
const MARK_COORD_MAX = 200_000;
export const screenMarkInput = createInsertSchema(screenMark, {
	n: (s) => s.int().min(1).max(MAX_MARKS_PER_SCREEN),
	x: (s) => s.int().min(0).max(MARK_COORD_MAX),
	y: (s) => s.int().min(0).max(MARK_COORD_MAX),
	w: (s) => s.int().min(1).max(MARK_COORD_MAX),
	h: (s) => s.int().min(1).max(MARK_COORD_MAX),
	text: (s) => s.min(1).max(MAX_MARK_TEXT)
}).pick({ n: true, kind: true, x: true, y: true, w: true, h: true, text: true });
export const screenMarksInput = z.array(screenMarkInput).max(MAX_MARKS_PER_SCREEN);
/** The markers of one stored picture. The checksum says which picture they were made for, so they can never land on another. */
export const screenMarksBody = z.object({
	checksum: z.string().regex(/^[0-9a-f]{64}$/, 'The checksum is the sha256 of the picture, in hex'),
	marks: screenMarksInput
});
// -- EVIDENCE PICTURES (AFB-20261210-1221-b): THE MARKERS AND THE REDACTION BOXES OF ONE PICTURE, FOR /api/v1, MCP AND THE BRIDGE -- //

/** One numbered box in pixels of the picture. The real bound is the picture's own size, checked in the operation. */
export const evidenceMarkInput = createInsertSchema(attachmentMark, {
	n: (s) => s.int().min(1).max(MAX_EVIDENCE_MARKS),
	x: (s) => s.int().min(0).max(MAX_EVIDENCE_SIDE),
	y: (s) => s.int().min(0).max(MAX_EVIDENCE_SIDE),
	w: (s) => s.int().min(1).max(MAX_EVIDENCE_SIDE),
	h: (s) => s.int().min(1).max(MAX_EVIDENCE_SIDE),
	text: (s) => s.trim().min(1).max(MAX_EVIDENCE_MARK_TEXT)
}).pick({ n: true, kind: true, x: true, y: true, w: true, h: true, text: true });
export const evidenceMarksInput = z
	.array(evidenceMarkInput)
	.max(MAX_EVIDENCE_MARKS)
	.refine((marks) => new Set(marks.map((m) => m.n)).size === marks.length, {
		message: 'Each marker needs its own number.'
	});
/** A box to black out, in pixels of the picture. It is burned into the picture and never stored. */
export const redactBoxInput = z.object({
	x: z.number().int().min(0).max(MAX_EVIDENCE_SIDE),
	y: z.number().int().min(0).max(MAX_EVIDENCE_SIDE),
	w: z.number().int().min(1).max(MAX_EVIDENCE_SIDE),
	h: z.number().int().min(1).max(MAX_EVIDENCE_SIDE)
});
export const redactBoxesInput = z.array(redactBoxInput).max(MAX_EVIDENCE_REDACTS);
/** The facts of one evidence upload, beside the picture's bytes. The type comes from the bytes, never from these. */
export const evidenceInput = z.object({
	item: z.string().min(1).max(80),
	// A plain string here: attachmentInsert is defined further down this file
	caption: z.string().trim().min(1).max(200),
	marks: evidenceMarksInput.optional(),
	redact: redactBoxesInput.optional(),
	visibility: z.enum(['public', 'private']).optional()
});
// -- REVIEWS (AFB-20261128-1233): ONE FINISHED REVIEW OF A PLAN, WRITTEN BY THE CRITIC SKILL THROUGH MCP -- //

export const itemReviewSelect = createSelectSchema(itemReview);
/**
 * The facts of one finished review. The org, project and plan come from the plan row, never from the caller. Near misses (fixed
 * and open above found, a mockup review with no mockup or version, mockup fields on another kind) are not refused here: the verb
 * adjusts them and names each change (AFB-20261129-0228), so a review is not lost to a slip in the counts.
 */
export const reviewDoneInput = createInsertSchema(itemReview, {
	critics: (s) => s.int().min(1).max(MAX_REVIEW_CRITICS),
	pass: (s) => s.int().min(1).max(2),
	found: (s) => s.int().min(0).max(MAX_REVIEW_COUNT).optional(),
	fixed: (s) => s.int().min(0).max(MAX_REVIEW_COUNT).optional(),
	open: (s) => s.int().min(0).max(MAX_REVIEW_COUNT).optional(),
	advisory: (s) => s.int().min(0).max(MAX_REVIEW_COUNT).optional(),
	summary: (s) => s.max(MAX_REVIEW_SUMMARY).optional(),
	mockupVersion: (s) => s.int().min(1).nullish()
})
	.pick({
		kind: true,
		critics: true,
		pass: true,
		found: true,
		fixed: true,
		open: true,
		advisory: true,
		verdict: true,
		summary: true,
		mockupVersion: true
	})
	// Any text for the mockup: the verb resolves it among the plan's own mockups, so a slip is a plain refusal, not a schema error
	.extend({ item: z.string().min(1), mockup: z.string().min(1).max(200).nullish() });

// -- THE TRACE OF A PLAN (AFB-20261228-0205): THE LISTS OF A HANDED-OVER DESIGN AND OF A WRITTEN HANDOVER -- //

export const traceSourceSelect = createSelectSchema(traceSource);
export const traceLineSelect = createSelectSchema(traceLine);

const traceKey = z
	.string()
	.regex(/^[a-z0-9]{8,64}$/, 'A line key is 8 to 64 lowercase letters and digits');
const field = z.string().trim().max(TRACE_LIMITS.field).nullish();
/** How one state of a design is opened. The proof is a text that is on the page only while the state is open. */
export const traceStateInput = z.object({
	name: z
		.string()
		.regex(/^[a-z0-9][a-z0-9_-]{0,59}$/, 'Name a state in lowercase letters, digits and dashes'),
	settings: z
		.record(z.string().max(60), z.union([z.string().max(200), z.number(), z.boolean()]))
		.optional(),
	actions: z
		.array(
			z.object({
				do: z.enum(['click', 'fill', 'press', 'hover']),
				target: z.string().max(300).optional(),
				value: z.string().max(300).optional()
			})
		)
		.max(20)
		.default([]),
	proof: z.string().max(300).default(''),
	/** The widths the design has this state at, when it is not all of them. */
	widths: z.array(z.number().int().min(200).max(4000)).min(1).max(6).optional()
});
/** Starts the import of one board of a design. Only the import's own route takes it (amendment C1). */
export const traceDesignBegin = z.object({
	item: z.string().min(1).max(80),
	attachment: z.string().uuid(),
	board: z.string().trim().min(1).max(120),
	title: z.string().trim().min(1).max(300),
	mockup: z.string().uuid().nullish(),
	mockupVersion: z.number().int().min(1).nullish(),
	checksum: z.string().regex(/^[0-9a-f]{64}$/),
	widths: z.array(z.number().int().min(200).max(4000)).min(1).max(6),
	viewHeight: z.number().int().min(200).max(10_000).nullish(),
	states: z.array(traceStateInput).min(1).max(TRACE_LIMITS.statesPerSource),
	expected: z.number().int().min(1).max(TRACE_LIMITS.linesPerPlan)
});
/** Starts the requirement list of one handover file. */
export const traceRequirementBegin = z.object({
	item: z.string().min(1).max(80),
	attachment: z.string().uuid(),
	expected: z.number().int().min(1).max(TRACE_LIMITS.linesPerPlan)
});
export const traceDesignLine = z.object({
	key: traceKey,
	class: z.enum(DESIGN_CLASSES).exclude(['extra']),
	text: z.string().max(TRACE_LIMITS.text),
	screen: z.string().max(300).default(''),
	place: z.string().max(TRACE_LIMITS.path).default(''),
	shownIn: z.array(z.string().max(60)).min(1).max(TRACE_LIMITS.statesPerSource),
	fingerprint: z.string().max(64).default('')
});
/** The words are the handover's own: the server finds them at that place and refuses the line when it cannot. */
export const traceRequirementLine = z.object({
	class: z.enum(REQUIREMENT_CLASSES).exclude(['unlisted']),
	text: z.string().trim().min(2).max(TRACE_LIMITS.text),
	/** `12`, `12-14`, or `<part label>#12` for a converted document. */
	place: z.string().trim().min(1).max(TRACE_LIMITS.place),
	everywhere: z.boolean().default(false),
	note: field
});
export const traceBatch = <T extends z.ZodTypeAny>(line: T) =>
	z.object({ source: z.string().uuid(), lines: z.array(line).min(1).max(TRACE_LIMITS.batch) });
export const traceAssignInput = z.object({
	item: z.string().min(1).max(80),
	/** Which lines: by source, by screen or heading, or by key. */
	source: z.string().uuid().optional(),
	screens: z.array(z.string().max(300)).max(200).optional(),
	keys: z.array(traceKey).max(TRACE_LIMITS.batch).optional(),
	/** The plan that settles them (this one or a child) and its phase. */
	to: z.string().min(1).max(80),
	phase: z.string().min(1).max(40)
});
export const traceMarkInput = z.object({
	/** Its id, or the key a compact row starts with. */
	id: z.union([z.string().uuid(), traceKey]),
	version: z.number().int().min(1),
	state: z.enum(TRACE_STATES).exclude(['retired']),
	/** For a rule that holds everywhere: the phase it was checked in. */
	phase: z.string().max(40).optional(),
	evidence: field,
	reason: z.enum(TRACE_REASONS).nullish(),
	tried: field,
	instead: field,
	effect: field,
	allowedKind: z.enum(ALLOWED_KINDS).nullish(),
	/** The id of the requirement line that grants a variation or wins over this one. */
	winner: z.string().uuid().nullish(),
	approval: z
		.object({ words: z.string().trim().min(3).max(TRACE_LIMITS.words), on: z.string().max(10) })
		.nullish(),
	note: field
});
export const traceMarksInput = z.object({
	item: z.string().min(1).max(80),
	marks: z.array(traceMarkInput).min(1).max(TRACE_LIMITS.batch)
});
export const traceReadInput = z.object({
	item: z.string().min(1).max(80),
	list: z.enum(['design', 'requirement']).optional(),
	source: z.string().uuid().optional(),
	state: z.enum(TRACE_STATES).optional(),
	class: z.enum([...DESIGN_CLASSES, ...REQUIREMENT_CLASSES]).optional(),
	phase: z.string().max(40).optional(),
	screen: z.string().max(300).optional(),
	/** The state of the design that shows them, such as default or a dialog. */
	shown: z.string().max(60).optional(),
	/** `unassigned` lists the lines given to nobody. */
	assigned: z.enum(['mine', 'all', 'unassigned']).default('mine'),
	after: z
		.string()
		.max(120)
		.regex(/^[0-9a-f-]{36}\|\d{1,9}\|[0-9a-f-]{36}$/, 'Pass the next of the last answer')
		.optional()
});
/** What one run of the comparison found, line by line, at one width and state. */
export const traceCompareInput = z.object({
	source: z.string().uuid(),
	width: z.number().int().min(200).max(4000),
	state: z.string().min(1).max(60),
	area: z.string().max(300).default(''),
	designVersion: z.number().int().min(1).nullable(),
	host: z.string().min(1).max(200),
	pairs: z.string().max(64).nullable(),
	results: z
		.array(
			z.object({
				key: traceKey,
				ok: z.boolean(),
				diffs: z.array(z.string().max(300)).max(20).default([]),
				sample: z.boolean().optional(),
				absent: z.boolean().optional()
			})
		)
		.max(5000),
	extras: z
		.array(
			z.object({
				key: traceKey,
				text: z.string().max(TRACE_LIMITS.text),
				place: z.string().max(TRACE_LIMITS.path)
			})
		)
		.max(500)
		.default([])
});

// -- PROJECT PITFALLS (AFB-20261125-1527): THE ONE INPUT SCHEMA OF THE UI, /api/v1 AND MCP -- //

/** A new pitfall: its kind, one short plain fact, an optional repo path and the plan it came from. */
export const pitfallAddInput = createInsertSchema(projectPitfall, {
	text: (s) =>
		s
			.trim()
			.min(10, 'Write the fact in a few words (10 characters or more).')
			.max(PITFALL_TEXT_MAX, `Keep it to ${PITFALL_TEXT_MAX} characters.`),
	path: (s) => s.trim().max(PITFALL_PATH_MAX).nullish()
})
	.pick({ kind: true, text: true, path: true })
	.extend({ project: z.string().min(1).max(40), sourceItem: z.string().min(1).max(80).optional() });
export const pitfallRemoveInput = z.object({
	project: z.string().min(1).max(40),
	id: z.string().uuid()
});

// -- SELECT SCHEMAS (what a read answers) -- //

export const noteSelect = createSelectSchema(note);
export const noteFolderSelect = createSelectSchema(noteFolder);
export const noteVersionSelect = createSelectSchema(noteVersion);
export const noteLinkSelect = createSelectSchema(noteLink);
export const noteFileSelect = createSelectSchema(noteFile);

// -- INSERT AND UPDATE SCHEMAS (what a write accepts) -- //

/** What a person says about one tile of the Connect setup checklist: done, skipped or open and closed for the panel. A null state clears it. */
export const connectSetupMarkInput = createInsertSchema(connectSetupMark, {
	key: z.enum(SETUP_KEYS),
	state: z.enum(SETUP_STATES)
})
	.pick({ key: true, state: true })
	.extend({ state: z.enum(SETUP_STATES).nullable() })
	.refine(
		(v) => v.state === null || (v.key === 'panel') === (v.state === 'open' || v.state === 'closed'),
		{
			message: 'A tile is done or skipped, and only the panel is open or closed.'
		}
	);

/** A change to the sign in methods. Only what is sent changes. The secret is write only: it is sealed on the server and never read back. */
export const authMethodsInput = createUpdateSchema(authMethodSetting, {
	googleClientId: (s) => s.trim().min(10, 'That client ID looks too short').max(200),
	googleClientSecret: (s) => s.trim().min(8, 'That client secret looks too short').max(300)
})
	.pick({
		passwordEnabled: true,
		googleEnabled: true,
		googleClientId: true,
		googleClientSecret: true
	})
	// The secret cannot be cleared, only replaced
	.extend({ googleClientSecret: z.string().trim().min(8).max(300).optional() });

export const itemInsert = createInsertSchema(item, {
	tabName: tabName.nullable().optional(),
	title: (s) => s.min(3).max(200)
});
export const itemUpdate = createUpdateSchema(item, {
	tabName: tabName.nullable().optional(),
	title: (s) => s.min(3).max(200)
});
export const projectInsert = createInsertSchema(project, {
	key: (s) => s.regex(/^[A-Z][A-Z0-9]{1,9}$/, 'A project key is 2 to 10 capitals or digits')
});
export const orgInsert = createInsertSchema(org, {
	slug: (s) =>
		s.regex(/^[a-z0-9][a-z0-9-]{1,38}$/, 'A slug is lowercase letters, digits and dashes')
});
export const memberInsert = createInsertSchema(member);
export const phaseInsert = createInsertSchema(phase);
export const stepInsert = createInsertSchema(step);
export const decisionInsert = createInsertSchema(decision);
export const sectionInsert = createInsertSchema(section);
export const commentInsert = createInsertSchema(comment);
export const attachmentInsert = createInsertSchema(attachment, {
	caption: (s) => s.min(1).max(200)
});
export const mockupInsert = createInsertSchema(mockup, {
	title: (s) => s.min(1).max(200)
});
export const mockupPinInsert = createInsertSchema(mockupPin, {
	body: (s) => s.min(1).max(2000),
	x: (s) => s.min(0).max(100),
	y: (s) => s.min(0).max(100)
});
export const mockupProjectUpdate = createUpdateSchema(mockupProject, {
	style: (s) => s.max(20_000)
});
export const mockupTemplateInsert = createInsertSchema(mockupTemplate, {
	name: (s) => s.min(1).max(80),
	prompt: (s) => s.max(20_000)
});
// -- NOTES (the limits live in shared/notes.ts) -- //

const noteTitle = z
	.string()
	.trim()
	.min(1, 'A note needs a title')
	.max(NOTE_LIMITS.title, `A title is at most ${NOTE_LIMITS.title} characters`);
const noteBody = z
	.string()
	.max(NOTE_LIMITS.body, `A note is at most ${NOTE_LIMITS.body.toLocaleString('en')} characters`);
// A slash is refused because tools name a folder by its path (Research/Competitors)
const folderName = z
	.string()
	.trim()
	.min(1, 'A folder needs a name')
	.max(NOTE_LIMITS.folderName, `A folder name is at most ${NOTE_LIMITS.folderName} characters`)
	.regex(/^[^/\\]+$/, 'A folder name cannot contain a slash');

export const noteInsert = createInsertSchema(note, { title: noteTitle, body: noteBody });
export const noteFolderInsert = createInsertSchema(noteFolder, { name: folderName });
export const noteLinkInsert = createInsertSchema(noteLink);
export const noteFileInsert = createInsertSchema(noteFile, {
	mime: z.enum(NOTE_PICTURE_TYPES, { error: 'A picture is a PNG, JPEG, WebP or GIF' }),
	size: (s) => s.min(1).max(NOTE_LIMITS.pictureBytes, 'A picture is at most 25 MB')
});
/** What a person or a tool sends to make a note. The org, the project, the number and the author come from the request. */
export const noteCreateInput = noteInsert
	.pick({ title: true, body: true, visibility: true, folderId: true })
	.partial({ body: true, visibility: true, folderId: true });
/** What a change to a note may carry. Every field is optional; the cause of the change is set by the server. */
export const noteUpdateInput = createUpdateSchema(note, { title: noteTitle, body: noteBody })
	.pick({
		title: true,
		body: true,
		visibility: true,
		folderId: true
	})
	// A schema given by hand replaces the generated optional one, so the fields are made optional again
	.partial();
export const noteFolderInput = noteFolderInsert.pick({ name: true, parentId: true });
export const noteLinkInput = noteLinkInsert.pick({ targetKind: true, targetId: true });
export const apiTokenInsert = createInsertSchema(apiToken);

/** Pin or unpin a project. Only the project comes from the caller; the org and the person always come from the request. */
export const projectPinInput = createInsertSchema(projectPin).pick({
	projectId: true
});

export { tabName as tabNameSchema };

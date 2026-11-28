// THE REVIEW TOOL (AFB-20261128-1233): RECORD ONE FINISHED REVIEW OF A PLAN
// Thin: it wraps the operations verb. A critic skill calls it as the last act of a review, after its fixes, so the plan shows
// which reviews ran and whether each is still current. Writing a review is for agents through MCP only (settled 4); the summary
// is agent-written, so every mark returned is marked untrusted.

// IMPORTED TYPES
import type { ToolBuilder } from './tools';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED CONSTANTS
import {
	MAX_REVIEW_COUNT,
	MAX_REVIEW_CRITICS,
	MAX_REVIEW_SUMMARY,
	REVIEW_KINDS,
	REVIEW_VERDICTS
} from '../db/schema/reviews';
// IMPORTED MODULES
import { OpError } from '../ops/context';
import { recordReview } from '../ops/reviews';

// -- FUNCTIONS -- //

export function registerReviewTools({ tool }: ToolBuilder) {
	const count = z.number().int().min(0).max(MAX_REVIEW_COUNT);

	tool(
		'review_done',
		'Record a finished /flow-critic review of a plan, after its fixes: kind, critics, pass, BLOCKER and HIGH found, fixed and left open, MEDIUM and LOW advisory, verdict and a one-line summary. A mockup review names the mockup and version. Answers the plan review marks.',
		{
			item: z.string().optional().describe('The plan. Defaults to your claimed item'),
			kind: z.enum(REVIEW_KINDS),
			critics: z.number().int().min(1).max(MAX_REVIEW_CRITICS),
			pass: z.number().int().min(1).max(2),
			found: count.optional().describe('BLOCKER and HIGH findings confirmed'),
			fixed: count.optional(),
			open: count.optional().describe('Left for the person'),
			advisory: count.optional().describe('MEDIUM and LOW findings'),
			verdict: z.enum(REVIEW_VERDICTS),
			summary: z.string().max(MAX_REVIEW_SUMMARY).optional().describe('One plain line'),
			mockup: z.string().uuid().optional().describe('Mockup reviews only: the mockup id'),
			mockupVersion: z.number().int().min(1).optional().describe('Mockup reviews only')
		},
		{ session: true },
		async (a, { ctx, claimed }) => {
			const item = a.item ?? claimed ?? undefined;
			if (!item) throw new OpError('INVALID', 'Name the plan (item) or claim it first.');
			return (await recordReview(ctx, {
				item,
				kind: a.kind,
				critics: a.critics,
				pass: a.pass,
				found: a.found,
				fixed: a.fixed,
				open: a.open,
				advisory: a.advisory,
				verdict: a.verdict,
				summary: a.summary,
				mockup: a.mockup ?? null,
				mockupVersion: a.mockupVersion ?? null
			})) as never;
		}
	);
}

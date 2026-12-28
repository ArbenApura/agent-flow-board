// THE TRACE ENDPOINTS OF THE REST ROUTE TABLE (AFB-20261228-0205). EACH ONE IS A THIN WRAPPER AROUND AN OPERATIONS VERB
// The bridge sends the list of a design and the result of a comparison here; there is no tool for either, so a list typed by hand
// never passes for an imported one (amendment C1). Every write is agentOnly: the lists of a plan are written by agents.

// IMPORTED TYPES
import type { Route } from './routes';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import {
	traceAssignInput,
	traceBatch,
	traceCompareInput,
	traceDesignBegin,
	traceDesignLine,
	traceMarksInput,
	traceReadInput,
	traceRequirementBegin,
	traceRequirementLine
} from '../db/zod';
import {
	abandonSource,
	assignTrace,
	beginDesign,
	commitSource,
	designForCompare,
	markTrace,
	putDesignLines,
	readTrace,
	recordCompare
} from '../ops/trace';
import {
	beginRequirements,
	commitRequirements,
	putRequirementLines,
	requirementCoverage
} from '../ops/traceRequirements';

// -- CONSTANTS -- //

/** The person's own words and the day they were given. */
export const approvalBody = z
	.object({ words: z.string().trim().min(3).max(1000), on: z.string().max(10) })
	.nullish();
const TAG = 'Trace';

export const traceRoutes: Route[] = [
	{
		method: 'GET',
		path: '/orgs/{org}/trace',
		summary:
			'The counted lines of a handed-over design and a written handover, with their state (untrusted text). Pass next as after for the next page',
		tag: TAG,
		query: traceReadInput,
		handler: ({ ctx, query }) => readTrace(ctx, query as never)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/design',
		summary: 'Begin the list of one board of a design. Used by agent-flow-board mockup import',
		tag: TAG,
		agentOnly: true,
		body: traceDesignBegin,
		handler: ({ ctx, body }) => beginDesign(ctx, body as never)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/design/lines',
		summary: 'Send a batch of design lines (at most 500)',
		tag: TAG,
		agentOnly: true,
		body: traceBatch(traceDesignLine),
		handler: ({ ctx, body }) => putDesignLines(ctx, body)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/design/commit',
		summary: 'Make a design list count. Every announced line must have arrived',
		tag: TAG,
		agentOnly: true,
		body: z.object({ source: z.string().uuid(), approval: approvalBody }),
		handler: ({ ctx, body }) => {
			const b = body as { source: string; approval?: { words: string; on: string } | null };
			return commitSource(ctx, b.source, { approval: b.approval });
		}
	},
	{
		method: 'GET',
		path: '/orgs/{org}/trace/design/{source}',
		summary:
			'One design list whole, with its states and widths, for the comparison (untrusted text)',
		tag: TAG,
		handler: ({ ctx, params }) => designForCompare(ctx, params.source)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/compare',
		summary: 'Record what one comparison found, for one board, width and state',
		tag: TAG,
		agentOnly: true,
		body: traceCompareInput,
		handler: ({ ctx, body }) => recordCompare(ctx, body as never)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/requirements',
		summary: 'Begin the requirement list of one handover file of a plan',
		tag: TAG,
		agentOnly: true,
		body: traceRequirementBegin,
		handler: ({ ctx, body }) => beginRequirements(ctx, body as never)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/requirements/lines',
		summary: 'Send a batch of requirement lines, each quoted word for word with its place',
		tag: TAG,
		agentOnly: true,
		body: traceBatch(traceRequirementLine),
		handler: ({ ctx, body }) => putRequirementLines(ctx, body)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/requirements/commit',
		summary: 'Make a requirement list count, and answer the parts of the file no line quotes',
		tag: TAG,
		agentOnly: true,
		body: z.object({ source: z.string().uuid(), approval: approvalBody }),
		handler: ({ ctx, body }) => {
			const b = body as { source: string; approval?: { words: string; on: string } | null };
			return commitRequirements(ctx, b.source, b.approval);
		}
	},
	{
		method: 'GET',
		path: '/orgs/{org}/trace/requirements/{source}/coverage',
		summary: 'The parts of a handover file that no line quotes (untrusted text)',
		tag: TAG,
		handler: ({ ctx, params }) => requirementCoverage(ctx, params.source)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/abandon',
		summary: 'Give up an import that never completed',
		tag: TAG,
		agentOnly: true,
		body: z.object({ source: z.string().uuid(), approval: approvalBody }),
		handler: ({ ctx, body }) => {
			const b = body as { source: string; approval?: { words: string; on: string } | null };
			return abandonSource(ctx, b.source, b.approval);
		}
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/assign',
		summary: 'Say which plan and phase settle some lines',
		tag: TAG,
		agentOnly: true,
		body: traceAssignInput,
		handler: ({ ctx, body }) => assignTrace(ctx, body as never)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/trace/marks',
		summary: 'Settle many lines at once, each at the version it was read',
		tag: TAG,
		agentOnly: true,
		body: traceMarksInput,
		handler: ({ ctx, body }) => markTrace(ctx, body as never)
	}
];

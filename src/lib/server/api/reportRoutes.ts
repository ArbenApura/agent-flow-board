// THE REPORT ENDPOINTS OF THE REST ROUTE TABLE (AFB-20261128-1144). EACH ONE IS A THIN WRAPPER AROUND AN OPERATIONS VERB
// The bridge drafts a report, asks for its HTML, reads the pictures of its figures and saves the built PDF with one picture
// for each page. The API answers JSON only, so files travel as base64 text; the body limit of the save is set in body.ts.

// IMPORTED TYPES
import type { Route } from './routes';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import {
	draftReport,
	getReport,
	readReportPicture,
	removeReport,
	reportHtmlFor,
	reportSaveInput,
	saveReport
} from '../ops/reports';

// -- CONSTANTS -- //

const itemQuery = z.object({ item: z.string().min(1) });

export const reportRoutes: Route[] = [
	{
		method: 'GET',
		path: '/orgs/{org}/report',
		summary: 'The PDF report of a plan, or none (its title is untrusted text)',
		tag: 'Reports',
		query: itemQuery,
		handler: ({ ctx, query }) => getReport(ctx, query.item)
	},
	{
		method: 'GET',
		path: '/orgs/{org}/report/draft',
		summary:
			'A report to start from: the plan title, the date, one figure for each of its screens and its test counts. The words are left to write.',
		tag: 'Reports',
		query: itemQuery,
		handler: ({ ctx, query }) => draftReport(ctx, query.item)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/report/html',
		summary:
			'Check a report spec and answer its finished HTML with the function that lays its pages out, or the reasons its wording is refused. Nothing is stored.',
		tag: 'Reports',
		query: itemQuery,
		body: z.object({ spec: z.unknown() }),
		handler: ({ ctx, query, body }) =>
			reportHtmlFor(ctx, { item: query.item, spec: (body as { spec: unknown }).spec })
	},
	{
		method: 'GET',
		path: '/orgs/{org}/report/picture',
		summary: 'One screen picture of this plan as base64, for the tool that prints the report',
		tag: 'Reports',
		query: z.object({ item: z.string().min(1), screen: z.string().min(1) }),
		handler: ({ ctx, query }) => readReportPicture(ctx, { item: query.item, screen: query.screen })
	},
	{
		method: 'PUT',
		path: '/orgs/{org}/report',
		summary:
			'Save the built report of a plan: the spec, the PDF (at most 10 MB) and one picture for each page (at most 20, 1 MB each), as base64. It replaces the plan’s earlier report.',
		tag: 'Reports',
		query: itemQuery,
		body: reportSaveInput.omit({ item: true }),
		handler: ({ ctx, query, body }) =>
			saveReport(ctx, {
				...(body as { spec: unknown; pdf: string; pages: string[] }),
				item: query.item
			})
	},
	{
		method: 'DELETE',
		path: '/orgs/{org}/report',
		summary: 'Remove the report of a plan',
		tag: 'Reports',
		query: itemQuery,
		handler: ({ ctx, query }) => removeReport(ctx, query.item)
	}
];

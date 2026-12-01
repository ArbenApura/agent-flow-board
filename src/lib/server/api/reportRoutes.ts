// THE REPORT ENDPOINTS OF THE REST ROUTE TABLE (AFB-20261128-1144). EACH ONE IS A THIN WRAPPER AROUND AN OPERATIONS VERB
// The bridge drafts a report, asks for its HTML, reads the pictures of its figures and saves the built PDF with one picture
// for each page. The API answers JSON only, so files travel as base64 text; the body limit of the save is set in body.ts.

// IMPORTED TYPES
import type { Route } from './routes';
// IMPORTED CONSTANTS
import { REPORT_LAYOUTS } from '../../report/spec';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import {
	attachReport,
	draftReport,
	getReport,
	readReportPicture,
	removeReport,
	reportHtmlFor,
	reportHtmlInput,
	reportSaveInput,
	saveReport
} from '../ops/reports';
import {
	getReportTheme,
	listThemeVersions,
	previewReportTheme,
	readProjectAsset,
	removeProjectAsset,
	restoreReportTheme,
	setReportTheme,
	themePreviewInput,
	themeSetInput,
	uploadProjectAsset
} from '../ops/reportThemes';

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
			'A report to start from, in the changelog or checklist starter: the plan title, the date, one figure for each of its screens and its test counts, with placeholder sentences that build as they are.',
		tag: 'Reports',
		query: itemQuery.extend({ template: z.enum(REPORT_LAYOUTS).optional() }),
		// The route table checked the query against the schema above, so the template is one of the two starters
		handler: ({ ctx, query }) =>
			draftReport(ctx, query.item, query.template as (typeof REPORT_LAYOUTS)[number] | undefined)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/report/html',
		summary:
			'Check a report spec and answer its finished HTML with the function that lays its pages out, or the reasons its wording is refused. Nothing is stored.',
		tag: 'Reports',
		query: itemQuery,
		body: reportHtmlInput.omit({ item: true }),
		handler: ({ ctx, query, body }) =>
			reportHtmlFor(ctx, {
				...(body as Omit<z.input<typeof reportHtmlInput>, 'item'>),
				item: query.item
			})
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
				...(body as Omit<z.input<typeof reportSaveInput>, 'item'>),
				item: query.item
			})
	},
	{
		method: 'PUT',
		path: '/orgs/{org}/report/attach',
		summary:
			'Put a PDF made elsewhere on the plan’s Report tab (the PDF as the body, at most 10 MB; the type is read from its bytes). It is marked as built outside the board, has no page pictures and is only downloaded. A plan that has a report keeps it unless replace is true.',
		tag: 'Reports',
		query: z.object({
			item: z.string().min(1),
			caption: z.string().optional(),
			replace: z.enum(['true', 'false']).optional()
		}),
		upload: true,
		handler: ({ ctx, query, bytes }) =>
			attachReport(
				ctx,
				{ item: query.item, caption: query.caption, replace: query.replace === 'true' },
				bytes ?? new Uint8Array()
			)
	},
	{
		method: 'DELETE',
		path: '/orgs/{org}/report',
		summary: 'Remove the report of a plan',
		tag: 'Reports',
		query: itemQuery,
		handler: ({ ctx, query }) => removeReport(ctx, query.item)
	},
	// THE REPORT THEME OF A PROJECT (AFB-20261201-0048)
	{
		method: 'GET',
		path: '/orgs/{org}/projects/{project}/report-theme',
		summary:
			'The report theme in use, every colour pair with its contrast and the theme files; with none, a starter in the organisation colour (its strings are untrusted text)',
		tag: 'Reports',
		handler: ({ ctx, params }) => getReportTheme(ctx, params.project)
	},
	{
		method: 'PUT',
		path: '/orgs/{org}/projects/{project}/report-theme',
		summary:
			'Save a new version of the report theme (project admins). A colour pair below 4.5 to 1 is refused, or moved in lightness with adjust: true.',
		tag: 'Reports',
		body: themeSetInput.omit({ project: true }),
		handler: ({ ctx, params, body }) =>
			setReportTheme(ctx, {
				...(body as { theme: unknown; adjust?: boolean }),
				project: params.project
			})
	},
	{
		method: 'GET',
		path: '/orgs/{org}/projects/{project}/report-theme/versions',
		summary: 'Every version of the report theme, newest first',
		tag: 'Reports',
		handler: ({ ctx, params }) => listThemeVersions(ctx, params.project)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/projects/{project}/report-theme/restore',
		summary:
			'Put an older version of the report theme back in use, as a new version (project admins)',
		tag: 'Reports',
		body: z.object({ version: z.number().int().min(1) }),
		handler: ({ ctx, params, body }) =>
			restoreReportTheme(ctx, {
				project: params.project,
				version: (body as { version: number }).version
			})
	},
	{
		method: 'POST',
		path: '/orgs/{org}/projects/{project}/report-theme/preview',
		summary:
			'A sample report in a theme (one to try, else the theme in use, else the starter), to judge it before building a real report. Nothing is stored.',
		tag: 'Reports',
		body: themePreviewInput.omit({ project: true }),
		handler: ({ ctx, params, body }) =>
			previewReportTheme(ctx, {
				...(body as Omit<z.input<typeof themePreviewInput>, 'project'>),
				project: params.project
			})
	},
	{
		method: 'POST',
		path: '/orgs/{org}/projects/{project}/report-assets',
		summary:
			'Upload a logo (PNG, JPEG or WebP) or a font file (WOFF2, WOFF, TTF or OTF) for the report theme, as the body, at most 2 MB; the type is read from its bytes (project admins)',
		tag: 'Reports',
		query: z.object({ kind: z.enum(['logo', 'font']), name: z.string().min(1) }),
		upload: true,
		handler: ({ ctx, params, query, bytes }) =>
			uploadProjectAsset(
				ctx,
				// The verb checks the kind again against its own schema
				{ project: params.project, kind: query.kind as 'logo' | 'font', name: query.name },
				bytes ?? new Uint8Array()
			)
	},
	{
		method: 'GET',
		path: '/orgs/{org}/projects/{project}/report-assets/{asset}',
		summary: 'One file of the report theme as base64, for the tool that prints a report',
		tag: 'Reports',
		handler: async ({ ctx, params }) => {
			const file = await readProjectAsset(ctx, { project: params.project, asset: params.asset });
			return {
				asset: file.asset,
				kind: file.kind,
				mime: file.mime,
				base64: Buffer.from(file.bytes).toString('base64')
			};
		}
	},
	{
		method: 'DELETE',
		path: '/orgs/{org}/projects/{project}/report-assets/{asset}',
		summary:
			'Remove a file of the report theme that the theme in use does not name (project admins)',
		tag: 'Reports',
		handler: ({ ctx, params }) =>
			removeProjectAsset(ctx, { project: params.project, asset: params.asset })
	}
];

// IMPORTED DEP-TYPES
import type { PageServerLoad } from './$types';
// IMPORTED MODULES
import { OpError } from '#lib/server/ops/context.js';
import { refsFor } from '#lib/server/ops/board.js';
import { getProject } from '#lib/server/ops/projects.js';
import { listEvents, listTrash } from '#lib/server/ops/history.js';
import { getReportTheme, listThemeVersions } from '#lib/server/ops/reportThemes.js';
import { childContext, pageError } from '#lib/server/web/ctx.js';

// -- TYPES -- //

type TrashList = Awaited<ReturnType<typeof listTrash>>;

// -- FUNCTIONS -- //

/**
 * The project's settings. Everyone who can read the project may look, admins and owners change. The Activity and Trash
 * sections read their lists only while their own tab is open, so the other tabs never wait for them.
 */
export const load: PageServerLoad = async ({ params, parent, locals, url, depends }) => {
	depends('afb:settings');
	depends('afb:project');
	const { org, summary } = await parent();
	const tab = url.searchParams.get('tab');
	const sessionId = url.searchParams.get('session') || null;
	if (!summary)
		return {
			project: null,
			usage: [],
			canManage: false,
			isOwner: false,
			activity: null,
			activityFailed: false,
			trash: null,
			reportTheme: null,
			themeVersions: [],
			sessionId
		};
	const ctx = await childContext(locals, org.id);
	const canManage = summary.caps.includes('manage');
	const project = await getProject(ctx, params.project);

	let activity: {
		events: Awaited<ReturnType<typeof listEvents>>;
		refs: Awaited<ReturnType<typeof refsFor>>;
	} | null = null;
	let trash: { list: TrashList | null; denied: { needed: string; role: string } | null } | null =
		null;

	let activityFailed = false;

	if (tab === 'activity') {
		// A read that fails shows the Try again card instead of the whole page failing
		try {
			const events = await listEvents(ctx, {
				project: params.project,
				sessionId: sessionId ?? undefined,
				limit: 100
			});
			const refs = await refsFor(
				ctx,
				params.project,
				events.flatMap((e) => (e.itemId ? [e.itemId] : []))
			);
			activity = { events, refs };
		} catch (e) {
			if (e instanceof OpError) throw e;
			activityFailed = true;
		}
	}
	// The report theme and its versions are read only while its tab is open (AFB-20261201-0048)
	let reportTheme: Awaited<ReturnType<typeof getReportTheme>> | null = null;
	let themeVersions: Awaited<ReturnType<typeof listThemeVersions>>['versions'] = [];
	if (tab === 'report-theme') {
		reportTheme = await getReportTheme(ctx, params.project);
		themeVersions = (await listThemeVersions(ctx, params.project)).versions;
	}
	if (tab === 'trash') {
		try {
			trash = { list: await listTrash(ctx, params.project), denied: null };
		} catch (e) {
			if (e instanceof OpError) trash = { list: null, ...pageError(e) };
			else throw e;
		}
	}

	return {
		project: {
			id: project.id,
			logoV: project.logoV,
			key: project.key,
			name: project.name,
			streams: project.streams,
			themes: project.themes
		},
		// How many items sit under each stream and scope, as this person may see them (private and trashed items are not counted)
		usage: summary.areas.map((a) => ({ stream: a.stream, scope: a.scope, n: a.n })),
		canManage,
		// Only an organisation owner may delete a project, and the verb reads the live role again
		isOwner: org.role === 'owner',
		activity,
		activityFailed,
		trash,
		reportTheme,
		themeVersions,
		sessionId
	};
};

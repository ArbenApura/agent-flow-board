// THE TABS OF AN ITEM, SHARED BY THE ITEM PAGE AND THE TOP BAR OF THE LAYOUT (AFB-20261112-2350)
// One list, one set of labels and one place that reads the counts from the page data, so the card under the top bar and the tabs
// in the top bar can never drift apart.

// -- CONSTANTS -- //

/** The route of an item. The layout shows the tabs in the top bar only here. */
export const ITEM_ROUTE = '/[org]/[project]/[item]';

export const ITEM_TABS = [
	'plan',
	'children',
	'decisions',
	'docs',
	'mockups',
	'screens',
	'testing',
	'report',
	'files',
	'discussion',
	// The history of the plan comes last, after the tabs a person works in (owner, 2026-11-29)
	'activity'
] as const;

export type ItemTab = (typeof ITEM_TABS)[number];
export type ItemTabCounts = Partial<Record<ItemTab, number>>;
/** What the tabs need to draw: which ones, how many things each holds, which is open and when the plan last changed. */
export type ItemTabsView = {
	tabs: ItemTab[];
	counts: ItemTabCounts;
	active: ItemTab;
	/** When the plan last changed, as an ISO time, for the Activity tab. Null when it is not known. */
	lastChange: string | null;
};
/** The group of a tab: the row draws a thin divider where one group ends and the next begins. */
export type ItemTabGroup = 'plan' | 'evidence' | 'talk' | 'history';

export const ITEM_TAB_LABEL: Record<ItemTab, string> = {
	plan: 'Plan',
	children: 'Children',
	decisions: 'Decisions',
	docs: 'Documents',
	mockups: 'Mockups',
	screens: 'Screens',
	testing: 'Testing',
	report: 'Report',
	activity: 'Activity',
	files: 'Files',
	discussion: 'Discussion'
};

// Planning, then what proves the build, then the conversation, then the history at the far end (owner, 2026-11-29)
export const ITEM_TAB_GROUP: Record<ItemTab, ItemTabGroup> = {
	plan: 'plan',
	children: 'plan',
	decisions: 'plan',
	docs: 'plan',
	mockups: 'evidence',
	screens: 'evidence',
	testing: 'evidence',
	report: 'evidence',
	files: 'talk',
	discussion: 'talk',
	activity: 'history'
};

/** The tabs whose count says whether they hold anything. A tab of these with a count of 0 is drawn quieter. */
export const COUNTED_TABS: readonly ItemTab[] = [
	'children',
	'decisions',
	'docs',
	'mockups',
	'screens',
	'testing',
	'files',
	'discussion'
];

// -- FUNCTIONS -- //

/** The tab named in the address, or the plan when there is none or it is not one of ours. */
export function parseItemTab(value: string | null | undefined): ItemTab {
	return (ITEM_TABS as readonly string[]).includes(value ?? '') ? (value as ItemTab) : 'plan';
}

/** The address of a tab: the plan is the page itself, every other tab is a query on it. */
export const itemTabHref = (pathname: string, tab: ItemTab): string =>
	tab === 'plan' ? pathname : `${pathname}?tab=${tab}`;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === 'object' && !Array.isArray(v);

const length = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

/**
 * The tabs for the page on show, or null. It is null on any route that is not an item, and on an item that did not load (the
 * person may not see it, or it does not exist), so a layout never draws tabs for a page that has none. The mockup page returns a
 * `detail` too, which is why the route is checked and not only the data.
 */
export function itemTabsFrom(
	routeId: string | null | undefined,
	data: unknown,
	// The read only search parameters of the page are passed as they are, so only `get` is asked of them
	params: { get(name: string): string | null }
): ItemTabsView | null {
	if (routeId !== ITEM_ROUTE || !isRecord(data) || !isRecord(data.detail)) return null;
	const detail = data.detail;
	const item = isRecord(detail.item) ? detail.item : null;
	if (!item) return null;
	const mockups = isRecord(data.mockups) ? data.mockups : null;
	const screens = isRecord(data.screens) ? data.screens : null;
	// The Testing tab shows on a plan that adopted test cases or recorded a tests waiver (AFB-20261127-0438), so an older plan
	// with neither shows no empty tab
	const testing = isRecord(data.testing) ? data.testing : null;
	const testingShown = testing?.shown === true;
	const testingCount = typeof testing?.count === 'number' ? testing.count : 0;
	// The Children tab belongs to a master only: it is the plan's own id that holds a list of child plans
	const family = isRecord(detail.family) ? detail.family : null;
	const kids =
		family && isRecord(family.kids) && typeof item.id === 'string' ? family.kids[item.id] : null;
	const kidCount = length(kids);
	// The Report tab shows on a plan that has a PDF report (AFB-20261128-1144), so a plan without one shows no empty tab
	const report = isRecord(data.report) ? data.report : null;
	const reportShown = report?.shown === true;
	// The Files and Discussion counts arrive with the first paint, while their lists stream in after it
	const talk = isRecord(data.talk) ? data.talk : null;
	const tabs = ITEM_TABS.filter(
		(t) =>
			(t !== 'children' || kidCount > 0) &&
			(t !== 'testing' || testingShown) &&
			(t !== 'report' || reportShown)
	);
	const asked = parseItemTab(params.get('tab'));
	// The item's own last update: every write to the plan touches it. It arrives as a Date from the server and as text in a test
	const updated = item.updatedAt;
	const lastChange =
		updated instanceof Date
			? updated.toISOString()
			: typeof updated === 'string' && !Number.isNaN(Date.parse(updated))
				? updated
				: null;
	return {
		lastChange,
		tabs,
		counts: {
			plan: typeof item.totalSteps === 'number' ? item.totalSteps : 0,
			children: kidCount,
			decisions: length(detail.decisions),
			docs: length(detail.sections),
			mockups: length(mockups?.list),
			screens: typeof screens?.count === 'number' ? screens.count : 0,
			testing: testingCount,
			files: typeof talk?.files === 'number' ? talk.files : 0,
			discussion: typeof talk?.discussion === 'number' ? talk.discussion : 0
		},
		// A hidden tab in the address (Testing on a plan with no cases and no waiver, Report on a plan with no report) shows the plan
		active: hiddenItemTab(asked, testingShown, reportShown) ? 'plan' : asked
	};
}

/** True when the tab asked for is one this plan does not show, so the page opens the plan instead. */
export const hiddenItemTab = (asked: ItemTab, testingShown: boolean, reportShown: boolean) =>
	(asked === 'testing' && !testingShown) || (asked === 'report' && !reportShown);

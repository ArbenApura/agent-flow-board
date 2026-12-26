<script lang="ts">
	// IMPORTED DEP-MODULES
	import { untrack } from 'svelte';
	// IMPORTED DEP-TYPES
	import type { PageProps } from './$types';
	import type { ApiFamily, ApiItem, ApiReviews, ItemRow, Running } from '#lib/board/rows.js';
	// IMPORTED ENVS
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	// IMPORTED MODULES
	import { ApiError, api, newKey } from '#lib/board/api.js';
	import { activityText } from '#lib/board/projects.js';
	import { slimItem } from '#lib/board/rows.js';
	import BoardColumn from '#lib/board/BoardColumn.svelte';
	import ContinueDialog from '#lib/board/ContinueDialog.svelte';
	import ItemLine from '#lib/board/ItemLine.svelte';
	import {
		BOARD_COLUMNS,
		LIST_COLS,
		LIST_LINE,
		LIST_NARROW_QUERY,
		STATUS_STYLE,
		VIEWS,
		listRowHeight,
		type Status,
		type View
	} from '#lib/board/status.js';
	import Avatar from '#lib/ui/Avatar.svelte';
	import Button from '#lib/ui/Button.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import Popover from '#lib/ui/Popover.svelte';
	import ErrorState from '#lib/ui/ErrorState.svelte';
	import RunningBadge from '#lib/ui/RunningBadge.svelte';
	import SegmentedControl from '#lib/ui/SegmentedControl.svelte';
	import PageFrame from '#lib/ui/PageFrame.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Skeleton from '#lib/ui/Skeleton.svelte';
	import TextField from '#lib/ui/TextField.svelte';
	import { toast } from '#lib/ui/toast.svelte.js';
	import VirtualList from '#lib/ui/VirtualList.svelte';
	// IMPORTED DEP-COMPONENTS
	import Check from '@lucide/svelte/icons/check';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Funnel from '@lucide/svelte/icons/funnel';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';

	// -- REQUIRED PROPS -- //

	let { data }: PageProps = $props();

	// -- CONSTANTS -- //

	const VIEW_LABEL: Record<View, string> = { board: 'Board', areas: 'Areas', list: 'List' };
	const PAGE = 200;

	// -- STATES -- //

	// The search box shows the filter the address holds, so a shared or reloaded link does not look unfiltered
	let q = $state(untrack(() => data.filters.q ?? ''));
	// Starts with the first page the server sent, so the list is in the first HTML and not only after hydration
	let listItems = $state<ItemRow[]>(untrack(() => data.list?.items ?? []));
	let cursor = $state<number | null>(untrack(() => data.list?.nextCursor ?? null));
	let loadingMore = $state(false);
	let loadError = $state('');
	let wanted = 0;
	/** Counts how many times the filter changed, so pages that were loading for an old filter are thrown away. */
	let generation = 0;
	/** The New plan dialog: the person writes the idea and their tool makes the plan. */
	let newOpen = $state(false);
	/** A phone gets taller rows, the same as the other lists. */
	let narrow = $state(false);
	/** The height of the window, to know whether the list view scrolls inside itself. */
	let windowHeight = $state(0);
	/** The item the Continue with dialog is open for. */
	let continueRow = $state<ItemRow | null>(null);
	let continueOpen = $state(false);
	let filtersOpen = $state(false);
	/** The board is a carousel: it moves one column at a time, and the arrows know when an end is reached. */
	let track = $state<HTMLElement>();
	let atStart = $state(true);
	let atEnd = $state(false);
	let searchTimer: ReturnType<typeof setTimeout> | undefined;

	// -- REACTIVE STATES -- //

	// The list is as tall as its rows up to 70% of the window. Past that it scrolls, and its column heads keep the room of its scrollbar
	const listScrolls = $derived(
		windowHeight > 0 && (data.list?.total ?? 0) * listRowHeight(narrow) > windowHeight * 0.7
	);
	const summary = $derived(data.summary);
	const org = $derived(page.params.org ?? '');
	const key = $derived(page.params.project ?? '');
	const base = $derived(`/${org}/${key}`);
	const running = $derived<Running[]>(summary?.running ?? []);
	const canWrite = $derived(summary?.caps.includes('write') ?? false);

	// -- FUNCTIONS -- //

	/** Keeps the address as the one place the filters live, so a view can be shared and the back button works. */
	function go(change: Record<string, string | null>, replace = true) {
		const u = new URL(page.url.href);
		// Changing the view or a filter leaves the quick look behind, so it does not pop open later on another list
		if (!('item' in change)) u.searchParams.delete('item');
		for (const [k, v] of Object.entries(change)) {
			if (v === null || v === '') u.searchParams.delete(k);
			else u.searchParams.set(k, v);
		}
		void goto(u, { reset: false, replaceState: replace });
	}

	const typed = () => {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => go({ q: q.trim() || null }), 250);
	};

	function toggleStatus(s: string) {
		const now = (page.url.searchParams.get('status') ?? '').split(',').filter(Boolean);
		const next = now.includes(s) ? now.filter((x) => x !== s) : [...now, s];
		go({ status: next.join(',') || null });
	}

	function measure() {
		if (!track) return;
		atStart = track.scrollLeft <= 1;
		atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
	}

	/** Moves the board by one column. A card dragged over an arrow moves it too, so a far column can be reached. */
	function step(direction: 1 | -1) {
		const first = track?.firstElementChild as HTMLElement | null;
		if (!track || !first) return;
		track.scrollBy({ left: direction * (first.offsetWidth + 14), behavior: 'smooth' });
	}

	const itemHref = (ref: string) => `${base}/${ref}`;

	const openContinue = (row: ItemRow) => {
		continueRow = row;
		continueOpen = true;
	};
	/** Continue with is for a person who can write, and not on a finished item. */
	const continueFor = (row: ItemRow) =>
		canWrite && row.status !== 'COMPLETED' && row.status !== 'REMOVED' ? openContinue : undefined;
	const runningOf = (id: string) => running.filter((r) => r.itemId === id);

	// The streams of the project with how many items each holds, for the stream chips
	const streams = $derived(
		Object.entries(
			(summary?.areas ?? []).reduce<Record<string, number>>((acc, a) => {
				acc[a.stream] = (acc[a.stream] ?? 0) + a.n;
				return acc;
			}, {})
		)
	);
	// -- WHO MADE IT -- //

	const who = $derived(summary?.who);
	/** The one-click switch: all plans, the ones the person made, or the ones other people made. Named people leave it on All plans. */
	const scope = $derived(
		data.filters.by === 'me' || data.filters.by === 'others' ? data.filters.by : 'all'
	);
	/** The people picked in the Filters list, by user id. */
	const pickedPeople = $derived(
		scope === 'all' ? (data.filters.by ?? '').split(',').filter(Boolean) : []
	);
	/** Every person a plan can be shown with, from the summary: the signed-in person is "You". */
	const creators = $derived(
		new Map(
			[...(who ? [{ userId: who.me, name: 'You', v: who.meV }] : []), ...(who?.people ?? [])].map(
				(p) => [p.userId, { userId: p.userId, name: p.name, v: p.v }]
			)
		)
	);
	const creatorOf = (row: ItemRow) =>
		row.createdBy ? (creators.get(row.createdBy) ?? null) : null;
	const filtering = $derived(
		!!data.filters.q ||
			data.filters.status.length > 0 ||
			!!data.filters.stream ||
			pickedPeople.length > 0 ||
			!!data.filters.assignee ||
			!!data.filters.reviewer
	);

	/** Choices made in the Filters list: statuses, a stream, people, and the two "involving me" rows. The scope switch shows its own state. */
	const activeFilters = $derived(
		data.filters.status.length +
			(data.filters.stream ? 1 : 0) +
			pickedPeople.length +
			(data.filters.assignee ? 1 : 0) +
			(data.filters.reviewer ? 1 : 0)
	);
	const toggleStream = (s: string) => go({ stream: data.filters.stream === s ? null : s });
	const setScope = (v: string) => go({ by: v === 'all' ? null : v });
	/** The List shows every plan unless told otherwise and the board and Areas fold child plans, so only the other choice is written in the address. */
	const setChildren = (v: string) =>
		go({ children: v === (data.view === 'list' ? 'show' : 'hide') ? null : v });
	const togglePerson = (id: string) =>
		go({
			by:
				(pickedPeople.includes(id)
					? pickedPeople.filter((p) => p !== id)
					: [...pickedPeople, id]
				).join(',') || null
		});
	const toggleAssignee = () => go({ assignee: data.filters.assignee ? null : 'me' });
	const toggleReviewer = () => go({ reviewer: data.filters.reviewer ? null : 'me' });
	/** The person filters as a query string, for links that open another view of the same plans. */
	const personQuery = $derived(
		['by', 'assignee', 'reviewer']
			.flatMap((k) => {
				const v = data.filters[k as 'by' | 'assignee' | 'reviewer'];
				return v ? [`${k}=${encodeURIComponent(v)}`] : [];
			})
			.join('&')
	);
	/** What the person filters mean in words, for the line above the plans. */
	const whyText = $derived.by(() => {
		const parts: string[] = [];
		if (scope === 'me') parts.push('made by you');
		else if (scope === 'others') parts.push('made by other people');
		else if (pickedPeople.length)
			parts.push(
				`made by ${pickedPeople.map((id) => creators.get(id)?.name ?? 'someone').join(' or ')}`
			);
		if (data.filters.assignee) parts.push('assigned to you');
		if (data.filters.reviewer) parts.push('waiting for your review');
		return parts.join(' and ');
	});
	const boardTotal = $derived(data.columns.reduce((sum, c) => sum + c.total, 0));
	/** Child plans are listed one by one and the board holds at least one master or child, so the line above says so. */
	const showsFamily = $derived(
		data.filters.children === 'show' &&
			data.columns.some((c) => c.items.some((i) => i.parent || i.kids?.length))
	);
	const clearFilters = () => {
		q = '';
		// The scope switch stays where it is: it has its own control
		go({
			q: null,
			status: null,
			stream: null,
			scope: null,
			by: scope === 'all' ? null : scope,
			assignee: null,
			reviewer: null
		});
	};

	/** A card dropped on another column asks the server to change the status. The server decides if the move is allowed. */
	async function moveTo(ref: string, status: Status) {
		const row = data.columns.flatMap((c) => c.items).find((r) => r.ref === ref);
		if (!row || row.status === status) return;
		try {
			await toast.promise(
				api<{ followed?: unknown[] }>(org, `/items/${ref}/status`, {
					body: { status, note: 'Moved on the board' },
					key: newKey()
				}),
				{
					id: 'item-move',
					loading: `Moving ${ref}...`,
					// A master plan carries its status to its child plans, so the toast says how many followed
					success: (res) => {
						const followed = res?.followed?.length ?? 0;
						return followed > 0
							? `${ref} is now ${status.toLowerCase()}. ${followed} child ${followed === 1 ? 'plan' : 'plans'} followed.`
							: `${ref} is now ${status.toLowerCase()}.`;
					},
					error: (e) => (e instanceof ApiError ? e.message : 'The item was not moved.')
				}
			);
			await invalidate('afb:project');
		} catch {
			/* The toast already told the person why */
		}
	}

	/** Loads the pages the list scrolled into, one after another by keyset, until the screen is covered. */
	async function reach(index: number) {
		// After a failure nothing is retried by itself, so a broken connection is not hammered; the person presses Try again
		if (data.view !== 'list' || loadingMore || loadError || cursor === null) return;
		wanted = Math.max(wanted, index);
		if (index < listItems.length - 40) return;
		loadingMore = true;
		loadError = '';
		const started = generation;
		try {
			while (cursor !== null && index >= listItems.length - 40) {
				// A local value built and dropped inside the call, never state
				// eslint-disable-next-line svelte/prefer-svelte-reactivity
				const params: URLSearchParams = new URLSearchParams({
					limit: String(PAGE),
					cursor: String(cursor),
					sort: 'activity'
				});
				if (data.filters.status.length) params.set('status', data.filters.status.join(','));
				if (data.filters.q) params.set('q', data.filters.q);
				if (data.filters.stream) params.set('stream', data.filters.stream);
				if (data.filters.scope) params.set('scope', data.filters.scope);
				if (data.filters.by) params.set('by', data.filters.by);
				if (data.filters.assignee) params.set('assignee', data.filters.assignee);
				if (data.filters.reviewer) params.set('reviewer', data.filters.reviewer);
				params.set('children', data.filters.children);
				params.set('family', 'true');
				params.set('reviews', 'true');
				const more: {
					items: ApiItem[];
					nextCursor: number | null;
					family?: ApiFamily;
					reviews?: ApiReviews;
				} = await api(org, `/projects/${key}/items?${params}`);
				// The filter changed while this page was coming: it belongs to the old list and is dropped
				if (started !== generation) return;
				listItems = [
					...listItems,
					...more.items.map((i) => slimItem(i, more.family, more.reviews))
				];
				cursor = more.nextCursor;
			}
		} catch (e) {
			loadError = e instanceof ApiError ? e.message : 'The next items did not load.';
		} finally {
			loadingMore = false;
		}
	}

	// -- EFFECTS -- //

	// The arrows follow the board's width and its columns, so they show only when the columns do not all fit
	$effect(() => {
		void data.columns;
		const el = track;
		if (!el) return;
		measure();
		const watch = new ResizeObserver(measure);
		watch.observe(el);
		return () => watch.disconnect();
	});

	$effect(() => {
		const query = matchMedia(LIST_NARROW_QUERY);
		const update = () => (narrow = query.matches);
		update();
		query.addEventListener('change', update);
		return () => query.removeEventListener('change', update);
	});

	// A new filter starts the list again from its first page. A live change keeps the pages already loaded and only
	// replaces the first page, so the list does not blank out while someone has scrolled deep into it.
	let seenFilter = untrack(() => JSON.stringify([data.view, data.filters]));
	$effect(() => {
		const fresh = data.list?.items ?? [];
		const signature = JSON.stringify([data.view, data.filters]);
		// What the list holds now is read without making the effect depend on it, or writing it would run the effect again
		const held = untrack(() => listItems);
		if (signature === seenFilter && held.length > fresh.length && fresh.length > 0) {
			const oldest = fresh[fresh.length - 1].lastActivityAt;
			const freshIds = new Set(fresh.map((r) => r.id));
			listItems = [
				...fresh,
				...held.filter((r) => r.lastActivityAt < oldest && !freshIds.has(r.id))
			];
			return;
		}
		seenFilter = signature;
		generation++;
		listItems = fresh;
		cursor = data.list?.nextCursor ?? null;
	});
</script>

<svelte:window bind:innerHeight={windowHeight} />

<svelte:head><title>{summary?.project.name ?? 'Project'}</title></svelte:head>

<PageFrame class="pb-12">
	<PageHeader title={summary?.project.name ?? ''}>
		{#snippet context()}
			<span class="font-mono">{key}</span>, {summary?.total ?? 0}
			{summary?.total === 1 ? 'item' : 'items'}
		{/snippet}
		{#snippet actions()}
			{#if canWrite}
				<Button variant="primary" onclick={() => (newOpen = true)} data-testid="new-item">
					<Plus size={16} /> New plan
				</Button>
			{/if}
		{/snippet}
	</PageHeader>

	{#if running.length}
		<section
			class="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3"
			aria-label="Running now"
			data-testid="running-now"
		>
			<!-- HEADING WITH A LIVE DOT AND THE COUNT -->
			<span class="mr-1 inline-flex items-center gap-2 text-sm font-medium text-ink">
				<span class="inline-flex size-2 rounded-full bg-[var(--info)]" aria-hidden="true"></span>
				Running now
				<span class="font-mono text-xs text-muted">{running.length}</span>
			</span>
			<!-- ONE CHIP PER SESSION, SO THE REFERENCES AND BADGES NEVER RUN TOGETHER -->
			{#each running as r (r.sessionId)}
				<a
					href={itemHref(r.itemRef)}
					class="inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-line bg-raised px-3 py-1.5 transition-colors hover:border-[var(--muted)] sm:min-h-0"
				>
					<span class="font-mono text-xs text-muted">{r.itemRef}</span>
					<RunningBadge
						tool={r.tool}
						title={r.title}
						phase={r.phase ?? undefined}
						staleMinutes={r.staleMinutes}
						mockupUnread={r.mockupUnread}
						reviewIdle={r.reviewIdle}
						waiting={r.waiting}
						age={`Started ${new Date(r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. ${activityText(r.lastSeenAt)}.`}
					/>
					<!-- HOW OLD THE CLAIM IS, AS TEXT SO A PHONE CAN READ IT -->
					<span class="text-xs text-muted">{activityText(r.lastSeenAt)}</span>
				</a>
			{/each}
		</section>
	{/if}

	<!-- ONE TOOLBAR CARD. THE SEARCH, THE STATUS CHIPS AND THE STREAM CHIPS, WITH THE VIEW SWITCH ON THE RIGHT (ADR-004) -->
	<div
		class="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-2.5"
	>
		<!-- PHONE: SEARCH AND FILTERS, WHOSE PLANS, CHILD PLANS, VIEW, EACH ROW FULL WIDTH. FROM sm TO xl: SEARCH, FILTERS AND THE VIEW SWITCH ON ONE LINE, THEN WHOSE PLANS AND CHILD PLANS. FROM xl EVERYTHING FITS ONE LINE IN THE WRITTEN ORDER -->
		<div class="min-w-0 flex-1 sm:max-w-80 sm:min-w-56 sm:max-xl:order-1">
			<TextField
				label="Filter by title or reference"
				icon={Search}
				hideLabel
				placeholder="Filter by title or reference"
				type="search"
				bind:value={q}
				oninput={typed}
				data-testid="filter-q"
			/>
		</div>
		<!-- ONE FILTERS BUTTON. THE STATUSES AND STREAMS LIVE IN A SMALL LIST, SO THE TOOLBAR STAYS CALM -->
		<Popover
			bind:open={filtersOpen}
			placement="bottom-start"
			role="dialog"
			label="Filters"
			anchorClass="sm:max-xl:order-2"
		>
			{#snippet trigger({ props, toggle })}
				<!-- ON A PHONE THE BUTTON IS THE ICON AND THE COUNT, THE WORD STAYS FOR SCREEN READERS -->
				<Button
					variant="secondary"
					onclick={toggle}
					data-testid="filters-button"
					class="max-sm:min-w-11 max-sm:px-2.5"
					{...props}
				>
					<Funnel size={16} /> <span class="max-sm:sr-only">Filters</span>
					{#if activeFilters}
						<span
							data-count
							class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-badge font-semibold text-accent-ink tabular-nums"
							>{activeFilters}</span
						>
					{/if}
				</Button>
			{/snippet}
			<!-- THE POPOVER PANEL SCROLLS (24REM AT MOST), SO THIS LIST HAS NO SCROLL OF ITS OWN. IT NEVER RUNS OFF A PHONE -->
			<div class="w-64 max-w-full p-2" data-testid="filters-panel">
				{#if who && who.people.length}
					<p class="px-2.5 pt-1 pb-1 text-xs font-medium text-muted">Made by one of these people</p>
					{#each who.people as p (p.userId)}
						<button
							type="button"
							role="checkbox"
							aria-checked={pickedPeople.includes(p.userId)}
							onclick={() => togglePerson(p.userId)}
							class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-raised max-sm:min-h-11"
						>
							<span
								class="inline-flex size-4 items-center justify-center rounded border border-line"
								aria-hidden="true"
							>
								{#if pickedPeople.includes(p.userId)}<Check
										size={12}
										strokeWidth={3}
										class="text-accent"
									/>{/if}
							</span>
							<Avatar name={p.name} userId={p.userId} v={p.v} size={24} />
							<span class="min-w-0 flex-1 truncate text-left">{p.name}</span>
							<span class="text-xs text-muted tabular-nums">{p.n}</span>
						</button>
					{/each}
				{/if}
				<p
					class={'px-2.5 pb-1 text-xs font-medium text-muted ' +
						(who && who.people.length ? 'mt-1 border-t border-line pt-2' : 'pt-1')}
				>
					Involving me
				</p>
				{#each [{ label: 'Assigned to me', on: !!data.filters.assignee, toggle: toggleAssignee, n: who?.assigned ?? 0 }, { label: 'Waiting for my review', on: !!data.filters.reviewer, toggle: toggleReviewer, n: who?.review ?? 0 }] as r (r.label)}
					<button
						type="button"
						role="checkbox"
						aria-checked={r.on}
						onclick={r.toggle}
						class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-raised max-sm:min-h-11"
					>
						<span
							class="inline-flex size-4 items-center justify-center rounded border border-line"
							aria-hidden="true"
						>
							{#if r.on}<Check size={12} strokeWidth={3} class="text-accent" />{/if}
						</span>
						<span class="flex-1 text-left">{r.label}</span>
						<span class="text-xs text-muted tabular-nums">{r.n}</span>
					</button>
				{/each}
				<p class="mt-1 border-t border-line px-2.5 pt-2 pb-1 text-xs font-medium text-muted">
					Show these statuses
				</p>
				{#each BOARD_COLUMNS as s (s)}
					<button
						type="button"
						role="checkbox"
						aria-checked={data.filters.status.includes(s)}
						onclick={() => toggleStatus(s)}
						class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-raised max-sm:min-h-11"
					>
						<span
							class="inline-flex size-4 items-center justify-center rounded border border-line"
							aria-hidden="true"
						>
							{#if data.filters.status.includes(s)}<Check
									size={12}
									strokeWidth={3}
									class="text-accent"
								/>{/if}
						</span>
						<span class={'size-2 rounded-full ' + STATUS_STYLE[s].dot} aria-hidden="true"></span>
						<span class="flex-1 text-left">{s.charAt(0) + s.slice(1).toLowerCase()}</span>
						<span class="text-xs text-muted tabular-nums">{summary?.byStatus[s] ?? 0}</span>
					</button>
				{/each}
				{#if streams.length > 1}
					<p class="mt-1 border-t border-line px-2.5 pt-2 pb-1 text-xs font-medium text-muted">
						Only this stream
					</p>
					{#each streams as [name, n] (name)}
						<button
							type="button"
							role="checkbox"
							aria-checked={data.filters.stream === name}
							onclick={() => toggleStream(name)}
							class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-raised max-sm:min-h-11"
						>
							<span
								class="inline-flex size-4 items-center justify-center rounded border border-line"
								aria-hidden="true"
							>
								{#if data.filters.stream === name}<Check
										size={12}
										strokeWidth={3}
										class="text-accent"
									/>{/if}
							</span>
							<span class="flex-1 text-left">{name}</span>
							<span class="text-xs text-muted tabular-nums">{n}</span>
						</button>
					{/each}
				{/if}
				{#if filtering}
					<button
						type="button"
						onclick={clearFilters}
						class="mt-1 min-h-10 w-full cursor-pointer rounded-md border-t border-line px-2.5 pt-1 text-left text-sm text-accent-text hover:underline max-sm:min-h-11"
						>Clear filters</button
					>
				{/if}
			</div>
		</Popover>
		<!-- ONE CLICK FOR THE MOST COMMON QUESTION: ALL PLANS, MINE OR OTHERS. ON A PHONE IT TAKES ITS OWN FULL ROW -->
		<SegmentedControl
			label="Whose plans"
			value={scope}
			options={[
				{ value: 'all', label: 'All plans', count: who?.all ?? 0 },
				{ value: 'me', label: 'Mine', count: who?.mine ?? 0 },
				{ value: 'others', label: 'Others', count: who?.others ?? 0 }
			]}
			onchange={setScope}
			class="max-sm:w-full sm:max-xl:order-4 max-sm:[&>button]:flex-1"
		/>
		<!-- CHILD PLANS ARE FOLDED INTO THEIR MASTER, OR EVERY PLAN IS SHOWN ON ITS OWN. THE CHOICE LIVES IN THE ADDRESS -->
		<SegmentedControl
			label="Child plans"
			value={data.filters.children === 'show' ? 'show' : 'hide'}
			options={[
				{ value: 'hide', label: 'Folded' },
				{ value: 'show', label: 'Shown' }
			]}
			onchange={setChildren}
			class="max-sm:w-full sm:max-xl:order-5 max-sm:[&>button]:flex-1"
		/>
		<span class="ml-auto flex items-center max-sm:ml-0 max-sm:w-full sm:max-xl:order-3">
			<SegmentedControl
				label="View"
				value={data.view}
				options={VIEWS.map((v) => ({ value: v, label: VIEW_LABEL[v] }))}
				onchange={(v) => go({ view: v === 'board' ? null : v })}
				class="max-sm:w-full max-sm:[&>button]:flex-1"
			/>
		</span>
	</div>

	{#if (summary?.total ?? 0) === 0}
		<EmptyState
			kind="welcome"
			title="No items in this project yet"
			text="Start the first plan here and your connected tool writes it."
		>
			{#snippet action()}
				{#if canWrite}<Button variant="primary" onclick={() => (newOpen = true)}>New plan</Button
					>{/if}
			{/snippet}
		</EmptyState>
	{:else if data.view === 'board'}
		<!-- STATUS COLUMNS. DRAGGING A CARD TO ANOTHER COLUMN CHANGES ITS STATUS -->
		<div class="mb-3 flex items-center justify-between gap-3">
			<p class="text-xs text-muted">
				{#if whyText || data.foldedChildren > 0 || showsFamily}
					<span class="font-medium text-ink tabular-nums" data-testid="result-line"
						>{boardTotal.toLocaleString('en')} {boardTotal === 1 ? 'plan' : 'plans'}</span
					>{whyText ? ` ${whyText}` : ''}{data.foldedChildren > 0
						? `, with ${data.foldedChildren.toLocaleString('en')} child ${data.foldedChildren === 1 ? 'plan' : 'plans'} folded into their masters`
						: showsFamily
							? ', every child plan shown'
							: ''}.
				{/if}
				<!-- DRAGGING NEEDS A MOUSE AND SIDE BY SIDE COLUMNS: IT IS HIDDEN ON A TOUCH SCREEN AND BELOW md WHERE THE COLUMNS STACK -->
				{#if canWrite}<span class="max-md:hidden [@media(hover:none)]:hidden"
						>Drag a card to another column to change its status.</span
					>{/if}
			</p>
			<!-- CAROUSEL ARROWS. ONLY WHEN THE COLUMNS DO NOT ALL FIT -->
			<div class={atStart && atEnd ? 'hidden' : 'flex gap-1 max-md:hidden'}>
				{#each [-1, 1] as dir (dir)}
					<button
						type="button"
						aria-label={dir === 1 ? 'Show the next column' : 'Show the previous column'}
						disabled={dir === 1 ? atEnd : atStart}
						onclick={() => step(dir === 1 ? 1 : -1)}
						ondragenter={() => step(dir === 1 ? 1 : -1)}
						class="inline-flex size-10 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink hover:border-muted disabled:cursor-not-allowed disabled:opacity-40"
					>
						{#if dir === 1}<ChevronRight size={20} />{:else}<ChevronLeft size={20} />{/if}
					</button>
				{/each}
			</div>
		</div>
		<!-- THE COLUMNS SNAP ONE AT A TIME. THE SCROLLBAR IS HIDDEN, THE ARROWS AND A SWIPE MOVE IT -->
		<div
			bind:this={track}
			onscroll={measure}
			class="grid snap-x snap-mandatory [scrollbar-width:none]! auto-cols-[max(290px,calc((100%-42px)/4))] grid-flow-col items-start gap-3.5 overflow-x-auto overflow-y-hidden overscroll-x-contain scroll-smooth pb-1 max-md:auto-cols-auto max-md:grid-flow-row min-[1640px]:auto-cols-[calc((100%-56px)/5)] [&::-webkit-scrollbar]:hidden [&>*]:snap-start"
			data-testid="board-columns"
		>
			{#each data.columns as col (col.status)}
				<BoardColumn
					zone={`status:${col.status}`}
					title={col.status}
					count={col.items.length}
					total={col.total}
					dot={STATUS_STYLE[col.status].dot}
					top={STATUS_STYLE[col.status].top}
					empty={`Nothing ${col.status.toLowerCase()}.`}
					ondrop={canWrite ? (ref) => void moveTo(ref, col.status) : undefined}
				>
					{#each col.items as row (row.id)}
						<ItemLine
							{row}
							href={itemHref(row.ref)}
							running={runningOf(row.id)}
							compact
							creator={creatorOf(row)}
							onContinue={continueFor(row)}
							dragEnabled={canWrite}
						/>
					{/each}
					<!-- THE COMPLETED COLUMN KEEPS TO RECENT PLANS: THIS SHOWS THE REST IN THE SAME BOARD -->
					{#if col.older > 0}
						<button
							type="button"
							onclick={() => go({ older: '1' })}
							class="min-h-9 cursor-pointer px-1 text-left text-sm text-accent-text hover:underline max-sm:min-h-11"
							data-testid="show-older">Show older ({col.older.toLocaleString('en')})</button
						>
					{/if}
					{#if data.filters.older && col.status === 'COMPLETED'}
						<button
							type="button"
							onclick={() => go({ older: null })}
							class="min-h-9 cursor-pointer px-1 text-left text-sm text-accent-text hover:underline max-sm:min-h-11"
							data-testid="show-recent">Show recent only</button
						>
					{/if}
					{#if col.total > col.items.length}
						<a
							class="min-h-9 px-1 text-sm text-accent-text hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
							href={`${base}?view=list&status=${encodeURIComponent(col.status)}&children=${data.filters.children}${personQuery ? '&' + personQuery : ''}`}
							>Show all {col.total}</a
						>
					{/if}
				</BoardColumn>
			{/each}
		</div>
	{:else if data.view === 'areas'}
		<div class="grid grid-cols-1 gap-6 md:grid-cols-2" data-testid="area-groups">
			{#each data.areas as a (a.stream + '/' + a.scope)}
				<section class="flex flex-col gap-3" aria-label={`${a.stream} ${a.scope}`}>
					<h2 class="flex items-center justify-between gap-3 text-lg font-semibold">
						<span class="min-w-0">{a.stream} <span class="text-muted">/</span> {a.scope}</span>
						<a
							class="shrink-0 text-sm font-normal whitespace-nowrap text-accent-text hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
							href={`${base}?view=list&stream=${encodeURIComponent(a.stream)}&scope=${encodeURIComponent(a.scope)}&children=${data.filters.children}${personQuery ? '&' + personQuery : ''}`}
							>{a.total} items</a
						>
					</h2>
					{#each a.items as row (row.id)}
						<ItemLine
							{row}
							href={itemHref(row.ref)}
							running={runningOf(row.id)}
							compact
							creator={creatorOf(row)}
							onContinue={continueFor(row)}
						/>
					{/each}
				</section>
			{:else}
				<EmptyState
					kind="search"
					title="No items match this filter"
					text="Try a different word or clear the filters."
				/>
			{/each}
		</div>
	{:else if data.list}
		{#if data.list.total === 0}
			<EmptyState
				kind="search"
				title="No items match"
				text="Try a different word or clear the filters."
			/>
		{:else}
			<div class="mb-2 text-sm text-muted" data-testid="list-count">
				<span class={whyText ? 'font-medium text-ink' : ''}
					>{data.list.total.toLocaleString('en')}
					{data.list.total === 1 ? 'item' : 'items'}</span
				>
				{whyText}
			</div>
			<div class="overflow-hidden rounded-xl border border-line bg-surface">
				<!-- COLUMN HEADINGS, ON THE SAME WIDTHS AS THE ROWS. WHILE THE LIST SCROLLS THEY KEEP THE ROOM OF ITS SCROLLBAR, SO THEY STILL LINE UP -->
				<div
					class={'hidden items-center overflow-hidden border-b border-line bg-raised py-2 text-badge font-bold tracking-wider text-muted uppercase sm:flex ' +
						(listScrolls ? '[scrollbar-gutter:stable] ' : '') +
						LIST_LINE}
					aria-hidden="true"
				>
					<span class={LIST_COLS.ref}>Item</span>
					<span class="min-w-0 flex-1">Title</span>
					<span class={LIST_COLS.status}>Status</span>
					<span class={LIST_COLS.progress}>Progress</span>
					<span class={LIST_COLS.area}>Area</span>
					<span class={LIST_COLS.by}>Made by</span>
					<span class={LIST_COLS.updated}>Updated</span>
				</div>
				<!-- THE LIST IS AS TALL AS ITS ROWS UP TO 70% OF THE SCREEN, A RUNTIME HEIGHT -->
				<div style="height:min({data.list.total * listRowHeight(narrow)}px, 70dvh);">
					<VirtualList
						items={listItems}
						total={data.list.total}
						rowHeight={listRowHeight(narrow)}
						keyOf={(r) => r.id}
						label={`${data.list.total.toLocaleString('en')} items`}
						class="h-full"
						onreach={reach}
					>
						{#snippet row(r)}
							<ItemLine
								row={r}
								href={itemHref(r.ref)}
								running={runningOf(r.id)}
								creator={creatorOf(r)}
							/>
						{/snippet}
						{#snippet placeholder()}
							<div class="px-4"><Skeleton variant="row" lines={1} /></div>
						{/snippet}
					</VirtualList>
				</div>
			</div>
			{#if loadError}
				<ErrorState
					title="The next items did not load"
					message={loadError}
					onretry={() => {
						loadError = '';
						return reach(wanted);
					}}
				/>
			{/if}
		{/if}
	{/if}
</PageFrame>

<ContinueDialog
	open={continueOpen}
	onclose={() => (continueOpen = false)}
	item={continueRow
		? { ref: continueRow.ref, title: continueRow.title, href: itemHref(continueRow.ref) }
		: null}
/>

<!-- NEW PLAN: THE SAME HAND-OFF AS RESUME AND ASK, WITH AN IDEA BOX. THE TOOL MAKES THE PLAN THROUGH /flow -->
<ContinueDialog
	open={newOpen}
	onclose={() => (newOpen = false)}
	item={null}
	create={{ kind: 'plan', key }}
/>

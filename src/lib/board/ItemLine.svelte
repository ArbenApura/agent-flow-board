<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { ItemRow, Running } from '#lib/board/rows.js';
	import type { ReviewKind, ReviewState } from '#lib/shared/reviews.js';
	// IMPORTED CONSTANTS
	import { REVIEW_NAMES } from '#lib/shared/reviews.js';
	// IMPORTED MODULES
	import { draggable } from '#lib/actions/dnd.svelte.js';
	import { childSummary, parentLine } from '#lib/board/family.js';
	import { LIST_COLS, LIST_LINE, STATUS_STYLE, ago, statusLabel } from '#lib/board/status.js';
	import { cn } from '#lib/ui/cn.js';
	import MasterFoot from '#lib/board/MasterFoot.svelte';
	import Progress from '#lib/ui/Progress.svelte';
	import RunningBadge from '#lib/ui/RunningBadge.svelte';
	import Avatar from '#lib/ui/Avatar.svelte';
	// IMPORTED DEP-COMPONENTS
	import CodeXml from '@lucide/svelte/icons/code-xml';
	import CornerDownRight from '@lucide/svelte/icons/corner-down-right';
	import GalleryThumbnails from '@lucide/svelte/icons/gallery-thumbnails';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
	import Lock from '@lucide/svelte/icons/lock';
	import Play from '@lucide/svelte/icons/play';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

	// -- REQUIRED PROPS -- //

	let {
		row,
		href,
		running = [],
		compact = false,
		dragEnabled = false,
		creator = null,
		onContinue
	}: {
		row: ItemRow;
		href: string;
		running?: Running[];
		/** Board cards stack the parts, list rows put them on one line. */
		compact?: boolean;
		/** A board card can be dragged to another status column. */
		dragEnabled?: boolean;
		/** Who made the plan, with "You" for the signed-in person. Nothing is shown for an imported plan or someone who left. */
		creator?: { userId: string; name: string; v: number | null } | null;
		/** Given, a small button on a board card opens the Continue with dialog for this item. */
		onContinue?: (row: ItemRow) => void;
	} = $props();

	// -- CONSTANTS -- //

	/** One icon per review kind, the same as the plan's own tabs, and code-xml for Code (AFB-20261128-1233). */
	const REVIEW_ICON: Record<ReviewKind, typeof ListChecks> = {
		plan: ListChecks,
		code: CodeXml,
		mockup: PanelsTopLeft,
		screens: GalleryThumbnails
	};
	const REVIEW_TONE: Record<ReviewState, string> = {
		clean: 'text-success',
		open: 'text-warning',
		stale: 'text-muted'
	};
	const REVIEW_WORDS: Record<ReviewState, string> = {
		clean: 'clean',
		open: 'findings left for you',
		stale: 'changed since this review'
	};

	// -- REACTIVE STATES -- //

	/** A master is a plan with child plans: its card gets a foot that shows them. */
	const isMaster = $derived((row.kids?.length ?? 0) > 0);
</script>

<!-- ONE ICON PER REVIEW THAT RAN, IN ITS STATE COLOUR, WITH ITS NAME AND STATE AS TITLE AND LABEL. A STALE ONE CARRIES A 6 PX WARNING DOT -->
{#snippet reviewIcons()}
	{#each row.reviews ?? [] as r (r.kind)}
		{@const Icon = REVIEW_ICON[r.kind]}
		{@const words = `${REVIEW_NAMES[r.kind]} review: ${REVIEW_WORDS[r.state]}`}
		<span class="inline-flex items-center" role="img" title={words} aria-label={words}>
			{#if r.state === 'stale'}
				<span class="relative inline-flex shrink-0">
					<Icon size={14} class="shrink-0 text-muted" aria-hidden="true" />
					<span
						class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
						aria-hidden="true"
					></span>
				</span>
			{:else}
				<Icon size={14} class={cn('shrink-0', REVIEW_TONE[r.state])} aria-hidden="true" />
			{/if}
		</span>
	{/each}
{/snippet}

<!-- THE PARTS OF A BOARD CARD BELOW THE STATUS RAIL, SHARED BY A PLAIN CARD AND A MASTER CARD -->
{#snippet cardBody()}
	<!-- THE REFERENCE ON THE LEFT, MASTER, PRIVATE AND NEEDS ATTENTION TOGETHER ON THE RIGHT -->
	<span class={cn('flex min-h-6 items-center gap-2 text-xs text-muted', onContinue && 'pr-10')}>
		<span class="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">{row.ref}</span>
		{#if isMaster || row.visibility === 'private' || row.flags > 0}
			<span class="flex shrink-0 items-center gap-2">
				{#if isMaster}
					<span class="shrink-0 rounded-md bg-raised px-1.5 font-medium whitespace-nowrap"
						>Master</span
					>
				{/if}
				{#if row.visibility === 'private'}
					<span
						class="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 text-badge font-semibold text-danger"
						><Lock size={12} aria-hidden="true" />Private</span
					>
				{/if}
				{#if row.flags > 0}<TriangleAlert
						size={14}
						class="shrink-0 text-warning"
						aria-label="Needs attention"
					/>{/if}
			</span>
		{/if}
	</span>
	<!-- A CHILD PLAN NAMES ITS MASTER AND ITS NUMBER UNDER IT -->
	{#if row.parent}
		<span class="flex min-w-0 items-center gap-1.5 text-xs text-muted" data-testid="parent-line">
			<CornerDownRight size={14} class="shrink-0" aria-hidden="true" />
			<span class="truncate">{parentLine(row.parent)}</span>
		</span>
	{/if}
	<span class="line-clamp-2 text-sm leading-6 font-semibold text-ink">{row.title}</span>
	<span class="flex items-center gap-2.5">
		<Progress
			value={row.percent}
			label={`${row.ref} progress`}
			fill={STATUS_STYLE[row.status].rail}
		/>
		<span
			class="w-10 shrink-0 text-right text-xs font-semibold whitespace-nowrap text-ink tabular-nums"
			>{row.percent}%</span
		>
	</span>
	<!-- THE STEPS LINE. THE REVIEWS THAT RAN SIT AFTER THE STEPS AS ICONS ONLY, THE TIME STAYS ON THE RIGHT -->
	<span class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted">
		<span class="tabular-nums">
			{row.doneSteps} of {row.totalSteps} steps
		</span>
		{#if row.reviews?.length}
			<span class="flex items-center gap-1.5" data-testid="card-reviews">
				{@render reviewIcons()}
			</span>
		{/if}
		<span class="ml-auto whitespace-nowrap">{ago(row.lastActivityAt)}</span>
	</span>
	<!-- THE FOOTER IS ONE LINE: WHO MADE IT ON THE LEFT, THE AREA ON THE RIGHT, NEVER WRAPPING -->
	<span class="flex items-center justify-between gap-2.5 text-xs text-muted">
		<!-- THE SAME AVATAR AS THE TOP BAR, AND THE NAME -->
		{#if creator}
			<span class="inline-flex max-w-[65%] shrink-0 items-center gap-2" data-testid="item-creator">
				<Avatar name={creator.name} userId={creator.userId} v={creator.v} size={24} />
				<span class="truncate font-medium text-ink">{creator.name}</span>
			</span>
		{:else}
			<!-- KEEPS THE AREA CHIP ON THE RIGHT WHEN NO ONE IS SHOWN -->
			<span aria-hidden="true"></span>
		{/if}
		<!-- THE CHIP GIVES WAY FIRST, SO THE MAKER'S NAME KEEPS ABOUT 5REM -->
		<span
			class="min-w-0 truncate rounded-md bg-raised px-1.5 font-medium whitespace-nowrap"
			title={`${row.stream}/${row.scope}`}>{row.stream}/{row.scope}</span
		>
	</span>
	<!-- EACH RUNNING SESSION IS ONE FULL-WIDTH STRIP UNDER THE FOOTER, STACKED -->
	{#if running.length > 0}
		<span class="flex flex-col gap-1.5" data-testid="item-running">
			{#each running as r (r.sessionId)}<RunningBadge
					block
					tool={r.tool}
					title={r.title}
					phase={r.phase ?? undefined}
					staleMinutes={r.staleMinutes}
					mockupUnread={r.mockupUnread}
					reviewIdle={r.reviewIdle}
					waiting={r.waiting}
				/>{/each}
		</span>
	{/if}
{/snippet}

<!-- ONE ITEM, AS A LIST ROW OR A BOARD CARD. REFERENCE, TITLE, STATUS, A PROGRESS RING AND WHO IS RUNNING IT -->
{#if compact}
	<!-- THE BUTTON IS A SIBLING OF THE LINK, NEVER INSIDE IT, SO A CLICK ON IT CANNOT OPEN THE ITEM OR START A DRAG -->
	<div class="group relative">
		{#if isMaster}
			<!-- A MASTER IS ONE CARD: THE PLAN CARD, THEN A FOOT WITH ITS CHILD PLANS. THE FOOT IS NOT PART OF THE LINK -->
			<div
				class="relative overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-muted"
				data-testid="master-card"
			>
				<!-- STATUS RAIL -->
				<span
					class={cn('absolute inset-y-0 left-0 w-[3px]', STATUS_STYLE[row.status].rail)}
					aria-hidden="true"
				></span>
				<a
					{href}
					use:draggable={{ id: row.ref, disabled: !dragEnabled }}
					data-testid="item-card"
					class="flex flex-col gap-2.5 py-3.5 pr-3.5 pl-4.5"
					data-card
				>
					{@render cardBody()}
				</a>
				<MasterFoot {row} {href} />
			</div>
		{:else}
			<a
				{href}
				use:draggable={{ id: row.ref, disabled: !dragEnabled }}
				data-testid="item-card"
				class="group relative flex flex-col gap-2.5 overflow-hidden rounded-xl border border-line bg-surface py-3.5 pr-3.5 pl-4.5 transition-colors hover:border-muted"
				data-card
			>
				<!-- STATUS RAIL -->
				<span
					class={cn('absolute inset-y-0 left-0 w-[3px]', STATUS_STYLE[row.status].rail)}
					aria-hidden="true"
				></span>
				{@render cardBody()}
			</a>
		{/if}
		{#if onContinue}
			<!-- JUST THE ICON, SMALL, AND ONLY WHEN THE POINTER IS ON THE CARD OR THE BUTTON HAS FOCUS. A TOUCH SCREEN HAS NO HOVER, SO IT IS ALWAYS THERE. THE HIT AREA IS 44 PX ON A PHONE -->
			<button
				type="button"
				onclick={() => onContinue(row)}
				aria-label={`Resume ${row.ref} with a coding tool`}
				title="Resume with a coding tool"
				data-testid="card-continue"
				class="absolute top-2 right-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink opacity-0 shadow-[var(--elev-1)] transition-[opacity,background-color,border-color] duration-150 group-focus-within:opacity-100 group-hover:opacity-100 hover:border-muted hover:bg-raised focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent motion-reduce:transition-none max-sm:size-11 max-sm:opacity-100 [@media(hover:none)]:opacity-100"
			>
				<Play size={14} fill="currentColor" aria-hidden="true" />
			</button>
		{/if}
	</div>
{:else}
	<!-- A LIST ROW. FROM sm THE COLUMNS MATCH THE HEADER ABOVE THE LIST (LIST_COLS) AND THE ROW IS 72 PX. BELOW sm IT IS A GRID OF THREE LINES, 96 PX: REFERENCE AND STATUS, TITLE, THEN STEPS, PARENT, RUNNING, MAKER AND TIME -->
	<a
		{href}
		data-testid="item-row"
		data-row
		class={cn(
			'grid h-full grid-cols-[minmax(0,1fr)_auto] content-center gap-x-3 gap-y-1 overflow-hidden border-b border-line py-2 hover:bg-raised max-sm:py-1.5 sm:flex sm:items-center',
			LIST_LINE
		)}
	>
		<span
			class={cn(
				'font-mono text-xs leading-4 [overflow-wrap:anywhere] text-muted max-sm:col-start-1 max-sm:row-start-1',
				LIST_COLS.ref
			)}>{row.ref}</span
		>
		<span class="flex min-w-0 flex-col max-sm:col-span-2 max-sm:row-start-2 sm:flex-1">
			<span class="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-ink">
				<span class="truncate">{row.title}</span>
				{#if row.visibility === 'private'}<Lock
						size={14}
						class="shrink-0 text-muted"
						aria-label="Private"
					/>{/if}
				{#if row.flags > 0}<TriangleAlert
						size={14}
						class="shrink-0 text-warning"
						aria-label="Needs attention"
					/>{/if}
			</span>
			<!-- ONE LINE ALWAYS: THE STEPS, THE MAKER AND THE TIME KEEP THEIR WIDTH, THE PARENT LINE AND THE RUNNING BADGE GIVE WAY -->
			<span class="flex min-w-0 flex-nowrap items-center gap-x-2 text-xs text-muted">
				<span class="shrink-0 whitespace-nowrap tabular-nums">
					{row.doneSteps} of {row.totalSteps} steps
				</span>
				<!-- A CHILD NAMES ITS MASTER, A MASTER SAYS HOW ITS CHILD PLANS STAND -->
				{#if row.parent}
					<span class="inline-flex min-w-0 items-center gap-1" data-testid="parent-line">
						<CornerDownRight size={14} class="shrink-0" aria-hidden="true" />
						<span class="truncate">{parentLine(row.parent)}</span>
					</span>
				{:else if isMaster}
					<span class="min-w-0 truncate tabular-nums" data-testid="master-line"
						>{childSummary(row.kids ?? [])}</span
					>
				{/if}
				<!-- A PHONE SHOWS ONE RUNNING BADGE, CLIPPED TO ONE LINE, SO THE ROW KEEPS ITS 96 PX -->
				{#if running.length > 0}
					<span class="flex max-h-6 min-w-0 items-center gap-1.5 overflow-hidden">
						{#each running as r, i (r.sessionId)}
							<span class={cn('flex min-w-0', i > 0 && 'max-sm:hidden')}
								><RunningBadge
									tool={r.tool}
									title={r.title}
									phase={r.phase ?? undefined}
									staleMinutes={r.staleMinutes}
									mockupUnread={r.mockupUnread}
									reviewIdle={r.reviewIdle}
									waiting={r.waiting}
								/></span
							>
						{/each}
					</span>
				{/if}
				<!-- BELOW xl THE MADE BY COLUMN IS HIDDEN, SO THE NAME SITS IN THIS LINE -->
				{#if creator}
					<!-- A CHILD OR A MASTER ALSO SAYS WHERE IT BELONGS HERE, SO ITS MAKER IS THE PICTURE ALONE -->
					<span
						class={cn(
							'inline-flex max-w-40 items-center gap-1.5 xl:hidden',
							row.parent || isMaster ? 'shrink-0' : 'min-w-14'
						)}
						title={creator.name}
					>
						<span class="inline-flex shrink-0">
							<Avatar name={creator.name} userId={creator.userId} v={creator.v} size={24} />
						</span>
						<span
							class={cn(
								'truncate font-medium whitespace-nowrap text-ink',
								(row.parent || isMaster) && 'sr-only'
							)}>{creator.name}</span
						>
					</span>
				{/if}
				<!-- ON A PHONE THE UPDATED COLUMN IS HIDDEN, SO THE TIME SITS AT THE END OF THIS LINE -->
				<span class="ml-auto shrink-0 whitespace-nowrap sm:hidden">{ago(row.lastActivityAt)}</span>
			</span>
		</span>
		<!-- THE STATUS COLUMN. IN A LIST ROW THE REVIEWS PART SITS UNDER THE STATUS, WHERE THE COLUMN HAS ROOM, SO THE ROW KEEPS ITS 72 PX. ON A PHONE IT SITS BESIDE THE STATUS ON THE FIRST LINE -->
		<span
			class={cn(
				'flex flex-col gap-1 max-sm:col-start-2 max-sm:row-start-1 max-sm:flex-row max-sm:items-center max-sm:gap-2',
				LIST_COLS.status
			)}
		>
			<span class="flex items-center gap-2 text-xs font-medium whitespace-nowrap text-ink">
				<span
					class={cn('size-2 shrink-0 rounded-full', STATUS_STYLE[row.status].dot)}
					aria-hidden="true"
				></span>
				{statusLabel(row.status)}
			</span>
			{#if row.reviews?.length}
				<span class="flex items-center gap-1.5 text-xs text-muted" data-testid="row-reviews">
					{@render reviewIcons()}
				</span>
			{/if}
		</span>
		<span class={cn('flex items-center gap-2.5', LIST_COLS.progress)}>
			<Progress
				value={row.percent}
				label={`${row.ref} progress`}
				fill={STATUS_STYLE[row.status].rail}
			/>
			<span
				class="w-10 shrink-0 text-right text-xs font-semibold whitespace-nowrap text-ink tabular-nums"
				>{row.percent}%</span
			>
		</span>
		<span class={cn('truncate text-xs text-muted', LIST_COLS.area)}>{row.stream}/{row.scope}</span>
		<!-- MADE BY COLUMN -->
		<span class={cn('flex items-center gap-2 text-xs font-medium text-ink', LIST_COLS.by)}>
			{#if creator}
				<Avatar name={creator.name} userId={creator.userId} v={creator.v} size={24} />
				<span class="truncate">{creator.name}</span>
			{/if}
		</span>
		<span class={cn('text-xs whitespace-nowrap text-muted', LIST_COLS.updated)}
			>{ago(row.lastActivityAt)}</span
		>
	</a>
{/if}

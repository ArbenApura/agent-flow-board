<script lang="ts">
	// IMPORTED TYPES
	import type { ReviewKind, ReviewState } from '#lib/shared/reviews.js';
	// IMPORTED CONSTANTS
	import { REVIEW_NAMES } from '#lib/shared/reviews.js';
	// IMPORTED MODULES
	import { ago } from '#lib/board/status.js';
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import CodeXml from '@lucide/svelte/icons/code-xml';
	import GalleryThumbnails from '@lucide/svelte/icons/gallery-thumbnails';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
	// IMPORTED COMPONENTS
	import Button from '#lib/ui/Button.svelte';
	import Popover from '#lib/ui/Popover.svelte';

	// -- REQUIRED PROPS -- //

	let {
		reviews,
		canRun = false,
		onrun
	}: {
		/** The reviews that ran, in the order Plan, Code, Mockup, Screens, as the item read answers them (AFB-20261128-1233). */
		reviews: {
			kind: ReviewKind;
			state: ReviewState;
			at: string | Date;
			critics: number;
			found: number;
			fixed: number;
			open: number;
			advisory: number;
			/** Written by an agent: shown as plain text only. */
			summary: string;
			mockupVersion: number | null;
			mockupCurrent: number | null;
		}[];
		/** A writer on a plan that is not COMPLETED or REMOVED may run a review again. */
		canRun?: boolean;
		/** Opens the Continue with dialog with `/flow-critic <kind> REF`. */
		onrun?: (kind: ReviewKind) => void;
	} = $props();

	// -- CONSTANTS -- //

	/** One icon per kind, the same as the plan's own tabs, and code-xml for Code. */
	const KIND_ICON: Record<ReviewKind, typeof ListChecks> = {
		plan: ListChecks,
		code: CodeXml,
		mockup: PanelsTopLeft,
		screens: GalleryThumbnails
	};
	const TONE: Record<ReviewState, string> = {
		clean: 'text-success',
		open: 'text-warning',
		stale: 'text-muted'
	};
	/** What changed since a review, in the line of a stale popover. */
	const CHANGED: Record<ReviewKind, string> = {
		plan: 'Steps were added after this review',
		code: 'A step was done after this review',
		mockup: 'The mockup has a newer version',
		screens: 'New screens were pushed after this review'
	};

	// -- STATES -- //

	let openKind = $state<ReviewKind | null>(null);

	// -- FUNCTIONS -- //

	const day = (at: string | Date) =>
		new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
	const fullDay = (at: string | Date) =>
		new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

	function ariaOf(r: (typeof reviews)[number]) {
		const name = REVIEW_NAMES[r.kind];
		if (r.state === 'open') return `${name} review: ${r.open} left for you, ${day(r.at)}`;
		if (r.state === 'stale') return `${name} review: changed since, ${day(r.at)}`;
		return `${name} review: clean, ${day(r.at)}`;
	}

	/** The versions a stale mockup mark names: ` (v3, reviewed v2)`. Empty for any other kind. */
	function versions(r: (typeof reviews)[number]) {
		if (r.kind !== 'mockup' || !r.mockupVersion) return '';
		return r.mockupCurrent && r.mockupCurrent > r.mockupVersion
			? ` (v${r.mockupCurrent}, reviewed v${r.mockupVersion})`
			: ` (reviewed v${r.mockupVersion})`;
	}

	function statusOf(r: (typeof reviews)[number]) {
		if (r.state === 'open') return `${r.open} left for you`;
		return r.state === 'stale' ? 'Changed since this review' : 'Clean';
	}
</script>

<!-- THE REVIEWS LINE. UNDER THE PERCENT FROM SM UP, A FULL WIDTH ROW OF THE BAND ON A PHONE. NOTHING AT ALL WHEN NO REVIEW RAN -->
{#if reviews.length > 0}
	<div
		class="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:basis-full"
		data-testid="review-marks"
	>
		<span class="text-xs font-medium text-muted">Reviews</span>
		{#each reviews as r (r.kind)}
			{@const Icon = KIND_ICON[r.kind]}
			<Popover
				bind:open={() => openKind === r.kind, (v) => (openKind = v ? r.kind : null)}
				placement="bottom-start"
				label={`${REVIEW_NAMES[r.kind]} review`}
				class="w-72"
			>
				{#snippet trigger({ props, toggle })}
					<!-- A QUIET CHIP: A 1 PX BORDER THAT DARKENS ON HOVER AND WHILE OPEN, LIKE A BOARD CARD. AN INVISIBLE ::AFTER TAKES THE HIT AREA TO 44 PX -->
					<button
						type="button"
						{...props}
						onclick={toggle}
						aria-label={ariaOf(r)}
						data-testid={`review-mark-${r.kind}`}
						class="press relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface pr-2.5 pl-2 text-xs font-medium text-ink transition-colors after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] hover:border-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-expanded:border-muted motion-reduce:transition-none"
					>
						{@render stateIcon(Icon, r.state)}
						<span>{REVIEW_NAMES[r.kind]}</span>
						{#if r.state === 'open'}
							<span
								class="-mr-1 rounded-full bg-warning-soft px-1.5 text-badge font-semibold text-warning tabular-nums"
								>{r.open}</span
							>
						{/if}
					</button>
				{/snippet}
				{#snippet children({ close })}
					<div class="flex flex-col gap-3 px-2.5 pt-2 pb-2.5" data-testid="review-popover">
						<div class="flex flex-col">
							<p class="text-sm font-semibold text-ink">{REVIEW_NAMES[r.kind]} review</p>
							<p class="text-xs text-muted">{statusOf(r)}</p>
						</div>
						{#if r.state === 'stale'}
							<p class="flex items-start gap-2 text-xs text-ink">
								<span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"
								></span>
								<span>{CHANGED[r.kind]}{versions(r)}</span>
							</p>
						{/if}
						<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
							<dt class="text-muted">When</dt>
							<dd class="min-w-0 text-ink tabular-nums">{fullDay(r.at)}, {ago(r.at)}</dd>
							<dt class="text-muted">Critics</dt>
							<dd class="min-w-0 text-ink tabular-nums">{r.critics}</dd>
							<dt class="text-muted">Found</dt>
							<dd class="min-w-0 text-ink tabular-nums">
								{r.found} blocking, {r.advisory} advisory
							</dd>
							<dt class="text-muted">Fixed</dt>
							<dd class="min-w-0 text-ink tabular-nums">{r.fixed}</dd>
							<dt class="text-muted">Left for you</dt>
							<dd class="min-w-0 text-ink tabular-nums">{r.open}</dd>
						</dl>
						{#if r.summary}
							<!-- Agent-written text, rendered as plain text and never as markup -->
							<p class="text-xs [overflow-wrap:anywhere] text-ink">{r.summary}</p>
						{/if}
					</div>
					{#if canRun && onrun}
						<div class="border-t border-line p-1.5">
							<Button
								class="w-full"
								onclick={() => {
									close();
									onrun(r.kind);
								}}
								data-testid={`review-run-${r.kind}`}>Run this review</Button
							>
						</div>
					{/if}
				{/snippet}
			</Popover>
		{/each}
	</div>
{/if}

<!-- THE KIND ICON IN ITS STATE COLOUR. A STALE ONE CARRIES A 6 PX WARNING DOT AT ITS TOP RIGHT -->
{#snippet stateIcon(Icon: typeof ListChecks, state: ReviewState)}
	{#if state === 'stale'}
		<span class="relative inline-flex shrink-0">
			<Icon size={14} class={cn('shrink-0', TONE[state])} aria-hidden="true" />
			<span class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning" aria-hidden="true"
			></span>
		</span>
	{:else}
		<Icon size={14} class={cn('shrink-0', TONE[state])} aria-hidden="true" />
	{/if}
{/snippet}

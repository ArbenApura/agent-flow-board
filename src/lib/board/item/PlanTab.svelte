<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { ItemView, TabEnv } from '#lib/board/item/types.js';
	// IMPORTED ENVS
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	// IMPORTED DEP-MODULES
	import { tick } from 'svelte';
	// IMPORTED MODULES
	import { ApiError, api, newKey } from '#lib/board/api.js';
	import { createOptimistic } from '#lib/board/optimistic.svelte.js';
	import ProgressRing from '#lib/ui/ProgressRing.svelte';
	import StateMark from '#lib/board/item/StateMark.svelte';
	import TabCard from '#lib/board/item/TabCard.svelte';
	import RunningBadge from '#lib/ui/RunningBadge.svelte';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import SegmentedControl from '#lib/ui/SegmentedControl.svelte';
	import { toast } from '#lib/ui/toast.svelte.js';
	// IMPORTED DEP-COMPONENTS
	import ArrowDown from '@lucide/svelte/icons/arrow-down';

	// -- TYPES -- //

	type Row = {
		id: string;
		key: string;
		text: string;
		state: string;
		reason?: string | null;
		files?: string[];
	};

	// -- REQUIRED PROPS -- //

	let { detail, env }: { detail: ItemView; env: TabEnv } = $props();

	// -- CONSTANTS -- //

	const SHOW_OPTIONS = [
		{ value: 'all', label: 'All steps' },
		{ value: 'open', label: 'Open steps' }
	];

	// -- STATES -- //

	/** The state a click asked for, by step id, shown at once while the server answers (optimistic update). */
	const optimistic = createOptimistic();
	/** The open or closed choice of each phase card, by phase id, so "Jump to next step" can open one. */
	let collapsedBy = $state<Record<string, boolean>>({});

	// -- REACTIVE STATES -- //

	const show = $derived(page.url.searchParams.get('show') === 'open' ? 'open' : 'all');
	// Every state comes through the optimistic holder, so a click shows at once: the counts, the "Up next" row and the filter all follow it
	const phases = $derived(
		detail.phases.map((ph) => {
			const rows: Row[] = ph.steps.map((s) => ({
				...s,
				state: optimistic.stateOf(s.id, s.state)
			}));
			const open = rows.filter((r) => r.state === 'open');
			// The filter follows what the server says is open, so a ticked step keeps its row until the server confirms it; the tick shows in the row itself
			const openOnServer = new Set(ph.steps.filter((s) => s.state === 'open').map((s) => s.id));
			return {
				ph,
				rows,
				done: rows.filter((r) => r.state === 'done').length,
				// Waived and superseded steps are not counted, the same as the item's own total, so a finished phase reads full
				counted: rows.filter((r) => r.state === 'done' || r.state === 'open').length,
				skipped: rows.filter((r) => r.state === 'waived' || r.state === 'superseded').length,
				// A phase is finished when it has steps and none of them is open
				finished: rows.length > 0 && open.length === 0,
				shown: show === 'open' ? rows.filter((r) => openOnServer.has(r.id)) : rows
			};
		})
	);
	const shownPhases = $derived(show === 'open' ? phases.filter((p) => p.shown.length > 0) : phases);
	const next = $derived(phases.flatMap((p) => p.rows).find((r) => r.state === 'open') ?? null);
	const totalSteps = $derived(phases.reduce((n, p) => n + p.counted, 0));
	const doneSteps = $derived(phases.reduce((n, p) => n + p.done, 0));

	// -- REACTIVE STATEMENTS -- //

	// Lets go of a held tick once the server data carries the same value
	$effect(() => {
		const server: Record<string, string> = {};
		for (const ph of detail.phases) for (const s of ph.steps) server[s.id] = s.state;
		optimistic.confirm(server);
	});

	// -- FUNCTIONS -- //

	/** Ticks or unticks a step by hand, the one plan write a person has (AFB-20261220-0325). */
	async function toggle(s: Row) {
		const to = s.state === 'done' ? 'open' : 'done';
		const token = optimistic.start(s.id, to);
		let moved: { to: string } | undefined;
		try {
			const r = await api<{ statusChanges?: { to: string }[] }>(
				env.org,
				`/items/${detail.item.ref}/record`,
				{ body: { marks: [{ key: s.key, mark: to }] }, key: newKey() }
			);
			moved = r.statusChanges?.at(-1);
		} catch (e) {
			optimistic.fail(s.id, token);
			toast.error(e instanceof ApiError ? e.message : 'That change was not saved.');
			return;
		}
		// The save is done. The box shows the new state with no spinner until the refetch shows it, and a failed refetch is not a failed save
		optimistic.settle(s.id, token);
		toast.success(moved ? `Step saved. Status moved to ${moved.to.toLowerCase()}.` : 'Step saved.');
		await env.onchanged().catch(() => undefined);
	}

	/** The filter lives in the address so a link keeps it, and it replaces the entry so Back does not step through it. */
	function setShow(value: string) {
		const url = new URL(page.url.href);
		if (value === 'open') url.searchParams.set('show', 'open');
		else url.searchParams.delete('show');
		void goto(url, { replace: true, reset: false });
	}

	/** Opens the phase that holds the next open step, then scrolls to it. */
	async function jump() {
		const target = next;
		if (!target) return;
		const owner = phases.find((p) => p.rows.some((r) => r.id === target.id));
		if (owner) collapsedBy[owner.ph.id] = false;
		await tick();
		document.getElementById(`step-${target.id}`)?.scrollIntoView({
			block: 'center',
			behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
		});
	}
</script>

<!-- ONE ROW FOR A STEP -->
{#snippet row(s: Row, testid: string, isNext: boolean)}
	<li
		id={testid === 'step' ? `step-${s.id}` : undefined}
		class="group flex min-h-12 scroll-mt-[131px] items-start gap-3 border-b border-line px-4 py-3 last:border-b-0 max-sm:px-3.5 2xl:scroll-mt-[73px] {isNext
			? 'bg-raised'
			: ''}"
		data-row
		data-testid={testid}
		data-state={s.state}
	>
		<StateMark
			state={s.state}
			label={`${s.key} ${s.text}`}
			saving={optimistic.saving(s.id)}
			onclick={env.canWrite && (s.state === 'open' || s.state === 'done')
				? () => toggle(s)
				: undefined}
			class="mt-0.5"
		/>
		<span
			class="min-w-10 shrink-0 rounded-[6px] px-2 py-0.5 text-center font-mono text-xs text-muted tabular-nums {isNext
				? 'bg-surface'
				: 'bg-raised'}">{s.key}</span
		>
		<!-- ON NARROW PHONES, TRAILING BADGES AND ACTIONS WRAP BENEATH STEP TEXT INSTEAD OF CRUSHING IT -->
		<div class="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
			<span class="flex min-w-44 flex-1 flex-col gap-0.5">
				<span
					class="text-sm break-words {s.state === 'done' || s.state === 'superseded'
						? 'text-muted'
						: 'text-ink'} {s.state === 'done' ? 'line-through' : ''} {isNext ? 'font-medium' : ''}"
					>{s.text}</span
				>
				<!-- A WAIVED STEP SAYS WHY UNDER ITS TEXT, SO A LONG REASON DOES NOT SQUEEZE THE ROW -->
				{#if s.state === 'waived'}
					<span class="text-xs break-words text-warning"
						>waived{s.reason ? `, ${s.reason}` : ''}</span
					>
				{/if}
			</span>
			{#if isNext || s.state === 'superseded'}
				<span class="flex shrink-0 flex-wrap items-center gap-2">
					{#if isNext}<Badge class="bg-surface ring-1 ring-line">Up next</Badge>{/if}
					{#if s.state === 'superseded'}
						<Badge>superseded</Badge>
					{/if}
				</span>
			{/if}
		</div>
	</li>
{/snippet}

<div class="flex flex-col gap-6" data-testid="plan-tab">
	{#if detail.phases.length === 0}
		<EmptyState
			kind="plan"
			title="This item has no phases yet"
			text="A plan is phases with steps. The agent that plans or builds this records it here."
		/>
	{:else}
		<!-- WHAT TO SHOW AND WHERE TO GO NEXT -->
		<div class="flex flex-wrap items-center justify-between gap-3">
			<SegmentedControl
				label="Which steps to show"
				options={SHOW_OPTIONS}
				value={show}
				onchange={setShow}
			/>
			<div class="flex flex-wrap items-center gap-3">
				<span class="text-sm whitespace-nowrap text-muted tabular-nums"
					>{doneSteps} of {totalSteps} steps done</span
				>
				{#if next}
					<Button size="sm" onclick={jump} data-testid="jump-next"
						><ArrowDown size={14} aria-hidden="true" /> Jump to next step</Button
					>
				{/if}
			</div>
		</div>
	{/if}

	{#if show === 'open' && phases.length > 0 && shownPhases.length === 0}
		<EmptyState
			kind="plan"
			title="All steps are done"
			text="Nothing is open in this plan. Switch to all steps to see them."
		/>
	{/if}

	{#each shownPhases as p (p.ph.id)}
		{@const ph = p.ph}
		{@const phaseRunning = detail.running.filter((r) => r.phase === ph.key)}
		<TabCard
			collapsible
			startCollapsed={p.finished}
			storageKey={`afb:collapse:${env.org}:${detail.item.id}:phase-${ph.id}`}
			bind:collapsed={() => collapsedBy[ph.id] ?? false, (v) => (collapsedBy[ph.id] = v)}
			role="region"
			aria-label={`Phase ${ph.key}`}
			data-testid="phase"
		>
			{#snippet heading()}
				<!-- ONE RUN OF TEXT, SO A LONG TITLE WRAPS UNDER "PHASE N" ON THE SAME LEFT EDGE -->
				<span class="text-muted">Phase {ph.key}</span>
				<span class="text-ink">{ph.title}</span>
			{/snippet}
			{#snippet meta()}
				{#each phaseRunning as r (r.sessionId)}
					<RunningBadge
						tool={r.tool}
						title={r.title}
						phase={ph.key}
						staleMinutes={r.staleMinutes}
						mockupUnread={r.mockupUnread}
						reviewIdle={r.reviewIdle}
						waiting={r.waiting}
						compact
					/>
				{/each}
				<ProgressRing
					value={p.counted ? (p.done / p.counted) * 100 : p.finished ? 100 : 0}
					label={`Phase ${ph.key} progress`}
					size={28}
				/>
				<span class="shrink-0 text-sm whitespace-nowrap text-muted tabular-nums"
					>{p.done} of {p.counted}{p.skipped ? `, ${p.skipped} waived` : ''}</span
				>
			{/snippet}
			<ul>
				{#each p.shown as s (s.id)}
					{@render row(s, 'step', next?.id === s.id)}
				{/each}
				{#if ph.steps.length === 0}
					<li class="px-4 py-3 text-sm text-muted">No steps in this phase.</li>
				{/if}
			</ul>
		</TabCard>
	{/each}
</div>

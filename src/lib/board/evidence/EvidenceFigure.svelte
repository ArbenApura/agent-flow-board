<script lang="ts">
	// IMPORTED TYPES
	import type { EvidenceMarkKind, EvidenceView } from '#lib/shared/evidence.js';
	// IMPORTED MODULES
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import Hash from '@lucide/svelte/icons/hash';
	import Maximize from '@lucide/svelte/icons/maximize';
	import ZoomIn from '@lucide/svelte/icons/zoom-in';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
	// IMPORTED COMPONENTS
	import MarkLayer from '#lib/board/pictures/MarkLayer.svelte';
	import Button from '#lib/ui/Button.svelte';
	import ResponsiveModal from '#lib/ui/ResponsiveModal.svelte';

	// -- REQUIRED PROPS -- //

	let { evidence, org }: { evidence: EvidenceView; org: string } = $props();

	// -- CONSTANTS -- //

	// The same fixed status tokens as the Screens tab (never the accent: a status never uses it)
	const KINDS: Record<
		EvidenceMarkKind,
		{ word: string; line: string; ring: string; soft: string }
	> = {
		bug: {
			word: 'Bug',
			line: 'border-warning',
			ring: 'var(--warning)',
			soft: 'bg-warning-soft/60'
		},
		note: { word: 'Note', line: 'border-info', ring: 'var(--info)', soft: 'bg-info-soft/60' },
		ok: {
			word: 'OK',
			line: 'border-success',
			ring: 'var(--success)',
			soft: 'bg-success-soft/60'
		}
	};
	// Rows shown before the rest sits behind a button
	const ROWS_SHOWN = 5;
	const MIN_ZOOM = 0.25;
	const MAX_ZOOM = 8;
	// Room kept round the picture in the viewer, in pixels (16 on each side)
	const VIEW_PAD = 32;

	// -- STATES -- //

	let failed = $state(false);
	let expanded = $state(false);
	let hot = $state<string | null>(null);
	let viewing = $state(false);
	let zoom = $state(1);
	let markersOn = $state(true);
	let areaWidth = $state(0);
	let areaHeight = $state(0);

	// -- REACTIVE STATES -- //

	const src = $derived(`/${org}/attachment/${evidence.id}`);
	const marks = $derived([...evidence.marks].sort((a, b) => a.n - b.n));
	const listed = $derived(expanded ? marks : marks.slice(0, ROWS_SHOWN));
	const boxes = $derived(
		marks.map((m) => ({
			key: String(m.n),
			n: m.n,
			left: (m.x / evidence.pixelWidth) * 100,
			top: (m.y / evidence.pixelHeight) * 100,
			width: (m.w / evidence.pixelWidth) * 100,
			height: (m.h / evidence.pixelHeight) * 100,
			line: KINDS[m.kind].line,
			ring: KINDS[m.kind].ring,
			soft: KINDS[m.kind].soft
		}))
	);
	// The picture fitted whole into the viewer, never enlarged past its own pixels; zoom is a multiple of that
	const fitScale = $derived(
		areaWidth > 0 && areaHeight > 0
			? Math.min(
					1,
					(areaWidth - VIEW_PAD) / evidence.pixelWidth,
					(areaHeight - VIEW_PAD) / evidence.pixelHeight
				)
			: 1
	);
	const viewWidth = $derived(Math.max(1, evidence.pixelWidth * fitScale * zoom));
	const percent = $derived(Math.round(fitScale * zoom * 100));

	// -- FUNCTIONS -- //

	function openViewer() {
		zoom = 1;
		viewing = true;
	}

	function closeViewer() {
		viewing = false;
		hot = null;
	}

	function zoomBy(factor: number) {
		zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor));
	}

	/** Keys inside the open viewer: plus and minus zoom, 0 fits, M shows or hides the markers. Escape is the modal's own. */
	function onKey(e: KeyboardEvent) {
		if (!viewing || e.ctrlKey || e.metaKey || e.altKey) return;
		const t = e.target;
		if (t instanceof HTMLElement && t.matches('input, textarea, select, [contenteditable]')) return;
		if (e.key === '+' || e.key === '=') zoomBy(1.25);
		else if (e.key === '-') zoomBy(0.8);
		else if (e.key === '0') zoom = 1;
		else if (e.key === 'm' || e.key === 'M') markersOn = !markersOn;
		else return;
		e.preventDefault();
	}
</script>

<svelte:window onkeydown={onKey} />

<!-- AN EVIDENCE PICTURE WITH ITS NUMBERED MARKERS. THE CAPTION AND THE MARKER TEXT ARE WRITTEN BY AN AGENT, SO THEY ARE PLAIN TEXT ONLY -->
<figure class="my-3 flex flex-col gap-2" data-testid="evidence-figure">
	{#if failed}
		<p class="text-sm [overflow-wrap:anywhere] text-muted" data-testid="evidence-missing">
			Picture not available{evidence.caption ? `: ${evidence.caption}` : ''}
		</p>
	{:else}
		<!-- THE BOX HAS THE PICTURE'S OWN SIZE FROM THE START, SO THE PAGE DOES NOT JUMP WHEN IT LOADS. THE RATIO AND THE WIDTH ARE RUNTIME DATA -->
		<div
			class="relative w-full overflow-hidden rounded-md border border-line bg-raised"
			style="aspect-ratio: {evidence.pixelWidth} / {evidence.pixelHeight}; max-width: {evidence.pixelWidth}px;"
		>
			<button
				type="button"
				class="block size-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
				aria-label="Open the picture full size"
				onclick={openViewer}
			>
				<img
					{src}
					alt={evidence.caption}
					class="block size-full max-w-none rounded-none"
					loading="lazy"
					decoding="async"
					onerror={() => (failed = true)}
				/>
			</button>
			{#if boxes.length}
				<MarkLayer {boxes} {hot} onhot={(key) => (hot = key)} testid="evidence-markers" />
			{/if}
		</div>
		{#if evidence.caption}
			<figcaption class="text-sm [overflow-wrap:anywhere] text-muted">
				{evidence.caption}
			</figcaption>
		{/if}
		{#if marks.length}
			<!-- THE FIGURE SITS INSIDE .md, WHOSE UNLAYERED ul RULE (BULLETS AND AN INDENT) BEATS PLAIN UTILITIES, SO THESE ARE IMPORTANT -->
			<ul class="flex list-none! flex-col p-0!" data-testid="evidence-marks">
				{#each listed as m (m.n)}
					{@const key = String(m.n)}
					<li>
						<button
							type="button"
							class={cn(
								'flex min-h-11 w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-2.5 text-left text-sm transition-colors duration-150 hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent motion-reduce:transition-none',
								hot === key && 'bg-raised'
							)}
							onpointerenter={() => (hot = key)}
							onpointerleave={() => (hot = null)}
							onfocus={() => (hot = key)}
							onblur={() => (hot = null)}
							onclick={openViewer}
						>
							<span
								class={cn(
									'shrink-0 rounded-full border bg-surface px-1.5 text-badge font-semibold text-ink [font-variant-numeric:tabular-nums]',
									KINDS[m.kind].line
								)}>{m.n}</span
							>
							<span class="min-w-0 [overflow-wrap:anywhere]">
								<span class="font-semibold text-ink">{KINDS[m.kind].word}</span>
								<span class="text-muted">{m.text}</span>
							</span>
						</button>
					</li>
				{/each}
			</ul>
			{#if marks.length > ROWS_SHOWN && !expanded}
				<button
					type="button"
					class="min-h-11 w-fit cursor-pointer rounded-lg px-3 text-sm font-medium text-ink hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
					onclick={() => (expanded = true)}>Show all {marks.length}</button
				>
			{/if}
		{/if}
	{/if}
</figure>

<!-- THE FULL SIZE VIEWER. MOUNTED WITH open, NEVER INSIDE AN {#if}. THE PICTURE IS SCALED BY ITS WIDTH INSIDE A SCROLL AREA, SO PANNING IS SCROLLING -->
<ResponsiveModal
	open={viewing}
	onclose={closeViewer}
	title={evidence.caption || 'Evidence picture'}
	size="full"
	flush
>
	<div class="flex min-w-0 flex-1 flex-col">
		<div
			role="toolbar"
			aria-label="Zoom"
			class="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-surface p-1"
		>
			<Button variant="subtle" iconOnly aria-label="Zoom out" onclick={() => zoomBy(0.8)}>
				<ZoomOut size={18} aria-hidden="true" />
			</Button>
			<span class="min-w-14 text-center text-sm font-medium [font-variant-numeric:tabular-nums]"
				>{percent}%</span
			>
			<Button variant="subtle" iconOnly aria-label="Zoom in" onclick={() => zoomBy(1.25)}>
				<ZoomIn size={18} aria-hidden="true" />
			</Button>
			<Button variant="subtle" class="max-sm:min-w-11 max-sm:px-0" onclick={() => (zoom = 1)}>
				<Maximize size={16} aria-hidden="true" />
				<span class="max-sm:sr-only">Fit</span>
			</Button>
			{#if boxes.length}
				<Button
					variant="subtle"
					iconOnly
					aria-pressed={markersOn}
					aria-label={markersOn ? 'Hide markers' : 'Show markers'}
					class="aria-pressed:bg-accent-soft aria-pressed:text-accent-text"
					onclick={() => (markersOn = !markersOn)}
				>
					<Hash size={18} aria-hidden="true" />
				</Button>
			{/if}
		</div>
		<div
			bind:clientWidth={areaWidth}
			bind:clientHeight={areaHeight}
			class="flex min-h-0 flex-1 overflow-auto bg-raised p-4"
			data-testid="evidence-viewer"
		>
			<!-- THE WIDTH IS THE FITTED WIDTH TIMES THE ZOOM, A RUNTIME VALUE -->
			<div
				class="relative m-auto shrink-0 overflow-hidden rounded-sm border border-line"
				style="width: {viewWidth}px; aspect-ratio: {evidence.pixelWidth} / {evidence.pixelHeight};"
			>
				<img
					{src}
					alt={evidence.caption}
					class="block size-full max-w-none rounded-none"
					draggable="false"
				/>
				{#if markersOn && boxes.length}
					<MarkLayer {boxes} {hot} onhot={(key) => (hot = key)} testid="evidence-markers-full" />
				{/if}
			</div>
		</div>
	</div>
</ResponsiveModal>

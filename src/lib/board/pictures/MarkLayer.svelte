<script lang="ts">
	// IMPORTED MODULES
	import { cn } from '#lib/ui/cn.js';

	// -- TYPES -- //

	// Where a box sits is in percent of its own picture; `line` is the border class, `ring` the CSS colour of the inset outline, `soft` the hover tint class
	type Box = {
		key: string;
		n: number;
		left: number;
		top: number;
		width: number;
		height: number;
		line: string;
		ring: string;
		soft: string;
	};

	// -- REQUIRED PROPS -- //

	let {
		boxes,
		hot,
		onhot,
		zoom = 1,
		cut = '',
		testid = 'screen-markers'
	}: {
		boxes: Box[];
		hot: string | null;
		onhot: (key: string | null) => void;
		zoom?: number;
		cut?: string;
		testid?: string;
	} = $props();

	// -- CONSTANTS -- //

	// The outline is as thick as the compare handle's border, and a box is never drawn smaller than its number badge
	const MARK_LINE = 2;
	const MARK_MIN = 20;

	// -- FUNCTIONS -- //

	/**
	 * Where a box sits, in percent of its own picture: the layer it is drawn in has the same box as that picture, so the box is
	 * stretched, moved and cut exactly as the picture is. The outline width and the smallest size are divided by the zoom, so they keep
	 * their size on screen.
	 */
	function place(b: Box) {
		return `left: ${b.left}%; top: ${b.top}%; width: ${b.width}%; height: ${b.height}%; min-width: ${MARK_MIN / zoom}px; min-height: ${MARK_MIN / zoom}px; box-shadow: inset 0 0 0 ${MARK_LINE / zoom}px ${b.ring};`;
	}
</script>

<!-- NUMBERED OUTLINES IN A LAYER THAT HAS THE PICTURE'S OWN BOX, SO IT IS MOVED, SCALED, STRETCHED AND CUT WITH IT. -->
<!-- THE PLACES, THE OUTLINE WIDTH, THE BADGE SCALE AND THE CUT ARE RUNTIME COORDINATES. THE OUTLINES TAKE NO POINTER, SO DRAGGING AND PINCHING WORK THROUGH THEM -->
<div class="pointer-events-none absolute inset-0" style={cut} data-testid={testid}>
	{#each boxes as b (b.key)}
		<div
			class={cn(
				'absolute transition-colors duration-150 motion-reduce:transition-none',
				hot === b.key && b.soft
			)}
			style={place(b)}
		>
			<!-- THE NUMBER SITS INSIDE THE BOX, SO IT IS NEVER CUT AT THE EDGE OF THE PICTURE, AND KEEPS ITS SIZE AT ANY ZOOM -->
			<span
				class={cn(
					'pointer-events-auto absolute top-0 left-0 origin-top-left rounded-full border bg-surface px-1.5 text-badge font-semibold text-ink [font-variant-numeric:tabular-nums]',
					b.line
				)}
				style="transform: scale({1 / zoom});"
				aria-hidden="true"
				onpointerenter={() => onhot(b.key)}
				onpointerleave={() => onhot(null)}>{b.n}</span
			>
		</div>
	{/each}
</div>

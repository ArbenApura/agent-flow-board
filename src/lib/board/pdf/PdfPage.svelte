<script module lang="ts">
	// -- TYPES -- //

	export type PageMark = { item: number; start: number; end: number; current: boolean };
</script>

<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
	// IMPORTED TYPES
	import type { PdfLib } from '#lib/board/pdf/loadPdf.js';
	// IMPORTED DEP-MODULES
	import { untrack } from 'svelte';
	// IMPORTED MODULES
	import { canvasScale } from '#lib/board/pdf/viewerMath.js';
	// IMPORTED DEP-COMPONENTS
	import ImageOff from '@lucide/svelte/icons/image-off';

	// -- REQUIRED PROPS -- //

	let {
		index,
		total,
		w,
		h,
		zoom,
		image,
		draw,
		lib,
		doc,
		marks,
		revealKey,
		onreveal
	}: {
		/** Zero-based page index. */
		index: number;
		total: number;
		/** The page box in CSS px at the current zoom. */
		w: number;
		h: number;
		zoom: number;
		/** The page picture the bridge made, shown until the canvas is ready, or null when there is none. */
		image: string | null;
		/** True while the page is in view or next to it: only then it holds a canvas and a text layer. */
		draw: boolean;
		lib: PdfLib | null;
		doc: PDFDocumentProxy | null;
		marks: PageMark[];
		/** Changes when the viewer moves to another find match; the page holding it then reveals its mark. */
		revealKey: number;
		onreveal: (el: HTMLElement) => void;
	} = $props();

	// -- CONSTANTS -- //

	// A zoom that is still moving (a pinch, a held key) redraws once it settles
	const REDRAW_DELAY_MS = 140;
	const MARK = 'rounded-[2px] bg-accent/30 text-transparent';
	const MARK_CURRENT = 'rounded-[2px] bg-accent/55 text-transparent outline-2 outline-accent';

	// -- STATES -- //

	let canvasHost = $state<HTMLDivElement>();
	let textHost = $state<HTMLDivElement>();
	let canvasReady = $state(false);
	let renderFailed = $state(false);
	let pictureFailed = $state(false);
	let textReady = $state(false);
	// Only the newest draw may put its canvas on the page; an older one that finishes late is dropped
	let generation = 0;
	let task: RenderTask | null = null;
	let textLayer: InstanceType<PdfLib['TextLayer']> | null = null;
	let lastReveal = -1;

	// -- FUNCTIONS -- //

	/** Frees a canvas's memory at once instead of waiting for the garbage collector (iPhones count it). */
	function release(c: HTMLCanvasElement) {
		c.width = 0;
		c.height = 0;
		c.remove();
	}

	function clearCanvas() {
		generation++;
		task?.cancel();
		task = null;
		if (canvasHost) for (const c of canvasHost.querySelectorAll('canvas')) release(c);
		canvasReady = false;
	}

	function clearText() {
		textLayer?.cancel();
		textLayer = null;
		// The text host is an empty element Svelte never fills; pdf.js owns its children
		// eslint-disable-next-line svelte/no-dom-manipulating
		textHost?.replaceChildren();
		textReady = false;
	}

	async function paint(gen: number, pdf: PDFDocumentProxy, scale: number) {
		try {
			const page = await pdf.getPage(index + 1);
			if (gen !== generation) return;
			const vp = page.getViewport({ scale });
			const s = canvasScale(vp.width, vp.height, window.devicePixelRatio || 1);
			const c = document.createElement('canvas');
			c.width = Math.max(1, Math.floor(vp.width * s));
			c.height = Math.max(1, Math.floor(vp.height * s));
			c.className = 'absolute inset-0 size-full';
			c.setAttribute('aria-hidden', 'true');
			task?.cancel();
			const mine = page.render({
				canvas: c,
				viewport: vp,
				transform: s === 1 ? undefined : [s, 0, 0, s, 0, 0]
			});
			task = mine;
			try {
				await mine.promise;
			} catch (e) {
				release(c);
				// A cancelled draw is a newer one taking over, not a failure
				if (e instanceof Error && e.name === 'RenderingCancelledException') return;
				if (gen === generation) renderFailed = true;
				return;
			}
			if (gen !== generation || !canvasHost) {
				release(c);
				return;
			}
			// The old canvas stays stretched on the page until the sharp one replaces it, so a zoom never flashes blank
			for (const old of canvasHost.querySelectorAll('canvas')) release(old);
			// The canvas host is an empty element Svelte never fills; the drawn canvas is swapped in by hand
			// eslint-disable-next-line svelte/no-dom-manipulating
			canvasHost.append(c);
			canvasReady = true;
			renderFailed = false;
		} catch {
			if (gen === generation) renderFailed = true;
		}
	}

	async function buildText(pdf: PDFDocumentProxy, pdfLib: PdfLib) {
		if (textLayer || !textHost) return;
		const host = textHost;
		try {
			const page = await pdf.getPage(index + 1);
			const content = await page.getTextContent();
			if (!draw || textLayer || host !== textHost) return;
			// Built once at 100 percent: the spans are placed in percent and sized from --total-scale-factor, so a zoom only changes that one value
			const layer = new pdfLib.TextLayer({
				textContentSource: content,
				container: host,
				viewport: page.getViewport({ scale: 1 })
			});
			textLayer = layer;
			await layer.render();
			if (textLayer === layer) textReady = true;
		} catch {
			// No text layer means no selection or find marks on this page; the drawn page still shows
		}
	}

	/** Wraps each find match of this page in a mark inside its text span. Text nodes only: the report text is never parsed as HTML. */
	function applyMarks(): HTMLElement | null {
		const layer = textLayer;
		if (!layer || !textReady) return null;
		const divs = layer.textDivs;
		const items = layer.textContentItemsStr;
		let current: HTMLElement | null = null;
		const byItem: Record<number, PageMark[]> = {};
		for (const m of marks) (byItem[m.item] ??= []).push(m);
		divs.forEach((div, i) => {
			const text = items[i] ?? '';
			const list = byItem[i];
			if (!list) {
				if (div.childElementCount > 0) div.textContent = text;
				return;
			}
			const parts: Node[] = [];
			let at = 0;
			for (const m of list.sort((a, b) => a.start - b.start)) {
				if (m.start < at || m.end > text.length) continue;
				if (m.start > at) parts.push(document.createTextNode(text.slice(at, m.start)));
				const mark = document.createElement('mark');
				mark.className = m.current ? MARK_CURRENT : MARK;
				mark.textContent = text.slice(m.start, m.end);
				if (m.current) current = mark;
				parts.push(mark);
				at = m.end;
			}
			if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
			div.replaceChildren(...parts);
		});
		return current;
	}

	// -- REACTIVE STATEMENTS -- //

	// A new picture address (a rebuilt report) is tried again
	$effect(() => {
		void image;
		pictureFailed = false;
	});

	// A new document starts the page over
	$effect(() => {
		void doc;
		return () => {
			clearCanvas();
			clearText();
			renderFailed = false;
		};
	});

	// The canvas follows the zoom while the page is near the view, and is freed when it leaves
	$effect(() => {
		const pdf = doc;
		const scale = zoom;
		if (!draw || !pdf) {
			clearCanvas();
			return;
		}
		const gen = ++generation;
		// The first draw is at once; a redraw after a zoom waits for the zoom to settle
		const wait = untrack(() => canvasReady) ? REDRAW_DELAY_MS : 0;
		const t = setTimeout(() => void paint(gen, pdf, scale), wait);
		return () => clearTimeout(t);
	});

	// The text layer exists only while the page is near the view
	$effect(() => {
		const pdf = doc;
		const pdfLib = lib;
		if (!draw || !pdf || !pdfLib) {
			clearText();
			return;
		}
		void buildText(pdf, pdfLib);
	});

	// Find marks follow the matches; the page with the current match reveals it once per move
	$effect(() => {
		void marks;
		const key = revealKey;
		if (!textReady) return;
		const current = applyMarks();
		if (current && key !== lastReveal) {
			lastReveal = key;
			onreveal(current);
		}
	});

	// -- LIFECYCLES -- //

	$effect(() => () => {
		clearCanvas();
		clearText();
	});
</script>

<!-- ONE PAGE OF THE REPORT. THE PICTURE SHOWS UNTIL THE SHARP CANVAS IS DRAWN, AND STAYS WHEN THE PAGE CANNOT BE DRAWN -->
<!-- PAGE SIZE IS A RUNTIME COORDINATE FROM THE ZOOM -->
<div
	class="relative shrink-0 overflow-hidden rounded-sm border border-line bg-raised shadow-[var(--elev-1)]"
	style="width: {w}px; height: {h}px;"
	data-page={index + 1}
	data-testid="report-page"
>
	{#if image && !pictureFailed && (!canvasReady || renderFailed)}
		<img
			src={image}
			alt={`Page ${index + 1} of ${total}`}
			loading="lazy"
			draggable="false"
			class="absolute inset-0 size-full object-contain"
			onerror={() => (pictureFailed = true)}
		/>
	{:else if !canvasReady && (!image || pictureFailed)}
		<span
			class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted"
		>
			<ImageOff size={28} aria-hidden="true" />
			{draw && doc && !renderFailed ? `Page ${index + 1}` : 'Picture missing'}
		</span>
	{/if}
	<div bind:this={canvasHost} class="absolute inset-0" aria-hidden="true"></div>
	<!-- THE TEXT LAYER: TRANSPARENT TEXT OVER THE CANVAS, FOR SELECTION AND FIND. ITS RULES ARE THE PDF.JS TEXT LAYER RULES WRITTEN AS TAILWIND, WITH TOKEN COLOURS -->
	<div
		bind:this={textHost}
		data-text-layer
		class="absolute inset-0 z-[1] origin-top-left overflow-clip leading-none [forced-color-adjust:none] [--min-font-size-inv:calc(1/var(--min-font-size,1))] [--text-scale-factor:calc(var(--total-scale-factor)*var(--min-font-size,1))] [text-size-adjust:none] selection:bg-accent/30 selection:text-transparent [&>br]:absolute [&>span]:absolute [&>span]:origin-top-left [&>span]:[transform:rotate(var(--rotate,0deg))_scaleX(var(--scale-x,1))_scale(var(--min-font-size-inv))] [&>span]:cursor-text [&>span]:[font-size:calc(var(--text-scale-factor)*var(--font-height))] [&>span]:whitespace-pre [&>span]:text-transparent [&>span]:select-text"
		style:--total-scale-factor={zoom}
		style:--scale-round-x="1px"
		style:--scale-round-y="1px"
	></div>
</div>

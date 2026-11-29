<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { PDFDocumentProxy } from 'pdfjs-dist';
	// IMPORTED TYPES
	import type { PdfLib } from '#lib/board/pdf/loadPdf.js';
	import type { PageMark } from '#lib/board/pdf/PdfPage.svelte';
	import type { PageSize } from '#lib/board/pdf/viewerMath.js';
	// IMPORTED DEP-MODULES
	import { tick, untrack } from 'svelte';
	// IMPORTED MODULES
	import { focusTrap } from '#lib/actions/focusTrap.js';
	import { lockScroll, unlockScroll } from '#lib/actions/scrollLock.js';
	import { loadPdf } from '#lib/board/pdf/loadPdf.js';
	import {
		ZOOM_PRESETS,
		anchoredScroll,
		clampZoom,
		currentPage,
		findMatches,
		fitPage,
		fitWidth,
		layout,
		stepZoom,
		visibleRange
	} from '#lib/board/pdf/viewerMath.js';
	// IMPORTED DEP-COMPONENTS
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import Maximize from '@lucide/svelte/icons/maximize';
	import Minimize from '@lucide/svelte/icons/minimize';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import Search from '@lucide/svelte/icons/search';
	import X from '@lucide/svelte/icons/x';
	import ZoomIn from '@lucide/svelte/icons/zoom-in';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
	// IMPORTED COMPONENTS
	import PdfPage from '#lib/board/pdf/PdfPage.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Notice from '#lib/ui/Notice.svelte';
	import Select from '#lib/ui/Select.svelte';

	// -- REQUIRED PROPS -- //

	let {
		pdf,
		pageImages,
		pages
	}: {
		/** The same-origin address of the stored PDF; a new address (a rebuilt report) loads it again. */
		pdf: string;
		/** The page pictures the bridge made, one per page, or null where a picture is missing. */
		pageImages: (string | null)[];
		pages: number;
	} = $props();

	// -- TYPES -- //

	type FitMode = 'width' | 'page' | 'custom';

	// -- CONSTANTS -- //

	// An A4 report page at 100 percent, used for the pictures until the PDF says its own sizes
	const A4: PageSize = { w: 794, h: 1123 };
	// Past this the page pictures blur, so the picture fallback stops zooming here
	const PICTURE_MAX_ZOOM = 1.5;
	// The zoom a report opens at when the person has saved none (owner, 2026-11-29)
	const DEFAULT_ZOOM = 1.5;
	// Below this width 150 percent of an A4 page is wider than the screen, so a phone opens at Fit width
	const NARROW_PX = 768;
	// The person's viewer choices, kept in this browser only: the zoom (a number, 'width' or 'page') and the thumbnails switch
	const STORE_KEY = 'afb.reportViewer.v1';

	// -- STATES -- //

	let scroller = $state<HTMLDivElement>();
	let lib = $state<PdfLib | null>(null);
	let doc = $state.raw<PDFDocumentProxy | null>(null);
	let loading = $state(true);
	let failed = $state(false);
	let sizes = $state.raw<PageSize[]>([]);
	let zoom = $state(DEFAULT_ZOOM);
	let mode = $state<FitMode>('custom');
	// True once the saved choices are read, so the first save never overwrites them with the defaults
	let restored = $state(false);
	let viewW = $state(0);
	let viewH = $state(0);
	let scrollTop = $state(0);
	let revealKey = $state(0);
	let findInput = $state<HTMLInputElement>();
	let query = $state('');
	let matchIndex = $state(0);
	// The text of every page, item by item, read once when Find first opens; null until then
	let texts = $state.raw<string[][] | null>(null);
	let readingText = $state(false);
	let showThumbs = $state(true);
	let findOpen = $state(false);
	let full = $state(false);
	// True while the browser's own full screen shows the viewer; false with full set means the layer fallback
	let nativeFull = $state(false);
	// The page field holds what the person types until they press Enter or leave it
	let pageDraft = $state<string | null>(null);
	let card = $state<HTMLDivElement>();
	let rail = $state<HTMLElement>();
	// Thumbnails whose picture did not load, by the address that failed, so a rebuilt report starts clean
	let thumbFailed = $state<Record<string, boolean>>({});
	// A mouse drag that pans the pages: where it started and the scroll it started from
	let pan = $state<{ id: number; x: number; y: number; left: number; top: number } | null>(null);

	// -- REACTIVE STATES -- //

	const pageCount = $derived(doc ? doc.numPages : Math.max(pages, pageImages.length));
	const pageSizes = $derived(
		sizes.length === pageCount ? sizes : Array.from({ length: pageCount }, () => A4)
	);
	const maxZoom = $derived(failed ? PICTURE_MAX_ZOOM : 4);
	const box = $derived(layout(pageSizes, zoom, viewW));
	const current = $derived(currentPage(box, scrollTop, viewH));
	const range = $derived(visibleRange(box, scrollTop, viewH, 1));
	const percent = $derived(Math.round(zoom * 100));
	const presets = $derived(ZOOM_PRESETS.filter((z) => z <= maxZoom));
	// The zoom menu shows the fit mode, a preset, or the exact percent of a pinch as one more choice
	const zoomValue = $derived(
		mode !== 'custom'
			? mode
			: (presets.find((z) => Math.abs(z - zoom) < 0.005)?.toString() ?? 'custom')
	);
	const zoomOptions = $derived([
		{ value: 'width', label: 'Fit width' },
		{ value: 'page', label: 'Fit page' },
		...presets.map((z) => ({ value: z.toString(), label: `${Math.round(z * 100)}%` })),
		...(zoomValue === 'custom' ? [{ value: 'custom', label: `${percent}%` }] : [])
	]);
	const matches = $derived(texts ? findMatches(texts, query) : []);
	const noText = $derived(!!texts && texts.every((items) => items.every((s) => !s.trim())));
	// The find marks of each page; the current match carries its own look
	const marks = $derived.by(() => {
		const out: PageMark[][] = [];
		matches.forEach((m, i) => {
			(out[m.page] ??= []).push({
				item: m.item,
				start: m.start,
				end: m.end,
				current: i === matchIndex
			});
		});
		return out;
	});
	const findStatus = $derived(
		readingText
			? 'Reading the report'
			: noText
				? 'This report has no text to search.'
				: !query.trim()
					? ''
					: matches.length === 0
						? 'No matches'
						: `${matchIndex + 1} of ${matches.length}`
	);
	const live = $derived(`Page ${current + 1} of ${pageCount}, ${percent} percent`);

	// -- FUNCTIONS -- //

	/** The zoom a fit mode asks for in the viewer's current size. */
	function fitted(m: Exclude<FitMode, 'custom'>): number {
		const z = m === 'width' ? fitWidth(pageSizes, viewW) : fitPage(pageSizes, viewW, viewH);
		return Math.min(z, maxZoom);
	}

	/**
	 * Sets the zoom and keeps the point at (ox, oy) of the view where it is; with no point the
	 * centre of the view stays.
	 */
	async function setZoom(next: number, nextMode: FitMode = 'custom', ox?: number, oy?: number) {
		const el = scroller;
		const z = Math.min(clampZoom(next), maxZoom);
		mode = nextMode;
		if (!el || Math.abs(z - zoom) < 0.0005) {
			zoom = z;
			return;
		}
		const from = box;
		const to = layout(pageSizes, z, viewW);
		const at = anchoredScroll(
			from,
			to,
			{ left: el.scrollLeft, top: el.scrollTop },
			ox ?? el.clientWidth / 2,
			oy ?? el.clientHeight / 2
		);
		zoom = z;
		await tick();
		el.scrollTo({ left: at.left, top: at.top });
		scrollTop = el.scrollTop;
	}

	/** Scrolls so a page's top is at the top of the view. */
	function goToPage(i: number) {
		const el = scroller;
		const p = box.pages[Math.max(0, Math.min(pageCount - 1, i))];
		if (!el || !p) return;
		el.scrollTo({ top: p.top - 16 });
		scrollTop = el.scrollTop;
	}

	/** Brings a find mark into the middle of the view, inside the viewer's own scroll only. */
	function reveal(mark: HTMLElement) {
		const el = scroller;
		if (!el) return;
		const r = mark.getBoundingClientRect();
		const v = el.getBoundingClientRect();
		el.scrollTo({
			left: el.scrollLeft + r.left - v.left - (v.width - r.width) / 2,
			top: el.scrollTop + r.top - v.top - (v.height - r.height) / 2
		});
	}

	function onScroll() {
		if (scroller) scrollTop = scroller.scrollTop;
	}

	/** True when the event started on a word of the text layer, where a drag selects text instead of panning. */
	function onText(e: Event): boolean {
		return e.target instanceof Element && !!e.target.closest('[data-text-layer] > span');
	}

	function pointerDown(e: PointerEvent) {
		// Touch scrolls natively; only the main mouse button pans, and never from a word
		if (e.pointerType !== 'mouse' || e.button !== 0 || !scroller || onText(e)) return;
		e.preventDefault();
		scroller.focus({ preventScroll: true });
		scroller.setPointerCapture(e.pointerId);
		pan = {
			id: e.pointerId,
			x: e.clientX,
			y: e.clientY,
			left: scroller.scrollLeft,
			top: scroller.scrollTop
		};
	}

	function pointerMove(e: PointerEvent) {
		if (!pan || pan.id !== e.pointerId || !scroller) return;
		scroller.scrollLeft = pan.left - (e.clientX - pan.x);
		scroller.scrollTop = pan.top - (e.clientY - pan.y);
	}

	function pointerUp(e: PointerEvent) {
		if (pan?.id === e.pointerId) pan = null;
	}

	/** Double click on blank page switches between fit width and 200 percent at the pointer. */
	function doubleClick(e: MouseEvent) {
		if (!scroller || onText(e)) return;
		const r = scroller.getBoundingClientRect();
		const ox = e.clientX - r.left;
		const oy = e.clientY - r.top;
		if (mode === 'width') void setZoom(Math.min(2, maxZoom), 'custom', ox, oy);
		else void setZoom(fitted('width'), 'width', ox, oy);
	}

	function typing(e: KeyboardEvent): boolean {
		const t = e.target;
		return (
			t instanceof HTMLElement &&
			(t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
		);
	}

	function keyDown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (findOpen) {
				e.preventDefault();
				closeFind();
			} else if (full) {
				e.preventDefault();
				toggleFull();
			}
			return;
		}
		if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
			if (!doc) return;
			e.preventDefault();
			openFind();
			return;
		}
		// The browser keeps its own shortcuts, and keys typed into a field stay in the field
		if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
		const last = pageCount - 1;
		const acts: Record<string, () => void> = {
			'+': () => zoomStep(1),
			'=': () => zoomStep(1),
			'-': () => zoomStep(-1),
			'0': () => void setZoom(fitted('width'), 'width'),
			PageDown: () => goToPage(current + 1),
			PageUp: () => goToPage(current - 1),
			Home: () => goToPage(0),
			End: () => goToPage(last)
		};
		const act = acts[e.key];
		if (!act) return;
		e.preventDefault();
		act();
	}

	function pickZoom(v: string) {
		if (v === 'width' || v === 'page') void setZoom(fitted(v), v);
		else if (v !== 'custom') void setZoom(Number(v));
	}

	function zoomStep(dir: 1 | -1) {
		void setZoom(Math.min(stepZoom(zoom, dir), maxZoom));
	}

	async function openFind() {
		findOpen = true;
		await tick();
		findInput?.focus();
		findInput?.select();
		const pdf = doc;
		if (texts || readingText || !pdf) return;
		readingText = true;
		try {
			const all: string[][] = [];
			for (let i = 1; i <= pdf.numPages; i++) {
				const content = await (await pdf.getPage(i)).getTextContent();
				// Same item order as the text layer builds its spans, so a match points at the right span
				all.push(content.items.map((it) => ('str' in it ? it.str : '')));
			}
			if (doc === pdf) texts = all;
			// Words typed while the text was being read are found as soon as it is there
			if (query.trim()) {
				await tick();
				showMatch(0);
			}
		} catch {
			if (doc === pdf) texts = [];
		} finally {
			readingText = false;
		}
	}

	function closeFind() {
		findOpen = false;
		query = '';
		matchIndex = 0;
		scroller?.focus({ preventScroll: true });
	}

	/** Moves to a match: its page scrolls into view, and the page then brings the mark to the middle. */
	function showMatch(i: number) {
		const n = matches.length;
		if (n === 0) return;
		matchIndex = ((i % n) + n) % n;
		const m = matches[matchIndex];
		if (m.page < range[0] + 1 || m.page > range[1] - 1) goToPage(m.page);
		revealKey++;
	}

	/** Keeps the page in view through a change of the viewer's size, once the new size has been laid out. */
	function keepPage() {
		const keep = current;
		requestAnimationFrame(() => requestAnimationFrame(() => goToPage(keep)));
	}

	/** The browser's own full screen where it has one for an element, otherwise a layer over the whole page (iPhone). */
	async function toggleFull() {
		// The browser's full screen keeps the page from its own change event; the layer keeps it here
		if (full) {
			if (nativeFull) {
				await document.exitFullscreen().catch(() => {});
				return;
			}
			keepPage();
			full = false;
			return;
		}
		if (card && document.fullscreenEnabled && typeof card.requestFullscreen === 'function') {
			try {
				await card.requestFullscreen();
				return;
			} catch {
				// Refused by the browser: the layer below does the same job
			}
		}
		keepPage();
		full = true;
	}

	/** Goes to the page the person typed; anything else puts the current page back in the field. */
	function commitPage() {
		const n = Number.parseInt(pageDraft ?? '', 10);
		pageDraft = null;
		if (Number.isFinite(n)) goToPage(n - 1);
	}

	// -- REACTIVE STATEMENTS -- //

	// The PDF loads in the browser; a new address replaces the old document and frees its worker
	$effect(() => {
		const url = pdf;
		const ctl = new AbortController();
		let close: (() => Promise<void>) | null = null;
		untrack(() => {
			loading = true;
			failed = false;
			doc = null;
			sizes = [];
			texts = null;
			query = '';
			matchIndex = 0;
			findOpen = false;
		});
		void (async () => {
			const got = await loadPdf(url, ctl.signal);
			if (ctl.signal.aborted) {
				if (got.ok) void got.close();
				return;
			}
			if (!got.ok) {
				failed = true;
				loading = false;
				return;
			}
			close = got.close;
			try {
				const all: PageSize[] = [];
				for (let i = 1; i <= got.doc.numPages; i++) {
					const vp = (await got.doc.getPage(i)).getViewport({ scale: 1 });
					all.push({ w: vp.width, h: vp.height });
				}
				if (ctl.signal.aborted) return;
				lib = got.lib;
				sizes = all;
				doc = got.doc;
				failed = false;
			} catch {
				// A load replaced by a newer report must not mark the newer one as failed
				if (!ctl.signal.aborted) failed = true;
			} finally {
				if (!ctl.signal.aborted) loading = false;
			}
		})();
		return () => {
			ctl.abort();
			void close?.();
		};
	});

	// The person's saved zoom and thumbnails switch are read once; with none saved the viewer opens at 150 percent,
	// or at Fit width on a phone. Browser storage may be blocked, so every read and write is wrapped
	$effect(() => {
		untrack(() => {
			type Saved = { zoom?: unknown; thumbs?: unknown } | null;
			let saved: Saved;
			try {
				const raw = localStorage.getItem(STORE_KEY);
				saved = raw ? (JSON.parse(raw) as Saved) : null;
			} catch {
				saved = null;
			}
			const z = saved?.zoom;
			if (z === 'width' || z === 'page') mode = z;
			else if (typeof z === 'number' && Number.isFinite(z)) {
				mode = 'custom';
				zoom = clampZoom(z);
			} else if (window.innerWidth < NARROW_PX) mode = 'width';
			if (typeof saved?.thumbs === 'boolean') showThumbs = saved.thumbs;
			restored = true;
		});
	});

	// The choices are saved a moment after they settle, so a pinch writes once and not on every move
	$effect(() => {
		const value = {
			zoom: mode === 'custom' ? Math.round(zoom * 100) / 100 : mode,
			thumbs: showThumbs
		};
		if (!restored) return;
		const t = setTimeout(() => {
			try {
				localStorage.setItem(STORE_KEY, JSON.stringify(value));
			} catch {
				// Storage blocked or full: the viewer still works, it only forgets the choice
			}
		}, 400);
		return () => clearTimeout(t);
	});

	// The viewer's size is watched, so a fitted zoom follows a window or panel change
	$effect(() => {
		const el = scroller;
		if (!el) return;
		const ro = new ResizeObserver(() => {
			viewW = el.clientWidth;
			viewH = el.clientHeight;
		});
		ro.observe(el);
		return () => ro.disconnect();
	});

	// Ctrl or Cmd plus wheel (and a trackpad pinch, which arrives as one) zooms the report at the pointer. The listener
	// is not passive, so the browser page never zooms with it; a plain wheel scrolls as usual
	$effect(() => {
		const el = scroller;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			if (!e.ctrlKey && !e.metaKey) return;
			e.preventDefault();
			const r = el.getBoundingClientRect();
			// A mouse wheel notch and a trackpad pinch move by very different amounts, so one event is capped
			const d = Math.max(-60, Math.min(60, e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY));
			void setZoom(zoom * Math.exp(-d * 0.01), 'custom', e.clientX - r.left, e.clientY - r.top);
		};
		// Two fingers on a phone zoom the report; one finger keeps scrolling natively
		let pinch: { d: number; z: number } | null = null;
		const spread = (t: TouchList) =>
			Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
		const onTouchStart = (e: TouchEvent) => {
			if (e.touches.length === 2) pinch = { d: spread(e.touches), z: zoom };
		};
		const onTouchMove = (e: TouchEvent) => {
			if (!pinch || e.touches.length !== 2) return;
			e.preventDefault();
			const r = el.getBoundingClientRect();
			const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
			const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
			void setZoom((pinch.z * spread(e.touches)) / pinch.d, 'custom', mx, my);
		};
		const onTouchEnd = (e: TouchEvent) => {
			if (e.touches.length < 2) pinch = null;
		};
		// Safari zooms the whole page on its own gesture events, so those are stopped inside the viewer
		const onGesture = (e: Event) => e.preventDefault();
		el.addEventListener('wheel', onWheel, { passive: false });
		el.addEventListener('touchstart', onTouchStart, { passive: true });
		el.addEventListener('touchmove', onTouchMove, { passive: false });
		el.addEventListener('touchend', onTouchEnd);
		el.addEventListener('touchcancel', onTouchEnd);
		el.addEventListener('gesturestart', onGesture);
		el.addEventListener('gesturechange', onGesture);
		return () => {
			el.removeEventListener('wheel', onWheel);
			el.removeEventListener('touchstart', onTouchStart);
			el.removeEventListener('touchmove', onTouchMove);
			el.removeEventListener('touchend', onTouchEnd);
			el.removeEventListener('touchcancel', onTouchEnd);
			el.removeEventListener('gesturestart', onGesture);
			el.removeEventListener('gesturechange', onGesture);
		};
	});

	// The browser's full screen can also end on its own (Esc, a swipe), so the viewer follows it
	$effect(() => {
		const onChange = () => {
			const on = !!card && document.fullscreenElement === card;
			// Another element going full screen is not this viewer's business, and leaves the layer fallback alone
			if (on === nativeFull) return;
			keepPage();
			nativeFull = on;
			full = on;
		};
		document.addEventListener('fullscreenchange', onChange);
		return () => document.removeEventListener('fullscreenchange', onChange);
	});

	// The layer fallback holds the page still and keeps focus inside, like a modal
	$effect(() => {
		const el = card;
		if (!full || nativeFull || !el) return;
		lockScroll();
		const trap = focusTrap(el);
		return () => {
			trap.destroy();
			unlockScroll();
		};
	});

	// The current page's thumbnail stays in view inside the rail, with the rail's own scroll only
	$effect(() => {
		const i = current;
		const r = rail;
		const item = r?.querySelectorAll('li')[i];
		if (!r || !item) return;
		const top = item.getBoundingClientRect().top - r.getBoundingClientRect().top + r.scrollTop;
		if (top < r.scrollTop || top + item.offsetHeight > r.scrollTop + r.clientHeight)
			r.scrollTo({ top: top - (r.clientHeight - item.offsetHeight) / 2 });
	});

	// A fitted zoom is worked out again when the size, the pages or the fallback change
	$effect(() => {
		void viewW;
		void viewH;
		void pageSizes;
		void maxZoom;
		const m = untrack(() => mode);
		// A saved zoom above what the picture fallback allows comes down to that limit
		if (m === 'custom') {
			if (untrack(() => zoom) > maxZoom) untrack(() => (zoom = maxZoom));
			return;
		}
		if (viewW === 0) return;
		const z = fitted(m);
		untrack(() => {
			zoom = z;
		});
	});
</script>

<!-- THE REPORT VIEWER (AFB-20261129-0009): THE PDF DRAWN BY PDF.JS, SHARP AT EVERY ZOOM, WITH THE PAGE PICTURES AS PLACEHOLDER AND FALLBACK -->
<!-- The keys reach the card from its toolbar and its focusable page area -->
<div
	bind:this={card}
	class={[
		'flex flex-col overflow-hidden bg-surface',
		full
			? nativeFull
				? 'size-full'
				: 'fixed inset-0 z-[2100] h-dvh'
			: 'h-[calc(100dvh-7rem)] min-h-[480px] rounded-xl border border-line shadow-[var(--elev-1)] md:h-[calc(100dvh-8rem)]'
	]}
	role={full && !nativeFull ? 'dialog' : undefined}
	aria-modal={full && !nativeFull ? 'true' : undefined}
	aria-label={full && !nativeFull ? 'Report, full screen' : undefined}
	data-testid="report-viewer"
	onkeydown={keyDown}
>
	<!-- THE TOOLBAR. ONE ROW THAT SCROLLS SIDEWAYS INSIDE ITSELF ON A PHONE; NO PRIMARY BUTTON HERE, DOWNLOAD PDF STAYS THE ONE -->
	<div
		role="toolbar"
		aria-label="Report viewer"
		class="flex shrink-0 [scrollbar-width:none]! items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain border-b border-line p-1 [&::-webkit-scrollbar]:hidden"
	>
		<Button
			variant="subtle"
			iconOnly
			class="max-lg:hidden"
			aria-label={showThumbs ? 'Hide pages' : 'Show pages'}
			aria-pressed={showThumbs}
			onclick={() => (showThumbs = !showThumbs)}
		>
			<PanelLeft size={18} aria-hidden="true" />
		</Button>
		<span class="mx-1 h-6 w-px shrink-0 bg-line max-lg:hidden" aria-hidden="true"></span>
		<Button
			variant="subtle"
			iconOnly
			aria-label="Previous page"
			disabled={current === 0}
			onclick={() => goToPage(current - 1)}
		>
			<ChevronUp size={18} aria-hidden="true" />
		</Button>
		<span
			class="flex shrink-0 items-center gap-1.5 text-sm text-muted [font-variant-numeric:tabular-nums]"
		>
			<input
				type="text"
				inputmode="numeric"
				aria-label="Page"
				value={pageDraft ?? String(current + 1)}
				oninput={(e) => (pageDraft = e.currentTarget.value)}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						commitPage();
						e.currentTarget.blur();
					} else if (e.key === 'Escape') {
						e.stopPropagation();
						pageDraft = null;
						e.currentTarget.blur();
					}
				}}
				onblur={commitPage}
				class="h-10 w-12 rounded-lg border border-line bg-surface text-center text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent max-sm:h-11"
				data-testid="report-page-field"
			/>
			<span aria-hidden="true">of {pageCount}</span>
		</span>
		<Button
			variant="subtle"
			iconOnly
			aria-label="Next page"
			disabled={current >= pageCount - 1}
			onclick={() => goToPage(current + 1)}
		>
			<ChevronDown size={18} aria-hidden="true" />
		</Button>
		<span class="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true"></span>
		<Button
			variant="subtle"
			iconOnly
			aria-label="Zoom out"
			disabled={zoom <= 0.2501}
			onclick={() => zoomStep(-1)}
		>
			<ZoomOut size={18} aria-hidden="true" />
		</Button>
		<Select
			label="Zoom"
			options={zoomOptions}
			value={zoomValue}
			onchange={pickZoom}
			triggerClass="w-32"
			class="shrink-0"
		/>
		<Button
			variant="subtle"
			iconOnly
			aria-label="Zoom in"
			disabled={zoom >= maxZoom - 0.0001}
			onclick={() => zoomStep(1)}
		>
			<ZoomIn size={18} aria-hidden="true" />
		</Button>
		{#if loading}
			<span class="grid size-10 shrink-0 place-items-center text-muted" title="Loading the report">
				<LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
				<span class="sr-only">Loading the report</span>
			</span>
		{/if}
		<!-- Find and Full screen sit at the right end of the toolbar (owner, 2026-11-29) -->
		<span class="min-w-2 flex-1" aria-hidden="true"></span>
		{#if !failed}
			<Button
				variant="subtle"
				iconOnly
				aria-label="Find in report"
				aria-pressed={findOpen}
				disabled={!doc}
				onclick={() => (findOpen ? closeFind() : openFind())}
			>
				<Search size={18} aria-hidden="true" />
			</Button>
		{/if}
		<Button
			variant="subtle"
			iconOnly
			aria-label={full ? 'Leave full screen' : 'Full screen'}
			onclick={toggleFull}
		>
			{#if full}
				<Minimize size={18} aria-hidden="true" />
			{:else}
				<Maximize size={18} aria-hidden="true" />
			{/if}
		</Button>
	</div>
	<p class="sr-only" aria-live="polite">{live}</p>

	<!-- THE FIND BAR, UNDER THE TOOLBAR WHILE FIND IS OPEN. ENTER GOES TO THE NEXT MATCH, SHIFT ENTER TO THE PREVIOUS, ESC CLOSES IT -->
	{#if findOpen}
		<div
			class="flex shrink-0 items-center gap-1 border-b border-line p-1"
			data-testid="report-find"
		>
			<input
				bind:this={findInput}
				type="search"
				aria-label="Find in report"
				placeholder="Find in report"
				value={query}
				oninput={async (e) => {
					query = e.currentTarget.value;
					matchIndex = 0;
					await tick();
					showMatch(0);
				}}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						showMatch(matchIndex + (e.shiftKey ? -1 : 1));
					} else if (e.key === 'Escape') {
						e.preventDefault();
						e.stopPropagation();
						closeFind();
					}
				}}
				class="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-accent max-sm:h-11"
			/>
			<span
				class="shrink-0 px-2 text-sm text-muted [font-variant-numeric:tabular-nums] max-sm:max-w-32 max-sm:truncate"
				aria-live="polite">{findStatus}</span
			>
			<Button
				variant="subtle"
				iconOnly
				aria-label="Previous match"
				disabled={matches.length === 0}
				onclick={() => showMatch(matchIndex - 1)}
			>
				<ChevronUp size={18} aria-hidden="true" />
			</Button>
			<Button
				variant="subtle"
				iconOnly
				aria-label="Next match"
				disabled={matches.length === 0}
				onclick={() => showMatch(matchIndex + 1)}
			>
				<ChevronDown size={18} aria-hidden="true" />
			</Button>
			<Button variant="subtle" iconOnly aria-label="Close find" onclick={closeFind}>
				<X size={18} aria-hidden="true" />
			</Button>
		</div>
	{/if}

	{#if failed}
		<div class="border-b border-line p-2">
			<Notice tone="info">Showing page pictures. Zoom and search work best after a reload.</Notice>
		</div>
	{/if}

	<div class="flex min-h-0 flex-1">
		<!-- THE THUMBNAILS RAIL, ON WIDE SCREENS ONLY. THE PAGE PICTURES THE BRIDGE MADE, LOADED AS THEY SCROLL INTO VIEW -->
		{#if showThumbs}
			<nav
				bind:this={rail}
				aria-label="Pages"
				class="w-40 shrink-0 overflow-y-auto overscroll-contain border-r border-line bg-surface p-3 max-lg:hidden"
				data-testid="report-thumbs"
			>
				<ol class="flex flex-col gap-3">
					{#each pageSizes as size, i (i)}
						{@const thumb = pageImages[i]}
						<li>
							<button
								type="button"
								class="group flex w-full cursor-pointer flex-col items-center gap-1.5"
								aria-label={`Page ${i + 1}`}
								aria-current={i === current ? 'page' : undefined}
								onclick={() => goToPage(i)}
							>
								<!-- THE THUMBNAIL KEEPS THE PAGE'S OWN SHAPE, A RUNTIME RATIO -->
								<span
									class={[
										'block w-full overflow-hidden rounded-sm border bg-raised transition-colors motion-reduce:transition-none',
										i === current
											? 'border-accent outline-2 outline-accent'
											: 'border-line group-hover:border-muted'
									]}
									style="aspect-ratio: {size.w} / {size.h};"
								>
									{#if thumb && !thumbFailed[thumb]}
										<img
											src={thumb}
											alt=""
											loading="lazy"
											draggable="false"
											class="size-full object-contain"
											onerror={() => (thumbFailed[thumb] = true)}
										/>
									{/if}
								</span>
								<span
									class={[
										'text-xs font-medium [font-variant-numeric:tabular-nums]',
										i === current ? 'text-accent-text' : 'text-muted'
									]}>{i + 1}</span
								>
							</button>
						</li>
					{/each}
				</ol>
			</nav>
		{/if}

		<!-- THE PAGES. NATIVE SCROLL, SO TOUCH PANS AS ANYWHERE ELSE; PINCH IS HANDLED BY THE VIEWER -->
		<!-- A scroll area takes focus so the keyboard can scroll it; it stays a region so screen readers read the text inside -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			bind:this={scroller}
			role="region"
			tabindex="0"
			aria-label="Report pages. Drag to pan, Ctrl and scroll or pinch to zoom, plus and minus to zoom, 0 to fit the width, Page Up and Page Down to move a page, Home and End for the first and last page, Ctrl F to find."
			class={[
				'relative min-h-0 flex-1 touch-pan-x touch-pan-y overflow-auto overscroll-contain bg-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
				pan ? 'cursor-grabbing select-none' : 'cursor-grab'
			]}
			onscroll={onScroll}
			onpointerdown={pointerDown}
			onpointermove={pointerMove}
			onpointerup={pointerUp}
			onpointercancel={pointerUp}
			ondblclick={doubleClick}
			data-testid="report-scroll"
		>
			<!-- THE CONTENT SIZE AND EACH PAGE PLACE ARE RUNTIME COORDINATES FROM THE ZOOM -->
			<div class="relative" style="width: {box.width}px; height: {box.height}px;">
				{#each box.pages as p, i (i)}
					<div class="absolute" style="top: {p.top}px; left: {p.left}px;">
						<PdfPage
							index={i}
							total={pageCount}
							w={p.w}
							h={p.h}
							{zoom}
							image={pageImages[i] ?? null}
							draw={!failed && i >= range[0] && i <= range[1]}
							{lib}
							{doc}
							marks={marks[i] ?? []}
							{revealKey}
							onreveal={reveal}
						/>
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

// PURE MATHS OF THE REPORT VIEWER: ZOOM, PAGE LAYOUT, THE PAGE IN VIEW, THE CANVAS PIXEL BUDGET AND FIND (AFB-20261129-0009)

// -- TYPES -- //

export type PageSize = { w: number; h: number };
export type Layout = {
	/** Each page's top, left, width and height in CSS px inside the scroll content, at the layout's zoom. */
	pages: { top: number; left: number; w: number; h: number }[];
	width: number;
	height: number;
};
export type Anchor = { index: number; fx: number; fy: number };
export type Match = { page: number; item: number; start: number; end: number };

// -- CONSTANTS -- //

/** 100 percent is the PDF page at its own CSS size (an A4 report page is 794 px wide). */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
/** Room around and between the pages, the same at every zoom. */
export const PAGE_GAP = 16;
/** The largest canvas drawn for one page: past it a lower-resolution canvas is stretched, never a blank one. */
export const CANVAS_MAX_SIDE = 4096;
export const CANVAS_MAX_AREA = 16_000_000;

// -- FUNCTIONS -- //

export function clampZoom(z: number): number {
	if (!Number.isFinite(z)) return 1;
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** The next preset up (dir 1) or down (dir -1) from a zoom, so a fitted 87 percent steps to 100 or 75. */
export function stepZoom(z: number, dir: 1 | -1): number {
	const eps = 0.001;
	if (dir > 0) return ZOOM_PRESETS.find((p) => p > z + eps) ?? MAX_ZOOM;
	return [...ZOOM_PRESETS].reverse().find((p) => p < z - eps) ?? MIN_ZOOM;
}

/** The zoom that makes the widest page fill the given width, less the gap on both sides. */
export function fitWidth(pages: PageSize[], availW: number): number {
	const w = Math.max(0, ...pages.map((p) => p.w));
	if (w <= 0 || availW <= 0) return 1;
	return clampZoom((availW - PAGE_GAP * 2) / w);
}

/** The zoom that shows the largest page whole inside the given box. */
export function fitPage(pages: PageSize[], availW: number, availH: number): number {
	const w = Math.max(0, ...pages.map((p) => p.w));
	const h = Math.max(0, ...pages.map((p) => p.h));
	if (w <= 0 || h <= 0 || availW <= 0 || availH <= 0) return 1;
	return clampZoom(Math.min((availW - PAGE_GAP * 2) / w, (availH - PAGE_GAP * 2) / h));
}

/** Pages stacked in one column, centred in the view, with the fixed gap around and between them. */
export function layout(pages: PageSize[], zoom: number, viewW: number): Layout {
	const widest = Math.max(0, ...pages.map((p) => p.w * zoom));
	const width = Math.max(viewW, widest + PAGE_GAP * 2);
	let top = PAGE_GAP;
	const out = pages.map((p) => {
		const w = p.w * zoom;
		const h = p.h * zoom;
		const box = { top, left: (width - w) / 2, w, h };
		top += h + PAGE_GAP;
		return box;
	});
	return { pages: out, width, height: pages.length ? top : 0 };
}

/** The page under a point of the content and where on it, as fractions, so the point can be kept through a zoom. */
export function anchorAt(l: Layout, x: number, y: number): Anchor {
	if (l.pages.length === 0) return { index: 0, fx: 0, fy: 0 };
	let index = l.pages.findIndex((p) => y < p.top + p.h + PAGE_GAP / 2);
	if (index < 0) index = l.pages.length - 1;
	const p = l.pages[index];
	return { index, fx: (x - p.left) / p.w, fy: (y - p.top) / p.h };
}

/** Where an anchor sits in another layout, in content px. */
export function pointOf(l: Layout, a: Anchor): { x: number; y: number } {
	const p = l.pages[Math.min(a.index, l.pages.length - 1)];
	if (!p) return { x: 0, y: 0 };
	return { x: p.left + a.fx * p.w, y: p.top + a.fy * p.h };
}

/**
 * The scroll that keeps the point under (ox, oy), measured from the view's top left, in place
 * when the layout changes from one zoom to another.
 */
export function anchoredScroll(
	from: Layout,
	to: Layout,
	scroll: { left: number; top: number },
	ox: number,
	oy: number
): { left: number; top: number } {
	const a = anchorAt(from, scroll.left + ox, scroll.top + oy);
	const p = pointOf(to, a);
	return { left: Math.max(0, p.x - ox), top: Math.max(0, p.y - oy) };
}

/** The page that fills most of the view, as a zero-based index. */
export function currentPage(l: Layout, scrollTop: number, viewH: number): number {
	let best = 0;
	let most = -1;
	const bottom = scrollTop + viewH;
	for (let i = 0; i < l.pages.length; i++) {
		const p = l.pages[i];
		if (p.top > bottom) break;
		const seen = Math.min(bottom, p.top + p.h) - Math.max(scrollTop, p.top);
		if (seen > most) {
			most = seen;
			best = i;
		}
	}
	return best;
}

/** The first and last page in view, widened by `extra` pages on both sides and kept inside the document. */
export function visibleRange(
	l: Layout,
	scrollTop: number,
	viewH: number,
	extra = 1
): [number, number] {
	const n = l.pages.length;
	if (n === 0) return [0, -1];
	const bottom = scrollTop + viewH;
	let first = l.pages.findIndex((p) => p.top + p.h >= scrollTop);
	if (first < 0) first = n - 1;
	let last = first;
	while (last + 1 < n && l.pages[last + 1].top <= bottom) last++;
	return [Math.max(0, first - extra), Math.min(n - 1, last + extra)];
}

/**
 * The backing-store scale of one page canvas: the device pixel ratio, lowered so the canvas stays
 * inside the side and area budget that phones can draw.
 */
export function canvasScale(cssW: number, cssH: number, dpr: number): number {
	if (cssW <= 0 || cssH <= 0) return 1;
	const want = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
	return Math.min(
		want,
		CANVAS_MAX_SIDE / cssW,
		CANVAS_MAX_SIDE / cssH,
		Math.sqrt(CANVAS_MAX_AREA / (cssW * cssH))
	);
}

/** Every match of a query in the text items of each page, in reading order, case-insensitive and never overlapping. */
export function findMatches(pages: string[][], query: string): Match[] {
	const q = query.trim().toLocaleLowerCase();
	if (!q) return [];
	const out: Match[] = [];
	pages.forEach((items, page) => {
		items.forEach((text, item) => {
			// A letter whose lower case is longer (Turkish dotted I) would move every index after it, so that item is searched as written
			const lower = text.toLocaleLowerCase();
			const hay = lower.length === text.length ? lower : text;
			let at = hay.indexOf(q);
			while (at >= 0) {
				out.push({ page, item, start: at, end: at + q.length });
				at = hay.indexOf(q, at + q.length);
			}
		});
	});
	return out;
}

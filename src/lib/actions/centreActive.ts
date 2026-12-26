// A SIDEWAYS ROW THAT KEEPS ITS ACTIVE ITEM IN VIEW (AFB-20261226-0212)
// Put `use:centreActive={value}` on the element that scrolls, where `value` is whatever names the active item (a tab key). The item
// marked by `selector` is placed in the middle of the row at once the first time the row is seen, and slides there when `value`
// changes. The first placement never animates: a browser drops a smooth scroll that starts while the page is still laying out, which
// left the open tab out of view. The row scrolls itself, so the page never moves, and a row that fits does nothing.
// A second copy of a row can sit hidden (display none, no width). Its first placement waits until it has a width.

// IMPORTED DEP-TYPES
import type { Action } from 'svelte/action';

// -- TYPES -- //

export type CentreActiveOptions = {
	/** What names the active item. A change slides the row. */
	value: unknown;
	/** Finds the active item inside the row. */
	selector?: string;
};

// -- CONSTANTS -- //

const DEFAULT_SELECTOR = '[aria-current="page"], [aria-selected="true"]';

// -- FUNCTIONS -- //

/** How far the row has to be scrolled for the item to sit in its middle, never less than zero. */
export function centredLeft(
	row: { left: number; width: number; scrollLeft: number },
	item: { left: number; width: number }
): number {
	return Math.max(0, item.left - row.left + row.scrollLeft - (row.width - item.width) / 2);
}

export const centreActive: Action<HTMLElement, CentreActiveOptions> = (node, initial) => {
	let opts = initial;
	let placed = false;
	let frame = 0;

	function centre() {
		if (node.clientWidth === 0) return;
		const smooth = placed && !matchMedia('(prefers-reduced-motion: reduce)').matches;
		const active = node.querySelector<HTMLElement>(opts.selector ?? DEFAULT_SELECTOR);
		if (!active) return;
		placed = true;
		if (node.scrollWidth <= node.clientWidth) return;
		const box = node.getBoundingClientRect();
		const left = centredLeft(
			{ left: box.left, width: node.clientWidth, scrollLeft: node.scrollLeft },
			{ left: active.getBoundingClientRect().left, width: active.offsetWidth }
		);
		node.scrollTo({ left, behavior: smooth ? 'smooth' : 'instant' });
	}

	// The row is measured again when its width changes, so a turned phone or a copy that appears is centred too. A change of height
	// alone is left out: it would undo a scroll the person made
	let width = node.clientWidth;
	const watch = new ResizeObserver(() => {
		if (node.clientWidth === width) return;
		width = node.clientWidth;
		placed = false;
		centre();
	});

	centre();
	watch.observe(node);
	// The web fonts change the widths of the items once, after the first placement
	void document.fonts?.ready.then(() => {
		if (!node.isConnected || !placed) return;
		placed = false;
		centre();
	});

	return {
		update(next) {
			const changed = next.value !== opts.value;
			opts = next;
			if (!changed) return;
			// The new item is marked in the same update, so the row is measured a frame later
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(centre);
		},
		destroy() {
			cancelAnimationFrame(frame);
			watch.disconnect();
		}
	};
};

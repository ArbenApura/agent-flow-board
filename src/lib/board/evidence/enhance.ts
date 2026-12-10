// TURNS THE EVIDENCE SPANS OF A RENDERED TEXT INTO FIGURES WITH MARKERS (AFB-20261210-1221-b)

// IMPORTED TYPES
import type { EvidenceView } from '#lib/shared/evidence.js';
// IMPORTED DEP-MODULES
import { mount, tick, unmount } from 'svelte';
// IMPORTED COMPONENTS
import EvidenceFigure from '#lib/board/evidence/EvidenceFigure.svelte';

// -- TYPES -- //

type Params = { html: string; evidence: EvidenceView[]; org: string };
/** One mounted figure and what its host looked like before, so it can be put back. */
type Mounted = {
	instance: ReturnType<typeof mount>;
	host: HTMLElement;
	inner: string;
	style: string | null;
};

// -- FUNCTIONS -- //

/**
 * A Svelte action for the container of a rendered text. Every `span.afb-evidence[data-evidence]` whose id is one of this plan's
 * evidence pictures gets an EvidenceFigure mounted into it; a span of another plan stays the plain picture. The span stays in its
 * paragraph and becomes a block, so the nodes {@html} inserted are never moved. When the text or the list
 * changes, and when the container goes, every figure is unmounted and the container is read again after the DOM has been replaced.
 */
export function enhanceEvidence(node: HTMLElement, initial: Params) {
	let params = initial;
	let mounted: Mounted[] = [];
	// Each scan waits for the DOM, so only the latest one may run
	let run = 0;

	function clear() {
		for (const m of mounted) {
			unmount(m.instance);
			// The host may still be on the page (the text did not change), so it shows its plain picture again
			if (m.host.isConnected) {
				m.host.innerHTML = m.inner;
				if (m.style === null) m.host.removeAttribute('style');
				else m.host.setAttribute('style', m.style);
			}
		}
		mounted = [];
	}

	async function scan() {
		const mine = ++run;
		await tick();
		if (mine !== run) return;
		clear();
		const known = new Set(params.evidence.map((e) => e.id));
		if (known.size === 0) return;
		const byId = new Map(params.evidence.map((e) => [e.id, e]));
		for (const span of node.querySelectorAll<HTMLElement>('span.afb-evidence[data-evidence]')) {
			const id = span.dataset.evidence ?? '';
			const view = byId.get(id);
			if (!view) continue;
			const inner = span.innerHTML;
			const style = span.getAttribute('style');
			// The span stays where the text put it: {@html} keeps references to the nodes it inserted and removes them on the next
			// render, so moving a span out of its paragraph would leave it behind as a stale copy. As a block it lays out as one.
			// The figure sizes its own picture, so the host only needs to be a block
			span.setAttribute('style', 'display: block;');
			span.innerHTML = '';
			mounted.push({
				instance: mount(EvidenceFigure, {
					target: span,
					props: { evidence: view, org: params.org }
				}),
				host: span,
				inner,
				style
			});
		}
	}

	void scan();

	return {
		update(next: Params) {
			// A reload of the page data hands a new array with the same content: the figures (and an open viewer) are kept then
			const same =
				next.html === params.html &&
				next.org === params.org &&
				JSON.stringify(next.evidence) === JSON.stringify(params.evidence);
			params = next;
			if (!same) void scan();
		},
		destroy() {
			run++;
			clear();
		}
	};
}

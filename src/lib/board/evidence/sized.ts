// GIVES EACH EVIDENCE PICTURE OF A RENDERED TEXT ITS BOX SIZE BEFORE IT LOADS (AFB-20261210-1221-b)

// IMPORTED TYPES
import type { EvidenceView } from '#lib/shared/evidence.js';

// -- CONSTANTS -- //

// The exact span the Markdown renderer writes for an evidence picture, with the id lowercased
const SPAN = /<span class="afb-evidence" data-evidence="([0-9a-f-]+)">/g;

// -- FUNCTIONS -- //

/**
 * Adds an aspect ratio and a maximum width to the span of every evidence picture of this plan, so the picture's box has its size
 * before the file loads and the page does not jump. The style is inline because the numbers are runtime data from the database
 * (they cannot be a Tailwind class), and it is added here, after the render, so the renderer stays pure and cached by text only.
 * The span is inline by default and an aspect ratio does nothing on an inline box, so the style makes it a block too.
 * A span whose id is not in the list (a picture of another plan) is left untouched and stays a plain picture.
 */
export function sizeEvidence(html: string, evidence: EvidenceView[]): string {
	if (evidence.length === 0 || !html.includes('afb-evidence')) return html;
	const byId = new Map(evidence.map((e) => [e.id, e]));
	return html.replace(SPAN, (whole, id: string) => {
		const e = byId.get(id);
		if (!e) return whole;
		const w = Math.trunc(e.pixelWidth);
		const h = Math.trunc(e.pixelHeight);
		if (!(w > 0) || !(h > 0)) return whole;
		return `<span class="afb-evidence" data-evidence="${id}" style="display: block; aspect-ratio: ${w} / ${h}; max-width: ${w}px;">`;
	});
}

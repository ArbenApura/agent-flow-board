// IMPORTED TYPES
import type { EvidenceView } from '#lib/shared/evidence.js';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { sizeEvidence } from '#lib/board/evidence/sized.js';

// -- CONSTANTS -- //

const ID = '0b6f5f1e-6d1f-4c43-9a55-3f1a2b9c7d10';
const OTHER = '11111111-2222-4333-8444-555555555555';

function view(id: string, w: number, h: number): EvidenceView {
	return {
		id,
		caption: 'shot',
		mime: 'image/png',
		pixelWidth: w,
		pixelHeight: h,
		visibility: 'public',
		createdAt: '2026-12-10T00:00:00.000Z',
		marks: []
	};
}

const span = (id: string) =>
	`<p><span class="afb-evidence" data-evidence="${id}"><img src="/a/attachment/${id}" alt="shot"></span></p>`;

// -- TESTS -- //

describe('sizeEvidence', () => {
	it('adds the aspect ratio and the maximum width to a known picture', () => {
		const out = sizeEvidence(span(ID), [view(ID, 1440, 900)]);
		expect(out).toContain(
			`<span class="afb-evidence" data-evidence="${ID}" style="display: block; aspect-ratio: 1440 / 900; max-width: 1440px;">`
		);
	});

	it('leaves a picture of another plan untouched', () => {
		const html = span(OTHER);
		expect(sizeEvidence(html, [view(ID, 1440, 900)])).toBe(html);
	});

	it('sizes only the spans in the list when both kinds are present', () => {
		const out = sizeEvidence(span(ID) + span(OTHER), [view(ID, 800, 600)]);
		expect(out).toContain('aspect-ratio: 800 / 600');
		expect(out.match(/style=/g)?.length).toBe(1);
	});

	it('returns the text as it is with no evidence or no span', () => {
		expect(sizeEvidence('<p>plain</p>', [view(ID, 10, 10)])).toBe('<p>plain</p>');
		expect(sizeEvidence(span(ID), [])).toBe(span(ID));
	});

	it('does not size a picture with no usable pixel size', () => {
		const html = span(ID);
		expect(sizeEvidence(html, [view(ID, 0, 900)])).toBe(html);
	});
});

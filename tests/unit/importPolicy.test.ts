// THE POLICY AN IMPORTED DESIGN IS PROVED UNDER IS THE ONE THE BOARD SERVES IT WITH (AFB-20261228-0205). A second copy that drifts would
// prove a page that the board then refuses to run

// IMPORTED DEP-MODULES
import { expect, it } from 'vitest';
// IMPORTED MODULES
import { segmentMockupHtml } from '../../src/lib/server/mockups/segments';
import { MOCKUP_CSP } from '../../src/lib/server/mockups/serve';
import { BOARD_POLICY } from '../../packages/bridge/src/import/pages';
import { motionParts } from '../../packages/bridge/src/import/prepare';

it('proves a design under the policy the board serves', () => {
	expect(BOARD_POLICY).toBe(MOCKUP_CSP);
});

it('names the parts with motion by the keys the board gives them', () => {
	const html =
		'<html><head><script data-part="sandbox">1</script><style>a{color:red}</style></head><body><style>@keyframes x{}</style><p>Hi</p><script data-part="board-logic">2</script></body></html>';
	const keys = segmentMockupHtml(html).segments;
	const text = (key: string) => {
		const s = keys.find((k) => k.key === key)!;
		return html.slice(s.start, s.end);
	};
	expect(motionParts(html)).toContain('behavior:2, style:2');
	expect(text('behavior:2')).toContain('board-logic');
	expect(text('style:2')).toContain('@keyframes');
});

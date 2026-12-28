// WHAT A PERSON SEES OF A PAGE, AS A LIST (AFB-20261228-0205): EVERY TEXT, CONTROL, PICTURE AND REGION WITH ITS PLACE AND LOOK
// The same function reads a handed-over design and the page built from it, whose markup has nothing in common. So it does not list
// elements but things: a line of text is one entry whatever spans it is made of, a button is one entry with its words. Text that CSS
// or a script draws counts, and so do placeholders, values and the names a screen reader says. What cannot be read (a canvas, a
// frame of another site) is listed as unread, never left out in silence. collectPage runs inside the page: it is one self-contained
// function, because the browser gets its source text.

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';

// -- TYPES -- //

export type Look = Record<string, string>;
export type Box = { x: number; y: number; w: number; h: number };
export type NodeKind = 'text' | 'control' | 'picture' | 'region' | 'unread';
export type PageNode = {
	/** Its number, and the number of the nearest listed thing around it (-1 for the page). */
	i: number;
	parent: number;
	kind: NodeKind;
	role: string;
	/** The words it shows, joined over inline parts. */
	text: string;
	/** What a screen reader says when that is not on show: aria-label, alt, title. */
	name: string;
	placeholder: string;
	/** Tags and roles from the page down to it, without numbers. */
	path: string;
	box: Box;
	/** Where the words themselves stand, whatever element holds them. Null when there are none to measure. */
	ink: Box | null;
	/** True when it has a surface of its own: a colour, a border or a shadow. */
	drawn: boolean;
	look: Look;
	/** The parts of a line that look different from each other: [words, look]. Only when there is more than one look. */
	runs: [string, Look][];
	/** In a repeated row: this is one example of many. */
	row: boolean;
	/** The box of that row: things in it are measured from it, since rows were folded away between two examples. */
	rowBox: Box | null;
	/** In a repeated row: the other rows hold other words here, so it is a sample value. */
	sample: boolean;
	/** The template block of a packed design that drew it. */
	tpl: string;
};
export type PageList = {
	title: string;
	width: number;
	height: number;
	nodes: PageNode[];
	/** Repeated rows that were folded into the example above them. */
	folded: number;
	/** True when the page has more than the most one list takes. */
	cut: boolean;
	/** The template blocks on show, for finding blocks no state opens. */
	shown: string[];
	bodyText: string;
	/** The box of the part that was read, when only a part was. */
	area: Box | null;
};
export type CollectOptions = { within?: string; max: number };

// -- CONSTANTS -- //

export const MAX_NODES = 6000;

// -- FUNCTIONS -- //

/** Runs inside the page. It may use nothing from outside itself. */
export function collectPage(options: CollectOptions): PageList {
	const LOOK = [
		'color',
		'backgroundColor',
		'backgroundImage',
		'fontFamily',
		'fontSize',
		'fontWeight',
		'fontStyle',
		'lineHeight',
		'letterSpacing',
		'textTransform',
		'textAlign',
		'textDecorationLine',
		'paddingTop',
		'paddingRight',
		'paddingBottom',
		'paddingLeft',
		'borderTopWidth',
		'borderRightWidth',
		'borderBottomWidth',
		'borderLeftWidth',
		'borderTopStyle',
		'borderRightStyle',
		'borderBottomStyle',
		'borderLeftStyle',
		'borderTopColor',
		'borderRightColor',
		'borderBottomColor',
		'borderLeftColor',
		'borderTopLeftRadius',
		'borderTopRightRadius',
		'borderBottomRightRadius',
		'borderBottomLeftRadius',
		'boxShadow',
		'opacity',
		'cursor',
		'tableLayout'
	];
	const RUN_LOOK = [
		'color',
		'fontFamily',
		'fontSize',
		'fontWeight',
		'fontStyle',
		'textDecorationLine'
	];
	const CONTROL =
		'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=link],[role=menuitem],[role=option],[role=combobox],[role=slider],[contenteditable=true]';
	const LANDMARK = /^(header|nav|main|aside|footer|section|article|form|dialog|table|fieldset)$/;
	const nodes: PageNode[] = [];
	const shown = new Set<string>();
	let folded = 0;
	let cut = false;
	const squash = (s: string | null | undefined) =>
		(s ?? '')
			.replace(/[\u200b\u00ad]/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	const styleOf = (el: Element, pseudo?: string) => getComputedStyle(el, pseudo);
	/** A colour written in a newer form (oklch, lab, color) as the red, green and blue the screen shows. */
	const painted = new Map<string, string>();
	let canvas: CanvasRenderingContext2D | null = null;
	const inRgb = (raw: string) =>
		raw.replace(/\b(?:oklch|oklab|lch|lab|color|hsla?|hwb)\([^()]*\)/g, (c) => {
			const known = painted.get(c);
			if (known) return known;
			if (!canvas) {
				const el = document.createElement('canvas');
				el.width = el.height = 1;
				canvas = el.getContext('2d', { willReadFrequently: true });
			}
			if (!canvas) return c;
			canvas.clearRect(0, 0, 1, 1);
			canvas.fillStyle = c;
			canvas.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = Array.from(canvas.getImageData(0, 0, 1, 1).data);
			const out =
				a === 255
					? `rgb(${r}, ${g}, ${b})`
					: `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
			painted.set(c, out);
			return out;
		});
	const lookOf = (cs: CSSStyleDeclaration, props: string[]) => {
		const out: Look = {};
		for (const p of props)
			out[p] = inRgb(String((cs as unknown as Record<string, string>)[p] ?? ''));
		return out;
	};
	const union = (
		rects: { left: number; top: number; right: number; bottom: number }[]
	): Box | null => {
		const real = rects.filter((r) => r.right - r.left > 0.5 && r.bottom - r.top > 0.5);
		if (!real.length) return null;
		const x = Math.min(...real.map((r) => r.left));
		const y = Math.min(...real.map((r) => r.top));
		const round = (n: number) => Math.round(n * 10) / 10;
		return {
			x: round(x + scrollX),
			y: round(y + scrollY),
			w: round(Math.max(...real.map((r) => r.right)) - x),
			h: round(Math.max(...real.map((r) => r.bottom)) - y)
		};
	};
	/** The place of the words inside an element, pictures and hidden parts left out. With `own`, only of its own text. */
	const inkOf = (el: Element, own = false): Box | null => {
		const rects: DOMRect[] = [];
		const range = document.createRange();
		const walk = (n: Element) => {
			for (const c of Array.from((n.shadowRoot ?? n).childNodes)) {
				if (c.nodeType === 3 && c.textContent?.trim()) {
					range.selectNodeContents(c);
					rects.push(...Array.from(range.getClientRects()));
				} else if (!own && c.nodeType === 1 && !SKIP.test((c as Element).tagName)) {
					if (!hidden(c as Element, styleOf(c as Element))) walk(c as Element);
				}
			}
		};
		walk(el);
		return union(rects);
	};
	/** The surface of a table cell: what its row and section paint shows through it, so a line drawn on the row counts for its cells. */
	const cellLook = (el: Element, look: Look) => {
		if (!/^(td|th)$/i.test(el.tagName)) return look;
		const clear = 'rgba(0, 0, 0, 0)';
		for (
			let up = el.parentElement;
			up && /^(tr|tbody|thead|tfoot)$/i.test(up.tagName);
			up = up.parentElement
		) {
			const l = lookOf(styleOf(up), LOOK);
			if (look.backgroundColor === clear && l.backgroundColor !== clear)
				look.backgroundColor = l.backgroundColor;
			if (up.tagName !== 'TR') continue;
			for (const side of ['Top', 'Bottom'])
				if (parseFloat(look[`border${side}Width`]) === 0 && parseFloat(l[`border${side}Width`]) > 0)
					for (const f of ['Width', 'Style', 'Color'])
						look[`border${side}${f}`] = l[`border${side}${f}`];
		}
		return look;
	};
	const hidden = (el: Element, cs: CSSStyleDeclaration) => {
		if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')
			return true;
		return Number(cs.opacity) === 0;
	};
	const boxOf = (el: Element): Box => {
		const r = el.getBoundingClientRect();
		const round = (n: number) => Math.round(n * 10) / 10;
		return {
			x: round(r.left + scrollX),
			y: round(r.top + scrollY),
			w: round(r.width),
			h: round(r.height)
		};
	};
	/** A text for screen readers only, one pixel large, is not on show. */
	const tiny = (b: Box) => b.w < 2 || b.h < 2;
	/** A line one pixel thick is on show when it is painted and long enough to be a line. */
	const hairline = (b: Box, cs: CSSStyleDeclaration) =>
		Math.max(b.w, b.h) >= 8 && Math.min(b.w, b.h) > 0.4 && isDrawn(cs);
	const inline = (cs: CSSStyleDeclaration) =>
		cs.display.startsWith('inline') || cs.display === 'contents';
	const roleOf = (el: Element) => {
		const own = el.getAttribute('role');
		if (own) return own.split(' ')[0].toLowerCase();
		const t = el.tagName.toLowerCase();
		if (t === 'a') return 'link';
		if (t === 'button' || t === 'summary') return 'button';
		if (/^h[1-6]$/.test(t)) return 'heading';
		if (t === 'select') return 'combobox';
		if (t === 'textarea') return 'textbox';
		if (t === 'input') {
			const type = (el.getAttribute('type') ?? 'text').toLowerCase();
			if (type === 'checkbox' || type === 'radio') return type;
			if (type === 'range') return 'slider';
			if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
			return 'textbox';
		}
		if (t === 'img' || t === 'svg' || t === 'picture' || t === 'video') return 'img';
		if (LANDMARK.test(t)) return t;
		if (t === 'th') return 'columnheader';
		if (t === 'td') return 'cell';
		if (t === 'tr') return 'row';
		if (t === 'li') return 'listitem';
		return '';
	};
	const nameOf = (el: Element) => {
		const by = el.getAttribute('aria-labelledby');
		if (by) {
			const words = squash(
				by
					.split(/\s+/)
					.map((id) => document.getElementById(id)?.textContent ?? '')
					.join(' ')
			);
			if (words) return words.slice(0, 400);
		}
		return squash(
			el.getAttribute('aria-label') ??
				el.getAttribute('alt') ??
				el.getAttribute('title') ??
				(el.tagName.toLowerCase() === 'svg' ? el.querySelector('title')?.textContent : '')
		).slice(0, 400);
	};
	const drawnBefore = (el: Element, which: '::before' | '::after') => {
		const cs = styleOf(el, which);
		const m = /^"((?:[^"\\]|\\.)*)"/.exec(cs.content);
		if (!m || cs.display === 'none') return null;
		// The space at its end belongs to the line it stands in
		const words = m[1].replace(/\\(.)/g, '$1').replace(/\s+/g, ' ');
		// An icon font draws from the private area: that is a picture, not words. A star, a bullet or an arrow is on show like any word
		return words.trim() && !/[\ue000-\uf8ff]/.test(words)
			? { words, look: lookOf(cs, RUN_LOOK) }
			: null;
	};
	const kids = (el: Element): Element[] => {
		const from = el.shadowRoot ?? el;
		const out: Element[] = [];
		for (const c of Array.from(from.children)) {
			if (c.tagName === 'SLOT')
				out.push(...(c as HTMLSlotElement).assignedElements({ flatten: true }));
			else out.push(c);
		}
		return out;
	};
	const SKIP =
		/^(script|style|template|noscript|head|meta|link|title|br|wbr|option|optgroup|source|track)$/i;
	const isPicture = (el: Element) => /^(img|svg|video|picture)$/i.test(el.tagName);
	/** True when everything inside an element is one line of words: inline parts with no control and no picture of their own. */
	const onlyWords = (el: Element): boolean =>
		kids(el).every((c) => {
			if (SKIP.test(c.tagName)) return true;
			const cs = styleOf(c);
			if (hidden(c, cs)) return true;
			if (c.matches(CONTROL) || isPicture(c) || /^(canvas|iframe)$/i.test(c.tagName)) return false;
			const drawn =
				cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
				cs.borderTopStyle !== 'none' ||
				cs.borderBottomStyle !== 'none';
			// A pill inside a line is a thing of its own
			if (cs.display !== 'inline' && cs.display !== 'contents' && (drawn || !inline(cs)))
				return false;
			return onlyWords(c);
		});
	/** The line drawn under or through words: one set on an outer element is drawn through its inner ones, though their style says none. */
	const lineThrough = (from: Element) => {
		const out = new Set<string>();
		for (let el: Element | null = from; el; el = el.parentElement) {
			const cs = styleOf(el);
			for (const l of cs.textDecorationLine.split(' ')) if (l !== 'none') out.add(l);
			if (
				/^inline-/.test(cs.display) ||
				/^(absolute|fixed)$/.test(cs.position) ||
				cs.float !== 'none'
			)
				break;
		}
		return [...out].sort().join(' ') || 'none';
	};
	const partLook = (el: Element, cs: CSSStyleDeclaration) => ({
		...lookOf(cs, RUN_LOOK),
		textDecorationLine: lineThrough(el)
	});
	/** The words of a line with the look of each part, hidden parts left out. */
	const runsOf = (el: Element): [string, Look][] => {
		const out: [string, Look][] = [];
		const add = (words: string, look: Look) => {
			if (!words) return;
			const last = out[out.length - 1];
			if (last && JSON.stringify(last[1]) === JSON.stringify(look)) last[0] += words;
			else out.push([words, look]);
		};
		const walk = (n: Element) => {
			const cs = styleOf(n);
			if (hidden(n, cs) && n !== el) return;
			const before = drawnBefore(n, '::before');
			if (before) add(before.words, before.look);
			for (const c of Array.from((n.shadowRoot ?? n).childNodes)) {
				if (c.nodeType === 3) add((c.textContent ?? '').replace(/\s+/g, ' '), partLook(n, cs));
				else if (c.nodeType === 1 && !SKIP.test((c as Element).tagName)) {
					// Parts that stand beside or under each other are words apart, with or without a space in the markup
					const apart = !inline(styleOf(c as Element));
					if (apart) add(' ', partLook(n, cs));
					walk(c as Element);
					if (apart) add(' ', partLook(n, cs));
				} else if (c.nodeType === 1 && /^(br|wbr)$/i.test((c as Element).tagName))
					add(' ', partLook(n, cs));
			}
			const after = drawnBefore(n, '::after');
			if (after) add(after.words, after.look);
		};
		walk(el);
		const clean = out
			.map(([w, l]) => [w.replace(/\s+/g, ' '), l] as [string, Look])
			.filter(([w]) => w.trim());
		return clean;
	};
	const ownWords = (el: Element) =>
		squash(
			Array.from((el.shadowRoot ?? el).childNodes)
				.filter((n) => n.nodeType === 3)
				.map((n) => n.textContent)
				.join(' ')
		);
	const isDrawn = (cs: CSSStyleDeclaration) =>
		cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
		cs.backgroundImage !== 'none' ||
		cs.boxShadow !== 'none' ||
		['Top', 'Right', 'Bottom', 'Left'].some((s) => {
			const all = cs as unknown as Record<string, string>;
			return all[`border${s}Style`] !== 'none' && parseFloat(all[`border${s}Width`]) > 0;
		});
	/** The shape of an element: its tags with the paint of each. Rows that share it look the same but for their words. */
	const shape = (el: Element, depth = 0): string => {
		const cs = styleOf(el);
		if (cs.display === 'none') return '';
		if (/^svg$/i.test(el.tagName))
			return `svg${cs.color}${el.innerHTML.replace(/ data-dc-tpl="\d+"/g, '')}`;
		const paint = [
			cs.color,
			cs.backgroundColor,
			cs.fontWeight,
			cs.fontSize,
			cs.fontStyle,
			cs.textDecorationLine,
			cs.borderTopWidth + cs.borderTopColor,
			cs.borderBottomWidth + cs.borderBottomColor,
			cs.opacity,
			cs.visibility
		].join();
		return `${el.tagName}[${paint}](${
			depth < 8
				? kids(el)
						.filter((k) => !SKIP.test(k.tagName))
						.map((k) => shape(k, depth + 1))
						.join()
				: ''
		})`;
	};
	/** A mark the style sheet paints with no element and no words: a bar under a tab, a dot. Its place cannot be read. */
	const paintedMark = (el: Element) =>
		(['::before', '::after'] as const).some((which) => {
			const cs = styleOf(el, which);
			return (
				cs.content === '""' &&
				cs.display !== 'none' &&
				Number(cs.opacity) > 0 &&
				isDrawn(cs) &&
				parseFloat(cs.width) !== 0 &&
				parseFloat(cs.height) !== 0
			);
		});
	/** The words of a row by the place they stand in, to tell a label every row repeats from a sample value. */
	const wordsByPlace = (el: Element, at = '', out: Map<string, string> = new Map()) => {
		const own = ownWords(el);
		if (own) out.set(at, own);
		kids(el).forEach((k, i) => wordsByPlace(k, `${at}/${i}`, out));
		return out;
	};

	/** The look of a line of words: the element's, with the letters as its one part really draws them. */
	const wordLook = (
		el: Element,
		cs: CSSStyleDeclaration,
		runs: [string, Look][],
		opacity: number
	) => {
		const look = cellLook(el, lookOf(cs, LOOK));
		look.textDecorationLine = lineThrough(el);
		if (runs.length === 1) Object.assign(look, runs[0][1]);
		look.opacity = String(opacity);
		return look;
	};
	const surface = (look: Look) =>
		look.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
		look.backgroundImage !== 'none' ||
		look.boxShadow !== 'none' ||
		['Top', 'Right', 'Bottom', 'Left'].some(
			(s) => look[`border${s}Style`] !== 'none' && parseFloat(look[`border${s}Width`]) > 0
		);
	/** The colour an icon is drawn in: its first shape's line, or its fill. */
	const iconLook = (el: Element, cs: CSSStyleDeclaration, opacity: number) => {
		const look = lookOf(cs, ['color', 'opacity']);
		const part = el.querySelector('path,circle,rect,line,polyline,polygon,ellipse');
		if (part) {
			const s = styleOf(part);
			look.color = inRgb(s.stroke !== 'none' ? s.stroke : s.fill);
		} else delete look.color;
		look.opacity = String(opacity);
		return look;
	};

	type Context = {
		parent: number;
		path: string;
		row: boolean;
		rowBox: Box | null;
		repeats: Set<string> | null;
		opacity: number;
	};
	const push = (n: Omit<PageNode, 'i'>) => {
		if (nodes.length >= options.max) {
			cut = true;
			return -1;
		}
		const i = nodes.length;
		nodes.push({ i, ...n });
		return i;
	};
	const visit = (el: Element, c: Context) => {
		if (SKIP.test(el.tagName) || cut) return;
		const cs = styleOf(el);
		if (cs.display === 'none') return;
		const tpl = el.getAttribute('data-dc-tpl') ?? '';
		if (tpl) shown.add(tpl);
		if (Number(cs.opacity) === 0) return;
		const box = boxOf(el);
		const role = roleOf(el);
		const step = role || el.tagName.toLowerCase();
		const path = /^(div|span|x-dc|sc-[a-z-]+)$/.test(step)
			? c.path
			: `${c.path} > ${step}`.slice(-400);
		const visible = cs.visibility !== 'hidden' && (!tiny(box) || hairline(box, cs));
		const base = {
			parent: c.parent,
			role,
			path,
			box,
			row: c.row,
			rowBox: c.rowBox,
			tpl,
			placeholder: '',
			ink: null as Box | null,
			drawn: false,
			runs: [] as [string, Look][]
		};
		const opacity = Math.round(c.opacity * Number(cs.opacity) * 100) / 100;
		const isSample = (words: string) => c.row && Boolean(words) && !c.repeats?.has(words);
		if (visible && paintedMark(el))
			push({
				...base,
				kind: 'unread',
				text: '',
				name: `a mark painted by the style sheet at "${squash((el as HTMLElement).innerText).slice(0, 80) || step}"`,
				look: {},
				sample: false
			});
		if (/^(canvas|iframe|object|embed)$/i.test(el.tagName)) {
			// What a drawing or a frame shows is not read, whoever it belongs to: it is named, so somebody looks at it
			if (visible)
				push({
					...base,
					kind: 'unread',
					text: '',
					name: nameOf(el) || el.tagName.toLowerCase(),
					look: {},
					sample: false
				});
			return;
		}
		if (isPicture(el)) {
			if (visible)
				push({
					...base,
					kind: 'picture',
					text: squash(
						Array.from(el.querySelectorAll('text'))
							.map((t) => t.textContent)
							.join(' ')
					),
					name: nameOf(el),
					look: iconLook(el, cs, opacity),
					sample: false
				});
			return;
		}
		if (el.matches(CONTROL)) {
			const field = /^(input|select|textarea)$/i.test(el.tagName);
			const f = el as HTMLInputElement;
			const type = (f.type ?? '').toLowerCase();
			let words = '';
			if (el.tagName === 'SELECT')
				words = squash((el as HTMLSelectElement).selectedOptions[0]?.textContent);
			else if (field)
				words =
					type === 'checkbox' || type === 'radio'
						? f.checked
							? 'checked'
							: 'not checked'
						: type === 'password'
							? ''
							: squash(f.value);
			const simple =
				field ||
				onlyWords(el) ||
				!kids(el).some((k) => k.querySelector(CONTROL) || k.matches(CONTROL));
			const runs = field ? [] : runsOf(el);
			// A large clickable card holds several lines: it is a control, and what is in it is listed as well
			const card = !field && kids(el).length > 0 && !onlyWords(el) && box.h > 90;
			if (!field && !card) words = squash(runs.map(([w]) => w).join(' '));
			// A card is named by the first words in it, so it can be told apart and opened
			const i = visible
				? push({
						...base,
						kind: 'control',
						text: words.slice(0, 1000),
						name: nameOf(el) || (card ? squash((el as HTMLElement).innerText).slice(0, 200) : ''),
						placeholder: squash(f.placeholder ?? ''),
						look: wordLook(el, cs, runs, opacity),
						ink: field ? null : inkOf(el),
						drawn: isDrawn(cs),
						runs: !card && runs.length > 1 ? runs : [],
						sample: field && isSample(words)
					})
				: c.parent;
			if (field) return;
			for (const k of kids(el)) {
				if (card || !simple) visit(k, { ...c, parent: i, path, opacity });
				else
					for (const p of isPicture(k) ? [k] : Array.from(k.querySelectorAll('svg,img')))
						visit(p, { ...c, parent: i, path, opacity });
			}
			return;
		}
		// The page's own words: one line, whatever parts it is made of
		const words = ownWords(el);
		if (
			onlyWords(el) &&
			(words || kids(el).length || drawnBefore(el, '::before') || drawnBefore(el, '::after'))
		) {
			const runs = runsOf(el);
			const text = squash(runs.map(([w]) => w).join(''));
			if (text) {
				if (visible) {
					const look = wordLook(el, cs, runs, opacity);
					push({
						...base,
						kind: 'text',
						text: text.slice(0, 2000),
						name: nameOf(el),
						look,
						ink: inkOf(el),
						drawn: surface(look),
						runs: runs.length > 1 ? runs : [],
						sample: isSample(text)
					});
				}
				return;
			}
		}
		let parent = c.parent;
		if (visible && (isDrawn(cs) || LANDMARK.test(role) || role === 'dialog' || nameOf(el)))
			parent = push({
				...base,
				kind: 'region',
				text: '',
				name: nameOf(el),
				look: wordLook(el, cs, [], opacity),
				drawn: isDrawn(cs),
				sample: false
			});
		if (words && visible)
			push({
				...base,
				parent,
				kind: 'text',
				text: words.slice(0, 2000),
				name: '',
				look: wordLook(el, cs, [], opacity),
				ink: inkOf(el, true),
				sample: isSample(words)
			});
		const inner = kids(el).filter((k) => !SKIP.test(k.tagName));
		// Rows of a table: one example of each shape stands for the rest
		const rows = inner.filter((k) => k.tagName === 'TR' || k.getAttribute('role') === 'row');
		const seen = new Map<string, number>();
		let repeats: Set<string> | null = null;
		if (rows.length > 2) {
			const count = new Map<string, number>();
			for (const r of rows)
				for (const [at, w] of wordsByPlace(r))
					count.set(`${at}|${w}`, (count.get(`${at}|${w}`) ?? 0) + 1);
			repeats = new Set(
				[...count].filter(([, n]) => n * 2 >= rows.length).map(([k]) => k.slice(k.indexOf('|') + 1))
			);
		}
		for (const k of inner) {
			const isRow = repeats !== null && rows.includes(k);
			if (isRow) {
				const s = shape(k);
				const n = seen.get(s) ?? 0;
				seen.set(s, n + 1);
				if (n > 0) {
					folded++;
					// Its template blocks are on show all the same
					for (const t of Array.from(k.querySelectorAll('[data-dc-tpl]')))
						shown.add(t.getAttribute('data-dc-tpl') ?? '');
					continue;
				}
			}
			visit(k, {
				parent,
				path,
				row: c.row || isRow,
				rowBox: isRow ? boxOf(k) : c.rowBox,
				repeats: isRow ? repeats : c.repeats,
				opacity
			});
		}
	};
	const root = options.within ? document.querySelector(options.within) : document.body;
	if (root)
		visit(root, { parent: -1, path: '', row: false, rowBox: null, repeats: null, opacity: 1 });
	return {
		title: document.title,
		width: innerWidth,
		height: innerHeight,
		nodes,
		folded,
		cut,
		shown: [...shown],
		area: options.within && root ? boxOf(root) : null,
		bodyText: squash((document.body as HTMLElement).innerText).slice(0, 200_000)
	};
}

/** collectPage as one expression a page can run. A bundler that keeps function names calls __name, which a page does not have. */
export const collectSource = (options: CollectOptions) =>
	`(()=>{const __name=(f)=>f;return (${collectPage.toString()})(${JSON.stringify(options)})})()`;

/** The words that name a thing: what it shows, else what a screen reader says, else its placeholder. */
export const labelOf = (n: Pick<PageNode, 'text' | 'name' | 'placeholder'>) =>
	n.text || n.name || n.placeholder;

export const hash = (...facts: string[]) =>
	createHash('sha256').update(facts.join('\u0000')).digest('hex').slice(0, 24);

/** A key for each thing that stays the same when the page is read again: its role, words and place in the page, and which one of several it is. */
export function keysOf(board: string, nodes: readonly PageNode[]): string[] {
	const seen = new Map<string, number>();
	return nodes.map((n) => {
		const facts = [board, n.kind, n.role, n.sample ? '' : labelOf(n), n.path].join('\u0000');
		const nth = (seen.get(facts) ?? 0) + 1;
		seen.set(facts, nth);
		return hash(facts, String(nth));
	});
}

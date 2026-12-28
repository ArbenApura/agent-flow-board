// PAIRING A DESIGN WITH THE PAGE BUILT FROM IT, WITH NO MARKS IN EITHER (AFB-20261228-0205)
// The two pages share no markup, so things are paired by what a person sees: the same words in the same order first, then what stands
// between two pairs, then the boxes around them. Places are compared to the box around a thing and to the thing before it, never to
// the page, so one longer name in the real data does not move everything after it. A pair that is not clear is not made: the line
// then says that it was not found, and somebody has to look. Nothing here is a judgment; every difference names both values.
// IMPORTED MODULES
import { labelOf } from './collect.js';
import { colorsMatch as matchColors, normalizeFontWeight, parsePx, primaryFontFamily } from './pairing.js';
// -- CONSTANTS -- //
const PLACE_PX = 2;
const SIZE_PX = 2;
const RADIUS_PX = 1;
const MAX_DIFFS = 12;
const ROOT = -1;
/** The role a painted box with nothing in it gets while two pages are compared: a dot, a bar, a dividing line. */
const MARK = 'mark';
const LETTERS = [
    ['fontFamily', 'font'],
    ['fontSize', 'text size'],
    ['fontWeight', 'weight'],
    ['fontStyle', 'style'],
    ['color', 'colour'],
    ['textDecorationLine', 'decoration']
];
const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
const colorsMatch = (a, b) => matchColors(a, b).equal;
// -- FUNCTIONS: WORDS -- //
/** The words as the screen shows them: capitals made by CSS are capitals. */
export function shownWords(n) {
    const words = labelOf(n);
    if (!n.text)
        return words;
    switch (n.look.textTransform) {
        case 'uppercase':
            return words.toUpperCase();
        case 'lowercase':
            return words.toLowerCase();
        case 'capitalize':
            return words.replace(/(^|[\s(/-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
        default:
            return words;
    }
}
const plainOf = (s) => s
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, '')
    .toLowerCase();
const sameWords = (a, b) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
const itemOf = (n) => {
    const words = shownWords(n);
    return { n, words, plain: plainOf(words) };
};
/** Text and controls are one family for pairing: a design draws a link where the page has plain words, and that is a difference to name. */
const family = (n) => n.kind !== 'picture' ? 'words' : n.role === MARK ? 'mark' : 'picture';
const isField = (n) => ['textbox', 'combobox', 'slider', 'checkbox', 'radio', 'switch', 'spinbutton'].includes(n.role);
// -- FUNCTIONS: PAIRING -- //
/** The longest run of equal words in the same order: pairs of positions. */
export function inOrder(a, b) {
    const w = b.length + 1;
    const best = new Uint16Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
            best[i * w + j] =
                a[i] && a[i] === b[j]
                    ? best[(i + 1) * w + j + 1] + 1
                    : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
    const out = [];
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] && a[i] === b[j] && best[i * w + j] === best[(i + 1) * w + j + 1] + 1)
            out.push([i++, j++]);
        else if (best[(i + 1) * w + j] >= best[i * w + j + 1])
            i++;
        else
            j++;
    }
    return out;
}
/** True when two unpaired things in the same gap can stand for each other. */
const alike = (d, p) => {
    if (family(d.n) !== family(p.n))
        return false;
    if (d.n.kind === 'picture')
        return true;
    if (isField(d.n) !== isField(p.n))
        return false;
    return d.n.kind === p.n.kind || d.n.sample;
};
/** Pairs words, controls and pictures. Answers the partner's position for each design position; several may share one partner. */
function pairLeaves({ design, page, hints }) {
    const pairs = new Map();
    const taken = new Set();
    /** One line of the design that is several things in the page: the further ones. */
    const joined = new Map();
    /** Several lines of the design that are one thing in the page. */
    const parts = new Set();
    const pair = (d, p) => {
        pairs.set(d, p);
        taken.add(p);
    };
    // 1. WHAT THE PAIR FILE SAYS
    for (const [d, h] of hints) {
        if (!h.words)
            continue;
        const want = plainOf(h.words);
        const p = page.findIndex((x, i) => !taken.has(i) && x.plain === want);
        if (p >= 0)
            pair(d, p);
    }
    // 2. THE SAME WORDS IN THE SAME ORDER
    const free = (list, used) => list.map((_, i) => i).filter((i) => !used(i));
    const tokens = (list, at) => at.map((i) => (list[i].n.kind === 'picture' ? '' : list[i].plain));
    {
        const d = free(design, (i) => pairs.has(i) || Boolean(hints.get(i)?.words));
        const p = free(page, (i) => taken.has(i));
        for (const [i, j] of inOrder(tokens(design, d), tokens(page, p)))
            pair(d[i], p[j]);
    }
    // 3. THE SAME WORDS SOMEWHERE ELSE: STILL ITS PARTNER, ITS PLACE WILL SAY SO. ONLY WHEN THERE IS NO DOUBT WHICH ONE
    const byWords = new Map();
    for (const i of free(page, (x) => taken.has(x)))
        if (page[i].plain && page[i].n.kind !== 'picture')
            byWords.set(page[i].plain, [...(byWords.get(page[i].plain) ?? []), i]);
    const lone = new Map();
    for (const i of free(design, (x) => pairs.has(x)))
        if (design[i].plain)
            lone.set(design[i].plain, (lone.get(design[i].plain) ?? 0) + 1);
    for (const i of free(design, (x) => pairs.has(x))) {
        const at = byWords.get(design[i].plain);
        if (design[i].n.kind !== 'picture' &&
            at?.length === 1 &&
            lone.get(design[i].plain) === 1 &&
            !taken.has(at[0]))
            pair(i, at[0]);
    }
    // 4. WHAT STANDS BETWEEN TWO PAIRS: ONE LINE MADE OF PARTS, THEN THE SAME NUMBER OF THINGS OF THE SAME KIND
    const gaps = () => {
        const steady = [];
        let last = -1;
        for (const [d, p] of [...pairs].sort((a, b) => a[0] - b[0]))
            if (p > last && !parts.has(d)) {
                steady.push([d, p]);
                last = p;
            }
        const out = [];
        let from = [-1, -1];
        for (const to of [...steady, [design.length, page.length]]) {
            const d = [];
            const p = [];
            for (let i = from[0] + 1; i < to[0]; i++)
                if (!pairs.has(i) && !hints.get(i)?.words)
                    d.push(i);
            for (let i = from[1] + 1; i < to[1]; i++)
                if (!taken.has(i))
                    p.push(i);
            if (d.length && p.length)
                out.push({ d, p });
            from = to;
        }
        return out;
    };
    const joins = (whole, list, at, from) => {
        let made = '';
        for (let k = from; k < at.length && k < from + 8; k++) {
            if (list[at[k]].n.kind === 'picture')
                return 0;
            made += list[at[k]].plain;
            if (made === whole)
                return k - from + 1;
            if (!whole.startsWith(made))
                return 0;
        }
        return 0;
    };
    for (const g of gaps()) {
        for (const d of g.d)
            for (let k = 0; design[d].plain && k < g.p.length; k++) {
                const n = joins(design[d].plain, page, g.p, k);
                if (n < 2 || g.p.slice(k, k + n).some((p) => taken.has(p)))
                    continue;
                pair(d, g.p[k]);
                joined.set(d, g.p.slice(k + 1, k + n));
                for (const p of g.p.slice(k, k + n))
                    taken.add(p);
                break;
            }
        for (const p of g.p)
            for (let k = 0; !taken.has(p) && page[p].plain && k < g.d.length; k++) {
                const n = joins(page[p].plain, design, g.d, k);
                if (n < 2 || g.d.slice(k, k + n).some((d) => pairs.has(d)))
                    continue;
                for (const d of g.d.slice(k, k + n)) {
                    pair(d, p);
                    parts.add(d);
                }
            }
    }
    for (const g of gaps()) {
        for (const kind of ['words', 'picture', 'mark']) {
            const d = g.d.filter((i) => family(design[i].n) === kind);
            const p = g.p.filter((i) => family(page[i].n) === kind);
            // The same number of things of the same kinds, one after the other: each stands for its neighbour's neighbour
            if (d.length === p.length && d.every((i, k) => alike(design[i], page[p[k]]))) {
                d.forEach((i, k) => pair(i, p[k]));
                continue;
            }
            // One picture or mark more or less: those of the same size in the same order still belong together
            if (kind !== 'words') {
                const size = (n) => `${Math.round(n.box.w)}x${Math.round(n.box.h)}`;
                for (const [i, j] of inOrder(d.map((x) => size(design[x].n)), p.map((x) => size(page[x].n))))
                    pair(d[i], p[j]);
                continue;
            }
            // Otherwise only sample values of a row are clear: they follow the order of the row
            let next = 0;
            for (const i of d) {
                if (!design[i].n.sample)
                    continue;
                const k = p.findIndex((x, at) => at >= next &&
                    page[x].n.row &&
                    page[x].n.role === design[i].n.role &&
                    alike(design[i], page[x]));
                if (k < 0)
                    continue;
                pair(i, p[k]);
                next = k + 1;
            }
        }
    }
    return { pairs, joined, parts };
}
// -- FUNCTIONS: BOXES AROUND THINGS -- //
const SURFACE = /^(background|border|boxShadow|padding)/;
/**
 * A pill is one element in one page and a box around a line in another. A box with a surface that holds one plain line and nothing else
 * is taken as that line with a surface, in both pages. Answers the nodes with such lines changed, and which line each such box became.
 */
export function foldPills(nodes) {
    const kids = new Map();
    for (const n of nodes)
        kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
    const became = new Map();
    const changed = new Map();
    for (const box of nodes) {
        if (box.kind !== 'region' ||
            !box.drawn ||
            /^(cell|columnheader|row|table|dialog)$/.test(box.role))
            continue;
        const inner = kids.get(box.i) ?? [];
        const line = inner[0];
        if (inner.length !== 1 || line.kind !== 'text' || line.drawn)
            continue;
        const surface = Object.fromEntries(Object.entries(box.look).filter(([k]) => SURFACE.test(k)));
        became.set(box.i, line.i);
        changed.set(line.i, { ...line, drawn: true, box: box.box, look: { ...line.look, ...surface } });
    }
    // A painted box that holds no word, control or picture is a thing of its own, paired by where it stands like a picture
    const holds = insideOf(nodes);
    for (const box of nodes)
        if (box.kind === 'region' &&
            box.drawn &&
            !holds.has(box.i) &&
            !/^(cell|columnheader|row)$/.test(box.role))
            changed.set(box.i, { ...box, kind: 'picture', role: MARK });
    return { nodes: nodes.map((n) => changed.get(n.i) ?? n), became };
}
const treeOf = (nodes, keep) => {
    const byId = new Map(nodes.map((n) => [n.i, n]));
    const up = new Map();
    const kids = new Map();
    for (const n of nodes) {
        if (!keep(n.i))
            continue;
        let p = n.parent;
        while (p !== ROOT && !keep(p))
            p = byId.get(p)?.parent ?? ROOT;
        up.set(n.i, p);
        kids.set(p, [...(kids.get(p) ?? []), n.i]);
    }
    return { up, kids };
};
/** The words, controls and pictures inside each region, by number. */
const insideOf = (nodes) => {
    const byId = new Map(nodes.map((n) => [n.i, n]));
    const out = new Map();
    for (const n of nodes) {
        if (n.kind === 'region')
            continue;
        for (let p = byId.get(n.parent); p; p = byId.get(p.parent))
            out.set(p.i, [...(out.get(p.i) ?? []), n.i]);
    }
    return out;
};
/** Pairs each box of the design with the box of the page that holds the same things. */
function pairRegions(design, page, partner, inD, inP) {
    const designOf = new Map([...partner].map(([d, p]) => [p, d]));
    const out = new Map();
    const used = new Set();
    const options = [];
    const boxesP = page.filter((n) => n.kind === 'region');
    for (const d of design) {
        if (d.kind !== 'region')
            continue;
        const held = new Set(inD.get(d.i) ?? []);
        for (const p of boxesP) {
            const holds = inP.get(p.i) ?? [];
            const both = holds.filter((i) => held.has(designOf.get(i) ?? -2)).length;
            const named = Boolean(d.name) && plainOf(d.name) === plainOf(p.name);
            if (!both && !named)
                continue;
            const all = held.size + holds.length - both;
            const share = all ? both / all : 0;
            if (share < 0.5 && !named)
                continue;
            // Two boxes around the same things are told apart by their size and surface
            const size = Math.min(d.box.w, p.box.w) / Math.max(d.box.w, p.box.w, 1) +
                Math.min(d.box.h, p.box.h) / Math.max(d.box.h, p.box.h, 1);
            options.push({
                d,
                p,
                score: share * 4 +
                    (named ? 1 : 0) +
                    (d.drawn === p.drawn ? 1 : 0) +
                    size / 2 +
                    (d.role === p.role ? 0.2 : 0)
            });
        }
    }
    for (const o of options.sort((a, b) => b.score - a.score || a.d.i - b.d.i)) {
        if (out.has(o.d.i) || used.has(o.p.i))
            continue;
        out.set(o.d.i, o.p.i);
        used.add(o.p.i);
    }
    return out;
}
// -- FUNCTIONS: LOOK -- //
/** How two looks differ, in words a person can act on. `letters` are compared for words, the surface for whatever has one. */
export function lookDifferences(d, p, what) {
    const out = [];
    const say = (name, now, was) => out.push(`${name} is ${now}, the design has ${was}`);
    if (what.letters) {
        out.push(...letterDifferences(d, p));
        const gap = (raw) => (raw === 'normal' ? 0 : (parsePx(raw) ?? 0));
        if (Math.abs(gap(d.letterSpacing) - gap(p.letterSpacing)) > 0.1)
            say('letter spacing', p.letterSpacing, d.letterSpacing);
        const [ld, lp] = [parsePx(d.lineHeight), parsePx(p.lineHeight)];
        if (what.lines && ld !== null && lp !== null && Math.abs(ld - lp) > 0.6)
            say('line height', p.lineHeight, d.lineHeight);
    }
    if (d.opacity !== undefined && Math.abs(Number(d.opacity) - Number(p.opacity)) > 0.02)
        say('opacity', p.opacity, d.opacity);
    if (!what.surface)
        return out;
    if (!colorsMatch(d.backgroundColor, p.backgroundColor))
        say('background', p.backgroundColor, d.backgroundColor);
    if (d.backgroundImage !== p.backgroundImage)
        say('background picture', p.backgroundImage.slice(0, 60), d.backgroundImage.slice(0, 60));
    if (shadowOf(d.boxShadow) !== shadowOf(p.boxShadow))
        say('shadow', shadowOf(p.boxShadow), shadowOf(d.boxShadow));
    const lineOf = (l, s) => {
        const w = l[`border${s}Style`] === 'none' ? 0 : (parsePx(l[`border${s}Width`]) ?? 0);
        return { w, style: l[`border${s}Style`], color: l[`border${s}Color`] };
    };
    const lines = [];
    for (const s of SIDES) {
        const a = lineOf(d, s);
        const b = lineOf(p, s);
        const text = (x) => (x.w ? `${x.w}px ${x.style} ${x.color}` : 'none');
        if (Math.abs(a.w - b.w) > 0.3 ||
            (a.w && b.w && (a.style !== b.style || !colorsMatch(a.color, b.color))))
            lines.push([s.toLowerCase(), text(b), text(a)]);
    }
    if (lines.length === 4 && new Set(lines.map(([, b, a]) => `${b}|${a}`)).size === 1)
        say('border', lines[0][1], lines[0][2]);
    else
        for (const [s, b, a] of lines)
            say(`${s} border`, b, a);
    const most = Math.min(what.box.w, what.box.h) / 2;
    const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].filter((c) => {
        const r = (l) => Math.min(most, parsePx((l[`border${c}Radius`] ?? '0px').split(' ')[0]) ?? 0);
        return Math.abs(r(d) - r(p)) > RADIUS_PX;
    });
    if (corners.length)
        say('corner', p[`border${corners[0]}Radius`], d[`border${corners[0]}Radius`]);
    return out;
}
/** A shadow with its empty layers left out: Tailwind writes several that paint nothing. */
const shadowOf = (raw) => {
    const layers = raw
        .split(/,(?![^(]*\))/)
        .map((s) => s.trim())
        .filter((s) => s && s !== 'none' && !/rgba\([^)]*, 0\)/.test(s) && !/(?:^|\) )0px 0px 0px 0px/.test(s));
    return layers.join(', ') || 'none';
};
const letter = (l, p) => {
    const raw = l[p] ?? '';
    if (p === 'fontFamily')
        return primaryFontFamily(raw).replace(/ variable$/, '');
    if (p === 'fontWeight')
        return normalizeFontWeight(raw);
    return raw;
};
function letterDifferences(d, p) {
    const out = [];
    for (const [prop, name] of LETTERS) {
        const a = letter(d, prop);
        const b = letter(p, prop);
        const same = prop === 'color' ? colorsMatch(d.color, p.color) : a === b;
        if (!same)
            out.push(`${name} is ${b}, the design has ${a}`);
    }
    return out;
}
/** The look of every letter of a line, spaces left out: how two lines with other parts are compared. */
const letters = (n) => (n.runs.length ? n.runs : [[n.text, n.look]]).flatMap(([w, l]) => Array.from(w.replace(/\s+/g, ''), () => l));
/** Compares the letters of two lines with the same words one by one, and names the words where they differ. */
function wordDifferences(d, ps, sameText) {
    const a = letters(d);
    const b = ps.flatMap(letters);
    if (!a.length || !b.length)
        return [];
    if (!sameText || a.length !== b.length)
        return letterDifferences({ ...d.look, ...a[0] }, { ...ps[0].look, ...b[0] });
    const out = new Map();
    const text = Array.from(d.text.replace(/\s+/g, ''));
    let last = null;
    for (let i = 0; i < a.length; i++) {
        const id = `${letter(a[i], 'fontFamily')}|${JSON.stringify(a[i])}|${JSON.stringify(b[i])}`;
        if (id === last)
            continue;
        last = id;
        for (const diff of letterDifferences(a[i], b[i]))
            if (!out.has(diff)) {
                let to = i;
                while (to < a.length && JSON.stringify(a[to]) === JSON.stringify(a[i]))
                    to++;
                out.set(diff, to - i === a.length ? '' : ` (at "${text.slice(i, Math.min(to, i + 24)).join('')}")`);
            }
    }
    return [...out].map(([diff, at]) => diff + at);
}
// -- FUNCTIONS: PLACE -- //
const right = (b) => b.x + b.w;
const bottom = (b) => b.y + b.h;
const near = (a, b, px = PLACE_PX) => Math.abs(a - b) <= px;
const join = (boxes) => {
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    return { x, y, w: Math.max(...boxes.map(right)) - x, h: Math.max(...boxes.map(bottom)) - y };
};
/** What is measured of a thing: words by where the letters stand, everything with a surface by its box. */
const spot = (n) => (n.kind === 'text' && !n.drawn && n.ink ? n.ink : n.box);
/** Which way one thing lies from another. */
const way = (from, to) => {
    if (to.y >= bottom(from) - 3)
        return 'below';
    if (bottom(to) <= from.y + 3)
        return 'above';
    return to.x + to.w / 2 >= from.x + from.w / 2 ? 'right of' : 'left of';
};
const px = (n) => `${Math.round(n * 10) / 10}px`;
/** Compares where a thing stands inside the box around it. */
function placeDifferences(d, p, name) {
    const out = [];
    if (d.before && p.before) {
        const [was, now] = [way(d.before, d.me), way(p.before, p.me)];
        if (was !== now)
            return [`stands ${now} "${name}", the design has it ${was} it`];
        // Side by side: the space between the two is what a person sees
        const sideways = was === 'right of' || was === 'left of';
        const space = (a) => was === 'right of'
            ? a.me.x - right(a.before)
            : was === 'left of'
                ? a.before.x - right(a.me)
                : was === 'below'
                    ? a.me.y - bottom(a.before)
                    : a.before.y - bottom(a.me);
        const across = sideways ? acrossOk(d, p, space) : acrossOk(d, p, null);
        if (!across.ok)
            out.push(sideways ? `is ${px(space(p))} from "${name}", the design has ${px(space(d))}` : across.say);
        const down = sideways ? downOk(d, p, null) : downOk(d, p, space);
        if (!down.ok)
            out.push(sideways ? down.say : `is ${px(space(p))} ${was} "${name}", the design has ${px(space(d))}`);
        return out;
    }
    const across = acrossOk(d, p, null);
    if (!across.ok)
        out.push(across.say);
    const down = downOk(d, p, null);
    if (!down.ok)
        out.push(down.say);
    return out;
}
/** Sideways: the left edge, the centre, the right edge or the space to the thing before it explains the place. */
function acrossOk(d, p, space) {
    const left = (a) => a.me.x - a.box.x;
    const end = (a) => right(a.box) - right(a.me);
    const ok = near(left(d), left(p)) ||
        (space !== null && near(space(d), space(p))) ||
        (near(d.box.w, p.box.w) && near(end(d), end(p))) ||
        (near(left(d), end(d)) && near(left(p), end(p)));
    return {
        ok,
        say: `starts ${px(left(p))} from the left of its box, the design has ${px(left(d))}`
    };
}
function downOk(d, p, space) {
    const top = (a) => a.me.y - a.box.y;
    const end = (a) => bottom(a.box) - bottom(a.me);
    const ok = near(top(d), top(p)) ||
        (space !== null && near(space(d), space(p))) ||
        (near(d.box.h, p.box.h) && near(end(d), end(p))) ||
        (near(top(d), end(d)) && near(top(p), end(p)));
    return { ok, say: `starts ${px(top(p))} from the top of its box, the design has ${px(top(d))}` };
}
/** Compares the listed things of a design with those of the built page. Both lists hold only what `listed` keeps. */
export function comparePages(raw) {
    const d = foldPills(raw.allDesign);
    const p = foldPills(raw.allPage);
    const kept = (list, f) => {
        const now = new Map(f.nodes.map((n) => [n.i, n]));
        return list.filter((n) => !f.became.has(n.i)).map((n) => now.get(n.i));
    };
    const r = compareFolded({
        ...raw,
        design: kept(raw.design, d),
        page: kept(raw.page, p),
        allDesign: d.nodes,
        allPage: p.nodes
    });
    const byLine = new Map(r.results.map((x) => [x.index, x]));
    return {
        extras: r.extras,
        // The box of a pill has a line of its own in the design's list: it is as good as the pill it became
        results: raw.design.map((n) => {
            const line = d.became.get(n.i);
            const x = byLine.get(line ?? n.i);
            if (line === undefined)
                return x;
            const diffs = x.diffs.filter((s) => !/^(reads|text size|font|weight|style|decoration|letter spacing|line height|placeholder)/.test(s) && !/^colour is/.test(s));
            return { index: n.i, ok: diffs.length === 0, diffs, sample: false };
        })
    };
}
function compareFolded(o) {
    const hints = o.hints ?? new Map();
    const leafD = o.design.filter((n) => n.kind !== 'region' && n.kind !== 'unread').map(itemOf);
    const leafP = o.page.filter((n) => n.kind !== 'region' && n.kind !== 'unread').map(itemOf);
    const at = new Map(leafD.map((x, i) => [x.n.i, i]));
    const { pairs, joined, parts } = pairLeaves({
        design: leafD,
        page: leafP,
        hints: new Map([...hints].filter(([i]) => at.has(i)).map(([i, h]) => [at.get(i), h]))
    });
    const partner = new Map([...pairs].map(([d, p]) => [leafD[d].n.i, leafP[p].n.i]));
    const allParts = new Map([...pairs].map(([d, p]) => [
        leafD[d].n.i,
        [leafP[p].n, ...(joined.get(d) ?? []).map((i) => leafP[i].n)]
    ]));
    const nodeD = new Map(o.allDesign.map((n) => [n.i, n]));
    const nodeP = new Map(o.allPage.map((n) => [n.i, n]));
    const insideD = insideOf(o.allDesign);
    const insideP = insideOf(o.allPage);
    const regions = pairRegions(o.design, o.page, partner, insideD, insideP);
    for (const [d, p] of regions)
        partner.set(d, p);
    // ONLY A BOX THAT IS A BOX IN BOTH PAGES, AND THAT HOLDS THE PARTNERS, IS SOMETHING TO MEASURE FROM
    const holds = (p, inner) => {
        for (let n = nodeP.get(inner)?.parent ?? ROOT; n !== ROOT; n = nodeP.get(n)?.parent ?? ROOT)
            if (n === p)
                return true;
        return false;
    };
    // A box with no surface is nothing a person sees, so nothing is measured from it: two pages wrap the same things in other ways
    const seenBox = (i) => nodeD.get(i).kind !== 'region' || (nodeD.get(i).drawn && nodeP.get(partner.get(i)).drawn);
    const tree = treeOf(o.allDesign, (i) => partner.has(i) && !parts.has(at.get(i) ?? -2) && seenBox(i));
    // A part of the page is measured from what was found in it, since the design is read whole and has more around it
    const found2 = [...partner.keys()].filter((i) => !parts.has(at.get(i) ?? -2));
    const partD = o.part && found2.length ? join(found2.map((i) => spot(nodeD.get(i)))) : null;
    const partP = partD ? join(found2.map((i) => spot(nodeP.get(partner.get(i))))) : null;
    const boxAround = (d, p) => {
        for (let up = tree.up.get(d) ?? ROOT; up !== ROOT; up = tree.up.get(up) ?? ROOT)
            if (holds(partner.get(up), p))
                return [nodeD.get(up).box, nodeP.get(partner.get(up)).box];
        if (partD && partP)
            return [partD, partP];
        return [
            { x: 0, y: 0, w: o.widthDesign, h: 1e6 },
            { ...o.area, h: 1e6 }
        ];
    };
    const spotP = (d) => {
        const many = allParts.get(d);
        return many && many.length > 1 ? join(many.map(spot)) : spot(nodeP.get(partner.get(d)));
    };
    const paired = new Set([...allParts.values()].flat().map((n) => n.i));
    for (const p of regions.values())
        paired.add(p);
    // WORDS, CONTROLS AND PICTURES FIRST; A BOX IS JUDGED AFTER WHAT IS IN IT
    const found = new Map();
    const otherWords = new Set();
    const tables = new Set();
    const tableOf = (n) => {
        for (let up = nodeD.get(n.parent); up; up = nodeD.get(up.parent))
            if (up.role === 'table')
                return up.i;
        return / table( |$)/.test(n.path) ? -3 : null;
    };
    for (const d of o.design) {
        if (d.kind === 'region' || d.kind === 'unread' || !partner.has(d.i))
            continue;
        const ps = allParts.get(d.i);
        const same = parts.has(at.get(d.i)) || sameWords(shownWords(d), ps.map(shownWords).join(''));
        if (d.kind !== 'picture' && !same) {
            otherWords.add(d.i);
            const t = tableOf(d);
            if (t !== null)
                tables.add(t);
        }
    }
    for (const d of o.design) {
        if (d.kind === 'region')
            continue;
        if (d.kind === 'unread') {
            found.set(d.i, {
                index: d.i,
                ok: false,
                diffs: ['cannot be read by the comparison'],
                sample: false
            });
            continue;
        }
        if (!partner.has(d.i)) {
            found.set(d.i, {
                index: d.i,
                ok: false,
                diffs: ['not found in the built page'],
                sample: false
            });
            continue;
        }
        const ps = allParts.get(d.i);
        const p = ps[0];
        const diffs = [];
        const split = parts.has(at.get(d.i));
        const sample = otherWords.has(d.i) && (d.sample || Boolean(hints.get(d.i)?.sample));
        if (d.kind !== 'picture') {
            if (otherWords.has(d.i) && !sample)
                diffs.push(`reads "${ps.map(shownWords).join(' ').slice(0, 120)}", the design has "${shownWords(d).slice(0, 120)}"`);
            if (d.kind === 'control' && p.kind !== 'control')
                diffs.push(`is plain words, the design has a ${d.role || 'control'}`);
            if (d.placeholder && p.placeholder !== d.placeholder && isField(d))
                diffs.push(`placeholder is "${p.placeholder.slice(0, 80)}", the design has "${d.placeholder.slice(0, 80)}"`);
            if (!split)
                diffs.push(...wordDifferences(d, ps, !otherWords.has(d.i)));
        }
        const cell = /^(cell|columnheader|rowheader)$/.test(d.role);
        if (!split)
            diffs.push(...lookDifferences(d.look, p.look, {
                letters: false,
                surface: (d.kind !== 'picture' || d.role === MARK) && ps.length === 1 && (d.drawn || p.drawn),
                box: d.box,
                lines: false
            }));
        if (d.kind === 'picture' &&
            d.role !== MARK &&
            d.look.color &&
            p.look.color &&
            !colorsMatch(d.look.color, p.look.color))
            diffs.push(`colour is ${p.look.color}, the design has ${d.look.color}`);
        if (d.kind !== 'picture' && !split) {
            const more = lookDifferences(d.look, p.look, {
                letters: true,
                surface: false,
                box: d.box,
                lines: d.kind === 'text'
            });
            diffs.push(...more.filter((m) => /^(letter spacing|line height)/.test(m)));
        }
        // SIZE: WORDS BY THEIR LINES, A CONTROL, A PILL AND A PICTURE BY THEIR BOX
        const mine = spot(d);
        const theirs = spotP(d.i);
        if (d.kind === 'picture' || d.kind === 'control' || (d.drawn && !cell)) {
            const pad = (n) => (n.ink ? n.box.w - n.ink.w : n.box.w);
            const fits = otherWords.has(d.i) && near(pad(d), pad(p), 3);
            if (!near(mine.w, theirs.w, SIZE_PX) && !fits)
                diffs.push(`is ${px(theirs.w)} wide, the design has ${px(mine.w)}`);
            if (!near(mine.h, theirs.h, SIZE_PX))
                diffs.push(`is ${px(theirs.h)} high, the design has ${px(mine.h)}`);
            // The words inside: a button of the right size with its words in the wrong place is another button
            if (d.ink && p.ink && ps.length === 1 && !split) {
                const inner = placeDifferences({ me: d.ink, box: d.box, before: null }, { me: p.ink, box: p.box, before: null }, '');
                const moved = otherWords.has(d.i)
                    ? inner.filter((s) => !s.includes('from the left') || !near(d.ink.x - d.box.x, p.ink.x - p.box.x))
                    : inner;
                if (!otherWords.has(d.i) || !fits)
                    diffs.push(...moved.map((s) => `its words: ${s}`));
            }
        }
        else if (!split &&
            !cell &&
            !otherWords.has(d.i) &&
            !near(mine.h, theirs.h, SIZE_PX) &&
            diffs.length === 0)
            diffs.push(`its lines are ${px(theirs.h)} high, the design has ${px(mine.h)}`);
        // The height of a row, said once on its first thing, when nothing in it runs over more lines than in the design
        if (d.rowBox && p.rowBox && !near(d.rowBox.h, p.rowBox.h, SIZE_PX)) {
            const y = d.rowBox.y;
            const mates = o.design.filter((n) => n.rowBox?.y === y && n.kind !== 'region' && partner.has(n.i));
            if (mates[0]?.i === d.i && mates.every((n) => near(spot(n).h, spotP(n.i).h, 3) || n.drawn))
                diffs.push(`its row is ${px(p.rowBox.h)} high, the design has ${px(d.rowBox.h)}`);
        }
        found.set(d.i, { index: d.i, ok: false, diffs, sample });
    }
    // WHERE EACH THING STANDS, AMONG WHAT SHARES ITS BOX
    const placeOf = (d) => {
        const t = tableOf(d);
        const p = nodeP.get(partner.get(d.i));
        // The widths of the columns of a table follow its data, unless the design fixes them: with other data in it, only their order says
        // something, so each thing must still stand on the same side of the one before it in its row
        if (t !== null && (d.row || tables.has(t)) && nodeD.get(t)?.look.tableLayout !== 'fixed') {
            const row = tree.kids.get(tree.up.get(d.i) ?? ROOT) ?? [];
            const before = row[row.indexOf(d.i) - 1];
            if (before === undefined || tableOf(nodeD.get(before)) !== t)
                return [];
            const was = way(spot(nodeD.get(before)), spot(d));
            const now = way(spotP(before), spotP(d.i));
            const sideways = (w) => w === 'right of' || w === 'left of';
            return sideways(was) && sideways(now) && was !== now
                ? [
                    `stands ${now} "${labelOf(nodeD.get(before)).slice(0, 60)}", the design has it ${was} it`
                ]
                : [];
        }
        let [boxD, boxP] = boxAround(d.i, p.i);
        const siblings = tree.kids.get(tree.up.get(d.i) ?? ROOT) ?? [];
        const k = siblings.indexOf(d.i);
        const prev = k > 0 ? siblings[k - 1] : null;
        // The thing right before it in the design must be its neighbour in the page too, or the space between says nothing
        const known = prev !== null && Math.abs(boxAround(prev, partner.get(prev))[1].x - boxP.x) < 0.1;
        const lost = k > 0 &&
            o.design.some((n) => n.i > siblings[k - 1] && n.i < d.i && !partner.has(n.i) && n.kind !== 'region');
        // Rows were folded away between two examples, so a thing in a row is measured from its row and from what stands beside it there
        const rowD = d.rowBox;
        const rowP = p.rowBox;
        const sameRow = (a, b) => a?.y === b?.y;
        const before = known &&
            !lost &&
            sameRow(nodeD.get(prev).rowBox, rowD) &&
            sameRow(nodeP.get(partner.get(prev)).rowBox, rowP)
            ? prev
            : null;
        if (rowD && rowP) {
            boxD = { ...boxD, y: rowD.y, h: rowD.h };
            boxP = { ...boxP, y: rowP.y, h: rowP.h };
        }
        return placeDifferences({ me: spot(d), box: boxD, before: before !== null ? spot(nodeD.get(before)) : null }, { me: spotP(d.i), box: boxP, before: before !== null ? spotP(before) : null }, before !== null
            ? (labelOf(nodeD.get(before)) || nodeD.get(before).role || 'the box before it').slice(0, 60)
            : '');
    };
    for (const d of o.design) {
        if (d.kind === 'region' || !partner.has(d.i) || parts.has(at.get(d.i) ?? -2))
            continue;
        found.get(d.i).diffs.push(...placeOf(d));
    }
    for (const d of [...o.design].reverse()) {
        if (d.kind !== 'region')
            continue;
        const inner = insideD.get(d.i) ?? [];
        if (!regions.has(d.i)) {
            // A box with no surface is only a way of writing the page: what is in it counts, and that has lines of its own
            const bare = !d.drawn && inner.every((i) => partner.has(i) || !found.has(i));
            found.set(d.i, {
                index: d.i,
                ok: false,
                diffs: bare ? [] : ['no such box in the built page'],
                sample: false
            });
            continue;
        }
        const p = nodeP.get(regions.get(d.i));
        const diffs = d.drawn || p.drawn
            ? lookDifferences(d.look, p.look, {
                letters: false,
                surface: true,
                box: d.box,
                lines: false
            })
            : [];
        const other = inner.some((i) => otherWords.has(i) || !partner.has(i)) ||
            (insideP.get(p.i) ?? []).some((i) => !paired.has(i));
        const troubled = o.design.some((n) => found.get(n.i)?.diffs.length && isInside(n, d.i, nodeD));
        if (d.drawn && p.drawn) {
            const room = (n, all, of) => {
                const boxes = all
                    .map((i) => of.get(i))
                    .filter((x) => Boolean(x))
                    .map(spot);
                return boxes.length ? n.box.w - join(boxes).w : n.box.w;
            };
            const fits = other && near(room(d, inner, nodeD), room(p, insideP.get(p.i) ?? [], nodeP), 3);
            if (!near(d.box.w, p.box.w, SIZE_PX) && !fits)
                diffs.push(`is ${px(p.box.w)} wide, the design has ${px(d.box.w)}`);
            // Its height follows what is in it, so it is only judged when all of that is right
            if (!other && !troubled && !near(d.box.h, p.box.h, SIZE_PX))
                diffs.push(`is ${px(p.box.h)} high, the design has ${px(d.box.h)}`);
            diffs.push(...placeOf(d));
        }
        found.set(d.i, { index: d.i, ok: false, diffs, sample: false });
    }
    const results = o.design.map((d) => {
        const r = found.get(d.i);
        return {
            ...r,
            ok: r.diffs.length === 0,
            diffs: r.diffs.slice(0, MAX_DIFFS).map((x) => x.slice(0, 300))
        };
    });
    // WHAT ONLY THE PAGE SHOWS. A VALUE IN A FURTHER ROW OF REAL DATA, OR A BOX WITH NO SURFACE, IS NOT NEWS
    const twin = (n) => `${n.kind}|${n.role}|${n.path}|${plainOf(labelOf(n))}`;
    const inRows = new Set(o.page.filter((n) => n.row && paired.has(n.i)).map(twin));
    const extras = o.page
        .filter((n) => !paired.has(n.i) && n.kind !== 'unread')
        .filter((n) => (n.kind === 'region' ? n.drawn : !n.sample))
        // The pill or the icon of a further row, like the one that was paired in the row before it
        .filter((n) => !(n.row && inRows.has(twin(n))))
        .filter((n) => !(n.kind === 'picture' &&
        n.parent !== ROOT &&
        !paired.has(n.parent) &&
        nodeP.get(n.parent)?.kind === 'control'))
        .map((n) => n.i);
    return { results, extras };
}
const isInside = (n, box, nodes) => {
    for (let up = nodes.get(n.parent); up; up = nodes.get(up.parent))
        if (up.i === box)
            return true;
    return false;
};

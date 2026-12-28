// THE LIST OF A DESIGN (AFB-20261228-0205): ONE LINE FOR EACH THING A PERSON SEES, MADE FROM WHAT THE BROWSER READ
// The first state is listed whole. Every other state adds only what it shows that no state before it did, so opening one menu does not
// list the page again (amendment A1). A line's key holds no state and no width, so it stays the same when the design is imported
// again. What could not be read, and template blocks no state ever showed, are lines of their own: somebody has to look at them.
// IMPORTED MODULES
import { hash, keysOf, labelOf } from '../inspect/collect.js';
// -- CONSTANTS -- //
const MAX_TEXT = 2000;
const MAX_PLACE = 1000;
// -- FUNCTIONS -- //
/** The first and last words inside each region, by the region's number: what a region is called by. */
export function wordsInside(nodes) {
    const out = new Map();
    const byId = new Map(nodes.map((n) => [n.i, n]));
    for (const n of nodes) {
        const words = n.kind === 'text' || n.kind === 'control' ? labelOf(n) : '';
        if (!words)
            continue;
        for (let p = byId.get(n.parent); p; p = byId.get(p.parent)) {
            const have = out.get(p.i);
            if (have) {
                have.last = words;
                have.n++;
            }
            else
                out.set(p.i, { first: words, last: words, n: 1 });
        }
    }
    return out;
}
/** What is worth a line of its own: everything a person sees. A bare wrapper and a table cell's box, whose look its words carry, are not. */
export function listed(nodes) {
    const inside = wordsInside(nodes);
    const boxes = new Set();
    return nodes.filter((n) => {
        if (n.kind !== 'region')
            return n.kind === 'picture' ? n.box.w >= 6 && n.box.h >= 6 : true;
        if (n.role === 'cell' || n.role === 'columnheader' || n.role === 'row')
            return false;
        // A box with a surface is on show, with or without words in it: a status dot, a bar, a dividing line, a card in a card
        if (n.drawn)
            return true;
        const w = inside.get(n.i);
        if (!w && !n.name)
            return false;
        const same = `${n.name}|${w?.first ?? ''}|${w?.last ?? ''}`;
        if (boxes.has(same))
            return false;
        boxes.add(same);
        return true;
    });
}
/** The words of a line for a reader: what the thing says, or what it is and where it stands. */
export function lineText(n, nodes, inside) {
    const words = labelOf(n);
    if (n.kind === 'picture') {
        const holder = nodes.find((p) => p.i === n.parent);
        const at = holder ? labelOf(holder) : '';
        return words ? `Picture: ${words}` : at ? `Icon in "${at.slice(0, 120)}"` : 'Icon or picture';
    }
    if (n.kind === 'region') {
        const w = inside.get(n.i);
        const what = n.role || 'box';
        return `${what[0].toUpperCase()}${what.slice(1)}${n.name ? ` "${n.name}"` : ''}${w ? ` around "${w.first.slice(0, 80)}"${w.n > 1 ? ` to "${w.last.slice(0, 80)}"` : ''}` : ''}`;
    }
    if (n.kind === 'unread')
        return `Cannot be read: ${words || 'a drawing or a frame'}`;
    if (n.kind === 'control' && !n.text)
        return n.name
            ? `${n.role}: ${n.name}`
            : n.placeholder
                ? `${n.role}, placeholder: ${n.placeholder}`
                : `${n.role} without words`;
    return words;
}
/** Where a thing stands and what it looks like, as one hash: a new version of the design opens the line again when it moved or changed. */
const fingerprint = (seen) => hash(...seen.flatMap(({ width, node }) => [
    String(width),
    `${Math.round(node.box.w)}x${Math.round(node.box.h)}`,
    JSON.stringify(node.look),
    JSON.stringify(node.runs)
]));
/** Makes the list of a board from what every state showed at every width. */
export function designLines(o) {
    const out = new Map();
    const looks = new Map();
    for (const state of o.states)
        for (const width of o.widths) {
            const list = o.lists.get(`${width}|${state.name}`);
            if (!list)
                continue;
            const keys = keysOf(o.board, list.nodes);
            const inside = wordsInside(list.nodes);
            for (const n of listed(list.nodes)) {
                const key = keys[n.i];
                const have = out.get(key);
                if (have) {
                    // The same thing at another width of the state that brought it: its look there counts too
                    if (have.shownIn[0] === state.name)
                        looks.get(key).push({ width, node: n });
                    continue;
                }
                looks.set(key, [{ width, node: n }]);
                out.set(key, {
                    key,
                    class: n.kind === 'unread' ? 'unchecked' : n.row && n.kind !== 'control' ? 'row' : n.kind,
                    text: lineText(n, list.nodes, inside).slice(0, MAX_TEXT),
                    screen: o.title.slice(0, 300),
                    place: `${n.path.replace(/^ > /, '') || 'page'}${n.sample ? ' (sample value)' : ''}`.slice(-MAX_PLACE),
                    shownIn: [state.name],
                    fingerprint: ''
                });
            }
        }
    for (const [key, line] of out)
        line.fingerprint = fingerprint(looks.get(key));
    for (const [i, h] of o.hidden.entries()) {
        const key = hash(o.board, 'hidden', h.when, h.words, String(o.hidden.slice(0, i).filter((x) => x.when === h.when && x.words === h.words).length));
        out.set(key, {
            key,
            class: 'unchecked',
            text: `No state showed this part (when ${h.when || 'a condition holds'}): ${h.words || 'no fixed words'}`.slice(0, MAX_TEXT),
            screen: o.title.slice(0, 300),
            place: 'hidden part of the design',
            shownIn: [o.states[0].name],
            fingerprint: hash(h.when, h.words)
        });
    }
    return [...out.values()];
}

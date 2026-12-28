// THE STATES OF A DESIGN (AFB-20261228-0205): WHAT ITS SETTINGS, BUTTONS, MENUS AND DIALOGS SHOW, FOUND BY TRYING THEM
// A dialog nobody lists is a dialog nobody builds. So the import tries every control of the page once, on a fresh copy, and keeps each
// one that brings words the page did not show before. What a control opened is tried once more, one level deep. An agent may then
// edit the states file (a longer path, a filled field) before the list is made. Template blocks that no state ever showed are
// counted, so a part this search missed is a line somebody must look at, never a silence.
// IMPORTED MODULES
import { labelOf } from '../inspect/collect.js';
import { enterState, openDesign, readPage, targetOf, within } from './pages.js';
// -- CONSTANTS -- //
export const BASE = 'default';
const TRY_MS = 25_000;
/** Settings that only recolour the design are taken at their default (amendment D4): the states file may name another. */
const LOOK_ONLY = /^(brand|theme|mode|palette|colou?r|skin)$/i;
const ACTS = new Set([
    'button',
    'tab',
    'combobox',
    'switch',
    'checkbox',
    'radio',
    'menuitem',
    'link',
    'option'
]);
// -- FUNCTIONS -- //
/** The words of a page as a set, sample values left out. */
const wordsOf = (list) => new Set(list.nodes.filter((n) => n.kind !== 'unread' && !n.sample).map((n) => labelOf(n).toLowerCase()));
/** The words `now` shows and none of the known states did. */
export function newWords(now, known) {
    return [
        ...new Set(now.nodes
            .filter((n) => !n.sample && labelOf(n) && !known.has(labelOf(n).toLowerCase()))
            .map((n) => labelOf(n)))
    ];
}
/** The best text to prove a state is open: a heading or a short sentence of its own, never a bare number. */
export function proofOf(now, fresh) {
    const isNew = new Set(fresh);
    const good = now.nodes.filter((n) => n.kind === 'text' && isNew.has(n.text) && /\p{L}{3}/u.test(n.text) && n.text.length <= 160);
    return (good.find((n) => n.role === 'heading') ?? good[0])?.text ?? '';
}
const slug = (s) => s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
/** The controls worth trying: each role and words once, since the second row's button opens what the first one's does. */
export function controlsOf(nodes) {
    const out = [];
    const seen = new Set();
    for (const n of nodes) {
        if (n.kind !== 'control' || !ACTS.has(n.role))
            continue;
        const words = labelOf(n);
        // A day of a calendar, a page number: they show more of the same
        if (/^[\d\s.,:-]{1,8}$/.test(words))
            continue;
        const target = targetOf(n.role, words, 1, n.tpl);
        if (!words || seen.has(targetOf(n.role, words)))
            continue;
        seen.add(targetOf(n.role, words));
        // The button of a row, not the one that explains a column
        out.push({ target, inRow: / > (row|listitem)\b/.test(n.path) && !/columnheader/.test(n.path) });
    }
    return out;
}
/** Runs jobs a few at a time and keeps their order. */
export async function pool(items, workers, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(workers, items.length) }, async () => {
        for (let i = next++; i < items.length; i = next++)
            out[i] = await fn(items[i]);
    }));
    return out;
}
/** Finds the states of a design by trying its settings and controls. */
export async function findStates(browser, o) {
    const see = async (state) => {
        const d = await openDesign(browser, {
            html: o.html,
            sandboxed: false,
            width: o.width,
            height: o.height
        }).catch(() => null);
        if (!d)
            return null;
        const look = async () => {
            if (await enterState(d.page, state))
                return null;
            return readPage(d.page);
        };
        try {
            return await within(TRY_MS, look());
        }
        catch {
            return null;
        }
        finally {
            await d.close();
        }
    };
    const base = { name: BASE, actions: [], proof: '' };
    const first = await see(base);
    if (!first)
        throw new Error('The design does not open.');
    const states = [base];
    const known = wordsOf(first);
    const names = new Set([BASE]);
    const nameOf = (raw) => {
        const root = slug(raw) || 'state';
        let name = root;
        for (let n = 2; names.has(name); n++)
            name = `${root}-${n}`;
        names.add(name);
        return name;
    };
    let tried = 0;
    let capped = false;
    /** Tries some candidates and keeps the ones that show something new. Results are taken in order, so a run is the same every time. */
    const parts = new Set(first.shown);
    let again = 0;
    let wordsOnly = 0;
    const newParts = (list) => Boolean(list?.shown.some((t) => !parts.has(t)));
    const attempt = async (candidates) => {
        const room = o.maxTries - tried;
        if (candidates.length > room)
            capped = true;
        const now = candidates.slice(0, Math.max(0, room));
        tried += now.length;
        const lists = await pool(now, o.workers, (c) => see(c.state));
        const kept = [];
        // What shows a part of the design nobody saw yet comes first, so other words in known parts never use up the room
        const order = [...lists.keys()].sort((a, b) => Number(newParts(lists[b])) - Number(newParts(lists[a])) || a - b);
        for (const i of order) {
            const list = lists[i];
            if (!list)
                continue;
            const fresh = newWords(list, known);
            const proof = proofOf(list, fresh);
            if (!fresh.length || !proof)
                continue;
            // A packed design numbers its parts: what the second row opens is made of the same parts as what the first one opened, with
            // other sample data in it, so it is one state and not two
            const more = list.shown.filter((t) => !parts.has(t));
            if (now[i].inRow && parts.size && !more.length) {
                again++;
                continue;
            }
            if (parts.size && !more.length && ++wordsOnly > o.maxStates / 2) {
                capped = true;
                continue;
            }
            if (states.length >= o.maxStates) {
                capped = true;
                break;
            }
            const state = { ...now[i].state, name: nameOf(now[i].label), proof };
            states.push(state);
            for (const w of fresh)
                known.add(w.toLowerCase());
            for (const t of more)
                parts.add(t);
            kept.push({ state, list });
        }
        return kept;
    };
    // SETTINGS: EACH OTHER CHOICE OF EACH SETTING, ONE AT A TIME
    const bySetting = Object.entries(o.settings).flatMap(([name, s]) => LOOK_ONLY.test(name)
        ? []
        : s.options
            .filter((v) => v !== s.default)
            .map((v) => ({
            label: `${name}-${String(v)}`,
            state: { ...base, settings: { [name]: v } }
        })));
    const opened = await attempt(bySetting);
    // CONTROLS: OF THE FIRST PAGE AND OF EACH SETTING, THEN OF WHAT THEY OPENED
    const controlsFrom = (step, seen) => controlsOf(step.list.nodes)
        .filter((c) => !seen.has(c.target))
        .map(({ target: t, inRow }) => {
        seen.add(t);
        return {
            inRow,
            label: `${step.state.name === BASE ? '' : `${step.state.name}-`}${t.split('|')[1]}`,
            state: {
                ...step.state,
                actions: [...step.state.actions, { do: 'click', target: t }]
            }
        };
    });
    const seen = new Set();
    const level1 = await attempt([{ state: base, list: first }, ...opened].flatMap((s) => controlsFrom(s, seen)));
    o.log(`Tried ${tried} controls: ${states.length} states so far.`);
    await attempt(level1.flatMap((s) => controlsFrom(s, seen)));
    return { states, tried, capped, again, shown: parts, words: known };
}
/**
 * The conditional parts of a packed design that none of the pages read so far showed. The runtime numbers every element of its
 * template and says which one it drew, so this is a fact and not a guess. A part inside a part that was never shown is not named again.
 */
export async function hiddenBlocks(browser, o) {
    const d = await openDesign(browser, { ...o, sandboxed: false });
    try {
        return await d.page.evaluate(([shown, words]) => {
            const w = window;
            if (!w.__dcAnnotatedTemplate || !w.__dcRootName) {
                // A PLAIN PAGE: WHAT ITS MARKUP HOLDS AND DOES NOT SHOW, WHEN NO STATE SHOWED A WORD OF IT EITHER
                const known = new Set(words);
                const out = [];
                const textOf = (n) => {
                    const found = [];
                    const read = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
                    for (let t = read.nextNode(); t; t = read.nextNode()) {
                        const line = (t.textContent ?? '').replace(/\s+/g, ' ').trim();
                        if (line && !/^(script|style)$/i.test(t.parentElement?.tagName ?? ''))
                            found.push(line);
                    }
                    return found;
                };
                const look = (el) => {
                    if (/^(script|style|noscript|option|head)$/i.test(el.tagName))
                        return;
                    const held = el instanceof HTMLTemplateElement ? el.content : null;
                    if (held || getComputedStyle(el).display === 'none') {
                        const lines = textOf(held ?? el);
                        if (lines.length && !lines.some((l) => known.has(l.toLowerCase())))
                            out.push({
                                when: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} is on show`,
                                words: lines.join(' ').slice(0, 300)
                            });
                        return;
                    }
                    for (const c of Array.from(el.children))
                        look(c);
                };
                look(document.body);
                return out;
            }
            const source = w.__dcAnnotatedTemplate(w.__dcRootName());
            if (typeof source !== 'string')
                return [];
            const doc = document.createElement('template');
            doc.innerHTML = source;
            const seen = new Set(shown);
            const out = [];
            const walk = (el) => {
                if (el.tagName.toLowerCase() === 'sc-if') {
                    const inner = Array.from(el.querySelectorAll('[data-dc-tpl]')).filter((e) => !/^sc-(if|for)$/i.test(e.tagName));
                    if (inner.length && !inner.some((e) => seen.has(e.getAttribute('data-dc-tpl') ?? ''))) {
                        const words = (el.textContent ?? '')
                            .replace(/\{\{[^}]*\}\}/g, ' ')
                            .replace(/\s+/g, ' ')
                            .trim();
                        out.push({
                            when: (el.getAttribute('value') ?? '').replace(/[{}]/g, '').trim().slice(0, 200),
                            words: words.slice(0, 300)
                        });
                        return;
                    }
                }
                for (const c of Array.from(el.children))
                    walk(c);
            };
            for (const c of Array.from(doc.content.children))
                walk(c);
            return out;
        }, [[...o.shown], [...o.words]]);
    }
    finally {
        await d.close();
    }
}
/** Reads a states file an agent finished. Anything out of shape is refused with the entry that is wrong. */
export function parseStates(raw) {
    let list;
    try {
        list = JSON.parse(raw);
    }
    catch {
        throw new Error('The states file is not valid JSON.');
    }
    if (!Array.isArray(list) || !list.length)
        throw new Error('The states file must hold a list.');
    const names = new Set();
    return list.map((s, i) => {
        const at = `State ${i + 1}`;
        const o = s;
        if (!o || typeof o.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,59}$/.test(o.name))
            throw new Error(`${at} needs a name of lowercase letters, digits and dashes.`);
        if (names.has(o.name))
            throw new Error(`${at}: the name ${o.name} is used twice.`);
        names.add(o.name);
        const actions = o.actions ?? [];
        if (!Array.isArray(actions) ||
            actions.length > 20 ||
            actions.some((a) => !a || !['click', 'fill', 'press', 'hover'].includes(a.do)))
            throw new Error(`${at} (${o.name}): an action is click, fill, press or hover.`);
        if ((actions.length || o.settings) && !o.proof?.trim())
            throw new Error(`${at} (${o.name}) needs a proof: a text that is on show only then.`);
        return {
            name: o.name,
            ...(o.settings ? { settings: o.settings } : {}),
            actions,
            proof: o.proof?.trim() ?? ''
        };
    });
}

// THE WORDING CHECKS OF A REPORT (AFB-20261128-1144)
// A report is read by people outside the team, so it must not carry internal names. The checks are the same for every
// project and deliberately narrow: they match only forms that are internal by shape (a plan reference, a step key, a file
// path, a code name), never ordinary words such as phase, session, claim or step.

// IMPORTED TYPES
import type { ReportSpec } from './spec';
// IMPORTED MODULES
import { reportLook, specTexts } from './spec';

// -- TYPES -- //

export type WordingRule =
	| 'plan-reference'
	| 'step-key'
	| 'file-path'
	| 'code-name'
	| 'em-dash'
	| 'local-address'
	| 'forbidden-word'
	| 'second-person';
export type WordingRefusal = { where: string; rule: WordingRule; found: string; say: string };
/** The voice of a project's report theme (AFB-20261201-0048): words its reports never use, and whether "you" is allowed. */
export type WordingVoice = { forbiddenWords?: readonly string[]; forbidSecondPerson?: boolean };

// -- CONSTANTS -- //

/** A plan reference: a project key, eight digits, four digits, and a letter when the minute was taken. */
const PLAN_REF = /\b[A-Z][A-Z0-9]{1,9}-\d{8}-\d{4}[a-z]?\b/;
/** A step or phase key of a plan: "step 1.3", "phase 2". The bare words are ordinary English and pass. */
const STEP_KEY = /\b(?:step|phase)\s+\d+(?:\.\d+)?\b/i;
const CODE_EXTENSION =
	/\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|vue|py|rb|go|rs|java|kt|cs|php|sql|json|ya?ml|toml|md|css|scss|html|sh|ps1|env)$/i;
const LOCAL_ADDRESS = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b/i;
const SNAKE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;
/** A name that starts in lower case and has a capital inside: `updateProject`. Names that start with a capital are brand names more often than code, so they pass. */
const LOWER_CAMEL = /^[a-z]+[a-z0-9]*[A-Z][A-Za-z0-9]*$/;
/** Well-known names that look like code and are not. */
const KNOWN_NAMES = new Set([
	'iphone',
	'ipad',
	'ipod',
	'imac',
	'ios',
	'ipados',
	'macos',
	'watchos',
	'tvos',
	'icloud',
	'imessage',
	'itunes',
	'ebay',
	'esim',
	'ebook',
	'ecommerce',
	'mrna',
	'ph',
	'esignature',
	'ebanking',
	'node.js',
	'vue.js',
	'next.js',
	'nuxt.js',
	'three.js',
	'd3.js',
	'express.js'
]);

const SAY: Record<WordingRule, string> = {
	'plan-reference': 'Leave the plan reference out; say what the work was in plain words.',
	'step-key': 'Leave the step or phase number out; say what was done.',
	'file-path': 'Leave file names and paths out; name the screen or the feature a reader sees.',
	'code-name': 'Use the name a reader sees on the screen, not a name from the code.',
	'em-dash': 'Use a comma, a full stop or brackets instead of the long dash.',
	'local-address': 'Leave a local address out; a reader cannot open it.',
	'forbidden-word': "The project's report theme does not use this word; say it another way.",
	'second-person':
		"The project's report theme writes about the reader, not to them; leave out you and your."
};
/** "You" and its forms, in English. */
const SECOND_PERSON = /\b(?:you|your|yours|yourself|yourselves)\b/i;

// -- FUNCTIONS -- //

/** The word with the punctuation around it taken off, so "(report.ts)," is read as "report.ts". */
const bare = (token: string) => token.replace(/^[("'[{<]+/, '').replace(/[)"'\]}>.,;:!?]+$/, '');

/**
 * The first thing in one piece of text that each rule refuses. Every rule reads the shape of a word (a reference, a path,
 * a code name) and holds in any language, except the step key, which matches English words and runs only for English.
 */
function checkText(
	where: string,
	text: string,
	english: boolean,
	allowed: ReadonlySet<string>,
	voice: WordingVoice
): WordingRefusal[] {
	const out: WordingRefusal[] = [];
	const add = (rule: WordingRule, found: string) => {
		if (!out.some((r) => r.rule === rule)) out.push({ where, rule, found, say: SAY[rule] });
	};
	if (english && voice.forbidSecondPerson) {
		const you = SECOND_PERSON.exec(text);
		if (you) add('second-person', you[0]);
	}
	for (const w of voice.forbiddenWords ?? []) {
		const word = w.trim();
		if (!word) continue;
		// Matched as a whole word in any case, so "draft" does not refuse "drafted" unless the theme names it
		const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const found = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
		if (found) add('forbidden-word', found[0]);
	}
	const ref = PLAN_REF.exec(text);
	if (ref) add('plan-reference', ref[0]);
	const key = english ? STEP_KEY.exec(text) : null;
	if (key) add('step-key', key[0]);
	if (text.includes('—')) add('em-dash', '—');
	if (text.includes('`')) add('code-name', '`');
	const local = LOCAL_ADDRESS.exec(text);
	if (local) add('local-address', local[0]);
	for (const token of text.split(/\s+/)) {
		const word = bare(token);
		if (!word) continue;
		// A web address is something a reader can open, so it is not a file path
		if (/^https?:\/\//i.test(word)) continue;
		if (KNOWN_NAMES.has(word.toLowerCase())) continue;
		// A word the report lets through on purpose (allowTerms) passes the code name and file name rules, and only those
		if (allowed.has(word.toLowerCase())) continue;
		// A path starts at a root or a dot folder, or has a slash and ends in a short extension. "and/or" and "24/7" are neither
		const rooted = /^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|[\\/])[\w.@\\/-]+$/.test(word);
		const slashed = /[\\/]/.test(word) && /[\w-]\.[A-Za-z]{1,5}$/.test(word);
		if (CODE_EXTENSION.test(word) || rooted || slashed) {
			add('file-path', word);
			continue;
		}
		if (SNAKE.test(word) && /[a-z]/i.test(word)) add('code-name', word);
		else if (LOWER_CAMEL.test(word) && word.length >= 6) add('code-name', word);
	}
	return out;
}

/**
 * Every refusal of a spec, in reading order. An empty list means the wording passes. The spec's `allowTerms` let exact words
 * through the code name and file name rules; a project theme's voice adds its own rules.
 */
export function checkWording(spec: ReportSpec, voice: WordingVoice = {}): WordingRefusal[] {
	// "en-GB" and "EN" are English too (AFB-20261129-0041)
	const english = reportLook(spec).language === 'en';
	const allowed = new Set((spec.allowTerms ?? []).map((t) => t.toLowerCase()));
	return specTexts(spec).flatMap((t) => checkText(t.where, t.text, english, allowed, voice));
}

/** One refusal as one plain line, naming the rule that refused it, so it can be allowed on purpose when it is meant. */
export const refusalLine = (r: WordingRefusal) =>
	`${r.where}: "${r.found}" [${r.rule}]. ${r.say}${r.rule === 'code-name' || r.rule === 'file-path' ? ' If a reader really sees this word, add it to allowTerms.' : ''}`;

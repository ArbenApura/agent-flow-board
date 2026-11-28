// THE FONT FACES OF A REPORT (AFB-20261128-1144)
// The report uses the board's own three families from the board's own font files. A stylesheet cannot be imported as text
// on the server, so the faces are listed here, and a test reads src/app.css and fails when the two lists differ: a font file
// renamed there must be renamed here. Each face keeps its unicode-range, because one family is several files (the proof of
// the plan showed a heading falling back to a serif with one file missing).

// -- TYPES -- //

export type ReportFontFace = {
	family: (typeof REPORT_FONT_FAMILIES)[number];
	/** The file under /fonts/. */
	file: string;
	weight: string;
	format: 'woff2' | 'woff2-variations';
	range: string;
};

// -- CONSTANTS -- //

export const REPORT_FONT_FAMILIES = ['Poppins', 'Bricolage Grotesque', 'Geist Mono'] as const;

const LATIN =
	'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const LATIN_EXT =
	'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF';
/** The extended file of Geist Mono stops four code points earlier than the others. */
const GEIST_LATIN_EXT = LATIN_EXT.replace('U+20AD-20C4', 'U+20AD-20C0');

/** Every font file of the app, as src/app.css declares them. */
export const REPORT_FONT_FACES: ReportFontFace[] = [
	{
		family: 'Poppins',
		file: 'poppins-0b1fcab42c.woff2',
		weight: '400',
		format: 'woff2',
		range: LATIN_EXT
	},
	{
		family: 'Poppins',
		file: 'poppins-7d93459d86.woff2',
		weight: '400',
		format: 'woff2',
		range: LATIN
	},
	{
		family: 'Poppins',
		file: 'poppins-af5fda16a1.woff2',
		weight: '500',
		format: 'woff2',
		range: LATIN_EXT
	},
	{
		family: 'Poppins',
		file: 'poppins-cd36de204a.woff2',
		weight: '500',
		format: 'woff2',
		range: LATIN
	},
	{
		family: 'Poppins',
		file: 'poppins-bb1f2d582e.woff2',
		weight: '600',
		format: 'woff2',
		range: LATIN_EXT
	},
	{
		family: 'Poppins',
		file: 'poppins-f4e80d9dfd.woff2',
		weight: '600',
		format: 'woff2',
		range: LATIN
	},
	{
		family: 'Poppins',
		file: 'poppins-ccfd87f69e.woff2',
		weight: '700',
		format: 'woff2',
		range: LATIN_EXT
	},
	{
		family: 'Poppins',
		file: 'poppins-9338e65fc0.woff2',
		weight: '700',
		format: 'woff2',
		range: LATIN
	},
	{
		family: 'Bricolage Grotesque',
		file: 'bricolagegrotesque-fdb6b064da.woff2',
		weight: '400 800',
		format: 'woff2',
		range: LATIN_EXT
	},
	{
		family: 'Bricolage Grotesque',
		file: 'bricolagegrotesque-40c2cb34af.woff2',
		weight: '400 800',
		format: 'woff2',
		range: LATIN
	},
	{
		family: 'Geist Mono',
		file: 'geist-mono-latin-wght-normal.woff2',
		weight: '100 900',
		format: 'woff2-variations',
		range: LATIN
	},
	{
		family: 'Geist Mono',
		file: 'geist-mono-latin-ext-wght-normal.woff2',
		weight: '100 900',
		format: 'woff2-variations',
		range: GEIST_LATIN_EXT
	}
];

// -- FUNCTIONS -- //

/** The faces a stylesheet declares from /fonts/, in the shape of the list above, for the test that compares the two. */
export function fontFacesOf(css: string): ReportFontFace[] {
	const rules = (css.match(/@font-face\s*\{[^}]*\}/g) ?? []).filter((rule) =>
		/url\(['"]?\/fonts\//.test(rule)
	);
	const read = (rule: string, property: string) =>
		(new RegExp(`${property}:\\s*([^;]+);`).exec(rule)?.[1] ?? '').replace(/\s+/g, ' ').trim();
	return rules.map((rule) => {
		const src = read(rule, 'src');
		return {
			family: read(rule, 'font-family').replace(/['"]/g, '') as ReportFontFace['family'],
			file: /\/fonts\/([^'")]+)/.exec(src)?.[1] ?? '',
			weight: read(rule, 'font-weight'),
			format: /format\(['"]([^'"]+)['"]\)/.exec(src)?.[1] as ReportFontFace['format'],
			range: read(rule, 'unicode-range')
		};
	});
}

/**
 * The @font-face rules of the report. `font-display: block` makes the print wait for the file, where the app's `swap`
 * would print the fallback first.
 */
export function reportFontCss(faces: ReportFontFace[] = REPORT_FONT_FACES): string {
	return faces
		.map(
			(f) =>
				`@font-face{font-family:'${f.family}';src:url('/fonts/${f.file}') format('${f.format}');font-weight:${f.weight};font-style:normal;font-display:block;unicode-range:${f.range};}`
		)
		.join('\n');
}

// REPORT COLOURS. A PDF CANNOT READ CSS VARIABLES OF THE APP, SO THESE MIRROR THE LIGHT MODE TOKENS IN tokens.css. CHANGE BOTH TOGETHER.
// The accent of a report comes from the organisation palette (generatePalette); these are the fixed neutrals and the warning pair.

// -- CONSTANTS -- //

export const REPORT_COLOURS = {
	page: '#ffffff',
	raised: '#eceff3',
	ink: '#14171c',
	muted: '#565d68',
	line: '#d5d9e0',
	warning: '#a15c00',
	warningSoft: '#fdeed5'
} as const;

/** The accent of an organisation that has chosen no palette: the app's own light mode accent tokens. */
export const REPORT_DEFAULT_ACCENT = {
	accent: '#2563eb',
	accentInk: '#ffffff',
	accentSoft: '#dde8fd',
	accentText: '#1d4ed8'
} as const;

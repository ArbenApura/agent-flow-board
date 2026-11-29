// ONE NAME PER AGENT TOOL, SO "Claude Code", "claude_code" AND "claude-code" ARE THE SAME TAB ON THE BOARD

// -- FUNCTIONS -- //

/** Lower case, spaces and underscores as dashes: the family a session of one tool always belongs to. */
export const canonicalTool = (name: string) =>
	name
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-');

/** The product name of each known tool family, as its makers write it. */
const TOOL_NAMES: Record<string, string> = {
	'claude-code': 'Claude Code',
	claude: 'Claude Code',
	codex: 'Codex',
	antigravity: 'Antigravity',
	'google-antigravity': 'Antigravity',
	gemini: 'Gemini CLI',
	'gemini-cli': 'Gemini CLI'
};

/** The product name of a known tool, or the text unchanged: a person's name is never rewritten. */
export const actorDisplay = (label: string) => TOOL_NAMES[canonicalTool(label)] ?? label;

/** The name a person reads: the product name of a known tool, or each word of any other tool capitalised (cursor-agent is Cursor Agent). */
export const toolLabel = (name: string) => {
	const key = canonicalTool(name);
	return (
		TOOL_NAMES[key] ??
		key
			.split('-')
			.filter(Boolean)
			.map((w) => w[0].toUpperCase() + w.slice(1))
			.join(' ')
	);
};

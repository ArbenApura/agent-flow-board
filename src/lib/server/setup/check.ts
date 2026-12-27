// WHAT OF A PERSON'S SETUP IS OUT OF DATE, AND THE ONE FIX FOR EACH PART (AFB-20261227-0929)
// The bridge reports versions, the board compares them here, so the rule and the wording live in one place and change with a deploy.
// Pure: every served value is handed in. Nothing a caller reported is ever echoed except a version number that passed the check first.

// IMPORTED MODULES
import { isOlder } from '../editor-status/version';

// -- TYPES -- //

export type SkillScope = 'user' | 'project';
/**
 * One installed flow skill: its name and own version from the stamp, or only the hash of its files when it carries no stamp. A copy
 * with no stamp may be the person's own work, so the bridge sends no name for it.
 */
export type ReportedSkill = { scope: SkillScope; name?: string; version?: string; hash?: string };
export type SetupReport = {
	bridge?: string;
	skills?: ReportedSkill[];
	/** The version in the marker of the block in the repo's rule file. Missing when the file has no block. */
	rules?: string;
	prefs?: string;
};
export type ServedSetup = {
	/** The newest bridge npm is known to have, or null while that is not known. */
	latestBridge: string | null;
	/** The oldest bridge that has every command the served skills name. */
	needsBridge: string;
	bundle: string;
	skills: Record<string, { version: string; history: { version: string; hash: string }[] }>;
	rules: string;
	prefs: string;
};
export type SetupLine = {
	part: 'bridge' | 'skills' | 'blocks';
	/** needed: commands the skills use are missing, said in every new conversation. available: said at most once a day. */
	level: 'needed' | 'available';
	/** Names what the line is about, so the bridge can tell whether it showed it already today. */
	key: string;
	/** True when the line is about the repo the session works in and not about the whole computer. */
	repo: boolean;
	text: string;
};

// -- CONSTANTS -- //

/** The first bridge that sends a report. One that sends none is older than this. */
export const FIRST_REPORTING_BRIDGE = '0.24.0';
const INSTALL = 'npm install -g @agent-flow-board/bridge@';

/** Said to the agent before the lines. */
export const SETUP_SAY =
	'AFB setup check: parts of this setup are out of date. Tell the person the lines below once, in your first reply, and then do what they asked: the lines never stop or delay the work. Offer to run the fixes. Run them only after one yes, in the order they are listed.';

// -- FUNCTIONS -- //

/** Which served skill was reported and in which version: by its stamp, else by the released version its files match, else null. */
function knownSkill(
	s: ReportedSkill,
	served: ServedSetup['skills']
): { name: string; version: string } | null {
	if (s.name !== undefined && s.version !== undefined)
		return Object.hasOwn(served, s.name) ? { name: s.name, version: s.version } : null;
	if (s.hash === undefined) return null;
	for (const [name, own] of Object.entries(served)) {
		const found = own.history.find((h) => h.hash === s.hash);
		if (found) return { name, version: found.version };
	}
	return null;
}

function bridgeLine(installed: string | undefined, served: ServedSetup): SetupLine | null {
	const latest = served.latestBridge;
	if (!latest || !isOlder(installed, latest)) return null;
	// A bridge the skills need and npm does not have yet cannot be installed, so it is not asked for
	const needed = isOlder(installed, served.needsBridge) && !isOlder(latest, served.needsBridge);
	return {
		part: 'bridge',
		level: needed ? 'needed' : 'available',
		key: `bridge:${latest}`,
		repo: false,
		text: `bridge ${installed} is older than ${latest}${needed ? ', and the flow skills use commands it does not have' : ''}. Fix: ${INSTALL}${latest}`
	};
}

function skillsLine(scope: SkillScope, report: SetupReport, served: ServedSetup): SetupLine | null {
	const old = (report.skills ?? []).flatMap((s) => {
		const known = s.scope === scope ? knownSkill(s, served.skills) : null;
		if (!known) return [];
		// Each skill against its own version: an update leaves an unchanged skill alone, so its bundle stamp stays old for good
		const newest = served.skills[known.name].version;
		return isOlder(known.version, newest)
			? [`${known.name} ${known.version} is older than ${newest}`]
			: [];
	});
	if (!old.length) return null;
	const more = old.length > 1 ? ` (and ${old.length - 1} more)` : '';
	return {
		part: 'skills',
		level: 'available',
		key: `skills:${scope}:${served.bundle}`,
		repo: scope === 'project',
		text: `flow skills${scope === 'project' ? ' of this project' : ''}: ${old[0]}${more}. Fix: /flow-update-skills${scope === 'project' ? ' project' : ''}`
	};
}

function blocksLine(report: SetupReport, served: ServedSetup): SetupLine | null {
	const rules = isOlder(report.rules, served.rules);
	const prefs = isOlder(report.prefs, served.prefs);
	if (!rules && !prefs) return null;
	const said = [
		rules ? `rules block ${report.rules} is older than ${served.rules}` : '',
		prefs ? `preferences block ${report.prefs} is older than ${served.prefs}` : ''
	].filter(Boolean);
	return {
		part: 'blocks',
		level: 'available',
		key: `blocks:${rules ? served.rules : '-'}:${prefs ? served.prefs : '-'}`,
		repo: true,
		// /flow-align calls /flow-preferences itself, so one command is enough for both
		text: `rule file of this repo: ${said.join(', ')}. Fix: ${rules ? '/flow-align' : '/flow-preferences'}`
	};
}

/** The lines for what is out of date, in the order the fixes are run. Empty when all is current or unknown. */
export function setupLines(report: SetupReport, served: ServedSetup): SetupLine[] {
	return [
		bridgeLine(report.bridge, served),
		skillsLine('user', report, served),
		skillsLine('project', report, served),
		blocksLine(report, served)
	].filter((l) => l !== null);
}

/** The line for a bridge that sent no report at all, or null while npm is not known to have one that does. */
export function oldBridgeLine(latest: string | null): string | null {
	if (!latest || isOlder(latest, FIRST_REPORTING_BRIDGE)) return null;
	return `the installed bridge is older than ${FIRST_REPORTING_BRIDGE}, the newest is ${latest}. Fix: ${INSTALL}${latest}`;
}

/** The text an agent reads: the instruction, then one line for each finding. */
export const setupText = (lines: string[]): string =>
	[SETUP_SAY, ...lines.map((l) => `- ${l}`)].join('\n');

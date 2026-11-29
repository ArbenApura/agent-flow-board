// HOW EACH SECTION OF CONNECT A TOOL STANDS, AS THE SHORT PILL ON ITS TAB CARD (AFB-20261115-1000, B.1)
// Pure, so the words and the tones are tested. A status never uses the accent: success, warning and danger are the fixed status tones.

// IMPORTED TYPES
import type { ConnectTabKey } from './hrefs';

// -- TYPES -- //

export type PillTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export type TabStatus = { text: string; tone: PillTone; mono?: boolean };

export type TabStatusInput = {
	/** How many apps the person has connected here. */
	connections: number;
	/** The release of the skills bundle, or null when it could not be read. */
	skillsVersion: string | null;
	/** The person's own bridge sign in, or null when it could not be read. */
	signIn: { state: 'signed-in' | 'expired' | 'none' } | null;
};

// -- FUNCTIONS -- //

export function tabStatuses(i: TabStatusInput): Record<ConnectTabKey, TabStatus> {
	const tools: TabStatus =
		i.connections > 0
			? { text: `${i.connections} ${i.connections === 1 ? 'app' : 'apps'}`, tone: 'neutral' }
			: { text: 'None yet', tone: 'neutral' };
	const skills: TabStatus = i.skillsVersion
		? { text: i.skillsVersion, tone: 'neutral', mono: true }
		: { text: 'Not loaded', tone: 'danger' };
	// The Bridge tab also holds the editor line, which signs in through the bridge, so its pill follows that sign in
	let bridge: TabStatus;
	if (!i.signIn) bridge = { text: 'Not read', tone: 'danger' };
	else if (i.signIn.state === 'signed-in') bridge = { text: 'Signed in', tone: 'success' };
	else if (i.signIn.state === 'expired') bridge = { text: 'Expired', tone: 'warning' };
	else bridge = { text: 'Not signed in', tone: 'neutral' };
	return { tools, skills, bridge };
}

// THE VERSIONS THE BOARD SERVES, FOR THE SETUP CHECK (AFB-20261227-0929)
// Read from the skill files and the manifest inside the build, so a release of a skill or a block needs no second place to change.

// IMPORTED TYPES
import type { ServedSetup } from './check';
// IMPORTED MODULES
import { MANIFEST, skillSupportText } from '../system-skills';

// -- STATES -- //

let cached: Omit<ServedSetup, 'latestBridge'> | null = null;

// -- FUNCTIONS -- //

/** The version in the opening marker of a block. A block without one is a broken build, so it fails loudly. */
export function markerVersion(text: string, marker: string): string {
	const found = new RegExp(`^<!-- ${marker} (\\d+\\.\\d+\\.\\d+) `, 'm').exec(text);
	if (!found) throw new Error(`No version in the marker "${marker}".`);
	return found[1];
}

/** What the installed parts are compared with. The newest bridge comes from npm and is handed in. */
export function servedSetup(latestBridge: string | null): ServedSetup {
	if (!cached) {
		if (!/^\d+\.\d+\.\d+$/.test(MANIFEST.needsBridge))
			throw new Error('needsBridge in the skills manifest is not a plain version.');
		cached = {
			needsBridge: MANIFEST.needsBridge,
			bundle: MANIFEST.bundle.version,
			skills: MANIFEST.skills,
			rules: markerVersion(
				skillSupportText('flow-align', 'rules-block.md'),
				'afb:flow-align rules'
			),
			prefs: markerVersion(
				skillSupportText('flow-preferences', 'template.md'),
				'afb:flow-preferences'
			)
		};
	}
	return { ...cached, latestBridge };
}

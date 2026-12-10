// STORAGE FOLDERS OF REMOVED FEATURES
// Files a removed feature left in the file storage are never served by the general file route, so a storage that was not
// cleaned yet keeps them closed. The server command `yarn server attachments purge-report-files` deletes the report ones.

// -- CONSTANTS -- //

/** The proof pictures of the removed Testing feature (AFB-20261203-0242). */
export const TESTPROOF_KEY_PREFIX = 'testproofs';
/** The PDFs and page pictures of the removed plan reports (AFB-20261128-1144, removed by AFB-20261210-1213). */
export const REPORT_KEY_PREFIX = 'reports';
/** The logo and font files of the removed report themes (AFB-20261201-0048, removed by AFB-20261210-1213). */
export const PROJECT_ASSET_KEY_PREFIX = 'project-assets';
/** Every top folder the general file route refuses because its feature is gone. */
export const RETIRED_KEY_PREFIXES: readonly string[] = [
	TESTPROOF_KEY_PREFIX,
	REPORT_KEY_PREFIX,
	PROJECT_ASSET_KEY_PREFIX
];

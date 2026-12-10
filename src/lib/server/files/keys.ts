// WHERE THE AGENT COPY OF A FILE IS STORED (AFB-20261210-1641)
// One fixed name beside the file, whatever the converter version (the version is inside the record), so a new converter never
// leaves an old copy behind and every purge that deletes a file deletes its copy with this one function.

// -- FUNCTIONS -- //

/** The storage key of a file's agent copy. */
export const agentCopyKey = (storageKey: string) => `${storageKey}.agent.json`;

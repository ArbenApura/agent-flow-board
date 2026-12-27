// THE NEWEST BRIDGE ON NPM, KEPT IN MEMORY (AFB-20261227-0929)
// The version in this repo is not used: a deploy can go live before the npm publish, and people would be told to install a version that
// does not exist yet. Asking never waits: the kept value is answered at once and a lookup, when one is due, runs behind it.

// -- CONSTANTS -- //

const ADDRESS = 'https://registry.npmjs.org/@agent-flow-board%2Fbridge/latest';
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const FRESH_MS = 24 * 60 * 60 * 1000;
/** After a failure the lookup tries again sooner, so one bad moment does not hide a new version for a day. */
export const RETRY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5000;
/** One version's record is a few kilobytes. Anything far bigger is not read. */
const MAX_BYTES = 256 * 1024;

// -- FUNCTIONS -- //

/** The body as text, or null once it is larger than the cap. */
async function boundedText(res: Response): Promise<string | null> {
	const reader = res.body?.getReader();
	if (!reader) return null;
	const parts: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_BYTES) {
			await reader.cancel();
			return null;
		}
		parts.push(value);
	}
	return Buffer.concat(parts).toString('utf8');
}

/** A reader of the newest published version. It answers null while that is not known, and never throws. */
export function latestBridgeReader(
	fetchImpl: typeof fetch = fetch,
	now: () => number = Date.now
): () => string | null {
	let known: string | null = null;
	let nextAt = 0;
	const refresh = async () => {
		try {
			const res = await fetchImpl(ADDRESS, {
				headers: { accept: 'application/json' },
				redirect: 'error',
				signal: AbortSignal.timeout(TIMEOUT_MS)
			});
			if (!res.ok) {
				await res.body?.cancel();
				return;
			}
			const text = await boundedText(res);
			const version = text ? (JSON.parse(text) as { version?: unknown } | null)?.version : null;
			if (typeof version !== 'string' || !VERSION.test(version)) return;
			known = version;
			nextAt = now() + FRESH_MS;
		} catch {
			/* Offline, slow or not JSON: the last known version stays and the lookup is tried again later */
		}
	};
	return () => {
		if (now() >= nextAt) {
			// Set before the lookup, so many requests at once start one lookup only
			nextAt = now() + RETRY_MS;
			void refresh();
		}
		return known;
	};
}

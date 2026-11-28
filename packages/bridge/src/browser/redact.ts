// SECRETS NEVER LEAVE THE BROWSER IN A COMMAND'S OUTPUT: EVERY LINE THE WRAPPER PRINTS GOES THROUGH HERE FIRST (AFB-20261128-1126)
// The agent may read the network and the console of a signed-in page, so sign-in headers, cookies, token-shaped strings and typed
// passwords are replaced before the text reaches it. What a page shows on screen is not hidden: `eval` can read what the page can read.

// -- CONSTANTS -- //

export const REDACTED = '[redacted]';
/** Headers whose whole value is a secret. */
const SECRET_HEADERS =
	/^(\s*"?(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)"?\s*[:=]\s*)(.+)$/gim;
/**
 * A word that makes a field a secret wherever it sits in the field's name: currentPassword, client_secret, user[password],
 * authenticity_token and access_token are all caught by the word they contain.
 */
const SECRET_WORD =
	'(?:pass(?:word|wd|phrase|code)|pwd|secret|token|otp|api[_-]?key|csrf|credential|signature)';
/** Names that are a secret only as the whole name (a cookie or a session inside a JSON body). "pass" alone is one: "passed" is not. */
const SECRET_NAME =
	'(?:authorization|cookie|set-cookie|sid|session|session[_-]?id|sessionid|sig|pin|pass)';
const JSON_VALUE = '(?:"(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?)';
const JSON_FIELD = new RegExp(
	`("(?:[^"\\\\]*${SECRET_WORD}[^"\\\\]*|${SECRET_NAME})"\\s*:\\s*)${JSON_VALUE}`,
	'gi'
);
/** A form body or a query string: the field may be written user[password] or account.secret. */
const FORM_FIELD = new RegExp(
	`((?:^|[?&#\\s;])(?:[\\w.\\[\\]-]*${SECRET_WORD}[\\w.\\[\\]-]*|${SECRET_NAME})=)[^&\\s"'<>]+`,
	'gi'
);
/** The one-time code of a sign-in redirect. Only inside an address, so the words "exit code=1" and an error's "code" stay readable. */
const QUERY_CODE = /([?&#]code=)[^&\s"'<>]+/gi;
/** Bearer and basic credentials wherever they are quoted. */
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
/** A JSON web token: three base64url parts. */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g;
/** The token shapes this product and common providers use. */
const KNOWN_TOKENS =
	/\b(?:afx|afb|afp|sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|ya29)[._-][A-Za-z0-9._-]{16,}/g;
/**
 * A long unbroken run of letters and digits: a key, a hash of a session or a signed value. Slashes and dashes end a run on purpose, so an
 * address path or a readable slug is never taken for a secret.
 */
const LONG_OPAQUE = /\b(?=[A-Za-z0-9_+]*\d)(?=[A-Za-z0-9_+]*[A-Za-z])[A-Za-z0-9_+]{40,}={0,2}/g;
/** A commit id or a file checksum is 40 or 64 hex digits and is shown on many pages: it stays readable. */
const PLAIN_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

// -- FUNCTIONS -- //

/** The text with every secret-looking value replaced. Idempotent: redacting twice changes nothing more. */
export function redact(text: string): string {
	return text
		.replace(SECRET_HEADERS, `$1${REDACTED}`)
		.replace(JSON_FIELD, `$1"${REDACTED}"`)
		.replace(FORM_FIELD, `$1${REDACTED}`)
		.replace(QUERY_CODE, `$1${REDACTED}`)
		.replace(BEARER, `$1 ${REDACTED}`)
		.replace(JWT, REDACTED)
		.replace(KNOWN_TOKENS, REDACTED)
		.replace(LONG_OPAQUE, (run) => (PLAIN_HASH.test(run) ? run : REDACTED));
}

/**
 * The text without the browser's own debugging address. The endpoint has no password, so its port is never shown, also when an error
 * of the browser tool names it.
 */
export function hidePort(text: string, port: number | undefined): string {
	if (!port) return text;
	return text.replace(
		new RegExp(
			`(?:https?://|wss?://)?(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}\\b[^\\s"']*`,
			'g'
		),
		'the AFB Browser'
	);
}

/** Only the host of an address, for the log: never a path or a query. Empty when the text is not an address. */
export function hostOf(address: string | undefined): string {
	if (!address) return '';
	try {
		return new URL(address).host;
	} catch {
		return '';
	}
}

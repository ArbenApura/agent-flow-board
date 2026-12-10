// A PDF AS TEXT FOR AGENTS (AFB-20261210-1641): ONE PART PER PAGE, READ IN A SHORT-LIVED CHILD PROCESS
// pdf.js (through unpdf) decodes compressed streams whose size nothing outside the file bounds, so a hostile PDF could fill the
// memory of the server. It therefore runs in its own node process: a small heap, a hard time limit, no environment of the
// server (no database address, no secret), no file it may read but the unpdf package (Node's permission model), text only (no
// rendering, no fonts, no eval). Its heap is capped; the buffers pdf.js decodes into sit outside that cap, so the time limit and
// the container's memory limit bound them. The bytes go in on stdin and the pages come back as one JSON line on stdout, capped.

// IMPORTED TYPES
import type { Converted } from './budget';
// IMPORTED DEP-MODULES
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
// IMPORTED MODULES
import { TEXT_BUDGET } from './budget';
import { ConvertError } from './zip';

// -- CONSTANTS -- //

/** The most pages of one PDF that are read. */
export const MAX_PDF_PAGES = 1000;
/** How long one PDF may take before its child is ended. */
export const PDF_TIMEOUT_MS = 20_000;
/** The heap of the child, in MB. */
const CHILD_HEAP_MB = 256;
/** The most bytes the child may answer with: the text budget written as JSON, with room for escapes. */
const MAX_ANSWER_BYTES = TEXT_BUDGET * 4 + 1024 * 1024;

/**
 * The program of the child. It reads the PDF from stdin, reads the text of each page until the page cap or the character
 * budget, and writes one JSON object. It never renders, loads fonts or evaluates code from the file.
 */
const CHILD = `
const out = (o) => process.stdout.write(JSON.stringify(o));
let lib;
try { lib = await import(process.argv[3]); } catch { out({ error: 'load' }); process.exit(0); }
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const data = new Uint8Array(Buffer.concat(chunks));
const maxPages = Number(process.argv[1]);
let left = Number(process.argv[2]);
try {
	const doc = await lib.getDocumentProxy(data, {
		isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0
	});
	const pages = [];
	let truncated = doc.numPages > maxPages;
	for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
		const page = await doc.getPage(i);
		const content = await page.getTextContent();
		let text = '';
		for (const item of content.items) {
			if (typeof item.str !== 'string') continue;
			text += item.str;
			if (item.hasEOL) text += '\\n';
			else if (item.str && !item.str.endsWith(' ')) text += ' ';
		}
		text = text.replace(/[ \\t]+\\n/g, '\\n').trim();
		page.cleanup();
		if (text.length + 1 > left) { truncated = true; break; }
		left -= text.length + 1;
		pages.push(text);
	}
	out({ pages, truncated, total: doc.numPages });
} catch (e) {
	out({ error: e && e.name === 'PasswordException' ? 'encrypted' : 'damaged' });
}
`;

// -- FUNCTIONS -- //

type ChildAnswer =
	| { pages: string[]; truncated: boolean; total: number }
	| { error: 'load' | 'encrypted' | 'damaged' };

/** Runs the child on the bytes and answers its JSON, or throws ConvertError for a timeout, a crash or an answer too large. */
function runChild(bytes: Uint8Array, budget: number): Promise<ChildAnswer> {
	return new Promise((resolve, reject) => {
		// The child gets no environment of the server: no database address, token or key can reach code a file drives
		const env: Record<string, string> = {};
		if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
		// Node's permission model: the child may read the unpdf package and nothing else on disk (no .env, no stored files),
		// may not write, spawn or open workers, and starts in the system temp folder, not the server's
		const lib = join(process.cwd(), 'node_modules', 'unpdf');
		const child = spawn(
			process.execPath,
			[
				`--max-old-space-size=${CHILD_HEAP_MB}`,
				'--disallow-code-generation-from-strings',
				'--permission',
				`--allow-fs-read=${lib}${sep}*`,
				'--input-type=module',
				'-e',
				CHILD,
				String(MAX_PDF_PAGES),
				String(budget),
				pathToFileURL(join(lib, 'dist', 'index.mjs')).href
			],
			{ cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
		);
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;
		const finish = (err: ConvertError | null, answer?: ChildAnswer) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (child.exitCode === null) child.kill('SIGKILL');
			if (err) reject(err);
			else resolve(answer as ChildAnswer);
		};
		const timer = setTimeout(
			() =>
				finish(new ConvertError('timeout', 'The PDF took too long to read.', { transient: true })),
			PDF_TIMEOUT_MS
		);
		child.stdout.on('data', (d: Buffer) => {
			size += d.length;
			if (size > MAX_ANSWER_BYTES)
				return finish(new ConvertError('too large', 'The PDF holds too much text.'));
			chunks.push(d);
		});
		child.on('error', () =>
			finish(new ConvertError('unsupported', 'PDF reading is not available.', { transient: true }))
		);
		child.on('close', () => {
			try {
				finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChildAnswer);
			} catch {
				// No answer: the child ran out of memory or crashed on the file
				finish(new ConvertError('damaged', 'The PDF could not be read.'));
			}
		});
		// A child that ended early closes stdin; its own answer (or none) decides the outcome
		child.stdin.on('error', () => undefined);
		child.stdin.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
	});
}

/** A PDF as one part per page, labelled Page n. Pages with no text (a scanned page) are listed in emptyParts. */
export async function pdfToText(bytes: Uint8Array, budget = TEXT_BUDGET): Promise<Converted> {
	const answer = await runChild(bytes, budget);
	if ('error' in answer) {
		if (answer.error === 'load') {
			console.error('pdfToText: unpdf could not be loaded by the child process');
			throw new ConvertError('unsupported', 'PDF reading is not available.', { transient: true });
		}
		throw new ConvertError(
			answer.error,
			answer.error === 'encrypted' ? 'The PDF is password protected.' : 'The PDF could not be read.'
		);
	}
	const parts: Converted['parts'] = [];
	const emptyParts: string[] = [];
	answer.pages.forEach((text, i) => {
		const label = `Page ${i + 1}`;
		if (text) parts.push({ label, text });
		else emptyParts.push(label);
	});
	return { parts, emptyParts, truncated: answer.truncated };
}

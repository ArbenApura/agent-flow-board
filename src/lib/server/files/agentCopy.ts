// THE AGENT COPY OF A DOCUMENT (AFB-20261210-1641): A PDF, DOCX, PPTX OR XLSX AS LABELLED TEXT PARTS, OR A PLAIN REASON
// One entry for every converter. It never throws for a bad file: a damaged, encrypted, too large or too slow file answers
// { ok: false, reason }, and file_get then answers the link and the pull hint as before. The copy is made once per file and
// cached by the operations layer (ops/files.ts); CONVERTER_VERSION names this converter so a better one rebuilds old copies.

// IMPORTED TYPES
import type { Converted } from './budget';
import type { FailReason } from './zip';
// IMPORTED MODULES
import { TextBudget } from './budget';
import { docxToText, pptxToText, xlsxToText } from './ooxml';
import { pdfToText } from './pdf';
import { ConvertError } from './zip';

// -- TYPES -- //

export type DocFormat = 'pdf' | 'docx' | 'pptx' | 'xlsx';

export type AgentCopy = Converted & { format: DocFormat; chars: number };

/** A failure with `transient` set came from the server, not the file, and is never kept as the file's answer. */
export type CopyResult =
	{ ok: true; copy: AgentCopy } | { ok: false; reason: FailReason; transient?: true };

// -- CONSTANTS -- //

/** Raise it when a converter changes what it writes, so every cached copy is made again. */
export const CONVERTER_VERSION = 1;
/** The largest file converted or read as text; a larger one answers the link. */
export const CONVERT_MAX_BYTES = 25 * 1024 * 1024;

const FORMATS: Record<string, DocFormat> = {
	'application/pdf': 'pdf',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx'
};

/** What each reason means, in words an agent can repeat to a person. */
export const REASON_TEXT: Record<FailReason, string> = {
	encrypted: 'It is password protected, so its text cannot be read here.',
	damaged: 'It is damaged or not the type its name says, so its text cannot be read here.',
	'too large': 'It is too large to read here.',
	timeout: 'It took too long to read here.',
	unsupported: 'Its format cannot be read here.'
};

// -- FUNCTIONS -- //

/** The document format of a stored type, or null when it is not one the converters read. */
export const documentFormat = (mime: string): DocFormat | null => FORMATS[mime] ?? null;

/** The agent copy of a document, or the reason it cannot be made. Never throws for the content of the file. */
export async function makeAgentCopy(bytes: Uint8Array, mime: string): Promise<CopyResult> {
	const format = documentFormat(mime);
	if (!format) return { ok: false, reason: 'unsupported' };
	if (bytes.byteLength > CONVERT_MAX_BYTES) return { ok: false, reason: 'too large' };
	try {
		const budget = new TextBudget();
		const converted =
			format === 'pdf'
				? await pdfToText(bytes, budget.left)
				: format === 'docx'
					? await docxToText(bytes, budget)
					: format === 'pptx'
						? await pptxToText(bytes, budget)
						: await xlsxToText(bytes, budget);
		const chars = converted.parts.reduce((n, p) => n + p.text.length, 0);
		return { ok: true, copy: { ...converted, format, chars } };
	} catch (e) {
		if (e instanceof ConvertError)
			return e.transient
				? { ok: false, reason: e.reason, transient: true }
				: { ok: false, reason: e.reason };
		// A converter bug on a strange file is still a file that cannot be read, never a server error for the reader; it is
		// not kept, so a fixed converter reads it next time
		console.error('makeAgentCopy failed', e instanceof Error ? e.name : 'unknown error');
		return { ok: false, reason: 'damaged', transient: true };
	}
}

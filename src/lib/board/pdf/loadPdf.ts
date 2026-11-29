// LOADS A STORED PDF INTO PDF.JS IN THE BROWSER, FOR THE REPORT VIEWER (AFB-20261129-0009). NEVER RUNS DURING SSR.

// IMPORTED DEP-TYPES
import type { PDFDocumentProxy } from 'pdfjs-dist';

// -- TYPES -- //

export type PdfLib = typeof import('pdfjs-dist');
export type LoadedPdf =
	| { ok: true; lib: PdfLib; doc: PDFDocumentProxy; close: () => Promise<void> }
	| { ok: false; reason: string };

// -- CONSTANTS -- //

// A worker that never starts, or a file that never arrives, ends in the picture fallback instead of a spinner
const LOAD_TIMEOUT_MS = 20_000;

// -- STATES -- //

let libPromise: Promise<PdfLib> | null = null;

// -- FUNCTIONS -- //

/** pdf.js and its worker, loaded once per page visit. The legacy build runs on older iPhones too. */
function loadLib(): Promise<PdfLib> {
	libPromise ??= Promise.all([
		import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfLib>,
		import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
	]).then(([lib, worker]) => {
		lib.GlobalWorkerOptions.workerSrc = worker.default;
		return lib;
	});
	// A failed load may be tried again on the next report, so the broken promise is not kept
	libPromise.catch(() => (libPromise = null));
	return libPromise;
}

/** Rejects after the given time, so a load can race it. */
function timeout(ms: number, signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		const t = setTimeout(() => reject(new Error('The report took too long to load.')), ms);
		signal.addEventListener('abort', () => clearTimeout(t), { once: true });
	});
}

/**
 * Reads the PDF at a same-origin address with the person's cookies and opens it in pdf.js.
 * Every failure (no pdf.js, no worker, no file, a broken file, the timeout) answers ok false,
 * so the viewer shows the page pictures. An aborted load answers ok false with reason 'aborted'.
 */
export async function loadPdf(url: string, signal: AbortSignal): Promise<LoadedPdf> {
	if (typeof window === 'undefined') return { ok: false, reason: 'server' };
	let task: ReturnType<PdfLib['getDocument']> | null = null;
	try {
		const work = (async () => {
			const lib = await loadLib();
			const res = await fetch(url, { credentials: 'same-origin', signal });
			if (!res.ok) throw new Error(`The report file answered ${res.status}.`);
			const data = new Uint8Array(await res.arrayBuffer());
			if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
			task = lib.getDocument({ data });
			const doc = await task.promise;
			return { lib, doc };
		})();
		const { lib, doc } = await Promise.race([work, timeout(LOAD_TIMEOUT_MS, signal)]);
		const opened = task as ReturnType<PdfLib['getDocument']> | null;
		if (signal.aborted || !opened) {
			void opened?.destroy();
			return { ok: false, reason: 'aborted' };
		}
		// pdf.js 6 closes a document through its loading task, which also stops the worker
		return { ok: true, lib, doc, close: () => opened.destroy() };
	} catch (e) {
		// The half-open document and its worker are released on every failure, also when the load finishes after the timeout
		const late = task as ReturnType<PdfLib['getDocument']> | null;
		void late?.destroy();
		if (!late)
			setTimeout(
				() => void (task as ReturnType<PdfLib['getDocument']> | null)?.destroy(),
				LOAD_TIMEOUT_MS
			);
		if (signal.aborted) return { ok: false, reason: 'aborted' };
		return { ok: false, reason: e instanceof Error ? e.message : 'The report could not be read.' };
	}
}

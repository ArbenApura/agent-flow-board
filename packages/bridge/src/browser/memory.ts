// HOW MUCH MEMORY THE AFB BROWSER USES: THE BROWSER'S OWN LIST OF ITS PROCESSES, MEASURED BY THE SYSTEM'S OWN TOOL (AFB-20261226-0140)

// IMPORTED DEP-MODULES
import { execFile } from 'node:child_process';
// IMPORTED MODULES
import { browserPids } from './cdp.js';

// -- TYPES -- //

export type Usage = { memoryMB: number; processes: number };

// -- FUNCTIONS -- //

/**
 * The kilobytes of the processes in `pids`, from the output of `tasklist /fo csv /nh` (Windows) or `ps -o pid=,rss=` (elsewhere). Windows
 * writes the number with the separators of the person's language, so only its digits are read.
 */
export function readKilobytes(output: string, pids: number[], windows: boolean): number {
	const wanted = new Set(pids);
	let total = 0;
	for (const line of output.split(/\r?\n/)) {
		if (windows) {
			const cells = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
			if (cells.length >= 5 && wanted.has(Number(cells[1])))
				total += Number(cells[4].replace(/\D/g, '')) || 0;
		} else {
			const [pid, rss] = line.trim().split(/\s+/).map(Number);
			if (wanted.has(pid)) total += rss || 0;
		}
	}
	return total;
}

/** The memory and the number of processes of the running browser, or null when it could not be measured. Never fails a command. */
export async function browserUsage(port: number, timeoutMs = 5000): Promise<Usage | null> {
	const windows = process.platform === 'win32';
	try {
		const pids = await browserPids(port);
		if (!pids.length) return null;
		const output = await new Promise<string>((resolve, reject) =>
			execFile(
				windows ? 'tasklist' : 'ps',
				windows ? ['/fo', 'csv', '/nh'] : ['-o', 'pid=,rss=', '-p', pids.join(',')],
				{ timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
				(error, stdout) => (error ? reject(error) : resolve(String(stdout)))
			)
		);
		const kilobytes = readKilobytes(output, pids, windows);
		return kilobytes ? { memoryMB: Math.round(kilobytes / 1024), processes: pids.length } : null;
	} catch {
		return null;
	}
}

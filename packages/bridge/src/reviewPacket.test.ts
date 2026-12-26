// THE REVIEW PACKET (AFB-20261226-0520): THE WHOLE CHANGE, WHAT WAS LEFT OUT AND WHY, AND THE FILES OUTSIDE IT THAT IT CALLS

// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	calledCode,
	calledOutside,
	exportOf,
	leaveOut,
	localImports,
	partsOf,
	resolveImport,
	writePacket
} from './reviewPacket.js';

// -- FUNCTIONS -- //

describe('agent-flow-board review packet', () => {
	let dir = '';
	let repo = '';
	const git = (...args: string[]) =>
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
			cwd: repo,
			stdio: 'pipe'
		});
	const write = (file: string, text: string) => {
		mkdirSync(join(repo, file, '..'), { recursive: true });
		writeFileSync(join(repo, file), text);
	};
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'afb-packet-'));
		repo = join(dir, 'repo');
		mkdirSync(repo);
		git('init', '-q');
		git('config', 'core.autocrlf', 'false');
		write('src/lib/store.ts', 'export const createStore = () => ({ settle() {} });\n');
		write('src/lib/unused.ts', 'export const idle = 1;\n');
		write(
			'src/page.ts',
			"import { createStore } from '#lib/store.js';\nimport { idle } from './lib/unused.js';\nconst store = createStore();\nexport const go = () => idle;\n"
		);
		write('src/gone.ts', 'export const gone = 1;\n');
		write('yarn.lock', 'a\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		write(
			'src/page.ts',
			"import { createStore } from '#lib/store.js';\nimport { idle } from './lib/unused.js';\nconst store = createStore();\nexport const go = () => idle;\nexport const stop = () => store.settle();\n"
		);
		write('src/new.ts', 'export const fresh = true;\n');
		write('src/secrets/vault.ts', 'export const open = () => null;\n');
		write('credentials.json', '{"key":"planted-value"}\n');
		write('yarn.lock', 'b\n');
		rmSync(join(repo, 'src/gone.ts'));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('holds changed, new and deleted files, and names what it left out without its text', () => {
		const out = join(dir, 'one');
		const r = writePacket({ repo, out });
		const text = r.parts.map((p) => readFileSync(join(out, p), 'utf8')).join('');
		const index = readFileSync(join(out, 'index.md'), 'utf8');
		expect(text).toContain('+export const stop');
		expect(text).toContain('export const fresh = true;');
		expect(text).toContain('src/gone.ts (deleted)');
		// Source code is never left out for a word in its path; a secret file is, and its value is nowhere
		expect(text).toContain('src/secrets/vault.ts');
		expect(r.leftOut.map((l) => l.file).sort()).toEqual(['credentials.json', 'yarn.lock']);
		expect(text + index).not.toContain('planted-value');
		expect(index).toContain(r.hash);
		// The store is only used through the value made from it; the unused helper of the unchanged line is not named
		expect(r.called).toEqual([
			{ file: 'src/lib/store.ts', names: ['createStore'], from: ['src/page.ts'] }
		]);
	});

	it('puts the code behind the calls in the packet, and documents where only their critic reads them', () => {
		write('README.md', '# Words for people\n');
		const out = join(dir, 'behind');
		const r = writePacket({ repo, out });
		expect(r.parts).toEqual(['changes.txt', 'called.txt']);
		expect(readFileSync(join(out, 'called.txt'), 'utf8')).toContain('settle() {}');
		expect(r.documents).toEqual(['documents.txt']);
		expect(readFileSync(join(out, 'documents.txt'), 'utf8')).toContain('Words for people');
		expect(readFileSync(join(out, 'changes.txt'), 'utf8')).not.toContain('Words for people');
		rmSync(join(repo, 'README.md'));
	});

	it('takes a range of commits, and leaves out a dump with a secret name and a huge new file', () => {
		write('passwords.sql', "insert into t values ('planted-value');\n");
		write('huge.txt', 'x'.repeat(1024 * 1024 + 1));
		const now = writePacket({ repo, out: join(dir, 'dump'), paths: ['passwords.sql', 'huge.txt'] });
		expect(now.leftOut.map((l) => l.file).sort()).toEqual(['huge.txt', 'passwords.sql']);
		rmSync(join(repo, 'passwords.sql'));
		rmSync(join(repo, 'huge.txt'));
		git('checkout', '-q', '-b', 'side');
		git('add', 'src/new.ts');
		git('commit', '-q', '-m', 'one file');
		const range = writePacket({ repo, out: join(dir, 'range'), base: 'HEAD~1', head: 'HEAD' });
		expect(range.files).toBe(1);
		expect(readFileSync(join(dir, 'range', 'changes.txt'), 'utf8')).toContain(
			'+export const fresh'
		);
		git('reset', '-q', '--mixed', 'HEAD~1');
	});

	it('never reads through a link', ({ skip }) => {
		writeFileSync(join(dir, 'outside.ts'), 'export const createStore = () => "planted-value";\n');
		const at = join(repo, 'src/lib/store.ts');
		const kept = readFileSync(at, 'utf8');
		rmSync(at);
		try {
			symlinkSync(join(dir, 'outside.ts'), at);
		} catch {
			// Windows lets only some accounts make a link
			writeFileSync(at, kept);
			skip();
		}
		const out = join(dir, 'link');
		const r = writePacket({ repo, out, paths: ['src/page.ts'] });
		for (const p of r.parts)
			expect(readFileSync(join(out, p), 'utf8')).not.toContain('planted-value');
		rmSync(at);
		writeFileSync(at, kept);
	});

	it('takes one export with its comment out of a large file, and no constants', () => {
		const text = `const a = 1;\n/** Runs once. */\nexport async function once(x: number) {\n\tif (x) {\n\t\treturn a;\n\t}\n}\nexport const two = () => 2;\nexport const MAX = 3;\n${'// padding\n'.repeat(400)}`;
		expect(exportOf(text, 'once')).toBe(
			'/** Runs once. */\nexport async function once(x: number) {\n\tif (x) {\n\t\treturn a;\n\t}\n}'
		);
		expect(exportOf(text, 'two')).toBe('export const two = () => 2;');
		expect(exportOf(text, 'nowhere')).toBeNull();
		const called = [{ file: 'big.ts', names: ['once', 'MAX'], from: ['x.ts'] }];
		expect(calledCode(called, () => text)).toEqual([
			{ file: 'big.ts', state: 'unchanged, the used exports', text: exportOf(text, 'once') }
		]);
		expect(calledCode([{ file: 'big.ts', names: ['MAX'], from: [] }], () => text)).toEqual([]);
	});

	it('keeps to the paths it is given, takes a range, and changes its hash with the change', () => {
		const some = writePacket({ repo, out: join(dir, 'two'), paths: ['src/new.ts'] });
		expect(some.files).toBe(1);
		expect(some.hash).not.toBe(writePacket({ repo, out: join(dir, 'three') }).hash);
		expect(() => writePacket({ repo, out: join(dir, 'four'), head: 'HEAD' })).toThrow(
			'Nothing changed'
		);
	});

	it('refuses a folder inside a repository, a used folder and a commit that is a flag', () => {
		expect(() => writePacket({ repo, out: join(repo, 'packet') })).toThrow(
			'outside every repository'
		);
		expect(() => writePacket({ repo, out: join(dir, 'one') })).toThrow('not empty');
		expect(() => writePacket({ repo, out: join(dir, 'five'), base: '--output=x' })).toThrow();
	});

	it('cuts long changes at line ends and loses nothing', () => {
		const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n') + '\n';
		const parts = partsOf([{ file: 'a.ts', state: 'new', text: lines }], 500);
		expect(parts.length).toBeGreaterThan(3);
		expect(parts.every((p) => p.length <= 500 + 1)).toBe(true);
		expect(
			parts
				.join('')
				.replace(/^=====.*\n/gm, '')
				.trim()
		).toBe(lines.trim());
	});

	it('reads imports, aliases and several names', () => {
		expect(
			localImports(
				"import type { A } from './a';\nimport b, {\n\tc as d,\n\ttype E\n} from '#lib/b.js';\nimport x from 'svelte';"
			)
		).toEqual([{ names: ['b', 'd'], from: '#lib/b.js' }]);
		const tracked = ['src/lib/b.ts', 'src/a/index.ts', 'src/a/c.svelte'];
		expect(resolveImport('#lib/b.js', 'src/x.ts', tracked)).toBe('src/lib/b.ts');
		expect(resolveImport('../a/c.svelte', 'src/b/x.ts', tracked)).toBe('src/a/c.svelte');
		expect(resolveImport('./a', 'src/x.ts', tracked)).toBe('src/a/index.ts');
		expect(resolveImport('./nowhere', 'src/x.ts', tracked)).toBeNull();
		expect(calledOutside([], tracked)).toEqual([]);
	});

	it('never leaves out code, and says why it leaves out the rest', () => {
		expect(leaveOut('src/lib/server/auth/tokens.ts')).toBeNull();
		expect(leaveOut('.env.local')).toContain('secret');
		expect(leaveOut('packages/a/dist/x.js')).toBe('build output');
	});
});

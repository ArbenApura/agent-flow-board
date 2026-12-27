// THE SHELL READER: THE FORMS AGENTS REALLY USE, AND THE TWINS THAT MUST NAME NOTHING (AFB-20261227-0707)
// The first four commands have the shape of real runs that put a folder on the Desktop.

// IMPORTED TYPES
import type { ShellContext } from './shellTargets.js';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { shellTargets } from './shellTargets.js';

// -- CONSTANTS -- //

const DESK = 'C:\\Users\\Ann\\Desktop';
const BASH: ShellContext = {
	kind: 'posix',
	platform: 'win32',
	cwd: 'C:\\work\\shop',
	home: 'C:\\Users\\Ann',
	desktop: DESK,
	documents: 'C:\\Users\\Ann\\Documents',
	temp: 'C:\\Temp',
	isFolder: (p) => p.replace(/\\$/, '') === DESK
};
const POWER: ShellContext = { ...BASH, kind: 'powershell' };
const LINUX: ShellContext = {
	kind: 'posix',
	platform: 'linux',
	cwd: '/srv/shop',
	home: '/home/ann',
	temp: '/tmp',
	isFolder: (p) => p === '/home/ann/Desktop'
};

describe('a POSIX shell', () => {
	it('reads a folder made through a variable', () => {
		expect(
			shellTargets(
				'D="/c/Users/Ann/Desktop/Shop QA 23 Dec"; mkdir -p "$D/raw" "$D/annotated" && ls "$D"; cd /c/work',
				BASH
			)
		).toEqual([`${DESK}\\Shop QA 23 Dec\\raw`, `${DESK}\\Shop QA 23 Dec\\annotated`]);
	});

	it('reads full paths, a cd before the command, and two variables on one line', () => {
		expect(shellTargets('mkdir -p "/c/Users/Ann/Desktop/qa-run/raw"', BASH)).toEqual([
			`${DESK}\\qa-run\\raw`
		]);
		expect(shellTargets('cd /c/Users/Ann/Desktop && mkdir -p "Shop QA/raw"', BASH)).toEqual([
			`${DESK}\\Shop QA\\raw`
		]);
		expect(
			shellTargets(
				'R="/c/Users/Ann/Desktop/run"; mkdir -p "$R/raw"; T="$R/x"; touch "${T}.md"',
				BASH
			)
		).toEqual([`${DESK}\\run\\raw`, `${DESK}\\run\\x.md`]);
	});

	it('reads redirects, tee, copies, moves and downloads', () => {
		expect(shellTargets('echo hi > ~/Desktop/a.txt 2>&1', LINUX)).toEqual([
			'/home/ann/Desktop/a.txt'
		]);
		expect(shellTargets('node x.js >>"$HOME/log.txt" 2>/dev/null', LINUX)).toEqual([
			'/home/ann/log.txt'
		]);
		expect(shellTargets('ls | tee -a ~/list.txt', LINUX)).toEqual(['/home/ann/list.txt']);
		expect(shellTargets('cp out/a.pdf out/b.pdf ~/Desktop/', LINUX)).toEqual([
			'/home/ann/Desktop/a.pdf',
			'/home/ann/Desktop/b.pdf'
		]);
		expect(shellTargets('mv a.pdf ~/Desktop/final.pdf', LINUX)).toEqual([
			'/home/ann/Desktop/final.pdf'
		]);
		expect(shellTargets('curl -sL -H "a: b" -o ~/x.zip https://example.com/x', LINUX)).toEqual([
			'/home/ann/x.zip'
		]);
		expect(shellTargets('mkdir -p ~/Desktop/run/{raw,annotated}', LINUX)).toEqual([
			'/home/ann/Desktop/run/raw'
		]);
	});

	it('reads a command given to another shell, and forgets a cd inside brackets', () => {
		expect(shellTargets(`bash -lc 'mkdir ~/Desktop/x'`, LINUX)).toEqual(['/home/ann/Desktop/x']);
		expect(shellTargets('(cd ~/Desktop && mkdir a); mkdir b', LINUX)).toEqual([
			'/home/ann/Desktop/a',
			'/srv/shop/b'
		]);
	});

	it('names nothing for the same words inside a text, a comment or a here-document', () => {
		for (const command of [
			`git commit -m "mkdir ~/Desktop/x; echo > ~/a.txt"`,
			`grep -rn 'mkdir ~/Desktop/x' src`,
			`# don't mkdir ~/Desktop/x\nls`,
			`node - <<'E'\nmkdir ~/Desktop/x\nE`,
			`echo "a > ~/b.txt"`,
			'ls ~/Desktop 2>&1 | head',
			'cat ~/Desktop/a.txt > /dev/null',
			'rm -rf ~/Desktop/x'
		])
			expect(shellTargets(command, LINUX), command).toEqual([]);
	});

	it('names nothing for a commit message written in a here-document, whatever is in it', () => {
		for (const body of [
			'1) logs went "a > ~/Desktop/log.txt" before',
			`- it's done :) then "x -> y" works > ~/a.txt`,
			'mkdir ~/Desktop/x)'
		]) {
			const commit = `git commit -m "$(cat <<'EOF'\nfix: x\n\n${body}\nEOF\n)"`;
			expect(shellTargets(commit, { ...LINUX, cwd: '/home/ann' }), body).toEqual([]);
			expect(shellTargets(`${commit} && mkdir ~/Desktop/z`, LINUX), body).toEqual([
				'/home/ann/Desktop/z'
			]);
		}
	});

	it('does not take a comparison for a redirect, or cd - and cd -- for a folder', () => {
		const home = { ...LINUX, cwd: '/home/ann' };
		for (const command of [
			'[[ $v > 2.0 ]] && ls',
			'if [[ "$a" > "b" ]]; then ls; fi',
			'if (( count > 5 )); then ls; fi',
			'cd - && mkdir build'
		])
			expect(shellTargets(command, home), command).toEqual([]);
		expect(shellTargets('cd -- sub && mkdir x', home)).toEqual(['/home/ann/sub/x']);
		expect(shellTargets('cat <<\\EOF > ~/a\nx > y\nEOF\nmkdir ~/b', LINUX)).toEqual([
			'/home/ann/a',
			'/home/ann/b'
		]);
	});

	it('names nothing it cannot be sure of', () => {
		for (const command of [
			'mkdir "$OUT/x"',
			'mkdir "$(date +%F)"',
			'cp *.png ~/Desktop/',
			'cd "$SOMEWHERE" && mkdir x',
			'mkdir "unclosed',
			'mkdir /unknown/x'
		])
			expect(shellTargets(command, BASH), command).toEqual([]);
	});

	it('does not read a variable in single quotes', () => {
		expect(shellTargets(`mkdir '$HOME'`, LINUX)).toEqual(['/srv/shop/$HOME']);
	});
});

describe('PowerShell', () => {
	it('keeps backslashes, quoted or not', () => {
		expect(
			shellTargets(`New-Item -ItemType Directory -Force ${DESK}\\run1 | Out-Null`, POWER)
		).toEqual([`${DESK}\\run1`]);
		expect(shellTargets('mkdir "$env:USERPROFILE\\Desktop\\run 2"', POWER)).toEqual([
			`${DESK}\\run 2`
		]);
	});

	it('reads named targets, a name inside a folder, variables and the folder call', () => {
		expect(shellTargets('New-Item -Path ~\\Desktop -Name notes.md -ItemType File', POWER)).toEqual([
			`${DESK}\\notes.md`
		]);
		expect(
			shellTargets('$D = Join-Path $HOME \'x\'\n$E = "$HOME\\Desktop\\e"; md $E; md $D', POWER)
		).toEqual([`${DESK}\\e`]);
		expect(
			shellTargets(
				"$d=[Environment]::GetFolderPath('Desktop'); 'x' | Out-File \"$d\\a.txt\"",
				POWER
			)
		).toEqual([`${DESK}\\a.txt`]);
		expect(shellTargets('Get-Date | Out-File -Encoding utf8 -FilePath ~\\when.txt', POWER)).toEqual(
			['C:\\Users\\Ann\\when.txt']
		);
	});

	it('reads copies, moves, redirects and downloads', () => {
		expect(shellTargets(`Copy-Item out\\a.pdf ${DESK}`, POWER)).toEqual([`${DESK}\\a.pdf`]);
		expect(shellTargets(`Move-Item -Path a.pdf -Destination ${DESK}\\b.pdf`, POWER)).toEqual([
			`${DESK}\\b.pdf`
		]);
		expect(shellTargets('dir > $HOME\\list.txt', POWER)).toEqual(['C:\\Users\\Ann\\list.txt']);
		expect(shellTargets('iwr https://example.com/x -OutFile ~\\x.zip', POWER)).toEqual([
			'C:\\Users\\Ann\\x.zip'
		]);
	});

	it('reads a command whose output is kept quiet or put in a variable', () => {
		for (const command of [
			`$null = New-Item -ItemType Directory -Path "${DESK}\\run"`,
			`$d=New-Item -ItemType Directory ${DESK}\\run`,
			`[void](New-Item -ItemType Directory ${DESK}\\run)`,
			`$r = Invoke-WebRequest https://example.com -OutFile "${DESK}\\run"`
		])
			expect(shellTargets(command, POWER), command).toEqual([`${DESK}\\run`]);
	});

	it('names nothing for a program called sc.exe or a block comment', () => {
		const home = { ...POWER, cwd: 'C:\\Users\\Ann' };
		expect(shellTargets('sc.exe query WinDefend', home)).toEqual([]);
		expect(shellTargets('<# usage: tool > out.txt #>\nGet-Date', home)).toEqual([]);
		expect(shellTargets('if ($a -gt 5) { Get-Date }', home)).toEqual([]);
	});

	it('names nothing for text, comments and here-strings', () => {
		for (const command of [
			`Write-Output 'mkdir ${DESK}\\x'`,
			`# it's mkdir ${DESK}\\x\nGet-Date`,
			`git commit -m @'\nmkdir ${DESK}\\x\n'@`,
			`Get-ChildItem ${DESK}`,
			`Remove-Item ${DESK}\\x`,
			'mkdir (Join-Path $HOME x)'
		])
			expect(shellTargets(command, POWER), command).toEqual([]);
	});
});

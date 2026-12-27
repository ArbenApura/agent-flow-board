// TO THE RECYCLE BIN OR TRASH, NEVER DELETED FOR GOOD (AFB-20261227-0707)
// Uses what each system ships, started without a shell and with the paths passed as data. When it is not certain that the system keeps
// the file (a network drive, a bin that is switched off, a file larger than the bin), the file stays where it is and the reason is told.
// IMPORTED DEP-MODULES
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
// -- CONSTANTS -- //
const TIMEOUT_MS = 10 * 60_000;
/** The shell takes paths below 260 characters, and a folder a little less. */
const LONGEST = 240;
const MAC_TRASH = '/usr/bin/trash';
const MAC_FINDER = [
    '-e',
    'on run argv',
    '-e',
    'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
    '-e',
    'end run'
];
/**
 * The Windows script. It never changes: the paths come in on stdin (base64 of JSON), so no file name is ever read as code. The shell's
 * recycle call can report success and still delete for good, so each case where it does is looked at first, and "not sure" keeps the file.
 */
export const WINDOWS_SCRIPT = String.raw `
$ErrorActionPreference = 'Stop'
$raw = [Console]::In.ReadToEnd().Trim()
$list = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($raw)) | ConvertFrom-Json | ForEach-Object { $_ })
Add-Type -AssemblyName Microsoft.VisualBasic
$base = 'Software\Microsoft\Windows\CurrentVersion'
$off = $false
$taken = @{}
foreach ($hive in 'HKCU:', 'HKLM:') {
	$policy = Get-ItemProperty -LiteralPath "$hive\$base\Policies\Explorer" -ErrorAction SilentlyContinue
	if ($policy -and $policy.NoRecycleFiles) { $off = $true }
}
for ($i = 0; $i -lt $list.Count; $i++) {
	$why = ''
	$folder = $false
	try {
		$path = [string]$list[$i].path
		$size = [double]$list[$i].size
		if ($off) { $why = 'bin-off' }
		elseif ($path -notmatch '^[A-Za-z]:\\') { $why = 'not-local' }
		elseif ((New-Object IO.DriveInfo($path.Substring(0, 1))).DriveType -ne 'Fixed') { $why = 'not-local' }
		else {
			$volume = [regex]::Match((& "$env:SystemRoot\System32\mountvol.exe" ($path.Substring(0, 2) + '\') /L | Out-String), '\{[0-9a-fA-F-]+\}').Value
			$bin = $null
			if ($volume) { $bin = Get-ItemProperty -LiteralPath "HKCU:\$base\Explorer\BitBucket\Volume\$volume" -ErrorAction SilentlyContinue }
			if (-not $bin -or -not $bin.MaxCapacity) { $why = 'bin-unknown' }
			elseif ($bin.NukeOnDelete) { $why = 'bin-off' }
			elseif (([double]$taken[$volume] + $size) -ge ([double]$bin.MaxCapacity * 1MB)) { $why = 'too-large' }
			else {
				$folder = Test-Path -LiteralPath $path -PathType Container
				$files = @($path)
				if ($folder) { $files = @(Get-ChildItem -LiteralPath $path -Recurse -Force -File | ForEach-Object { $_.FullName }) }
				foreach ($file in $files) {
					try { [IO.File]::Open($file, 'Open', 'Read', 'None').Close() } catch { $why = 'in-use'; break }
				}
			}
			if (-not $why -and $folder) {
				[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
			}
			elseif (-not $why) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
			if (-not $why) { $taken[$volume] = [double]$taken[$volume] + $size }
		}
	}
	catch { $why = 'refused' }
	if (-not $why) { $why = 'ok' }
	[Console]::Out.WriteLine("$i $why")
}
`;
const REASONS = {
    'bin-off': 'the Recycle Bin is switched off',
    'not-local': 'it is not on a fixed drive of this computer, so Windows would delete it for good',
    'bin-unknown': 'the Recycle Bin of this drive could not be read',
    'too-large': 'the Recycle Bin has no room for it',
    'too-long': 'a path in it is too long for the Recycle Bin',
    'in-use': 'another program has it open',
    refused: 'Windows did not take it'
};
// -- FUNCTIONS -- //
function thisTrash() {
    return {
        platform: process.platform,
        env: process.env,
        home: homedir(),
        uid: process.getuid?.(),
        run: (program, args, input) => {
            const r = spawnSync(program, args, {
                input,
                encoding: 'utf8',
                timeout: TIMEOUT_MS,
                windowsHide: true
            });
            return { status: r.error ? null : r.status, stdout: r.stdout ?? '' };
        }
    };
}
const gone = (path) => lstatSync(path, { throwIfNoEntry: false }) === undefined;
function windowsTrash(all, sys) {
    const long = (x) => Math.max(x.path.length, x.longest ?? 0) > LONGEST;
    const items = all.filter((x) => !long(x)).map(({ path, size }) => ({ path, size }));
    const kept = all
        .filter(long)
        .map(({ path }) => ({ path, ok: false, reason: REASONS['too-long'] }));
    if (!items.length)
        return kept;
    const root = sys.env.SystemRoot ?? 'C:\\Windows';
    const r = sys.run(`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
    ], Buffer.from(JSON.stringify(items), 'utf8').toString('base64'));
    const said = new Map();
    for (const line of r.stdout.split(/\r?\n/)) {
        const m = /^(\d+) ([a-z-]+)$/.exec(line.trim());
        if (m)
            said.set(Number(m[1]), m[2]);
    }
    const done = items.map(({ path }, i) => {
        const word = said.get(i);
        if (word === 'ok' && gone(path))
            return { path, ok: true };
        return { path, ok: false, reason: REASONS[word ?? ''] ?? REASONS.refused };
    });
    return [...done, ...kept];
}
/** The Trash of the FreeDesktop standard, filled by hand: only on the drive of the home folder, where a rename keeps the file whole. */
function standardTrash(path, sys, now) {
    const data = sys.env.XDG_DATA_HOME?.startsWith('/')
        ? sys.env.XDG_DATA_HOME
        : join(sys.home, '.local', 'share');
    const files = join(data, 'Trash', 'files');
    const info = join(data, 'Trash', 'info');
    mkdirSync(files, { recursive: true, mode: 0o700 });
    mkdirSync(info, { recursive: true, mode: 0o700 });
    if (statSync(files).dev !== lstatSync(path).dev)
        return false;
    const ext = extname(path);
    const stem = basename(path, ext);
    const two = (n) => String(n).padStart(2, '0');
    const at = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}T${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
    for (let n = 1; n < 1000; n++) {
        const name = n === 1 ? stem + ext : `${stem}.${n}${ext}`;
        const note = join(info, `${name}.trashinfo`);
        let fd;
        try {
            // Made only when it is not there yet: that is how the standard keeps two files of one name apart
            fd = openSync(note, 'wx', 0o600);
        }
        catch {
            continue;
        }
        try {
            const from = path.split('/').map(encodeURIComponent).join('/');
            writeSync(fd, `[Trash Info]\nPath=${from}\nDeletionDate=${at}\n`);
            closeSync(fd);
            if (!gone(join(files, name)))
                throw new Error('taken');
            renameSync(path, join(files, name));
            return true;
        }
        catch {
            rmSync(note, { force: true });
            if (gone(join(files, name)))
                return false;
        }
    }
    return false;
}
/** Moves files or folders to the Recycle Bin or Trash. Never throws, and never deletes: what the system does not take stays. */
export function toTrash(items, sys = thisTrash(), now = new Date()) {
    if (!items.length)
        return [];
    try {
        if (sys.platform === 'win32')
            return windowsTrash(items, sys);
    }
    catch {
        return items.map(({ path }) => ({ path, ok: false, reason: REASONS.refused }));
    }
    return items.map(({ path }) => {
        try {
            if (sys.platform === 'darwin') {
                // Finder deletes at once on a drive with no Trash (a network drive), so only the drive of the home folder is used
                if (statSync(sys.home).dev !== lstatSync(path).dev)
                    return { path, ok: false, reason: 'it is on another drive, which may have no Trash' };
                if (existsSync(MAC_TRASH))
                    sys.run(MAC_TRASH, [path]);
                if (!gone(path))
                    sys.run('/usr/bin/osascript', [...MAC_FINDER, path]);
            }
            else {
                sys.run('gio', ['trash', path]);
                if (!gone(path))
                    standardTrash(path, sys, now);
            }
            return gone(path)
                ? { path, ok: true }
                : { path, ok: false, reason: 'the Trash did not take it' };
        }
        catch {
            return { path, ok: false, reason: 'the Trash did not take it' };
        }
    });
}

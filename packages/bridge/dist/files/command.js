// THE `files` COMMANDS THAT WORK ON THIS COMPUTER ONLY: dir, home, sweep AND setup (AFB-20261227-0707)
// None of them signs in, asks the board or sends anything. `files pull` stays in cli.ts, because it reads a plan's files from the board.
// IMPORTED DEP-MODULES
import { resolve } from 'node:path';
// IMPORTED MODULES
import { configDir } from '../tokenStore.js';
import { places, readSettings, writeSettings } from './places.js';
import { runFilesSetup } from './setup.js';
import { sweepFiles, sweepFilesWhenDue } from './sweep.js';
import { projectFrom, tempFolder, workFolder } from './workFolder.js';
// -- CONSTANTS -- //
export const FILES_USAGE = `Usage: agent-flow-board files dir (--item <plan reference> | --topic "<short title>") [--project <name>] [--title "<short title>"] [--temp]
       agent-flow-board files home [<full path>] [--keep-days <n>]
       agent-flow-board files sweep [--dry-run]
       agent-flow-board files setup claude|codex|gemini|antigravity [--yes] [--remove]
       agent-flow-board files pull --item <ref> --dir <scratch folder outside the repo> --server <url> --org <slug> [--kind <kind>]
dir prints the folder of one piece of work (--temp: its folder for temporary files) and makes it when it is not there.
home shows or changes the AFB folder and how many days temporary files stay. sweep moves old temporary files to the Recycle Bin or Trash.
setup shows the change to your own settings of that tool, and writes it only with --yes. Nothing here is sent anywhere.`;
const TOOLS = ['claude', 'codex', 'gemini', 'antigravity'];
// -- FUNCTIONS -- //
/** Runs one of the local commands. Answers the exit code, or null when the word is not one of them. */
export function runFilesCommand(args, io) {
    const flag = (name) => {
        const at = args.indexOf(name);
        const value = at < 0 ? undefined : args[at + 1];
        if (at >= 0 && (value === undefined || value.startsWith('--')))
            throw new Error(`${name} needs a value.`);
        return value;
    };
    const dir = configDir();
    try {
        if (args[0] === 'dir') {
            const settings = readSettings(places());
            const at = workFolder(settings.root, {
                project: flag('--project') ?? projectFrom(process.cwd()),
                item: flag('--item'),
                topic: flag('--topic'),
                title: flag('--title')
            });
            io.out((args.includes('--temp') ? tempFolder(at) : at) + '\n');
            // A tool with no hooks still gets the daily cleanup
            sweepFilesWhenDue(dir, io.program);
            return 0;
        }
        if (args[0] === 'home') {
            const days = flag('--keep-days');
            const [path, more] = args
                .slice(1)
                .filter((x, k, all) => !x.startsWith('--') && all[k - 1] !== '--keep-days');
            if (more !== undefined)
                throw new Error('Name one folder, in quotes when it has a space.');
            const at = places();
            const settings = path !== undefined || days !== undefined
                ? writeSettings({
                    root: path === undefined ? undefined : resolve(path),
                    keepDays: days === undefined ? undefined : Number(days)
                }, at)
                : readSettings(at);
            io.out(JSON.stringify(settings) + '\n');
            if (path !== undefined)
                io.log('New files go there from now on. Files already in the old folder stay where they are. Run files setup again for each tool you set up, so it may write there.');
            return 0;
        }
        if (args[0] === 'sweep') {
            const dryRun = args.includes('--dry-run');
            const did = sweepFiles(readSettings(places()), { dryRun });
            io.out(JSON.stringify(dryRun ? { due: did.kept.map((x) => x.path) } : did) + '\n');
            return 0;
        }
        if (args[0] === 'setup') {
            if (!TOOLS.includes(args[1] ?? ''))
                throw new Error(`Say which tool: ${TOOLS.join(', ')}.`);
            const { root, previous } = readSettings(places());
            const did = runFilesSetup({
                tool: args[1],
                yes: args.includes('--yes'),
                remove: args.includes('--remove'),
                root,
                previous,
                configDir: dir
            });
            io.out(JSON.stringify(did) + '\n');
            if (!did.ok)
                io.log(did.error);
            else {
                for (const note of did.notes)
                    io.log(note);
                if (did.changed && !did.written)
                    io.log(`Nothing is written yet. To write it to ${did.file}, run this again with --yes.`);
            }
            return did.ok ? 0 : 1;
        }
        return null;
    }
    catch (error) {
        io.log(error instanceof Error ? error.message : String(error));
        io.log(FILES_USAGE);
        return 2;
    }
}

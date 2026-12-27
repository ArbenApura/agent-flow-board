// THE SYSTEM SKILLS: THE FLOW SKILLS THE PRODUCT SHIPS, ONE VERSIONED BUNDLE (AFB-20261021-0401)
// ./skills holds the sources (the only place they are edited), ./manifest.json the bundle version, each skill's version and
// hash and the changelog. They are read with import.meta.glob so they are inside the build, never from a folder at run time.
// Nothing here is per organisation or per person: the index, the files and the zip are the same for every caller.

// IMPORTED TYPES
import type { SkillFile } from './hash';
// IMPORTED MODULES
import manifestJson from './manifest.json';
import {
	frontMatterKeys,
	normalize,
	sha256Hex,
	skillHash,
	stampSkill,
	stripFrontMatter
} from './hash';
import { zipStored } from './zip';

// -- TYPES -- //

export type Manifest = {
	bundle: { version: string; releasedAt: string };
	/**
	 * The oldest bridge that has every command the skills name with no way to do it by hand (AFB-20261227-0929). Raise it when a skill
	 * starts to need a newer command, never above the version in packages/bridge/package.json.
	 */
	needsBridge: string;
	skills: Record<string, { version: string; history: { version: string; hash: string }[] }>;
	changelog: { version: string; date: string; notes: string[]; skills: Record<string, string> }[];
	/** Skills that were part of an earlier bundle and are gone. An install plan offers to remove an installed copy of one (AFB-20261116-1457). */
	retired?: string[];
	/** Files a skill used to ship and no longer does, by skill name. An update deletes them from an installed copy. */
	removedFiles?: Record<string, string[]>;
};

export type SystemSkill = {
	name: string;
	version: string;
	description: string;
	/** The source hash recorded in the manifest and checked by the tests. */
	hash: string;
	/** The files as they are installed: the SKILL.md carries the version stamp. */
	files: (SkillFile & { sha256: string; bytes: number })[];
};

export type SystemSkillsIndex = {
	bundle: { version: string; releasedAt: string; sha256: string };
	skills: {
		name: string;
		version: string;
		description: string;
		hash: string;
		files: { path: string; sha256: string; bytes: number }[];
	}[];
	changelog: Manifest['changelog'];
	retired: string[];
};

// -- CONSTANTS -- //

// The changelog entries list different skills over time, so the JSON's own union type is read through unknown
export const MANIFEST = manifestJson as unknown as Manifest;

const SOURCES = import.meta.glob('./skills/**/*.md', {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Front matter keys that stop the model from running a skill. No flow skill may carry one, with any value. */
export const FORBIDDEN_FRONT_MATTER_KEYS = ['disable-model-invocation'];

// -- FUNCTIONS -- //

/** The source files of every skill, grouped by folder. A file outside a skill folder is refused. */
export function sourceFiles(): Record<string, SkillFile[]> {
	const out: Record<string, SkillFile[]> = {};
	for (const [key, raw] of Object.entries(SOURCES)) {
		const m = /^\.\/skills\/([^/]+)\/(.+)$/.exec(key);
		if (!m) throw new Error(`A system skill file sits outside a skill folder: ${key}`);
		(out[m[1]] ??= []).push({ path: m[2], text: normalize(raw) });
	}
	for (const files of Object.values(out)) files.sort((a, b) => (a.path < b.path ? -1 : 1));
	return out;
}

/**
 * What every skill source must satisfy before it is served, as a pure check so a test can feed it a fixture:
 * no file the manifest lists as removed, and no front matter key that hides the skill from the model.
 */
export function assertSkillShape(
	name: string,
	files: SkillFile[],
	removedFiles: string[] = []
): void {
	const skillMd = files.find((f) => f.path === 'SKILL.md');
	if (!skillMd) throw new Error(`The system skill ${name} has no SKILL.md.`);
	for (const gone of removedFiles)
		if (files.some((f) => f.path === gone))
			throw new Error(
				`The system skill ${name} still ships ${gone}, which the manifest lists as removed.`
			);
	// A flow skill must always be runnable by the model: a source that hides it is refused loudly, never served
	const keys = frontMatterKeys(skillMd.text);
	if (FORBIDDEN_FRONT_MATTER_KEYS.some((k) => k in keys))
		throw new Error(
			`The system skill ${name} has a front matter key no flow skill may have: ${FORBIDDEN_FRONT_MATTER_KEYS.join(', ')}.`
		);
}

let cached: SystemSkill[] | null = null;

/** Every skill in manifest order, as installed. Fails loudly when the manifest and the files disagree. */
export function systemSkills(): SystemSkill[] {
	if (cached) return cached;
	const sources = sourceFiles();
	const names = Object.keys(MANIFEST.skills);
	if (!names.length) throw new Error('The system skills manifest lists no skill.');
	if (!SEMVER.test(MANIFEST.bundle.version))
		throw new Error(`The bundle version is not semver: ${MANIFEST.bundle.version}`);
	for (const gone of MANIFEST.retired ?? [])
		if (MANIFEST.skills[gone] || sources[gone])
			throw new Error(`The retired skill ${gone} is still a skill of the bundle.`);
	for (const folder of Object.keys(sources))
		if (!MANIFEST.skills[folder])
			throw new Error(`The skill folder ${folder} is missing from the system skills manifest.`);
	cached = names.map((name) => {
		const entry = MANIFEST.skills[name];
		const files = sources[name];
		if (!files?.some((f) => f.path === 'SKILL.md'))
			throw new Error(`The system skill ${name} has no SKILL.md.`);
		if (!SEMVER.test(entry.version))
			throw new Error(`The version of ${name} is not semver: ${entry.version}`);
		assertSkillShape(name, files, MANIFEST.removedFiles?.[name] ?? []);
		const skillMd = files.find((f) => f.path === 'SKILL.md')!;
		const keys = frontMatterKeys(skillMd.text);
		const served = files.map((f) => {
			const text =
				f.path === 'SKILL.md' ? stampSkill(f.text, MANIFEST.bundle.version, entry.version) : f.text;
			return {
				path: f.path,
				text,
				sha256: sha256Hex(text),
				bytes: new TextEncoder().encode(text).length
			};
		});
		return {
			name,
			version: entry.version,
			description: keys.description ?? '',
			hash: skillHash(files),
			files: served
		};
	});
	return cached;
}

/** The served workflow text of a skill: its SKILL.md without the front matter. */
export function skillBody(name: string): string {
	const files = sourceFiles()[name];
	const md = files?.find((f) => f.path === 'SKILL.md');
	if (!md) throw new Error(`No system skill named ${name}.`);
	return stripFrontMatter(md.text);
}

/** A supporting file of a skill, as the workflow_get tool serves it. */
export function skillSupportText(name: string, path: string): string {
	const f = sourceFiles()[name]?.find((x) => x.path === path);
	if (!f) throw new Error(`No file ${path} in the system skill ${name}.`);
	return f.text.trimEnd() + '\n';
}

/** One file as it is installed, or null when the skill or the path is unknown. */
export function servedFile(name: string, path: string): string | null {
	return (
		systemSkills()
			.find((s) => s.name === name)
			?.files.find((f) => f.path === path)?.text ?? null
	);
}

/** One served file with its sha256 and byte length, or null when the skill or the path is unknown. */
export function servedSkillFile(name: string, path: string) {
	return (
		systemSkills()
			.find((s) => s.name === name)
			?.files.find((f) => f.path === path) ?? null
	);
}

/** A hash of the whole release, so a client and a cache can tell a new bundle from the same one. */
export function bundleSha256(): string {
	return sha256Hex(
		`${MANIFEST.bundle.version}\n${systemSkills()
			.flatMap((s) => s.files.map((f) => `${s.name}/${f.path} ${f.sha256}`))
			.join('\n')}`
	);
}

/** The document the Skills tab and an installing agent read. */
export function systemSkillsIndex(): SystemSkillsIndex {
	return {
		bundle: { ...MANIFEST.bundle, sha256: bundleSha256() },
		skills: systemSkills().map((s) => ({
			name: s.name,
			version: s.version,
			description: s.description,
			hash: s.hash,
			files: s.files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes }))
		})),
		changelog: MANIFEST.changelog,
		retired: MANIFEST.retired ?? []
	};
}

let zip: Uint8Array | null = null;

/** The bundle as a zip, built once per process: one folder per skill, every file as it is installed. */
export function systemSkillsZip(): Uint8Array {
	if (zip) return zip;
	const encoder = new TextEncoder();
	zip = zipStored(
		systemSkills().flatMap((s) =>
			s.files.map((f) => ({ path: `${s.name}/${f.path}`, data: encoder.encode(f.text) }))
		)
	);
	return zip;
}

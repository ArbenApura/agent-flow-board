# System skills: the flow skills every agent installs

The board ships one set of skills, the `/flow` family. They are not written on the board any more: there are no organisation or project skills, no skill upload, and no MCP prompts. The MCP serves tools only, among them `flow_skills` and `skills_file` (below).

Replaces the custom skills of `AFB-20261018-0622` and `AFB-20261019-0341`. Built under `AFB-20261021-0401`.

## What is in the bundle

`flow`, `flow-interview`, `flow-brainstorm` (bundle 1.51.0: researches an idea before any plan, against the requirements, the code, earlier plans and notes and the web, and reports grounded options, one recommendation and the open questions; read-only, no item, no claim, no board write), `flow-critic`, the one entry for the five critic reviews (it works out which review you meant, or you type `/flow-critic plan`, `code`, `mockup`, `screens` or `idea`, and it reads only that review: `critic-rules` once, then `plan` with `plan-lenses` and `plan-template`, `code` with `checklists`, `code-lenses` and `code-template`, `mockup` with `mockup-lenses`, `screens` with `critic-brief`, or `idea` alone, which judges an idea or brainstorm that has no plan yet, needs no item, records nothing and is never on the pick card; the old skills `flow-critic-plan`, `-code`, `-mockup` and `-screens` are retired and `/flow-update-skills` deletes an installed copy, so the typed form is now `/flow-critic <review>`), `flow-audit`, `flow-mockup` (with its `starter`, `starter-wireframe` and `starter-screenshot`: three fidelity tiers, high fidelity by default, or a choice every time with the preference `mockup-default: ask`), `flow-align` (with its `rules-block`), `flow-preferences` (with its `template`: shows the flow preferences, asks them and writes the marked preferences block of the repo rulebook; `/flow-align` calls it for the keys that are new), `flow-decide` (decide without asking, from the evidence), `flow-autopilot` (finish an approved plan alone, stopping only for the six numbered reasons), `flow-orchestrate` (build an approved plan as a lead with parallel worker subagents on lanes whose files never overlap, the claim, documents and end of the plan kept by the lead; plain `/flow` when the plan is small or the harness has no subagent tool), `flow-commit` (conventional commits, with or without a plan) and `flow-update-skills` (check, install, update and clean up the skills). `flow` has four supporting files too: `reference` (the lite flow, master and child plans, the model reference rows, the tool table, the hooks gaps and the error codes), `design` (the design brief fields, the Screen spec and the mockup rules), `mockup-read` (how a plan's mockup is read, inventoried and checked) and `screens` (the browser protocol and showing the finished screens; the Screens tab takes PNG, JPEG, WebP and AVIF pictures, with PNG preferred, and the bridge command `screen push <file>` takes a `.png`, `.jpg`, `.jpeg`, `.webp` or `.avif` file from bridge 0.14.0). `flow` also carries the "Handed-over files" rule (bundle 1.49.0, AFB-20261210-1227): every file, pasted picture and long pasted handover a person hands an agent is saved on the plan in the same turn with the bridge (`agent-flow-board attach`, `attach --pasted`, `attach --clipboard`; the `attach` tool only with no shell), and a resumed plan reads them back with `file_list`, `file_get` or `agent-flow-board files pull`; the prompt hook names the files a message hands over and saves a long pasted text word for word, on the person's computer only. `SKILL.md` carries every stop, refusal and safety rule and names each file, so an agent that never opens them still follows every rule (AFB-20261124-1254); the gates are part of `flow`, and so is looking at a changed screen in the integrated browser of the harness when it has one (browser checks were removed in bundle 1.19.0; the separate `flow-check` and `flow-verify` skills were removed in bundle 1.17.0 and are offered for removal from a tool that still has them). `flow-align` is the one a person types to bring a repo's rule files and their agent's memory in line with the flow rules: it changes only what is provably stale, contradicting, duplicated or a needless stop, backs every file up first, and never loosens a safety rule or deletes a memory. Installing and updating them is the skill `flow-update-skills`, which calls the `flow_skills` MCP tool; a tool with no skill installed yet reads it with `workflow_get` (name `flow-update-skills`), and the server instructions carry the one line that says so. It writes the newest version straight over the old one through a temporary folder, with no backup copy, and deletes obsolete skills and files that are no longer shipped.

`flow` also says when a plan is split (section 2 step 3a): work one agent does in order is one plan with phases, and a child plan (`item_new` or `item_update` with `parent`, one level only) is for a piece that ships or is reviewed on its own or runs in parallel. The board folds child plans into their master card and gives the master a Children tab.

`flow` carries lessons from one plan to the next (bundle 1.32.0, AFB-20261125-1527): `work_start` hands over the project's known pitfalls (`project_pitfalls`) and, for an agent, the `sharedFiles` another live session also edited; each lessons bullet ends with a `Signal:` line, which `related_plans` returns as `signals`, and a signal seen in a third plan becomes a project pitfall; owed live actions go in an `owed` section of `- [ ] kind: text` lines, which `item_get` and a master's `childrenOwed` read back. `flow-audit` reads the `board_validate` codes `resume-stale`, `owed-open`, `completed-without-lessons` and `phase-empty:<key>`, and `flow-commit` checks every file in `sharedFiles` before staging it.

The bundle has one semver release number and a changelog. Every skill has its own version and a SHA-256 hash.

## Getting them

Open **Connect a tool**, the **Skills** tab (`/connect?tab=skills`):

- **Copy install prompt** gives your agent everything it needs: where each tool keeps skills, how to check what is installed, and what to do when a skill was edited by hand. It asks before it overwrites anything.
- **Download bundle** gives a zip with every skill folder.

The agent reads `GET /api/v1/system-skills` (no sign in, no data of yours) for the release number, the per-skill versions and hashes and the changelog.

## Where the source lives

`src/lib/server/system-skills/` is the only place a skill is edited. `.claude/skills/` in this repository is regenerated from it and is never edited by hand. To release a change: edit there, bump the skill version and the bundle version, add a changelog line. A test fails when a skill changed without a version bump, and another fails when a skill names a path, port, project key or gate command of one repo outside a line marked `(example)`: the skills are generic, and a repo's own rules go in its CLAUDE.md or AGENTS.md.

## Installing through the MCP

A tool that has the board's MCP connected needs no copy and paste. The connection instructions tell its agent to offer the install once, when no flow skill is in its list, and `session_start` adds a `skillsNotice`: a plain hint to call `flow_skills` once when the agent passes no `skillsBundle`, and an offer or an update notice when it passes `skillsBundle` (the `afb-bundle` line of an installed skill, or `none`) and the skills are missing or older.

- `flow_skills` takes the harness, the scope (user or project) and what the agent found installed (per skill: the stamp version and hash, the hash it worked out for the file without its stamp lines, and whether a supporting file was edited). It answers with one action per skill: `install`, `update`, `unchanged`, or `ask` (edited by hand, not from this bundle, newer, or not checked). Whatever the agent did not report counts as `ask`, never as `update`. An unknown tool gets no folder.
- `skills_file` serves one file as installed, in parts of 12000 characters, each with the sha256 of the whole file. Use it only when the harness cannot fetch the public files or the zip.
- On one yes the agent installs everything the plan marks `install` or `update`, backs up any file before overwriting, checks every sha256 and asks only about a skill marked `ask`. The sha256 shows a file arrived whole; it does not prove who sent it, so the yes is the trust step.

`workflow_get` still serves the same texts, with the front matter removed, for a harness that cannot install files.

## Measuring the code critic

A change to `flow-critic` is tried on planted bugs before it ships (AFB-20261226-0520). `tests/critic-bench/cases.json` holds two real commits with three bugs planted in each, one of them visible only through a file outside the diff.

1. `yarn tsx scripts/critic-bench.ts build <case> <folder outside the repo>` writes the case as an uncommitted change in a fresh repository, with no answers in it.
2. `yarn tsx scripts/critic-bench.ts prompt <case> <folder> --skill HEAD --out <file>` fills today's prompt from the committed skill text, and `--skill working` the changed one (`--packet <folder>` when the template takes a packet). It prints the hash of the skill text.
3. An agent starts one critic per prompt, three times for each case and each version. A bug counts as found when the report names its file and its mechanism.
4. `agent-flow-board usage --session <id>` gives the tokens, and `--reads <subagent id>` shows a run that left its folder: that run is thrown away.

Fix the pass line before the first run. The one used so far: at least as many bugs in total, no bug lost that two or more old runs found, and fewer weighted tokens.

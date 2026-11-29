# The preferences block of flow-preferences

`/flow-preferences` writes the block below into the root rulebook of a repo (`SKILL.md` section 5), and `/flow-align` calls it to do so. Copy everything from the opening marker line to the closing marker line, both included, with the person's answers in place of the defaults; none of the prose around it is copied. The values are the person's own. The keys are exactly the table "Flow preferences" in the `flow` skill; a person edits only the values. A line that starts with `###` is a group heading and a line that starts with `>` is a note: neither is ever read as a key. The block has its own version, which changes only when its structure or its keys change.

Each key sits under a note of its own: a bold plain question on the first line, an empty `>` line, then one bulleted line for each allowed value saying what it does, with (default) on the default of the `flow` table. A blank line separates the note from its `key: value` line, and a key's line holds the key, a colon, one space and the value, nothing else. A repo's formatter may add a blank line after the opening marker and before the closing one: that is the same block, and a later run leaves those lines as they are.

<!-- afb:flow-preferences 3.0.0 (written by /flow-preferences; change a value here, or run /flow-preferences to answer the questions again) -->
## Flow preferences (Agent Flow Board)

> One `key: value` per line. Change a value on its line, or run `/flow-preferences` to answer the questions again. The choices of each key are listed above it, and (default) marks the one used when the line is missing.

### Reviews

> **How many critics does every review use?**
>
> - `auto` (default): sized to the work, from the sizing table of the reviews
> - a whole number of 1 or more: that many every time

critics: auto

> **Is there a screens critique at the end of a plan?** (the screens are always captured)
>
> - `on` (default): critics judge the captured screens, then the fixes are retaken
> - `off`: the screens are captured and pushed with no critique

end-of-plan-screens-critic: on

> **Do `/flow-critic`, `/flow-mockup` and `/flow-qa` show a pick card when your words do not settle the choice?**
>
> - `on` (default): a card with the recommended choice first
> - `off`: the recommended choice is taken and named in one line

pick-cards: on

### Design

> **What kind of mockup does `/flow-mockup` make when you name none?**
>
> - `high` (default): high fidelity, looks like the real product
> - `ask`: shows the choice every time, high fidelity first
> - `wireframe`: grey boxes with the real text, structure and states
> - `screenshot`: marks up a screen that exists

mockup-default: high

### Testing

> **Which run does a bare `/flow-qa` take?**
>
> - `auto` (default): failed and owed cases, then a run sized to the plan
> - `owed`: only the open owed lines
> - `all`: the whole suite

qa-default: auto

### Browser

> **Which browser do the flow skills drive?**
>
> - `afb` (default): only the AFB Browser (`agent-flow-board browser`)
> - `harness`: the coding tool's own browser

browser: afb
<!-- /afb:flow-preferences -->

## Upgrading the block (the one closed change to it)

A block is older when its opening marker is `afb:flow-align prefs` (the name of every block before 3.0.0, with any version or none: a marker with no version is the oldest), or `afb:flow-preferences` with a version older than the one above. Write the block above in its place, **with every value the person set carried over, key by key**:

1. Read each `key: value` line between the old markers before you write anything, and keep the list in the report.
2. In the new block, each of those keys gets the person's value, exactly as written. A key the old block did not have gets the person's answer from the questions of `SKILL.md` section 4, or the default of the block above when those questions could not be shown.
3. Never change a value, also one the `/flow` table does not allow: carry it over and report it. This rule binds the upgrade and the run `/flow-align` calls; a value changes only when the person answers a question of `/flow-preferences` typed by them, or names the value.
4. A line between the old markers that is neither one of the keys nor a note or a heading of the block (the person's own remark, a key that no longer exists) is kept, word for word, at the end of the new block under a `### Other` heading, and listed.
5. Keys that sit outside the markers are never moved or changed. When a key is both inside and outside, list it: the `/flow` rule says which one wins.
6. A block already at the version above is left exactly as it is, so a second run changes nothing.

The safe writing of `SKILL.md` section 5 applies (the backup first), and the report says in one line the old and the new version and each key added with its value. Never remove, reword or move the block for any other reason, so values the person edited survive.

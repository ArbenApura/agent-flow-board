# The preferences block of flow-preferences

`/flow-preferences` writes the block below into the root rulebook of a repo (`SKILL.md` section 5), and `/flow-align` calls it to do so. Copy everything from the opening marker line to the closing marker line, both included, with the person's answers in place of the defaults; none of the prose around it is copied. The values are the person's own. The keys are exactly the table "Flow preferences" in the `flow` skill; a person edits only the values. A line that starts with `###` is a group heading and a line that starts with `>` is a note: neither is ever read as a key. The block has its own version, which changes only when its structure or its keys change.

Each key sits under a note of its own: a bold plain question on the first line, an empty `>` line, then one bulleted line for each allowed value saying what it does, with (default) on the default of the `flow` table. A blank line separates the note from its `key: value` line, and a key's line holds the key, a colon, one space and the value, nothing else. A repo's formatter may add a blank line after the opening marker and before the closing one: that is the same block, and a later run leaves those lines as they are.

<!-- afb:flow-preferences 4.0.0 (written by /flow-preferences; change a value here, or run /flow-preferences to answer the questions again) -->
## Flow preferences (Agent Flow Board)

> One `key: value` per line. Change a value on its line, or run `/flow-preferences` to answer the questions again. The choices of each key are listed above it, and (default) marks the one used when the line is missing.

### Reviews

> **How many critics does every review use?**
>
> - `auto` (default): sized to the work, from the sizing table of the reviews
> - a whole number of 1 or more: that many every time

critics: auto

> **Which reviews does a plan start on its own?** (the screens of a plan that changes a screen are always captured and shown on its Screens tab: that is not a preference)
>
> - `code, screens` (default): the code review at the end of every item, and the screens critique at the end of a plan that changed a screen
> - a comma list of `plan` (right after your go), `code`, `mockup` (after a mockup of the plan is published) and `screens`
> - `none`: no review starts unless you ask for it

auto-reviews: code, screens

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

> **Does a plan end with its test run?**
>
> - `on` (default): the cases of the plan run at the end, after the audit
> - `off`: no case runs; each becomes an open owed line and the gates are unaffected. A plan with a case that is not a UI case and did not run stays in review for you to close at the board

end-of-plan-tests: on

### Browser

> **Which browser do the flow skills drive?**
>
> - `afb` (default): only the AFB Browser (`agent-flow-board browser`)
> - `harness`: the coding tool's own browser

browser: afb

### Reports

> **Does a plan end with its PDF report on its own?**
>
> - `off` (default): a report only when you type `/flow-report` or ask for one
> - `on`: every plan ends with its report, after the screens
> - `ask`: one card at the end of a plan asks whether to make it

report-at-end: off

> **Which language is a report written in?**
>
> - `en` (default): English
> - another language code written in Latin letters, such as `sq`, `de`, `fr`, `it` or `es`

report-language: en

> **How does the date of a report print?**
>
> - `long` (default): 28 November 2026
> - `short`: 28/11/2026
> - `iso`: 2026-11-28

report-date-format: long

> **Which colour does a report use?**
>
> - `org` (default): the organisation's colour
> - a preset name of the board, such as `Teal`
> - a six digit colour, such as `#0d9488`, always made readable by the board

report-colour: org

> **Which paper size does a report print on?**
>
> - `a4` (default): A4
> - `letter`: US Letter

report-paper: a4
<!-- /afb:flow-preferences -->

## Upgrading the block (the one closed change to it)

A block is older when its opening marker is `afb:flow-align prefs` (the name of every block before 3.0.0, with any version or none: a marker with no version is the oldest), or `afb:flow-preferences` with a version older than the one above. Write the block above in its place, **with every value the person set carried over, key by key**:

1. Read each `key: value` line between the old markers before you write anything, and keep the list in the report.
2. In the new block, each of those keys gets the person's value, exactly as written. A key the old block did not have gets the person's answer from the questions of `SKILL.md` section 4, or the default of the block above when those questions could not be shown.
3. Never change a value, also one the `/flow` table does not allow: carry it over and report it. A value that is not allowed is then asked again by the check of `SKILL.md` section 4a (the order is upgrade, format repair, missing keys, not-allowed values); unanswered, it stays as written. A value changes only when the person answers a question of `/flow-preferences`, or names the value, or by a format repair that keeps its meaning (a fixed word written in the table's case, spacing around the colon), which the report lists.
4. Except for the key of rule 5a, a line between the old markers that is neither one of the keys nor a note or a heading of the block (the person's own remark, a key that no longer exists) is kept, word for word, at the end of the new block under a `### Other` heading, and listed.
5. Keys that sit outside the markers are never moved or changed. When a key is both inside and outside, list it: the `/flow` rule says which one wins.
5a. **The key `end-of-plan-screens-critic` (before 4.0.0) is replaced by `auto-reviews`, and its line is never deleted.** Its value `on` gives `auto-reviews: code, screens` and `off` gives `auto-reviews: code`. The old line is kept, never deleted: when it sat inside the markers it goes under `### Other` as a note line (`> end-of-plan-screens-critic: on, superseded by auto-reviews and no longer read`), so the key and its value stay as the person wrote them and it is never read as a key; when it sat outside the markers it stays in place, untouched. The report names it once. Any other old value is not mapped: `auto-reviews` is asked, and with no question tool it takes its default and the report says so. `end-of-plan-tests` is a key new to the person and is asked like any other new key.
6. A block already at the version above and clean under the check of `SKILL.md` section 4a is left exactly as it is, so a second run changes nothing.

The safe writing of `SKILL.md` section 5 applies (the backup first), and the report says in one line the old and the new version and each key added with its value. Never remove, reword or move the block for any other reason, so values the person edited survive.

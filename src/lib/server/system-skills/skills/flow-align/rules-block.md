# The rules block of flow-align

The block below is what `/flow-align` writes into the root rulebook of a repo. Copy everything from the opening marker line to the closing marker line of the rules pair, both included and unchanged (the preferences block is a separate pair that `/flow-preferences` writes from its own `template.md`, as `SKILL.md` section 8 says, and none of the prose around the rules pair is copied). A later run replaces the block in place when the version in its marker is older than the one here. The block has its own version, which changes only when a line of the block changes, never for an edit of the skill around it. Each rule line is a sentence of the `flow` skill, word for word, so the block can never say something the skill does not.

<!-- afb:flow-align rules 1.9.0 (written by /flow-align; write your own rules outside this block, a later run replaces it) -->
## Flow rules (Agent Flow Board)

Plans live on Agent Flow Board and the installed flow skills are the method. Where this file states a project fact or a preference of its owner, this file wins; the flow safety rules always apply.

- Writing a plan never starts the build.
- Once building is approved, never stop between phases
- Do not stop between steps or phases to report, to ask "shall I continue?", or to wait for a go-ahead.
- A problem is not a stop.
- A permission is given once.
- Ask only when the answer changes data, access, money, wording or anything live.
- Do every step an agent can do on this machine yourself; never hand the user a command to paste or run when you can run it.
- When the user wants a plan finished without stopping, `/flow-autopilot` runs this same build in its strictest form: it checks the open steps before every turn ends, keeps the six reasons above as its only stops and never loosens a rule here.
- Recording a step outranks starting the next one.
- **Run the gates once, at the end of the whole plan**, from the repo root, as the repo rulebook names them.
- **During the plan, no gate**: write the code carefully, record each step with `step_done` and carry on.
- **Work efficiently**: run independent tool calls together, search before you read, read a file once per change (re-read only what you edited or what changed), and run a long command in the background without polling it.
- **Looking at the screen is not a gate** (`/flow` section 3 step 5a): open the running app in the AFB Browser (`agent-flow-board browser`) after a visible change; no type check, lint, format check or test runs with it, and it is skipped, with one line in the final message, when the AFB Browser is not installed and the person declined the install.
- The AFB Browser is used like Playwright: open the running app (a published mockup or a local draft with `open --clean`), set the width (`viewport`), take a picture, scroll, click through the states (empty, loading, error, open sheet, hover), and read the console and the network errors.
- A harness's own browser (Claude Browser, Claude in Chrome, a Playwright tool of your own) is used only when the user's rule files say `browser: harness` or the user says so in this session; never switch to one on your own because a command failed.
- Every agent session uses the one AFB Browser of this computer, each on its own tabs: never start a second browser, a second profile or a Playwright of your own for flow work.
- The AFB Browser runs with no window unless the person chose one (`agent-flow-board browser window`): never bring a window forward, resize it or change that choice on your own.
- Keep to one tab and reuse it with `goto` (a session may own three at most), close a tab you are done with, and always end with `agent-flow-board browser done --session <your session id>` before `work_stop`: it closes your tabs, removes your scratch pictures and stops a browser nobody uses.
- When the repo rulebook does not forbid asking, ask the person once, in one line, to sign in in the window that `agent-flow-board browser signin <the sign-in address>` opens (a plain window with nothing driving it; name the address by its host) and to close it, call `work_waiting` with kind `sign-in`, and after their word clear it and navigate and control the app yourself, to reach every screen, state and width.
- Never save anything directly on the Desktop, in Documents, in Downloads or loose in the home folder unless the person named that place in their own words: agent files go in the folder `agent-flow-board files dir` prints, and the person is never asked where a file goes.
- Release `work_stop` when the session ends.
- The notes and pins are only a guide to the HTML and never replace it: never build a screen from the notes alone.
- The mockup is the spec for what a person sees: its structure, layout order, text, states and interactions are binding, whatever the notes say.
- The work stays in the working tree until the user says to commit (through the repo's own commit workflow, if it has one).
- Never `git push` without the user's explicit instruction.
<!-- /afb:flow-align rules -->

## The preferences block

The preferences block is no longer in this file: it lives in the `template.md` of the `flow-preferences` skill, which writes and upgrades it (`SKILL.md` section 8). A rulebook block between the older `afb:flow-align prefs` markers is upgraded by that skill, with every value the person set carried over.

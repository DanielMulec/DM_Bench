# QA journeys

Every journey a user can take through DM Bench, for the agent that writes a QA brief, runs a QA, or changes what a user sees. A QA brief names the journeys it runs by id; the runner reads those lines here.

This file says what DM Bench does now. A commit that adds, changes or removes a journey edits its line in the same commit, and a run that proves a line wrong corrects it. A new journey takes the next free number, whatever its group; a removed journey's number is not used again.

Each line has the journey's id, how it is run, what the user does, and after "→" what must then be seen. A journey passes when every part after the "→" was seen.

- **H, hidden:** a Development Copy with its Window hidden, driven over its debugging port, on the real Host, Shell and Claude Code.
- **V, visible:** a shown Window and macOS itself, through `cua-driver`. It takes the screen and the focus, so only when Daniel has said yes.
- **I, Installed Copy:** the packaged app in a throwaway install folder, as `AGENTS.md` has it under "The Installed Copy under test". It takes the screen too.
- **T, tests only:** not run live, for the reason in its line, which also names the test file that covers it.

## How to drive it

**Start**

- `pnpm dev --data-folder=<absolute throwaway folder>` starts a Development Copy on a Data Folder of the run's own. The folder's `debugging-port` holds the port: `chromium.connectOverCDP("http://127.0.0.1:<port>")` in Playwright reaches the page.
- Real Turns need the signed-in Claude Code. `AGENTS.md`, "Signed-in Claude Code on a fresh Data Folder", has the order that keeps the run's folders out of Daniel's `~/.claude.json`.
- A switch `pnpm dev` does not have, such as `--no-modules` (J-015), goes to the Shell itself: start the app under `programs/shell/node_modules/.cache/development-copy/` with `<checkout>/programs/shell --data-folder=<folder> --no-modules`.

**In place of what a hidden Window cannot do**

- **The folder picker** is a native panel that takes the focus. A second Client makes the two calls the Window makes once the picker has answered: `ProjectForFolder`, then `StartSession`.
- **A second Client:** `connectToHost` in `packages/core/src/client/connection.ts`, with the address and access that `dmBenchShell.hostAddress()` gives in the page.
- **The file picker of `+`:** CDP's `Page.setInterceptFileChooserDialog`. **A paste:** a synthetic `ClipboardEvent`, which leaves Daniel's clipboard alone. **A copy:** a stand-in for `navigator.clipboard.writeText` and `document.execCommand` in the page, which is handed what is copied and leaves Daniel's clipboard alone.
- **An upload that is slow or fails:** CDP's network throttling, and its `Fetch` interception.
- **An unreachable Host:** CDP's offline mode leaves the open WebSocket open. Wrap `WebSocket` in the page instead: close the open one, and send new ones to a path that refuses them.
- **Light and Dark:** emulate `prefers-color-scheme`. The system's own switch belongs to J-014.
- **Seen Sessions:** a hidden Window is never in front, so it marks nothing as seen. A second Client's `TellSessionSeen` does.

**Look**

- **Which process answered:** the `claude` children of the Host, by process id. Their arguments carry `--model`, `--effort`, `--permission-mode`, `--resume` and `--allow-dangerously-skip-permissions`; a title call is a short-lived `claude` of its own. Which Model answered stands in the conversation's file.
- **Whether a text is cut:** compare a DOM `Range`'s `getBoundingClientRect()` with the box's. `scrollWidth` is rounded to whole pixels and misses it.
- **Notifications:** a macOS Focus withholds banners, and the notification then waits in Notification Center, where a click on it does the same.

**Leave Daniel's machine as it was**

List these before the run, compare after it, and remove what the run added:

- `projects`, `session-env`, `tasks` and `plans` under `~/.claude`, and `/private/tmp/claude-501`;
- the `projects` part of `~/.claude.json`, by hash: it stays the same;
- the run's folders under `$TMPDIR`, and the `claude`, Electron and Host processes;
- for an app the run built, Launch Services, as `AGENTS.md` says, and the app's file in `~/Library/Preferences`.

`~/.dmbench` and `/Applications/DM Bench.app` stay untouched throughout.

## A. Launch, empty states, Projects and the Window

- **J-001** · H · **First run.** Start on a fresh Data Folder → "Start with a folder" and one action, "Pick a folder"; no sidebar.
- **J-002** · V · **Pick a folder.** Click "Pick a folder", or the Folder+ icon at the top of the sidebar, and choose a folder in the native panel → a Project for it and a new Session open in it; nothing is written into the folder.
- **J-003** · H · **Pick a folder that is a Project already.** → The same Project, listed once, with a new Session in it.
- **J-004** · H · **No Session open.** Delete a Project's last Session → the Project stays in the sidebar, and the main area reads "Pick a Session in the sidebar, or start a new one in a Project."
- **J-005** · H · **New Session.** Click `+` on a Project's row → "New Session" is at once saved, on top of its Project, and open.
- **J-006** · H · **Reload.** Reload the Window with a Session open → the Session the page's URL names opens again, whatever browser storage says, with each Session Item once.
- **J-007** · H · **The Session of last time.** Quit with a Session open that is not the newest, and start again → that Session is open. When it was deleted meanwhile, the Session with the newest activity is; with no Session, the empty main area.
- **J-008** · V · **Close the Window.** Press Cmd+W while a Turn runs → nothing asks, and the Shell, the Host and the Turn go on. A click on the Dock icon brings the Window back on the same Session, with the Turn's live progress.
- **J-009** · H · **Quit.** Quit while Turns run and processes sit idle → the Shell and the Host end with 0 within seconds, and no Host, `claude`, MCP server or shell command of theirs is left.
- **J-010** · H · **The Shell is killed.** `kill -9` the Shell while a Turn runs → the Host notices, ends its Harnesses and itself, and nothing is left. The next start shows the Turn as J-032 does.
- **J-011** · H · **Two Development Copies.** Start one from each of two checkouts → each has ports, a Data Folder and an app of its own, and neither shows the other's Projects.
- **J-012** · H · **The page's limits.** In the page: `require`, `process`, `module`, `Buffer` and `ipcRenderer` are undefined; the Shell's channel offers only the address of the Host, the folder picker, whether the Window is in front, and notifications. `window.open`, navigation to `ftp:` and `file:`, `fetch` of `https:` and `file:`, a `blob:` worker, and the location, notification, microphone and clipboard permissions are refused. → Images from the Host still load, with no error about the Content Security Policy in the console.
- **J-013** · V · **A link in an answer.** Click an `https://` link → it opens in the default browser, and the Window stays on the Session.
- **J-014** · V · **Light and Dark.** Look at the sidebar, a conversation, the message box, the diff panel, the request cards, the docks and the Settings page in both macOS schemes → Variant A's look throughout (`docs/agents/interface.md`), legible, with whole heads and a visible ring on what has the keyboard's focus. At 1,100 px with the diff panel open, the message box's controls take a second row.
- **J-015** · H · **No Modules.** Start with `--no-modules` → existing Sessions can be read, no Model or thinking level is offered, and a send is refused: "Not sent: no Harness is there to take the message."

## B. Messages, answers and the process behind them

- **J-016** · H · **Shift+Enter and Enter.** → Shift+Enter makes a new line and sends nothing; Enter sends both lines as one message.
- **J-017** · H · **Send.** → The bubble shows at once and becomes the Host's saved copy under the same id, with no flicker and no second bubble.
- **J-018** · H · **A long answer streams.** → The text grows in steps 400 ms apart, each one saved before it shows.
- **J-019** · H · **Markdown.** Have an answer with headings, bold, italics, lists, a table, a link and raw HTML → all of it is drawn, and half-arrived Markdown is closed as it streams. Scripts, event handlers, `style` and `id` are taken out of the HTML; an `<img>` stays, and loads nothing from outside the app.
- **J-020** · H · **Code blocks.** → Coloured in `@dm-bench/ui`'s palette; a finished block is not drawn again while the text after it streams.
- **J-021** · H · **Thinking and tool calls.** Run a Turn that thinks and calls tools → "Thinking", then "Thought" with its summary, and a row per tool call with its name, its input and its state, live.
- **J-022** · H · **A tool call fails.** Have Claude Code read a file that is not there → the row reads "Failed" and holds the error.
- **J-023** · H · **A subagent in the foreground.** → Its rows stand inside the Turn, under "Subagent: …"; after it ends, the Turn goes on to the main agent's answer.
- **J-024** · H · **The finished Turn folds.** → Its work stands behind one line, "Worked for 4s", which opens and closes on a click. A Turn without work has no such line.
- **J-025** · H · **Scrolling.** Scroll up while a long answer streams → the view stays where it is; back at the bottom, it follows again.
- **J-026** · H · **The second message.** Send two messages in one Session → the second is answered by the same `claude` process, knows the first, starts no MCP server again, and comes much faster.
- **J-027** · H · **Minutes later.** Send after at least 3 idle minutes, within the idle time → the same process answers.
- **J-028** · H · **The idle process is gone.** Kill the idle `claude` by its process id and send → a new process resumes the conversation and answers with all of it in mind.
- **J-029** · H · **The conversation went on in a terminal.** After a Turn in DM Bench, run `claude --resume <conversation> -p "Remember the word <made-up word>"` outside, then ask for the word in DM Bench; once with the process idle meanwhile, once with it ended before, by the idle time, a restart or a kill, and once more with a long background command: have Claude Code start `sleep 600` in the background, wait until that Turn has ended and the dock still shows the task, and only then run the turn outside. → The first two times a new process resumes at the conversation's end, the idle one having been ended, Claude Code knows the word, and the Session shows nothing of the Turn outside. With the Background Task, the process is kept instead: the Turn runs without what was said outside, and the Host's log warns of it.
- **J-030** · H · **Reload while an answer streams.** → All that was saved shows at once and the answer goes on growing, with each item once.
- **J-031** · H · **Quit and start again.** → Every Turn is there, and the next message starts a process that resumes the conversation.
- **J-032** · H · **Quit while a Turn runs, and start again.** → The open row reads "Did not finish" and the Turn "Cut off: DM Bench stopped while this Turn ran"; its time leaves out the time DM Bench was not running, and the next message resumes the conversation.
- **J-033** · H · **Send into a running Turn.** → The bubble stands where it was sent, with "Sent while Claude Code was working"; Claude Code takes it at its next step and answers both messages in one Turn.
- **J-034** · H · **Stop right after sending into a running Turn.** Send into a running Turn and press Stop at once → one of two, by which came first, and either way DM Bench never sends the message again by itself. Where Stop came before Claude Code read the message, its bubble reads "The Harness did not take this message before its Turn ended. Send it again to have it answered." Where Claude Code had read it and not confirmed it, the bubble stays an ordinary one, with "Sent while Claude Code was working" and nothing about its delivery. Each of the two, held open: `modules/harness-claude-code/src/hand-overs.test.ts`, `programs/window/src/window.browser.test.ts`.
- **J-035** · H · **Send as the Turn is ending.** → The message is taken and answered within the Turn, or starts the next one; it is never lost.
- **J-036** · H · **The Host cannot be reached.** Send while it cannot → "Not sent: DM Bench cannot reach its Host. Send the message again when it is back.", with the text still in the box and no bubble. The Window connects again by itself; the notice stays until the next send, and nothing is sent or shown twice.
- **J-138** · H · **Unsent text after a reload.** (1) In Session A type a text and attach an image, in Session B type another text, send neither, wait a second and reload. → A's message box has its text and its image, B's its own text and no image. (2) In A add words to the text and reload at once. → A's box has the text to its last word, and the image. (3) Send in A, wait for the Turn's end and reload. → The conversation has the message with its image, and A's box is empty. (4) In B attach an image, note the one new file in the Data Folder's `files/`, reload, delete that file and reload again. → B's box has its text, and in the image's place a square with an alert icon, which says on hover that the Host has no such image; `×` removes it, and it stays away after another reload.
- **J-139** · H · **Unsent text after a restart.** Prepare four Sessions: in A type a text and attach an image; in B type a text, wait a second and leave it; in C type a text that no other Session has, wait a second, send it and see it in C's conversation; in D type a text, wait a second and delete the Session. Then open A, type one more word, quit right after the last key and start again on the same Data Folder. → A's box has the text to its last word, and the image; B's has its text; C's is empty, and its conversation still has the message; D is not in the sidebar, and no box shows its text. Then quit, start with `--no-modules` as in J-015, send in B, see "Not sent", quit and start again. → B's text, which the refusal handed back, is in its box.
- **J-037** · T · **The idle time.** An idle process ends at the first look after its time, and DM Bench looks every 5 minutes; "Never" ends none; a changed time counts at the next look; a Turn, an open Harness Request and a Background Task hold it. Needs 15 minutes to a day on the clock: `packages/core/src/idle-time.test.ts`, `packages/core/src/warm-streams.test.ts`.
- **J-038** · T · **The process ends as a message is handed to it.** The message goes to a new process, once, when the old one provably never read it, also as the first message of a new process, with those sent into its Turn meanwhile; when that is in doubt, or the process goes on and dropped the message, the Turn fails, nothing is sent again and the message stays an ordinary one (ADR 0025). Needs a race held open: `modules/harness-claude-code/src/warm-harness.test.ts`, `modules/harness-claude-code/src/hand-overs.test.ts`, `packages/core/src/warm-streams.test.ts`, `packages/core/src/owed-hand-overs.test.ts`.
- **J-039** · T · **A Session Item of an unknown kind.** It is left out, and all around it is drawn. No Host makes one: `packages/core/src/host.test.ts`, `programs/window/src/window.browser.test.ts`.
- **J-040** · T · **A Harness that takes no message while a Turn runs.** The box says so and does not send, and the Host refuses. Claude Code takes them: `modules/harness-claude-code/src/host.test.ts`, `programs/window/src/window.browser.test.ts`.

## C. Harness Requests: permissions, questions and plans

- **J-041** · H · **The permission card.** Under "Ask for approval", have Claude Code write, edit and run a command while a draft stands in the message box → a card takes the box's place with the tool, its input (an edit and a new file as coloured lines), the reason or path Claude Code gives, and Stop, "Allow" in the primary look, "Allow for this Session" and "Deny". The draft is back after the answer.
- **J-042** · H · **Allow.** → The tool runs once, its result stands in its row, and the box is back.
- **J-043** · H · **Deny with words.** → The row reads "Refused" with "The user pressed Deny, so this tool call did not run. Their words: …"; nothing was run or written, and Claude Code goes on with those words. Without words, the row holds the first sentence alone.
- **J-044** · H · **Allow for this Session.** → The row reads "Allowed for this Session", and the same command runs unasked in the next Turn on the same process. No settings file of Claude Code changes. After a Stop or a restart for a new Permission Mode, it asks again.
- **J-045** · T · **A permission without a standing rule.** The card has "Allow" and "Deny" alone, and the Host refuses "Allow for this Session". Claude Code does not send one on demand: `modules/harness-claude-code/src/allow-for-session.test.ts`, `programs/window/src/window.browser.test.ts`.
- **J-046** · H · **Stop on a card.** On a permission, a question and a plan → the Turn reads "You stopped this Turn", the request "No longer answerable: the Harness no longer waits for an answer.", the process ends, and the next message starts a new one.
- **J-047** · H · **Send while a request is open.** From a second Client → refused with `requestOpen`, and no bubble is added.
- **J-048** · H · **Reload while a request is open.** → The same card is back, and its answer reaches the waiting Turn.
- **J-049** · H · **Two requests at once.** Have two subagents ask at the same time → the older one shows first, with its subagent's name and "1 of 2"; once it is answered, the other follows at once.
- **J-050** · H · **Questions.** Have Claude Code ask two questions, one of them with several answers allowed → one question at a time, "Question 1 of 2", with its options, their descriptions and a field for an own answer; "Send answers" works only once each is answered. Afterwards the conversation shows each question's header, its options and the picked ones.
- **J-051** · H · **Keep planning.** With Plan on, answer the plan's card with words and "Keep planning" → no file changes, Plan stays on, and a revised plan follows.
- **J-052** · H · **Approve a plan.** Under "Ask for approval", "Accept edits" and "Full access" → Plan turns off at once, the same process carries the plan out under the Session's Permission Mode, and the plan stays in the conversation with "Approved."
- **J-053** · H · **Claude Code plans by itself.** With Plan off, ask it to enter its plan mode → the plan's card shows and works as in J-051 and J-052, and Plan stays off.
- **J-054** · H · **Another Permission Mode before the plan is approved.** Pick "Accept edits" while Claude Code plans, then approve → it carries the plan out in the new mode.
- **J-055** · H · **A request under Full access.** Have Claude Code ask a question, or call a tool for which the Project's `.claude/settings.local.json` has an `ask` rule → the card shows and waits; DM Bench never answers by itself.
- **J-056** · T · **An answer that cannot count.** To a request that is closed or unknown, with an answer not offered, or after another Client's that differs: the Host refuses it with the reason, and the first answer stands. An answer equal to the first one, in its choice and words, succeeds and is not handed to the Harness again. The interface sends none of these: `modules/harness-claude-code/src/host.test.ts`, `packages/core/src/receipts.test.ts`.

## D. Stop, Permission Modes, Plan, Model and thinking level

- **J-057** · H · **Stop.** Press Stop beside Send while a tool runs → "You stopped this Turn", with the work done so far kept and the open row "Did not finish"; the process and what it ran are gone, and the next message starts a new process that resumes the conversation.
- **J-058** · H · **Stop before the first word.** Press Stop right after a send that starts a process → the Turn is stopped and no process is left.
- **J-059** · H · **Permission Modes and Plan.** Open a new Session → "Full access", Plan off, and four modes: "Ask for approval", "Accept edits", "Approve for me", "Full access". Each Session keeps its own across a reload and a restart.
- **J-060** · H · **What each mode does.** → "Ask for approval" asks before a write and a command; "Accept edits" before a command alone; "Full access" before neither. The process has `--allow-dangerously-skip-permissions` under "Full access" only, with Plan on or off.
- **J-061** · H · **A Model that cannot run "Approve for me".** Pick one, such as Haiku → the mode is greyed out and says why on hover: "The picked Model does not report that it can run this Permission Mode." A Session that was in it goes to "Ask for approval".
- **J-062** · H · **The pickers of a new Session.** → The Session opens at once; Model and thinking level appear when Claude Code's start-up answer is there, which costs no usage, with "Default" first and then Claude Code's own names in its order.
- **J-063** · H · **The thinking level follows the Model.** → A Model without levels has no picker for them; a Model that lacks the picked level goes to "Default".
- **J-064** · H · **Another Model or thinking level while idle.** Pick, then send → the same process answers, on the new pick.
- **J-065** · H · **Back to Default.** After a Turn on a picked Model, pick "Default" and send → the same process answers on Claude Code's default Model. A thinking level set back to "Default" starts a new process with the next message.
- **J-066** · H · **Another Permission Mode while idle.** → The pick ends nothing, and picking the old mode back keeps the process. With a new mode, the next message starts a new process in it.
- **J-067** · H · **Plan while idle.** Switch Plan on or off and send → the same process answers, in the new state.
- **J-068** · H · **The pickers while a Turn runs.** Change all four → each is saved at once and reaches other Clients, the running Turn goes on as it was, and the next Turn runs with them.
- **J-069** · H · **The notice for a Permission Mode picked while a Turn runs.** → "Accept edits is set for your next message. This Turn stays in its mode until it ends or you stop it." above the box. It goes when the Turn ends or its mode is picked back.
- **J-070** · H · **Send into a Turn after a change.** After another Model, thinking level or Plan → the message goes into the Turn. After another Permission Mode → "Not sent: this Turn is running in a different Permission Mode. …", with the text still in the box; the alert goes when the Turn ends or its mode is picked back, here or in another Client.
- **J-071** · H · **The pickers renew themselves.** Start the Host with a `claude` that is signed out, sign it in outside, and run a Turn → the pickers list what the signed-in Claude Code offers, without a restart. To drive it: a `claude` of the run's own first on `PATH`, which switches from a throwaway `CLAUDE_CONFIG_DIR` to Daniel's, and `SHELL=/usr/bin/false`, so that the Host keeps that `PATH`.
- **J-072** · T · **Claude Code was updated on disk.** With another Model picked, the next Turn starts the new program; with the same Model, or while a Background Task runs, the old process goes on. Replacing Daniel's `claude` is not safe: `modules/harness-claude-code/src/model-change.test.ts`.
- **J-073** · T · **Claude Code does not answer.** A Stop without an answer for 5 seconds ends the process, and the Turn is stopped all the same; a Model or thinking level it refuses fails the Turn with its words, and the message is not handed over. Needs a Claude Code that hangs or refuses: `modules/harness-claude-code/src/host.test.ts`, `modules/harness-claude-code/src/model-change.test.ts`.

## E. Notices when a Turn cannot run

- **J-074** · H · **Not signed in.** Run a Turn under an empty throwaway `CLAUDE_CONFIG_DIR` → the Turn fails with DM Bench's notice, which names `claude auth login` and has a copy button, and with Claude Code's own words beside it; the same after a reload.
- **J-075** · H · **The conversation is gone.** End a Session's process, move the conversation's file aside, and send → the notice names `cleanupPeriodDays` and offers "Start a new Session", which opens one in the same Project. The old Session can still be read, and says the same on the next send.
- **J-076** · H · **Claude Code is not installed.** Start with a throwaway `HOME`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and `SHELL=/usr/bin/false` → the Session opens at once without Model and thinking level; a send ends with the notice that names `curl -fsSL https://claude.ai/install.sh | bash`, and no words of the Harness.
- **J-077** · T · **A usage limit.** The notice names the date and time of the reset in the Window's time zone, and nothing is sent by itself afterwards. Daniel's plan does not reach one: `modules/harness-claude-code/src/host.test.ts`, `programs/window/src/window.browser.test.ts`.
- **J-078** · T · **Any other failure.** The Turn fails with the Harness's own words, and the next message can be sent. Cannot be caused on demand: `modules/harness-claude-code/src/host.test.ts`, `programs/window/src/window.browser.test.ts`.

## F. The sidebar, several Sessions, titles and notifications

- **J-079** · H · **The sidebar's order.** → Projects stand in the order they were added, by folder name, with the whole path on hover. Sessions stand by their newest activity (a start, a send, a Turn's end) and stay still while an answer streams. The open one is highlighted, and the head shows its title and its Project's folder.
- **J-080** · H · **Turns at the same time.** Run one in each of two Sessions of one Project and in a third of another → each has its own process, settings and answer, and stopping one leaves the others running.
- **J-081** · H · **Switch between Sessions.** Leave a draft with images in one and go to another whose Turn runs → the draft and its images are back on return, and the Turn's answer kept growing.
- **J-082** · H · **The marks.** → "Waiting for you" stands over "Working" (a running Turn or a Background Task), that over "Failed" (a failed or cut Turn not seen yet), that over "Finished and unread". An idle process and a Turn the user stopped leave none. Each mark has its text on hover and for a screen reader.
- **J-083** · V · **Seen.** End a Turn in the open Session while the Window is behind another app → its mark stays. Bring the Window to the front, or open the Session there → it goes, for good. A Turn that ends in front leaves none.
- **J-084** · H · **The title.** Send a new Session's first message → its first 50 characters are the title at once, and a title from a small Model takes their place while the Turn runs. It describes the message and does not obey it: "Reply with only the word one." gets a title about a one-word reply. An image alone keeps "New Session". A title call that fails leaves the first title and shows nothing; the second Turn makes none.
- **J-085** · H · **The title in Claude Code.** After the title arrives, and after a rename, look at the conversation in Claude Code while the process still runs → it has the title already.
- **J-086** · H · **Rename.** By a double-click on the row and by its "…" menu → Enter saves, with runs of spaces made one and at most 200 characters; Escape and a click elsewhere cancel; an empty title is refused: "Not renamed: a Session's title cannot be empty." It works while a Turn runs, and beats a title still being made.
- **J-087** · H · **Delete.** Choose it in the row's "…" menu while a Turn runs → a dialog names the Session, says it is removed for good and that Claude Code's own conversation files stay, with the focus on "Cancel". Confirmed: the Turn and its process end; the Session, its images and its Snapshots are gone, also after a restart; the conversation's file and the Project's folder stay; and the Project's Session with the newest activity opens.
- **J-088** · H · **Deleted by another Client.** Delete the open Session from a second Client → the view goes to the Project's Session with the newest activity, without any notice.
- **J-089** · V · **Notifications.** With the Window behind another app, and closed → one for each Turn that finishes or fails and for each new Harness Request, with the Session's title and "Finished in <folder>.", "Failed in <folder>." or "Waiting for your answer in <folder>.", and nothing of the tool or the Harness. None while the Window is in front, for a Turn the user stopped, on connecting, or with Notifications off.
- **J-090** · V · **Click a notification.** → DM Bench comes to the front with that Session open.
- **J-137** · H · **Copy a Session's ID.** Choose "Copy Session ID" in a row's "…" menu, by pointer and by keyboard, on the open Session and on another, also while a Turn runs → the clipboard is handed DM Bench's id of that Session, the one after `session=` in the page's address when the Session is open, and nothing else. The menu closes with the focus on "…"; no Session opens and no notice shows. When the clipboard cannot be written, an alert says that nothing was copied, until it is dismissed.

## G. Snapshots, changed files and the diff panel

- **J-091** · H · **The user's Git stays untouched.** In a repository with uncommitted edits, ignored files, a stash and hooks, run a Turn that writes, edits, deletes and commits → the Snapshots stand under `refs/dm-bench/snapshots/<Session>/<Turn>/` and hold what the Turn changed, also by the shell and by a commit, without earlier edits and ignored files. `HEAD`, the branches, the stash and `.git/index` are as the Turn itself left them, and no hook ran for DM Bench.
- **J-092** · H · **The card of changed files.** Run a Turn that changes N files, more than 4 → "N files changed" with the total, the first 4 files and "Show N−4 more", each with its number; new, deleted and binary files say so, and a side without lines has no count. It is the same after a reload and a restart. A Turn that changed nothing has no card.
- **J-093** · H · **The diff panel.** From 1,100 px, press "Show changes" → a column opens beside the conversation with every file's coloured, numbered lines. A click on one file opens the panel with that file first and the others folded. A file's head stays in view and folds it; a file over 90 lines offers "Show all … lines". The panel stays open while a Turn runs. In the Session's head at 1,100 px, with a long folder name, the folder's name is cut first: it takes at most two fifths of the head and at least 4 rem, and shows its whole path on hover. A short title is then whole, measured with a DOM `Range`; a long one keeps the rest of the head, at least 2.5 rem.
- **J-094** · H · **"Changes" and the pick of Turns.** → "Changes" in the head is off without changes, with the reason on hover in a folder that is no Git repository, and pressed while the panel is open. The pick lists each Turn that changed files by its message, cut after a whole word within 48 characters, or as "Turn 6: after a command". Each Session keeps its own open Turn and file.
- **J-095** · H · **The narrow Window.** Below 1,100 px, open the changes → they come as a sheet over the main area; Escape and its close control end it, and the focus goes back to "Changes".
- **J-096** · H · **Snapshots at the edges.** → (1) A folder without Git works, with no card. (2) A Project in a subfolder lists only its own files. (3) A linked worktree works, and (4) a repository without a commit. (5) Names such as `café-ü.txt` show as they are. (6) A Turn cut by a quit has its card after the next start. (7) Of more than 200 files, 200 are listed, then "31 more changed files are not listed". (8) Of a file over 2,000 lines, 2,000 show, with "The Host cut this file's lines at its limit." (9) With its Snapshot's refs removed: "These changes are no longer available." and "Try again".
- **J-097** · T · **A slow Git.** A Turn starts after 5 seconds without its first Snapshot; after two such timeouts in a row in one folder, none is tried there for 5 minutes. Needs a `git` that hangs, and the clock: `modules/harness-claude-code/src/snapshots.test.ts`.
- **J-098** · T · **A fault in one part.** A fault in the sidebar, the main area, the Settings page, the diff panel or an opened task's card shows a soft message there with "Retry", and the rest goes on. No user can cause one: `programs/window/src/window.browser.test.ts`.

## H. Background Tasks and the todo list

- **J-099** · H · **A command outlives its Turn.** Have Claude Code run `sleep 8 && echo done` in the background → the Turn ends and folds, the task's card stays below it with a spinner, the Session reads "Working", and another message can be sent. At the command's end its card says so, and Claude Code starts a Turn by itself, folded behind "A background command finished. Worked for 1s".
- **J-100** · H · **The dock.** → One task: a spinner and its title above the message box, and above the todo list. Several: "3 background tasks running". Opened: "Stop all" and a row per task with its icon, its title, its kind, its running time and "Stop".
- **J-101** · H · **Stop one task, or all.** With no Turn running → "Stopping…", then "stopped", never "failed"; the other tasks go on, and the process stays after "Stop all" too.
- **J-102** · H · **Stop with a task running.** Press Stop in the message box while a Turn and a background command run → the Turn reads "You stopped this Turn" and the task "stopped", the dock goes, the command and the process are gone, and the next message starts a new process.
- **J-103** · H · **A subagent in the background.** Under "Ask for approval", have one outlive its Turn and write files → its rows grow in its card while no Turn runs, and so does its permission card, with all three answers. Stop on that card ends this subagent alone. Its end starts a Turn behind "A subagent reported back. Worked for 1s".
- **J-104** · H · **A watch and a workflow run.** Ask Claude Code for each; it offers both without a workflow of the Project's own → an Eye icon and "Watch", a Workflow icon and "Workflow run", in the dock and on the card; Stop works on both, and at their end a Turn starts behind "A watch reported back. …" or "A workflow run reported back. …". An event a watch reports while it goes on starts a Turn behind "Claude Code went on by itself. …".
- **J-105** · H · **Change settings while a task runs.** With no Turn running → another Model, also "Default", another thinking level and Plan take effect on the same process with the next message. Another Permission Mode, or the thinking level back to "Default", is saved, and the next message is refused: "Not sent: this change would end the background tasks still running in this Session. Send it again once they have finished, or stop them first." The text stays in the box, and the tasks go on.
- **J-106** · H · **Quit while tasks run, and start again.** → Each task reads "cut off", the dock is gone, and the next message is answered whole.
- **J-107** · H · **The todo list.** Start the Host with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, which DM Bench does not set itself, and have Claude Code keep a list → a line above the message box with the current entry and "1 of 3", with a spinner while a Turn runs. Opened, it shows every entry and its state; the Turn's work says "Updated the todo list". It is the same after a reload and a restart, and gone once all is done.

## I. Slash Commands and compaction

- **J-108** · H · **The menu.** In a new Session of a Project with a file in `.claude/commands/` → the box reads "Message Claude Code, or / for a Slash Command", and `/` lists Claude Code's commands, the user's and the Project's, each with its argument hint and description.
- **J-109** · H · **Narrow and pick.** → Letters narrow the list: names that begin with them first, then names that contain them, then descriptions. The arrows go round, Enter, Tab and a click put the command into the box without sending it, and Escape closes the menu and stops no Turn. Without a match, "No Slash Command matches /….", and Enter sends what was typed.
- **J-110** · H · **Send a command.** → The bubble is in the monospace font. `/context` answers with Claude Code's table, `/help` with its note that it is not available there, and an unknown name goes to Claude Code. None of these Turns names a Model.
- **J-111** · H · **Commands held back.** `/clear`, `/new` and `/reset` → not in the menu, and Enter keeps them in the box, also with arguments: "/clear is not available in DM Bench yet. A new Session gives a fresh conversation." The menu stands above that notice and lists only commands whose names match. The Host refuses them from any Client. A Project's own `new.md` is listed and sent.
- **J-112** · H · **A command while a Turn runs.** → It stays in the box: "A Turn is running. A message that starts with a Slash Command stays here until the Turn has ended." A path such as `/Users/someone/file` is sent into the Turn. While only a Background Task runs, a command is sent.
- **J-113** · H · **`/rename`.** `/rename New name`, `/name New name` and `/rename` alone → the Session has Claude Code's new name as its title, as if the user had renamed it, and DM Bench does not write it back.
- **J-114** · H · **`/compact`.** → A line across the conversation, "Context compacted from … to … tokens" with both reported counts when both are available, or "Context compacted" when either is missing; the same after a reload; the next Turn runs on the same process.
- **J-115** · H · **A new command file.** Add a file to the Project's `.claude/commands/` while DM Bench runs → the menu lists it within seconds, without a restart.

## J. Images

- **J-116** · H · **Attach.** Pick PNG, JPEG, GIF and WebP files with `+` → a thumbnail each above the text, with a spinner while it uploads and `×` to remove it; Send waits until all have arrived.
- **J-117** · H · **Paste.** → An image becomes a thumbnail; text is pasted as text.
- **J-118** · V · **Drop.** Drag image files from the Finder onto the conversation → a thumbnail each, and the files stay where they are.
- **J-119** · H · **Send images,** with text and alone → Claude Code gets them before the text and describes them. The conversation shows them above the bubble, and without text there is no bubble. They are there after a reload and a restart; one whose stored file is gone shows an alert icon and says why on hover.
- **J-120** · H · **An image into a running Turn.** → Claude Code describes it in the same Turn.
- **J-121** · H · **Refused files.** A text file named `.png`, an image over 10 MiB, a 21st image, and more than 80 MiB together → each is left out with its reason above the box, or above a request's card. An upload that fails leaves a thumbnail with a red border and its reason, and Send waits until it is removed.
- **J-122** · H · **The Host's image address.** → A read or a write without the right access is refused with 401, also after a CORS preflight, and a path that climbs out of the folder with 404. An image comes back as the type its bytes have, with `nosniff`. The access stands in no URL and nowhere in the page.
- **J-123** · T · **Images never sent.** One is removed 24 hours after its upload, at a start or at the daily look; a sent one stays. Needs a day on the clock: `packages/core/src/images.test.ts`.

## K. Settings and Project Trust

- **J-124** · H · **The Settings page.** Click the gear at the foot of the sidebar → the page opens in the main area with the gear highlighted; its close control or a click on a Session leaves it, and a reload does not bring it back.
- **J-125** · H · **DM Bench's settings.** → Notifications on, Project Trust on, "Keep an idle Harness for" at "30 minutes" with eight values from "15 minutes" to "1 day" and "Never". A change holds after a reload and a restart and shows in another Client at once; one that cannot be saved goes back and says why.
- **J-126** · H · **A Project's settings.** Open "Project settings" in the Project row's "…" menu, by pointer and by keyboard → its icon, name, path and own Project Trust switch, which changes no other Project. With Project Trust off for DM Bench, it is off, dimmed and locked: "Off and locked: Project Trust is off for all Projects."
- **J-127** · H · **Project Trust is recorded.** Only under a throwaway `CLAUDE_CONFIG_DIR` with a `.claude.json`; signed out is enough, since the record is made before Claude Code starts. Start a Turn in a plain folder, a repository, a subfolder of one and a linked worktree → `hasTrustDialogAccepted` is set for each before Claude Code reads the file, with every other key, the file's mode and a symlink kept, under `.claude.json.lock`. A folder already recorded is left alone. `/`, the home folder and those above it, a missing folder and what a forged `.git` points at are never recorded. With either switch off, nothing is written.

## L. The Installed Copy

- **J-128** · I · **Build and place it.** Run `pnpm installed-copy --install-dir <folder>` on a clean checkout → it builds, signs and starts the app once on a prepared Data Folder of an early DM Bench, places it, and prints its version last; the app holds no `node_modules`. With an uncommitted change in a tracked file, it refuses and changes nothing.
- **J-129** · I · **Start without an environment.** `env -i /usr/bin/open -n <app> --args --data-folder=<folder>` → the Window shows within a second, no `debugging-port` file is made, and `dm-bench.log` holds this start while `dm-bench.previous.log` holds the one before. In a real Turn, `claude`, `git`, `node` and `pnpm` are found on the login shell's `PATH`, `ELECTRON_RUN_AS_NODE` is not set, and a commit whose hook needs `node` goes through.
- **J-130** · I · **About.** → The Installed Copy shows `0.1.0-local.<time>.<commit>`, a Development Copy `0.1.0`.
- **J-131** · I · **Both copies in the Dock.** Run an Installed Copy and a Development Copy on Data Folders of their own → two icons that are easy to tell apart, in Light and Dark.
- **J-132** · I · **Open it twice.** Open it again on the same Data Folder, with its Window behind another app and with it closed → the running copy comes to the front, and no second one starts.
- **J-133** · I · **A newer Data Folder.** Start it on a database with a migration it does not know → a system dialog says why and names the version and the log; after OK it ends with 1, and the database's file is unchanged.
- **J-134** · I · **Replace it.** Run the script while the copy runs → the new one waits beside it, the running one goes on, and quitting swaps them; the next start shows the new version and clears the old copy away. With the copy closed, they are swapped at once. With an install folder that cannot be written, the old copy stays whole and the log says why.
- **J-135** · I · **It updates itself.** In an Installed Copy started without an environment, on a clean clone of this repository, have Claude Code run `pnpm installed-copy --install-dir <folder>` → it builds, passes its start and waits; quitting swaps it in, and the Sessions are all there.
- **J-136** · T · **The login shell is slow, or `claude` is new.** After 5 seconds without its `PATH`, the Turn starts on the Host's own with the usual folders added; a `claude` installed meanwhile is found by one fresh look, without a restart. Needs a login shell that hangs: `modules/harness-claude-code/src/login-shell.test.ts`.

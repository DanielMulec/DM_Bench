# DM Bench

One graphical interface for the coding agents a person already has installed, so the terminal never has to be seen.

## Language

**Harness**:
A coding agent program that DM Bench drives, such as Claude Code, Codex, Antigravity, Pi or GitHub Copilot.
_Avoid_: Coding agent CLI, coding agent, backend, provider

**Model**:
The LLM a **Harness** runs.
_Avoid_: LLM, model provider

**Session**:
One conversation inside a **Project**. It stays the same **Session** when its **Harness** or **Model** is switched.
_Avoid_: Chat session, chat thread, thread

**Session Record**:
What DM Bench keeps of a **Session** on the **Host**: its **Session Items** in the order they happened, and the source of everything DM Bench shows of the **Session**. It is separate from any **Harness Conversation**.
_Avoid_: Transcript, history, log

**Project**:
A folder on disk together with its **Sessions**.
_Avoid_: Repo, workspace, folder

**Working Folder**:
The folder a **Session**'s **Harness** works in. It is the **Project**'s folder unless the Session has a folder of its own, such as a Git worktree.
_Avoid_: Workspace, working directory, cwd

**Project Trust**:
DM Bench's setting that lets a **Project**'s **Harness** run what the folder brings along, such as hooks and MCP servers, without asking. It is separate from **Pairing**, which admits a device.
_Avoid_: Workspace trust, folder trust, trusted folder

### Modules and Plugins

**Core**:
The part of DM Bench that every **Module** stands on: **Projects**, **Sessions** and their **Session Records**, the **Harness Contract**, the connection to **Clients**, and the frame of the interface.
_Avoid_: Kernel, base, platform

**Module**:
A part that DM Bench ships itself on top of the **Core**, such as the session view, a Kanban board or a **Harness Adapter**. A Module may use another Module — except a **Harness Adapter**, which uses no Module and is used by none — and one that fails or is switched off leaves the rest of DM Bench working.
_Avoid_: Feature, component, extension

**Plugin**:
A part that a user adds to a running DM Bench and that DM Bench did not ship. A Plugin adds to DM Bench itself, where an MCP server or a skill adds to a **Harness**.
_Avoid_: Extension, add-on, module

**Slot**:
A named place in the **Core** that a **Module** or a **Plugin** fills, such as the view in the main area of the interface.
_Avoid_: Contribution point, extension point, hook

### Host and Clients

**Host**:
The DM Bench program that runs the **Harnesses** and keeps the **Session Records**. The computer it runs on is its own machine, separate from every device a **Client** runs on.
_Avoid_: Server, desktop

**Data Folder**:
The folder on the **Host**'s machine in which the **Host** keeps DM Bench's records. It is separate from every **Project**'s folder.
_Avoid_: User data, state directory, home

**Client**:
Anything that shows DM Bench and controls a **Host**: the **Window** or a **Remote**.
_Avoid_: Frontend, view

**Window**:
The **Client** on the **Host**'s machine.
_Avoid_: Desktop app, local client

**Shell**:
The program on the **Host**'s machine that opens the **Window** and starts and stops the **Host**.
_Avoid_: App, desktop app, wrapper

**Remote**:
A **Client** on a device other than the **Host**'s machine, such as a phone or a browser on another computer.
_Avoid_: Mobile app

**Phone App**:
The **Remote** installed on a phone, with an interface of its own.
_Avoid_: Mobile app, mobile client

**Pairing**:
Giving the **Client** on one device access to a **Host**. The word sign-in is kept for a user signing in to a **Harness**.
_Avoid_: Sign-in, login

**Pairing Link**:
The one-time link that starts a **Pairing**.
_Avoid_: Invite link

**Client Request**:
Something a **Client** asks the **Host** to change, such as sending a message, answering a **Harness Request** or stopping a **Turn**.
_Avoid_: Command, operation, mutation

**Receipt**:
What the **Host** keeps of a **Client Request** it has accepted or refused, so that the same **Client Request** arriving a second time is not carried out again.
_Avoid_: Acknowledgement, command receipt

**Owed Work**:
What the **Host** still has to do because of a change it saved, such as handing a message to a **Harness**.
_Avoid_: Effect, outbox, job, task

**List of Changes**:
What the **Host** keeps beside a **Session Record** so that it can tell a **Client** what changed in that **Session** since the **Client** last held it. It is no part of the **Session Record**.
_Avoid_: Event log, journal, change log

**Session Position**:
The place in a **Session**'s **List of Changes** up to which a **Client** holds that **Session**. The **Host** hands it out, and the **Client** returns it to get what changed since.
_Avoid_: Cursor, sequence number, offset

### Driving a Harness

**Harness Contract**:
The one set of operations and **Session Items** that every **Harness Adapter** offers to the rest of DM Bench, whichever **Harness** it drives.
_Avoid_: Provider interface, protocol

**Harness Adapter**:
The part of DM Bench that drives one **Harness** and translates between that Harness's own protocol and the **Harness Contract**.
_Avoid_: Driver, provider

**Harness Conversation**:
The conversation as a **Harness** keeps it in its own storage, as that Harness's working memory. A **Session** refers to every one it has used.
_Avoid_: Thread, harness session

**Handoff**:
The account of a **Session** so far that DM Bench writes from the **Session Record** and gives to a newly started **Harness Conversation**.
_Avoid_: Summary, translation, transfer

**Catch-Up**:
Bringing a **Session Record** up to date from what its **Harness Conversation** holds.
_Avoid_: Sync, reconcile, import

**Compaction**:
The shortening of a **Harness Conversation** that the **Harness** does itself when its context fills.
_Avoid_: Summarization, context reset

**Turn**:
One stretch of work by a **Harness**, from when it starts working until it stops. A Turn can start without a message from the user.
_Avoid_: Run, response, exchange

**Rewind**:
A user action that marks the **Session Items** after a chosen point as rewound, keeping them in the **Session Record**.
_Avoid_: Rollback, undo

**Continuation**:
A **Turn** that DM Bench starts with a message of its own, so that a **Harness** goes on with the Turn that a stop or a crash of the **Host** cut.
_Avoid_: Resume, retry, auto-continue

**Wake Turn**:
A **Turn** that a **Harness** starts by itself, with no message of the user's, because a **Background Task** ended or reported. A message the user sends into it makes it his.
_Avoid_: Self-started turn, background turn, wake-up

**Snapshot**:
A capture of a **Session**'s **Working Folder** at one moment, before or after a **Turn**.
_Avoid_: Checkpoint

**Session Item**:
One thing that happened in a **Session** and is kept in its **Session Record**, such as a message, a tool call or a file change. It can stay in the record without being shown.
_Avoid_: Event, row, entry

**Background Task**:
Work a **Harness** started that goes on beside its **Turn** and can outlive it, such as a command, a subagent, a workflow run or a watch. It is a **Session Item** of the **Turn** that started it.
_Avoid_: Background job, async task, background process

**Harness Request**:
A **Session Item** that a **Harness** waits on until it is answered: a permission, a question or a plan approval.
_Avoid_: Prompt, approval

**Queued Message**:
A message the **Host** has accepted for a **Session** and that waits until the **Harness** can take it. It is not a **Session Item** while it waits.
_Avoid_: Queued turn, queue card, follow-up

**Capability**:
Something a **Harness** can do, as declared by its **Harness Adapter**, such as taking images or forking a **Harness Conversation**.
_Avoid_: Feature flag

**Harness Option**:
A setting of a **Harness** that its **Harness Adapter** declares together with its possible values, such as the **Model** or the thinking level.
_Avoid_: Setting, config

**Permission Mode**:
One of DM Bench's own settings for how much a **Harness** may do without asking the user. Each **Harness Adapter** turns it into its harness's own mode.
_Avoid_: Runtime mode, approval mode

**Slash Command**:
A command of a **Harness** that the user starts by name from the message box.
_Avoid_: Command

### Copies of DM Bench

**Installed Copy**:
The built DM Bench in the Applications folder that a person works in.
_Avoid_: Live install, release, production

**Development Copy**:
A DM Bench started from a checkout to try changes, with its own data.
_Avoid_: Dev build, dev instance

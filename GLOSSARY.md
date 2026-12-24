# DM Bench

One graphical interface for the coding agents a person already has installed, so the terminal never has to be seen.

## Language

**Harness**:
A coding agent program that DM Bench drives, such as Claude Code, Codex, Antigravity, Pi or GitHub Copilot.
_Avoid_: Coding agent CLI, coding agent, backend, provider

**Model**:
The LLM a **Harness** runs.

**Session**:
One conversation inside a **Project**. It stays the same **Session** when its **Harness** or **Model** is switched.
_Avoid_: Chat session, chat thread, thread

**Session Record**:
What DM Bench itself keeps of a **Session** on the **Host**: its **Session Items** in the order they happened, and the source of everything DM Bench shows of it. It is separate from any **Harness Conversation**.
_Avoid_: Transcript, history, log

**Project**:
A folder on disk together with its **Sessions**.

**Host**:
The machine the **Harnesses** run on.
_Avoid_: Server, desktop

**Remote**:
A device that views and controls a **Host**, such as a phone or a browser on another machine.
_Avoid_: Client, mobile app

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

**Turn**:
One stretch of work by a **Harness**, from when it starts working until it stops. A Turn can start without a message from the user.

**Session Item**:
One thing shown in a **Session**, such as a message, a tool call or a file change.
_Avoid_: Event, row, entry

**Harness Request**:
A **Session Item** that a **Harness** waits on until it is answered: a permission, a question or a plan approval.
_Avoid_: Prompt, approval

**Capability**:
Something a **Harness** can do, as declared by its **Harness Adapter**, such as taking images or forking a **Harness Conversation**.
_Avoid_: Feature flag

**Harness Option**:
A setting of a **Harness** that its **Harness Adapter** declares together with its possible values, such as the **Model** or the permission mode.
_Avoid_: Setting, config

**Slash Command**:
A command of a **Harness** that the user starts by name from the message box.
_Avoid_: Command

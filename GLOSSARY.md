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

**Project**:
A folder on disk together with its **Sessions**.

**Host**:
The machine the **Harnesses** run on.
_Avoid_: Server, desktop

**Remote**:
A device that views and controls a **Host**, such as a phone or a browser on another machine.
_Avoid_: Client, mobile app

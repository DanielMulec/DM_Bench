# The two rounds as put to Daniel on 26 December 2026, and his answers

The questions of `rounds-v2.md` in the shortened form that reached Daniel. Introduced with: everything about the two apps is read in their code, not run; "yes" accepts the proposal; nothing here is built in vertical slice 1, except the one spec rule in Q2 and the wording in Q3.

His answer to round 1, in one message: "Q1 agree / Q2 agree / Q3 agree / Q4 agree / Q5 agree / Q6 Agree / Q7 Agree / Q8 Agree / Q9 Agree / Q10 Agree / Q11 Agree / Q12 agree".

His answer to round 2, in one message: "Q13 agree / Q14 agree".

# Round 1

## Q1 - Where usage figures come from

Today's record says usage screens are built only from what DM Bench saved itself.

- T3 Code: reads each harness's own history files on the server, only for harnesses the user allowed. It keeps what it read for 92 days, so Claude Code's 30-day cleanup does not remove it. It shows tokens per harness, per model and over time, with nothing per thread or project.
- Orca: also reads the harnesses' own history files, once the user turned tracking on. It shows totals per day, per model, per project and for recent sessions.
- Both count use in a terminal too, and neither tells it apart from use through the app.

Proposal: As both: the usage screens read each Harness's own history files on the Host, and DM Bench keeps what it has read, as T3 Code does. "Only from what DM Bench saved" is dropped. The screens are designed with telemetry.

Yours to weigh: this leans on each harness's own file format, which can change between versions. Your vision's "active by default" stays, where both apps start with it off.

## Q2 - What of the Harness Contract is declared as data

Today's record says every operation and every Session Item is declared as data that could be sent to another process, so that a Harness Adapter could one day run outside the Host.

- T3 Code: what a harness reports is declared as data, and the server calls its adapters as ordinary code. Where work really crosses to another process, it has a narrower message protocol for that one case. A harness the user adds comes by configuration, as an ACP agent.
- Orca: the same split, with a narrower protocol of its own for the program that keeps an agent running across a restart. Harnesses from a plugin are planned as data and refused today.

Proposal: As both: what a Harness reports is declared as data, and the Harness Adapter's operations are ordinary code inside the Host. A Harness Adapter that one day runs outside the Host gets a message protocol written for it then. The vertical slice 1 rule "every operation and every Session Item is declared with Effect's Schema" becomes "every Session Item and everything a Harness Adapter declares".

## Q3 - What a Harness Adapter is handed

Today's record says it learns only which folder to work in, never which Project.

- T3 Code: the server works out the folder and hands it to the adapter together with the thread, project included. Its Codex adapter uses the project to remember "Always allow in this project".
- Orca: shared code works out the folder; an agent's own part "never sets" it. That part also gets the session's record and uses the workspace to choose the chat's tools.

Proposal: What both share: the Host works out the Session's Working Folder and hands it to the Harness Adapter, which never works it out itself. The Harness Adapter may also be told which Session and Project it works for.

## Q4 - How the answer of a Session that another Session started arrives

Today's record says always as a new Turn, never inside a tool call that waits. No reason is recorded.

- T3 Code: by default the asking agent does not wait, and the answer is delivered to its thread afterwards. It can instead wait inside the call, 45 seconds at most, and a wait that runs out does not stop the child.
- Orca: by default the asking agent ends its turn and Orca queues the report as a turn. It can instead wait with a time limit: two minutes unless set, up to 30 minutes for the answer to a question.

Proposal: What both share: by default the asking agent does not wait and the answer is handed to its Session afterwards. It may instead choose to wait for a limited time, and a wait that runs out does not stop the child. "Never" is dropped.

## Q5 - A Plugin's interface in the Phone App

Today's record says the Phone App shows a Plugin's screen too, as a web page inside the app.

- T3 Code: has no plugins. Its phone app does show interfaces from outside in a web view: MCP Apps from a tool server and pages an agent made.
- Orca: shows plugin panels in its desktop window only, not on the phone and not in its browser client.

Proposal: As Orca: a Plugin's interface is not shown in the Phone App. Whether it ever is shown there is decided with the Plugin contract, which is outside this map. "Keep" keeps the web view on the phone.

## Q6 - Whether a Module adds kinds of Session Item of its own

Today's record says generative UI, and a view such as the Kanban board shown inside a Session, come from a Module that adds Session Items of its own kind, with a Slot for who draws them.

- T3 Code: one fixed list of kinds, and no part adds one. An interactive display from outside is attached to a tool call and drawn in a sandboxed frame. No board inside a chat.
- Orca: the same, with a display riding on a tool call or on a marker line in the reply. Its Kanban board is a drawer in the sidebar.

Proposal: What both share: the kinds of Session Item stay one list in the Core, and no Module adds a kind. Generative UI and a Module's view inside a Session ride on a tool call. The Slot for who draws such a display stays, because it follows from the Module rules you kept.

Two consequences:

- A view you open inside a Session yourself, without a Harness calling a tool, is in neither app and is designed with that feature.
- What you kept yesterday about a switched-off Module then reads: its displays show as the plain tool call.

"Keep" keeps Modules adding kinds of their own.

## Q7 - How a skill added once reaches the Harnesses

Today's record says it is handed to each Harness when a Harness Conversation starts, without writing into the harnesses' own skill folders.

- T3 Code: cannot add a skill for all agents. It hides skills for three agents by telling each one when a chat starts, and it can load a Claude plugin folder at the start.
- Orca: does both. Its Skills page installs a skill into folders it shows first and records what it wrote. It also hands skills to a chat when it starts: its own, and those linked to a bot.

Proposal: Keep: handed over at the start, which both apps do for skills they bring to a chat themselves. Orca's installer puts a skill into the harnesses themselves; that belongs to managing a Harness's own setup (Q9). "As Orca" switches to installing into the folders.

## Q8 - Hooks added once for every Harness

Today's record says a hook is added once and handed to each Harness at the start, on your vision's "only once through our app".

- T3 Code: has no place for a user to add hooks. It passes hooks of its own to Claude Code when a chat starts.
- Orca: has no way to add a harness's hook once. It installs its own status hooks into the harnesses' files and passes one of its own to some Claude chats.

Proposal: Keep. The vision asks for hooks added once and neither app has that.

## Q9 - Who reads and writes a Harness's own settings

You kept the editors yesterday. Asked here is the route: the Harness Adapter is the part that reads and writes its Harness's files.

- T3 Code: has no general editor. It lists the MCP servers in the agents' own files, copies one or switches one off inside T3 Code, and "never changes those files".
- Orca: has no general editor either. It handles single parts: it moves an MCP server out of an agent's settings with a backup, and opens a settings file for editing.

Proposal: Keep. The vision asks for something neither app has. The route follows from the rule you kept that no code outside a Harness Adapter checks which harness is running.

## Q10 - A mail bridge as a Plugin

Today's record says email reaches a Session through a Plugin, on your vision's "One such plugin I imagine: A mail bridge".

- T3 Code: has no route from email into a chat and no plugins. An approved outside program can start and message threads, and webhooks start workflows.
- Orca: has built-in connectors such as Telegram and Slack. New Google mail can start an automation, but it is "Not a place to ask". A plugin cannot send into a chat.

Proposal: Keep. The vision names it as a Plugin, and neither app has a route from email into a chat.

## Q11 - A today view as a Module

Today's record says a view of its own with the date, recent Projects, where you left off, what needs you and what is running.

- T3 Code: has no today page. It has "Needs you" and "Working" labels in the sidebar and a switcher for recent threads.
- Orca: has no today view. Its desktop has an Agents feed, on by default, with finished work, blocking questions and running agents, and its phone's home has "Needs you" and "Working".

Proposal: Keep. The vision asks for the whole view and neither app has it.

## Q12 - A real code editor on the phone

Today's record says Monaco or CodeMirror 6 in a web view, chosen after a probe on the Pixel 6, with a plain editor as the fallback.

- T3 Code: its phone apps show code and do not edit it. Its web app edits code with an editor of another make.
- Orca: its phone edits code in a plain text field. Monaco is in its desktop window.

Proposal: Keep. The vision asks for it and neither phone app has it.

# Round 2

Introduced with: since Q1 is "as both", here are the two questions that depended on it.

## Q13 - Whether a Turn's usage is saved per Model

Today's record says a Turn keeps one set of token figures for each Model that worked in it, never added together, on your vision's "Tokens per LLM … And all of that mixed and matched".

- T3 Code: saves on the turn the main agent's totals, the names of its models, and one figure for all other work such as subagents and compaction. Figures per model come from the harness's history files.
- Orca: saves on the turn only how full the context is. Figures per model come from the harness's history files; for Codex it keeps there how much each model used inside one session.

Proposal: As both: figures per Model come from the Harness's own history files, which Q1 now reads. A Turn saves totals as T3 Code does: the main agent's tokens, the names of its Models, and one figure for other work.

Given up: DM Bench's own record cannot say by itself how much each Model used in a Turn. "Tokens per LLM" for a Session then rests on reading the Harness's history. That the history can be matched to a Session through the Harness Conversation each Turn records is my inference, not something either app shows for a session that switches harness.

"Keep" keeps the figures per Model on the Turn as well.

## Q14 - The check in vertical slice 1

Today's record says one check, inside a test that exists anyway, that usage is saved per Model.

- T3 Code: checks the shape it saves, inside a scenario it tests anyway.
- Orca: checks the context reading it saves on a turn.

Proposal: What both share: one check, inside a test that exists anyway, of whatever shape Q13 decides.

# After the record was written

Asked on 26 December 2026, after the resolution was posted and the record had been checked against the skills:

1. Do the fourteen points in the resolution say what you meant? Daniel: "Yes".
2. ADR 0026 (usage is read from the Harness Conversations a Harness keeps) is yours to accept; say no and it is removed. Daniel: "Agree".
3. ADR 0004 stays and is not replaced, against the reviewer of the record, because its decision has not changed. Daniel: "Agree".

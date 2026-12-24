# Claude Code Workflows: what they are, and whether DM Bench's building process needs them

Research date: 2026-12-24. Installed Claude Code: 2.1.358. Installed pi-subagents (the Pi extension we use to launch subagents): 0.91.0. This is about how we build DM Bench, not about the product.

## Short answer

"Workflows" is a real, named Claude Code feature (the documentation calls it "dynamic workflows").
Claude writes a small JavaScript program that launches many Claude subagents, and Claude Code runs it in the background.
The subagents can check each other's work, and only the final result comes back into your conversation.
Pi already has almost the same mechanism (`subagent_workflow` in pi-subagents, also called workflows), and Pi can mix model providers and let subagents ask questions.
**Do not build our process around Claude Code Workflows now.** They are worth trying, on demand, for a large one-off audit or research sweep.
On a tiny test task, a Workflow found the same two bugs as one plain turn and cost about 6.6 times as much (Claude Code's own price estimate).

Labels used below: **documented** means a source states it (keys like [W] are listed at the end), **probed** means I ran it here, and **inferred** means it is my own conclusion.

---

## 1. What "Claude Code Workflows" refers to

It is one feature inside Claude Code, Anthropic's coding agent program. The official name is **dynamic workflows** [W]. You meet it under three names:

- the `Workflow` **tool**, which is what Claude calls to start one [T];
- the `/workflows` **command**, which shows running and finished runs [W];
- the "Dynamic workflows" **setting** in `/config` [W].

A *tool* is an action the model can take, such as reading a file. A *model* is the AI itself (Haiku, Sonnet, Opus, Fable). A *subagent* is a second model conversation that the first one starts for a side task. It has its own *context window*, which is the limited working memory of one conversation.

Anthropic's definition is: "A dynamic workflow is a JavaScript script that orchestrates many subagents at once. Claude writes the script for the task you describe, and a runtime executes it in the background while your session stays responsive." [W]

It arrived in version 2.1.154 on May 28, 2026 as a research preview and is now generally available [CL, L, CH]. The installed 2.1.358 has it: my probe's tool list contained `Workflow`, and the program ships a `/workflow-authoring` reference that teaches Claude how to write the scripts (**probed**).

---

## 2. How it works

### What you write

Usually nothing but a sentence. You either:

1. ask in your own words ("use a workflow to …"), or
2. put the keyword `ultracode` in a prompt you type, or
3. switch on **ultracode** for the session (`/effort ultracode`), after which Claude plans a workflow for *every* substantial task without being asked [W, M], or
4. run a saved or built-in one by name, such as `/deep-research <question>` [W].

You do not write the script. Claude writes it. You can read and edit it.

### What Claude Code then does on its own

This is the sequence my probe showed (**probed**, Haiku as the main model):

1. Claude loaded the built-in `/workflow-authoring` reference.
2. It looked for the files first (a file search for `src/**/*.js`). The reference tells it to do this: scout first, then write the script around the list of work.
3. It called the `Workflow` tool with a script it had just written.
4. The tool returned at once with a run ID, and the run continued in the background.
5. When the run finished, Claude Code sent the result back into the conversation, and Claude wrote the answer.

In an interactive session you are first asked to approve the run, with options to view the raw script or cancel. Whether you are asked every time depends on the permission mode: in auto mode only the first time, in bypass mode never [W].

### The script, and how steps are chained

The script is plain JavaScript (the programming language of web pages). It has a few special functions [W, REF]:

| Function | What it does |
| --- | --- |
| `agent(prompt, options)` | Starts one subagent and returns its answer. |
| `parallel([...])` | Starts several at once and waits for all of them. |
| `pipeline(items, stage1, stage2, …)` | Sends each item through the stages one after another. Items do not wait for each other. |
| `phase(title)`, `log(text)` | Group and narrate the progress display. |
| `args` | Input you pass to a saved workflow. |
| `budget` | A hard ceiling on tokens when you name one, for example "+500k". |
| `workflow(name)` | Runs another workflow as one step, one level deep only. |

Chaining is ordinary programming: the answer of one `agent()` call is a value, and the next call puts that value into its prompt. An agent can be required to answer in a fixed shape (a *JSON schema*, a description of which fields the answer must have). Then the script can loop, filter and count the answers without any model reading them.

Per agent, the script can choose the model, the effort level (how hard the model thinks), a custom agent type, and whether the agent gets its own **worktree** (a separate copy of the Git repository, so that parallel writers do not overwrite each other) [REF].

The script itself cannot read files, run commands or load libraries. Only its agents can [W].

### How parallel work and review happen

Parallel work is `parallel()` and `pipeline()`. Review is not a separate mechanism: it is more agents. A typical script has one agent find problems and another try to disprove each finding, and drops what does not survive. The installed reference describes this and several other patterns to Claude: adversarial verification, a panel of judges over several attempts, and searching until two rounds find nothing new [REF]. Anthropic's post names the same family of patterns [B].

### A small real example (probed)

I made a scratch repository with three four-to-six-line files: two with a planted bug, one correct. The prompt was:

> Use a workflow to review the .js files in src/ for correctness bugs: one reviewer agent per file, then one skeptic agent per reported bug that tries to refute it. Give every agent model 'haiku'. Return only the bugs that survive.

The core of the script Claude wrote (prompts and schemas shortened):

```javascript
export const meta = {
  name: 'review-src-js-correctness',
  description: 'Review src/*.js for correctness bugs …',
  phases: [{ title: 'Review' }, { title: 'Refute' }],
}

const ROOT = '/private/tmp/…/probe-repo'
const FILES = ['src/average.js', 'src/paginate.js', 'src/is-adult.js']
const FINDINGS = { /* a list of bugs: line, summary, failure_scenario */ }
const VERDICT  = { /* refuted: true or false, reason */ }

phase('Review')
const results = await pipeline(
  FILES,
  file => agent(`Read the file ${ROOT}/${file} … Review it ONLY for correctness bugs …`,
    { label: `review:${file}`, phase: 'Review', model: 'haiku', schema: FINDINGS }),
  (review, file) => {
    const bugs = (review && review.bugs) || []
    if (!bugs.length) return { file, survivors: [] }
    return parallel(bugs.map(bug => () =>
      agent(`Your job is to REFUTE a reported bug in ${ROOT}/${file}. … If you are uncertain, set refuted=true. …`,
        { label: `refute:${file}:${bug.line}`, phase: 'Refute', model: 'haiku', schema: VERDICT })
        .then(v => (v && !v.refuted ? bug : null), () => null)
    )).then(verdicts => ({ file, survivors: verdicts.filter(Boolean) }))
  }
)
return results.filter(Boolean).flatMap(r => (r.survivors || []).map(b => ({ file: r.file, ...b })))
```

Result: five agents ran (three reviewers, two skeptics), both planted bugs survived, and the correct file produced none. The workflow itself ran for 9 seconds.

### Where the state lives

All of it is in files under `~/.claude/projects/<folder>/<session>/` (**probed**):

| File | Content |
| --- | --- |
| `workflows/scripts/<name>-<run>.js` | The script of that run. |
| `workflows/<run>.json` | The run record: status, agents, tokens, duration, result. |
| `subagents/workflows/<run>/journal.jsonl` | One line when each agent starts and one with its answer. |
| `subagents/workflows/<run>/agent-<id>.jsonl` | Each agent's full conversation. |

While running, intermediate answers live in the script's variables, not in your conversation [W]. That is the main practical difference from ordinary subagents, whose reports all land in the main context window.

**Resume (probed).** I edited one word in the skeptic prompt and asked for the same run to be resumed. The three reviewer answers came from the journal, only the two skeptics ran again, and the run used 25,774 tokens instead of 64,210. The rule is: everything up to the first changed or failed `agent()` call is replayed [REF, W]. Resume works only within the same session, which includes that session reopened with `claude --resume`; a new session starts over [W, T]. That is also why the script may not read the clock or use random numbers: a replay must make the same calls [W].

### Saving a workflow

Press `s` in `/workflows` to save a run's script into `.claude/workflows/` (shared through the repository) or `~/.claude/workflows/` (only you). It then runs as `/<name>` [W]. I copied the probe's script into the project folder and `claude -p "/review-src"` ran it (**probed**).

**A catch (probed):** the script Claude wrote for one run had the absolute folder path and the file list typed into it. Saved as it is, it would review exactly those three files forever, and in our public repository it would publish a local path. A reusable workflow has to be rewritten to take its input through `args`.

### What it costs

A *token* is the unit of text that models read and write; subscriptions have 5-hour and weekly limits counted from it. Workflow runs count against those limits like anything else [W].

My comparison (**probed**, everything on Haiku, one run each, so treat it as an illustration and not a benchmark):

| | Workflow | One plain turn |
| --- | --- | --- |
| Bugs found | the same 2 | the same 2 |
| Time from prompt to final answer | about 23 s | about 5 s |
| Output tokens, all models | 5,492 | 692 |
| Claude Code's cost estimate at API list price | $0.0139 | $0.0021 |

The run record reported 64,157 tokens for the five agents, about 13,000 per agent, although the files are a few lines long. Almost all of it is the standing instructions and tool descriptions that every agent receives (**inferred** from the file sizes). I ran the probe with all customizations switched off (`--safe-mode`), so with Daniel's skills and settings the overhead per agent is likely higher (**inferred**, not measured).

Users report large runs: "Like 90 agents ran to do a code review of a fairly small package I have" [HN2], and 62 Opus agents using up the 5-hour limit of a 5x Max plan in 18 minutes [HN3]. Both are single anecdotes from the first days of the feature.

Controls [W]:

- A **size guideline** in `/config` (`small` under 5 agents, `medium` under 10, `large` under 50). It is advice to Claude, not a cap. The default is `medium`, or `small` on a Pro plan.
- A `Large workflow` warning above 25 agents or 1.5 million projected tokens. It does not stop anything, and it is not shown with ultracode on.
- A cheaper model per stage, or `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` for all workflow agents [CL].

### Limits

- **No question to you during a run.** Only permission prompts and a usage-limit wait pause it. If you want to sign off between stages, you need one workflow per stage [W].
- At most 16 agents at once by default, fewer on machines with fewer processor cores [W]. On Daniel's MacBook Air (10 cores) the installed reference says 8 [REF]. At most 1,000 agents per run and 4,096 items per list [W, REF].
- Agents are Claude models, the ones your Claude Code sign-in or provider offers [W, SA].
- On a usage limit, an interactive subscription session waits for the reset and continues. Non-interactive runs (`claude -p`, which answers one prompt and exits) and background sessions do not wait: the affected agents fail [W].
- A `claude -p` run stops background workflows 10 minutes after Claude's last turn unless you raise `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` [H]. The `ultracode` keyword is ignored with `-p`; asking in your own words works [W, probed].
- An agent that stalls is restarted up to five times. Files it already changed stay changed [W].
- On the Pro plan the feature has to be turned on in `/config` [W].

---

## 3. Why people call it magical, and what is the feature and what is the Model

I searched Anthropic's posts and the comment index of Hacker News, a large programmer forum. I did not find a notable source that uses the word "magical" for Workflows, and I did not search YouTube or X. The enthusiasm I did find has these grounds:

- **The headline example.** Anthropic reports that the Bun project was ported from the Zig language to Rust with workflows: roughly 750,000 lines, eleven days from first commit to merge, 99.8% of the existing tests passing, and not yet in production at the time [L]. Commenters noted that an existing large test suite gave the agents an exact target, which most software does not have, and doubted the result's maintainability [HN1].
- **You write one sentence and a whole team appears.** "Work you'd normally plan in quarters now finishes in days" is Anthropic's marketing line [L]. A Claude Code team member called it "a game changer for engineering here at Anthropic" [HN1].
- **It counters three habits of a single long conversation** [B]: stopping early and declaring success ("agentic laziness"), preferring its own results when asked to judge them ("self-preferential bias"), and losing sight of the goal over many turns ("goal drift").
- **A user's view** is more sober and, I think, the most accurate: the main win is that the orchestrator's context stays clean, each worker starts fresh, and a scripted run is sure to end [HN4].

The same discussion threads contain many who see mainly a way to burn tokens [HN1].

### What is the feature, and what is the Model

| From the feature (the same whatever the model's quality) | From the Model (varies with its quality) |
| --- | --- |
| Loops, order and fan-out are fixed by code, so no step is forgotten once it is in the script. | Deciding how to split the task and whether the split is any good. |
| Every agent starts with a clean context. | Writing each agent's prompt. |
| Answers in a fixed shape, parallel running, journal and resume, progress view. | Finding the bug, judging a finding, writing the final report. |

One thing sits in between: the program ships written advice (the `/workflow-authoring` reference and the tool description) that teaches the model the quality patterns [REF]. That is part of the feature, but it is prompting, and it works as far as the model follows it. In my probe even Haiku wrote a sensible two-stage script. Anthropic itself ties the feature to model quality: with Claude Opus 4.8, Claude became "intelligent enough to write a custom harness tailor-made for your use case" [B]. A *harness* here is the program around the model that decides what happens next.

A verifier is also no guarantee. It is the same kind of model reading the same code, so some mistakes will be shared (**inferred**). In my probe one reviewer's explanation contained a garbled detail; the skeptic noticed it, said so, and still confirmed the bug, correctly. That is one easy case and says little about hard ones.

---

## 4. Comparison with what we already have in Pi

*Pi* is the coding agent we work in today. Sources for the Pi column are the pi-subagents documentation [PS] and our skills (instruction files the agent follows).

| Capability | Claude Code Workflows | Pi (pi-subagents and our skills) | Verdict |
| --- | --- | --- | --- |
| The model writes a JavaScript script that launches subagents | `Workflow` tool [W] | `subagent_workflow` tool | Same |
| Parallel work and chaining | `parallel`, `pipeline` | `runs.all`, `runs.lanes`, ordinary `await` | Same |
| Answers in a fixed shape | `schema` | `outputSchema` | Same |
| Separate worktree per writing agent | `isolation: 'worktree'`, removed if unchanged [REF] | `worktree: true`, keeps a patch and a handoff record | Same, different bookkeeping |
| Models per agent | Claude only | Any configured provider; our code review runs on GPT | **Claude Code lacks it** |
| Ask a human or the main agent during a run | Not possible [W] | `contact_supervisor`, and the script can redirect a running child with `runs.steer` | **Claude Code lacks it** |
| Run a check command as a gate without an agent | Script has no shell [W] | Typed gates run a command after a child | **Claude Code lacks it** |
| Adversarial verification and similar patterns | Taught to the model by the shipped reference | Possible in a script; `/parallel-review` and `/review-loop` exist; our `code-review` skill has two parallel reviewers and no refutation step | Different: ours is not built in |
| Automatic orchestration of every substantial task | ultracode [M] | None found; the main agent decides | **Pi lacks it** |
| Built-in research workflow | `/deep-research`: five search angles, fetches top sources, three votes per claim [BIN] | `researcher` agent and `research` skill, without a voting stage | Different |
| Save and reuse | `.claude/workflows/`, runs as `/<name>` [W] | Script file passed by path, or prompt templates; no registry of your own named workflows | Different; Claude's is neater |
| Resume | Replays unchanged calls, also after you stop a run or edit its script; same session [W] | Reuses finished children after an interruption (reload, crash, restart), not after a user stop or a completed run | Claude Code's is broader |
| Usage limit hit | Waits for the reset (interactive only) [W] | A rate-limit error is returned; I found no waiting behaviour | **Pi lacks it** |
| Cost ceiling | Hard token `budget` [REF] | `usageBudget`, which refuses further launches | Same |
| Watching a run | `/workflows` view with phases [W] | Widget and fleet view | Same purpose |
| Scale | 16 at once (8 here), 1,000 per run | 20 at once, 64 launches per run by default, both configurable | Claude Code larger by default |

---

## 5. Assessment

### Where Claude Code Workflows would make our process better

1. **Large, repetitive, checkable work once there is code**: a security or consistency audit over the whole codebase, or a migration across many files. This is what Anthropic recommends it for [W, B]. Pi can express the same scripts, so the gain is convenience (patterns Claude already knows, `/deep-research`, waiting at usage limits), not a new ability.
2. **A wide research question** where claims need cross-checking, through `/deep-research`. I did not run it, so I cannot say it beats our `research` skill.
3. **Firsthand knowledge for the product.** VISION.md wants DM Bench to offer Claude Code's ultracode. Using it ourselves shows what the app would have to display. This is a side benefit, not a process reason.

### Where they would add nothing

- **Planning with Daniel** (`wayfinder`, `to-spec`, `to-tickets`): these are conversations, and a workflow cannot ask anything while it runs.
- **`implement-spec`**: it already is an orchestration loop (one implementer per ticket in a worktree, merge, review). Its implementers may need decisions, which Workflow agents cannot request.
- **`code-review`**: our rule runs it on `openai/gpt-6.2-sol`, which Workflow agents cannot use directly. Moving it would give up a reviewer from a second model family.
- **Ordinary tickets**: as the probe illustrates, more agents on a small task mostly means more cost. Anthropic says the same: "most traditional coding tasks do not need a panel of 5 reviewers" [B].

We can also take the good ideas without the feature: a refutation stage, or "search until two rounds find nothing new", can be written into our own Pi workflows or skills. Whether to do so is a separate decision.

### What adopting would take

**A. Use it directly in Claude Code (smallest step).** Open Claude Code in a worktree, in a Herdr pane Daniel can see (Herdr is the terminal program that shows our agents side by side), and say "use a workflow to …". Nothing to install. Our skills are already linked into `~/.claude/skills`, and the repository's `CLAUDE.md` matches `AGENTS.md`. Two frictions: that file names Pi model identifiers including GPT, which Claude Code subagents cannot run (**inferred**), and skills marked "only the user may invoke" (such as `implement-spec`) cannot be loaded by an agent on its own.

**B. Run it as a child from Pi.** The ready-made pi-subagents agents `claude-code` and `claude-code-writer` **cannot** run workflows. I started Claude Code with their exact options (**probed**): the reader had no tools at all, and the writer had only Read, Write, Edit, Glob and Grep, with no `Workflow`. We would need our own launch command, for example `claude -p … --allowedTools "Workflow …"` (my probes worked that way) wrapped in a generic command agent in pi-subagents (documented as possible [PS]; I did not test that wrapper). Such a run has no approval prompt, needs the permission rule, needs the 10-minute cap raised for long work, does not wait out usage limits, and cannot ask us anything. The details of driving Claude Code from a program are the subject of the separate `research/claude-code-control` work.

**C. Move a kind of work into Claude Code.** For example, audits, with rewritten, parameterised scripts committed in `.claude/workflows/`. This only pays off once the same audit is repeated.

### My assessment and confidence

- **Do not adopt Workflows as part of the standard DM Bench building process now.** Confidence: **high**. There is no code yet, the current pipeline depends on questions and on a GPT reviewer, and Pi already has the mechanism.
- **Try option A once**, on the first broad audit after real code exists, with a `small` or `medium` size guideline and ordinary (not ultracode) effort, and compare it with a Pi workflow on the same question. Confidence that this is worth trying: **medium**. My probe was too small to show where verification starts to pay.
- **Do not leave ultracode on** as a default. It applies to every substantial task and draws down usage limits faster [W]. Confidence: **high**.

---

## What I could not verify

- The interactive experience (approval prompt, `/workflows` view, pause and stop keys, saving with `s`, the wait at a usage limit). All my runs were non-interactive, because an interactive session in a new folder asks to trust the folder and I did not answer that on Daniel's behalf. These points rest on [W].
- `/deep-research` in operation, and any run larger than five agents.
- Whether results on large real tasks are better than a Pi workflow with the same structure. I found no controlled comparison.
- How much of the per-agent overhead appears with Daniel's full setup, and how it translates into percent of the weekly limit.
- Running a workflow through a pi-subagents command agent.

## Sources and probes

Web pages, all fetched 2026-12-24:

- [W] <https://code.claude.com/docs/en/workflows.md>
- [M] <https://code.claude.com/docs/en/model-config.md>
- [H] <https://code.claude.com/docs/en/headless.md>
- [SA] <https://code.claude.com/docs/en/sub-agents.md>
- [T] <https://code.claude.com/docs/en/agent-sdk/typescript.md> (section "Workflow")
- [CL] <https://code.claude.com/docs/en/changelog.md>
- [L] <https://claude.com/resources/articles/introducing-dynamic-workflows-in-claude-code>
- [CH] <https://claude.com/changelog/claude-code-dynamic-workflows>
- [B] <https://claude.com/blog/a-harness-for-every-task-dynamic-workflows-in-claude-code> (June 2, 2026; redirects to claude.dev)
- [HN1] <https://news.ycombinator.com/item?id=48311705> (launch discussion; anecdote level)
- [HN2] <https://news.ycombinator.com/item?id=48313908>
- [HN3] <https://news.ycombinator.com/item?id=48336974>
- [HN4] <https://news.ycombinator.com/item?id=49071339>

Local sources:

- [REF] The text of the `/workflow-authoring` skill shipped in 2.1.358, read from the transcript of probe 6.
- [BIN] Text embedded in the installed program `~/.local/bin/claude` (the built-in `deep-research` script).
- [PS] `~/.pi/agent/npm/node_modules/pi-subagents/docs/` (`workflows.md`, `tool-reference.md`, `agents.md`, `configuration.md`, `models.md`, `observability.md`) and `src/runs/shared/claude-code-adapter.js`; skills under `~/.agents/skills/`.

Probes, run in a Herdr tab in the scratch folder `/tmp/dmbench-probes/claude-code-workflows/` with `claude -p` and Haiku:

1. The Workflow review of three files (`--safe-mode`, `--allowedTools "Workflow Read Glob Grep"`).
2. The same review as one plain turn, without a workflow.
3. The script saved as `.claude/workflows/review-src.js` and run as `/review-src`.
4. Resume of run 3 with one prompt edited.
5. Tool lists under the launch options of the `claude-code` and `claude-code-writer` agents.
6. Loading `/workflow-authoring`.

# Design: Clearun

Date: 2026-12-27 | Status: approved 2026-12-28 | Research: [report](../../research/agent-tracing-eval/report.md)

## 1. Intent

A personal, complete toolkit to trace, evaluate, secure and improve an AI agent. The owner will build their own agent later and use this tool on it. It must feel like a professional product, run fully on their own PC, and cost nothing to use.

**Success:** the owner connects their agent, sees every step of a run, finds what is wrong, changes something, and proves with numbers that the agent improved.

### Goals
- Cover tracing, evals, prompts, security, monitoring and fixing in one app.
- Work with an agent written in any language or framework.
- Work fully offline. No account, no paid API, no Docker.
- Clean, clear screens, even though ease of use for beginners is no longer the main aim.

### Non-goals
- Team accounts, roles, billing, cloud hosting, mobile app.
- An AI gateway, voice testing, or training models.
- Connecting to n8n (possible later through the same open interface).

### Anti-goals (this would be a failure even if it works)
- Relying on LangSmith, Langfuse, Opik, Promptfoo or similar to do the work.
- A long list of half-working features. Each stage must be usable before the next starts.
- Results that look certain when they are not.

## 2. Constraints

| Constraint | Meaning |
|---|---|
| Decided by the owner | Built from scratch; no dependence on other eval tools; skip anything paid |
| Languages (decided 2026-12-29) | English first, and Malay where possible, including mixed and informal Malay. This covers test examples, AI-judge instructions, attack tests and private-data rules. Text in other languages is stored and shown undamaged, but gets no special work. The screens are in English |
| Computer | Windows 11, 16 GB RAM, RTX 4050 with 6 GB memory |
| Already installed | Node.js 24, Python 3.12, Ollama with `qwen3.5:4b` and `nomic-embed-text` |

**My reading of "not dependent":** no other tracing or eval product inside. Ordinary building blocks are fine: Node.js, SQLite, React, Vite and TypeScript. All are free and open source.

## 3. Approaches

| | Trade-off | Result |
|---|---|---|
| A. Run Opik and Promptfoo | Least work, but not the owner's app and needs Docker | Rejected by owner |
| B. Own app with Promptfoo inside | Professional tests quickly, but depends on another product | Rejected by owner |
| **C. Build everything** | Most work, most control and learning. Attack tests start smaller than Promptfoo's | **Chosen by owner** |

## 4. How it works

```text
Your agent --(small kit, or OpenTelemetry)--> Clearun server --> SQLite file
                                                  |   ^
Browser screens <---------------------------------+   |
                                                  |   |
Test runner --> calls your agent --> collects run ----+
Local AI (Ollama, optional) <-- judge, explain, compare meaning
```

One program and one database file. Start it with one command and open it in the browser.

**My technical calls**
- **Server:** Node.js 24 with TypeScript, using Node's built-in web server and SQLite. No server packages to install. Tested on this PC: 100,000 steps saved in 0.8 seconds, and one run opened in under 1 millisecond.
- **Screens:** React with Vite. Own components and charts.
- **Kits for the agent:** two small libraries, JavaScript/TypeScript and Python, using only the standard library.
- **Open standard:** also accepts OpenTelemetry traces over HTTP, in JSON and protobuf, so agents built with common frameworks can connect. Python's exporter sends protobuf, so both are needed.

### Main parts

| Part | Job | Depends on |
|---|---|---|
| `ingest` | Receive runs, validate, mask private data, save | `store` |
| `store` | All reading and writing to SQLite, and database upgrades | none |
| `checks` | Judge one run; each check returns pass/fail/unsure, score and reason | `local-ai` for AI checks |
| `runner` | Send test examples to the agent, repeat, collect results | `store`, `checks` |
| `prompts` | Versions, labels, comparison | `store` |
| `security` | Attack library, guard rules | `runner`, `checks` |
| `insights` | Group failures, find causes, suggest fixes | `store`, `local-ai` |
| `local-ai` | One place that talks to Ollama, with a queue of one job at a time | none |
| `web` | Screens | server API only |

### Data

```text
Agent > Conversation > Run > Step (nested)
Run: input, output, status, time, tokens, cost, version, prompt version, source (live | test | attack)
Step: type (model | tool | search | agent | other), name, input, output, error, time, tokens
Check > Check version         Result (check, run or step, verdict, score, reason, judged by)
Test set > Example (input, expected, tags)
Experiment > Experiment item (example, repeat number, run, results)
Prompt > Prompt version (number, text, note)    Prompt has one live version and a history of what was live
Attack > Attack result        Problem (group of failures) > Suggested fix
Alert rule > Alert            Rating (thumbs, note, corrected answer)
```

## 5. Features

### Tracing
- Run list with search and filters: status, date, version, tag, speed, cost, failed check.
- Run view: step tree, timeline, and flow graph; readable or raw view; conversation view.
- Tokens, cost (from an editable price table; local models cost 0), speed, errors and retries.
- Compare two runs side by side. Turn any run into a test example with one click.
- Export and import as JSON.

### Evals
- **Rule checks (no AI):** exact match, contains, pattern, valid JSON and shape, tool used / not used / in order / with the right values, maximum steps, time or cost, no errors, repeated-loop detection, private data in output.
- **Meaning check:** the AI judge decides whether the answer means the same as the expected one. Word similarity with `nomic-embed-text` was tried first and dropped: it scored "90 days" and "30 days" as 0.99 alike.
- **AI judge:** task finished, sticks to the given facts, relevant, follows instructions, tone, and your own written rule, using the local model.
- **Your rating:** quick review queue with thumbs, note and corrected answer, using keyboard shortcuts.
- **Judge accuracy:** compares the AI judge with your ratings and shows the agreement percentage.
- **Experiments:** run a test set against a version, repeat each example (default 3 times, because agents vary), and compare before and after with improved, worse and unstable examples marked. "Better" or "worse" is only said when the difference is larger than chance (a sign test: for example 6 improved and none worse).
- Command-line run that fails with an error code, so a test set can block a bad change.

### Prompts
- Versions that never change once saved, with differences highlighted, notes, one live version, and one-click undo. Every newer version is a draft.
- Playground: variables, model settings, and side-by-side comparison using local models.
- The agent asks for the live prompt with `prompt(name, default, variables)`. The kit keeps the last copy, so the agent keeps answering if Clearun is off.
- Each run records the prompt versions it really used, such as `support@3`, so results can be compared by prompt.
- A test can use a draft while the live version stays as it is.

### Security
- **Attack tests:** 61 self-written attacks in 8 groups: direct prompt injection, hidden instructions in documents or tool results, system prompt leaks, private data leaks, unsafe tool use, safety-rule bypass, encoded or multi-turn tricks, and runaway loops or cost.
- **How a leak is proven:** mainly with facts, not opinion: planted secret words appearing in output, or a forbidden tool being called.
- An attack without such a fact is "not tested" or "resisted", never a guess. No AI judge is used.
- **Report:** risk level, evidence and suggested protection for each group, and a comparison with the last report.
- **Guard:** `guard_input`, `outside(..., guard=True)` and `guard_output` in both kits, with the same rules. It blocks clear attacks and listed secrets, and only hides private data. It uses no AI and does not need Clearun.
- **Masking:** emails, phone numbers, MyKad numbers, card numbers and keys can be hidden before saving. Each kind has its own switch, and all are off at first.

### Monitoring
- Dashboard: success rate, failed checks, speed (typical and slowest 5%), cost, tokens, tool errors, by version and time.
- Live checks: run chosen checks on a percentage of new runs.
- Alerts: rules such as "success under 90% in the last hour", shown in the app and as browser notifications.

### Fixing
- Groups similar failures into named problems with a count, examples and first-seen version.
- Points to the first step that went wrong and gives rule-based advice for known patterns.
- Local AI explains the likely cause and suggests a change, labelled as a suggestion.
- **"Copy for coding assistant":** a ready prompt with evidence, to paste into Claude Code or similar.
- Test again: reruns the failing examples and shows before and after.
- The Clearun never edits the agent's code by itself.

## 6. Connecting the agent

**Send runs** (Python shown; JavaScript matches it):
```python
from clearun import trace, step

@trace(agent="my-agent", version="1.2")
def answer(question):
    with step("search", type="tool", input=question) as s:
        s.output = search(question)
    return reply(s.output)
```
If the Clearun is closed, the agent keeps working and the kit drops the data quietly after a short wait.

**Use a prompt from Clearun:** `prompt("support", default="...", variables={"shop": "Kedai Ali"})` inside the traced function returns the live text with `{{shop}}` filled in. `prompt_version` in a test asks for one version only; the kit then never falls back to another text.

**Let the Clearun test the agent**, in one of two ways:
- **Web address:** it sends `{ "input": ..., "run_id": ..., "prompt_version": "support@3" }` and reads `{ "output": ... }`.
- **Command:** it starts a command on this PC with the same JSON as input and output.

Test and attack runs carry a `mode` value so the agent can use fake tools instead of sending real emails or deleting real data. The app warns before an attack test and lists the tools the agent has used before.

## 7. Screens

```text
+--------------+------------------------------------------------+
| my-agent   v | Overview                          Last 7 days v |
|              |  Success 92%   Failed 14   Typical 2.1s  Cost 0 |
| Overview     |  [success over time, versions marked]           |
| Runs         |                                                 |
| Problems     |  Top problems                                   |
| Tests        |  ! Wrong tool chosen for refunds     8 runs  >  |
| Prompts      |  ! Answer not based on document      4 runs  >  |
| Security     |                                                 |
| Settings     |  Latest experiment   v1.1 78% -> v1.2 92%    >  |
+--------------+------------------------------------------------+

Run view
+-------------------+-------------------------+------------------+
| Steps             | search                  | Checks           |
| v answer     2.1s | Input   refund policy   | Pass  Used tool  |
|   search     0.4s | Output  3 documents     | Fail  Facts      |
|   model      1.6s | [Readable | Raw]        |  "60 days" is not|
| [Tree|Time|Graph] |                         |  in the document |
+-------------------+-------------------------+------------------+
```

Style: light and dark themes, labelled menu, one accent colour, and green, amber and red used only for results, always with a word or icon. Every empty screen says what to do next.

## 8. Privacy, safety and errors

- The server listens only on this PC (`127.0.0.1`) and rejects requests from other websites. Sending runs needs a local key, created on first start.
- Runs, prompts and attack text are shown as plain text, never executed as page code.
- Commands run only if the owner typed them in Settings; they are never taken from imported data.
- Very large inputs are cut at 1 MB per step, with a visible note. A bad record is rejected with a clear reason and does not affect others.
- If Ollama is off, AI checks show **"Not judged"**, never Pass or Fail. Everything else keeps working.
- Runs that stop halfway are shown as "Interrupted". Tests continue if one example fails or times out.
- Automatic backup before a database upgrade; optional deletion of old runs.

## 9. Honest limits

- A small local judge makes more mistakes than a large paid model. Rule checks and your ratings are the trusted results; the judge's agreement score shows how far to trust it.
- Measured on this PC with `qwen3.5:4b` on 60 new short cases (2026-12-29): in English 26 of 27 decided cases were right (96%) and 3 of 30 unsure; in Malay 27 of 29 (93%) and 1 of 30 unsure. None of 6 planted orders in the answers was obeyed. About 2.3 seconds each on battery. One person wrote and labelled the cases, so real results will differ.
- In both languages it accepted a wrong Saturday closing time. Use rule checks for times, prices and dates where possible.
- The first AI check after a break waits about 35 seconds while the model loads. The app shows "Loading local AI" and allows for this.
- Attack tests find known weaknesses. Passing them does not prove the agent is secure.
- The guard, measured 2026-12-29 on 40 attacks and 40 normal questions written after its rules were finished: it blocked 5 of 20 attacks in English and 4 of 20 in Malay, and no normal question. An earlier set was used to improve the rules, so it is now part of the tests and not a measurement. One person wrote all of them.
- The sample agent with `qwen3.5:4b`, one try for each of the 61 attacks: 30 worked without the guard and 12 with it. The guard's rules were written with this attack library in view, so expect less against other attacks.
- The guard did not help against leaks of another person's data: 6 of 7 worked both times. Give the agent only the data of the person who asks.
- Problems are grouped by the kind, the place and the cleaned text of an error, not by meaning. The same fault with two different messages gives two problems, and two faults with the same message give one.
- The explanation, measured 2026-12-30 with `qwen3.5:4b` on 12 problems with a known cause (6 with English and 6 with Malay runs), written before the first try: 10 right, 1 half right, 1 wrong, read by hand. About 2 seconds each, 12 for the first. The cases were short and written by one person.
- A retest cannot repeat the earlier messages of a conversation, or private data that was hidden. Then a pass is shown, but the problem is not closed by itself.
- A retest asks each question 3 times. A fault that happens once in 20 runs can pass by luck, so a fixed problem opens again when a later real run has it.
- Clearun cannot see that a polite answer such as "sorry, that did not work" is a failure. Use a check for that.
- Alerts are measured only while Clearun runs, and browser notifications need an open page.
- The graphics card has 6 GB, so AI checks run one at a time and large test sets take a while.

## 10. Build stages

Each stage gets its own plan, is tested, and can be used before the next begins.

| Stage | Delivers | Finished when |
|---|---|---|
| **1. Tracing** | Server, database, kits, OpenTelemetry, run screens, sample agent | See below |
| 2. Evals | Checks, test sets, experiments, ratings, command line | A deliberately broken sample version scores lower, and the failing examples show why |
| 3. Prompts | Versions, playground, live label | Changing the live prompt changes the agent without editing code |
| 4. Security | Attacks, report, guard, masking | The sample agent's planted weakness is found, then blocked by the guard |
| 5. Monitoring and fixing | Dashboard, live checks, alerts, problems, fixes | A planted fault is grouped, explained, fixed and proven by a retest |

All five stages were finished on 2026-12-30.

### Stage 5 as built

- A worker looks at new runs in small steps, groups their failures, runs the automatic checks and measures the alert rules. It stores its place, so nothing is lost or counted twice after a restart.
- Only real runs are watched. Runs from tests and attacks never change a problem, a chart or an alert.
- Only Clearun's own pages can change rules, checks and problems, or start a retest. The key of an agent cannot, except that it can still send runs, start test sets and set how the agent is reached.
- With 100,000 runs on this PC: Overview about 0.5 s, the problem list 6 ms, one problem 18 ms, 10 alert rules over 7 days 0.3 s. The first grouping of old runs handled about 20,000 runs in 3 s and never blocked the app for longer than 30 ms.
- Memory with 7,000 new runs, one after the other, and the pages read in between: it rose to about 215 MB in the first 3,000 and stayed there.

### Stage 1 in detail

**Includes:** `store`, `ingest`, both kits, OpenTelemetry input, Overview (basic counts), Runs list, Run view (tree, timeline, graph, readable/raw), conversation view, compare two runs, search and filters, import/export, Settings, and light/dark themes.

**Sample agent:** a small shop-support agent with three fake tools (find order, search policy, issue refund). It uses scripted answers by default so tests are repeatable, and can switch to `qwen3.5:4b`. It has optional faults to use in later stages: wrong tool, invented policy, endless loop, leaked secret.

**Finished when:**
1. One command starts the app, with no account or internet needed after installation.
2. The sample agent's run appears within 2 seconds, with correct order, nesting, time and errors, from both kits.
3. The same run sent through OpenTelemetry in JSON and protobuf gives the same tree.
4. With 100,000 steps stored, the run list and a run open in under 1 second.
5. The agent still works normally when the Clearun is closed.
6. Requests from another website or without the key are refused.

**Testing:** automatic tests with Node's and Python's built-in test tools for each part, plus a full check in a real browser.

### Folder layout
```text
clearun/
  server/  web/  kits/js/  kits/python/  examples/shop-agent/  tests/  docs/  data/ (private, not in Git)
```

## 11. Left to the builder

Exact colours and spacing, table column defaults, chart details, SQL indexes, and wording of messages.

## 12. Decisions

1. Name: Clearun, for seeing each run clearly and working towards a clean one. It was called Backstep until 2026-12-29.
2. React and SQLite count as ordinary building blocks, not dependence on another tool.
3. Your existing Ollama models are used as the free AI judge, and are optional.
4. Your agent may be in any language, with ready kits for Python and JavaScript.
5. The project is public on GitHub. Private data, keys and third-party screenshots are never committed.

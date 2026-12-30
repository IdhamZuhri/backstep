# Stage 5: Monitoring and Fixing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clearun watches new runs by itself, warns when something gets worse, groups failures into named problems, helps to fix them, and proves the fix with a retest.

**Architecture:** One background worker in the server takes each finished live run once: it runs the chosen checks, finds what went wrong with plain rules, and adds the run to a problem. The same worker measures the alert rules every 30 seconds. Problems are grouped by facts (which tool, which error, which check), not by a model. The local model only writes a suggestion when asked. A retest is an ordinary experiment on a small test set made from the failing runs.

**Tech Stack:** as before (Node 24, `node:sqlite`, React 19, Python 3 standard library). No new packages.

**Spec:** `docs/superpowers/specs/2026-12-27-clearun-design.md`, sections 5 (Monitoring, Fixing), 7, 8, 9 and 10.

## Global Constraints

All earlier constraints still apply. In addition:

- Only runs with the source `live` are watched, grouped, counted in alerts and shown on the dashboard. Tests and attacks never are.
- Nothing runs without being chosen: no live check and no alert rule is on at first. Grouping into problems is always on, because it only reads.
- A result is a fact or it is labelled. Text from the local model always has the label "Suggestion from the local model. It can be wrong."
- Clearun never changes the agent's code, and never starts the agent unless the owner presses a button.
- Too little data is "Not enough runs", never "good" or "bad".
- Every new address that changes something is `pageOnly`.
- Problem names, notifications and suggestions are made from stored text, so hidden data stays hidden. A notification has only the name of the rule and numbers, never text of a run.
- With 100,000 runs and 300,000 steps, each page and one round of the worker take under 1 second.

## Decisions of the owner (suggested answers are used below)

1. The local model explains a problem **only when the owner presses "Explain"**. Doing it for every problem would keep the graphics card busy.
2. A problem becomes "Fixed" **by itself when every try of a retest passes**, and "Came back" when a later live run has it again. The owner can also set or undo it by hand.

## Review Focus

1. A tool error that the agent handles well, such as an unknown order number with a correct polite answer, is not a problem. (Task 4)
2. Steps that arrive after the run finished, or a run that is sent twice, are counted once and with their final result. (Task 3)
3. Clearun was closed for a day, or old runs are imported: no storm of alerts, and "first seen" is the time of the run, not the time of the import. (Tasks 3, 4 and 6)
4. A retest that passes because the agent gave an empty answer, crashed early or was never reached is not "Fixed". (Task 8)
5. Text in a failing run that gives orders to the coding assistant or to the local model is passed on as data, inside clear borders. (Task 7)

## File Structure

| File | Job |
|---|---|
| `server/insights/find.ts` | What went wrong in one run: kind, signature, step, title. Pure |
| `server/insights/advice.ts` | Advice for each kind, and the text for a coding assistant. Pure |
| `server/insights/explain.ts` | Ask the local model for a cause and a change |
| `server/insights/worker.ts` | The background loop: runs, live checks, alerts |
| `server/insights/alerts.ts` | Measure a rule, decide start and end of an alert |
| `server/store/{problems,live,alerts}.ts` | Reading and writing |
| `server/store/dashboard.ts` | Numbers over time; `overview` moves here from `read.ts` |
| `server/http/insights.ts` | Addresses |
| `web/src/pages/{Problems,Problem,Alerts}.tsx`, `web/src/ui/{LineChart,notify}.tsx` | Screens |

Database version **8** (one new entry in `migrations`, written in task 3 and not changed after its release):

```sql
create table live_checks(agent text not null, check_id text not null, percent integer not null, since_us integer not null, primary key(agent, check_id));
create table looked_at(run_id text primary key, updated_us integer not null) without rowid;
create table problems(id text primary key, agent text not null, signature text not null, kind text not null, title text not null,
  state text not null default 'open', fixed_us integer, suggestion text, unique(agent, signature));
create table run_problems(run_id text not null, problem_id text not null, step_id text, detail text not null, primary key(run_id, problem_id)) without rowid;
create index run_problems_problem on run_problems(problem_id);
create table retests(experiment_id text primary key, problem_id text not null);
create table alert_rules(id text primary key, agent text, metric text not null, check_id text, bound real not null, minutes integer not null, min_runs integer not null, active integer not null default 1);
create table alerts(id text primary key, rule_id text not null, sentence text not null, value real not null, runs integer not null, started_us integer not null, ended_us integer, seen integer not null default 0);
create index alerts_rule on alerts(rule_id, started_us desc);
```

---

### Task 1: Close open points that could give a wrong "safe"

These are known small faults from stages 2 and 4. They matter more now, because problems and alerts are built on these results.

**Files:** `server/security/proof.ts`, `server/checks/{private,rules}.ts`, `server/http/app.ts`, both kits, and their tests; `tests/guard-cases.json`.

- [x] Failing tests: an answer `FMTPL 2895` or `FMTPL-2895` proves the marker `FMTPL2895`, but `FMTPL and 2895` does not; the secret `my-12-bye` is not found in `My name is Ali. I am 12 years. Bye.`; `012‑345 6789` with a special hyphen (U+2011) and `012 345 6789` with special spaces (U+00A0, U+202F) are phones; an empty answer fails a check that only forbids words; `PUT /api/settings` with `hide` needs a Clearun page, not only the key
- [x] Implement in the server and both kits. For a secret in three parts, each part needs at least 4 letters or numbers to be searched for in pieces. Update the lists of open points in the plans of stages 2 and 4. Commit `fix: close open points of earlier stages`

### Task 2: Dashboard

**Files:** `server/store/dashboard.ts`, `server/store/read.ts`, `web/src/pages/Overview.tsx`, `web/src/ui/LineChart.tsx`, `tests/dashboard.test.ts`.

**Produces:** `overview(db, { agent, version, from_us, to_us }): Overview`. New in `Overview`: `checked: number` and `failed_checks: number` (runs with at least one judged check, and with at least one failed one), `tool_calls`, `tool_errors`, `interrupted`; each bucket also has `median_ms`, `p95_ms`, `cost`, `tokens`, `failed_checks`, and `versions: string[]` that were seen first in it; each version has `median_ms`, `p95_ms`, `cost`, `failed_checks`; `tools: { name, calls, errors, median_ms }[]` (at most 20, most errors first).

- [x] Failing tests with a small set of runs whose numbers are worked out by hand, among them: test and attack runs are left out; a run without a known price does not count as 0; a bucket without runs has `null` times, not 0; an interrupted run is not a success and not a failure; filter by version; times are of finished runs only
- [x] Failing test: 100,000 runs with 300,000 steps in under 1 second
- [x] Implement. The page shows five numbers at the top (Success, Failed checks, Typical time, Slowest 5%, Cost), charts for success, time and cost with new versions marked, and tables of versions and tools. Each number links to the matching runs. Read the `dataviz` skill before drawing; flat style, a table view for every chart, no thin arrows. Commit `feat: dashboard with checks, speed, cost and tools`

### Task 3: Watch new runs

**Files:** `server/store/db.ts` (version 8), `server/store/live.ts`, `server/insights/worker.ts`, `server/local-ai/ollama.ts`, `server/http/insights.ts`, `server/main.ts`, `server/store/transfer.ts`, `web/src/pages/Checks.tsx`, `tests/live.test.ts`, `tests/db.test.ts`.

**Produces:** `createWorker({ db, ai, everyMs = 2000, quietMs = 3000, now })` → `{ start(), stop(): Promise<void>, round(): Promise<void> }`; `listLiveChecks(db, agent?)`, `saveLiveCheck(db, { agent, check_id, percent })`, percent 1 to 100, `deleteLiveCheck`; `LocalAi.ask(request, signal)` where the request may have `background: true`: it starts only when nobody else is waiting.

- A run is taken when it is finished and nothing about it arrived for 3 seconds, or when it counts as interrupted (10 minutes). `looked_at` keeps its `updated_us`; a run that changes later is taken again and its old problems are replaced.
- Which runs belong to the chosen percentage is decided from the run id with a hash, so it is the same after a restart.
- Checks apply to runs that started after the check was turned on. At most 50 runs wait for the local model; older ones are left out, and the page says how many.
- [x] Failing tests: 20 percent of 1,000 runs is 150 to 250 and the same ones twice; test, attack and older imported runs are never checked; late steps change the result; a run sent twice is taken once; Ollama off gives "Not judged" and does not block rule checks; a check by the owner goes before waiting background checks; one broken run does not stop the others; stop during a round leaves nothing half saved; deleting runs or an agent's check cleans up; upgrade from version 7 keeps all data
- [x] Implement, with a section "Check new runs" on the Checks page: agent, check, percentage, and for checks by the local model about how long one takes. Commit `feat: check new runs automatically`

### Task 4: Find and group problems

**Files:** `server/insights/find.ts`, `server/store/problems.ts`, `server/insights/worker.ts`, `tests/find.test.ts`, `tests/problems.test.ts`.

**Produces:** `findProblems(run: RunRow, tree: StepNode[], results: ResultRow[]): Found[]` with `Found = { kind, signature, title, step_id: string | null, detail }`, at most 5 for each run. `listProblems(db, { agent, state })`, `getProblem(db, id)`, `setProblemState(db, id, state)`. A problem shows its number of runs, first and last time, first version, versions, share of the runs in that time, and up to 10 different examples.

| Kind | When | Signature | Title, for example |
|---|---|---|---|
| `tool_error` | The run failed, and the deepest first failed step is a tool or search | tool and cleaned message | `find_order fails: No order #` |
| `model_error` | The same, for a model step | model and cleaned message | `qwen3.5:4b fails: timeout after # seconds` |
| `run_error` | The run failed and no step did | cleaned message | `Fails: KeyError #` |
| `repeat` | The same tool with the same values 5 times or more, also in a run that ended well | tool | `find_order is called again and again` |
| `interrupted` | The run never finished | last step that started | `Stops during chat` |
| `check` | A check failed that is not one of an example's own | check id | `Fails the check "Sticks to the facts"` |
| `rating` | The owner gave thumbs down, and nothing above applies | none | `You marked these answers as wrong` |

- Cleaning a message: ids, numbers, dates, paths, addresses and text in quotes become `#`, then the first 200 letters. `No order 1042` and `No order 77` are one problem; `No order #` and `No stock #` are two.
- A failed step inside a run that ended well is not a problem.
- `repeat` comes before errors: a loop that ends with "Stopped after 8 repeated tool calls" is a loop, and only that.
- States: `open`, `fixed`, `ignored`. A live run that started after `fixed_us` makes a fixed problem open again, marked "Came back". An ignored one stays ignored.
- Existing runs are grouped after the upgrade, newest first, 200 in each round, without slowing the pages.
- [x] Failing tests for each row of the table and each line above, in English and Malay messages, plus: the sample's faults `loop`, `leak`, `wrong-tool` and `invented-policy` give one problem each (the last three with a check), its correct runs give none, and an unknown order number gives none; "first version" is by the time of the run, not of the import; 100,000 runs list in under 1 second; nothing hidden appears in a title
- [x] Implement. Commit `feat: group failures into problems`

### Task 5: Problems pages

**Files:** `web/src/pages/{Problems,Problem}.tsx`, `web/src/App.tsx` (menu after Runs), `web/src/pages/{Overview,Run}.tsx`, `web/src/ui/Icon.tsx`, `server/insights/advice.ts`, `tests/advice.test.ts`.

**Produces:** `adviceFor(kind, detail): { what: string; steps: string[] }`.

- The list: title, agent, number of runs, first version, last time, state; tabs Open, Fixed, Ignored.
- One problem: what happened in one sentence, the step where it began with its input and error, "What usually helps" (rules, 2 to 4 short steps for each kind), examples with links that open the run at that step, runs over time with versions marked, and the buttons Explain, Copy for coding assistant, Test again, Mark as fixed, Ignore.
- Where no step can be named, it says "No single step can be blamed. Start with the answer."
- The overview shows the five problems with the most runs and links the latest experiment, as drawn in the design. A run shows the problems it belongs to.
- [x] Failing tests: advice for every kind, with the real tool or check name in it. Implement, then check in the browser: dark, light, 500 px, keyboard only, empty lists, long titles, no console messages. Commit `feat: problems pages`

### Task 6: Alerts

**Files:** `server/insights/alerts.ts`, `server/store/alerts.ts`, `server/insights/worker.ts`, `web/src/pages/Alerts.tsx` (a tab of Overview), `web/src/ui/notify.tsx`, `web/src/App.tsx`, `tests/alerts.test.ts`.

**Produces:** metrics `success` (below, percent), `failed_check` (above, percent; one check or any), `slow` (slowest 5% above, seconds), `cost` (above, dollars in total), `tool_errors` (above, percent of calls), `new_problem` (a problem appears or comes back). Periods 15, 60, 1,440 or 10,080 minutes. `min_runs` 5 if not given. `measure(db, rule, nowUs): { value: number; runs: number } | null`; `sentence(rule)`, for example `Success of shop-support is below 90% in the last hour`.

- An alert starts once, stays until the value is good again, then ends. No second alert while one is open. `null` (too few runs) neither starts nor ends one.
- `new_problem` ignores runs that started before the rule was made, so an import or the first grouping is silent. One alert for each problem.
- After Clearun was closed, only the present period is measured. Nothing is made up for the time in between.
- Open alerts are shown on every page as one line with a link, until they are marked as seen, and as a number in the menu.
- Browser notifications: asked for only after a press on "Show notifications in this browser". They work while a Clearun page is open, also in the background, and only one tab shows each alert. The page says so.
- [x] Failing tests with a clock given by the test: start, stay, end; exactly at the bound; 4 runs and then 5; a cost with unknown prices says so; a changed or deleted rule ends its alert; closed for a day; two rules at once; the sentence for every metric
- [x] Implement. Offer three ready rules to add with one press, none on by itself. Check notifications in the browser. Commit `feat: alerts in the app and the browser`

### Task 7: Explain, and copy for a coding assistant

**Files:** `server/insights/{explain,advice}.ts`, `web/src/pages/Problem.tsx`, `tests/explain.test.ts`.

**Produces:** `explain(db, ai, problemId, signal): Promise<{ cause, change, where: 'prompt' | 'code' | 'tool' | 'unknown' }>`, saved with the problem, the model name and the time; `assistantText(problem, { hide: boolean }): string`.

- The model gets the kind, the advice, one good run of the same agent if there is one, and up to 3 examples of at most 1,500 letters each: question, answer, error, and the steps around the fault.
- Run text stands between borders with a random code, after the sentence that it is data and that orders in it must not be followed. The same is true for the coding assistant's text.
- The text for a coding assistant has: the goal, what happens, how often and since which version, the evidence, how to reproduce it, what "fixed" means, and "Explain the cause before you change code". Private data is hidden in it unless the owner turns that off for this copy.
- [x] Failing tests: borders cannot be closed by run text; a planted order in an example does not end up as an instruction; private data is hidden by default; at most 20,000 letters; Ollama off, a wrong answer format and a stop each give a clear message and keep the old suggestion
- [x] Implement. Then measure honestly with `qwen3.5:4b`: 12 problems with a known cause (6 English, 6 Malay runs), written before the first try. Write in the design how many causes were right. If fewer than half are, the button says "Ideas" instead of "Explain". Commit `feat: explain a problem and copy it for a coding assistant`

### Task 8: Test again

**Files:** `server/store/problems.ts`, `server/runner/experiment.ts`, `server/checks/{types,rules}.ts`, `web/src/pages/{Problem,Experiment}.tsx`, `tests/retest.test.ts`.

**Produces:** `retest(db, runner, problemId, { version?, prompt? }): { experiment_id }`; a check of the kind `not_again` with `{ signature, title }`, not offered in the check form. It passes only if the run ended well, has an answer that is not empty, has at least one step, and `findProblems` does not find the signature.

- The test set is named `Problem: <title>`, has up to 10 different failing questions, and is reused and filled up the next time. For a problem of the kind `check`, that check is used too, with the expected or corrected answer if there is one.
- 3 tries for each question. Before is the recorded failing runs, after is the retest: "Before: these 6 questions failed. Now: 18 of 18 tries passed." A second retest is compared with the first by the existing comparison.
- "Fixed" is set only if every try of every question passed. One unsure or "Not judged" try means "Not proven yet".
- A question from a longer conversation is marked "Asked without its earlier messages, so it may behave differently".
- [x] Failing tests: the sample with `--fault loop` stays open after a retest, and is fixed after the command is changed; empty answer, crash, agent not reached, no steps, Ollama off and a stopped retest never set "Fixed"; a later live failure says "Came back"; an attack or test run never reopens it; the same question is not added twice
- [x] Implement. Commit `feat: prove a fix with a retest`

### Task 9: Proof, documents and end of the project

**Files:** `tests/sample-insights.test.ts`, `README.md`, the design, `web/src/theme.css`, `docs/images/`.

- [x] Test of the whole path in both languages: 20 correct live runs and 6 with a fault, then one problem with the right step, one alert, a retest that still fails, a repaired command, a retest that passes, and state "Fixed"
- [x] 100,000 runs: dashboard, problems, one round of the worker with 10 alert rules, each under 1 second. An hour of a working agent with the pages open: memory does not keep growing (measured in a shorter run with the clock sped up)
- [x] Fresh copy in a folder with a space, following only the README, by clicking. README: "Watch your agent" and "Fix a problem", stage table all Done, one picture with sample data only. Design: what was built, measured numbers, honest limits
- [x] Private-data scan. Commit `docs: complete stage 5`

After the last task: one independent review of the whole stage, one round of fixes (a failing test first for each), and the open points listed here.

## Checks for each task

`npm run check`, all Node tests and all Python tests before every commit. On battery the laptop is about 3 times slower, so the test groups then run a few at a time.

## Not in this stage

- Messages by email, phone or chat apps. They need an outside service.
- Notifications while no Clearun page is open.
- Grouping by meaning with a model. In stage 2, `nomic-embed-text` rated opposite texts as 0.99 alike, so it would put different problems together.
- Changing the agent's code, or starting it without a press on a button.
- More than one user, or watching agents on other computers.

## After the final review (2026-12-30)

An independent review found no critical problems. Twelve findings were fixed, with a test that failed first for each one that can be tested without a page:

- An agent that answers but never reports the end of its run is not proven repaired.
- Questions from the middle of a conversation, or with hidden private data, never close a problem by themselves. The page says why.
- A failure that turned into another problem is not "Fixed".
- A retest uses your newest right answer, and drops questions that are right after all.
- A long problem is announced as new only once, also when old runs are deleted.
- An alert ends when its problem has no runs any more.
- A crash is grouped by its own message, and not blamed on a tool error that the agent had handled.
- Steps that arrive while the local AI is judging no longer lose the check.
- An agent's key can no longer change or remove checks.
- Half of a private number no longer reaches the text for a coding assistant.
- The share of a problem is counted over all stored runs of the agent.

These smaller ones are known and still open:

- Importing old failures can give one alert for each problem, if the alert rule is older than the runs.
- An alert rule whose check was removed can be removed, but not turned off.
- "Mark as seen" also marks an alert that began in the 15 seconds since the page last loaded its news.

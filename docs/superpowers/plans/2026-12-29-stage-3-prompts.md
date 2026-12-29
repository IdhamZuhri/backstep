# Stage 3: Prompts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change what an agent is told without editing its code: write a new prompt version, try it, test it, make it live, and undo it with one click.

**Architecture:** Every save of a prompt makes a new version that never changes. "Live" is a pointer to one version, and each move of it is kept, so undo is another move. The kits fetch the live text, keep a copy on disk, and record which version each run used. A test can ask for any version, so a draft is tested before it goes live. The playground sends text straight to local models through the existing AI queue.

**Tech Stack:** as stages 1 and 2. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-27-clearun-design.md`, sections 4 (Data), 5 (Prompts), 6, 8, 9 and 10.

## What was measured first (2026-12-29)

- **Clearun closed, Python on Windows:** a request waits about 2 seconds, or the whole time limit if that is shorter. Node fails in under 50 ms. So the kits wait at most 1 second, then use their copy for 30 seconds before trying again.
- **Local models:** Ollama lists what each model can do. `nomic-embed-text` only has `embedding`, so the playground offers only models with `completion`.
- **A prompt is not always obeyed:** `qwen3.5:4b`, told to answer in English, answered a Malay question in Malay. One try only, but it shows why a version needs a test and not only a look.

## Global Constraints

All stage 1 and 2 constraints still apply. In addition:

- A saved version never changes. Saving text equal to the newest version makes no new version.
- Prompt names match `^[a-z0-9][a-z0-9_-]{0,63}$`. The server and both kits check this, because the kits use the name in a file name.
- A version is written `name@number`, such as `support@3`. A run that used several is recorded as `greeting@1, support@3`.
- Variables are `{{name}}`, matching `/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/`. Everything else in the text, including other braces, stays exactly as written. Values are filled in once: a value that contains `{{x}}` is not filled in again.
- Prompt text: 1 to 100,000 letters. Note: up to 500.
- `GET /api/agent/prompt` needs the Clearun key and only reads. The key cannot be used to change a prompt.
- A problem with Clearun never stops a live agent that has a copy or a default. A test that asks for a version never falls back to another one: it fails with the reason.
- Screens are in English. Examples and tests cover English and Malay.

## Review Focus

1. Clearun is closed or slow while the agent works: the agent gets its last copy, waits at most 1 second, and does not wait again for each question. (Tasks 4 and 5)
2. A test asks for version 3 but the agent never fetches it: the result says so and is not shown as a result of version 3. (Task 6)
3. Prompt text contains JSON or code with braces: it reaches the agent unchanged. (Tasks 1, 4 and 5)
4. The live version changes in the middle of a test: the result names every version that was used. (Task 6)
5. A new version needs a variable the agent's code does not give: Clearun warns before it goes live. (Tasks 1 and 7)

## File Structure

| File | Job |
|---|---|
| `server/prompts/text.ts` | Names, variables, filling in. Pure |
| `server/store/prompts.ts` | Reading and writing prompts, versions, the live pointer and numbers per version |
| `server/http/prompts.ts` | Addresses for prompts and the playground |
| `server/local-ai/ollama.ts` | Also free answers (`chat`), the list of models, and leaving the queue at once |
| `kits/python/clearun.py`, `kits/js/clearun.ts` | `prompt()` |
| `web/src/prompts/diff.ts` | Differences between two texts. Pure |
| `web/src/prompts/DiffView.tsx`, `web/src/prompts/PromptText.tsx` | Show differences; show text with its variables marked |
| `web/src/pages/{Prompts,Prompt,Playground}.tsx` | Screens |
| `examples/shop-agent/prompts.json` | Sample prompts |

---

### Task 1: Store prompts

**Files:** Create `server/prompts/text.ts`, `server/store/prompts.ts`, `tests/prompts-store.test.ts`. Modify `server/store/db.ts` (version 6), `server/types.ts`.

**Interfaces - Produces:**

```ts
// server/prompts/text.ts
export const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
export function variablesOf(text: string): string[]              // each once, in order
export function fill(text: string, values: Record<string, string>): string  // unknown ones stay
export function readRef(ref: string): { name: string; version: number } | null   // 'support@3'

// server/types.ts
export interface PromptVersion { version: number; text: string; note: string; created_us: number; variables: string[] }
export interface PromptSummary { name: string; live: number | null; newest: number; hidden: boolean; changed_us: number }
export interface LiveChange { version: number | null; at_us: number }
export interface PromptDetail extends PromptSummary { versions: PromptVersion[]; history: LiveChange[] }  // both newest first

// server/store/prompts.ts (problems throw InputError)
export function savePrompt(db, body: unknown): PromptDetail       // { name, text, note? }
export function getPrompt(db, name: string): PromptDetail | null
export function listPrompts(db, hidden?: boolean): PromptSummary[]
export function setLive(db, name: string, version: number | null): PromptDetail
export function undoLive(db, name: string): PromptDetail
export function hidePrompt(db, name: string, hidden: boolean): PromptDetail
export function fetchPrompt(db, name: string, version?: number): { name: string; version: number; text: string } | null  // live when no version
```

**Database version 6:** `prompts(name primary key, live integer, hidden, changed_us)`, `prompt_versions(name, version, text, note, created_us, primary key(name, version))`, `prompt_live(num integer primary key, name, version, at_us)`, `run_prompts(run_id, name, version, primary key(run_id, name, version))` with an index on `(name, version)`, and `experiments` gets a `prompt text` column.

- [x] **Step 1: Write failing tests**
  - `variablesOf('Hi {{ shop }}, {{x_1}} {{shop}} {"a":{"b":1}} {{ 1a }}')` is `['shop', 'x_1']`
  - `fill('{{a}} {{b}} {"c":{}}', { a: '{{b}}' })` is `'{{b}} {{b}} {"c":{}}'`, and a value of `$&` stays `$&`
  - names `support`, `shop-2` are accepted; `Support`, `../x`, `a b`, empty and 65 letters are refused with words that say what is allowed
  - saving twice with the same text keeps version 1; changed text makes version 2 and version 1 is unchanged
  - text that is empty, only spaces, or 100,001 letters is refused
  - `setLive(1)`, `setLive(2)`, `undoLive` gives live 1; `undoLive` again gives 2; undo with nothing before it is refused; a version that does not exist is refused; `setLive` to the version that is already live adds no history
  - hiding keeps the versions and `fetchPrompt` still works; saving a hidden name shows it again with the next number, so old runs keep their meaning
  - a version 5 database with an experiment opens as version 6 with its data
- [x] **Step 2: Run them.** `node --test tests/prompts-store.test.ts`. Expected: FAIL, module not found.
- [x] **Step 3: Implement.** Each change in one transaction. `undoLive` goes to the version in the entry before the newest one in `prompt_live` and adds a new entry.
- [x] **Step 4: Run them.** Expected: PASS. Then the whole suite.
- [x] **Step 5: Commit** `feat: store prompts with versions and a live label`.

### Task 2: Know which runs used which version

**Files:** Modify `server/store/write.ts`, `server/store/read.ts`, `server/store/transfer.ts`, `server/store/prompts.ts`, `server/http/app.ts`. Test: `tests/prompts-store.test.ts`, `tests/queries.test.ts`.

**Interfaces - Consumes:** `readRef`. **Produces:** `RunFilter.prompt?: string` (`name@3`, address value `prompt`), and

```ts
export interface VersionNumbers { version: number; live_runs: number; errors: number; up: number; down: number; tests: { id: string; set_name: string; started_us: number; rate: number | null }[] }  // newest 3 tests
export function promptNumbers(db, name: string): VersionNumbers[]
```

- [x] **Step 1: Write failing tests**
  - a run saved with `prompt_version: 'greeting@1, support@3'` is found by `support@3` and by `greeting@1`, not by `support@30` or `port@3`
  - `prompt_version: 'my own words'` is kept as text and adds nothing to `run_prompts`
  - a run whose version arrives only when it ends is counted once
  - `live_runs`, `errors`, `up` and `down` count only runs with source `live`
  - deleting runs also deletes their `run_prompts`; an exported and imported run is found by its version again
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement.** `saveBatch` fills `run_prompts` in the same transaction.
- [x] **Step 4: Run them, then the whole suite.** Expected: PASS.
- [x] **Step 5: Commit** `feat: find runs by prompt version`.

### Task 3: Addresses for prompts

**Files:** Create `server/http/prompts.ts`, `tests/prompts-http.test.ts`. Modify `server/http/app.ts`.

| Address | Does |
|---|---|
| `GET /api/prompts?hidden=1` | `listPrompts` |
| `PUT /api/prompts` | `savePrompt` |
| `GET /api/prompts/:name` | `{ ...getPrompt, numbers: promptNumbers }` |
| `PUT /api/prompts/:name/live` | `{ version }` to `setLive` |
| `POST /api/prompts/:name/undo` | `undoLive` |
| `PUT /api/prompts/:name/hidden` | `{ hidden }` |
| `GET /api/agent/prompt?name=&version=` | For agents. Needs the key. `{ name, version, text }`, or 404 with the reason |

- [x] **Step 1: Write failing tests:** each address once; `/api/agent/prompt` without a key or with a wrong one is 401; with the key it gives the live text, and an asked version even when it is not live; a prompt with no live version is 404 with "has no live version"; the key alone cannot save, hide or make a version live from another website; a request from another website is refused.
- [x] **Step 2: Run them.** Expected: FAIL with 404.
- [x] **Step 3: Implement.** The agents' address is outside `/api/prompts/`, so it can never clash with a prompt's name.
- [x] **Step 4: Run them.** Expected: PASS.
- [x] **Step 5: Commit** `feat: addresses for prompts`.

### Task 4: Python kit

**Files:** Modify `kits/python/clearun.py`, `tests/test_kit.py`.

**Interfaces - Produces:**

```python
def prompt(name, default=None, variables=None) -> str
# run_as(run_id, mode="test", version=None, prompt_version=None); environment CLEARUN_PROMPT; serve() reads call["prompt_version"]
```

**Order in which the text is chosen**
1. A test asked for this name (`prompt_version` is `name@n`): fetch exactly that version. If that fails, raise `RuntimeError` with the reason. No copy, no default.
2. The text fetched less than 5 seconds ago.
3. The live text from Clearun, at most 1 second. It is then saved to `~/.clearun/prompts/<first 8 of sha256(url)>-<name>.json`, written to a temporary file and renamed.
4. If that failed, do not try again for 30 seconds. Use the last copy: memory, then disk.
5. `default`. If there is none, raise `RuntimeError` that says what to do.

When Clearun answers 404, use `default` before the copy, and warn once.

`CLEARUN_CACHE` changes the folder. A folder that cannot be written is not an error. The version used is added to the run that is working now, sorted and without repeats; a default is recorded as nothing. Outside a run, the text is returned and nothing is recorded.

- [x] **Step 1: Write failing tests** against a small server in the test:
  - live text with `variables={"shop": "Kedai Ali"}` is filled in, and the run arrives with `prompt_version` `support@3`
  - two prompts in one run give `greeting@1, support@3`; the same prompt twice gives it once
  - the live version changes: a call more than 5 seconds later gives the new text (move the kit's clock, do not wait)
  - server stopped: the last copy is used; a new Python process also gets it; 20 calls take under 1.5 seconds together
  - server stopped and no copy: the default, and without one a clear error
  - a server that accepts but never answers: under 1.5 seconds
  - test for `support@7`: gets version 7 while 3 is live, and does not change the saved copy; version 7 missing: the run fails and names `support@7`
  - braces and JSON in the text are unchanged; a missing value stays `{{shop}}` with one warning
  - name `../x` is refused before anything is read or written; a damaged copy file is ignored
  - works inside `async` functions, and in `asyncio.to_thread` the version is still recorded
- [x] **Step 2: Run them.** `npm run test:py`. Expected: FAIL, no `prompt`.
- [x] **Step 3: Implement.** One lock around fetching, so many threads make one request.
- [x] **Step 4: Run them.** Expected: PASS.
- [x] **Step 5: Commit** `feat: live prompts in the Python kit`.

### Task 5: JavaScript kit

**Files:** Modify `kits/js/clearun.ts`, `tests/kit-js.test.ts`.

**Interfaces - Produces:**

```ts
export interface PromptOptions { default?: string; variables?: Record<string, unknown> }
export function prompt(name: string, options?: PromptOptions): Promise<string>
// CallOptions and serve() also carry promptVersion / prompt_version
```

The order, time limits, copy file and recording are the same as in Task 4, and both kits share the same copy file.

- [x] **Step 1: Write failing tests:** the cases of Task 4 that apply, plus: a copy saved by the Python kit is read by this kit, and 50 calls at the same time make one request.
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run them, then the whole suite.** Expected: PASS.
- [x] **Step 5: Commit** `feat: live prompts in the JavaScript kit`.

### Task 6: Test a version before it goes live

**Files:** Modify `server/runner/target.ts`, `server/runner/experiment.ts`, `server/store/evals.ts`, `server/types.ts`, `server/cli.ts`. Test: `tests/experiment.test.ts`, `tests/target.test.ts`, `tests/cli.test.ts`.

**Interfaces - Produces:** `ExperimentIn.prompt?: string | null` (`name@3`); `ExperimentSummary.prompt: string | null`; `ExperimentDetail.prompts_used: { ref: string; runs: number }[]` and `prompt_missed: number` (answers whose run did not use the asked version); `CLEARUN_PROMPT` for commands; command line `--prompt support@3`.

- [x] **Step 1: Write failing tests**
  - an experiment with `prompt: 'reply@2'` while 1 is live: every answer uses version 2, by command and by web address, and 1 stays live
  - an agent that never asks for the prompt: those answers are saved, `prompt_missed` equals their number, and the command line exits with 2 and "did not use reply@2"
  - an agent that crashed before it could fetch is a failed answer and is not counted in `prompt_missed`
  - a version that does not exist is refused before anything starts
  - without a chosen version, changing the live one halfway gives both in `prompts_used`
  - `promptNumbers` lists the experiment under version 2
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement.** Work out both new fields from `run_prompts`, not from the kits' words.
- [x] **Step 4: Run them, then the whole suite.** Expected: PASS.
- [x] **Step 5: Commit** `feat: test a prompt version before it goes live`.

### Task 7: Screens for prompts

**Files:** Create `web/src/prompts/{diff.ts,DiffView.tsx,PromptText.tsx}`, `web/src/pages/{Prompts,Prompt}.tsx`, `tests/diff.test.ts`. Modify `web/src/App.tsx`, `web/src/pages/{TestSet,Experiment,Run,Runs}.tsx`, `web/src/theme.css`.

**Interfaces - Produces:**

```ts
export type Part = { kind: 'same' | 'added' | 'removed'; text: string }
export interface DiffLine { kind: 'same' | 'added' | 'removed'; parts: Part[] }
export function diffText(before: string, after: string): DiffLine[]
```

**Screens**
- **Prompts** in the menu, between Tests and Settings: name, live version, "3 newer than live", last change. When empty: a short explanation, "New prompt" and "Load the sample prompts".
- **One prompt:** on the left the versions with number, note, date, a "Live" or "Draft" label and their numbers from Task 2. "Draft" means newer than the live version. On the right the chosen version, with tabs Text, Changes (against live, or any other version) and Use in your agent (code for both kits).
- Buttons: Edit (starts from the chosen version, saves a new one with a note), Make live, Undo (named after its result: "Go back to version 2"), Try (Task 9), Test (opens the test set with this version chosen), Hide.
- **Make live** asks first and shows the changes. It warns when the new version needs a variable the live one did not have, and when the version has never been tested. A warning never blocks.
- **Test set:** "Prompt version" next to "Agent version". **Experiment:** the asked version, the versions used, and a clear notice for `prompt_missed` or for two versions of one prompt. **Run:** each version links to its prompt. **Runs:** filter by prompt version.

- [x] **Step 1: Write failing tests for `diffText`:** equal texts have only `same`; one changed word in a line gives one removed and one added line with only that word marked; Malay words with apostrophes and hyphens (`Jum'at`, `barang-barang`) stay whole; a removed last line and a changed line ending are handled; joining the `same` and `added` text gives the new text exactly, and `same` and `removed` the old one, for 200 random pairs; two texts of 100,000 letters take under 1 second.
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement `diffText`:** skip the equal start and end, longest common lines in between, then the same by words for lines that replace each other. Above 4 million line pairs, show the middle as removed and added.
- [x] **Step 4: Run them.** Expected: PASS.
- [x] **Step 5: Build the screens** with the existing parts and style (`docs` design section 7): flat, `+` and `-` signs beside the colours, no arrows, unsaved text kept when a save fails or another version is opened.
- [x] **Step 6: Check in the browser** with throwaway data: write, edit, compare, make live, undo, hide; light, dark and narrow; keyboard only; no console messages.
- [x] **Step 7: Commit** `feat: screens for prompts`.

### Task 8: Free answers from local models

**Files:** Modify `server/local-ai/ollama.ts`, `server/http/prompts.ts`, `server/http/app.ts`. Test: `tests/ollama.test.ts`, `tests/prompts-http.test.ts`.

**Interfaces - Produces:**

```ts
export interface ChatRequest { model: string; system: string; user: string; temperature: number; maxTokens: number }
export interface ChatReply { text: string; ms: number; tokens_in: number | null; tokens_out: number | null; cut: boolean }
// LocalAi gains:
chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatReply>
models(): Promise<string[]>          // only those with 'completion', from /api/tags and /api/show
```

`GET /api/models`; `POST /api/playground` with `{ model, text, variables, message, temperature, max_tokens }`. Temperature 0 to 2, default 0. `max_tokens` 1 to 2,000, default 500.

- [x] **Step 1: Write failing tests:** variables are filled in on the server with `fill`; a missing value is refused and named; `cut` is true when the model stopped at the limit; a model that is not installed is explained; Ollama off gives the existing message; a waiting request that is stopped leaves the queue at once, while the one in front continues; closing the browser's request stops the model; judging and the playground never run at the same time.
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement.** `ask` and `chat` share the queue. Leaving it at once also closes the open stage 2 problem "Stop can take up to two minutes"; add a test for that in `tests/experiment.test.ts`.
- [x] **Step 4: Run them, then the whole suite.** Expected: PASS.
- [x] **Step 5: Commit** `feat: free answers from local models, and stop without waiting`.

### Task 9: Playground

**Files:** Create `web/src/pages/Playground.tsx`. Modify `web/src/App.tsx`, `web/src/pages/Prompt.tsx`, `web/src/theme.css`.

**Screen** (`/prompts/try?a=support@2&b=support@3`): the question and the variables on top, shared by all; below them one to three columns, each with a prompt version or your own text, a model and a temperature. "Run" fills the columns one after another and shows time, tokens and "Cut off at the limit". "Stop" keeps what is finished. A question can be taken from a test set. "Save as new version" on a column whose text was changed. A line says that tools are not used here, and links to testing the whole agent. Nothing from the playground is saved as a run.

- [x] **Step 1: Build it** with the parts from Task 7.
- [x] **Step 2: Check in the browser** with `qwen3.5:4b`: two versions side by side in English and Malay, own text saved as a version, stop during the second column, Ollama off (`OLLAMA_URL` pointed at a closed port), leaving the page during an answer; light, dark, narrow, keyboard; no console messages.
- [x] **Step 3: Commit** `feat: playground`.

### Task 10: Sample, proof and documents

**Files:** Create `examples/shop-agent/prompts.json`. Modify `examples/shop-agent/{agent.py,agent.ts}`, `tests/sample.test.ts`, `tests/scale.test.ts`, `README.md`, the design (sections 5 and 6), this plan.

The sample uses two prompts, both with their present text as the default, so it works without Clearun:
- `shop-support`: the instructions for the real model (`--ollama`)
- `shop-support-reply`: the shape of the reply without a model, default `{{answer}}`. Its sample version 2 adds a friendly last line; version 3 leaves out `{{answer}}` by mistake.

- [x] **Step 1: Write failing tests** for both languages of the agent: with nothing stored the answers are as before; making version 2 live changes the next answer without editing the file; undo brings the old answer back; testing version 3 against version 1 is "worse" while version 1 stays live.
- [x] **Step 2: Run them.** Expected: FAIL.
- [x] **Step 3: Implement** the sample and the button "Load the sample prompts".
- [x] **Step 4: Scale test:** 200 versions of one prompt and 100,000 runs with prompt versions; the prompt page data and the filtered run list each load in under 1 second, `/api/agent/prompt` in under 20 ms.
- [x] **Step 5: Real model:** two versions of `shop-support` through the agent with `--ollama`, one asking for Malay; write down what happened, also if the model does not obey.
- [x] **Step 6: Fresh copy** in a folder with a space, following only the README, with Ollama off.
- [x] **Step 7: README** section "Change prompts without editing code" and the stage table; search the changes for private data and keys.
- [x] **Step 8: Commit** `docs: complete stage 3`.

## Finished when

1. Changing the live prompt changes the sample agent's next answer, in Python and in Node, without editing its code.
2. Undo brings the earlier answer back with one click.
3. A worse draft is caught by a test while the good version stays live.
4. With Clearun closed, the agent keeps answering with its last prompt.
5. Every run, and every test result, names the prompt versions it really used.
6. Two versions can be compared side by side with a local model, in English and Malay.

## What the proof showed (2026-12-29)

- Real model (`qwen3.5:4b`) through the sample agent, one English and one Malay question for each version: version 1 answered in the language of the question, version 2 ("always answer in Malay") answered both in Malay. Four answers are a try, not a measurement.
- 200 versions and 100,000 runs: prompt page 119 ms, filtered runs 4 ms, `/api/agent/prompt` 1 ms.
- A fresh copy in a folder with a space works with Ollama off, and the agent keeps answering after Clearun is closed.

## Not in this stage

- Tools or several messages in the playground. Testing the whole agent covers this.
- Paid models. Only Ollama is used.
- Suggested improvements to a prompt (stage 5).
- Prompt versions from OpenTelemetry agents. They can fetch prompts, but only the kits record the version.

## After the final review (2026-12-29)

An independent review found no critical problems. Eight findings were fixed. These smaller ones are known and still open:

- If the address of Clearun is changed with `configure()` while a prompt is being fetched, the new address can get the old one's text.
- If a copy of a prompt cannot be saved, it is not tried again until the text changes or the agent restarts.
- `run_as` or `CLEARUN_PROMPT` with a badly written version, such as `Reply@2`, uses the live text instead of stopping. Clearun's own tests always check it first.
- "Load the sample prompts" is only offered while there are no prompts.
- The playground sends an empty text for a variable that is left blank, without saying so.
- The list of versions in a run is cut at 2,000 letters, which about 30 long names can reach.
- The one-second limit in the Python kit counts from the last received data, so a program that answers drop by drop can hold it longer.
- The warnings before "Make live" have no automatic test, and undo does not show them.

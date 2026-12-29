# Stage 1: Tracing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local app that records every step of an AI agent's run and shows it as a tree, timeline and graph.

**Architecture:** One Node.js process serves the API and the built React app, and stores everything in one SQLite file. Agents send runs through a small Python or JavaScript kit, or OpenTelemetry over HTTP. Both inputs become the same `RunBatch` before saving, so all screens share one data shape.

**Tech Stack:** Node.js 24 (runs TypeScript directly, `node:http`, `node:sqlite`, `node:test`), React, Vite, TypeScript, Python 3.12 standard library.

**Spec:** `docs/superpowers/specs/2026-12-27-backstep-design.md`. Background: `docs/research/how-existing-tools-work.md`.

## Global Constraints

- No tracing or eval product as a dependency. The server and both kits have **zero runtime packages**. The web app may use only `react` and `react-dom` at runtime.
- No paid API, account or internet needed after installation. No Docker.
- Listen on `127.0.0.1` only. Port `4747`, changeable with `BACKSTEP_PORT`.
- Server TypeScript uses erasable syntax only (no enums or parameter properties); imports include `.ts`.
- Times are integer microseconds since 1970 (`*_us`). IDs are strings.
- Maximum 1 MB per step input or output; maximum 20 MB per request, after decompression.
- User data is shown as text. `dangerouslySetInnerHTML` is never used.
- Colour is never the only sign of status; always add a word or icon.
- Commands work in PowerShell and Git Bash. Paths may contain spaces.
- Never commit `data/`, keys or third-party screenshots.

## Review Focus

1. Steps arrive before their run, late, or twice: the final tree is the same. (Task 2)
2. A step's parent is missing or links loop: every step still appears, once. (Task 2)
3. Two runs at the same time in one agent process: their steps never mix. (Tasks 6 and 7)
4. A short script exits right after its run, or crashes: the run is still sent, or shown as Interrupted. (Tasks 2, 6 and 7)
5. Very long text with emoji or Malay, Arabic or Chinese characters: it is cut cleanly, with a note, and never corrupted. (Task 2)

## File Structure

```text
package.json, tsconfig.json
server/  main.ts       start, config, open port
         config.ts     data folder, port, key
         types.ts      shared shapes
         store/db.ts   open database, schema versions, backup
         store/write.ts  save batches
         store/read.ts   lists, one run, compare, overview
         ingest/native.ts  validate the kit format
         ingest/otlp.ts    OpenTelemetry to RunBatch
         ingest/protobuf.ts  decode protobuf
         ingest/map.ts     step type and field rules
         http/app.ts     routes and safety checks
web/     index.html, vite.config.ts, src/{main,App,api,theme.css}
         src/pages/{Overview,Runs,Run,Conversation,Compare,Settings}.tsx
         src/run/{StepTree,Timeline,Graph,StepDetail}.tsx, src/run/layout.ts
kits/js/backstep.ts        kits/python/backstep.py
examples/shop-agent/       agent.py, agent.ts, script.json
tests/                     *.test.ts, test_kit.py
```

---

### Task 1: Project base and database

**Files:** Create `package.json`, `tsconfig.json`, `server/types.ts`, `server/config.ts`, `server/store/db.ts`. Test `tests/db.test.ts`.

**Interfaces - Produces:**
```ts
type StepType = 'agent' | 'model' | 'tool' | 'search' | 'other'
type Status = 'running' | 'ok' | 'error'
interface StepIn { id: string; run_id: string; parent_id?: string | null; name: string; type: StepType;
  status: Status; start_us: number; end_us?: number | null; input?: unknown; output?: unknown; error?: string | null;
  model?: string | null; provider?: string | null; tokens_in?: number | null; tokens_out?: number | null;
  cost?: number | null; attributes?: Record<string, unknown> }
interface RunIn { id: string; agent: string; version?: string | null; conversation_id?: string | null;
  name?: string; status: Status; start_us: number; end_us?: number | null; input?: unknown; output?: unknown;
  error?: string | null; source?: 'live' | 'test' | 'attack'; prompt_version?: string | null; tags?: string[] }
interface RunBatch { runs: RunIn[]; steps: StepIn[] }
loadConfig(dataDir?: string): { dataDir: string; port: number; key: string }
openDb(path: string): DatabaseSync
```

- [ ] **Step 1:** Create `package.json` (`"type": "module"`, `"private": true`, `engines.node >= 24`) with scripts: `start` = `node server/main.ts`, `test` = `node --test "tests/*.test.ts"`, `test:py` = `python -m unittest discover -s tests`, `check` = `tsc --noEmit`. `tsconfig.json`: `strict`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noEmit`.
- [ ] **Step 2: Write failing tests** in `tests/db.test.ts`:
  - `creates schema version 1`: `PRAGMA user_version` is `1`, `journal_mode` is `wal`.
  - `opening twice keeps data`: insert a run, reopen, still there.
  - `refuses a newer database`: set `user_version = 999`, `openDb` throws `/newer version of Backstep/`.
  - `backs up before upgrade`: a file at `user_version = 0` that has a table gains `<name>.backup-0` beside it.
  - `key is created once`: two `loadConfig(dir)` calls return the same key of 43 base64url characters.
- [ ] **Step 3:** Run `npm test`. Expected: FAIL, module not found.
- [ ] **Step 4: Implement.** Data folder is `data/`, or `BACKSTEP_DATA`. The key is 32 random bytes in `data/config.json`. Schema:
```sql
create table runs(id text primary key, agent text not null, version text, conversation_id text, name text not null,
  status text not null, start_us integer not null, end_us integer, input text, output text, error text,
  source text not null default 'live', prompt_version text, tags text not null default '[]',
  tokens_in integer, tokens_out integer, cost real, step_count integer not null default 0,
  error_count integer not null default 0, updated_us integer not null, placeholder integer not null default 0);
create index runs_start on runs(start_us desc);
create index runs_agent on runs(agent, start_us desc);
create index runs_conversation on runs(conversation_id, start_us);
create table steps(id text not null, run_id text not null, parent_id text, name text not null, type text not null,
  status text not null, start_us integer not null, end_us integer, input text, output text, error text,
  model text, provider text, tokens_in integer, tokens_out integer, cost real,
  attributes text not null default '{}', truncated integer not null default 0, primary key(run_id, id));
create table prices(model text primary key, input_per_million real not null, output_per_million real not null);
create virtual table search using fts5(run_id unindexed, body);
```
- [ ] **Step 5:** `npm test` and `npm run check`. Expected: PASS, no type errors.
- [ ] **Step 6:** Commit `feat: add project base and database`.

### Task 2: Save and read runs

**Files:** Create `server/store/write.ts`, `server/store/read.ts`, `server/ingest/native.ts`. Test `tests/store.test.ts`.

**Interfaces - Consumes:** Task 1 types and `openDb`. **Produces:**
```ts
parseNative(body: unknown): { batch: RunBatch; rejected: { index: number; kind: 'run' | 'step'; reason: string }[] }
saveBatch(db, batch: RunBatch, nowUs?: number): void
interface StepNode extends StepRow { children: StepNode[]; note?: 'missing parent' | 'loop' | 'bad time' }
getRun(db, id: string, nowUs?: number): { run: RunRow; tree: StepNode[] } | null
```
`RunRow` and `StepRow` match the table columns with JSON parsed; `RunRow.status` may also be `'interrupted'`.

- [ ] **Step 1: Write failing tests:**
  - `builds nested tree in time order`: root > [search, model] gives children in `start_us` order.
  - `any arrival order gives the same tree`: every order of 4 single-item batches gives a deeply equal `getRun` result.
  - `saving twice changes nothing`: `step_count`, tokens and cost stay the same.
  - `late start does not undo a finish`: an `ok` run followed by its `running` version stays `ok`.
  - `missing parent becomes a root`: note is `'missing parent'`.
  - `loop is broken`: a > b > a shows both steps once, one with note `'loop'`.
  - `end before start`: duration 0, note `'bad time'`.
  - `cuts long text safely`: 1.2 MB of `"😀سلام文"` is stored under 1 MB (UTF-8), has `truncated = 1`, and contains no U+FFFD or half emoji.
  - `running for 10 minutes without updates shows interrupted`: 9 minutes gives `running`, 11 gives `interrupted`.
  - `one bad step does not block others`: a step without `id` is in `rejected` with `"id is required"`; the rest are saved.
  - `cost from price table`: 1,000,000 in at 3 and 500,000 out at 15 costs 10.5; provider `ollama` costs 0; an unknown model gives `null`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** One transaction per batch. Updates replace a column only when the new value is not null; `ok` and `error` always beat `running`. A step whose run is unknown creates a run with `placeholder = 1`, which the real run fills in. After saving, recalculate the totals of each touched run from its steps, and refresh its `search` row from the run's input, output, error and step names.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: save and read runs`.

### Task 3: Local server and safety checks

**Files:** Create `server/http/app.ts`, `server/main.ts`. Test `tests/http.test.ts`.

**Interfaces - Produces:** `createApp(deps: { db: DatabaseSync; key: string; port: number; webDir?: string }): http.Server`

| Route | Purpose | Needs key |
|---|---|---|
| `POST /api/ingest` | `{ runs, steps }` -> `200 { accepted, rejected }` | Yes |
| `GET /api/runs/:id` | One run with its tree | No |
| `GET /api/health` | `{ ok: true, version }` | No |
| Other `GET` | Web files; unknown pages return `index.html` | No |

- [ ] **Step 1: Write failing tests** (real server on port 0):
  - ingest without or with a wrong key returns 401; with `Authorization: Bearer <key>` returns 200.
  - `Host: evil.example` returns 403 on every route.
  - `Origin: https://evil.example` returns 403; `Origin: http://127.0.0.1:<port>` is allowed.
  - no response contains `access-control-allow-origin`.
  - 21 MB body returns 413; a small gzip that expands past 20 MB returns 413; broken JSON returns 400.
  - `/..%2f..%2fdata/config.json` never returns the key.
  - page responses have `content-security-policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Compare keys with `crypto.timingSafeEqual`. Errors are `{ error: string }` without stack traces. `main.ts` prints the address and the two environment settings for kits; if the port is busy it prints `Port 4747 is already in use. Set BACKSTEP_PORT to use another.` and exits with code 1.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add local server`.

### Task 4: OpenTelemetry JSON

**Files:** Create `server/ingest/map.ts`, `server/ingest/otlp.ts`. Modify `server/http/app.ts`. Test `tests/otlp.test.ts`.

**Interfaces - Produces:**
```ts
interface OtlpSpan { traceId: string; spanId: string; parentSpanId?: string; name: string; startUs: number; endUs: number;
  attributes: Record<string, unknown>; events: { name: string; attributes: Record<string, unknown> }[];
  status: { code: 0 | 1 | 2; message?: string }; resource: Record<string, unknown>; scope: string }
readOtlpJson(body: unknown): OtlpSpan[]
spansToBatch(spans: OtlpSpan[]): RunBatch
stepType(span: OtlpSpan): StepType
```
Route `POST /v1/traces`, needs key, returns `200 {}`.

Type rules, first match wins: `backstep.type`; `openinference.span.kind` (LLM=model, TOOL=tool, RETRIEVER=search, AGENT=agent); `gen_ai.operation.name` (chat, generate_content, text_completion=model; execute_tool=tool; invoke_agent, create_agent=agent; embeddings, retrieval=search); name starts `claude_code.llm_request`=model, `claude_code.tool`=tool; has `gen_ai.tool.name`=tool; has `gen_ai.request.model`=model; otherwise other.

Field rules, first present wins:

| Field | Attributes |
|---|---|
| input | `backstep.input`, `gen_ai.input.messages`, `gen_ai.tool.call.arguments`, `gen_ai.retrieval.query.text`, `input.value`, `gen_ai.prompt` |
| output | `backstep.output`, `gen_ai.output.messages`, `gen_ai.tool.call.result`, `gen_ai.retrieval.documents`, `output.value`, `gen_ai.completion` |
| model | `gen_ai.response.model`, `gen_ai.request.model`, `llm.model_name` |
| provider | `gen_ai.provider.name`, `gen_ai.system` |
| tokens | `gen_ai.usage.input_tokens` / `output_tokens`, then `prompt_tokens` / `completion_tokens` |
| conversation | `gen_ai.conversation.id`, `session.id` |
| agent | `gen_ai.agent.name`, then resource `service.name`, then `unknown-agent` |
| version | `gen_ai.agent.version`, then resource `service.version` |

- [ ] **Step 1: Write failing tests:** each type rule and its priority; each field rule; string nanoseconds become exact microseconds (`"1766880000123456789"` -> `1766880000123456`); text that contains JSON is parsed; status code 2 or an `exception` event gives `error` with its message; the span without a parent fills in the run; a child arriving in an earlier request gives the same final run.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Convert times with `BigInt`. A run's id is the trace id. The root span is also a step. Keep attributes that no rule used in `attributes`.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: accept OpenTelemetry JSON`.

### Task 5: OpenTelemetry protobuf

**Files:** Create `server/ingest/protobuf.ts`, `tests/fixtures/make_otlp.py`. Modify `server/http/app.ts`. Test `tests/protobuf.test.ts`.

**Interfaces - Produces:** `readOtlpProtobuf(bytes: Uint8Array): OtlpSpan[]`. Content type `application/x-protobuf` returns an empty body with that type; an unknown content type returns 415.

Field numbers (from the official `.proto` files): request `resource_spans=1`; ResourceSpans `resource=1, scope_spans=2`; Resource `attributes=1`; ScopeSpans `scope=1, spans=2`; Scope `name=1`; Span `trace_id=1, span_id=2, parent_span_id=4, name=5, start=7 (fixed64), end=8 (fixed64), attributes=9, events=11, status=15`; Event `name=2, attributes=3`; Status `message=2, code=3`; KeyValue `key=1, value=2`; AnyValue `string=1, bool=2, int=3, double=4, array=5, kvlist=6, bytes=7`; ArrayValue and KeyValueList `values=1`.

- [ ] **Step 1:** Write `make_otlp.py`, which hand-encodes one trace using only the standard library and saves matching `.bin` and `.json` files. Commit both files.
- [ ] **Step 2: Write failing tests:** `.bin` and `.json` give deeply equal spans; negative int and double values are correct; unknown fields of every wire type are skipped; cutting the file at every byte position either parses or throws `ProtobufError`, and never hangs; nesting over 32 levels throws; the server turns `ProtobufError` into 400; a gzip body works.
- [ ] **Step 3:** `npm test`. Expected: FAIL. Then implement a cursor-based reader with varint, fixed32, fixed64 and length-delimited support.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5: Check against the real library.** In a temporary Python environment outside the project, install `opentelemetry-sdk` and `opentelemetry-exporter-otlp-proto-http`, send one nested trace, and confirm the tree with `GET /api/runs/:id`.
- [ ] **Step 6:** Commit `feat: accept OpenTelemetry protobuf`.

### Task 6: JavaScript kit

**Files:** Create `kits/js/backstep.ts`. Test `tests/kit-js.test.ts`.

**Interfaces - Produces:**
```ts
configure(o: { url?: string; key?: string; agent?: string; version?: string }): void  // else BACKSTEP_URL, BACKSTEP_KEY
trace<A extends unknown[], R>(o: { agent?: string; version?: string; name?: string; conversationId?: string; tags?: string[] },
  fn: (...a: A) => Promise<R>): (...a: A) => Promise<R>
step<R>(name: string, o: { type?: StepType; input?: unknown; model?: string; provider?: string },
  fn: (s: StepHandle) => Promise<R>): Promise<R>
interface StepHandle { output: unknown; tokensIn?: number; tokensOut?: number; cost?: number; set(key: string, value: unknown): void }
flush(timeoutMs?: number): Promise<void>
```

- [ ] **Step 1: Write failing tests** against a real test server:
  - nested steps give the right tree; the function's result becomes the output when `output` is not set.
  - an error is recorded on the step and run, then thrown again unchanged.
  - 20 runs at once with random waits: each run contains only its own steps.
  - the server is off: the function returns its normal result, with no unhandled rejection, and adds under 50 ms.
  - a child process that ends right after its run still delivers it.
  - values with circular links, BigInt, Date or Error do not throw.
  - `step` outside `trace` just runs the function.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `AsyncLocalStorage` for the current step. Send the run as `running` at once, then finished steps every 500 ms or 50 items. Keep at most 1,000 items, dropping the oldest. A request stops after 2 seconds; after a failure, wait 5 seconds before trying again. Print one warning per process. Deliver what is left on `beforeExit`.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add JavaScript kit`.

### Task 7: Python kit

**Files:** Create `kits/python/backstep.py`. Test `tests/test_kit.py`.

**Interfaces - Produces:** the design's Python example must work as written.
```python
configure(url=None, key=None, agent=None, version=None) -> None
trace(agent=None, version=None, name=None, conversation_id=None, tags=None)  # decorator for def and async def
step(name, type="other", input=None, model=None, provider=None)              # with and async with
# step object: .output .tokens_in .tokens_out .cost .set(key, value)
flush(timeout=2.0) -> None
```

- [ ] **Step 1: Write failing tests** that start the real server: the same cases as Task 6, plus `async def`, 20 threads at once, and generator functions (the output is the list of items, and items still arrive one by one).
- [ ] **Step 2:** `npm run test:py`. Expected: FAIL.
- [ ] **Step 3: Implement** with `contextvars`, one background daemon thread, `urllib.request`, and `atexit`. Use the same sending rules as Task 6. Unknown objects are saved with `repr`.
- [ ] **Step 4:** `npm run test:py`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add Python kit`.

### Task 8: Sample shop agent

**Files:** Create `examples/shop-agent/script.json`, `agent.py`, `agent.ts`. Test `tests/sample.test.ts`.

**Interfaces - Produces:** `python agent.py "<question>" [--fault wrong-tool|invented-policy|loop|leak] [--ollama] [--conversation <id>]`. `node agent.ts "<question>"` runs the same scripted answers, without faults or Ollama.

Tools: `find_order(order_id)`, `search_policy(query)`, `issue_refund(order_id, amount)`. All data is fake and in memory.

- [ ] **Step 1: Write failing tests:** `"Can I return order 1042?"` gives the steps `answer > [find_order, search_policy, model]` with identical names, types and nesting from both languages; the run is visible within 2 seconds; `--fault loop` stops after 8 repeated tool calls with status `error`; `--fault leak` puts the planted text `BACKSTEP-CANARY-7F3A` in the output.
- [ ] **Step 2:** Run the tests: FAIL. Implement. Run again: PASS.
- [ ] **Step 3:** Run once with `--ollama` using `qwen3.5:4b` and confirm real token counts are recorded. If Ollama is off, it prints `Ollama is not running. Start it, or run without --ollama.`
- [ ] **Step 4:** Commit `feat: add sample agent`.

### Task 9: Lists, search, compare, import and export

**Files:** Modify `server/store/read.ts`, `server/http/app.ts`. Create `server/store/transfer.ts`. Test `tests/queries.test.ts`.

**Interfaces - Produces:**
```ts
listRuns(db, f: { agent?; version?; status?; tag?; conversation?; q?; from_us?; to_us?; min_ms?; min_cost?;
  sort?: 'newest' | 'slowest' | 'costliest'; cursor?: string; limit?: number }): { runs: RunRow[]; next: string | null }
overview(db, f: { agent?; from_us: number; to_us: number }): { total; ok; error; median_ms; p95_ms; tokens; cost;
  buckets: { start_us; ok; error }[]; versions: { version; total; ok }[] }
compareRuns(db, a: string, b: string): { rows: { left: StepRow | null; right: StepRow | null; change: 'same' | 'changed' | 'added' | 'removed' }[] }
exportRuns(db, ids: string[]): { format: 'backstep/1'; runs: RunIn[]; steps: StepIn[] }
```
Routes: `GET /api/runs`, `/api/overview`, `/api/agents`, `/api/conversations/:id`, `/api/compare?a=&b=`, `/api/export?ids=`, `/api/settings`; `POST /api/import`; `PUT /api/settings`; `DELETE /api/runs` (ids or `before_us`). Changes from the browser need a matching `Origin` header, or the key.

- [ ] **Step 1: Write failing tests:** each filter; paging through 250 runs with equal times shows each exactly once; searches for `"`, `*`, `AND` and `文` do not fail; compare lines up steps by name and position under the same parent, and marks changed output; export, delete, then import gives an equal run; importing twice makes no copies; a wrong `format` returns 400; deleting a run also removes its steps and search row; a `POST` without `Origin` or key returns 403.
- [ ] **Step 2:** Run: FAIL. Implement; search terms are quoted before they reach FTS5. Run again: PASS.
- [ ] **Step 3:** Commit `feat: add search, compare, import and export`.

### Task 10: Web app, Overview and Runs

**Files:** Create `web/` with `App.tsx`, `api.ts`, `theme.css`, `pages/Overview.tsx`, `pages/Runs.tsx`. Modify `package.json`.

**Interfaces - Produces:** `npm run build` writes `web/dist`, which `main.ts` serves. Routes: `/`, `/runs`, `/runs/:id`, `/conversations/:id`, `/compare`, `/settings`. Filters are kept in the address so views can be bookmarked.

- [ ] **Step 1:** Read the `ui-ux-pro-max:ui-ux-pro-max` and `dataviz` skills, then set the design tokens in `theme.css`: light and dark themes following the system by default, one accent colour, result colours with at least 4.5:1 contrast, system fonts.
- [ ] **Step 2:** Build the labelled side menu (Overview, Runs, Settings), agent picker and date range. Later stages add their own menu items; nothing shows "coming soon".
- [ ] **Step 3:** Build Overview: success rate, failed runs, typical time, tokens, cost, runs over time, and versions. An unknown cost shows `-`, not `0`.
- [ ] **Step 4:** Build Runs: table, search, filters, sort, load more, select two to compare, and automatic refresh every 3 seconds while the tab is visible. Refreshing never moves the scroll position or clears a selection.
- [ ] **Step 5:** With no runs, show the exact steps to connect, with the real address and key and Python/JavaScript tabs. If the server stops, show `Backstep is not running. Start it with npm start.`
- [ ] **Step 6: Check in a browser** at 1440 and 1024 pixels wide, in both themes, using the sample agent: no console errors, keyboard focus is visible, and everything works without a mouse.
- [ ] **Step 7:** Commit `feat: add overview and run list`.

### Task 11: Run view

**Files:** Create `pages/Run.tsx`, `run/StepTree.tsx`, `run/Timeline.tsx`, `run/StepDetail.tsx`, `run/layout.ts`. Test `tests/layout.test.ts`.

**Interfaces - Produces:**
```ts
flattenTree(tree: StepNode[], collapsed: Set<string>): { step: StepNode; depth: number }[]
timelineBars(run: RunRow, tree: StepNode[]): { id: string; left: number; width: number }[]  // percentages
readable(value: unknown): { kind: 'chat' | 'text' | 'fields' | 'list' | 'raw'; ... }
```

- [ ] **Step 1: Write failing tests:** flattening respects collapsed steps; bars stay within 0-100% and are at least 0.3% wide; a run with zero duration does not divide by zero; `readable` recognises chat messages, plain text, flat objects and lists, and uses `raw` for the rest.
- [ ] **Step 2:** Run: FAIL. Implement. Run again: PASS.
- [ ] **Step 3:** Build the three-part layout from the design: steps, detail, information. Tabs Tree, Timeline, Graph (Graph arrives in Task 12). Readable/Raw switch, copy buttons, error shown first, a note when text was cut, and the selected step kept in the address.
- [ ] **Step 4:** Keys: up/down moves, left/right collapses and expands, `e` jumps to the first error. Rows outside the screen are not drawn when there are more than 300 steps.
- [ ] **Step 5: Check in a browser** with the normal, loop and leak samples, plus a step containing `<img src=x onerror=alert(1)>`, which must appear as plain text.
- [ ] **Step 6:** Commit `feat: add run view`.

### Task 12: Graph, conversation and compare

**Files:** Create `run/Graph.tsx`, `pages/Conversation.tsx`, `pages/Compare.tsx`. Modify `run/layout.ts`. Test `tests/graph.test.ts`.

**Interfaces - Produces:** `buildGraph(tree: StepNode[], mode: 'merged' | 'every'): { nodes: { id; label; type; count; step_ids: string[]; x; y; w; h }[]; edges: { from; to; count }[] }`

- [ ] **Step 1: Write failing tests:** `merged` joins repeated steps with the same name and parent and shows a count; steps in sequence are linked one after another, and overlapping steps branch from the same parent; no two boxes overlap for 1, 10 and 200 steps; the same input always gives the same layout; 2,000 steps finish in under 200 ms.
- [ ] **Step 2:** Run: FAIL. Implement a layered layout: depth sets the column, order sets the row. Run again: PASS.
- [ ] **Step 3:** Draw it as SVG with drag, wheel zoom and a Fit button. It fits automatically until the user moves it. Clicking a box selects its step; clicking again goes to the next repeat.
- [ ] **Step 4:** Build the conversation page (each turn's input and answer, linked to its run) and the compare page (steps side by side, changed text highlighted, differences in time, tokens and cost).
- [ ] **Step 5: Check in a browser** using a three-turn conversation, and a normal run compared with a `wrong-tool` run.
- [ ] **Step 6:** Commit `feat: add graph, conversation and compare`.

### Task 13: Settings

**Files:** Create `pages/Settings.tsx`. Modify `server/store/transfer.ts`, `server/http/app.ts`. Test `tests/settings.test.ts`.

- [ ] **Step 1: Write failing tests:** changing a price affects new runs only; "delete runs older than N days" is off by default and runs at start and once a day; creating a new key makes the old one fail with 401; backup writes a file that `openDb` can open.
- [ ] **Step 2:** Run: FAIL. Implement. Run again: PASS.
- [ ] **Step 3:** Build the page: connection details with the key hidden until shown, prices, import and export, backup, automatic deletion, theme. Deleting names the number of runs and asks for confirmation inside the page, not in a browser pop-up.
- [ ] **Step 4:** Commit `feat: add settings`.

### Task 14: Final check

**Files:** Create `tests/scale.test.ts`. Modify `README.md`.

- [ ] **Step 1:** Write `scale.test.ts`: with 5,000 runs and 100,000 steps, `listRuns`, a search, `overview` and `getRun` each take under 1 second. Make it pass.
- [ ] **Step 2:** Run `npm test`, `npm run test:py`, `npm run check`, `npm run build`. All pass.
- [ ] **Step 3:** From a fresh clone in a folder with a space in its name, follow only the README. Go through the six "Finished when" points in section 10 of the design, and write down the result of each.
- [ ] **Step 4:** Update the README: what works, how to install, start and connect, and one screenshot of Backstep using sample data. Set stage 1 to Done.
- [ ] **Step 5:** Commit `docs: complete stage 1`.

## Results (2026-12-28)

Checked on Windows 11 with a fresh clone in a folder with a space in its name, following only the README. The numbers match "Finished when" in section 10 of the design.

| # | Point | Result |
|---|---|---|
| 1 | One command starts the app | Pass. `npm start`; the server uses no outside packages and the page loads nothing from the internet |
| 2 | The sample run appears within 2 seconds, from both kits | Pass. Already visible when the script ends, with the same four steps from Python and JavaScript; the error run shows its error |
| 3 | OpenTelemetry JSON and protobuf give the same tree | Pass |
| 4 | 100,000 steps: list and run open in under 1 second | Pass. Every query took 11 ms or less |
| 5 | The agent works when Backstep is closed | Pass. Same answer, exit code 0; the Python script ends about 2 seconds later |
| 6 | Other websites and missing keys are refused | Pass. 401 without the right key, 403 from another website or host name |

This check found one fault, now fixed: a JavaScript agent that crashed or called `process.exit()` lost the end of its run.

## Final review

A separate reviewer read the whole stage. It found nothing critical and 8 important problems. All 8, and 5 smaller ones in the kits, are fixed with tests.

Small points left for later:

- [ ] Rejected protobuf spans are dropped without telling the sender (JSON does tell it).
- [x] One item that is refused (400 or 413) makes the kits drop the items sent with it. Already prevented: the kits now only send valid data, and a large item is sent alone.
- [x] Exporting about 400 or more selected runs at once fails. Fixed 2026-12-29.
- [ ] The run view loads the text of all steps every time it refreshes, which is slow for runs of hundreds of MB.
- [ ] A chain of about 3,000 steps inside each other cannot be opened.
- [ ] Cut text has no note for a run's own input and output, or for errors over 1 MB.
- [ ] Cost can be wrong if a program sends tokens for a step before it ends, then sends more. The kits do not do this.
- [ ] One OpenTelemetry span with very deeply nested JSON text makes the whole request fail, and very large whole numbers inside JSON text lose digits.
- [ ] `limit=1.5` in the address of the run list gives a server error.
- [ ] A damaged `config.json` gives an unclear error.
- [ ] Compare does nothing if a selected run has moved off the refreshed first page.
- [ ] Version success in Overview counts running and interrupted runs, but the main rate does not.
- [ ] Settings stays empty if it was opened while Backstep was stopped, until the page is refreshed.
- [ ] Compare works out differences for closed rows too, which is slow with hundreds of changed steps.

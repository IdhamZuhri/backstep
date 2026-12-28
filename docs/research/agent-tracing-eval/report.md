# Similar app research: a friendly tool to trace, evaluate and fix AI agents

Date: 2026-12-27 | Country: any | Platform: web app with a small connector (assumed)

**How to read this:** "Seen" means I saw it in code, official docs or a published screen. "Guess" means it is my inference. I had no accounts, so screens come from each product's own docs, not from hands-on use.

> **Direction decided 2026-12-27 (replaces section 8 and the "Our app" column in section 5):** the user chose a complete professional toolkit for personal use, to test an AI agent they will build later. It should cover tracing, evals, prompts, security and monitoring. The n8n and non-technical focus is dropped. Sections 3-7 remain valid as reference.

## 1. Summary

- Tracing, evals and AI-suggested fixes **already exist** and are done well for technical teams. Building "a simpler LangSmith" for everyone would mean competing with large, funded products.
- All five tools assume that **someone technical connects the agent first**, and most show results in technical words.
- The clearest gap I found is **people who build agents without code, especially in n8n**. Langfuse's n8n request has 412 votes, and Opik's n8n tracing does not work with n8n Cloud.
- n8n's official API can provide the full data of each run, including on paid n8n Cloud plans. So an app could connect with **a pasted key instead of code**.
- **Recommended direction:** a plain-language "health check" for no-code AI agents, starting with n8n: connect, see what went wrong, get a suggested fix, prove it worked.

## 2. The idea

**Problem:** people run AI agents but cannot easily see what the agent did, whether it was good, or what to change.

**Audience:** people who own or manage an agent but do not write code. Professionals should still find it credible.

**Assumptions:** web app; suggests fixes and the user approves them; any country; English first.

## 3. Candidates

Stars and prices checked 2026-12-27.

| App | Type | Platform | Price | Popularity | Shortlisted? Why |
|---|---|---|---|---|---|
| [LangSmith](https://www.langchain.com/pricing) | Direct | Web | Free; $39/seat/month | Not found | Yes: professional benchmark |
| [Langfuse](https://github.com/langfuse/langfuse) | Direct, open source | Web, self-host | [Free; $29; $199/month](https://langfuse.com/pricing) | 39.1k stars | Yes: open structure |
| [Confident AI](https://www.confident-ai.com/pricing) | Direct | Web | Free; $200; $2,000/month | [DeepEval](https://github.com/confident-ai/deepeval): 20.5k stars | Yes: closest match |
| [Opik](https://github.com/comet-ml/opik) | Direct, open source | Web, self-host | [Free; $19/month](https://www.comet.com/site/pricing/) | 23.7k stars | Yes: helps with fixes |
| [Promptfoo](https://github.com/promptfoo/promptfoo) | Direct, open source | Command line, local web | [Free community version](https://www.promptfoo.dev/pricing/) | 28.9k stars | Yes: testing |
| [Braintrust](https://www.braintrust.dev/pricing) | Direct | Web | Free; $249/month | Not found | No: overlaps |
| [Phoenix](https://github.com/Arize-ai/phoenix) | Direct | Web, self-host | Not checked | 12.8k stars | No: overlaps with Langfuse |
| [MLflow](https://github.com/mlflow/mlflow) | Direct, open source | Self-host | Not checked | 30.6k stars | No: too broad |
| [LangWatch](https://github.com/langwatch/langwatch) | Direct, open source | Web, self-host | Not checked | 5.1k stars | No: overlaps |
| [EvalDesk](https://github.com/ramandagar/EvalDesk) | Direct, open source | Self-host | Free | Not checked | Brief look |
| [AgeniusDesk](https://github.com/Mfrostbutter/ageniusdesk-ce) | Niche, open source | Self-host | Free | 32 stars | Found late: see section 7 |
| [n8n's own tools](https://docs.n8n.io/build/integrate-ai/test-and-improve-ai-workflows/understand-why-to-test.md) | Indirect | Inside n8n | Depends on plan | Not checked | Brief look |

## 4. App studies

### LangSmith ([docs](https://docs.langchain.com/langsmith/observability-quickstart))

*LangSmith trace view: `screenshots/langsmith-trace-real.jpg` (local copy, not published)*

- **For whom / main promise:** engineering teams who want full visibility of an agent, from testing to live use.
- **Core features:** traces, conversations, offline and online evals, review queues, alerts, and **Engine**, which reads traces and [recommends fixes](https://docs.langchain.com/langsmith/engine-recommendations).
- **Structure (Seen in the screen):**
  ```text
  Workspace > Agent
    Tracing (Threads | Traces | Runs) > run list > step tree > details
    Evaluators, Automations, Insights, Engine
    Datasets, Annotation queues
  ```
- **Main user flow (6 steps):** create account > create LangSmith key > get AI provider key > add code > run agent > open trace.
- **UI:** dense three-panel layout; about 20 icons without labels in the left bar; blue on white; small text.
- **UX:** smooth for engineers. For others it is hard: a simple "hi" shows nine nested steps with names such as `AnthropicPromptCachingMiddleware`. A newer "Messages" view hides some of this.
- **Fixes:** each Engine recommendation has a diagnosis, evidence, severity and a proposed fix. The main action is a code pull request, with "Copy as prompt" as an option. An admin must turn Engine on first.
- **Pricing:** free up to 5,000 basic traces a month with 1 seat; then $39 per seat plus usage.
- **Technology:** Python, TypeScript and Java kits (Seen). Backend: not found.
- **Data model:** conversation (thread) > trace > run (Seen).
- **Praised for:** easy setup inside LangChain, its own framework ([ZenML comparison](https://www.zenml.io/blog/langfuse-vs-langsmith)).
- **Complaints:** steep learning curve ([G2](https://www.g2.com/products/langsmith/reviews)); a dense interface for small teams ([Gartner](https://www.gartner.com/reviews/market/ai-engineering-platforms/vendor/langchain/product/langsmith)); cost grows with use. I read these through search summaries because the review sites block automated reading. Low sample sizes.
- **Lesson for our app:** copy the logic of diagnosis > evidence > fix. Change the final action from "open a pull request" to steps anyone can follow.

### Langfuse ([docs](https://langfuse.com/docs))

*Langfuse experiment comparison: `screenshots/langfuse-experiment.jpg` (local copy, not published)*

- **For whom / main promise:** engineering teams who want an open platform they can host themselves.
- **Core features:** tracing, sessions, prompt management, evals, datasets, experiments, dashboards, review queues, AI gateway.
- **Structure (Seen in code):** `web` (the app), `worker` (background jobs), `ai-gateway`, `packages/shared` (database models).
- **Main user flow (5 steps):** create account > create keys > add code, or ask a coding agent to do it > run agent > open trace.
- **UI:** clean tables with a side panel for details, coloured score changes, keyboard shortcuts.
- **UX:** good side-by-side comparison. Weak for beginners: raw JSON in the list, scores such as `1.0000`, and terms such as "observation" and "dataset run item".
- **Pricing:** free for 50,000 units a month and 2 users; then $29 a month.
- **Technology (Seen in [docker-compose.yml](https://github.com/langfuse/langfuse/blob/main/docker-compose.yml)):** six kinds of service: web, worker, gateway, Postgres 17, ClickHouse, Redis and MinIO file storage. MIT licence except the `ee` folders. Owned by [ClickHouse](https://langfuse.com/blog/joining-clickhouse) since January 2026.
- **Data model (Seen in [schema.prisma](https://github.com/langfuse/langfuse/blob/main/packages/shared/prisma/schema.prisma)):** Project, Prompt, Dataset, DatasetItem, DatasetRuns, ScoreConfig, Evaluator, EvaluationRule, AnnotationQueue, Comment, Dashboard, Monitor. Steps are stored as [observations grouped by trace and session](https://langfuse.com/docs/observability/data-model).
- **Praised for:** open source, works with any framework, clear pricing ([developer review, by the maker of a rival](https://dev.to/soufian_azzaoui_85ea1c030/i-tried-langsmith-langfuse-helicone-and-phoenix-heres-what-each-gets-wrong-2cjk)).
- **Complaints:** no native n8n tracing ([412 votes, 47 comments, open since November 2024](https://github.com/orgs/langfuse/discussions/4397)); filters not working as expected ([15 reactions](https://github.com/langfuse/langfuse/issues/11874)); a painful self-hosted upgrade ([comment](https://news.ycombinator.com/item?id=46656836)).
- **Lesson for our app:** its data model is a good reference. Its infrastructure is far too heavy for a first version; one Postgres database is enough.

### Confident AI ([docs](https://www.confident-ai.com/docs))

*Confident AI traces page: `screenshots/confident-trace.jpg` (local copy, not published)*
*Confident AI evaluators: `screenshots/confident-evaluators.jpg` (local copy, not published)*

- **For whom / main promise:** engineers, testers, product managers and experts improving AI quality together.
- **Core features:** tracing, 50+ metrics, no-code evals (paid), review queues, sentiment and topic signals, alerts, security tests, and [Failure Modes](https://www.confident-ai.com/docs/llm-tracing/features/failure-modes): named problems with evidence, impact and a suggested fix.
- **Structure (Seen in the screen):**
  ```text
  Observe: Traces, Spans, Threads, Users
  Monitor: Signals, Drift
  Configure: Alerts, Workflows, Model costs
  Evals: Collections, Datasets, Test runs
  Annotate: Queues, Error analysis
  ```
- **Main user flow, [no-code evals](https://www.confident-ai.com/docs/llm-evaluation/no-code-evals/quickstart) (4 steps):** create a collection of evaluators > create a dataset > run > view results. In the quickstart you paste the AI's answer by hand; live use needs the app connected first.
- **UI:** the cleanest of the five; on/off switches for each check; summary cards above the table; warm grey background.
- **UX:** the best for non-technical users. Still asks them to understand "faithfulness", "goldens", "threshold 0.7" and "sampled at 0.25".
- **Pricing:** no-code evals are listed from the $200/month plan.
- **Technology:** Python and TypeScript tracing kit based on OpenTelemetry, the open standard for traces (Seen). Backend: not found. No n8n page in its docs index.
- **Data model:** thread > trace > span; datasets contain "goldens" (Seen in docs).
- **Praised for:** Not found from independent sources.
- **Complaints:** about its open-source library DeepEval: pushes users to the paid platform ([16 reactions](https://github.com/confident-ai/deepeval/issues/1417)); evals fail when the judging AI returns badly formatted output ([10 reactions, 17 comments](https://github.com/confident-ai/deepeval/issues/929)).
- **Lesson for our app:** this is the strongest rival for "friendly". Copy the short list of named problems and the simple switches. Win on easier connection, plainer words and a lower price.

### Opik ([docs](https://www.comet.com/docs/opik/))

*Opik trace with Ollie: `screenshots/opik-ollie-trace.jpg` (local copy, not published)*
*Opik expert review view: `screenshots/opik-expert-review.jpg` (local copy, not published)*

- **For whom / main promise:** go from "something looks wrong" to "fixed and won't come back".
- **Core features:** tracing, test suites, review queues, prompt optimisation, alerts, and **[Ollie](https://www.comet.com/docs/opik/ollie)**, an AI helper that explains a trace, suggests a change and turns it into a test.
- **Structure (Seen in the screen and code):**
  ```text
  Observability: Logs, Dashboards
  Evaluation: Experiments, Datasets, Test suites, Annotation queues
  Prompt engineering: Playground
  Optimization: Studio, Agent configuration, Sandbox
  Production: Online evaluation, Alerts
  ```
- **Main user flow (5 steps):** create account > install kit > configure with key > add code > open trace.
- **UI:** labelled menu in clear groups; step tree, details, flow diagram and chat on one screen. Powerful, but crowded.
- **UX:** Ollie's answer is clear: it named the exact instruction that caused a short reply and suggested new wording. [Expert review](https://www.comet.com/docs/opik/evaluation/annotation_queues) can show a case as a readable page instead of code, but someone must build that page as HTML.
- **Pricing:** free self-hosted; free cloud with 25,000 steps a month; $19 a month.
- **Technology (Seen in [code](https://github.com/comet-ml/opik/tree/main/apps)):** separate frontend, main backend, Python backend, guardrails and sandbox services. Apache-2.0 licence.
- **Data model:** thread > trace > span, plus test suites, experiments and feedback scores (Seen in docs).
- **Praised for:** Not found from independent sources.
- **Complaints:** [n8n tracing is for self-hosted n8n only](https://www.comet.com/docs/opik/integrations/n8n), "not compatible with n8n Cloud"; n8n support was its [second most-voted request](https://github.com/comet-ml/opik/issues/1587) (8 reactions, now closed).
- **Lesson for our app:** the best model for our main loop: explain > suggest > approve > test. The readable case page is how every run should look by default, without anyone building it.

### Promptfoo ([docs](https://www.promptfoo.dev/docs/intro/))

*Promptfoo results: `screenshots/promptfoo-viewer.jpg` (local copy, not published)*

- **For whom / main promise:** developers who want repeatable tests and security checks.
- **Core features:** test cases, comparison across prompts and models, security testing, automatic checks before release.
- **Structure (Seen in code):** command line, local web app (`eval-creator`, `eval`, `history`, `prompts`, `datasets`, `redteam`), a test engine and provider connectors.
- **Main user flow (5 steps):** install with a command > set key > write a settings file > run > open results. A browser-based setup exists, but it starts from a command.
- **UI:** a spreadsheet-like grid with green PASS and red FAIL labels and a pass rate at the top of each column.
- **UX:** pass/fail with a written reason is the easiest result to understand of all five. Thumbs up and down work directly in the table. Setup is not for non-technical users.
- **Pricing:** free community version. [Now part of OpenAI](https://www.promptfoo.dev/blog/promptfoo-joining-openai/); still MIT licensed.
- **Technology (Seen):** TypeScript, runs on your own computer. It can [send tests to an n8n webhook](https://www.promptfoo.dev/docs/providers/n8n/).
- **Data model:** eval > prompts x providers x test cases > results (Seen in docs).
- **Praised for:** useful when comparing prompts and test results ([comment](https://news.ycombinator.com/item?id=51007089)).
- **Complaints:** no report comparing a run with a previous one ([11 reactions, open since 2024](https://github.com/promptfoo/promptfoo/issues/1395); the web viewer now has a Compare action); many dependencies ([7 reactions](https://github.com/promptfoo/promptfoo/issues/7254)).
- **Lesson for our app:** show Pass or Fail with a reason, never a bare score. "Before and after" must be a main screen.

## 5. Comparison

| Feature | LangSmith | Langfuse | Confident AI | Opik | Promptfoo | Our app |
|---|---|---|---|---|---|---|
| See each step of a run | Yes | Yes | Yes | Yes | Limited | **Must** |
| Steps in everyday words | Partly | No | Partly | Via Ollie | No | **Must** |
| Connect without technical setup | No | No | No | No | No | **Must** |
| Works with n8n Cloud | Not found | Workarounds | Not found | No | Testing only | **Must** |
| Automatic quality checks | Yes | Yes | Yes | Yes | Yes | **Must** |
| Problems grouped and named | Yes | Partly | Yes | Partly | No | **Must** |
| Suggested fix | Yes | Not found | Yes | Yes | No | **Must** |
| Fix usable without code | Partly | No | Partly | Partly | No | **Must** |
| Test before and after | Yes | Yes | Yes | Yes | Yes | **Must** |
| Expert review queue | Yes | Yes | Yes | Yes | Basic | Later |
| Alerts | Yes | Yes | Yes | Yes | No | Later |
| Custom dashboards | Yes | Yes | Yes | Yes | No | Later |
| Security testing | Not checked | Not checked | Yes | Guardrails | Yes | No, for now |
| AI gateway | Not checked | Yes | No | Yes | No | No |

## 6. Shared patterns

- **Same hierarchy everywhere:** conversation > run > step. Keep it, but use everyday names.
- **Same screen layout:** list on the left, details on the right, steps as a tree.
- **Same improvement loop:** collect > check > group problems > fix > retest.
- **Industry moving to AI helpers:** LangSmith Engine, Opik's Ollie and Confident AI's Failure Modes all explain problems and suggest fixes.
- **Setup by coding agent:** Langfuse, LangSmith and Opik now let tools like Claude Code add tracing. Helpful, but only for people who have the agent's code.

## 7. Gaps

| Gap | Evidence | Why it may still be open | Confidence |
|---|---|---|---|
| Tracing and evals for n8n without code, including n8n Cloud | Langfuse: 412 votes and only workarounds. Opik: self-hosted only. Several [n8n community threads](https://community.n8n.io/t/capturing-n8n-flows-with-observability-evaluations-platforms-like-langfuse-comet-opik-etc/75764) on the topic | Big tools serve developers. n8n's own tracing is [still in preview](https://docs.n8n.io/deploy/host-n8n/keep-n8n-running/trace-executions-with-opentelemetry.md) | **High** that it exists; medium on willingness to pay |
| Results in everyday words | Screens in section 4; LangSmith learning-curve reviews | Technical users want detail; simplifying without hiding problems is hard | Medium |
| Fixes that a non-coder can apply | LangSmith's main action is a pull request; Ollie edits source files | Their users have code | Medium |
| Affordable no-code evals | Confident AI lists them from $200/month | Checks use paid AI calls, so running costs are real | Medium |

**Can it be built?** Yes, on current evidence. n8n's API is available on [n8n Cloud Starter, Pro and Enterprise and all self-hosted editions, but not the free trial](https://docs.n8n.io/connect/n8n-api/authentication.md). It can return [detailed execution data](https://docs.n8n.io/connect/n8n-api/build-and-run/executions.md) for each run, using a key limited to reading runs. Workflows that hide their data need an extra permission (`execution:reveal`). I have not tested this on a real n8n account.

**Risks**
- **n8n could close the gap itself.** It already has [metric-based evaluations](https://docs.n8n.io/build/integrate-ai/test-and-improve-ai-workflows/use-metrics-to-measure-quality.md), limited to one workflow on Starter and free self-hosted plans, but users build the test themselves.
- **Small rivals exist.** [AgeniusDesk](https://github.com/Mfrostbutter/ageniusdesk-ce) monitors n8n errors using a URL and key, aimed at people running many n8n instances. [OverseeX](https://community.n8n.io/t/how-are-you-testing-ai-agents-in-n8n-today/257192) announced early-access agent testing for n8n. I did not test either.
- **Private data.** Agent runs can contain customer details, so we need masking, limited storage time and encrypted keys from day one.
- **AI judges make mistakes.** Users must be able to disagree with a result.

## 8. Proposed direction

**"A health check for your AI agent, in plain language."** Start with n8n, and design the inside so other agent types can be added later.

- **Keep:** the conversation > run > step structure; pass/fail with a reason; grouped problems; explain > suggest > approve > retest.
- **Improve:** connection (paste a link and key), wording, and one clear next action on every screen.
- **Skip:** AI gateway, custom dashboards, security testing, team permissions, voice. They serve larger technical teams.
- **Add:** a readable story of each run, fixes with copy-and-paste steps for n8n, and a before/after proof.

**Everyday names**

| Industry term | Our word |
|---|---|
| Trace | Run |
| Span / observation | Step |
| Evaluator / metric | Check |
| Dataset / goldens | Test examples |
| Faithfulness | Sticks to the facts |
| Experiment | Before and after |

**First version (5 features)**
1. Connect n8n with a link and an API key, and import recent runs.
2. Show each run as a readable story, with technical details hidden until asked for.
3. Run 4-5 ready-made checks: finished the task, stuck to the facts, used the right tool, stayed polite, ran without errors.
4. Group failures into named problems, each with a suggested fix and steps to apply it.
5. Rerun the same examples and show before and after.

**Screen map**
```text
Home (agent health, top 3 problems, one next action)
|- Problems > Problem (what happened, examples, suggested fix, "I applied it")
|- Runs > Run story (steps, checks, thumbs up/down, technical details)
|- Tests > Before and after
|- Settings (connection, checks, privacy)
```

**Main flow**
1. Paste n8n link and key.
2. Choose the agent.
3. See its health and top problems.
4. Open a problem and read the suggested fix.
5. Apply the fix in n8n.
6. Press "Test again" and see before and after.

Step 6 depends on the workflow being safe to rerun. Agents that send real emails or change real data need a test mode; this must be solved in the design.

**Likely technology (my suggestion):** one web app, one Postgres database and one background job for imports and checks. Store data in a format compatible with OpenTelemetry, so custom-code agents can connect later.

## 9. Open questions

- **For you:** start with n8n users, or another type of agent?
- Is this a study project, a portfolio piece or a product to sell?
- Who pays for the AI used by the checks: the app, or users with their own key?
- **Check with 3-5 real n8n users:** how do they find out today that an agent gave a bad answer? Would they share a read-only key? What would they pay?

## 10. Sources and limits

Sources are linked beside each claim. Limits of this study:
- No hands-on testing; Langfuse's demo and the other products need accounts.
- G2 and Gartner reviews were read only through search summaries; Reddit was not covered.
- Votes and reactions show interest, not market size.
- "Not found" in the comparison means not in the pages I read; the feature may still exist.
- Screenshots belong to their owners, so they are kept locally and not published. Do not reuse them in the app.

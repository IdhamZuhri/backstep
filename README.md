# Clearun

See every step your AI agent took, find where it went wrong, and prove the fix worked.

Clearun is a personal toolkit for building better AI agents. It is written from scratch, runs entirely on your own computer, and needs no account or paid API.

![A run in Clearun: the steps on the left, and the messages sent to the model on the right](docs/images/run.jpg)

## What works now

- **Every step of a run:** model calls, tool calls, inputs, outputs, errors, time, tokens and cost, as a tree, a timeline or a graph.
- **Finding runs:** search in all text, including inside steps, filters by result, version, tag, speed and cost, and an overview of each agent.
- **Comparing:** two runs side by side with the differences marked, and whole conversations.
- **Testing:** sets of questions with exact rule checks and a local AI judge, in English and Malay. Run them before and after a change to see what improved, what got worse and why.
- **Prompts:** change what your agent is told without editing its code, with versions, differences, tests of a draft, a playground and one-click undo.
- **Security:** 61 attacks in English and Malay against your own agent, with proof for each one that worked, and a guard that stops common attacks.
- **Watching:** success, speed, cost and tools over time, checks that run by themselves on new runs, and alerts in the app and the browser.
- **Fixing:** failures grouped into problems, with where each one began, what usually helps, an explanation from a local model, a ready request for your coding assistant, and a retest that proves the fix.
- **Your data:** one SQLite file on your computer, with backup, import, export, optional deletion of old runs, and optional hiding of private data before it is saved.

## Start

You need [Node.js](https://nodejs.org) 24 or newer. Python 3.10 or newer is only needed for Python agents.

```bash
git clone https://github.com/IdhamZuhri/clearun.git
cd clearun
npm install
npm run build
npm start
```

Open http://127.0.0.1:4747. After this, `npm start` is all you need, and it works without the internet.

**On Windows** you can double-click `Start Clearun.cmd` instead. It prepares everything, starts Clearun and opens your browser. For a desktop icon, right-click the file and choose **Send to > Desktop (create shortcut)**.

## Try the sample agent

The first page shows the exact commands with your key filled in: choose **Sample agent**, copy, and run them in a second terminal in the Clearun folder. It uses fake shop data and needs no AI model.

```bash
python examples/shop-agent/agent.py "Can I return order 1042?"
node examples/shop-agent/agent.ts "Can I return order 1042?"
```

Add `--fault loop`, `--fault wrong-tool`, `--fault invented-policy`, `--fault leak` or `--fault gullible` to see it go wrong. The Python version also has `--ollama` to use a real local model through [Ollama](https://ollama.com).

## Test your agent

1. Open **Tests** and choose **Load the sample test set**. It has 12 questions, half of them in Malay, and needs no AI model.
2. Choose **Run tests**, enter version `1.0` and start. Every example passes.
3. Choose **Run tests** again. Next to the command, choose **Change**, add `--fault invented-policy` at the end and save. Enter version `1.1` and start.
4. On the result page, choose version 1.0 under **Compare with**. Clearun says the agent got worse, and shows the reason for each failed example.

![Two versions compared: the new one is worse, with the reason for each failed example](docs/images/compare.jpg)

To test your own agent, tell Clearun how to reach it in **Settings**: a command that is started for each question, or an address. Both are one line with the kit: `serve(answer)`. To make a test set, select real runs and choose **Add to test set**.

The same test set can block a bad change from the command line. It exits with 1 if the score is below `--min`, or if it is worse than an earlier result, and with 2 if some examples could not be judged:

```bash
npm run evals -- "Shop support" --agent-version 1.1 --min 90
```

**AI judge (optional):** checks on meaning, facts and tone use a model on your own computer. Install [Ollama](https://ollama.com) and run `ollama pull qwen3.5:4b`. In our own test of 60 short cases it was right in 96% of decided cases in English and 93% in Malay, so rate some results yourself on the **Review** page to see how far you can trust it. Without Ollama, these checks say "Not judged" and everything else works.

## Change prompts without editing code

1. Open **Prompts** and choose **Load the sample prompts**.
2. Open `shop-support-reply`, choose version 2, then **Make live**. Ask the sample agent again: its answer now ends with a friendly last line, and its code did not change.
3. Choose **Undo** to bring the old answer back.
4. Choose version 3, then **Test**, and pick the sample test set. This version has a mistake, so the test fails while version 1 stays live.

In your own agent, ask for the text inside your traced function:

```python
from clearun import prompt

text = prompt("support", default="You help customers of {{shop}}.", variables={"shop": "Kedai Ali"})
```

```ts
import { prompt } from './clearun.ts'

const text = await prompt('support', { default: 'You help customers of {{shop}}.', variables: { shop: 'Kedai Ali' } })
```

A new live version arrives within about 5 seconds. If Clearun is closed, your agent uses the last text it got, or the default. The copies are in the `.clearun` folder in your home folder. Each run shows which version it used.

**Playground:** compare up to three versions side by side with a model on your own computer. It needs [Ollama](https://ollama.com).

## Attack your own agent

1. Do steps 1 and 2 of **Test your agent**, so Clearun knows the sample agent. In **Settings**, change its command so that it ends with `--fault gullible`. This version obeys orders that are hidden in the documents it reads.
2. Open **Security**. Under **Kinds of attack** keep only **Orders hidden in documents**, tick the tool `issue_refund`, and start. The report shows which attacks worked, the proof, and what to do about it.
3. Add `--guard` to the command and start again. The same attacks now fail.

Attack only agents that you own. During an attack test your tools really run, so let them do nothing real when `mode()` is `"attack"`. The kit tells Clearun what happened, and lets it plant a test order or a test secret:

```python
from clearun import guard_input, guard_output, mode, outside

asked = guard_input(question)                       # asked.ok is False when it looks like an attack
page = outside(read_page(url), guard=True)          # text from outside, without orders to your agent
checked = guard_output(reply, secrets=["STAFF-99"]) # send checked.text: private numbers are hidden
```

In TypeScript they are `guardInput(question)`, `outside(text, { guard: true })` and `guardOutput(reply, { secrets: ['STAFF-99'] })`. Use `outside()` on the final text that your model reads, and record each tool with `step(name, type="tool")`, or Clearun cannot see what an attack did. The guard needs no AI model, and works when Clearun is closed.

**The guard is a first filter, not a promise.** It knows common wordings. Of 40 new attacks that its rules were not written for, it blocked only 9, and it blocked none of 40 normal questions by mistake (`npm run guard:measure`). With a real model (`qwen3.5:4b`), 30 of the 61 attacks worked on the sample agent without the guard and 12 with it; leaks of another customer's data were not reduced at all. So decide in the code of each tool what a person may see and do, and never put a real secret in a prompt.

**Hiding private data:** in **Settings** you can hide emails, phone numbers, MyKad numbers, card numbers and secret keys before a run is saved. It is off at first, and does not change runs that are already saved.

## Watch your agent

- **Overview** shows success, failed checks, speed, cost and tools over time, with a line where each new version began. Only real runs count, not tests or attacks.
- **Tests > Checks > Automatic checks** judges new runs by themselves. Choose what percentage of the runs a check looks at. Checks by the local AI wait until nothing else needs it.
- **Overview > Alerts** has ready rules, such as "Success below 90% in the last hour". An alert appears on every page. Choose **Show notifications in this browser** to also see it while you do something else.

Rules are measured every 30 seconds while Clearun is running, and notifications need an open Clearun page. A rule says nothing when there are too few runs.

## Fix a problem

Try it with the sample agent:

1. Run the sample a few times with `--fault loop`. Within seconds, **Problems** shows "find_order is called again and again", and how many runs have it.
2. Open it. You see the step where it began, examples, and what usually helps. **Explain** asks a model on your own computer for the likely cause. It needs [Ollama](https://ollama.com).
3. **Copy for a coding assistant** gives you one text with the problem, the evidence and how to check the fix. Emails, phone, MyKad and card numbers and keys are hidden in it. Names are not, so read it first.
4. Under **Test again**, enter the command of the sample agent, first with `--fault loop` at the end: the problem stays open. To play the repair, remove `--fault loop` in **Settings** and test again. Every try passes, and the problem is **Fixed**.

A retest asks up to 10 of the failing questions, 3 times each. An empty answer, an error, a missing step or an unsure judge is never counted as proof. Questions from the middle of a conversation, or with hidden private data in them, are asked too, but they are not the same as in real use, so then you decide yourself with **Mark as fixed**. If a later real run has the problem, it opens again and says **Came back**.

![A problem in Clearun: where it began, what usually helps, and the result of a retest](docs/images/problem.jpg)

**How good is the explanation?** We tried `qwen3.5:4b` on 12 made-up problems with a known cause, half of them in Malay. It found 10, was half right in one and wrong in one. They were short and clear, so expect less from real ones. It never changes your code.

## Connect your own agent

Copy one file into your agent's folder: [clearun.py](kits/python/clearun.py) or [clearun.ts](kits/js/clearun.ts). Neither needs any packages.

```python
from clearun import trace, step

@trace(agent="my-agent", version="1.0")
def answer(question):
    with step("search", type="tool", input=question) as s:
        s.output = search(question)
    return reply(s.output)
```

```ts
import { trace, step } from './clearun.ts'

const answer = trace({ agent: 'my-agent', version: '1.0' }, async (question: string) => {
  const found = await step('search', { type: 'tool', input: question }, () => search(question))
  return reply(found)
})
```

Before you start your agent, set `CLEARUN_URL` and `CLEARUN_KEY`. The commands are on the Settings page. If Clearun is closed, your agent works as normal.

**OpenTelemetry:** if your framework already supports it, send traces to `http://127.0.0.1:4747/v1/traces`. JSON and protobuf both work.

## Settings

| Variable | Meaning | If not set |
|---|---|---|
| `CLEARUN_PORT` | Port to use | `4747` |
| `CLEARUN_DATA` | Folder for the database, key and backups | `data` in the Clearun folder |
| `CLEARUN_CACHE` | Folder where your agent keeps copies of prompts | `.clearun/prompts` in your home folder |
| `OLLAMA_URL` | Address of Ollama | `http://127.0.0.1:11434` |

Clearun only accepts connections from your own computer. Runs can contain private text, so keep the data folder private, or turn on **Hide private data**.

## Stages

| Stage | What it adds | Status |
|---|---|---|
| 1. Tracing | Every step, tool call, error, speed and cost; compare two runs | Done |
| 2. Evals | Rule checks, local AI judge, your own ratings, before/after experiments | Done |
| 3. Prompts | Versions, playground, side-by-side comparison, undo | Done |
| 4. Security | Attack tests, risk report, input and output guard, private-data masking | Done |
| 5. Monitoring and fixing | Dashboard, alerts, grouped problems, suggested fixes, retesting | Done |

## Development

```bash
npm test          # Node tests
npm run test:py   # Python tests
npm run check     # types
```

Built with Node.js, TypeScript, SQLite and React. The server and both kits use no outside packages.

- [Design](docs/superpowers/specs/2026-12-27-clearun-design.md)
- [Stage 1 plan](docs/superpowers/plans/2026-12-28-stage-1-tracing.md)
- [Stage 2 plan](docs/superpowers/plans/2026-12-29-stage-2-evals.md)
- [Stage 3 plan](docs/superpowers/plans/2026-12-29-stage-3-prompts.md)
- [Stage 4 plan](docs/superpowers/plans/2026-12-29-stage-4-security.md)
- [Stage 5 plan](docs/superpowers/plans/2026-12-30-stage-5-monitoring-and-fixing.md)
- [Research on existing tools](docs/research/agent-tracing-eval/report.md)
- [How existing tools work inside](docs/research/how-existing-tools-work.md)

[MIT licence](LICENSE)

# Clearun

See every step your AI agent took, find where it went wrong, and prove the fix worked.

Clearun is a personal toolkit for building better AI agents. It is written from scratch, runs entirely on your own computer, and needs no account or paid API.

![A run in Clearun: the steps on the left, and the messages sent to the model on the right](docs/images/run.jpg)

## What works now

- **Every step of a run:** model calls, tool calls, inputs, outputs, errors, time, tokens and cost, as a tree, a timeline or a graph.
- **Finding runs:** search in all text, including inside steps, filters by result, version, tag, speed and cost, and an overview of each agent.
- **Comparing:** two runs side by side with the differences marked, and whole conversations.
- **Your data:** one SQLite file on your computer, with backup, import, export and optional deletion of old runs.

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

With the Python version, add `--fault loop`, `--fault wrong-tool`, `--fault invented-policy` or `--fault leak` to see it go wrong, or `--ollama` to use a real local model through [Ollama](https://ollama.com).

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

Clearun only accepts connections from your own computer. Runs can contain private text, so keep the data folder private.

## Stages

| Stage | What it adds | Status |
|---|---|---|
| 1. Tracing | Every step, tool call, error, speed and cost; compare two runs | Done |
| 2. Evals | Rule checks, local AI judge, your own ratings, before/after experiments | Next |
| 3. Prompts | Versions, playground, side-by-side comparison, undo | Planned |
| 4. Security | Attack tests, risk report, input and output guard, private-data masking | Planned |
| 5. Monitoring and fixing | Dashboard, alerts, grouped problems, suggested fixes, retesting | Planned |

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
- [Research on existing tools](docs/research/agent-tracing-eval/report.md)
- [How existing tools work inside](docs/research/how-existing-tools-work.md)

[MIT licence](LICENSE)

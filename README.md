# Backstep

Step back through what your AI agent did, find where it went wrong, and prove the fix worked.

> **Status: design stage.** There is no working app yet. Stage 1 (tracing) is next.

Backstep is a personal toolkit for building better AI agents. It is written from scratch, runs entirely on your own computer, and needs no account or paid API.

## Planned

| Stage | What it adds | Status |
|---|---|---|
| 1. Tracing | Every step, tool call, error, speed and cost; compare two runs | Next |
| 2. Evals | Rule checks, local AI judge, your own ratings, before/after experiments | Planned |
| 3. Prompts | Versions, playground, side-by-side comparison, undo | Planned |
| 4. Security | Attack tests, risk report, input and output guard, private-data masking | Planned |
| 5. Monitoring and fixing | Dashboard, alerts, grouped problems, suggested fixes, retesting | Planned |

## How it will work

- Connect an agent in any language through a small Python or JavaScript kit, or OpenTelemetry.
- Everything is stored in one SQLite file on your computer.
- AI-judged checks are optional and use a local model through [Ollama](https://ollama.com).

Built with Node.js, TypeScript, SQLite and React.

## Documents

- [Design](docs/superpowers/specs/2026-12-27-backstep-design.md)
- [Stage 1 plan](docs/superpowers/plans/2026-12-28-stage-1-tracing.md)
- [Research on existing tools](docs/research/agent-tracing-eval/report.md)
- [How existing tools work inside](docs/research/how-existing-tools-work.md)

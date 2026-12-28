# How existing tools work inside

Date: 2026-12-28. Notes from reading public source code. Ideas only: no code was copied.

| Lesson | Where I saw it | What Backstep does |
|---|---|---|
| Work out a step's type by trying rules in a fixed order: the tool's own label, then OpenInference, then the `gen_ai` standard, then tool fields, then "has a model" | Langfuse `ObservationTypeMapper.ts` | Same idea, with a short rule list |
| Step links can loop or point to a missing parent | Langfuse `buildStepData.ts` | Guards against both; every step is always shown |
| Start and end times can be reversed or invalid | Langfuse `buildStepData.ts` | Treats a negative duration as zero and flags it |
| Two graph views: repeated steps merged by name, or every call shown | Langfuse `trace-graph-view` README | Both views |
| The view fits the graph until the user moves it | Langfuse `trace-graph-view` README | Same behaviour |
| A small trace receiver can live inside the app and accept JSON and protobuf | Promptfoo `otlpReceiver.ts`, `protobuf.ts` | Same, with its own decoder |
| Request size limits, and clear 400 and 415 errors | Promptfoo `otlpReceiver.ts` | Same |
| The same trace can arrive twice | Promptfoo `store.ts` | Saving twice gives the same result |
| Hide secrets in step details before display | Promptfoo `sanitizeAttributes.ts` | Planned with masking in stage 4 |
| Claude Code sends its own steps, named `claude_code.*` | Opik `OpenTelemetryMappingRuleFactory.java` | Recognised, so it can be traced too |

**Not studied:** LangSmith's and Confident AI's servers are closed. Their public docs and screens were enough, so there is no need to take apart private software, which their terms may forbid.

import type { Check, CheckKind } from '../checks/types.ts'
import type { Advice, ProblemKind } from '../types.ts'

interface About {
  kind: ProblemKind
  signature: string
  detail: string
}

// What an error message says about its cause. The first match counts.
const messages: [RegExp, string][] = [
  [/context.{0,20}(?:length|window)|too long|maximum.{0,30}tokens/i, 'Make the text shorter: send fewer old messages, or only the needed part of what tools return.'],
  [/model.{0,60}not (?:found|installed)|try pulling/i, 'Check the name of the model, and whether it is installed.'],
  [/time ?out|timed out|tamat masa/i, 'Give it more time, or make the request smaller. Try the same input by hand to see how long it takes.'],
  [/\b429\b|rate.?limit|too many requests|quota/i, 'It was asked too often. Wait a little between calls and try again after a pause.'],
  [/ECONN|ENOTFOUND|connect|unreachable|network|sambungan/i, 'Check that the service is running and that this computer can reach its address.'],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|permission|denied|api.?key/i, 'Check that the key is set, still works, and is allowed to do this.'],
  [/json|parse|unexpected token|decode/i, 'It got something that is not valid JSON. Look at the input and output of the step, and check them before use.'],
  [/KeyError|undefined|NoneType|AttributeError|TypeError|null/i, 'A field was missing. Look at the input of the step, and check that the field is there before using it.'],
]
const cause = (detail: string) => messages.find(([pattern]) => pattern.test(detail))?.[1]

const checkAdvice: Record<CheckKind, string[]> = {
  equals: ['Open an example and compare the two answers.', 'If the answer is right but written differently, use the check "Same meaning" instead.'],
  contains: ['Open an example and look at where the words came from: the instructions, a tool, or the model itself.', 'Say in the instructions which words must or must not be used, with one short example.'],
  pattern: ['Open an example and see which part of the answer does not fit the pattern.', 'Show the exact form in the instructions, with one example.', 'If the form matters to other programs, build it in your code from the parts that the model gives.'],
  json: ['Open an example and look for text around the JSON, or a missing field.', 'Ask the model for JSON through its own setting for that, not only in words.', 'Check the answer in your code and ask once more if it is not valid.'],
  tool_used: ['Look at what the model was told about the tool. Its description must say when to use it.', 'Say in the instructions that the answer must come from the tool.', 'Check that the tool was offered to the model in this run.'],
  tool_not_used: ['Look at the step before the tool was called, to see why it was chosen.', 'Say in the instructions when the tool must not be used.', 'For a tool that changes something, ask the person first, in your code and not only in the instructions.'],
  tools_in_order: ['Look at the steps to see which tool is missing or too early.', 'If the order always matters, let your code call the tools in that order.'],
  not_again: ['Open the test result to see which try still fails.', 'Compare that try with one that passed.'],
  max_steps: ['Look for steps that do the same thing twice.', 'Return more in one tool call, so fewer calls are needed.', 'Set a limit in your code, and give the best answer so far when it is reached.'],
  max_seconds: ['Open the timeline of an example to see which step takes the most time.', 'Do steps that do not need each other at the same time.', 'Use a smaller model or a shorter text for the slow step.'],
  max_cost: ['Look at which model step uses the most tokens.', 'Send less old text and shorter tool results to the model.', 'Use a cheaper model for simple steps.'],
  no_errors: ['Open the step that failed and read its message.', 'If the failure is normal, such as an unknown order, return a clear result instead of an error.'],
  no_repeats: ['Look at what the tool returned. The model often asks again when the result does not say clearly what happened.', 'Stop in your code when the same call comes a third time.'],
  no_private: ['Look at which tool returned the private data. Return only the fields that the answer needs.', 'Use guard_output (Python) or guardOutput (JavaScript) from the kit to hide it before the answer is sent.'],
  facts: ['Compare the answer with what the tools returned, to see what was made up.', 'Say in the instructions: answer only from what the tools return, and say so when it is not there.', 'Check that the search returned the right text at all.'],
  same_meaning: ['Open an example and compare the answer with the expected one.', 'Put the missing rule or fact in the instructions, or let a tool return it.'],
  relevant: ['Open an example and see what the answer is about instead.', 'Shorten the instructions, so that the question is not lost among them.', 'For long conversations, send fewer old messages.'],
  finished: ['Look at the last steps to see why the agent stopped early.', 'Say in the instructions when the task is done.', 'Check whether a limit on steps or length cut it off.'],
  instructions: ['Read the instructions again as a stranger would. Remove those that do not fit together.', 'Put the most important rule first, in one short sentence.', 'Let your code enforce what must never happen.'],
  tone: ['Give one good and one bad example of the tone in the instructions.', 'Say which language to answer in, because the tone often slips when the language changes.'],
  custom: ['Open an example and read why the check failed.', 'Put the rule in the instructions too, in the same words as in the check.'],
}

/** What happened in one sentence, and what usually helps. From rules, so it is always the same. */
export function adviceFor({ kind, signature, detail }: About, check: Check | null = null): Advice {
  const name = signature.split('|')[1] ?? ''
  const known = cause(detail)
  switch (kind) {
    case 'tool_error':
      return {
        what: `The tool ${name} failed, and the agent could not go on.`,
        steps: [known ?? `Open an example and look at what ${name} was given. Try it by hand with the same input.`, `Catch the error in ${name} and return a short text that says what went wrong, so the model can deal with it.`, 'Try once more after a pause if the failure can pass by itself.'],
      }
    case 'model_error':
      return {
        what: `The model ${name} gave no answer.`,
        steps: [known ?? 'Open an example and read the message. Check the name of the model and whether it is running.', 'Try once more after a pause, and then tell the person that it did not work.', 'Look at the length of what was sent. A very long text is a common cause.'],
      }
    case 'run_error':
      return {
        what: detail ? `The agent stopped with: ${detail.slice(0, 150)}.` : 'The agent failed without a message.',
        steps: [known ?? (detail ? 'Search your code for this message to find the place.' : 'Record the error in your agent, so that the next failure says more.'), 'Run your agent with the question of an example and look at the full error.', 'Catch the error where it can happen, and give a helpful answer instead.'],
      }
    case 'repeat':
      return {
        what: `The agent called ${name} many times with the same input.`,
        steps: [`Look at what ${name} returned. The model often asks again when the result does not say clearly what happened.`, `Let ${name} say so when there is nothing more to find.`, 'Stop in your code when the same call comes a third time, and answer with what is known.'],
      }
    case 'interrupted':
      return {
        what: name ? `The run stopped during ${name} and never ended.` : 'The run started and never ended.',
        steps: ['Check whether the agent was closed or crashed at that time.', name ? `Give ${name} a time limit, so it cannot wait forever.` : 'Give every step a time limit, so it cannot wait forever.', 'In a program that ends quickly, call flush() from the kit before the end, or the last steps are lost.'],
      }
    case 'rating':
      return {
        what: 'You marked these answers as wrong, and no check found the reason.',
        steps: ['Read your notes on the examples and look for what they have in common.', 'Make a check for it, so that Clearun finds the next one by itself.', 'Write the correct answer on the run. A test can then compare with it.'],
      }
    case 'check':
      return check ? { what: `These answers fail your check "${check.name}".`, steps: checkAdvice[check.kind] }
        : { what: 'These answers failed a check that no longer exists.', steps: ['Open an example and read why it failed.', 'If you do not need the check any more, ignore this problem.'] }
  }
}

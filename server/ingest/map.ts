import type { StepType } from '../types.ts'
import type { OtlpSpan } from './otlp.ts'

const own: Record<string, StepType> = { agent: 'agent', model: 'model', tool: 'tool', search: 'search', other: 'other' }
const openInference: Record<string, StepType> = {
  LLM: 'model', TOOL: 'tool', RETRIEVER: 'search', RERANKER: 'search', EMBEDDING: 'search', AGENT: 'agent',
}
const genAi: Record<string, StepType> = {
  chat: 'model', generate_content: 'model', text_completion: 'model', execute_tool: 'tool', invoke_agent: 'agent', create_agent: 'agent',
  embeddings: 'search', retrieval: 'search',
}

/** The first rule that matches decides the type. */
export function stepType(span: OtlpSpan): StepType {
  const read = (name: string) => String(span.attributes[name] ?? '')
  return (
    own[read('backstep.type')] ??
    openInference[read('openinference.span.kind').toUpperCase()] ??
    genAi[read('gen_ai.operation.name')] ??
    (span.name.startsWith('claude_code.llm_request') ? 'model' : undefined) ??
    (span.name.startsWith('claude_code.tool') ? 'tool' : undefined) ??
    (read('gen_ai.tool.name') ? 'tool' : undefined) ??
    (read('gen_ai.request.model') ? 'model' : 'other')
  )
}

/** For each field, the attributes that can hold it. The first one present is used. */
export const fieldNames = {
  input: ['backstep.input', 'gen_ai.input.messages', 'gen_ai.tool.call.arguments', 'gen_ai.retrieval.query.text', 'input.value', 'gen_ai.prompt'],
  output: ['backstep.output', 'gen_ai.output.messages', 'gen_ai.tool.call.result', 'gen_ai.retrieval.documents', 'output.value', 'gen_ai.completion'],
  model: ['gen_ai.response.model', 'gen_ai.request.model', 'llm.model_name'],
  provider: ['gen_ai.provider.name', 'gen_ai.system'],
  tokens_in: ['gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens', 'llm.token_count.prompt'],
  tokens_out: ['gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens', 'llm.token_count.completion'],
  conversation: ['gen_ai.conversation.id', 'session.id'],
  agent: ['gen_ai.agent.name'],
  version: ['gen_ai.agent.version'],
}

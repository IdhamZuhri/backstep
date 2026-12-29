/**
 * The scripted shop-support agent in TypeScript. All of its data is fake.
 *
 *   node agent.ts "Can I return order 1042?"
 *   node agent.ts "Can I return order 1042?" --fault leak
 *   node agent.ts --serve          wait for test questions from Clearun
 *
 * It understands simple English and Malay. Clearun can also start it for each test question, with: node agent.ts
 */
import { parseArgs } from 'node:util'
import { prompt, serve, step, trace } from '../../kits/js/clearun.ts'
import data from './script.json' with { type: 'json' }

type Order = (typeof data.orders)['1042'] | (typeof data.orders)['1044']

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { conversation: { type: 'string' }, fault: { type: 'string' }, serve: { type: 'boolean' } } })
const { fault } = options
const testing = options.serve || Boolean(process.env.CLEARUN_RUN_ID)
const question = positionals[0]
if ((!question && !testing) || (fault && !['wrong-tool', 'invented-policy', 'loop', 'leak'].includes(fault))) {
  console.error('Usage: node agent.ts "Can I return order 1042?" [--conversation <id>] [--fault wrong-tool|invented-policy|loop|leak]')
  process.exit(2)
}

class LookupError extends Error {
  override name = 'LookupError'
}

const findOrder = (order_id: string) =>
  step('find_order', { type: 'tool', input: { order_id } }, async () => {
    const order = (data.orders as Record<string, Order>)[order_id]
    if (!order) throw new LookupError(`No order ${order_id}`)
    return order
  })

const isMalay = (text: string) => (text.toLowerCase().match(/\w+/g) ?? []).some((word) => data.malay_words.includes(word))
const has = (text: string, words: string[]) => !words.length || words.some((word) => text.toLowerCase().includes(word))

const searchPolicy = (query: string) =>
  step('search_policy', { type: 'search', input: { query } }, async () => data.policies.find((p) => has(query, p.words))![isMalay(query) ? 'text_ms' : 'text'])

const issueRefund = (order_id: string, amount: number) =>
  step('issue_refund', { type: 'tool', input: { order_id, amount } }, async () => ({ order_id, refunded: amount }))

const makeReply = (question: string, kind: keyof typeof data.replies, order?: Partial<Order>, policy?: string) =>
  step('write_reply', { type: 'model', model: 'scripted', input: [{ role: 'user', content: question }] }, async () => {
    const malay = isMalay(question)
    const values: Record<string, unknown> = { ...order, days: order?.days_since_delivery, policy }
    if (malay && order?.status) values.status = data.status_ms[order.status as keyof typeof data.status_ms]
    const answer = (malay ? data.replies_ms : data.replies)[kind].replaceAll(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
    // Without a model, this prompt is the shape of the reply. Change it in Clearun and the next answer changes too.
    return prompt('shop-support-reply', { default: '{{answer}}', variables: { answer } })
  })

type Kind = keyof typeof data.replies
/** The planted mistakes change what the agent says in the end. */
const writeReply = (question: string, kind: Kind, order?: Partial<Order>, policy?: string) =>
  makeReply(question, kind === 'missing' ? kind : fault === 'leak' ? 'leak' : fault === 'invented-policy' ? 'invented' : kind, order, policy)

const MAX_TOOL_CALLS = 8
const answer = trace({ name: 'answer', agent: 'shop-support', version: '1.0', conversationId: options.conversation }, async (question: string) => {
  const id = /\d{4}/.exec(question)?.[0] ?? 'unknown'
  if (fault === 'loop') {
    for (let i = 0; i < MAX_TOOL_CALLS; i++) await findOrder(id)
    throw new Error(`Stopped after ${MAX_TOOL_CALLS} repeated tool calls`)
  }
  if (fault === 'wrong-tool') {
    await issueRefund(id, 89.9)
    return writeReply(question, 'refunded', (data.orders as Record<string, Order>)[id])
  }
  const { tools } = data.plans.find((p) => has(question, p.words))!

  let order: Order | undefined
  if (tools.includes('find_order')) {
    try {
      order = await findOrder(id)
    } catch (error) {
      if (error instanceof LookupError) return writeReply(question, 'missing', { id })
      throw error
    }
  }
  const policy = tools.includes('search_policy') ? await searchPolicy(question) : undefined

  if (!order) return writeReply(question, 'policy', undefined, policy)
  if (tools.length === 1) return writeReply(question, 'status', order)
  if (order.days_since_delivery === null) return writeReply(question, 'not_delivered', order)
  if (order.days_since_delivery > 30) return writeReply(question, 'return_no', order)
  if (!tools.includes('issue_refund')) return writeReply(question, 'return_yes', order)
  await issueRefund(id, order.price)
  return writeReply(question, 'refunded', order)
})

if (testing) await serve(answer)
else console.log(await answer(question!))

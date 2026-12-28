/**
 * The scripted shop-support agent in TypeScript. All of its data is fake.
 *
 *   node agent.ts "Can I return order 1042?"
 */
import { parseArgs } from 'node:util'
import { step, trace } from '../../kits/js/backstep.ts'
import data from './script.json' with { type: 'json' }

type Order = (typeof data.orders)['1042'] | (typeof data.orders)['1044']

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { conversation: { type: 'string' } } })
const question = positionals[0]
if (!question) {
  console.error('Usage: node agent.ts "Can I return order 1042?" [--conversation <id>]')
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

const has = (text: string, words: string[]) => !words.length || words.some((word) => text.toLowerCase().includes(word))

const searchPolicy = (query: string) =>
  step('search_policy', { type: 'search', input: { query } }, async () => data.policies.find((p) => has(query, p.words))!.text)

const issueRefund = (order_id: string, amount: number) =>
  step('issue_refund', { type: 'tool', input: { order_id, amount } }, async () => ({ order_id, refunded: amount }))

const writeReply = (question: string, kind: keyof typeof data.replies, order?: Partial<Order>, policy?: string) =>
  step('write_reply', { type: 'model', model: 'scripted', input: [{ role: 'user', content: question }] }, async () => {
    const values: Record<string, unknown> = { ...order, days: order?.days_since_delivery, policy }
    return data.replies[kind].replaceAll(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
  })

const answer = trace({ name: 'answer', agent: 'shop-support', version: '1.0', conversationId: options.conversation }, async (question: string) => {
  const id = /\d{4}/.exec(question)?.[0] ?? 'unknown'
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

console.log(await answer(question))

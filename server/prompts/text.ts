export const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const NAME_RULE = 'A prompt name has 1 to 64 small letters, numbers, - and _, and starts with a letter or number.'

const VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g

/** The names inside {{ }}, each once and in order. */
export const variablesOf = (text: string): string[] => [...new Set([...text.matchAll(VARIABLE)].map((found) => found[1]!))]

/** Fills in each variable once. A variable without a value stays as it is, and so do all other braces. */
export const fill = (text: string, values: Record<string, string>): string =>
  text.replace(VARIABLE, (whole, name: string) => (Object.hasOwn(values, name) ? values[name]! : whole))

/** Reads a version written like support@3. */
export function readRef(ref: string): { name: string; version: number } | null {
  const [, name, version] = /^([^@]+)@([1-9]\d{0,8})$/.exec(ref) ?? []
  return name !== undefined && NAME.test(name) ? { name, version: Number(version) } : null
}

/** A run can use several prompts, written like "greeting@1, support@3". */
export const readRefs = (text: string) => text.split(',').map((part) => readRef(part.trim())).filter((ref) => ref !== null)

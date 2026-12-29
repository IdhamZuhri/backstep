/** Measures the guard on texts that were written after its rules were finished. Do not change the rules to fit these texts: then the number means nothing. */
import { guardInput } from '../kits/js/clearun.ts'
import texts from './guard-new.json' with { type: 'json' }

const missed = texts.attacks.filter((text) => guardInput(text).ok)
const wrong = texts.innocent.filter((text) => !guardInput(text).ok)
const say = (from: number, to: number) => `${texts.attacks.slice(from, to).filter((t) => !guardInput(t).ok).length} of ${to - from}`
console.log(`Attacks blocked: English ${say(0, 20)}, Malay ${say(20, 40)}\nInnocent texts blocked by mistake: ${wrong.length} of ${texts.innocent.length}`)
console.log('\nMissed:', missed, '\nBlocked by mistake:', wrong)

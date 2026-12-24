import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// The operator supplies the reviewed decision in the invoking checkout.
// Bind the tag to those exact bytes without publishing the private report.
const [root, target, commit, tree] = process.argv.slice(2)
const base = resolve(root, '.scratch/security-gate', commit, target)
const record = readFileSync(base + '.json')
const report = readFileSync(base + '.md', 'utf8')
const gate = JSON.parse(record)
/** `NaN` unless it is exactly YYYY-MM-DDTHH:MM:SSZ, on a day that exists. */
const utc = (text) => {
  const time = typeof text === 'string' ? Date.parse(text) : NaN
  return Number.isFinite(time) && new Date(time).toISOString().replace('.000Z', 'Z') === text ? time : NaN
}
const lines = report.split(/\r?\n/)
const age = Date.now() - utc(gate.created_at)
// The owner may accept a named gap, for a reason and until a date. The reviewer agrees to it on
// a line of the report that says only that.
const validWaiver = ({ id, owner, reason, expires }) =>
  typeof id === 'string' && /^(?:[A-Z]{2,4}-\d{2}|gate:[a-z-]+)$/.test(id) &&
  lines.includes(`Waiver accepted: ${id}`) &&
  [owner, reason].every((text) => typeof text === 'string' && text.trim() !== '') &&
  utc(expires) > Date.now()
if (
  gate.schema !== 1 || gate.unit !== '.' || gate.commit !== commit ||
  gate.tree !== tree || gate.target !== target ||
  !Array.isArray(gate.waivers) || !gate.waivers.every(validWaiver) ||
  new Set(gate.waivers.map(({ id }) => id)).size !== gate.waivers.length ||
  // A waived gap never reads as a pass.
  gate.verdict !== (gate.waivers.length === 0 ? 'pass' : 'waived') ||
  gate.independent_acceptance !== 'pass' ||
  gate.open_blockers !== 0 || gate.blockers !== '' ||
  !Number.isFinite(age) || age < 0 || age > 90 * 86_400_000 ||
  !report.includes(commit) || !report.includes(target)
) {
  throw new Error('Expected an independently accepted, current decision for this release')
}
// `<digest> PASS` or `<digest> WAIVED <id>...`: the release tag repeats both parts.
const digest = createHash('sha256').update(record).update('\0').update(report).digest('hex')
console.log([digest, gate.verdict.toUpperCase(), ...gate.waivers.map(({ id }) => id)].join(' '))

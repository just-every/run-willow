import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Willow runs .mjs journeys directly. A named check is a case, and an
// assertion-bearing module without named checks is one journey or proof.
// Count optional browser proofs too, regardless of the selected CI shard.
let count = 0
for (const entry of readdirSync('tests', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue
  const source = readFileSync(join(entry.parentPath, entry.name), 'utf8')
  const checks = [...source.matchAll(/^[ \t]*await\s+check\s*\(/gm)].length
  const asserts = /\bfrom\s+['"]node:assert(?:\/strict)?['"]/.test(source)
  count += checks || Number(asserts)
}

if (process.argv.includes('--count')) {
  console.log(count)
} else {
  const budget = JSON.parse(readFileSync('test-budget.json', 'utf8'))
  if (!Number.isInteger(budget.cap) || budget.cap < 1 || budget.cap > 200 || count > budget.cap) {
    throw new Error(`Willow has ${count} tests with a budget of ${budget.cap} (maximum 200).`)
  }
  if (budget.count !== count) {
    throw new Error(`Willow has ${count} tests. Update the recorded count of ${budget.count} in test-budget.json.`)
  }
  console.log(`Willow test budget passed (${count}/${budget.cap}).`)
}

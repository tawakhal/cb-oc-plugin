// sim/run-sim.mjs — runner: drives the real plugin adapter, prints PASS/FAIL,
// exits non-zero on any failure. Run: `npm run sim` or `node sim/run-sim.mjs`.
import path from "node:path"
import plugin from "../plugin/index.js"
import { scenarios } from "./scenarios.js"

const root = path.resolve(import.meta.dirname, "..")

const factory = (opts = {}) => plugin({}, {
  ...opts,
  config: path.join(root, "config", "circuitbreaker.json"),
  auditPath: path.join(root, opts.auditPath || "logs/audit-sim.jsonl")
})

const results = await scenarios(factory)

console.log("\n=== Circuit Breaker Simulation (deterministic) ===")
let failed = 0
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.error ? "  -> " + r.error : ""}`)
  if (!r.pass) failed++
}
console.log(`\n${results.length - failed}/${results.length} passed.`)
console.log(`Audit logs: ${path.join(root, "logs")}`)
process.exit(failed ? 1 : 0)

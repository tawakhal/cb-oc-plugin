// plugin/index.js — THIN ADAPTER for OpenCode 1.19 V1 Hooks API.
// This is the ONLY file that knows the harness hook names/shapes. If OpenCode
// changes its plugin API (e.g. the v2 `Plugin.define` API), adapt HERE only.
//
// Verified against opencode 1.19.0: before/after hooks run inside the tool's
// effect chain via Plugin.trigger -> Effect.promise. Throwing aborts the tool.
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createEngine, CircuitBreakerTrip } from "../core/engine.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default async function circuitBreakerPlugin(_input, options = {}) {
  const configPath = options.config
    ? path.resolve(options.config)
    : path.join(__dirname, "..", "config", "circuitbreaker.json")

  const engine = createEngine(configPath, options)

  // The harness passes the ORIGINAL args object to the tool body after the
  // before-hook, so redaction must mutate in place (not just reassign out.args).
  function applyInPlace(target, source) {
    if (!target || typeof target !== "object" || !source || typeof source !== "object") return
    for (const k of Object.keys(target)) if (!(k in source)) delete target[k]
    for (const [k, v] of Object.entries(source)) target[k] = v
  }

  // Fail-open: an unexpected plugin bug must never brick the agent.
  // CircuitBreakerTrip is the ONLY error we let escape (it is the intended stop).
  const guard = (fn) => async (...a) => {
    try {
      return await fn(...a)
    } catch (err) {
      if (err instanceof CircuitBreakerTrip) throw err
      engine._failOpen(err)
    }
  }

  return {
    "tool.execute.before": guard(async (inp, out) => {
      const d = engine.before(inp.sessionID, inp.tool, out.args)
      if (d.action === "redact") {
        applyInPlace(out.args, d.args)
        out.args = d.args
      }
      if (d.action === "stop") throw new CircuitBreakerTrip(d.message, { sessionID: inp.sessionID, tool: inp.tool })
    }),

    "tool.execute.after": guard(async (inp, out) => {
      const d = engine.after(inp.sessionID, inp.tool, inp.args, out.output)
      if (d.action === "redact") out.output = d.output
      if (d.action === "stop") throw new CircuitBreakerTrip(d.message, { sessionID: inp.sessionID, tool: inp.tool })
    }),

    event: guard(async ({ event } = {}) => {
      const part = event?.properties?.part
      if (part?.type !== "tool") return
      if (part.state?.status === "error") engine.toolError(part.sessionID, part.tool)
      else if (part.state?.status === "completed") engine.toolOk(part.sessionID)
    })
  }
}

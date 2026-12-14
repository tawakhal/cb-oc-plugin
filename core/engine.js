// core/engine.js — pure circuit-breaker engine (state machine + PII + loop).
// No harness imports: decide() returns a decision; the adapter throws on "stop".
import fs from "node:fs"
import path from "node:path"
import { loadRules, scan, redact } from "./detect-pii.js"
import { LoopDetector } from "./detect-loop.js"

export class CircuitBreakerTrip extends Error {
  constructor(message, info = {}) {
    super(message)
    this.name = "CircuitBreakerTrip"
    this.info = info
  }
}

export function createEngine(configPath, options = {}) {
  const configDir = path.dirname(configPath)
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"))

  const mode = options.mode || process.env.CB_MODE || cfg.mode || "enforce"
  const actions = { ...(cfg.actions || {}), ...(options.actions || {}) }
  const loopCfg = { ...(cfg.loop || {}), ...(options.loop || {}) }

  const rulesPath = path.resolve(configDir, cfg.rulesPath || "./pii-rules.json")
  const rules = loadRules(rulesPath)

  const auditSetting = options.auditPath || cfg.audit?.path || "logs/audit.jsonl"
  const auditPath = path.isAbsolute(auditSetting) ? auditSetting : path.resolve(process.cwd(), auditSetting)

  // ponytail: in-memory state per session; process restart resets. Audit trail is on disk.
  const sessions = new Map()

  function stateOf(sid) {
    if (!sessions.has(sid)) {
      sessions.set(sid, { loop: new LoopDetector(loopCfg), open: false, reason: null })
    }
    return sessions.get(sid)
  }

  function audit(rec) {
    try {
      fs.mkdirSync(path.dirname(auditPath), { recursive: true })
      fs.appendFileSync(auditPath, JSON.stringify({ ts: new Date().toISOString(), mode, ...rec }) + "\n")
    } catch { /* fail-open: never let logging break the run */ }
  }

  function stopMessage({ sessionID, tool, rule, detail, source }) {
    return `⛔ CIRCUIT BREAKER TRIPPED — run dihentikan.\n`
      + `Alasan   : ${rule}${detail ? ` (${detail})` : ""}\n`
      + `Tool     : ${tool}\n`
      + `Session  : ${sessionID}\n`
      + `Rule src : ${source}\n`
      + `Tidak dapat melanjutkan sesi ini. Set mode "bypass" untuk observasi non-blokir.`
  }

  function trip(st, info) {
    st.open = true
    st.reason = info
    audit({ event: "trip", ...info })
    return { action: "stop", message: stopMessage(info), hits: info.hits || [] }
  }

  function before(sessionID, tool, args) {
    if (mode === "off") return { action: "continue", args }
    const st = stateOf(sessionID)

    if (st.open) {
      const r = st.reason || {}
      return { action: "stop", message: stopMessage({ sessionID, tool, rule: "session_open", detail: `sebelumnya: ${r.rule || "trip"}${r.detail ? ` (${r.detail})` : ""}`, source: r.source || "state" }), hits: r.hits || [] }
    }

    let currentArgs = args
    const serialized = JSON.stringify(args ?? {})

    if (mode === "bypass") {
      const hits = scan(serialized, rules)
      if (hits.length) audit({ event: "pii_input", action: "monitor", sessionID, tool, hits, source: rulesPath })
    } else {
      const { text, hits } = redact(serialized, rules)
      if (hits.length) {
        const action = actions.piiInput || "redact"
        const info = { sessionID, tool, rule: "pii_input", detail: hits.map(h => h.label).join(","), hits, source: rulesPath }
        audit({ event: "pii_input", action, ...info })
        if (action === "stop") return trip(st, info)
        currentArgs = JSON.parse(text)
      }
    }

    const signature = `${tool}::${JSON.stringify(currentArgs ?? {})}`
    const loopHit = st.loop.observeCall(signature)
    if (loopHit.trip) {
      const action = mode === "bypass" ? "monitor" : (actions.loop || "stop")
      const info = { sessionID, tool, rule: `loop:${loopHit.rule}`, detail: loopHit.detail, source: configPath }
      audit({ event: "loop", action, ...info })
      if (action === "stop") return trip(st, info)
    }

    return { action: currentArgs === args ? "continue" : "redact", args: currentArgs }
  }

  function after(sessionID, tool, args, output) {
    if (mode === "off") return { action: "continue", output }
    const st = stateOf(sessionID)

    if (st.open) {
      const r = st.reason || {}
      return { action: "stop", message: stopMessage({ sessionID, tool, rule: "session_open", detail: `sebelumnya: ${r.rule || "trip"}${r.detail ? ` (${r.detail})` : ""}`, source: r.source || "state" }) }
    }

    const text = typeof output === "string" ? output : JSON.stringify(output ?? "")

    if (mode === "bypass") {
      const hits = scan(text, rules)
      if (hits.length) audit({ event: "pii_output", action: "monitor", sessionID, tool, hits, source: rulesPath })
      return { action: "continue", output }
    }

    const { text: redactedText, hits } = redact(text, rules)
    if (!hits.length) return { action: "continue", output }

    const action = actions.piiOutput || "redact"
    const info = { sessionID, tool, rule: "pii_output", detail: hits.map(h => h.label).join(","), hits, source: rulesPath }
    audit({ event: "pii_output", action, ...info })
    if (action === "stop") return trip(st, info)
    return { action: "redact", output: redactedText }
  }

  // Driven by the harness `event` hook (message.part.updated -> tool state).
  function toolError(sessionID, tool) {
    const st = stateOf(sessionID)
    if (st.open) return
    const r = st.loop.observeResult(false)
    audit({ event: "tool_error", sessionID, tool, consecutiveFailures: st.loop.failures })
    if (r.trip) {
      const action = mode === "bypass" ? "monitor" : (actions.loop || "stop")
      const info = { sessionID, tool, rule: `loop:${r.rule}`, detail: r.detail, source: configPath }
      audit({ event: "loop", action, ...info })
      if (action === "stop") trip(st, info) // sticky: next before() stops the run
    }
  }

  function toolOk(sessionID) {
    stateOf(sessionID).loop.observeResult(true)
  }

  function reset(sessionID) {
    if (sessionID) sessions.delete(sessionID)
    else sessions.clear()
    audit({ event: "reset", sessionID: sessionID || "*" })
  }

  function _failOpen(err) {
    audit({ event: "plugin_error", error: String((err && err.stack) || err) })
  }

  return { before, after, toolError, toolOk, reset, stateOf, _failOpen, mode, configPath, rulesPath, auditPath }
}

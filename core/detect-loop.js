// core/detect-loop.js — pure loop/runaway detector. No harness imports.
// Semantics (documented in docs/TK-README.md):
//   maxSameTool            -> trip when the SAME tool+args signature runs MORE THAN N times in a row (N=2 -> 3rd call trips).
//   maxSteps               -> trip when TOTAL tool calls in the session EXCEED N.
//   maxConsecutiveFailures -> trip when N consecutive tool failures occur (N=2 -> 2nd failure trips).

export class LoopDetector {
  constructor({ maxSteps = 0, maxSameTool = 0, maxConsecutiveFailures = 0 } = {}) {
    this.cfg = { maxSteps, maxSameTool, maxConsecutiveFailures }
    this.steps = 0
    this.failures = 0
    this.lastSig = null
    this.sameCount = 0
  }

  observeCall(signature) {
    this.steps++
    if (signature === this.lastSig) this.sameCount++
    else { this.lastSig = signature; this.sameCount = 1 }

    if (this.cfg.maxSteps > 0 && this.steps > this.cfg.maxSteps) {
      return { trip: true, rule: "max_steps", detail: `steps=${this.steps}>${this.cfg.maxSteps}` }
    }
    if (this.cfg.maxSameTool > 0 && this.sameCount > this.cfg.maxSameTool) {
      return { trip: true, rule: "same_tool", detail: `same-call x${this.sameCount}>${this.cfg.maxSameTool}` }
    }
    return { trip: false }
  }

  observeResult(ok) {
    if (ok) { this.failures = 0; return { trip: false } }
    this.failures++
    if (this.cfg.maxConsecutiveFailures > 0 && this.failures >= this.cfg.maxConsecutiveFailures) {
      return { trip: true, rule: "consecutive_failures", detail: `failures=${this.failures}>=${this.cfg.maxConsecutiveFailures}` }
    }
    return { trip: false }
  }
}

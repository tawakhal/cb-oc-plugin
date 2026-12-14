// core/detect-pii.js — pure, dependency-free PII regex engine.
// No harness imports here: this module is portable & unit-testable with plain node.
import fs from "node:fs"

export function loadRules(rulesPath) {
  return JSON.parse(fs.readFileSync(rulesPath, "utf8"))
}

function matcher(rule) {
  const base = rule.flags || "g"
  const flags = base.includes("g") ? base : base + "g"
  return new RegExp(rule.pattern, flags)
}

export function scan(text, rules) {
  if (typeof text !== "string") text = JSON.stringify(text ?? "")
  const hits = []
  for (const rule of rules) {
    if (matcher(rule).test(text)) hits.push({ id: rule.id, label: rule.label })
  }
  return hits
}

export function redact(text, rules) {
  if (typeof text !== "string") text = JSON.stringify(text ?? "")
  let out = text
  const hits = []
  for (const rule of rules) {
    if (!matcher(rule).test(out)) continue
    hits.push({ id: rule.id, label: rule.label })
    out = out.replace(matcher(rule), rule.placeholder || `[REDACTED:${rule.id}]`)
  }
  return { text: out, hits }
}

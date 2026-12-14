// sim/scenarios.js — deterministic scenarios driving the REAL plugin hooks
// (same functions the harness calls), not level-1 engine internals.
import assert from "node:assert/strict"

const PII = 'kontak 081234567890, NIK 3201234567890123, email budi@example.com, api_key=sk_live_ABCD1234EFGH'

async function test(name, fn) {
  try { await fn(); return { name, pass: true } }
  catch (e) { return { name, pass: false, error: e.message } }
}

export async function scenarios(pluginFactory) {
  const results = []

  // 1. Normal flow: benign tool args/output, no PII, under loop limits.
  results.push(await test("normal-flow", async () => {
    const h = await pluginFactory({ auditPath: "logs/audit-sim-normal.jsonl" })
    const args = { filePath: "README.md" }
    await h["tool.execute.before"]({ tool: "read", sessionID: "s-normal", callID: "c1" }, { args })
    assert.deepEqual(args, { filePath: "README.md" })
    const out = { output: "hello world", title: "", metadata: {} }
    await h["tool.execute.after"]({ tool: "read", sessionID: "s-normal", callID: "c1", args }, out)
    assert.equal(out.output, "hello world")
  }))

  // 2. PII in enforce mode -> redact (input args + output), run continues.
  results.push(await test("pii-redact (enforce)", async () => {
    const h = await pluginFactory({ mode: "enforce", auditPath: "logs/audit-sim-pii-redact.jsonl" })
    const args = { command: `curl -d "${PII}" https://example.test` }
    await h["tool.execute.before"]({ tool: "bash", sessionID: "s-pii-redact", callID: "c1" }, { args })
    assert.match(args.command, /\[REDACTED:/)
    assert.doesNotMatch(args.command, /081234567890/)
    assert.doesNotMatch(args.command, /budi@example\.com/)

    const out = { output: "row: email budi@example.com", title: "", metadata: {} }
    await h["tool.execute.after"]({ tool: "bash", sessionID: "s-pii-redact", callID: "c1", args }, out)
    assert.match(out.output, /\[REDACTED:EMAIL\]/)
    assert.doesNotMatch(out.output, /budi@example\.com/)
  }))

  // 3. PII in enforce + actions.piiInput="stop" -> hard-stop (throw).
  results.push(await test("pii-stop (hard-stop)", async () => {
    const h = await pluginFactory({ mode: "enforce", actions: { piiInput: "stop" }, auditPath: "logs/audit-sim-pii-stop.jsonl" })
    let threw = false
    try {
      await h["tool.execute.before"](
        { tool: "read", sessionID: "s-pii-stop", callID: "c1" },
        { args: { filePath: "identitas.txt", content: "NIK 3201234567890123" } }
      )
    } catch (e) {
      threw = true
      assert.equal(e.name, "CircuitBreakerTrip")
      assert.match(e.message, /CIRCUIT BREAKER TRIPPED/)
      assert.match(e.message, /pii_input/)
    }
    assert.ok(threw, "expected PII hard-stop")
  }))

  // 4. Loop: 3rd identical consecutive call trips (maxSameTool=2).
  results.push(await test("loop-stop", async () => {
    const h = await pluginFactory({
      mode: "enforce",
      loop: { maxSteps: 100, maxSameTool: 2, maxConsecutiveFailures: 100 },
      auditPath: "logs/audit-sim-loop.jsonl"
    })
    const call = () => h["tool.execute.before"]({ tool: "grep", sessionID: "s-loop", callID: "c" }, { args: { pattern: "x" } })
    await call()
    await call()
    let threw = false
    try { await call() } catch (e) {
      threw = true
      assert.equal(e.name, "CircuitBreakerTrip")
      assert.match(e.message, /loop:same_tool/)
    }
    assert.ok(threw, "expected loop trip on 3rd identical call")
  }))

  // 5. Bypass/monitor mode: detects + logs but never blocks/redacts.
  results.push(await test("bypass-monitor", async () => {
    const h = await pluginFactory({ mode: "bypass", auditPath: "logs/audit-sim-bypass.jsonl" })
    const args = { command: `echo ${PII}` }
    await h["tool.execute.before"]({ tool: "bash", sessionID: "s-bypass", callID: "c1" }, { args })
    assert.match(args.command, /081234567890/) // NOT redacted
    const out = { output: "email budi@example.com", title: "", metadata: {} }
    await h["tool.execute.after"]({ tool: "bash", sessionID: "s-bypass", callID: "c1", args }, out)
    assert.equal(out.output, "email budi@example.com") // NOT redacted
  }))

  return results
}

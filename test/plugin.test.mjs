import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { _internal } from "../index.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name) => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8"))
const coding = fixture("coding.json")
const all = fixture("all.json")

describe("Nexus coding catalog", () => {
  const models = _internal.buildCatalog(coding, all)
  const keys = Object.keys(models)

  test("starts with auto and uses Nexus's documented Auto limits", () => {
    expect(keys[0]).toBe("auto")
    expect(models.auto.name).toBe("Nexus Auto")
    expect(models.auto.context).toBe(1_048_575)
    expect(models.auto.output).toBe(131_072)
    expect(models.auto.images).toBe(true)
    expect(models.auto.efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(models.auto.also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai"])
  })

  test("includes standard, priority, fast, ultrafast and flex modes for coding models", () => {
    expect(models["accounts/fireworks/models/deepseek-v4p1-flash-1214"]).toBeTruthy()
    expect(models["accounts/fireworks/models/deepseek-v4p1-flash-1214"].serviceTiers).toEqual(["priority"])
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast"].tag).toBe("Ultra-fast")
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast"].name).toContain("Ultra-fast")
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex"].tag).toBe("Flex")
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex"].name).toContain("Flex")
    expect(models["accounts/fireworks/routers/glm-5p3-fast"]).toBeTruthy()
    expect(models["accounts/fireworks/routers/kimi-k3-fast"]).toBeTruthy()
    expect(models["accounts/fireworks/routers/kimi-k3p1-pro-ultrafast"]).toBeTruthy()
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast"]).toBeTruthy()
    expect(models["accounts/fireworks/models/glm-5p3-flash"]).toBeTruthy()
    expect(models["accounts/fireworks/models/kimi-k3"]).toBeTruthy()
    expect(models["accounts/fireworks/models/minimax-m4"]).toBeTruthy()
  })

  test("leaves out auto rows, spot rows, US duplicates and aliases as separate entries", () => {
    for (const key of keys) {
      expect(key).not.toBe("firerouter/auto")
      expect(key).not.toContain("-spot")
      expect(key).not.toContain("-us")
      expect(key).not.toBe("accounts/fireworks/routers/glm-latest")
      expect(key).not.toBe("accounts/fireworks/routers/kimi-fast-latest")
    }
    expect(keys.length).toBeGreaterThanOrEqual(19)
    expect(keys.length).toBeLessThanOrEqual(24)
  })

  test("every model is served on all three Nexus inference APIs", () => {
    for (const m of Object.values(models)) {
      expect(m.also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai"])
    }
    expect(models.auto.output).toBe(131_072)
    expect(models["accounts/fireworks/models/deepseek-v4p1-flash-1214"].output).toBe(384_000)
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast"].output).toBe(384_000)
    expect(models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex"].output).toBe(384_000)
    expect(models["accounts/fireworks/models/minimax-m3"].output).toBe(512_000)
    expect(models["accounts/fireworks/models/kimi-k3"].output).toBe(131_072)
  })

  test("carries official reasoning ladders and per-token pricing", () => {
    const standard = models["accounts/fireworks/models/deepseek-v4p1-flash-1214"]
    expect(standard.efforts).toEqual(["low", "medium", "high", "max"])
    expect(standard.cost).toEqual({ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } })
    const ultra = models["accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast"]
    expect(ultra.efforts).toEqual(["low", "medium", "high", "max"])
    expect(ultra.cost).toEqual({ input: 0.375, output: 1.5, cache: { read: 0.0075, write: 0 } })
    const kimi = models["accounts/fireworks/models/kimi-k3"]
    expect(kimi.efforts).toEqual(["low", "medium", "high"])
    expect(kimi.images).toBe(true)
    const glm = models["accounts/fireworks/models/glm-5p3"]
    expect(glm.images).toBe(false)
  })
})

describe("plan gating and usage windows", () => {
  test("only Pro and Teams without model choice are limited to auto", () => {
    expect(_internal.planLimitsCatalogToAuto([{ tier: "PRO", state: "ACTIVE" }])).toBe(true)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "TEAMS", state: "ACTIVE" }])).toBe(true)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "PRO", state: "ACTIVE", allowModelChoice: true }])).toBe(false)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "PRO", state: "CANCELING", allowModelChoice: true }])).toBe(false)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "PRO", state: "PENDING_PAYMENT", allowModelChoice: true }])).toBe(true)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "ENTERPRISE", state: "ACTIVE" }])).toBe(false)
    expect(_internal.planLimitsCatalogToAuto([{ tier: "PASS", state: "ACTIVE" }])).toBe(false)
    expect(_internal.planLimitsCatalogToAuto([])).toBe(false)
  })

  test("maps Nexus Pass, session and Ultra-fast status into Magpie windows", () => {
    const now = Date.parse("2026-12-22T15:15:00Z")
    const plans = [{
      tier: "PRO",
      state: "CANCELING",
      allowModelChoice: true,
      currentPeriodStartTime: "2026-12-22T00:00:00Z",
      currentPeriodEndTime: "2026-12-30T00:00:00Z",
      passEndTime: "2026-12-30T00:00:00Z",
    }]
    const usage = {
      monthly: { usedPercent: 0.4840503675, startTime: "2026-12-22T00:00:00Z", endTime: "2026-12-30T00:00:00Z" },
      rollingWindow: { usedPercent: 1.824904875, startTime: "2026-12-22T12:37:42Z", endTime: "2026-12-22T17:37:42Z" },
      overageStatus: "OVERAGE_STATUS_DISABLED",
    }
    const ultra = {
      featureAvailable: true,
      activeWindow: { startTime: "2026-12-22T06:15:40Z", endTime: "2026-12-23T00:00:00Z", source: "DAILY_DROP" },
    }
    const out = _internal.buildUsage(plans, usage, ultra, now)
    expect(out.plan).toBe("Pro")
    expect(out.renew).toBe("off")
    expect(out.until).toBe("2026-12-30T00:00:00Z")
    expect(out.windows.map((w) => w.name)).toEqual(["This Pass", "Current session", "Ultra-fast"])
    expect(out.windows[0].used).toBeCloseTo(0.48405, 5)
    expect(out.windows[0].span).toBe(8 * 24 * 3600)
    expect(out.windows[0].display).toBe("Pass limit")
    expect(out.windows[1].used).toBeCloseTo(1.8249, 4)
    expect(out.windows[1].span).toBe(5 * 3600)
    expect(out.windows[2].aside).toBe(true)
    expect(out.windows[2].display).toBe("On · 8h 45m left")
  })

  test("omits Ultra-fast when it is off or expired", () => {
    const plans = [{ tier: "PRO", state: "ACTIVE" }]
    const usage = { monthly: { usedPercent: 2, startTime: "2026-12-22T00:00:00Z", endTime: "2026-12-30T00:00:00Z" } }
    const off = _internal.buildUsage(plans, usage, { featureAvailable: false }, Date.parse("2026-12-22T15:15:00Z"))
    expect(off.windows.map((w) => w.name)).toEqual(["This Pass"])
    expect(off.renew).toBe("auto")
    const expired = _internal.buildUsage(plans, usage, {
      featureAvailable: true,
      activeWindow: { endTime: "2026-12-22T15:00:00Z" },
    }, Date.parse("2026-12-22T15:15:00Z"))
    expect(expired.windows.map((w) => w.name)).toEqual(["This Pass"])
  })

  test("does not give a pending plan a renewal date or renewal state", () => {
    expect(_internal.planFields([{
      tier: "PRO",
      state: "PENDING_PAYMENT",
      currentPeriodEndTime: "2027-01-01T00:00:00Z",
    }])).toEqual({ plan: "Pro" })
    expect(_internal.planFields([{ tier: "PRO", state: "ACTIVE", currentPeriodEndTime: "2027-01-01T00:00:00Z" }]))
      .toEqual({ plan: "Pro", until: "2027-01-01T00:00:00Z", renew: "auto" })
    expect(_internal.planFields([{ tier: "PRO", state: "CANCELING", passEndTime: "2026-12-30T00:00:00Z" }]))
      .toEqual({ plan: "Pro", until: "2026-12-30T00:00:00Z", renew: "off" })
    expect(_internal.planFields([{ tier: "PRO", state: "ENDED", endTime: "2026-12-01T00:00:00Z" }]))
      .toEqual({ plan: "Pro", until: "2026-12-01T00:00:00Z", renew: "off" })
  })

  test("derives a user id from the browser sign-in parent", () => {
    expect(_internal.userIdFromParent("accounts/nova42luna-t7xvc978l/users/nova42luna-t7xvc978l"))
      .toBe("nova42luna-t7xvc978l")
    expect(_internal.userIdFromParent("accounts/a/users/")).toBe("")
    expect(_internal.userIdFromParent("")).toBe("")
  })
})

describe("browser PKCE contract", () => {
  test("creates an S256 verifier/challenge pair and a state", () => {
    const { verifier, challenge, state } = _internal.pkcePair()
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"))
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })

  test("builds the Nexus CLI authorize URL with loopback redirect", () => {
    const url = new URL(_internal.authorizeUrl({
      redirectUri: "http://127.0.0.1:54321/callback",
      challenge: "challenge",
      state: "state",
      host: "test-host",
    }))
    expect(url.origin + url.pathname).toBe("https://app.fireworks.ai/nexus/cli/authorize")
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("client")).toBe("nexus-cli")
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:54321/callback")
    expect(url.searchParams.get("host")).toBe("test-host")
  })

  test("explains token failures in actionable terms", () => {
    expect(_internal.tokenFailure(400, { error: "invalid_grant" })).toContain("expired")
    expect(_internal.tokenFailure(403, { error: "key_limit_reached" })).toContain("API key limit")
    expect(_internal.tokenFailure(403, { error: "account_suspended" })).toContain("billing")
    expect(_internal.tokenFailure(503, { error: "temporarily_unavailable" })).toContain("unavailable")
  })
})

describe("Magpie model shapes", () => {
  test("config and runtime models expose all protocols and effort variants", () => {
    const m = _internal.DEFAULT_MODELS.find((x) => x.id === "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast")
    const c = _internal.configModel(m)
    expect(c.also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai"])
    expect(c.reasoning).toBe(true)
    expect(Object.keys(c.variants)).toEqual(["low", "medium", "high", "max"])
    expect(c.attachment).toBe(true)
    const r = _internal.runtimeModel(m)
    expect(r.api.npm).toBe("@ai-sdk/openai-compatible")
    expect(r.also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai"])
    expect(r.capabilities.input.image).toBe(true)
    expect(r.limit).toEqual({ context: 1_048_576, output: 384_000 })
    expect(r.serviceTiers).toBeUndefined()
  })

  test("standard DeepSeek 1214 carries the priority tier without duplicating the model", () => {
    const m = _internal.DEFAULT_MODELS.find((x) => x.id === "accounts/fireworks/models/deepseek-v4p1-flash-1214")
    expect(_internal.runtimeModel(m).serviceTiers).toEqual(["priority"])
  })

  test("formats remaining time compactly", () => {
    expect(_internal.formatLeft(9 * 3600_000)).toBe("9h")
    expect(_internal.formatLeft(8 * 3600_000 + 45 * 60_000)).toBe("8h 45m")
    expect(_internal.formatLeft(2 * 24 * 3600_000 + 3 * 3600_000)).toBe("2d 3h")
    expect(_internal.formatLeft(45 * 60_000)).toBe("45m")
  })
})

describe("HTTP error semantics", () => {
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
  const verifyOk = () => new Response("", {
    status: 200,
    headers: { "x-fireworks-account-id": "acct", "x-fireworks-developer-email": "a@example.com" },
  })
  const monthly = {
    monthly: { usedPercent: 2, startTime: "2026-12-22T00:00:00Z", endTime: "2026-12-30T00:00:00Z" },
  }

  test("403 from plans is a refusal, not a sign-out; usage still renders", async () => {
    const realFetch = globalThis.fetch
    const key = "fw_mock_plan_403"
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes("/verifyApiKey")) return verifyOk()
      if (u.includes("/nexusPlans")) return json({ message: "plan unavailable" }, 403)
      if (u.includes("/nexusPlanUsage")) return json(monthly)
      if (u.includes("/nexusUltrafastStatus")) return json({}, 404)
      throw new Error(`unexpected request ${u}`)
    }
    try {
      const out = await _internal.readUsage(key, {
        type: "api",
        key,
        metadata: { accountId: "acct", userId: "user" },
      }, null)
      expect(out.signIn).toBeUndefined()
      expect(out.plan).toBeUndefined()
      expect(out.windows.map((w) => w.name)).toEqual(["This Pass"])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("403 from plan usage stays a kept error with the plan card intact", async () => {
    const realFetch = globalThis.fetch
    const key = "fw_mock_usage_403"
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes("/verifyApiKey")) return verifyOk()
      if (u.includes("/nexusPlans")) return json({ nexusPlans: [{ tier: "PRO", state: "ACTIVE", currentPeriodEndTime: "2027-01-01T00:00:00Z" }] })
      if (u.includes("/nexusPlanUsage")) return json({ message: "usage unavailable" }, 403)
      if (u.includes("/nexusUltrafastStatus")) return json({}, 404)
      throw new Error(`unexpected request ${u}`)
    }
    try {
      const out = await _internal.readUsage(key, {
        type: "api",
        key,
        metadata: { accountId: "acct", userId: "user" },
      }, null)
      expect(out.signIn).toBe("kept")
      expect(out.error).toContain("403")
      expect(out.plan).toBe("Pro")
      expect(out.windows).toEqual([])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("401 from plan usage is a sign-out", async () => {
    const realFetch = globalThis.fetch
    const key = "fw_mock_usage_401"
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes("/verifyApiKey")) return verifyOk()
      if (u.includes("/nexusPlans")) return json({ nexusPlans: [{ tier: "PRO", state: "ACTIVE" }] })
      if (u.includes("/nexusPlanUsage")) return json({ message: "key rejected" }, 401)
      if (u.includes("/nexusUltrafastStatus")) return json({}, 404)
      throw new Error(`unexpected request ${u}`)
    }
    try {
      let err
      try {
        await _internal.readUsage(key, {
          type: "api",
          key,
          metadata: { accountId: "acct", userId: "user" },
        }, null)
      } catch (e) {
        err = e
      }
      expect(err?.signIn).toBe("expired")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("verifyApiKey 403 is still a sign-out", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => json({ message: "bad key" }, 403)
    try {
      let err
      try {
        await _internal.identityOf("fw_mock_verify_403", { metadata: {} })
      } catch (e) {
        err = e
      }
      expect(err?.signIn).toBe("expired")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("verifyApiKey 403 HTML block page is a network problem, not a sign-out", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => new Response("<!doctype html><title>403</title>403 Forbidden", {
      status: 403,
      headers: { "content-type": "text/html; charset=UTF-8" },
    })
    try {
      let err
      try {
        await _internal.identityOf("fw_mock_verify_html403", { metadata: {} })
      } catch (e) {
        err = e
      }
      expect(err?.status).toBe(403)
      expect(err?.signIn).toBeUndefined()
      expect(err?.message).toContain("403 HTML")
      expect(err?.message).toContain("proxy")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("gateway fetch marks an HTML 403 as kept so Magpie does not lapse the account", async () => {
    const realFetch = globalThis.fetch
    const html = "<!doctype html><title>403</title>403 Forbidden"
    globalThis.fetch = async () => new Response(html, {
      status: 403,
      headers: { "content-type": "text/html; charset=UTF-8" },
    })
    try {
      const plugin = await _internal.makePlugin({})
      const opts = await plugin.auth.loader(async () => ({ type: "api", key: "fw_mock_gateway" }))
      const res = await opts.fetch("https://api.fireworks.ai/inference/v1/chat/completions", { method: "POST" })
      expect(res.status).toBe(403)
      expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
      expect(await res.text()).toBe(html)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("Chat Completions thinking/reasoning_effort conflict", () => {
  const CHAT = "https://api.fireworks.ai/inference/v1/chat/completions"
  const MESSAGES = "https://api.fireworks.ai/inference/v1/messages"

  async function sendViaLoader(url, body, headers = {}) {
    const realFetch = globalThis.fetch
    let seen = null
    globalThis.fetch = async (_input, init) => {
      seen = { body: init?.body, headers: new Headers(init?.headers) }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    }
    try {
      const plugin = await _internal.makePlugin({})
      const opts = await plugin.auth.loader(async () => ({ type: "api", key: "fw_mock_conflict" }))
      const res = await opts.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "999", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
      expect(res.status).toBe(200)
      return seen
    } finally {
      globalThis.fetch = realFetch
    }
  }

  test("drops thinking when reasoning_effort is also present on chat completions", async () => {
    const payload = {
      model: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex",
      messages: [{ role: "user", content: "ping" }],
      max_completion_tokens: 16,
      stream: false,
      reasoning_effort: "max",
      thinking: { type: "enabled" },
    }
    const seen = await sendViaLoader(CHAT, payload)
    const sent = JSON.parse(seen.body)
    expect(sent.thinking).toBeUndefined()
    expect(sent.reasoning_effort).toBe("max")
    expect(sent.model).toBe(payload.model)
    expect(sent.messages).toEqual(payload.messages)
    expect(seen.headers.get("content-length")).toBeNull()
    expect(seen.headers.get("content-type")).toBe("application/json")
    expect(seen.headers.get("authorization")).toBe("Bearer fw_mock_conflict")
  })

  test("drops thinking when reasoning.effort is present on chat completions", async () => {
    const payload = {
      model: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      messages: [{ role: "user", content: "ping" }],
      reasoning: { effort: "high" },
      thinking: { type: "enabled" },
    }
    const seen = await sendViaLoader(CHAT, payload)
    const sent = JSON.parse(seen.body)
    expect(sent.thinking).toBeUndefined()
    expect(sent.reasoning.effort).toBe("high")
  })

  test("leaves chat bodies alone when only one of the fields is present", async () => {
    const withThinkingOnly = { model: "m", messages: [], thinking: { type: "enabled" } }
    let seen = await sendViaLoader(CHAT, withThinkingOnly)
    expect(JSON.parse(seen.body)).toEqual(withThinkingOnly)
    expect(seen.headers.get("content-length")).toBe("999")

    const withNullThinking = { model: "m", messages: [], reasoning_effort: "max", thinking: null }
    seen = await sendViaLoader(CHAT, withNullThinking)
    expect(JSON.parse(seen.body)).toEqual(withNullThinking)

    const withEffortOnly = { model: "m", messages: [], reasoning_effort: "max" }
    seen = await sendViaLoader(CHAT, withEffortOnly)
    expect(JSON.parse(seen.body)).toEqual(withEffortOnly)
  })

  test("never strips the legitimate thinking block on Anthropic Messages", async () => {
    const payload = {
      model: "m",
      max_tokens: 32,
      thinking: { type: "enabled", budget_tokens: 1024 },
      reasoning_effort: "max",
      messages: [{ role: "user", content: "ping" }],
    }
    const seen = await sendViaLoader(MESSAGES, payload)
    expect(JSON.parse(seen.body)).toEqual(payload)
    expect(seen.headers.get("content-length")).toBe("999")
  })

  test("leaves non-JSON and Responses bodies untouched", async () => {
    let seen = await sendViaLoader(CHAT, "not json at all")
    expect(seen.body).toBe("not json at all")

    const responses = {
      model: "m",
      input: "ping",
      thinking: { type: "enabled" },
      reasoning: { effort: "max" },
    }
    seen = await sendViaLoader("https://api.fireworks.ai/inference/v1/responses", responses)
    expect(JSON.parse(seen.body)).toEqual(responses)
  })
})

describe("auth.action and provider.models", () => {
  const j = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

  test("action returns the Nexus billing and API keys pages", async () => {
    const plugin = await _internal.makePlugin({})
    expect(await plugin.auth.action(null, null, { id: "billing" })).toEqual({ url: "https://nexus.fireworks.ai/settings/billing" })
    expect(await plugin.auth.action(null, null, { id: "api-keys" })).toEqual({ url: "https://nexus.fireworks.ai/settings/api-keys" })
    let err
    try {
      await plugin.auth.action(null, null, { id: "nope" })
    } catch (e) {
      err = e
    }
    expect(err?.message).toContain("Unknown Fireworks Nexus action")
  })

  function mockNexus({ plans, catalogFail = false }) {
    return async (url) => {
      const u = String(url)
      if (u.includes("/verifyApiKey")) {
        return new Response("", { status: 200, headers: { "x-fireworks-account-id": "acct", "x-fireworks-developer-email": "a@example.com" } })
      }
      if (u.includes("/nexusPlans")) return j({ nexusPlans: plans })
      if (u.includes("/users?")) return j({ users: [{ name: "accounts/acct/users/u" }] })
      if (u.includes("/serverless/models")) {
        if (catalogFail) return j({ message: "catalog down" }, 500)
        return j(u.includes("use_cases=coding") ? coding : all)
      }
      throw new Error(`unexpected request ${u}`)
    }
  }

  test("an auto-only Pro plan exposes only Nexus Auto", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = mockNexus({ plans: [{ tier: "PRO", state: "ACTIVE", allowModelChoice: false }] })
    try {
      const plugin = await _internal.makePlugin({})
      const out = await plugin.provider.models(
        { models: _internal.defaultModelMap() },
        { auth: { type: "api", key: "fw_mock_models_auto_only", metadata: { accountId: "acct", userId: "u" } } },
      )
      expect(Object.keys(out)).toEqual(["auto"])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a plan with allowModelChoice gets the full live catalog", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = mockNexus({ plans: [{ tier: "PRO", state: "ACTIVE", allowModelChoice: true }] })
    try {
      const plugin = await _internal.makePlugin({})
      const out = await plugin.provider.models(
        { models: _internal.defaultModelMap() },
        { auth: { type: "api", key: "fw_mock_models_full", metadata: { accountId: "acct", userId: "u" } } },
      )
      const ids = Object.keys(out)
      expect(ids).toContain("auto")
      expect(ids).toContain("accounts/fireworks/models/deepseek-v4p1-flash-1214")
      expect(ids.length).toBeGreaterThanOrEqual(23)
      expect(out["accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast"].also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai"])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a catalog failure falls back to the saved list without a sign-out", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = mockNexus({ plans: [{ tier: "PRO", state: "ACTIVE", allowModelChoice: true }], catalogFail: true })
    try {
      const plugin = await _internal.makePlugin({})
      const out = await plugin.provider.models(
        { models: _internal.defaultModelMap() },
        { auth: { type: "api", key: "fw_mock_models_fallback", metadata: { accountId: "acct", userId: "u" } } },
      )
      expect(out[Symbol.for("magpie.fellBack")]).toBe(true)
      expect(String(out[Symbol.for("magpie.fellBackWhy")])).toContain("500")
      expect(out.auto).toBeTruthy()
      expect(out["accounts/fireworks/models/deepseek-v4p1-flash-1214"]).toBeTruthy()
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

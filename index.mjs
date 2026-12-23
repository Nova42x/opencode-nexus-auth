// Fireworks Nexus subscription plan (nexus.fireworks.ai) for Magpie.
//
// The plugin signs in to a Nexus account (browser PKCE approval or a Nexus API
// key), exposes the account's coding catalog, sends Chat Completions, Responses
// and Anthropic Messages requests to Nexus's /inference API, and reports the
// plan's monthly allowance, rolling session window and Ultra-fast boost.
//
// It follows the structure of the official Command Code plugin
// (@magpie-community/opencode-commandcode-auth) and Magpie's plugin hooks:
// https://usemagpie.ai/docs/zh/plugins

import { createServer } from "node:http"
import { createHash, randomBytes } from "node:crypto"
import { hostname } from "node:os"

const ID = "nexus-plan"
const PROVIDER_NAME = "Fireworks Nexus"
const API = "https://api.fireworks.ai"
// All three Nexus APIs live under this base: Magpie strips /v1 from the
// request path, so chat is /chat/completions, Responses /responses and
// Anthropic Messages /messages under /inference/v1.
const BASE = `${API}/inference/v1`
const WEB = "https://app.fireworks.ai"
const KEYS_URL = "https://nexus.fireworks.ai/settings/api-keys"
const BILLING_URL = "https://nexus.fireworks.ai/settings/billing"
const CHAT = "@ai-sdk/openai-compatible"
const MESSAGES = "@ai-sdk/anthropic"
const RESPONSES = "@ai-sdk/openai"
const OTHER_APIS = [MESSAGES, RESPONSES]
const FELL_BACK = Symbol.for("magpie.fellBack")
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")
const SIGN_IN_TIMEOUT = 10 * 60 * 1000
const IDENTITY_TTL = 10 * 60 * 1000
const MAX_OUTPUT = 131_072
const REQUEST_TIMEOUT = 12_000

const ICON = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiByeD0iNyIgZmlsbD0iI2Y5ZjdmNSIvPgogIDxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDMuMiAzLjIpIHNjYWxlKDAuMzAxMTc2KSI+CiAgICA8cGF0aCBkPSJNODEuNzA1OSA1NC4xODE4Qzc4LjUxNDIgNTQuNjAzOSA1NS40MDk1IDU2Ljc4NDcgNTUuNDA5NSA1Ni43ODQ3QzU1LjQwOTUgNTYuNzg0NyA3My41NTU1IDQxLjgxMTggNzUuODU5NCA0MC4wNDk2TDcyLjU2NTIgMzIuMDg2NEw1My4yNjkyIDUxLjM0NTVDNDcuMzE3MSA1Ny4yODU3IDQ5LjMyODQgNjIuMTQ3NiA1Ny43Mzc2IDYyLjE0NjZMODUgNjIuMTQ0N0w4MS43MDU5IDU0LjE4MThaTTEyLjQzNDggMzIuMDg2NEw5LjE0MDU3IDQwLjA0OTZDMTEuNDQ0NSA0MS44MTE4IDI5LjU5MDYgNTYuNzg0NyAyOS41OTA2IDU2Ljc4NDdDMjkuNTkwNiA1Ni43ODQ3IDYuNDg1ODMgNTQuNjAzOSAzLjI5NDI1IDU0LjE4MThMMy44MTQ3ZS0wNiA2Mi4xNDQ3TDI3LjI2MjUgNjIuMTQ2NkMzNS42NzE3IDYyLjE0NzYgMzcuNjgzIDU3LjI4NTcgMzEuNzMwOCA1MS4zNDU1TDEyLjQzNDggMzIuMDg2NFpNNTguNzY0NSAyMi44NTM0TDQ4LjM0NDUgNDguMDQ2QzQ1LjEzMDggNTUuODE2OSAzOS44Njk0IDU1LjgxNjkgMzYuNjU1NiA0OC4wNDZMMjYuMjM1NiAyMi44NTM0SDM0Ljg1MzJDMzUuNjAwOSAyNS42NTYxIDQyLjUgNDguMTQ3NiA0Mi41IDQ4LjE0NzZDNDIuNSA0OC4xNDc2IDQ5LjMxNjkgMjUuOTY0MSA1MC4xNDcgMjIuODUzNEg1OC43NjQ1WiIgZmlsbD0iIzI4MDAxNiIvPgogIDwvZz4KPC9zdmc+Cg==";

// Reasoning ladders published by Nexus CLI (lib/fireworks/reasoning.mjs).
const STANDARD_EFFORTS = ["low", "medium", "high"]
const MAX_EFFORTS = ["low", "medium", "high", "max"]
const AUTO_EFFORTS = ["low", "medium", "high", "xhigh", "max"]

const PLAN_NAMES = {
  PRO: "Pro",
  TEAMS: "Teams",
  TEAM: "Teams",
  ENTERPRISE: "Enterprise",
  PASS: "Pass",
}

const MODE_LABELS = {
  standard: "",
  priority: "Priority",
  fast: "Fast",
  ultrafast: "Ultra-fast",
  flex: "Flex",
}

const zeroCost = () => ({ input: 0, output: 0, cache: { read: 0, write: 0 } })

const AUTO_MODEL = {
  id: "auto",
  name: "Nexus Auto",
  context: 1_048_575,
  output: MAX_OUTPUT,
  images: true,
  efforts: AUTO_EFFORTS,
  cost: zeroCost(),
  tag: "",
  also: OTHER_APIS,
}

// A useful list before the account's live catalog is read. The live
// provider.models hook replaces it with the account's own coding catalog.
const DEFAULT_MODELS = [
  AUTO_MODEL,
  {
    id: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    context: 1_048_576,
    output: 384_000,
    images: true,
    efforts: MAX_EFFORTS,
    serviceTiers: ["priority"],
    cost: { input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } },
    tag: "1M",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast",
    name: "DeepSeek V4.1 Flash 1214 Ultra-fast",
    context: 1_048_576,
    output: 384_000,
    images: true,
    efforts: MAX_EFFORTS,
    cost: { input: 0.375, output: 1.5, cache: { read: 0.0075, write: 0 } },
    tag: "Ultra-fast",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex",
    name: "DeepSeek V4.1 Flash 1214 Flex",
    context: 1_048_576,
    output: 384_000,
    images: true,
    efforts: MAX_EFFORTS,
    cost: { input: 0.075, output: 0.6, cache: { read: 0, write: 0 } },
    tag: "Flex",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/models/glm-5p3",
    name: "GLM-5.3",
    context: 1_048_576,
    images: false,
    efforts: MAX_EFFORTS,
    tag: "1M",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/models/kimi-k3",
    name: "Kimi K3",
    context: 1_048_576,
    images: true,
    efforts: STANDARD_EFFORTS,
    tag: "1M",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/models/kimi-k3p1-pro",
    name: "Kimi K3.1 Pro",
    context: 1_048_576,
    images: true,
    efforts: STANDARD_EFFORTS,
    tag: "1M",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/models/minimax-m4",
    name: "MiniMax M4",
    context: 1_048_576,
    images: true,
    efforts: STANDARD_EFFORTS,
    tag: "1M",
    also: OTHER_APIS,
  },
  {
    id: "accounts/fireworks/models/muse-spark-open",
    name: "Muse Spark Open",
    context: 1_048_576,
    images: true,
    efforts: STANDARD_EFFORTS,
    serviceTiers: ["priority"],
    tag: "1M",
    also: OTHER_APIS,
  },
]

const identities = new Map()
const planCache = new Map()

// ---- small helpers -----------------------------------------------------------

function keyFingerprint(key) {
  return createHash("sha256").update(String(key)).digest("hex")
}

function stripAccountPrefix(value) {
  return String(value ?? "").trim().replace(/^accounts\//, "")
}

function userIdFromParent(value) {
  const match = /^accounts\/[^/]+\/users\/([^/]+)$/.exec(String(value ?? "").trim())
  return match?.[1] ?? ""
}

function expired(message) {
  return Object.assign(new Error(message || "Nexus rejected this key; sign in again."), { signIn: "expired" })
}

function httpError(message, status) {
  return Object.assign(new Error(message), { status })
}

function deadline(signal, ms = REQUEST_TIMEOUT) {
  const timeout = AbortSignal.timeout(ms)
  if (!signal) return timeout
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout])
  const ctl = new AbortController()
  const stop = () => ctl.abort()
  if (signal.aborted) ctl.abort()
  else signal.addEventListener("abort", stop, { once: true })
  timeout.addEventListener("abort", stop, { once: true })
  return ctl.signal
}

function isAuthStatus(status) {
  return status === 401 || status === 403
}

// A 403 that is an HTML page is not Fireworks saying the key is invalid: it
// is the network edge (Cloudflare) blocking the request, typically because
// this machine reaches api.fireworks.ai directly instead of through a proxy.
// Treating it as a sign-out would mark a perfectly good account as expired.
function isHtmlBlock(status, contentType, body) {
  if (status !== 403) return false
  const ct = String(contentType ?? "").toLowerCase()
  if (ct.includes("text/html")) return true
  return typeof body === "string" && /^\s*<!doctype html|^\s*<html[\s>]/i.test(body)
}

const BLOCKED_MESSAGE =
  "Fireworks API returned a 403 HTML page instead of an API reply. The network path is blocked (usually Cloudflare on a direct connection); check the proxy/network and try again. This is not an expired sign-in."

function errorText(body, fallback) {
  if (!body) return fallback
  if (typeof body === "string") return body
  return String(body?.message || body?.error?.message || body?.error || body?.detail || fallback || "")
}

async function jsonOf(res) {
  const text = await res.text().catch(() => "")
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function getJson(url, key, { signal, timeoutMs = REQUEST_TIMEOUT, authStatus = true } = {}) {
  let res
  try {
    res = await globalThis.fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: deadline(signal, timeoutMs),
    })
  } catch (e) {
    if (e?.name === "TimeoutError") throw new Error("Nexus didn't answer in time")
    throw new Error(`Couldn't reach Nexus (${e?.message || "network error"})`)
  }
  const body = await jsonOf(res)
  if (!res.ok) {
    // Only 401 from an authenticated account endpoint means the key is no
    // longer valid. 403 from plans/usage/catalog is a definite refusal for
    // this request (no plan, no standing, model/plan restriction), not a
    // sign-out; the agent must see the vendor's own 403.
    if (authStatus && res.status === 401) throw expired("Nexus rejected this key; sign in again.")
    if (isHtmlBlock(res.status, res.headers.get("content-type"), body)) throw httpError(BLOCKED_MESSAGE, 403)
    throw httpError(`Nexus answered ${res.status}${errorText(body, "") ? `: ${errorText(body, "")}` : ""}`, res.status)
  }
  return body
}

// ---- identity, plans and usage ------------------------------------------------

async function lookupUserId(key, accountId, email, { signal } = {}) {
  if (!email) return ""
  const query = new URLSearchParams({ filter: `email="${email}"`, pageSize: "2" })
  try {
    const body = await getJson(
      `${API}/v1/accounts/${encodeURIComponent(accountId)}/users?${query}`,
      key,
      { signal, timeoutMs: 10_000, authStatus: false },
    )
    const users = Array.isArray(body?.users) ? body.users : []
    const found = users.find((u) => String(u?.email ?? "").toLowerCase() === email.toLowerCase()) ?? users[0]
    const name = typeof found?.name === "string" ? found.name : ""
    return name.split("/").filter(Boolean).pop() || ""
  } catch {
    return ""
  }
}

async function identityOf(key, { metadata = {}, signal } = {}) {
  const fp = keyFingerprint(key)
  const hit = identities.get(fp)
  if (hit && Date.now() - hit.at < IDENTITY_TTL) return hit

  let res
  try {
    res = await globalThis.fetch(`${API}/verifyApiKey`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: deadline(signal, 10_000),
    })
  } catch (e) {
    if (e?.name === "TimeoutError") throw new Error("Nexus didn't answer the key check in time")
    throw new Error(`Couldn't reach Nexus (${e?.message || "network error"})`)
  }
  if (isHtmlBlock(res.status, res.headers.get("content-type"), "")) throw httpError(BLOCKED_MESSAGE, 403)
  if (isAuthStatus(res.status)) throw expired("Nexus rejected this key; sign in again.")
  if (!res.ok) throw httpError(`Nexus key check failed (${res.status})`, res.status)

  const accountId = stripAccountPrefix(res.headers.get("x-fireworks-account-id"))
  const email = String(res.headers.get("x-fireworks-developer-email") ?? "").trim()
  if (!accountId) throw new Error("Nexus didn't return an account for this key")

  let userId = String(metadata?.userId ?? "").trim() || userIdFromParent(metadata?.parent)
  if (metadata?.accountId && stripAccountPrefix(metadata.accountId) !== accountId) userId = ""
  if (!userId) userId = await lookupUserId(key, accountId, email, { signal })

  const id = { accountId, email, userId, at: Date.now() }
  identities.set(fp, id)
  return id
}

function planInForce(plans) {
  const list = Array.isArray(plans) ? plans : []
  return list.find((p) => p?.state === "ACTIVE" || p?.state === "CANCELING")
    ?? list.find((p) => p?.state !== "ENDED")
    ?? list[0]
    ?? null
}

function catalogPlan(plans) {
  const list = Array.isArray(plans) ? plans : []
  return list.find((p) => p?.state !== "ENDED") ?? list[0] ?? null
}

function planLimitsCatalogToAuto(plans) {
  const p = catalogPlan(plans)
  if (!p) return false
  // Only an in-force catalog plan can grant model choice; a replacement
  // waiting for payment does not.
  const inForce = p.state === "ACTIVE" || p.state === "CANCELING"
  if (inForce && p.allowModelChoice === true) return false
  const tier = String(p.tier ?? "").toUpperCase()
  return tier === "PRO" || tier === "TEAMS"
}

function planLabel(tier) {
  const key = String(tier ?? "").toUpperCase()
  if (PLAN_NAMES[key]) return PLAN_NAMES[key]
  if (!key) return ""
  return key.charAt(0) + key.slice(1).toLowerCase()
}

function planFields(plans) {
  const p = planInForce(plans)
  if (!p) return {}
  const out = {}
  const label = planLabel(p.tier)
  if (label) out.plan = label
  if (p.state === "ACTIVE" || p.state === "CANCELING") {
    const until = p.currentPeriodEndTime || p.passEndTime || p.endTime
    if (until) out.until = until
    out.renew = p.state === "CANCELING" ? "off" : "auto"
  } else if (p.state === "ENDED") {
    const until = p.endTime || p.currentPeriodEndTime || p.passEndTime
    if (until) out.until = until
    out.renew = "off"
  } else if (!p.state) {
    const until = p.currentPeriodEndTime || p.passEndTime || p.endTime
    if (until) out.until = until
    out.renew = "auto"
  }
  return out
}

async function plansOf(key, accountId, { signal } = {}) {
  const body = await getJson(
    `${API}/v1/accounts/${encodeURIComponent(accountId)}/nexusPlans`,
    key,
    { signal, timeoutMs: 10_000 },
  )
  const plans = Array.isArray(body?.nexusPlans) ? body.nexusPlans : []
  return { plans, plan: planInForce(plans), catalogPlan: catalogPlan(plans) }
}

async function usageOf(key, accountId, userId, { signal } = {}) {
  return getJson(
    `${API}/v1/accounts/${encodeURIComponent(accountId)}/users/${encodeURIComponent(userId)}/nexusPlanUsage`,
    key,
    { signal, timeoutMs: 12_000 },
  )
}

async function ultraOf(key, accountId, { signal } = {}) {
  try {
    return await getJson(
      `${API}/v1/accounts/${encodeURIComponent(accountId)}/nexusUltrafastStatus`,
      key,
      { signal, timeoutMs: 8_000, authStatus: false },
    )
  } catch {
    return null
  }
}

function secondsBetween(start, end) {
  const a = Date.parse(start)
  const b = Date.parse(end)
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.round((b - a) / 1000) : 0
}

function formatLeft(ms) {
  const mins = Math.max(0, Math.round(ms / 60_000))
  if (mins >= 1440) {
    const days = Math.floor(mins / 1440)
    const hours = Math.floor((mins % 1440) / 60)
    return hours ? `${days}d ${hours}h` : `${days}d`
  }
  if (mins >= 60) {
    const hours = Math.floor(mins / 60)
    const rest = mins % 60
    return rest ? `${hours}h ${rest}m` : `${hours}h`
  }
  return `${mins}m`
}

function buildUsage(plans, usage, ultra, now = Date.now()) {
  const windows = []
  const monthly = usage?.monthly
  if (monthly && Number.isFinite(monthly.usedPercent)) {
    windows.push({
      name: "This Pass",
      used: monthly.usedPercent,
      resetsAt: monthly.endTime,
      span: secondsBetween(monthly.startTime, monthly.endTime),
      display: "Pass limit",
    })
  }
  const rolling = usage?.rollingWindow
  if (rolling && Number.isFinite(rolling.usedPercent)) {
    windows.push({
      name: "Current session",
      used: rolling.usedPercent,
      resetsAt: rolling.endTime,
      span: secondsBetween(rolling.startTime, rolling.endTime) || 18_000,
    })
  }
  if (ultra?.featureAvailable === true && ultra?.activeWindow?.endTime) {
    // Shift the server's window onto this machine's clock when the two
    // clocks differ (as Nexus CLI does with readTime).
    const readTime = Date.parse(ultra.readTime)
    const skew = Number.isFinite(readTime) ? now - readTime : 0
    const end = Date.parse(ultra.activeWindow.endTime) + skew
    if (Number.isFinite(end) && end > now) {
      windows.push({
        name: "Ultra-fast",
        display: `On · ${formatLeft(end - now)} left`,
        resetsAt: new Date(end).toISOString(),
        aside: true,
      })
    }
  }
  const out = { windows, ...planFields(plans) }
  return out
}

function actionsFor(magpie) {
  if (!magpie?.cardActions) return undefined
  return [
    {
      id: "billing",
      label: "Billing",
      labels: { zh: "账单", "zh-TW": "帳單", ja: "請求", de: "Abrechnung" },
    },
    {
      id: "api-keys",
      label: "API keys",
      labels: { zh: "API 密钥", "zh-TW": "API 金鑰", ja: "APIキー", de: "API-Schlüssel" },
    },
  ]
}

async function readUsage(key, auth, magpie, { signal } = {}) {
  const id = await identityOf(key, { metadata: auth?.metadata, signal })
  const userId = id.userId
  const noUser = Object.assign(
    new Error("Nexus didn't return a user for this key, so plan usage can't be read."),
    { noUser: true },
  )
  const [planR, usageR, ultraR] = await Promise.allSettled([
    plansOf(key, id.accountId, { signal }),
    userId ? usageOf(key, id.accountId, userId, { signal }) : Promise.reject(noUser),
    ultraOf(key, id.accountId, { signal }),
  ])

  const authFailure = (r) => r.status === "rejected" && (r.reason?.signIn === "expired" || r.reason?.status === 401)
  if (authFailure(planR) || authFailure(usageR)) throw expired("Nexus rejected this key; sign in again.")

  if (usageR.status === "rejected") {
    const e = usageR.reason
    const out = {
      error: e?.message || "Couldn't read Nexus usage",
      signIn: "kept",
      windows: [],
      ...(planR.status === "fulfilled" ? planFields(planR.value.plans) : {}),
    }
    return out
  }

  const fp = keyFingerprint(key)
  const plans = planR.status === "fulfilled" ? planR.value.plans : (planCache.get(fp) ?? [])
  if (planR.status === "fulfilled") planCache.set(fp, planR.value.plans)
  const ultra = ultraR.status === "fulfilled" ? ultraR.value : null
  const out = buildUsage(plans, usageR.value, ultra, Date.now())
  const actions = actionsFor(magpie)
  if (actions) out.actions = actions
  // A clean read clears a previous sign-in mark in Magpie; do not claim a
  // renewal, because these keys have no refresh token.
  if (!out.plan && auth?.metadata?.plan) out.plan = auth.metadata.plan
  if (!out.until && auth?.metadata?.until) out.until = auth.metadata.until
  if (!out.renew && auth?.metadata?.renew) out.renew = auth.metadata.renew
  return out
}

// ---- model catalog ------------------------------------------------------------

function costFromPricing(pricing) {
  const out = zeroCost()
  for (const p of Array.isArray(pricing) ? pricing : []) {
    const sku = String(p?.sku ?? "").toLowerCase()
    const amount = Number(p?.amount)
    if (!Number.isFinite(amount)) continue
    if (sku.includes("output")) out.output = amount
    else if (sku.includes("cached") && !sku.includes("uncached")) out.cache.read = amount
    else if (sku.includes("input")) out.input = amount
  }
  return out
}

function effortsFor(baseId) {
  const s = String(baseId ?? "")
  if (/deepseek-v4p1-flash|glm-5p3/i.test(s)) return MAX_EFFORTS
  return STANDARD_EFFORTS
}

// Nexus CLI's static per-model output caps (model-specs.mjs). The catalog
// itself does not carry an output limit.
function outputFor(baseId) {
  const s = String(baseId ?? "")
  if (/^accounts\/fireworks\/models\/deepseek-v4p1-flash(?:-\d+)?$/.test(s)) return 384_000
  if (s === "accounts/fireworks/models/minimax-m3") return 512_000
  return MAX_OUTPUT
}

function variantsFrom(efforts) {
  return Object.fromEntries((efforts ?? []).map((e) => [e, { reasoningEffort: e }]))
}

function withModeName(name, mode) {
  const label = MODE_LABELS[mode] ?? ""
  if (!label) return name
  return name.toLowerCase().endsWith(label.toLowerCase()) ? name : `${name} ${label}`
}

function modelFromRow(row, key, mode, baseId, priority) {
  const context = Number(row?.context_length) > 0 ? Number(row.context_length) : 0
  const images = Array.isArray(row?.input_modalities) ? row.input_modalities.includes("image") : false
  const efforts = effortsFor(baseId)
  return {
    id: key,
    name: withModeName(String(row?.display_name || baseId), mode),
    context,
    output: outputFor(baseId),
    images,
    efforts,
    cost: costFromPricing(row?.pricing),
    tag: mode === "standard" ? (context >= 1_000_000 ? "1M" : "") : (MODE_LABELS[mode] ?? ""),
    also: OTHER_APIS,
    ...(mode === "standard" && priority ? { serviceTiers: ["priority"] } : {}),
  }
}

function isSkippedRow(row) {
  if (!row || typeof row !== "object") return true
  if (row.kind === "router" || row.usage_identifier === "auto" || row.id === "firerouter/auto") return true
  if (row.inference_geo === "us") return true
  const mode = String(row.serverless_mode ?? row.service_tier ?? "standard")
  if (mode === "spot" || mode === "flex-spot" || mode.includes("spot")) return true
  const usage = String(row.usage_identifier ?? "")
  if (usage.includes("-us") || String(row.id ?? "").endsWith("-us")) return true
  return false
}

function buildCatalog(codingBody, allBody) {
  const rawCoding = Array.isArray(codingBody?.data) ? codingBody.data : []
  if (!rawCoding.length) throw new Error("Nexus listed no coding models")
  const hasUseCases = rawCoding.some((r) => Array.isArray(r?.use_cases))
  const codingIds = new Set(
    rawCoding
      .filter((r) => !hasUseCases || (Array.isArray(r?.use_cases) && r.use_cases.includes("coding")))
      .map((r) => r?.id)
      .filter(Boolean),
  )
  // The query already asks for coding, but filter client-side too: the full
  // listing is used for priority/flex rows, and older gateways may ignore
  // the use_cases parameter. Untagged ultrafast rows of coding models stay,
  // as Nexus CLI's picker does.
  const codingRows = rawCoding.filter(
    (r) =>
      !hasUseCases
      || (Array.isArray(r?.use_cases) && r.use_cases.includes("coding"))
      || (String(r?.serverless_mode ?? "") === "ultrafast"
        && !(Array.isArray(r?.use_cases) && r.use_cases.length)
        && codingIds.has(r?.id)),
  )
  const allRows = Array.isArray(allBody?.data) ? allBody.data : []
  // The coding listing omits priority and flex rows for some models; the full
  // serverless listing has them. Keep only modes of models tagged for coding.
  const extraRows = allRows.filter(
    (r) => (r?.serverless_mode === "flex" || r?.serverless_mode === "priority") && codingIds.has(r?.id),
  )

  const rows = [...codingRows, ...extraRows]
  const order = []
  const groups = new Map()
  const priority = new Set()
  const seen = new Set()

  for (const row of rows) {
    if (isSkippedRow(row)) continue
    const mode = String(row.serverless_mode ?? row.service_tier ?? "standard")
    if (!["standard", "priority", "fast", "ultrafast", "flex"].includes(mode)) continue
    const baseId = String(row.id ?? "")
    if (!baseId) continue
    if (mode === "priority") {
      priority.add(baseId)
      continue
    }
    if (!groups.has(baseId)) {
      groups.set(baseId, { standard: null, variants: new Map() })
      order.push(baseId)
    }
    const g = groups.get(baseId)
    if (mode === "standard") {
      if (!g.standard) g.standard = row
      continue
    }
    const key = String(row.usage_identifier ?? "").trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    g.variants.set(key, { row, mode })
  }

  const out = { auto: AUTO_MODEL }
  for (const baseId of order) {
    const g = groups.get(baseId)
    if (g.standard) {
      out[baseId] = modelFromRow(g.standard, baseId, "standard", baseId, priority.has(baseId))
    }
    const variants = [...g.variants.entries()].sort((a, b) => {
      const orderOf = { fast: 0, ultrafast: 1, flex: 2 }
      return (orderOf[a[1].mode] ?? 9) - (orderOf[b[1].mode] ?? 9)
    })
    for (const [key, v] of variants) {
      out[key] = modelFromRow(v.row, key, v.mode, baseId, false)
    }
  }
  return out
}

async function fetchModelPages(path, key, { signal } = {}) {
  const rows = []
  let token = ""
  for (let page = 0; page < 20; page++) {
    const url = `${API}${path}${path.includes("?") ? "&" : "?"}pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`
    const body = await getJson(url, key, { signal, timeoutMs: 12_000, authStatus: false })
    if (Array.isArray(body?.data)) rows.push(...body.data)
    const next = String(body?.nextPageToken ?? body?.next_page_token ?? "")
    if (!next || next === token) break
    token = next
  }
  return { data: rows }
}

async function catalogOf(key, { signal } = {}) {
  const [coding, all] = await Promise.all([
    fetchModelPages("/v1/serverless/models?use_cases=coding", key, { signal }),
    fetchModelPages("/v1/serverless/models", key, { signal }).catch(() => null),
  ])
  return buildCatalog(coding, all)
}

async function liveModelMap(key, { signal } = {}) {
  const id = await identityOf(key, { signal })
  const fp = keyFingerprint(key)
  let plans = planCache.get(fp) ?? []
  try {
    plans = (await plansOf(key, id.accountId, { signal })).plans
    planCache.set(fp, plans)
  } catch (e) {
    if (e?.signIn === "expired") throw e
    // A transient plan failure keeps the last plan this process saw; a first
    // run has no prior answer and follows Nexus CLI's full-catalog fallback.
  }
  if (planLimitsCatalogToAuto(plans)) return { auto: AUTO_MODEL }
  return catalogOf(key, { signal })
}

// ---- configuration shapes -----------------------------------------------------

function configModel(m) {
  return {
    name: m.name,
    limit: { context: m.context ?? 0, output: m.output ?? MAX_OUTPUT },
    reasoning: !!m.efforts?.length,
    tool_call: true,
    ...(m.images ? { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } : {}),
    ...(m.efforts?.length ? { variants: variantsFrom(m.efforts) } : {}),
    ...(m.cost ? { cost: m.cost } : {}),
    ...(m.also?.length ? { also: m.also } : {}),
    ...(m.serviceTiers?.length ? { serviceTiers: m.serviceTiers } : {}),
    ...(m.tag ? { tag: m.tag } : {}),
  }
}

function runtimeModel(m) {
  return {
    id: m.id,
    providerID: ID,
    name: m.name ?? m.id,
    api: { id: m.id, url: BASE, npm: CHAT },
    status: "active",
    headers: {},
    options: {},
    cost: m.cost ?? zeroCost(),
    limit: { context: m.context ?? 0, output: m.output ?? MAX_OUTPUT },
    capabilities: {
      temperature: true,
      reasoning: !!m.efforts?.length,
      attachment: !!m.images,
      toolcall: true,
      input: { text: true, image: !!m.images, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: variantsFrom(m.efforts),
    ...(m.also?.length ? { also: m.also } : {}),
    ...(m.serviceTiers?.length ? { serviceTiers: m.serviceTiers } : {}),
    ...(m.tag ? { tag: m.tag } : {}),
  }
}

function defaultModelMap() {
  return Object.fromEntries(DEFAULT_MODELS.map((m) => [m.id, configModel(m)]))
}

// ---- browser sign-in (Nexus CLI's PKCE contract) -----------------------------

function pkcePair() {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const state = randomBytes(16).toString("base64url")
  return { verifier, challenge, state }
}

function authorizeUrl({ redirectUri, challenge, state, host }) {
  const query = new URLSearchParams({
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    redirect_uri: redirectUri,
    client: "nexus-cli",
    host: host || hostname() || "magpie",
  })
  return `${WEB}/nexus/cli/authorize?${query}`
}

function htmlPage(ok, title, text) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>html{color-scheme:light dark}body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:92vh;margin:0;color:#24202c;background:#faf8f5}@media(prefers-color-scheme:dark){body{color:#f2eef7;background:#17131f}}main{max-width:30rem;padding:1.5rem;text-align:center}.mark{font-size:2.5rem;line-height:1;color:${ok ? "#27965b" : "#c0392b"}}h1{font-size:1.35rem;margin:1rem 0 .5rem}p{margin:0;opacity:.8}</style>
<main><div class="mark">${ok ? "✓" : "✕"}</div><h1>${esc(title)}</h1><p>${esc(text)}</p></main></html>`
}

function tokenFailure(status, body) {
  const code = String(body?.error ?? "")
  if (code === "invalid_grant") return "The sign-in code expired or was already used. Try again."
  if (code === "access_denied") return "The sign-in was denied."
  if (code === "key_limit_reached") return `Your Nexus account has reached its API key limit. Delete an old key at ${KEYS_URL}, then sign in again.`
  if (code === "account_suspended") return `Your Nexus account is suspended. Check billing at ${BILLING_URL}, then try again.`
  if (code === "slow_down" || status === 429) return "Too many sign-in attempts. Wait a minute and try again."
  if (code === "temporarily_unavailable" || status === 503) return "Nexus sign-in is unavailable right now. Try again in a moment."
  if (code === "no_account") return "No Nexus account was selected. Try again."
  return `Nexus rejected the sign-in (${code || `HTTP ${status}`}).`
}

async function signInWithKey(key, extraMetadata = {}, { retries = 0, signal } = {}) {
  let last
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const id = await identityOf(key, { metadata: extraMetadata, signal })
      let plans = []
      try {
        plans = (await plansOf(key, id.accountId, { signal })).plans
        planCache.set(keyFingerprint(key), plans)
      } catch {
        // A valid key can still sign in when the plan lookup is slow.
      }
      const activePlan = planInForce(plans)
      const metadata = {
        ...(id.email ? { email: id.email } : {}),
        accountId: id.accountId,
        ...(id.userId ? { userId: id.userId } : {}),
        ...extraMetadata,
        ...planFields(plans),
        ...(activePlan?.tier ? { tier: activePlan.tier } : {}),
        ...(activePlan?.state ? { state: activePlan.state } : {}),
      }
      return {
        type: "success",
        provider: ID,
        key,
        accountId: id.email || id.accountId,
        metadata,
      }
    } catch (e) {
      last = e
      if (e?.signIn || e?.status === 401 || e?.status === 403 || attempt === retries) break
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  return { type: "failed", error: last?.message || "Nexus didn't accept this key." }
}

async function exchangeCode(code, verifier, redirectUri, signal) {
  let res
  try {
    res = await globalThis.fetch(`${WEB}/api/v2/nexus/cli/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        display_name: "magpie-nexus-plan",
      }),
      signal: deadline(signal, 20_000),
    })
  } catch (e) {
    return {
      type: "failed",
      error: e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "Timed out finishing the Nexus sign-in. Try again."
        : `Couldn't reach the Nexus sign-in service (${e?.message || "network error"}).`,
    }
  }
  const body = await jsonOf(res)
  if (!res.ok) return { type: "failed", error: tokenFailure(res.status, body) }
  const key = typeof body?.api_key === "string" ? body.api_key.trim() : ""
  const keyId = typeof body?.key_id === "string" ? body.key_id : ""
  if (!key.startsWith("fw_") || !keyId) {
    return { type: "failed", error: "Nexus returned an unexpected sign-in response. Try again." }
  }
  const extra = {
    authMethod: "browser",
    ...(keyId ? { keyId } : {}),
    ...(typeof body?.parent === "string" && body.parent ? { parent: body.parent } : {}),
    ...(typeof body?.expire_time === "string" && body.expire_time ? { expiresAt: body.expire_time } : {}),
  }
  return signInWithKey(key, extra, { retries: 2, signal })
}

async function browserSignIn(_inputs, { signal } = {}) {
  const { verifier, challenge, state } = pkcePair()
  let authSignal = signal
  let status = { state: "waiting" }
  let settle
  const done = new Promise((resolve) => (settle = resolve))
  let server
  let timer
  let closed = false

  const finish = (next, result) => {
    if (status.state !== "waiting") return
    status = next
    settle(result)
  }
  const closeLater = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    setTimeout(() => {
      try {
        server?.close()
      } catch {}
    }, 800).unref?.()
  }
  const cancel = () => {
    finish({ state: "canceled" }, { type: "failed", error: "The sign-in was canceled." })
    closeLater()
  }
  const reply = (res, code, title, text) => {
    res.writeHead(code, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    })
    res.end(htmlPage(code === 200, title, text))
  }

  server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1")
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
        return res.end("Not found")
      }
      if (req.method !== "GET") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" })
        return res.end("Method not allowed")
      }
      if (status.state !== "waiting") return reply(res, 409, "This sign-in is already complete", "You can close this tab.")
      if (url.searchParams.get("state") !== state) {
        return reply(res, 403, "This link isn't from this sign-in", "Start the sign-in again from Magpie.")
      }
      const error = url.searchParams.get("error")
      if (error) {
        const msg = error === "access_denied" ? "The sign-in was denied." : (url.searchParams.get("error_description") || error)
        finish({ state: "failed", error: msg }, { type: "failed", error: msg })
        closeLater()
        return reply(res, 400, "Sign-in didn't finish", msg)
      }
      const code = String(url.searchParams.get("code") || "").trim()
      if (!code) {
        const msg = "Nexus sent no sign-in code."
        finish({ state: "failed", error: msg }, { type: "failed", error: msg })
        closeLater()
        return reply(res, 400, "Sign-in didn't finish", msg)
      }
      const result = await exchangeCode(code, verifier, redirectUri, authSignal)
      if (result.type === "success") {
        finish({ state: "done", who: result.accountId }, result)
        closeLater()
        return reply(res, 200, "You're signed in to Nexus", `${result.metadata?.email || "Your Nexus account"} is connected. You can close this tab and return to Magpie.`)
      }
      finish({ state: "failed", error: result.error }, result)
      closeLater()
      return reply(res, 400, "Sign-in didn't finish", result.error || "Start the sign-in again from Magpie.")
    } catch (e) {
      const msg = e?.message || "Sign-in failed unexpectedly."
      finish({ state: "failed", error: msg }, { type: "failed", error: msg })
      closeLater()
      try {
        reply(res, 500, "Sign-in didn't finish", msg)
      } catch {}
    }
  })

  let redirectUri = ""
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
  } catch (e) {
    throw new Error(`Couldn't start the local Nexus sign-in callback (${e?.message || "port error"}).`)
  }
  const port = server.address()?.port
  redirectUri = `http://127.0.0.1:${port}/callback`
  timer = setTimeout(() => {
    const msg = "The Nexus sign-in timed out. Try again."
    finish({ state: "failed", error: msg }, { type: "failed", error: msg })
    closeLater()
  }, SIGN_IN_TIMEOUT)
  timer.unref?.()
  if (signal) {
    if (signal.aborted) cancel()
    else signal.addEventListener("abort", cancel, { once: true })
  }

  return {
    url: authorizeUrl({ redirectUri, challenge, state }),
    instructions: "Sign in to Fireworks Nexus in your browser and approve access for this computer. The browser returns here automatically.",
    method: "auto",
    callback: async (_code, { signal: callbackSignal } = {}) => {
      if (callbackSignal) {
        authSignal = callbackSignal
        if (callbackSignal.aborted) cancel()
        else callbackSignal.addEventListener("abort", cancel, { once: true })
      }
      return done
    },
  }
}

async function apiKeySignIn(inputs = {}) {
  const key = String(inputs?.apiKey ?? "").trim()
  if (!key) return { type: "failed", error: "Paste a Nexus API key." }
  if (!key.startsWith("fw_")) return { type: "failed", error: `A Nexus API key starts with fw_. Create one at ${KEYS_URL}.` }
  return signInWithKey(key, { authMethod: "api-key" })
}

// ---- the plugin ---------------------------------------------------------------

// OpenCode's openai-compatible provider can put an unknown `thinking` option
// into the Chat Completions body next to `reasoning_effort`. Fireworks rejects
// that combination with 400 invalid_request. Drop `thinking` on the chat path
// only when a reasoning effort is also given; Anthropic Messages keeps its
// legitimate `thinking` block, and Responses uses `reasoning`.
async function normalizeChatCompletionBody(url, init, input) {
  let path = ""
  try {
    path = new URL(String(url)).pathname
  } catch {
    return null
  }
  if (!/\/chat\/completions\/?$/.test(path)) return null
  let raw = init?.body
  if (raw == null && input instanceof Request) raw = await input.clone().text()
  let text
  if (typeof raw === "string") text = raw
  else if (raw instanceof Uint8Array) text = new TextDecoder().decode(raw)
  else if (raw instanceof ArrayBuffer) text = new TextDecoder().decode(new Uint8Array(raw))
  else return null
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return null
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null
  if (!Object.hasOwn(body, "thinking") || body.thinking == null) return null
  const effort =
    (typeof body.reasoning_effort === "string" && body.reasoning_effort.trim()) ||
    (body.reasoning && typeof body.reasoning === "object" && typeof body.reasoning.effort === "string" && body.reasoning.effort.trim()) ||
    ""
  if (!effort) return null
  delete body.thinking
  return JSON.stringify(body)
}

export const _internal = {
  ID,
  BASE,
  DEFAULT_MODELS,
  AUTO_MODEL,
  buildCatalog,
  buildUsage,
  costFromPricing,
  effortsFor,
  outputFor,
  userIdFromParent,
  planFields,
  planLimitsCatalogToAuto,
  formatLeft,
  pkcePair,
  authorizeUrl,
  tokenFailure,
  configModel,
  runtimeModel,
  defaultModelMap,
  isSkippedRow,
  actionsFor,
  identityOf,
  readUsage,
  isHtmlBlock,
  normalizeChatCompletionBody,
  makePlugin: NexusPlanPlugin,
}

export async function NexusPlanPlugin({ client, magpie } = {}) {
  return {
    auth: {
      provider: ID,
      icon: ICON,
      methods: [
        {
          type: "oauth",
          label: "Nexus account (browser)",
          authorize: browserSignIn,
        },
        {
          type: "api",
          label: "Nexus API key",
          placeholder: "fw_…",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: `Nexus API key (create one at ${KEYS_URL})`,
              placeholder: "fw_…",
              validate: (v) => {
                const s = String(v ?? "").trim()
                if (!s) return "Paste a Nexus API key."
                if (!s.startsWith("fw_")) return "A Nexus API key starts with fw_."
                return undefined
              },
            },
          ],
          authorize: apiKeySignIn,
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return {
          baseURL: BASE,
          apiKey: auth.key,
          headers: { Authorization: `Bearer ${auth.key}` },
          async fetch(input, init = {}) {
            const current = (await getAuth()) ?? auth
            const key = current?.key
            if (!key) {
              return new Response(JSON.stringify({ error: { message: "Fireworks Nexus is not signed in." } }), {
                status: 401,
                headers: { "content-type": "application/json" },
              })
            }
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
            headers.set("Authorization", `Bearer ${key}`)
            headers.set("x-api-key", key)
            let target = input
            let nextInit = { ...init, headers }
            try {
              const normalized = await normalizeChatCompletionBody(input instanceof Request ? input.url : String(input), init, input)
              if (normalized !== null) {
                const out = new Headers(headers)
                out.delete("content-length")
                out.delete("content-encoding")
                if (input instanceof Request) {
                  target = new Request(input, { ...init, body: normalized, headers: out })
                  nextInit = undefined
                } else {
                  nextInit = { ...init, body: normalized, headers: out }
                }
              }
            } catch {}
            const res = await globalThis.fetch(target, nextInit)
            // Tell Magpie that a 403 HTML block page is a network problem, not
            // a rejected sign-in, so the account isn't marked as lapsed.
            if (isHtmlBlock(res.status, res.headers.get("content-type"), "")) {
              const out = new Headers(res.headers)
              out.set("x-magpie-sign-in", "kept")
              return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out })
            }
            return res
          },
        }
      },
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) {
          return { error: "not signed in", signIn: "kept", windows: [] }
        }
        try {
          return await readUsage(auth.key, auth, magpie)
        } catch (e) {
          if (e?.signIn === "expired" || e?.status === 401) {
            return { error: e.message || "Nexus rejected this key; sign in again.", signIn: "expired", windows: [] }
          }
          return {
            error: e?.message || "Couldn't read Nexus usage.",
            signIn: "kept",
            windows: [],
            ...(auth.metadata?.plan ? { plan: auth.metadata.plan } : {}),
            ...(auth.metadata?.until ? { until: auth.metadata.until } : {}),
            ...(auth.metadata?.renew ? { renew: auth.metadata.renew } : {}),
          }
        }
      },
      async action(_getAuth, _provider, { id } = {}) {
        if (id === "billing") return { url: BILLING_URL }
        if (id === "api-keys") return { url: KEYS_URL }
        throw new Error(`Unknown Fireworks Nexus action: ${id}`)
      },
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: PROVIDER_NAME,
        npm: CHAT,
        api: BASE,
        website: "https://nexus.fireworks.ai/",
        keysUrl: KEYS_URL,
        ...was,
        models: { ...defaultModelMap(), ...(was.models ?? {}) },
      }
    },
    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        try {
          const live = await liveModelMap(auth.key, { signal })
          const out = Object.fromEntries(Object.entries(live).map(([id, m]) => [id, runtimeModel({ ...m, id })]))
          return out
        } catch (e) {
          if (e?.signIn === "expired" || e?.status === 401) throw expired(e.message)
          // If the last plan read says this account may only use Nexus Auto,
          // keep the fallback list to auto as well: never expose direct models
          // the plan would refuse.
          const autoOnly = planLimitsCatalogToAuto(planCache.get(keyFingerprint(auth.key)) ?? [])
          const out = autoOnly
            ? { auto: runtimeModel({ ...AUTO_MODEL, id: "auto" }) }
            : { ...provider.models }
          out[FELL_BACK] = true
          out[FELL_BACK_WHY] = e?.message || "Nexus's model catalog couldn't be read; showing the saved list."
          return out
        }
      },
    },
  }
}

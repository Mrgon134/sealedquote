# Changelog

## Unreleased (security hardening)

- **Counter no longer leaks the floor.** Below-bound offers previously
  countered at the midpoint of [bound, list], which reveals the bound
  exactly (`bound = 2*counter - list`). Counters now come only from the
  seller's pre-committed per-product `counterPrice`
  (`bound <= counterPrice <= price`, validated); without one on every
  item, the offer is `rejected` with no counter and no agreed total.
- **One-round lock cannot be reset.** The negotiation round is locked
  per seller per product-id set for a store's lifetime, shared across
  negotiation sessions, RFQ negotiation, and MCP; varying `rfq.id` or
  quantities no longer resets it. `negotiateWithSeller(s)` reject
  `{ catalog }` entries (fresh store per call would reset the lock) —
  pass a persistent `createStore(catalog)` store. Multi-seller
  negotiation pre-checks every seller before consuming any round.
  The local CLI documents that it is not a security boundary (catalog
  holder sees floors; each invocation is a fresh process).
- **Handoff URLs are catalog-only.** `checkoutUrl`/`webhookUrl` were
  removed from handoff requests (library + MCP + OpenAPI spec); both
  come only from `shop.checkoutUrl` / `shop.webhookUrl` in the seller
  catalog, so a caller cannot redirect buyers or receipt payloads.
  Unknown handoff fields are rejected. Consent stays fail-closed
  (`consent === true`) and agreed totals must still match list or the
  exact negotiated total.
- **Next.js snippet hardened:** mandatory placeholder header auth
  (401, fail-closed when env token unset), one negotiate+arbitrate per
  RFQ item-set (second call 409), rate-limit guidance. `arbitrate()`
  now validates quote consistency (shared currency/rfqId, safe-integer
  totals, valid statuses incl. `rejected`) and documents that it cannot
  verify authenticity — only arbitrate internally produced quotes, once.
- Core hardening: safe-integer overflow checks on quantities/totals;
  strict catalog validation (unknown root/shop/product fields rejected,
  so a `floorprice` typo fails loudly); shop/product names reject
  newlines/control characters; `verifyReceipt` returns false (never
  throws) for malformed `now`/future-issued receipts; MCP notifications
  never execute tools, protocol-version negotiation only echoes
  supported versions, unknown tool arguments are rejected, and stdio
  lines are capped at 1MB.

## 0.1.0

Initial local MVP (not yet published to npm or GitHub).

SealedQuote — the missing negotiation layer for agentic commerce. ACP/UCP
standardize catalog/cart/checkout, AP2 proves payment authorization, and
MCP connects tools; none of them is built for quote/negotiation.
SealedQuote sits before checkout. (No ACP/UCP/AP2 compliance is claimed;
protocol adapters are roadmap items.)

- Core library (`src/index.js`, types in `src/index.d.ts`): strict seller
  catalog validation, product search, quote engine, multi-seller RFQ
  (`requestQuotes`) with sealed quotes and unavailable markers, exactly
  one negotiation round per seller per RFQ inside sealed seller floors,
  an arbiter (`arbitrate`) that picks the cheapest quote at/under the
  buyer's private ceiling — the ceiling is never echoed, and no-deal
  reveals neither the ceiling nor the gap — consent-gated checkout
  handoff adapters (`checkout-url` https-only, `webhook` payload object
  that is never sent automatically, `whatsapp` wa.me regional adapter),
  and a SHA-256 receipt with expiry and verifier. Floors and ceilings
  never appear in outputs, errors, or logs.
- CLI (`bin/sealedquote.mjs`): `init`, `validate`, `quote` (optional
  `--offer`), `rfq` (many `--seller` catalogs, optional `--offer` and
  `--ceiling` arbiter decision), and `mcp` — a hand-rolled MCP stdio
  server (newline-delimited JSON-RPC) exposing `search_products`,
  `get_quote`, `request_quotes`, `negotiate`, `arbitrate`, and
  `create_order_handoff`. Negotiation is one round per seller per MCP
  session.
- JSON Schemas in `schemas/` (catalog, rfq, quote, receipt) and a
  design-only `openapi.yaml` (spec only; no HTTP server yet — current
  implementation is library + CLI + MCP).
- Examples: fictional B2B procurement demo in `examples/b2b-procurement/`
  (3 USD sellers, RFQ → quotes → negotiation → arbiter → consent →
  receipt → checkout-url), WhatsApp regional adapter example in
  `examples/whatsapp-regional/`, and a Next.js route-handler snippet in
  `examples/nextjs-route-handler/`.
- Zero runtime dependencies; Node >= 20; tests via `node:test`.

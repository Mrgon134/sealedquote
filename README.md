# SealedQuote

**The missing negotiation layer for agentic commerce.**

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)
![Status: pre-release v0.1](https://img.shields.io/badge/status-pre--release%20v0.1-orange.svg)

> **Live demo:** https://sealedquote-irfzaas-projects.vercel.app — run the full RFQ → sealed quotes → one negotiation round → arbiter → consent → receipt flow in your browser.
>
> **Pre-release status (honest):** SealedQuote v0.1 is an MVP. The demo above is live and this repo is public; the npm package is **not published yet** — no stars, no users claimed. Anything below labeled "after publish" is a plan. What exists today: a zero-dependency Node.js library + CLI + MCP server + browser demo + JSON Schemas + an OpenAPI spec, runnable from source: `git clone https://github.com/Mrgon134/sealedquote.git`.

---

## The problem

AI agents can already *checkout*. They cannot *negotiate*.

The agentic commerce stack is being standardized fast — but only from the cart onwards:

| Layer | Who is standardizing it | What it covers |
|---|---|---|
| Catalog / cart / checkout | **ACP** (OpenAI + Stripe), **UCP** (Google, Shopify, and partners) | Product discovery, cart, checkout session |
| Payment authorization | **AP2** (Agent Payments Protocol) | Proving a human authorized a payment |
| Tool access | **MCP** (Model Context Protocol) | Connecting agents to tools and data |
| **Quote / negotiation** | **— nobody —** | **RFQ, sealed quotes, price negotiation, winner selection** |

Meanwhile, real B2B procurement still runs on email threads and spreadsheets: a buyer asks five suppliers for a quote, waits, compares replies by hand, negotiates one round, gets sign-off, and only then places an order. No agent can do that today, because there is no open, deterministic protocol for the step *before* checkout.

**SealedQuote sits before checkout.** It is not ACP/UCP/AP2-compliant and does not claim to be — adapters for those protocols are on the roadmap. It fills the gap they leave open.

```mermaid
flowchart LR
    subgraph SQ["SealedQuote (this project)"]
        A[RFQ to many sellers] --> B[Sealed quotes<br/>floors never returned]
        B --> C[One bounded<br/>negotiation round]
        C --> D[Arbiter:<br/>winner or no-deal]
        D --> E[Explicit consent flag<br/>fail-closed]
        E --> F[Tamper-evident<br/>SHA-256 receipt]
    end
    F --> G[Checkout handoff<br/>URL / webhook / WhatsApp adapter]
    G -.-> H[ACP / UCP checkout<br/>AP2 payment authorization<br/>— roadmap adapters —]
```

## How it works

1. **RFQ** — a buyer agent sends one request for quote (items + quantities + currency; no ceiling, no deadline field in v0.1) to many sellers.
2. **Sealed quotes** — each seller replies with a quote at list total, or an unavailable marker. Seller floors are **never returned by the API** — not in quotes, receipts, handoffs, or MCP responses.
3. **One bounded negotiation round** — the buyer may make **one offer per seller per product** within a persistent store/server (see the honest limits in [Security model](#security-model)). An offer at or above the seller's bound is accepted at the offered total (never above list). An offer below the bound is either countered at the seller's **pre-committed `counterPrice`** (a per-product catalog value the seller chose in advance to disclose, never computed from the floor) — or **rejected with no counter** if the seller pre-committed none.
4. **Arbiter** — deterministic code (not an LLM) picks the cheapest eligible quote at or under the buyer's **private ceiling**, or declares **no-deal**. The ceiling is passed only to the arbiter; it is not part of the RFQ and is never echoed in the result.
5. **Explicit consent flag, fail-closed** — handoff requires `consent: true`; anything else throws. The flag itself does not prove *which* human consented: binding consent to a human identity is the responsibility of the channel/embedder (a signed consent token is on the roadmap).
6. **Receipt** — the outcome carries a SHA-256 **tamper-evident integrity hash — not a signature, and not proof of payment**. Anyone can recompute it, so it only detects tampering when the original hash is compared via a trusted channel. HMAC-signed receipts are on the roadmap.
7. **Handoff** — the agreed deal hands off to checkout via URL, webhook payload, or a messaging adapter (e.g. WhatsApp). The `checkoutUrl` comes **only from the merchant's catalog** and cannot be overridden by the request. SealedQuote never takes payment, never holds custody of funds, and never auto-sends the handoff.

```mermaid
sequenceDiagram
    participant Buyer as Buyer agent
    participant SQ as SealedQuote
    participant Sellers as Sellers (n)
    participant Embedder as Channel / embedder
    Buyer->>SQ: RFQ (items, qty, currency)
    SQ->>Sellers: RFQ
    Sellers-->>SQ: Sealed quotes (list totals only)
    Buyer->>SQ: One offer round per seller
    SQ->>Sellers: Offer
    Sellers-->>SQ: Accepted / pre-committed counter / rejected
    Buyer->>SQ: Arbitrate vs private ceiling
    SQ-->>Buyer: Winner ≤ ceiling, or no-deal
    Embedder->>SQ: consent: true (embedder binds this to a human)
    SQ-->>Buyer: Receipt hash + checkout handoff
```

## Quickstart (from source — the only way today)

Requires Node.js ≥ 20. Zero dependencies. The example sellers are fictional; amounts are integers in the smallest currency unit (USD cents here).

```bash
# Placeholder repo path — the GitHub repo is not created yet (see PUBLISH-PACKET.md)
git clone https://github.com/Mrgon134/sealedquote.git
cd sealedquote

# Validate a seller catalog
node bin/sealedquote.mjs validate examples/b2b-procurement/seller-acme.json

# List-price quote for 50 SaaS seats from one seller
node bin/sealedquote.mjs quote examples/b2b-procurement/seller-acme.json --item saas-seat:50

# RFQ to three sellers, one offer round (520000), arbiter vs private ceiling (560000)
node bin/sealedquote.mjs rfq examples/b2b-procurement/rfq.json \
  --seller examples/b2b-procurement/seller-acme.json \
  --seller examples/b2b-procurement/seller-globex.json \
  --seller examples/b2b-procurement/seller-initech.json \
  --offer 520000 --ceiling 560000

# Full scripted demo: RFQ → quotes → one round → arbiter → consent flag → receipt → handoff
node examples/b2b-procurement/demo.mjs

# MCP server over stdio (first catalog = primary seller; point an MCP client at this)
node bin/sealedquote.mjs mcp examples/b2b-procurement/seller-acme.json \
  --seller examples/b2b-procurement/seller-globex.json \
  --seller examples/b2b-procurement/seller-initech.json
```

CLI commands: `init`, `validate`, `quote`, `rfq`, `mcp` (see `node bin/sealedquote.mjs --help`).

Open `demo/index.html` in a browser for the interactive B2B procurement demo. No build step, no server.

### After publish (not live yet)

Once published to npm — pending a name-availability check for `sealedquote`, with a scoped-name fallback — usage will look like:

```bash
# NOT LIVE YET — do not run until the package actually exists on npm
npx sealedquote validate catalog.json
npx sealedquote mcp catalog.json
```

## Library API (multi-seller first)

The core multi-seller flow is a plain library API — deterministic, no network, no LLM in the decision path. This mirrors `examples/b2b-procurement/demo.mjs`:

```js
import { readFileSync } from 'node:fs';
import {
  arbitrate,
  createStore,
  negotiateWithSellers,
  requestQuotes,
  verifyReceipt,
} from './src/index.js'; // after publish: from 'sealedquote'

const load = (name) =>
  JSON.parse(readFileSync(`examples/b2b-procurement/${name}`, 'utf8'));

// One persistent store per seller. Reuse these instances — the
// one-round bound lives in the store, so a fresh store is a fresh session.
const sellers = ['seller-acme.json', 'seller-globex.json', 'seller-initech.json']
  .map((file) => createStore(load(file)));

// RFQ: items + currency only. No ceiling, no deadline in v0.1.
const rfq = { id: 'rfq-demo-001', currency: 'USD', items: [{ sku: 'saas-seat', qty: 50 }] };

// Sealed quotes: list totals only; floors are never returned.
const quoted = requestQuotes(sellers, rfq);

// Exactly one negotiation round per seller at the buyer's offer total (USD cents).
const negotiated = negotiateWithSellers(sellers, rfq, 520_000);

// Arbiter against the buyer's private ceiling. The ceiling is never
// returned — only the winner (or no-deal) is.
const decision = arbitrate(negotiated.quotes, { ceiling: 560_000 });

if (decision.status === 'winner') {
  const winnerStore = sellers.find((s) => s.sellerId === decision.winner.sellerId);
  const handoff = winnerStore.createOrderHandoff({
    items: rfq.items,
    agreedTotal: decision.winner.total, // exact negotiated total
    consent: true, // explicit consent flag, fail-closed; the embedder
                   // is responsible for binding this to a real human
    adapter: 'checkout-url', // URL comes from the merchant catalog only
  });
  console.log(handoff.checkoutUrl);
  console.log(handoff.receipt.hash, verifyReceipt(handoff.receipt));
} else {
  console.log('no-deal'); // every eligible quote above the ceiling
}
```

Single-seller helpers (`validateCatalog`, `searchProducts`, `getQuote`, negotiation sessions, receipt create/verify) are exported from the same entry point. TypeScript type definitions, JSON Schemas for catalog/RFQ/quote/receipt, and an OpenAPI spec are included in the repo. Note: the OpenAPI file is a **spec** — an HTTP server implementing it is roadmap, not shipped.

## MCP tools

Run `sealedquote mcp <catalog.json> [--seller <catalog.json> ...]` to expose owner-configured sellers to any MCP-capable agent over stdio. Six tools ship today:

| Tool | What it does |
|---|---|
| `search_products` | Search a seller's catalog (public fields only — floors never returned) |
| `get_quote` | Price a set of items at list price from one seller |
| `request_quotes` | Send an RFQ to every configured seller; sealed quotes back |
| `negotiate` | Submit the **one** allowed offer to one seller for a product; a second round in the same server session is rejected |
| `arbitrate` | Pick the cheapest quote at or under the private ceiling, or no-deal; the ceiling is never echoed |
| `create_order_handoff` | With an explicit consent flag, produce the checkout handoff + receipt. Sends nothing automatically |

## Security model

What SealedQuote does — and, just as important, what it does **not** do:

- **Floors never returned by the API.** A seller's floor/bound and a buyer's ceiling are inputs to deterministic local code. Neither is serialized into quotes, receipts, handoffs, or MCP responses.
- **One bounded round, pre-committed counters.** One offer per seller per product in a persistent store/server (changing quantities or the RFQ id does not reset it). A below-bound offer is countered only at the per-product `counterPrice` values the seller pre-committed in the catalog to disclose, or rejected with no counter — the counter is never derived from the floor (no midpoint arithmetic), so it carries no information about the bound beyond what the seller chose to reveal.
- **Honest limits of the one-round bound.** The bound holds only inside a persistent store/server instance. The local CLI is **not a security boundary**: whoever holds the catalog file can read the floor in it. Restarting the server or creating a fresh store starts a new session — preventing reset-based probing (persistent sessions, identity, rate limits) is the embedder's responsibility. And acceptance vs rejection inherently leaks **1 bit** — whether the offer met the bound. One bounded round limits probing; it does not make information leakage impossible.
- **Consent flag is fail-closed, not identity proof.** No `consent: true` → no handoff; there is no auto-approve or timeout-approve path. But the flag does not prove a specific human consented — binding it to a human identity is the channel/embedder's job. A signed consent token is on the roadmap.
- **`checkoutUrl` is catalog-only.** The checkout URL comes from the merchant's catalog configuration and cannot be overridden by a handoff request, so an agent cannot redirect a consented deal to an arbitrary URL.
- **No payments, no custody, no auto-send.** SealedQuote never charges, holds, escrows, or moves money, and handoffs are produced, not dispatched. Checkout and payment belong to ACP/UCP/AP2-style rails or whatever the seller already uses.
- **Receipt = tamper-evident hash, not proof.** The SHA-256 receipt is a recomputable integrity hash — not a signature, not proof of payment, not proof of who agreed. Compare the hash via a trusted channel to detect tampering. HMAC-signed receipts are on the roadmap.
- **Deterministic arbiter.** Winner selection is plain, auditable code with hard limits — an LLM may draft an RFQ, but it never decides who wins or what price is acceptable.

## How this compares

There are good projects nearby; they solve different problems. No disparagement intended — pick the shape that fits you. Comparison as of **December 2026, based on each project's public landing pages**; positioning may have changed since, and "not advertised" means we did not find the feature claimed publicly — corrections welcome via issues/PRs.

| | SealedQuote | haggl.ai | Haggle Protocol | Haggl |
|---|---|---|---|---|
| Shape | Open-source library + CLI + MCP server, **self-hosted** | Hosted platform: MCP negotiation for merchants | On-chain protocol (USDC settlement) | Not advertised clearly |
| Multi-seller sealed quotes | ✅ core design | Merchant-side negotiation | Not advertised | Not advertised |
| Private buyer ceiling + arbiter/no-deal | ✅ | Not advertised | Not advertised | Not advertised |
| Crypto / custody | **None** — no chain, no escrow, no funds | Platform-mediated | USDC on-chain | Not advertised |
| Platform lock-in | None — MIT, run it anywhere | Hosted service | Protocol-level | Not advertised |
| Explicit consent flag + tamper-evident receipt | ✅ fail-closed flag + SHA-256 hash | Not advertised | On-chain record | Not advertised |

## Roadmap

- [ ] Publish v0.1 (GitHub + npm, pending name check)
- [ ] Signed consent token (bind the consent flag to a human identity)
- [ ] HMAC-signed receipts (in addition to the SHA-256 integrity hash)
- [ ] Persistent session store so the one-round bound survives server restarts
- [ ] HTTP server implementing the included OpenAPI spec
- [ ] Adapters: ACP checkout handoff, UCP checkout handoff, AP2 authorization reference — *adapters, not compliance claims*
- [ ] More handoff adapters (webhook signing, email, messaging)

## Regional adapter example: WhatsApp

The core is worldwide B2B/procurement-shaped, but handoff adapters are regional by nature. In Indonesia, for example, BPS (*Statistik E-Commerce 2024*) puts WhatsApp usage among internet users at 94.76%, so a WhatsApp handoff adapter (agreed deal → prefilled WhatsApp message to the seller, sent only after the consent flag) is a natural regional adapter — included as an example, not the headline. The same pattern fits any market where deals close in a chat app.

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Two non-negotiables for any contribution: **floors are never returned by the API** (and counters stay pre-committed, never derived from the floor), and **the consent flag stays fail-closed**. A PR that weakens either will not be merged, however convenient it is.

Please also read the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT © Irfan Zaen

---

Built by **Irfan Zaen** (Bekasi, Indonesia) — [regretcam.com](https://regretcam.com) · [nuju.app](https://nuju.app) · [GitHub @Mrgon134](https://github.com/Mrgon134). The concept originated in PasarAgent, an earlier multi-agent commerce experiment; SealedQuote is its open-source, protocol-shaped successor.

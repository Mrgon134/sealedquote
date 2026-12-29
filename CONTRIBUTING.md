# Contributing to SealedQuote

Thanks for considering a contribution. SealedQuote is a small, zero-dependency Node.js (≥ 20) project — the missing negotiation layer for agentic commerce. Keeping it small, deterministic, and safe is part of the point.

## The non-negotiables

These are not style preferences. A PR that weakens any of them will not be merged, however convenient it is:

1. **Floors are never returned by the API; ceilings are never echoed.** A seller's floor price and a buyer's ceiling must never appear in quotes, receipts, handoffs, MCP responses, logs, or error messages — not even indirectly (e.g. an error that reveals how far an offer was from the floor). Counters must be pre-committed by the seller (`counterPrice`), never computed from the floor — no midpoint arithmetic; a below-bound offer with no pre-committed counter is rejected with no counter.
2. **One bounded negotiation round.** One offer per seller per product inside a persistent store/server. No second counter-offer, no "just one more" flag, no retry loop. Be honest about the scope in docs and code comments: the bound lives in the store/server instance (a restart or fresh store is a new session — embedders own reset prevention), the local CLI is not a security boundary, and accept/reject inherently leaks 1 bit. Never claim probing is "structurally impossible."
3. **Consent flag is fail-closed.** No handoff without an explicit `consent: true`. No auto-approve, no timeout-approve, no default-true consent. The flag is not proof of which human consented — binding it to an identity is the channel/embedder's job (signed consent token is roadmap); never document it as proven human consent. The `checkoutUrl` comes only from the merchant catalog and must not become request-overridable.
4. **No payments, no custody, no auto-send.** SealedQuote ends at a handoff. It never charges, holds, escrows, or moves money, and never dispatches a handoff by itself.
5. **Deterministic arbiter.** Winner/no-deal decisions are plain auditable code with hard limits. No LLM in the decision path.
6. **Receipts are tamper-evident hashes, not proof.** The SHA-256 receipt is a recomputable integrity hash — not a signature, not proof of payment, not proof of who agreed. Don't add fields or wording that imply otherwise (HMAC signing is roadmap).

If you think one of these is wrong, open an issue and argue it there first — don't ship it in a PR.

## Ground rules

- **Zero dependencies.** Runtime code uses only the Node.js standard library. Dev-only tooling needs a strong justification in the PR description.
- **Node ≥ 20, ESM.** Match the existing code style; no build step.
- **Tests required.** `npm test` (built-in `node --test`) must pass, and new behavior needs new tests — especially anything touching floors, ceilings, rounds, consent, or receipts. Add a test that would fail if a secret leaked.
- **Honest docs.** Don't claim ACP/UCP/AP2 compliance, publication, users, or benchmarks that don't exist. Adapters are roadmap until they ship with tests.
- **Small PRs.** One change per PR, with a description of what and why. Link the issue if there is one.

## Getting started

```bash
git clone https://github.com/Mrgon134/sealedquote.git   # placeholder until the repo is created
cd sealedquote
npm test
node bin/sealedquote.mjs validate examples/b2b-procurement/seller-acme.json
node examples/b2b-procurement/demo.mjs
```

Open `demo/index.html` in a browser to see the multi-seller flow end to end.

## Reporting security issues

If you find a way to leak a floor/ceiling, bypass the one-round limit, or forge a receipt/handoff, please report it privately to the maintainer (Irfan Zaen, via GitHub @Mrgon134) instead of opening a public issue, and give a reasonable window to fix before disclosure.

## Code of Conduct

Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

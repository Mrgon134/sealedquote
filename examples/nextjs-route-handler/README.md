# Next.js route handler snippet (not a runnable app)

`route.ts` is an integration **snippet** showing how a merchant or buyer
backend can expose SealedQuote from a Next.js App Router route handler.
It is not a complete app: there is no `package.json`, no Next.js install,
and no auth/persistence — add those before any real deployment.

Key points the snippet demonstrates:

- Seller catalogs (with sealed floors) live server-side only.
- The buyer's ceiling is read from server-side config, never from the
  request body, and never appears in responses.
- Handoff requires `consent: true` from the human-confirmed request and
  only produces a checkout URL / receipt — nothing is charged or sent.
- Keep one long-lived store per seller so the one-round negotiation rule
  cannot be reset by creating fresh stores per request.

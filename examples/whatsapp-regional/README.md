# WhatsApp regional adapter example (fictional)

SealedQuote's main flow is B2B procurement with a checkout-URL or webhook
handoff (see `../b2b-procurement/`). For regions and small shops where
orders close over WhatsApp, the same sealed-quote / one-round negotiation /
consent flow hands off to a `wa.me` link instead.

`catalog.json` is a **fictional** Indonesian coffee shop. The WhatsApp
number `620000000000` is a placeholder — replace it (digits only, country
code first) and all prices with real shop data before any use.
`floorPrice` / `maxDiscountPct` are the owner's sealed bounds and are
never disclosed to buyers or agents.

Try it:

```sh
sealedquote validate examples/whatsapp-regional/catalog.json
sealedquote quote examples/whatsapp-regional/catalog.json --item kopi-tubruk:2 --offer 80000
sealedquote mcp examples/whatsapp-regional/catalog.json
```

Via the library, the WhatsApp handoff is the default adapter:

```js
import { createStore } from 'sealedquote';

const store = createStore(catalog);
const handoff = store.createOrderHandoff({
  items: [{ id: 'kopi-tubruk', qty: 2 }],
  consent: true, // explicit human consent, fail-closed
  adapter: 'whatsapp',
});
// handoff.whatsappUrl — a human opens it; nothing is sent automatically.
```

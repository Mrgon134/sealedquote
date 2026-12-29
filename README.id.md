# SealedQuote

**Lapisan negosiasi yang hilang untuk agentic commerce.**
*(The missing negotiation layer for agentic commerce.)*

> **Status pra-rilis (jujur):** v0.1 masih MVP lokal, **belum publish** — belum ada paket npm, belum ada rilis GitHub, belum ada stars/users. Nama npm `sealedquote` **belum terverifikasi** ketersediaannya. Yang sudah ada: library + CLI + MCP server Node.js ≥20 zero-dependency, demo browser, JSON Schema, dan spek OpenAPI, bisa dijalankan dari source. Versi Inggris lengkap: [README.md](README.md).

## Masalahnya

AI agent sudah bisa *checkout*, tapi belum bisa *negosiasi*. ACP (OpenAI/Stripe) dan UCP (Google/Shopify dkk) menstandardisasi catalog/cart/checkout, AP2 membuktikan otorisasi pembayaran, MCP menghubungkan tools — tidak ada yang dibangun untuk quote/negosiasi. Padahal procurement B2B nyata masih jalan lewat email dan spreadsheet: minta quote ke lima supplier, bandingkan manual, nego satu ronde, minta persetujuan, baru order.

SealedQuote duduk **sebelum checkout**. Bukan klaim compliant ACP/UCP/AP2 — adapter ke protokol itu ada di roadmap.

## Cara kerja

1. **RFQ** — buyer agent kirim request for quote (items + qty + currency; v0.1 tidak ada field ceiling/deadline di RFQ) ke banyak seller.
2. **Sealed quotes** — tiap seller balas quote di harga list atau penanda unavailable. **Floor seller tidak pernah dikembalikan API** — tidak di quote, receipt, handoff, maupun respons MCP.
3. **Negosiasi 1 ronde terbatas** — buyer boleh **satu offer per seller per product** di dalam store/server persisten. Offer di atas/di bound diterima di total offer (tidak pernah di atas list). Offer di bawah bound di-counter hanya di **`counterPrice` per-produk di katalog yang sudah di-pre-commit seller** untuk diungkap (tidak pernah dihitung dari floor), atau **ditolak tanpa counter** kalau seller tidak pre-commit apa pun.
4. **Arbiter** — kode deterministik (bukan LLM) memilih quote termurah yang ≤ **ceiling privat** buyer, atau menyatakan **no-deal**. Ceiling hanya diberikan ke arbiter, tidak pernah di-echo di hasil.
5. **Consent flag eksplisit, fail-closed** — handoff butuh `consent: true`, selain itu error. Flag ini tidak membuktikan *siapa* manusia yang consent: mengikat consent ke identitas manusia adalah tanggung jawab kanal/embedder (signed consent token ada di roadmap).
6. **Receipt SHA-256** — hash integritas **tamper-evident, bukan signature dan bukan bukti pembayaran**. Siapa pun bisa menghitung ulang; hanya berguna mendeteksi perubahan kalau hash aslinya dibandingkan lewat kanal terpercaya. HMAC-signed receipt ada di roadmap.
7. **Handoff** — deal diteruskan ke checkout via URL/webhook/adapter WhatsApp. `checkoutUrl` **hanya dari katalog merchant**, tidak bisa di-override request. SealedQuote tidak pernah menerima pembayaran, tidak memegang dana (no custody), dan tidak auto-send.

## Quickstart (dari source)

Butuh Node.js ≥ 20, zero dependency. Seller contoh fiktif; nominal integer satuan terkecil (USD cents).

```bash
# Path repo placeholder — repo GitHub belum dibuat (lihat PUBLISH-PACKET.md)
git clone https://github.com/Mrgon134/sealedquote.git
cd sealedquote

node bin/sealedquote.mjs validate examples/b2b-procurement/seller-acme.json
node bin/sealedquote.mjs quote examples/b2b-procurement/seller-acme.json --item saas-seat:50
node bin/sealedquote.mjs rfq examples/b2b-procurement/rfq.json \
  --seller examples/b2b-procurement/seller-acme.json \
  --seller examples/b2b-procurement/seller-globex.json \
  --seller examples/b2b-procurement/seller-initech.json \
  --offer 520000 --ceiling 560000
node examples/b2b-procurement/demo.mjs
node bin/sealedquote.mjs mcp examples/b2b-procurement/seller-acme.json \
  --seller examples/b2b-procurement/seller-globex.json \
  --seller examples/b2b-procurement/seller-initech.json
```

Perintah CLI: `init`, `validate`, `quote`, `rfq`, `mcp`. Demo interaktif: buka `demo/index.html` di browser (procurement B2B multi-seller).

Setelah publish npm (belum live, menunggu cek nama): `npx sealedquote validate catalog.json`.

## API & MCP

API library utama multi-seller — signature nyata, contoh lengkap di [README.md](README.md):

```js
const sellers = ['seller-acme.json', 'seller-globex.json', 'seller-initech.json']
  .map((file) => createStore(load(file)));       // store persisten per seller
const rfq = { id: 'rfq-demo-001', currency: 'USD', items: [{ sku: 'saas-seat', qty: 50 }] };
const quoted = requestQuotes(sellers, rfq);       // sellers dulu, baru rfq
const negotiated = negotiateWithSellers(sellers, rfq, 520_000);
const decision = arbitrate(negotiated.quotes, { ceiling: 560_000 });
```

MCP server (`sealedquote mcp <catalog.json> [--seller <catalog.json> ...]`) mengekspos **6 tool**: `search_products`, `get_quote`, `request_quotes`, `negotiate` (1 ronde per seller per product per sesi server, ronde kedua ditolak), `arbitrate` (ceiling tidak pernah di-echo), `create_order_handoff` (butuh consent flag, tidak auto-send). TypeScript types, JSON Schema, dan spek OpenAPI disertakan; HTTP server masih roadmap.

## Keamanan (ringkas, jujur soal batasnya)

Floor tidak pernah dikembalikan API; ceiling tidak pernah di-echo · 1 ronde terbatas dengan counter pre-committed (bukan midpoint dari floor) · **batasnya:** ronde-1 hanya berlaku di store/server persisten — CLI lokal bukan batas keamanan (pemegang file katalog bisa membaca floor di dalamnya), restart server/store baru = sesi baru (pencegahan probing via reset tanggung jawab embedder), dan accept/reject secara inheren membocorkan 1 bit (offer memenuhi bound atau tidak) · consent flag fail-closed, bukan bukti identitas manusia · `checkoutUrl` hanya dari katalog merchant · tanpa pembayaran/custody/auto-send · receipt = hash tamper-evident, bukan bukti bayar/signature · arbiter deterministik, LLM tidak pernah memutuskan pemenang/harga.

Perbandingan kompetitor (haggl.ai / Haggle Protocol / Haggl) ada di [README.md](README.md) — per Desember 2026 berdasarkan landing page publik masing-masing, bisa berubah.

## Contoh adapter regional: WhatsApp

Inti SealedQuote worldwide berbentuk procurement B2B, tapi adapter handoff bersifat regional. Di Indonesia, BPS (*Statistik E-Commerce 2024*) mencatat penggunaan WhatsApp di kalangan pengguna internet 94,76%, jadi adapter WhatsApp (deal → pesan WhatsApp terisi otomatis ke seller, terkirim hanya setelah consent flag) adalah contoh adapter regional yang wajar — contoh, bukan headline.

## Kontribusi & lisensi

Lihat [CONTRIBUTING.md](CONTRIBUTING.md) dan [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Dua hal non-negotiable: floor tidak pernah dikembalikan API (counter tetap pre-committed), consent flag tetap fail-closed.

Lisensi MIT © Irfan Zaen (Bekasi) — [regretcam.com](https://regretcam.com) · [nuju.app](https://nuju.app) · [GitHub @Mrgon134](https://github.com/Mrgon134). Konsepnya berasal dari PasarAgent.

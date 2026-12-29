#!/usr/bin/env node
// SealedQuote CLI. Zero dependencies, Node >= 20.
// The missing negotiation layer for agentic commerce.
// Seller floors and the buyer ceiling are never printed by any command.
// NOTE: the local CLI is NOT a security boundary. Whoever holds a
// catalog file can read its floors, and each CLI invocation is a fresh
// process (the one-round negotiation lock lives in a store's memory).
// Keep catalogs owner-side; expose negotiation to agents only through a
// long-lived owner-controlled process (e.g. `sealedquote mcp`).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  SealedQuoteError,
  arbitrate,
  createStore,
  negotiateWithSellers,
  requestQuotes,
  validateCatalog,
  VERSION,
} from '../src/index.js';
import { serveMcpStdio } from '../src/mcp.js';

const HELP = `sealedquote ${VERSION} — the missing negotiation layer for agentic commerce

Usage:
  sealedquote init [dir]                        Scaffold a fictional example seller catalog.json
  sealedquote validate <catalog.json>           Validate a seller catalog file
  sealedquote quote <catalog.json> --item id:qty [--item id:qty ...] [--offer <total>]
                                                Print a quote as JSON; with --offer, run the
                                                single negotiation round for that total
  sealedquote rfq <rfq.json> --seller <catalog.json> [--seller <catalog.json> ...]
                [--offer <total>] [--ceiling <total>]
                                                Send an RFQ to many sellers and print sealed
                                                quotes as JSON. With --offer, run one
                                                negotiation round per seller. With --ceiling,
                                                also print the arbiter decision (winner or
                                                no-deal). Floors and the ceiling are never printed.
  sealedquote mcp <catalog.json> [--seller <catalog.json> ...]
                                                Serve MCP tools over stdio (JSON-RPC, NDJSON).
                                                The first catalog is the primary seller;
                                                --seller adds more owner-configured sellers.
  sealedquote --help                            Show this help
  sealedquote --version                         Show version

Notes:
  - Amounts are integers in the smallest currency unit (e.g. USD cents).
  - Negotiation is one round per seller per product set within a process;
    seller floors stay sealed and the buyer ceiling is never echoed.
    A below-floor offer counters only at the seller's pre-committed
    counterPrice from the catalog, or is rejected with no counter.
  - SECURITY: this local CLI is not a security boundary. Whoever holds a
    catalog file can read its floors directly, and every CLI invocation
    starts fresh, so the one-round limit cannot stop the catalog holder.
    Never give catalog files or this CLI to an untrusted agent; run
    'sealedquote mcp' (or your own server) owner-side instead.
  - Checkout handoff (checkout-url / webhook payload / WhatsApp link)
    requires explicit human consent via the library or MCP
    create_order_handoff tool. Nothing is sent or paid automatically.
`;

const EXAMPLE_CATALOG = {
  fictional: true,
  note: 'FICTIONAL EXAMPLE — replace the seller, products, prices, and checkout URL with your own before use. floorPrice is your sealed floor: it is never disclosed to buyers or agents. counterPrice is your pre-committed counter: the price disclosed when an offer is below your floor (omit it to reject such offers with no counter).',
  shop: {
    id: 'acme-supplies',
    name: 'Acme Supplies (Fictional)',
    currency: 'USD',
    checkoutUrl: 'https://example.com/checkout',
  },
  products: [
    { id: 'saas-seat', name: 'SaaS Seat (annual)', price: 12000, stock: 500, floorPrice: 10000, counterPrice: 11250 },
    { id: 'support-plan', name: 'Priority Support Plan (annual)', price: 49900, stock: 100, maxDiscountPct: 15, counterPrice: 46000 },
    { id: 'onboarding', name: 'Onboarding Package', price: 99900, stock: 20 },
  ],
};

function loadJson(path, label) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new SealedQuoteError('ERR_IO', `cannot read ${label} file: ${path}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new SealedQuoteError('ERR_IO', `${label} file is not valid JSON: ${path}`);
  }
}

function parsePositiveIntArg(flag, value) {
  // The value is never echoed: --ceiling is the buyer's private ceiling.
  if (
    typeof value !== 'string' ||
    !/^[0-9]+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) <= 0
  ) {
    throw new SealedQuoteError('ERR_USAGE', `${flag} must be a positive integer total`);
  }
  return Number(value);
}

function parseQuoteArgs(args) {
  const items = [];
  let offer;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--item') {
      const value = args[++i];
      const match = typeof value === 'string' && /^([a-z0-9-]+):([0-9]+)$/.exec(value);
      if (!match || !Number.isSafeInteger(Number(match[2]))) {
        throw new SealedQuoteError('ERR_USAGE', '--item must look like id:qty (e.g. --item saas-seat:50)');
      }
      items.push({ id: match[1], qty: Number(match[2]) });
    } else if (arg === '--offer') {
      offer = parsePositiveIntArg('--offer', args[++i]);
    } else {
      throw new SealedQuoteError('ERR_USAGE', `unknown argument: ${arg}`);
    }
  }
  if (items.length === 0) throw new SealedQuoteError('ERR_USAGE', 'quote needs at least one --item id:qty');
  return { items, offer };
}

function sellerEntryFromFile(path) {
  const catalog = loadJson(path, 'catalog');
  const store = createStore(catalog);
  // Prefer the catalog's shop.id; fall back to the file name so sellers
  // stay distinguishable (and tie-breaks deterministic) either way.
  const hasExplicitId = typeof catalog?.shop?.id === 'string';
  const sellerId = hasExplicitId ? store.sellerId : basename(path).replace(/\.json$/i, '');
  return { sellerId, store };
}

function parseRfqArgs(args) {
  const sellerPaths = [];
  let offer;
  let ceiling;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--seller') {
      const value = args[++i];
      if (typeof value !== 'string' || value === '') {
        throw new SealedQuoteError('ERR_USAGE', '--seller needs a catalog.json path');
      }
      sellerPaths.push(value);
    } else if (arg === '--offer') {
      offer = parsePositiveIntArg('--offer', args[++i]);
    } else if (arg === '--ceiling') {
      ceiling = parsePositiveIntArg('--ceiling', args[++i]);
    } else {
      throw new SealedQuoteError('ERR_USAGE', `unknown argument: ${arg}`);
    }
  }
  if (sellerPaths.length === 0) {
    throw new SealedQuoteError('ERR_USAGE', 'rfq needs at least one --seller <catalog.json>');
  }
  return { sellerPaths, offer, ceiling };
}

function parseMcpArgs(args) {
  const sellerPaths = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--seller') {
      const value = args[++i];
      if (typeof value !== 'string' || value === '') {
        throw new SealedQuoteError('ERR_USAGE', '--seller needs a catalog.json path');
      }
      sellerPaths.push(value);
    } else {
      throw new SealedQuoteError('ERR_USAGE', `unknown argument: ${args[i]}`);
    }
  }
  return sellerPaths;
}

function main(argv) {
  const [command, ...rest] = argv;

  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  switch (command) {
    case 'init': {
      const dir = resolve(rest[0] ?? '.');
      mkdirSync(dir, { recursive: true });
      const target = join(dir, 'catalog.json');
      if (existsSync(target)) {
        throw new SealedQuoteError('ERR_IO', `refusing to overwrite existing file: ${target}`);
      }
      writeFileSync(target, `${JSON.stringify(EXAMPLE_CATALOG, null, 2)}\n`, 'utf8');
      process.stdout.write(`Created ${target}\nEdit it with your real seller data, then run: sealedquote validate ${target}\n`);
      return 0;
    }
    case 'validate': {
      if (!rest[0]) throw new SealedQuoteError('ERR_USAGE', 'usage: sealedquote validate <catalog.json>');
      const summary = validateCatalog(loadJson(rest[0], 'catalog'));
      process.stdout.write(
        `OK: ${summary.shop.name} (${summary.shop.currency}), ${summary.productCount} products\n`,
      );
      return 0;
    }
    case 'quote': {
      if (!rest[0]) throw new SealedQuoteError('ERR_USAGE', 'usage: sealedquote quote <catalog.json> --item id:qty [--offer <total>]');
      const store = createStore(loadJson(rest[0], 'catalog'));
      const { items, offer } = parseQuoteArgs(rest.slice(1));
      const result = offer === undefined
        ? store.getQuote(items)
        : store.createNegotiationSession(items).negotiate(offer);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    case 'rfq': {
      if (!rest[0]) {
        throw new SealedQuoteError('ERR_USAGE', 'usage: sealedquote rfq <rfq.json> --seller <catalog.json> [--seller ...] [--offer <total>] [--ceiling <total>]');
      }
      const rfq = loadJson(rest[0], 'rfq');
      const { sellerPaths, offer, ceiling } = parseRfqArgs(rest.slice(1));
      const sellers = sellerPaths.map(sellerEntryFromFile);
      const result = offer === undefined
        ? requestQuotes(sellers, rfq)
        : negotiateWithSellers(sellers, rfq, offer);
      const output = { ...result };
      if (ceiling !== undefined) {
        // The decision contains no ceiling and no distance to it.
        output.decision = arbitrate(result.quotes, { ceiling });
      }
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
      return 0;
    }
    case 'mcp': {
      if (!rest[0]) throw new SealedQuoteError('ERR_USAGE', 'usage: sealedquote mcp <catalog.json> [--seller <catalog.json> ...]');
      const primary = sellerEntryFromFile(rest[0]);
      const extras = parseMcpArgs(rest.slice(1)).map(sellerEntryFromFile);
      process.stderr.write('sealedquote MCP server ready on stdio (logs on stderr, protocol on stdout)\n');
      serveMcpStdio(primary.store, { version: VERSION, sellers: extras });
      return 0; // process stays alive on stdin
    }
    default:
      process.stderr.write(`unknown command: ${command}\n\n${HELP}`);
      return 2;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  const message = err instanceof SealedQuoteError ? err.message : 'unexpected error';
  process.stderr.write(`error: ${message}\n`);
  process.exitCode = err instanceof SealedQuoteError && err.code === 'ERR_USAGE' ? 2 : 1;
}

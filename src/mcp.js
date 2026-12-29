// Hand-rolled MCP server over stdio (newline-delimited JSON-RPC 2.0).
// Zero dependencies. Logs go to stderr only; stdout is protocol-only.
//
// The seller set is configured by the owner (one primary store, plus
// optional extra sellers). Negotiation is limited to ONE round per seller
// for the entire MCP session (stricter than the library's per-product
// lock, which also applies underneath) — an agent cannot reset the round
// or probe a seller's sealed floor by calling negotiate repeatedly. A
// below-bound offer counters only at the seller's pre-committed
// counterPrice, or is rejected with no counter; counters are never
// derived from the sealed bound. The buyer's ceiling passed to arbitrate
// is never echoed back in any response. Notifications (no id) never
// execute anything, tool arguments are strict (unknown keys rejected),
// and stdio lines are capped at 1MB.

import {
  SealedQuoteError,
  arbitrate,
  createStore,
  requestQuotes,
} from './index.js';

const ITEMS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      sku: { type: 'string' },
      qty: { type: 'integer', minimum: 1 },
    },
    required: ['qty'],
    additionalProperties: false,
  },
};

const RFQ_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    currency: { type: 'string', description: '3-letter uppercase currency code, e.g. USD.' },
    items: ITEMS_SCHEMA,
  },
  required: ['currency', 'items'],
  additionalProperties: false,
};

export const MCP_TOOLS = [
  {
    name: 'search_products',
    description: 'Search a seller catalog by keyword. Returns public product info (id, name, price, stock).',
    inputSchema: {
      type: 'object',
      properties: {
        sellerId: { type: 'string', description: 'Seller to search. Defaults to the primary seller.' },
        query: { type: 'string', description: 'Substring to match against id, name, description. Empty = all.' },
        inStockOnly: { type: 'boolean', description: 'Only return products with stock > 0.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_quote',
    description: 'Get a list-price quote for items from one seller. Does not reserve stock or place an order.',
    inputSchema: {
      type: 'object',
      properties: {
        sellerId: { type: 'string', description: 'Seller to quote. Defaults to the primary seller.' },
        items: ITEMS_SCHEMA,
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_quotes',
    description:
      'Send an RFQ to every configured seller. Each seller replies with a sealed quote ' +
      '(list total only; floors are never disclosed) or an unavailable marker.',
    inputSchema: {
      type: 'object',
      properties: { rfq: RFQ_SCHEMA },
      required: ['rfq'],
      additionalProperties: false,
    },
  },
  {
    name: 'negotiate',
    description:
      'Make ONE offer (total amount, smallest currency unit) to one seller for a set of items. ' +
      'Exactly one negotiation round is allowed per seller per server session; the result is ' +
      'accepted at a total, countered at the seller pre-committed counter total, or rejected ' +
      'with no counter.',
    inputSchema: {
      type: 'object',
      properties: {
        sellerId: { type: 'string', description: 'Seller to negotiate with. Defaults to the primary seller.' },
        items: ITEMS_SCHEMA,
        offer: { type: 'integer', minimum: 1, description: 'Offered total for all items.' },
      },
      required: ['items', 'offer'],
      additionalProperties: false,
    },
  },
  {
    name: 'arbitrate',
    description:
      'Pick the cheapest quote at or under the buyer ceiling, or return no-deal. ' +
      'The ceiling is private and is never echoed in the result. ' +
      'Omit quotes to arbitrate the most recent request_quotes result.',
    inputSchema: {
      type: 'object',
      properties: {
        ceiling: { type: 'integer', minimum: 1, description: 'Private buyer ceiling total. Never echoed back.' },
        quotes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sellerId: { type: 'string' },
              status: { type: 'string', enum: ['quoted', 'accepted', 'countered', 'rejected', 'unavailable'] },
              total: { type: 'integer', minimum: 1 },
              listTotal: { type: 'integer', minimum: 1 },
              currency: { type: 'string' },
            },
            required: ['sellerId', 'status', 'currency'],
            additionalProperties: true,
          },
        },
      },
      required: ['ceiling'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_order_handoff',
    description:
      'Create a checkout handoff plus a verifiable receipt after a deal is agreed. ' +
      'Requires explicit human consent: consent must be boolean true. ' +
      'agreedTotal must be the list total or the exact negotiated total. ' +
      'Adapters: checkout-url (merchant https URL from the seller catalog only), webhook ' +
      '(payload object only, never sent), whatsapp (wa.me link). Checkout/webhook URLs cannot ' +
      'be supplied by the caller. Nothing is sent or paid automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        sellerId: { type: 'string', description: 'Winning seller. Defaults to the primary seller.' },
        items: ITEMS_SCHEMA,
        agreedTotal: { type: 'integer', minimum: 1 },
        consent: { type: 'boolean', description: 'Must be true, set only after the human explicitly agrees.' },
        adapter: { type: 'string', enum: ['whatsapp', 'checkout-url', 'webhook'] },
      },
      required: ['items', 'consent'],
      additionalProperties: false,
    },
  },
];

// Strict tool arguments: any key outside this allowlist is rejected, so
// smuggled fields (e.g. a caller-supplied checkoutUrl) fail loudly.
const TOOL_ARG_FIELDS = {
  search_products: new Set(['sellerId', 'query', 'inStockOnly']),
  get_quote: new Set(['sellerId', 'items']),
  request_quotes: new Set(['rfq']),
  negotiate: new Set(['sellerId', 'items', 'offer']),
  arbitrate: new Set(['ceiling', 'quotes']),
  create_order_handoff: new Set(['sellerId', 'items', 'agreedTotal', 'consent', 'adapter']),
};

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MAX_STDIO_LINE_BYTES = 1_000_000;

/**
 * Create a JSON-RPC message handler bound to an owner-configured seller set.
 * `store` is the primary seller; options.sellers may add more entries
 * (store instances or { sellerId?, store } or { sellerId?, catalog }).
 * handle(messageObject) -> responseObject | null (for notifications).
 * Exported so tests (and embedders) can drive MCP without spawning.
 */
export function createMcpHandler(store, options = {}) {
  const serverInfo = { name: 'sealedquote', version: options.version ?? '0.1.0' };

  const entries = [];
  const bySellerId = new Map();
  const addEntry = (entry) => {
    const resolved = resolveEntry(entry);
    if (bySellerId.has(resolved.sellerId)) {
      throw new SealedQuoteError('ERR_SELLERS', `duplicate sellerId: ${resolved.sellerId}`);
    }
    bySellerId.set(resolved.sellerId, resolved.store);
    entries.push(resolved);
  };
  addEntry(store);
  for (const extra of options.sellers ?? []) addEntry(extra);

  const negotiatedSellers = new Set(); // one round per seller per session
  let lastQuotes = null; // most recent request_quotes result, for arbitrate

  function resolveSeller(sellerId) {
    if (sellerId === undefined) return entries[0];
    const found = bySellerId.get(sellerId);
    if (found === undefined) throw new SealedQuoteError('ERR_SELLERS', 'unknown sellerId');
    return { sellerId, store: found };
  }

  function callTool(name, args) {
    if (args === undefined) args = {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new SealedQuoteError('ERR_PARAMS', 'tool arguments must be an object');
    }
    const allowed = TOOL_ARG_FIELDS[name];
    if (allowed !== undefined) {
      for (const key of Object.keys(args)) {
        if (!allowed.has(key)) {
          throw new SealedQuoteError('ERR_PARAMS', `unknown argument for ${name}: ${key}`);
        }
      }
    }
    switch (name) {
      case 'search_products': {
        const { store: seller } = resolveSeller(args.sellerId);
        return { products: seller.searchProducts(args.query ?? '', { inStockOnly: args.inStockOnly === true }) };
      }
      case 'get_quote': {
        const { store: seller } = resolveSeller(args.sellerId);
        return seller.getQuote(args.items);
      }
      case 'request_quotes': {
        const result = requestQuotes(entries, args.rfq);
        lastQuotes = result.quotes;
        return result;
      }
      case 'negotiate': {
        const { sellerId, store: seller } = resolveSeller(args.sellerId);
        if (negotiatedSellers.has(sellerId)) {
          throw new SealedQuoteError(
            'ERR_NEGOTIATION_ROUND_EXCEEDED',
            'negotiation is limited to one round per seller per session',
          );
        }
        const offer = args.offer;
        // Validate items/offer before consuming the round: creating the
        // session validates items/stock; negotiate() validates the offer
        // without consuming the round when it is malformed.
        const result = seller.createNegotiationSession(args.items).negotiate(offer);
        negotiatedSellers.add(sellerId);
        return { ...result, sellerId };
      }
      case 'arbitrate': {
        const quotes = args.quotes ?? lastQuotes;
        if (quotes === null || quotes === undefined) {
          throw new SealedQuoteError('ERR_ARBITER', 'no quotes to arbitrate; call request_quotes first or pass quotes');
        }
        // arbitrate() never echoes the ceiling in results or errors.
        return arbitrate(quotes, { ceiling: args.ceiling });
      }
      case 'create_order_handoff': {
        const { store: seller } = resolveSeller(args.sellerId);
        return seller.createOrderHandoff({
          items: args.items,
          agreedTotal: args.agreedTotal,
          consent: args.consent,
          adapter: args.adapter,
        });
      }
      default:
        return undefined; // signals unknown tool
    }
  }

  return function handle(message) {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      return errorResponse(null, -32600, 'invalid request');
    }
    const { id, method, params } = message;
    // A notification (no id) NEVER executes anything — including
    // tools/call. It gets no response, per JSON-RPC.
    if (id === undefined) return null;
    if (id === null || (typeof id !== 'string' && typeof id !== 'number')) {
      return errorResponse(null, -32600, 'invalid request: id must be a string or number');
    }
    if (typeof method !== 'string') {
      return errorResponse(id, -32600, 'invalid request');
    }
    if (method.startsWith('notifications/')) return null;

    switch (method) {
      case 'initialize': {
        // Version negotiation: echo the client's version only when we
        // actually support it; otherwise answer with our latest. Never
        // echo an arbitrary client-supplied string.
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        return resultResponse(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo,
        });
      }
      case 'ping':
        return resultResponse(id, {});
      case 'tools/list':
        return resultResponse(id, { tools: MCP_TOOLS });
      case 'tools/call': {
        const name = params?.name;
        if (typeof name !== 'string') return errorResponse(id, -32602, 'params.name is required');
        try {
          const result = callTool(name, params?.arguments);
          if (result === undefined) return errorResponse(id, -32602, `unknown tool: ${name}`);
          return resultResponse(id, {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          });
        } catch (err) {
          const text = err instanceof SealedQuoteError ? err.message : 'tool execution failed';
          return resultResponse(id, {
            content: [{ type: 'text', text }],
            isError: true,
          });
        }
      }
      default:
        return errorResponse(id, -32601, `method not found: ${method}`);
    }
  };
}

function resolveEntry(entry) {
  if (entry !== null && typeof entry === 'object' && typeof entry.respondToRfq === 'function') {
    return { sellerId: entry.sellerId, store: entry };
  }
  if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
    const store = entry.store !== undefined && typeof entry.store?.respondToRfq === 'function'
      ? entry.store
      : entry.catalog !== undefined
        ? createStore(entry.catalog)
        : undefined;
    if (store !== undefined) {
      const sellerId = entry.sellerId ?? store.sellerId;
      if (typeof sellerId !== 'string' || sellerId.trim() === '') {
        throw new SealedQuoteError('ERR_SELLERS', 'sellerId must be a non-empty string');
      }
      return { sellerId, store };
    }
  }
  throw new SealedQuoteError('ERR_SELLERS', 'each seller must be a store or { sellerId?, store } or { sellerId?, catalog }');
}

function resultResponse(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function errorResponse(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/**
 * Run the MCP stdio loop: newline-delimited JSON in, newline-delimited
 * JSON out. `input`/`output` are streams (process.stdin/stdout by default).
 * options.sellers adds extra owner-configured sellers next to the primary.
 */
export function serveMcpStdio(store, { input = process.stdin, output = process.stdout, version, sellers } = {}) {
  const handle = createMcpHandler(store, { version, sellers });
  let buffer = '';
  let discardingOversizedLine = false;
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (discardingOversizedLine) {
        if (newline < 0) {
          buffer = '';
          return;
        }
        buffer = buffer.slice(newline + 1);
        discardingOversizedLine = false;
        continue;
      }
      if (newline < 0) {
        if (Buffer.byteLength(buffer, 'utf8') > MAX_STDIO_LINE_BYTES) {
          // One error per oversized line, then discard until its newline
          // so memory stays bounded no matter what the client sends.
          output.write(`${JSON.stringify(errorResponse(null, -32600, 'message too large'))}\n`);
          discardingOversizedLine = true;
          buffer = '';
        }
        return;
      }
      const rawLine = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (Buffer.byteLength(rawLine, 'utf8') > MAX_STDIO_LINE_BYTES) {
        output.write(`${JSON.stringify(errorResponse(null, -32600, 'message too large'))}\n`);
        continue;
      }
      const line = rawLine.trim();
      if (line === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        output.write(`${JSON.stringify(errorResponse(null, -32700, 'parse error'))}\n`);
        continue;
      }
      const response = handle(message);
      if (response !== null) output.write(`${JSON.stringify(response)}\n`);
    }
  });
}

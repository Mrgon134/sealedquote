import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../src/index.js';
import { createMcpHandler, serveMcpStdio, SUPPORTED_PROTOCOL_VERSIONS } from '../src/mcp.js';
import { PassThrough } from 'node:stream';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'bin', 'sealedquote.mjs');
const exampleCatalog = join(root, 'examples', 'whatsapp-regional', 'catalog.json');

function fixtureStore() {
  return createStore({
    shop: { name: 'Warung Uji', currency: 'IDR', whatsapp: '620000000000' },
    products: [
      { id: 'kopi-a', name: 'Kopi A', price: 50000, stock: 10, floorPrice: 31777, maxDiscountPct: 20, counterPrice: 46000 },
      { id: 'kopi-b', name: 'Kopi B', price: 20000, stock: 5, floorPrice: 12345, counterPrice: 16000 },
    ],
  });
}

function callTool(handle, name, args, id = 1) {
  return handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
}

test('MCP initialize, ping, tools/list, notifications', () => {
  const handle = createMcpHandler(fixtureStore());
  const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.serverInfo.name, 'sealedquote');
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(handle({ jsonrpc: '2.0', id: 2, method: 'ping' }).result, {});
  const tools = handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }).result.tools;
  assert.deepEqual(
    tools.map((t) => t.name),
    ['search_products', 'get_quote', 'request_quotes', 'negotiate', 'arbitrate', 'create_order_handoff'],
  );
  const unknown = handle({ jsonrpc: '2.0', id: 4, method: 'nope/nope' });
  assert.equal(unknown.error.code, -32601);
});

test('MCP search + quote do not leak owner bounds', () => {
  const handle = createMcpHandler(fixtureStore());
  const search = callTool(handle, 'search_products', { query: 'kopi' });
  assert.equal(search.result.isError, false);
  assert.equal(search.result.structuredContent.products.length, 2);
  const quote = callTool(handle, 'get_quote', { items: [{ id: 'kopi-a', qty: 1 }] }, 2);
  assert.equal(quote.result.structuredContent.total, 50000);
  for (const text of [JSON.stringify(search), JSON.stringify(quote)]) {
    for (const secret of ['31777', '12345', 'floorPrice', 'maxDiscountPct']) {
      assert.ok(!text.includes(secret), `MCP output leaked ${secret}`);
    }
  }
});

test('MCP negotiate is one round per session, even across different items', () => {
  const handle = createMcpHandler(fixtureStore());
  const first = callTool(handle, 'negotiate', { items: [{ id: 'kopi-a', qty: 1 }], offer: 1000 });
  assert.equal(first.result.isError, false);
  assert.equal(first.result.structuredContent.status, 'countered');
  assert.equal(first.result.structuredContent.counterTotal, 46000); // pre-committed counterPrice
  // Binary-search probing attempt with different items must fail.
  const second = callTool(handle, 'negotiate', { items: [{ id: 'kopi-b', qty: 1 }], offer: 15000 }, 2);
  assert.equal(second.result.isError, true);
  assert.match(second.result.content[0].text, /one round/);
});

test('MCP handoff without consent=true is an error; with consent it succeeds', () => {
  const handle = createMcpHandler(fixtureStore());
  for (const consent of [undefined, false, 'true']) {
    const res = callTool(handle, 'create_order_handoff', {
      items: [{ id: 'kopi-a', qty: 1 }],
      consent,
    });
    assert.equal(res.result.isError, true, `consent=${JSON.stringify(consent)} must error`);
    assert.match(res.result.content[0].text, /consent/);
  }
  const ok = callTool(handle, 'create_order_handoff', {
    items: [{ id: 'kopi-a', qty: 1 }],
    consent: true,
  }, 9);
  assert.equal(ok.result.isError, false);
  assert.ok(ok.result.structuredContent.whatsappUrl.startsWith('https://wa.me/620000000000?text='));
});

test('MCP unknown tool is a JSON-RPC error', () => {
  const handle = createMcpHandler(fixtureStore());
  const res = callTool(handle, 'delete_everything', {});
  assert.equal(res.error.code, -32602);
});

test('CLI validate accepts the example catalog', () => {
  const res = spawnSync(process.execPath, [bin, 'validate', exampleCatalog], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^OK: /);
  assert.ok(!res.stdout.includes('floorPrice'));
});

test('CLI validate rejects a missing file with exit 1', () => {
  const res = spawnSync(process.execPath, [bin, 'validate', join(root, 'nope.json')], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /error:/);
});

test('CLI quote prints JSON; --offer negotiates without leaking bounds', () => {
  const quote = spawnSync(
    process.execPath,
    [bin, 'quote', exampleCatalog, '--item', 'kopi-tubruk:2', '--item', 'kopi-susu-botol:1'],
    { encoding: 'utf8' },
  );
  assert.equal(quote.status, 0, quote.stderr);
  assert.equal(JSON.parse(quote.stdout).total, 2 * 45000 + 18000);

  const negotiated = spawnSync(
    process.execPath,
    [bin, 'quote', exampleCatalog, '--item', 'kopi-tubruk:1', '--offer', '1000'],
    { encoding: 'utf8' },
  );
  assert.equal(negotiated.status, 0, negotiated.stderr);
  const parsed = JSON.parse(negotiated.stdout);
  assert.equal(parsed.status, 'countered');
  // Counter is the pre-committed counterPrice (42500), never derived from
  // the effective bound (40500); output must not disclose bound fields.
  assert.equal(parsed.counterTotal, 42500);
  for (const secret of ['38000', 'floorPrice', 'maxDiscountPct']) {
    assert.ok(!negotiated.stdout.includes(secret), `CLI output leaked ${secret}`);
  }
});

test('CLI init scaffolds a valid fictional catalog and refuses overwrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sealedquote-'));
  const init = spawnSync(process.execPath, [bin, 'init', dir], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const catalogPath = join(dir, 'catalog.json');
  assert.ok(existsSync(catalogPath));
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  assert.equal(catalog.fictional, true);
  assert.equal(catalog.shop.id, 'acme-supplies');
  assert.equal(catalog.shop.currency, 'USD');
  assert.equal(catalog.shop.checkoutUrl, 'https://example.com/checkout');
  const validate = spawnSync(process.execPath, [bin, 'validate', catalogPath], { encoding: 'utf8' });
  assert.equal(validate.status, 0, validate.stderr);
  const again = spawnSync(process.execPath, [bin, 'init', dir], { encoding: 'utf8' });
  assert.equal(again.status, 1);
});

test('CLI --help and unknown command exit codes', () => {
  const help = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /sealedquote mcp/);
  assert.match(help.stdout, /not a security boundary/);
  const unknown = spawnSync(process.execPath, [bin, 'terbang'], { encoding: 'utf8' });
  assert.equal(unknown.status, 2);
});

test('CLI mcp serves NDJSON JSON-RPC over stdio end to end', async () => {
  const child = spawn(process.execPath, [bin, 'mcp', exampleCatalog], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'create_order_handoff', arguments: { items: [{ id: 'kopi-tubruk', qty: 1 }] } },
    },
    {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'search_products', arguments: { query: 'arabika' } },
    },
  ];
  child.stdin.end(`${requests.map((r) => JSON.stringify(r)).join('\n')}\nnot json\n`);
  const exitCode = await new Promise((resolvePromise) => child.on('close', resolvePromise));
  assert.equal(exitCode, 0, stderr);

  const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(responses.length, 5); // notification gets no response; parse error does
  assert.equal(responses[0].result.serverInfo.name, 'sealedquote');
  assert.equal(responses[1].result.tools.length, 6);
  assert.equal(responses[2].result.isError, true, 'handoff without consent must error over stdio');
  assert.equal(responses[3].result.structuredContent.products[0].id, 'kopi-arabika-gayo');
  assert.equal(responses[4].error.code, -32700);
  for (const secret of ['38000', '72000', 'floorPrice', 'maxDiscountPct']) {
    assert.ok(!stdout.includes(secret), `stdio output leaked ${secret}`);
  }
});

test('MCP notification tools/call never executes; protocol version negotiated', () => {
  const handle = createMcpHandler(fixtureStore());
  // Notification (no id) carrying a negotiate call: no response, no round burned.
  const notif = handle({
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { name: 'negotiate', arguments: { items: [{ id: 'kopi-a', qty: 1 }], offer: 1000 } },
  });
  assert.equal(notif, null);
  const real = callTool(handle, 'negotiate', { items: [{ id: 'kopi-a', qty: 1 }], offer: 1000 }, 2);
  assert.equal(real.result.isError, false, 'notification must not consume the round');
  assert.equal(real.result.structuredContent.status, 'countered');
  // id: null is an invalid request, not a notification.
  const nullId = handle({ jsonrpc: '2.0', id: null, method: 'ping' });
  assert.equal(nullId.error.code, -32600);
  // Unsupported protocol versions are never echoed back.
  const init = handle({
    jsonrpc: '2.0', id: 3, method: 'initialize',
    params: { protocolVersion: '1999-01-01-evil' },
  });
  assert.equal(init.result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
  assert.ok(!JSON.stringify(init).includes('evil'));
  const initOk = handle({
    jsonrpc: '2.0', id: 4, method: 'initialize', params: { protocolVersion: '2025-03-26' },
  });
  assert.equal(initOk.result.protocolVersion, '2025-03-26');
});

test('MCP rejects unknown tool arguments incl. checkoutUrl override', () => {
  const handle = createMcpHandler(fixtureStore());
  const handoff = callTool(handle, 'create_order_handoff', {
    items: [{ id: 'kopi-a', qty: 1 }],
    consent: true,
    checkoutUrl: 'https://evil.example/steal',
  });
  assert.equal(handoff.result.isError, true);
  assert.match(handoff.result.content[0].text, /unknown argument/);
  const search = callTool(handle, 'search_products', { query: 'kopi', floorPrice: 1 }, 2);
  assert.equal(search.result.isError, true);
  const negotiate = callTool(handle, 'negotiate', {
    items: [{ id: 'kopi-a', qty: 1 }], offerTotal: 1000,
  }, 3);
  assert.equal(negotiate.result.isError, true, 'legacy offerTotal alias must not work');
});

test('MCP stdio caps line size at 1MB and keeps serving', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let stdout = '';
  output.setEncoding('utf8');
  output.on('data', (d) => { stdout += d; });
  serveMcpStdio(fixtureStore(), { input, output });
  const oversized = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'search_products', arguments: { query: 'x'.repeat(1_100_000) } },
  });
  input.write(`${oversized}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(responses.length, 2);
  assert.equal(responses[0].error.code, -32600);
  assert.match(responses[0].error.message, /too large/);
  assert.deepEqual(responses[1].result, {});
  input.end();
});

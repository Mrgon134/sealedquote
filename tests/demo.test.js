import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'demo', 'index.html'), 'utf8');

test('demo external loads are only the declared font + Lottie CDNs', () => {
  // v3 loads webfonts and the Lottie player from CDN (demo only; the core
  // library stays zero-dependency). Nothing else may leave the page.
  const urls = html.match(/https?:\/\/[^\s"'<)]+/g) || [];
  const allowed = [
    'https://fonts.googleapis.com',
    'https://fonts.gstatic.com',
    'https://cdn.jsdelivr.net/npm/lottie-web@5.13.0/build/player/lottie_light.min.js',
    'https://github.com/Mrgon134/sealedquote',
    'https://example.com/checkout/sealedquote-demo',
  ];
  for (const u of urls) {
    assert.ok(allowed.some(a => u.startsWith(a)), `unexpected URL ${u}`);
  }
  assert.ok(!/<img[^>]+src=/i.test(html), 'external image found');
  assert.ok(!/@import/i.test(html), 'CSS @import found');
  assert.ok(!/url\(\s*['"]?https?:/i.test(html), 'remote CSS url found');
});

test('demo ban list: no slanted type, no glass surfaces, no default fonts', () => {
  // Permanent user ban (v2 rejected for exactly these). Zero hits allowed.
  assert.ok(!/italic/i.test(html), 'slanted type reference found');
  assert.ok(!/<em[\s>]/i.test(html), '<em> element found');
  assert.ok(!/backdrop/i.test(html), 'backdrop filter found');
  assert.ok(!/glass/i.test(html), 'glass surface found');
  assert.ok(!/gradient/i.test(html), 'decorative gradient found');
  assert.ok(!/rgba\(/i.test(html), 'translucent fill found');
  for (const font of ['Inter', 'Space Grotesk', 'Roboto', 'Arial', 'Georgia', 'Playfair']) {
    assert.ok(!new RegExp(`\\b${font}\\b`).test(html), `banned font ${font} found`);
  }
  // Standalone serif display is banned; sans-serif fallbacks are required.
  assert.ok(!/(?<!sans-)serif/i.test(html.replace(/sans-serif/g, '')), 'serif display found');
  assert.ok(html.includes('font-synthesis:none'), 'font-synthesis guard missing');
  assert.ok(html.includes('font-style:normal'), 'upright-only guard missing');
  assert.ok(html.includes('Bricolage+Grotesque:wght@700;800'), 'display font weights changed');
  assert.ok(html.includes('Hanken+Grotesk:wght@400;500;600'), 'body font weights changed');
  assert.ok(html.includes('family=Fragment+Mono'), 'mono font missing');
  assert.ok(html.includes('display=swap'), 'font display=swap missing');
});

test('demo keeps every interactive control id', () => {
  for (const id of [
    'ceiling', 'ceiling-num', 'ceiling-hero', 'run-rfq', 'run-neg', 'reset',
    'action-hint', 'arbiter-box', 'arbiter-status', 'arbiter-detail', 'cards',
    'steps', 'consent', 'consent-note', 'handoff', 'receipt',
    'receipt-summary', 'receipt-hash', 'receipt-expiry', 'hash-kind',
    'webhook-json', 'menu-button', 'mobile-menu', 'lottie-box',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
});

test('demo menu bar is a real solid bar with an accessible drawer', () => {
  assert.ok(html.includes('aria-expanded="false"'), 'hamburger aria-expanded missing');
  assert.ok(html.includes('aria-controls="mobile-menu"'), 'hamburger aria-controls missing');
  assert.ok(html.includes('aria-label="Open menu"'), 'hamburger aria-label missing');
  assert.ok(html.includes('scroll-padding-top:80px'), 'scroll padding for sticky bar missing');
  for (const label of ['>Demo<', '>How it works<', '>Stack<', '>Docs<', '>GitHub<']) {
    assert.ok(html.includes(label), `nav link ${label} missing`);
  }
});

test('sealed envelope Lottie asset is valid and inlined identically', () => {
  const asset = JSON.parse(
    readFileSync(join(here, '..', 'demo', 'assets', 'sealed-envelope.json'), 'utf8'));
  assert.equal(asset.v, '5.7.0');
  assert.equal(asset.fr, 30);
  assert.equal(asset.ip, 0);
  assert.equal(asset.op, 75);
  assert.equal(asset.w, 480);
  assert.equal(asset.h, 360);
  assert.deepEqual(asset.assets, []);
  assert.ok(Array.isArray(asset.layers) && asset.layers.length >= 6, 'layers missing');
  const names = asset.layers.map(l => l.nm).join(' ');
  for (const part of ['letter', 'flap open', 'flap closed', 'seal stamp', 'seal ring pulse']) {
    assert.ok(names.includes(part), `layer "${part}" missing`);
  }
  const m = html.match(/\/\*LOTTIE-DATA-START\*\/([\s\S]*?)\/\*LOTTIE-DATA-END\*\//);
  assert.ok(m, 'inline animationData markers missing');
  assert.deepEqual(JSON.parse(m[1]), asset, 'inline animationData differs from asset file');
  assert.ok(html.includes('animationData'), 'player animationData wiring missing');
  assert.ok(html.includes('lottie-fallback'), 'static envelope fallback missing');
  assert.ok(html.includes('IntersectionObserver'), 'offscreen pause wiring missing');
});

test('demo amounts are integer cents and no floor values ship', () => {
  const cents = [...html.matchAll(/(?:initialCents|preCommittedCounterCents):\s*(\d+)/g)].map(m => Number(m[1]));
  assert.equal(cents.length, 6, 'expected 3 sellers x initial/counter');
  for (const c of cents) assert.ok(Number.isInteger(c) && c > 0);
  assert.ok(html.includes('total_cents'), 'webhook payload must carry integer cents');
  assert.ok(!/floorCents|floor_cents|sellerFloor/i.test(html), 'floor value leaked into demo');
});

test('demo privacy + accessibility invariants are present', () => {
  assert.ok(html.includes('blackbar'), 'redaction black bars missing');
  assert.ok(html.includes('prefers-reduced-motion'), 'reduced-motion fallback missing');
  assert.ok(html.includes('prefers-contrast'), 'contrast fallback missing');
  assert.ok(html.includes(':focus-visible'), 'focus-visible style missing');
  assert.ok(/fictional/i.test(html), 'fictional-seller labeling missing');
  assert.ok(html.includes('NO-DEAL'), 'no-deal state missing');
  assert.ok(html.includes('<noscript>'), 'no-JS note missing');
});

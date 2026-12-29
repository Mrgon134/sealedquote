# SealedQuote demo design — v3 "Swiss auction catalogue, printed solid"

Status: **direction approved by the user (Irfan Zaen) on 2026-12-29** — his
words on seeing v3: "ini udah bagus bro" ("this is already good"), followed by
a request to push the visual critic score toward 10/10 with light motion and
Lottie that does not make the page heavy. The critic rubric at the bottom of
this file is how that score gets earned honestly, category by category.

## Why v3 exists: v2 was rejected

The user rejected v2 outright: he hates slanted display type, hates generic
AI-default headline fonts, called the design ugly, and called out the glass
chrome. v2 was a dark-navy room with a translucent blurred bar, an editorial
serif headline with slanted emphasis, and system fonts. All of that is gone.
v3 is a printed auction catalogue: bone paper, hard ink rules, solid blocks,
tabular figures, one signal color with a job.

## Permanent ban list (user rules, grep-enforced in tests)

These are not preferences; they are hard bans for this project and for the
user's own product surfaces. `tests/demo.test.js` fails the build if any of
them reappear in `demo/index.html`:

- **No slanted type anywhere**: no `font-style: italic`, no `<em>` rendered
  slanted, no slanted font files loaded. The demo sets
  `font-style: normal` and `font-synthesis: none` globally so the browser
  cannot fake it either. Emphasis is a solid yellow highlight block, a color
  change, or weight — never slant.
- **No glassmorphism**: no `backdrop-filter`, no blurred panels, no
  translucent "glass" fills, no `rgba()` surfaces at all in the demo. Every
  surface is solid. Shadows are hard offsets (`6px 6px 0` ink), never large
  blurred drops.
- **No generic AI-default fonts**: the rejected list is Inter, Space Grotesk,
  Roboto, Arial, Georgia, Playfair, editorial serif display stacks, and
  system fonts as display type. (Names appear here and in the design skill
  only as a rejected list — never in the demo itself.)
- **No default AI page costume**: no dark navy + orange/cyan glow, no
  decorative or purple gradients, no floating pill chrome, no three plain
  symmetric cards, no mono eyebrow label above every section.

## Skills studied by scouts: adopted / rejected

Read text-only by two scout agents on 2026-12-29; principles restated in our
own words, nothing installed, no foreign script run.

- **Flynn-1/UI-UX-Design-Skills** (hero-section, navigation-layout,
  ui-components, web-animation): adopted — hero value legible in under five
  seconds with one primary action, H1 one to two lines on desktop (three max
  here), subhead capped near 56ch at 16–18px with contrast at least 4.5:1,
  one primary plus at most one secondary verb-first CTA, headline and CTA
  inside 1280×720, navbar 56–64px with at most 5–6 links plus one CTA,
  `scroll-padding-top` for anchors, mobile drawer under 768px with
  `aria-expanded`/`aria-controls`/Esc, touch targets at least 44px, every
  component state designed, motion on transform/opacity only, micro
  interactions 120–180ms, hero entrance 400–600ms with 40–80ms stagger over
  at most four groups.
- **Everyone-Needs-A-Copilot typography-pairings** and **Exepad
  font-pairing**: adopted — the most overused LLM pairing of 2024–2026 is
  exactly the display/body combo on the ban list above, so we picked a
  distinctive grotesque pair instead; at most two families plus mono, capped
  at 3–4 weights, `display=swap`, modular scale near perfect fourth (1.333),
  fluid `clamp()` sizes, larger type gets tighter line-height and more
  negative tracking, fallback chains are mandatory.
- **iart-ai/web-animation-skills** (lottie, 60fps, micro-interaction, svg):
  adopted — Lottie for a controlled illustration, not a decorative loop;
  transform/opacity only; micro interactions 100–250ms; entrance easing
  `cubic-bezier(0.16,1,0.3,1)`, standard `cubic-bezier(0.4,0,0.2,1)`; pause
  offscreen with IntersectionObserver; reduced motion gets a static frame.
- **nicasioiii webflow-animations**: adopted — every animation earns its
  place (feedback, guidance, or transition); hover 150–200ms; entrance
  400–600ms; nav changes solid color on scroll in 200–300ms without blur;
  no parallax, no infinite loops, no spinning logos.
- **Xza85hrf frontend-design-pro**: **explicitly rejected** — its dark glass
  cinematic direction, gradient glow, and MCP script are all on the ban list.
  The only ideas kept are committing to one aesthetic direction and refusing
  cookie-cutter output.

## Tokens (exactly as coded in `demo/index.html`)

### Color — solid only

| Token | Value | Job |
| --- | --- | --- |
| `--bone` | `#F2EFE6` | page background, catalogue paper |
| `--paper` | `#FBF9F2` | panel surface |
| `--ink` | `#16130E` | text, borders, hard shadows |
| `--signal` | `#E4572E` | action (primary CTA, stamps, status chip) |
| `--signal-deep` | `#9E3410` | signal as small text/links on paper |
| `--green` | `#17573A` | winner / consent status |
| `--yellow` | `#E9B44C` | catalogue highlight block, used sparingly |
| `--muted` | `#5C5546` | secondary text |
| `--rule` | `#D8CFB4` | hairline rules inside panels |

Borders are 1.5–2px ink, radius is 6px on buttons and panels, shadows are
hard offsets (`5px 5px 0`, `6px 6px 0`, `8px 8px 0` ink or status color).
Figures are tabular everywhere money appears.

### Type

- Display: **Bricolage Grotesque 700/800** (600 dropped after a usage grep showed only one rule used it; that rule moved to 700)
- Body: **Hanken Grotesk 400/500/600**
- Mono data: **Fragment Mono 400**
- Google Fonts with `display=swap`, only those weights requested, no slanted
  files. Fallbacks: `ui-sans-serif, system-ui, sans-serif` for display/body,
  `ui-monospace, monospace` for mono. If the font CDN is unreachable the page
  stays intact and readable (verified in the VM, where the CDN is blocked:
  layout, fallback envelope, and full demo flow all worked).
- Scale: H1 `clamp(2.75rem,6vw,5rem)`, line-height 0.98, tracking -0.02em,
  weight 800. H2 `clamp(2rem,4vw,3.25rem)`, lh 1.05, weight 700. Lead
  1.125rem / 1.55, max 54ch. Body 1rem / 1.6. Labels 0.9375rem weight 500.
  Mono data 0.8125–0.875rem.

### Spacing / layout

Container 1280px, 32px side padding (20px mobile). Hero grid 7fr/5fr, gap
56px. Sections separated by 2px ink rules, 72px vertical padding. Catalogue
metadata row (LOT SQ-001 / SEALED-BID NEGOTIATION / RECEIPT VERIFIABLE)
replaces the eyebrow label.

## Menu bar (a real one)

Sticky, full width, solid bone, 2px ink bottom border, 64px desktop / 56px
mobile. Logo is a solid ink square with "SQ" in bone plus a Bricolage 700
wordmark. Links: Demo / How it works / Stack / Docs, plus a solid ink GitHub
CTA (radius 6px). Hover/active underline is 3px signal; focus-visible outline
is 3px. `html { scroll-padding-top: 80px }`. Under 768px: 44×44 hamburger
with `aria-expanded`, `aria-controls`, `aria-label`, animating to an X with
transform/opacity; the menu panel is solid full-width under the bar with 52px
rows and rule separators; Esc closes it and returns focus to the button.
After scrolling past 8px the bar flips to solid ink with bone text
(background-color transition 250ms, contrast stays AA in both states, mobile
menu inverts with it). No pill, no glass, ever.

## Hero (product-first, above the fold)

At 1280×720 the headline, lede, CTA row, proof ledger (MIT / ZERO RUNTIME
DEPS / MCP + CLI), and the full interactive lot panel all fit: measured panel
bottom 700px (708px including hard shadow, inside the 720px fold), CTA bottom 569px, H1 three lines. Left: H1 "Quotes arrive
sealed. Winners leave with **proof.**" with "proof." on a solid yellow block,
short lede, primary "See the demo" (solid signal block, ink text, 52px) and
secondary "Read the docs" underlined link. Right: the lot panel — ink header
block, the Lottie envelope, three seller lot rows that update live with demo
state (sealed → prices → winner row turns green), and the private ceiling
slider synced with the demo section's control. Mobile stacks headline, lede,
CTA, then panel.

## Lottie: hand-authored sealed envelope

`demo/assets/sealed-envelope.json`, written by our own generator script, no
stock asset: Lottie v5.7.0, 30fps, frames 0–75, 480×360, no external assets,
7 shape layers (ground shadow ellipse, open flap, letter, envelope front,
closed flap, seal stamp with ring and check path, seal ring pulse), solid
palette colors only, no gradient fills. Timeline: 0–6 envelope fades/slides
in, 6–24 letter descends into the envelope, 24–36 flap closes (crossfade +
scaleY from the top edge), 36–48 seal stamp drops, 48–56 squash settle with
ring pulse, 56–75 hold.

Two format lessons learned the hard way and worth keeping: lottie-web needs
`e` plus `i`/`o` easing on **every** keyframe except the last, or that
property's interpolation silently breaks (opacity froze); and shape groups
render in array order bottom-to-top, so the seal disc must come after its
ring and check or it covers them.

Embedding: the same JSON object is inlined in the demo as `animationData`
(deep-cloned on load; a test asserts inline and file are identical), player
is the lottie_light build of lottie-web 5.13.0 from jsdelivr (verified to exist, ~168 KB vs ~306 KB full build), loaded with `defer`; init waits for DOMContentLoaded so the guard still works, guarded by `window.lottie` + try/catch.
A static SVG sealed envelope is the fallback and is only hidden after the
player fires DOMLoaded. Container keeps a fixed aspect ratio, is
`aria-hidden`, plays once when visible (IntersectionObserver), pauses
offscreen, jumps to the final frame under `prefers-reduced-motion`, and
replays the stamp segment on click. Honest dependency note, also stated in
the demo footer: **the core library has zero runtime dependencies; webfonts
and the Lottie player are demo-page-only CDN loads with solid fallbacks.**

## Motion rules + measured budget

- Hero entrance: 4 groups, 500ms, `cubic-bezier(0.16,1,0.3,1)`, 70ms
  stagger steps.
- Micro interactions 150–250ms, transform/opacity only; active press
  `scale(0.98)`; hover effects only on fine pointers.
- Prices flow with a spring integrator and settle exactly on the true value;
  stamps slam once; the winner lot lifts (`translateY(-6px)`) with a hard
  green offset shadow; NO-DEAL enters with one small decisive shake
  (≤5px, 450ms, once). Scroll reveal is IntersectionObserver, once per
  element, 550ms transform/opacity; content is never hidden waiting for JS
  (reveal classes are added by JS only, and skipped entirely under reduced
  motion or without IntersectionObserver).
- Nothing loops forever. The only replayable motion is the Lottie envelope
  (one-shot, click to replay the stamp) and user-triggered demo actions.
- `prefers-reduced-motion` disables decorative animation and goes straight
  to final states.

Measured (2026-12-29, this build):

| Item | Size |
| --- | --- |
| `demo/index.html` | 85,932 bytes (83.9 KiB), including the inlined Lottie object |
| `demo/assets/sealed-envelope.json` | 11,812 bytes (11.5 KiB), minified, with postmark + address-line detail |
| Lottie player (CDN, demo only) | lottie_light 5.13.0, ~168 KB uncompressed, deferred, cached by CDN |
| Max concurrent animations | Hero: 4 entrance groups + 7 Lottie layers. Negotiation verdict: 3 price springs + 3 card stamps + arbiter panel + verdict stamp ≈ 8 short transform/opacity animations, all under 600ms |
| Animated properties | `grep` of every `transition`/`animation` in the demo: transform and opacity only, plus one solid `background-color`/`color` transition for the menu bar state flip (250ms). Keyframes animate transform/opacity exclusively. No width/height/top/left/filter animation |

Still screenshots must look good with motion stopped — the final Lottie
frame is the sealed envelope with stamp and check, which is also the
reduced-motion and fallback state.

## Sections below the hero

- **Live demo**: RFQ sheet (spec ledger, private ceiling with redaction bar,
  actions, arbiter panel) beside three seller lots. Lots are ledger panels
  with ink header strips, status chips, and stamps — differentiated by lot
  number, state, and terms, not three identical template cards. Winner header
  turns green; losers mute but keep AA text.
- **How it works**: five catalogue table rows, big Bricolage numerals,
  title, one-line explanation, mono tag.
- **Stack**: BEFORE / AT / AFTER / VIA ledger rows; the SealedQuote row sits
  on a solid yellow block. Positioning disclaimer kept: no ACP/UCP/AP2
  compliance claimed.
- **What each side sees**: two ledger sheets with black redaction bars for
  seller floor, buyer ceiling, and rival quotes, plus the exact RFQ payload
  on a solid ink block with the ceiling blacked out.
- **Consent & receipt**: fail-closed checkbox gate, dashed receipt sheet,
  hash, 15-minute expiry, placeholder checkout URL labeled as placeholder.
- **Footer catalogue**: brand, honest dependency note, catalogue links,
  repository links, legal line.

## Function contract (unchanged from v2 behavior)

Private ceiling slider (hero + demo section, synced, locks after
negotiation), RFQ, three fictional sellers labeled fictional, exactly one
negotiation round with pre-committed counters, arbiter winner or NO-DEAL,
fail-closed human consent, receipt with hash and expiry, floor/ceiling never
leak to the opposing side (demo ships no floor values at all), no-JS page
stays readable. Verified by `npm test` (69/69) and by driving the real page
in headless Chromium: winner flow (Acme Systems $16,200, ceiling locked,
consent enabled, receipt issued), no-deal flow (ceiling $14,000 → NO-DEAL,
consent and handoff stay disabled), mobile menu open/Esc close, zero
horizontal overflow at 1280px and 390px.

## Accessibility checklist

- Contrast, computed (WCAG): ink on bone 16.11:1 · ink on paper 17.58:1 ·
  bone on ink 16.11:1 · ink on signal `#E4572E` 5.03:1 (primary buttons use
  ink text on the signal block for exactly this reason; white on signal
  would be 3.68:1 and fail) · deep green on bone 7.42:1 · bone on deep green
  7.42:1 · ink on catalogue yellow 9.79:1 · muted ink on bone 6.42:1 ·
  muted ink on paper 7.01:1 · signal on ink 5.03:1 (large NO-DEAL status) ·
  signal-deep on paper 6.75:1. All text pairs pass AA; large display type
  passes AAA.
- Skip link, semantic landmarks, hierarchical headings, labels on every
  control, `aria-live` on hint and arbiter status, `aria-expanded` drawer,
  visible 3px focus outlines in both bar states, touch targets ≥44px,
  `prefers-reduced-motion` and `prefers-contrast: more` fallbacks, status
  never encoded by color alone (winner/no-deal always have words and
  stamps), zoom never disabled, money through `Intl.NumberFormat`.

## Critic rubric — target 10/10, no inflation

The user asked for 10/10 if the scale is 10. That score is earned per
category below: the critic writes the point deductions per category, every
feasible deduction gets fixed, then it is re-scored. If an honest 10/10 is
not reachable, the report states the honest maximum plus the exact blockers.
Previous critic score for the v2-era direction was 7.8/10. **First v3 critic
score: 8.58/10** (honest, not 10). All P0 and feasible P1 deductions from
that review were then fixed; the critic re-scores with the same rubric.
Realistic ceiling after fixes is about 9.2/10 — nobody claims 10.

Fixes applied after the 8.58 review:

- P0: WINNER/FINAL stamps no longer cover card terms (extra card bottom
  padding, stamp anchored beside the state chip; longest terms verified).
- P0: Lottie no longer freezes forever when scrolled away mid-animation —
  IntersectionObserver resumes playback on return until the `complete`
  event; reduced motion still gets the final frame.
- P0: arbiter/verdict panel moved into the right column under the lot
  cards, so winner and no-deal states no longer leave an empty column.
- P1: envelope enlarged (300px box, tighter crop), postmark ring/waves and
  address lines added to the final Lottie frame and the SVG fallback.
- P1: envelope is a real `<button aria-label="Replay seal animation">`
  with keyboard access instead of an aria-hidden clickable div.
- P1: lottie_light player (verified on jsdelivr) with `defer`; Bricolage
  600 dropped after usage grep.
- P1: mobile 390px — catalogue meta no orphan wrap, proof ledger chips
  instead of orphan borders, panel head single line, hero slider 44px,
  footer links 44px.
- P1: nav active underline + `aria-current` per section via one
  IntersectionObserver; Docs links point at the real `docs/DESIGN.md`.
- P1: lede names the buyer agent; CTA relabeled "See the demo" (scrolls,
  ceiling flow untouched); panel plus shadow fits the 720px fold.
- P1: button hover background-color transition 150ms; disabled opacity
  0.55 with not-allowed cursor; disabled consent checkbox visibly distinct
  (faded, dashed consent box).
- P1: yellow highlight used at most twice; section tags are Hanken labels,
  mono reserved for data; stray aria-label removed from the lot panel;
  hero focus-jump removed.

Post-fix coordinator re-score against the critic's deductions (screenshot +
code verified, motion feel still needs the user's own verdict on a real
device). Honest total **9.15/10**, in line with the critic's ±9.2 ceiling.
Not 10: the landing skeleton is still recognizably generic under the
catalogue skin, the envelope is still simple vector shapes rather than
designer-grade illustration, and the Lottie player plus three font families
still cost payload.

| # | Category | Remaining deductions | Score |
| --- | --- | --- | --- |
| 1 | Typography | Hanken body safe/generic; Bricolage Q tail reads as underline | 0.90/1 |
| 2 | Hero | Envelope still small in its panel; CTA scrolls rather than runs | 0.92/1 |
| 3 | Menu bar | Minor: active state depends on section observer | 0.96/1 |
| 4 | Layout / spacing | Generic hero/cards/rows skeleton under the skin | 0.92/1 |
| 5 | Color / contrast | Three accents at once, all AA verified | 0.95/1 |
| 6 | Motion / Lottie | Envelope clip-art level; motion feel unverified by user | 0.88/1 |
| 7 | UI/UX states | No loading state (client-side instant, acceptable) | 0.93/1 |
| 8 | Mobile | Product panel starts below the fold | 0.90/1 |
| 9 | Accessibility | Strong; price animation announces via live region only | 0.94/1 |
| 10 | Performance | Light player + defer, still player + 3 font families + inline JSON duplication | 0.85/1 |
| | **Total** | | **9.15/10** |

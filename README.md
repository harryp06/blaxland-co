# blaxland.co

Static storefront for BLAXLAND 30 height insoles. Plain HTML, CSS and a few
lines of vanilla JS. No build step, no dependencies, no framework.

## Why it's built this way

Hosted on GitHub Pages, which serves static files only — it cannot run
server-side code. Checkout is therefore handled entirely by **Stripe Payment
Links**: the buttons link out to Stripe's hosted pages, and Stripe collects the
shipping address, takes the payment, emails the receipt and keeps the order
record. There is no server, no database and no secret key anywhere in this
repository.

Height and size are collected as Stripe **custom fields** — one dropdown per
pair, each listing all 15 height x size combinations. Stripe allows a maximum
of three custom fields per link, which is exactly enough for the three-pair
pack.

## Layout

```
index.html          the whole storefront (one page)
policies.html       shipping, returns, privacy and terms
assets/css/site.css design tokens and all styling
assets/js/config.js >>> THE ONLY FILE YOU NEED TO EDIT <<<
assets/js/site.js   wires the buttons to the links in config.js
assets/js/tracking.js  Meta Pixel (+ GA4 when an ID is set) and ad events
.nojekyll           tells GitHub Pages to serve the files as-is
```

## Going live

1. Create three Payment Links in the Stripe Dashboard. The settings each one
   needs are listed in the comment block at the top of `assets/js/config.js`.
2. Paste the three URLs into `assets/js/config.js`.
3. Complete one real end-to-end test purchase and confirm the receipt arrives
   and the order appears in the Stripe Dashboard.
4. Only then set `storeOpen: true` in the same file.
5. Commit and push. GitHub Pages redeploys automatically.

Until step 4, every order button renders disabled and reads "Opening soon".
This is deliberate: a button that looks live but fails is worse than one that
is honestly switched off.

## Prices

Prices come from **Wix**, live, on every page load (`assets/js/shop.js`).
Wix is the authority on what is charged; the page prints what Wix sends and
does no arithmetic on it, with one deliberate exception below. Shipping,
bundle discounts and coupons are all set in the Wix dashboard, never here.

**New Year sale (Dec 2026 to 10 Jan 2027).** `assets/js/sale.js` holds the
sale: its Wix coupon (`NEWYEAR15`, 15% off, must exist in Wix with the same end
date), its percent and its end time in Brisbane time. Until then every cart
gets the coupon, prices show struck through (A$40 to A$34, A$60 to A$51, A$80
to A$68, A$115 to A$97.75), a countdown runs to the one fixed end time, and
the Omnisend popup isn't loaded. After it, the site goes back to standard
prices and the popup by itself. The written end date also sits in index.html
and faq.html (search "10 Jan"). `?sale=off` previews the after-sale page.

**Welcome discount.** Visitors who sign up through the Omnisend popup (or
arrive from the welcome email via `?code=BLX15LND`) get the Wix coupon set in
`wix-config.js > welcome` applied to their cart automatically, and their email
pre-filled at checkout. For them only, the page shows the full price struck
through next to the discounted one — computed from `welcome.percent`, which
must match the Wix coupon exactly. If the coupon is missing or refused, the
order still goes through at full price.

**Cart.** Every Add to cart empties the visitor's Wix cart first, so an order
is exactly what they picked on the page (1, 2, 3 or 5 pairs) and never stacks
with an older visit.

## Product screen

The product is not part of the home page's scroll. Every "Choose your lift"
link opens it as its own screen that slides in from the right (`site.js`
routes on the address bar: `#lift`, `#size`, `#pairs`, `#checkout`; old
`#order` links still work). `shop.js` builds one step per decision from the
live Wix product — lift, size, pairs, then a review with the price and the
Checkout button. Back (arrow, phone gesture or browser) steps back one screen
and never leaves the site.

## Tracking

`assets/js/tracking.js` loads the Meta Pixel (ID `966645636064583`, carried
over from the Base44 build) on every page, and Google Analytics 4
(`G-P91RNVXD0W`, live since 2026-12-14). Events:

| Fired when | Meta | GA4 |
|---|---|---|
| every page load | PageView | page_view |
| product screen opens | ViewContent | view_item |
| every pair has a height and a size | AddToCart | add_to_cart |
| Checkout pressed | InitiateCheckout | begin_checkout ⚠️ |
| thank-you page, once per order | Purchase | purchase |

GA4 item lines come from `cartGaItems()` in shop.js: one per variant, with its
pair count and the order's average price per pair.

⚠️ **begin_checkout does not reach GA4, and cannot from this page.** Measured
2026-12-14 with network-layer interception, so an unload beacon could not be
missed: GA4 batches events and flushes on its own schedule, between 3.5 and 6
seconds. Anything fired within that window of navigating to Wix is lost.
`event_callback` fires in ~9ms but only means "queued"; `transport_type:
'beacon'` made no difference; navigating after 1.2s, 2s and 3.5s all sent
nothing, 6s sent it. No delay short enough to sit in front of a buy button
closes that gap. AddToCart was moved off the button press for exactly this
reason and now arrives reliably. **Do not "fix" the remaining gap by firing
begin_checkout when the order is merely complete** — that reports a checkout
start for everyone who finished choosing and never pressed the button, and a
wrong number is worse than a missing one here. Meta has the full funnel, so ad
optimisation is unaffected.

GA4 property settings this site relies on (Admin > Data streams > the web
stream):
- Enhanced measurement > Page views > Advanced: turn OFF "Page changes based
  on browser history events". The product screen changes the address bar
  (#lift, #size…), which would otherwise count as extra page views (the Meta
  Pixel has `disablePushState` for the same reason).
- Configure tag settings > Configure your domains: `blaxland.co` (Contains),
  which covers the apex, `www` and `checkout`. DONE 2026-12-14 — confirmed present in
  the tag Google serves (`__ogt_cross_domain`).
- Configure tag settings > List unwanted referrals: `blaxland.co`. DONE
  2026-12-14 — confirmed as `__ogt_referral_exclusion`. Without it, returning
  to /thank-you/ from `checkout.blaxland.co` reads as a referral from our own site,
  starts a new session, and steals the sale's credit from the ad that brought
  the buyer in. Worth adding the payment domains (`stripe.com`, `paypal.com`)
  if they ever appear as referrers.
- Mark `purchase` as a key event (it usually is by default).

**Adding GA4 inside Wix (Marketing Integrations) is a real trade-off, not a
plain no.** It is the only way to get checkout-page events such as
begin_checkout, because that page is Wix's and our tag does not run on it. But
`purchase` is already sent from /thank-you/, so a Wix tag can count the same
sale twice and inflate revenue — the worse failure of the two. If it is ever
added, the first job is to establish which side owns `purchase` and silence the
other; our side de-dupes on `transaction_id`, Wix's cannot be relied on to use
the same one. Left off for now.

## Local preview

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

## Colour

Near-black base, cream body text, and **lime (`#D8FF00`) as the single
accent** — roughly 5% of the page, reserved almost entirely for the action.
Hue 69°, sampled from the product photography.

One hard rule, because the numbers are brutal:

| | ratio | |
|---|---|---|
| black on lime | **18.2:1** | use this |
| lime on near-black | **17.1:1** | use this |
| white on lime | **1.2:1** | never |
| lime on cream | **1.0:1** | never — literally invisible |

Lime is a surface you put *black* text on, or text on a dark background.
Wherever `--lime` is a background, the foreground must be `--ink`.

Magenta (`#ED2AD0`) exists for urgency only — a price drop, low stock — at
tiny surface area. It is never a second button. The page must only ever have
one loudest thing on it, or the call to action stops being it.

After any colour change:

```sh
python3 tools/contrast.py
```

It reads the tokens straight out of `site.css`, checks every pair the site
uses against WCAG AA, and exits non-zero on failure. It also verifies the
forbidden combinations are *still* unusable, so the rule above can't quietly
stop being true.

## Claims policy

Three rules, and they are not negotiable:

1. **The delivery estimate is 5 to 10 business days from the order date**,
   from Kira's YUN-EconoLink quote of 22 Dec 2026. Checkout (Wix), the shipping policy, the FAQ
   and the confirmation page all say the same; change them together.
2. **No change-of-mind or money-back guarantee is advertised until its terms
   are written down** — when the clock starts, who pays return postage, and
   what condition the item must be in.
3. **No reviews, star ratings, testimonials, customer counts or statistics
   until they are real.** Not AI-generated, not illustrative, not "coming
   soon" with a number attached.

Stated height is the thickness of the insole, never a promise of how much
taller the wearer will stand. Australian Consumer Law rights are stated and
never disclaimed.

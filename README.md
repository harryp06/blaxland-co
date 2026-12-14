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
over from the Base44 build) on every page and sends PageView, ViewContent
(product screen opens), AddToCart + InitiateCheckout (Checkout pressed) and
Purchase (thank-you page, only if this browser started a checkout, once per
order). To add Google Analytics, paste the GA4 Measurement ID (`G-…`) into
`ga4Id` in that file; the same events then go to GA4 too (page_view,
view_item, add_to_cart, begin_checkout, purchase). GA4 item lines come from
`cartGaItems()` in shop.js: one per variant, with its pair count and the
order's average price per pair.

GA4 property settings this site relies on (Admin > Data streams > the web
stream):
- Enhanced measurement > Page views > Advanced: turn OFF "Page changes based
  on browser history events". The product screen changes the address bar
  (#lift, #size…), which would otherwise count as extra page views (the Meta
  Pixel has `disablePushState` for the same reason).
- Configure tag settings > List unwanted referrals: add the Wix checkout and
  payment domains (`wix.com`, `wixsite.com`, `stripe.com`, `paypal.com`), so
  coming back to /thank-you/ from checkout doesn't start a new session and
  steal the sale's credit from the ad that brought the buyer in.
- Mark `purchase` as a key event (it usually is by default).

Don't also add GA4 inside Wix (Marketing Integrations): the purchase is
already sent from /thank-you/, so a Wix tag could count it twice.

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

1. **No delivery estimate is published until the supplier confirms one in
   writing**, with the business-day convention named.
2. **No change-of-mind or money-back guarantee is advertised until its terms
   are written down** — when the clock starts, who pays return postage, and
   what condition the item must be in.
3. **No reviews, star ratings, testimonials, customer counts or statistics
   until they are real.** Not AI-generated, not illustrative, not "coming
   soon" with a number attached.

Stated height is the thickness of the insole, never a promise of how much
taller the wearer will stand. Australian Consumer Law rights are stated and
never disclaimed.

/* Wix Headless storefront.
 *
 * Loads the product from Wix Stores and renders it into the page's existing
 * components. Adds to the Wix cart, then hands off to Wix's hosted checkout.
 *
 * CATALOG VERSIONS. Wix Stores has two, and a site uses one or the other.
 * There is no way to know which from the client ID alone, and Wix's own
 * guidance is: "Your plugin should try both APIs and use whichever one works."
 * So fetchProduct() tries V3, falls back to V1, and normalise() flattens
 * whichever came back into one internal shape. The cart line item differs too:
 *   V1 -> options: { options: { "Size": "EU 41-42", ... } }
 *   V3 -> options: { variantId: "<id>" }
 *
 * FAILURE BEHAVIOUR. If anything goes wrong — no client ID, network, Wix
 * errors, unexpected shapes — the page keeps the static content that is
 * already in the HTML and shows a short message. It must never leave a buy
 * button that looks live and isn't.
 */

const CFG = window.WIX_CONFIG || {};
const TOKENS_KEY = "blaxland_wix_tokens";

/* `selection` holds the ORDER-WIDE defaults — the shoe size answered in the
 * Size step, which every pair starts from.
 *
 * `lifts` and `sizes` hold one entry PER PAIR, because neither has to match
 * across a pack: a two-pack can be one 0.78" in a 7-8 and one 1.15" in an 8-10.
 *
 * A null in `sizes` means "no override — follow the order-wide size". That
 * distinction is load-bearing: it is what lets a later change in the Size step
 * still move every pair the visitor has not deliberately changed, instead of
 * stranding pairs on a size they never picked. */
const state = {
  client: null,
  version: null,
  product: null,
  selection: {},
  lifts: [],
  sizes: [],
  qty: 2,
  total: null,
  // What the welcome coupon took off, as Wix reported it with the total.
  couponOn: false,
  /* How many pair rows are on screen. The heights are asked for one pair at a
   * time: choosing pair 1 reveals pair 2 and slides it up under the thumb that
   * just tapped. Three pairs shown at once read as three decisions to make
   * before anything happens; one row reads as one tap. */
  revealed: 0,
};

/* Ad tracking (assets/js/tracking.js). Safe if that file didn't load. */
function track(name, extra) {
  const t = window.blxTrack;
  if (!t || typeof t[name] !== "function") return;
  try {
    t[name]({
      currency: CFG.currency || "AUD",
      contentId: state.product?.id || CFG.productId,
      contentName: state.product?.name || "BLAXLAND AIR",
      // GA4 line items (variant + pair count). Empty until every pair is
      // chosen, and tracking.js falls back to the coarse ids then.
      gaItems: cartGaItems(),
      ...extra,
    });
  } catch (err) {
    console.warn("[blaxland] tracking:", err);
  }
}

/* ---------- welcome discount (Omnisend signup -> Wix coupon) ----------
 * The signup itself lives in Omnisend. All this does is remember, on this
 * browser, that the visitor signed up (and the email they used), so that at
 * checkout the Wix coupon goes on for them and their email is already filled
 * in. Nothing here grants a discount Wix doesn't already offer to anyone with
 * the code — the code is shown openly in the popup and the email. */

const WELCOME = CFG.welcome || null;
const WELCOME_KEY = "blaxland_welcome";

function readWelcome() {
  try {
    return JSON.parse(localStorage.getItem(WELCOME_KEY) || "null");
  } catch {
    return null;
  }
}

function saveWelcome(data) {
  try {
    const prev = readWelcome() || {};
    localStorage.setItem(
      WELCOME_KEY,
      JSON.stringify({ ...prev, ...data, at: Date.now() })
    );
  } catch {
    /* private mode etc. — the code can still be typed at checkout */
  }
}

const welcomeActive = () => Boolean(WELCOME?.coupon && readWelcome()?.code);

/* New Year sale (assets/js/sale.js). While it runs, its coupon goes on every
 * cart and the page shows sale prices to everyone. It outranks the welcome
 * code: Wix takes one coupon per cart, and both are 15%. */
const SALE = window.BLX_SALE || null;
const saleActive = () => Boolean(SALE?.coupon && SALE.active?.());

/* The coupon this visitor's cart gets, if any. One place, so the price on the
 * page and the coupon in the cart can never disagree. */
function activeDiscount() {
  if (saleActive()) {
    return { kind: "sale", coupon: SALE.coupon, percent: Number(SALE.percent) || 0 };
  }
  if (welcomeActive()) {
    return { kind: "welcome", coupon: WELCOME.coupon, percent: Number(WELCOME.percent) || 0 };
  }
  return null;
}

/* A pack price with the active discount taken off, to the cent. This is the
 * page's estimate; Wix's own quote replaces it once a cart exists. */
function discounted(price) {
  const d = activeDiscount();
  if (price == null || !d || !(d.percent > 0)) return price;
  return Math.round((price - Math.round(price * d.percent) / 100) * 100) / 100;
}

function captureWelcomeFromUrl() {
  // The welcome email links back with ?code=BLX15LND, so someone who signed up
  // on their phone and comes back on a laptop still gets it applied.
  if (!WELCOME?.coupon) return;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  // ?code=off forgets the welcome code on this browser, so the page can be
  // checked at standard prices after testing the discount.
  if (code && code.toLowerCase() === "off") {
    try {
      localStorage.removeItem(WELCOME_KEY);
    } catch {
      /* nothing stored */
    }
    return;
  }
  if (code && code.toUpperCase() === WELCOME.coupon.toUpperCase()) {
    saveWelcome({ code: true });
  }
}

function listenForSignup() {
  if (!WELCOME?.coupon) return;
  window.addEventListener("omnisendForms", (e) => {
    const d = e?.detail || {};
    const type = d.type || d.eventName;
    if (type !== "submit") return;
    if (WELCOME.omnisendFormId && d.form?.id && d.form.id !== WELCOME.omnisendFormId) return;
    const email = d.formValues?.emailField;
    saveWelcome({
      code: true,
      email: typeof email === "string" && email.includes("@") ? email.trim() : undefined,
    });
  });
}

/* ---------- helpers ---------- */

const el = (sel, root = document) => root.querySelector(sel);

function money(v) {
  // Display only. This NEVER does arithmetic on a price — no multiplying,
  // no dividing, no per-unit figures, no totals. Wix is the only thing
  // allowed to decide what a number is; this just prints the one it sent.
  //
  // Preference order:
  //   1. a string Wix already formatted  -> print verbatim
  //   2. an amount + currency from Wix   -> format with Intl, Wix's currency
  //   3. anything else                   -> print nothing
  // A missing price is correct behaviour. Inventing "A$" around a bare number
  // would be guessing at a currency, and a wrong currency is worse than none.
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (typeof v !== "object") return null;

  const preformatted =
    v.formattedAmount || v.formattedPrice || v.formatted?.price ||
    v.formatted?.amount || v.formattedConvertedAmount;
  if (preformatted) return preformatted;

  const amount = v.amount ?? v.price ?? v.value;
  // Catalog V3 returns amounts with no currency code, so fall back to the
  // label configured in wix-config.js. If that is unset, print nothing rather
  // than put a guessed symbol in front of a real number.
  const currency = v.currency || v.currencyCode || CFG.currency;
  if (amount == null || !currency) return null;

  try {
    return new Intl.NumberFormat("en-AU", {
      style: "currency",
      currency,
    }).format(Number(amount));
  } catch {
    return null;
  }
}

function checkoutUrls() {
  // Production values live in wix-config.js. On the preview host, point back
  // at the preview so checkout is testable before DNS moves.
  const onPreview =
    location.hostname.endsWith("github.io") || location.hostname === "localhost";
  if (!onPreview) return { postFlow: CFG.urls.postFlow, thankYou: CFG.urls.thankYou };

  const base = location.origin + location.pathname.replace(/[^/]*$/, "");
  return { postFlow: base, thankYou: base + "thank-you/" };
}

function imageUrl(src) {
  // Wix returns either a plain https URL or a wix:image://v1/<fileId>/... URI.
  if (!src) return null;
  const raw = typeof src === "string" ? src : src.url || src.src || src.image;
  if (!raw) return null;
  if (typeof raw === "object") return imageUrl(raw);
  if (raw.startsWith("http")) return raw;
  const m = raw.match(/^wix:image:\/\/v1\/([^/#]+)/);
  return m ? `https://static.wixstatic.com/media/${m[1]}` : null;
}

function text(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

/* ---------- SDK ---------- */

async function makeClient() {
  if (!CFG.clientId || CFG.clientId === "PASTE_CLIENT_ID") {
    throw new Error(
      "No Wix client ID set. Put a real one in assets/js/wix-config.js."
    );
  }

  const [core, stores, ecom, redirectsMod] = await Promise.all([
    import(/* @vite-ignore */ CFG.sdk.core),
    import(/* @vite-ignore */ CFG.sdk.stores),
    import(/* @vite-ignore */ CFG.sdk.ecom),
    import(/* @vite-ignore */ CFG.sdk.redirects),
  ]);

  // Visitor tokens last 4 hours. Reusing an expired one produces an opaque
  // API failure that looks exactly like a code bug, so discard anything older
  // than 3 hours and let the SDK mint a fresh one.
  let tokens = null;
  try {
    const saved = JSON.parse(localStorage.getItem(TOKENS_KEY) || "null");
    if (saved && saved.savedAt && Date.now() - saved.savedAt < 3 * 60 * 60 * 1000) {
      tokens = saved.tokens;
    } else if (saved) {
      localStorage.removeItem(TOKENS_KEY);
      console.info("[blaxland] discarded stale Wix visitor tokens");
    }
  } catch {
    tokens = null;
  }

  const modules = { currentCart: ecom.currentCart, redirects: redirectsMod.redirects };
  // Only register the catalog modules the installed SDK actually exposes.
  if (stores.productsV3) modules.productsV3 = stores.productsV3;
  if (stores.products) modules.products = stores.products;

  const client = core.createClient({
    modules,
    auth: core.OAuthStrategy({ clientId: CFG.clientId, tokens }),
  });

  if (!tokens?.accessToken?.value) {
    const fresh = await client.auth.generateVisitorTokens();
    localStorage.setItem(
      TOKENS_KEY,
      JSON.stringify({ tokens: fresh, savedAt: Date.now() })
    );
  }

  state.ChannelType = ecom.currentCart?.ChannelType;
  return client;
}

/* ---------- catalog: try V3, fall back to V1 ---------- */

async function fetchProduct(client) {
  const errors = [];

  if (client.productsV3?.getProduct) {
    try {
      const r = await client.productsV3.getProduct(CFG.productId);
      const p = r?.product || r;
      if (p && (p._id || p.id)) return { version: "v3", product: p };
    } catch (e) {
      errors.push(`V3: ${e.message || e}`);
    }
  }

  if (client.products?.getProduct) {
    try {
      const r = await client.products.getProduct(CFG.productId);
      const p = r?.product || r;
      if (p && p._id) return { version: "v1", product: p };
    } catch (e) {
      errors.push(`V1: ${e.message || e}`);
    }
  }

  throw new Error(`Could not load the product. ${errors.join(" | ")}`);
}

/* ---------- normalise the two shapes into one ---------- */

function normalise(version, p) {
  const out = {
    id: p._id || p.id,
    name: p.name || "",
    description: p.plainDescription || p.description || "",
    price: null,
    images: [],
    options: [],
  };

  if (version === "v1") {
    out.price =
      money(p.priceData?.formatted?.price ? p.priceData.formatted : p.priceData) ||
      money(p.price);
    const main = p.media?.mainMedia;
    const items = p.media?.items || [];
    out.images = [main, ...items].map(imageUrl).filter(Boolean);
    out.options = (p.productOptions || []).map((o) => ({
      name: o.name,
      choices: (o.choices || []).map((c) => ({
        label: c.description || c.value,
        value: c.value,
      })),
    }));
  } else {
    // V3 moved prices into ranges and options into choicesSettings.
    const pr =
      p.actualPriceRange?.minValue ||
      p.compareAtPriceRange?.minValue ||
      p.priceRange?.minValue ||
      p.actualPrice ||
      p.price;
    out.price = money(pr);
    const main = p.media?.main || p.media?.mainMedia;
    const items = p.media?.itemsInfo?.items || p.media?.items || [];
    out.images = [main, ...items].map(imageUrl).filter(Boolean);
    // V3 matches variants by optionId + choiceId, never by name, so both IDs
    // have to survive normalisation.
    // The SDK uses Wix's `_id` convention where the raw REST API returns
    // `id`. Reading only `id` yields undefined, every optionId comparison in
    // matchVariant then fails, and NO variant ever resolves — which is
    // exactly how this broke. Accept both.
    out.options = (p.options || []).map((o) => ({
      id: o._id || o.id,
      name: o.name,
      choices: (o.choicesSettings?.choices || o.choices || []).map((c) => ({
        id: c.choiceId,
        label: c.name || c.key || c.choiceId,
        value: c.choiceId || c.name,
      })),
    }));
    out.variants = p.variantsInfo?.variants || [];
  }

  // Drop any option that has no choices — an empty <select> helps nobody.
  out.options = out.options.filter((o) => o.name && o.choices.length);
  return out;
}

/* ---------- the product flow: one decision per step ----------
 * Lift -> Size -> Pairs -> Checkout. Each step is its own panel; moving
 * between them slides in the direction of travel. It is one page: the old
 * #lift / #size / #pairs / #checkout walk is gone, and every one of those
 * hashes now opens this same screen so existing links still land somewhere
 * sensible. The back gesture closes it. */

const flow = { liftOpt: null, sizeOpt: null, otherOpts: [] };

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* The three lifts, as measured.
 *
 * Harry measured the samples on 2026-11-29 and they are NOT what the supplier
 * labels them. Every one is short of its name:
 *
 *   labelled 15mm -> measures 13mm     labelled 25mm -> measures 20mm
 *   labelled 35mm -> measures 29.2mm
 *
 * These measured figures are the only ones this page is allowed to state.
 * The inch values are Harry's stated conversions, held as text rather than
 * computed, because a claim should read exactly as it was agreed and not as
 * a rounding rule happens to land.
 *
 * Lift choices arrive from Wix labelled in mm. Customers think in inches, so
 * the card leads with inches and keeps the measurement underneath. */
const LIFTS = {
  boost: { mm: 13, inch: '0.5"', cm: "1.3 cm",
           name: "Boost", fit: "Sneakers & low-tops", bar: "0.9rem" },
  air: { mm: 20, inch: '0.78"', cm: "2.0 cm",
         name: "Air", fit: "Boots & high-tops", bar: "1.38rem" },
  max: { mm: 29.2, inch: '1.15"', cm: "2.9 cm",
         name: "Max", fit: "Roomy boots & high-tops", bar: "2.02rem" },
};

/* Keyed by whatever number is in the Wix label, so the page states the
 * measured figure whichever spelling the catalogue is carrying. */
const LIFT_BY_LABEL = {
  // what Wix carries today, renamed to the measured heights on 2026-11-29
  13: LIFTS.boost,
  20: LIFTS.air,
  29: LIFTS.max,
  // the supplier's original labels, kept so a cached page still resolves
  15: LIFTS.boost,
  25: LIFTS.air,
  35: LIFTS.max,
  // the measured figure written in full
  29.2: LIFTS.max,
};

function liftFor(label) {
  const m = String(label || "").match(/(\d+(?:\.\d+)?)\s*mm/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (LIFT_BY_LABEL[n]) return LIFT_BY_LABEL[n];

  /* A label near a known lift but not identical to it. "29mm" against a
   * table keyed on 29.2 is exactly what made the tallest option disappear:
   * it fell through and printed the raw millimetres instead of 1.15".
   * Rather than depend on every spelling being listed, anything within a
   * millimetre and a half resolves to the lift it is plainly describing. */
  let best = null;
  let gap = Infinity;
  for (const lift of Object.values(LIFTS)) {
    const d = Math.abs(lift.mm - n);
    if (d < gap) {
      gap = d;
      best = lift;
    }
  }
  return gap <= 1.5 ? best : null;
}

/* Legacy translation, kept only for a cached page or an old link.
 *
 * ⚠️ Wix no longer carries EU sizes. The Size option was changed to the
 * Australian ranges on Harry's side, and the live catalogue reads
 * `2.5-3.5 / 4-5.5 / 6-7 / 7-8 / 8-10` (verified 2026-12-08). This map is a
 * fallback, not the source of truth — do not add Wix's current values to it. */
const EU_TO_AU = {
  "35-36": "2.5–3.5",
  "37-38": "4–5.5",
  "39-40": "6–6.5",
  "41-42": "7–8.5",
  "43-44": "9–10",
};

/* How the site words Wix's AU ranges where they differ from the variant names.
 * Wix still calls them 7-8 and 8-10, which made 7 and 8 each sit in two bands;
 * the site shows half sizes instead (Harry, 16 Dec 2026). Display only: the
 * Wix variants and checkout keep their own names. */
const AU_DISPLAY = { "7-8": "7.5–8", "8-10": "8.5–10" };

/* A bare numeric range — "6-7", "2.5-3.5", "8-10". */
const AU_RANGE = /^\d+(?:\.\d+)?-\d+(?:\.\d+)?$/;

function sizeLabel(label) {
  // Shown as the bare AU range ("6–7"); the step's heading says they are
  // Australian men's sizes, so each button doesn't need to.
  const raw = String(label || "").trim();
  if (/\bau\b/i.test(raw)) {
    const bare = raw.replace(/\bau\b\s*/i, "").replace(/[–—]/g, "-").replace(/\s+/g, "");
    return AU_DISPLAY[bare] || bare.replace(/-/g, "–");
  }
  const key = raw.replace(/^eu\s*/i, "").replace(/[–—]/g, "-").replace(/\s+/g, "");
  if (EU_TO_AU[key]) return EU_TO_AU[key];
  /* Wix carries the AU ranges directly, so a bare numeric range already IS
   * the Australian size and must be shown as-is. Translating it was the bug:
   * every one of Wix's five sizes fell through to the line below and the page
   * labelled Australian sizes "EU 2.5–3.5". */
  if (AU_DISPLAY[key]) return AU_DISPLAY[key];
  if (AU_RANGE.test(key)) return key.replace(/-/g, "–");
  return `EU ${raw.replace(/-/g, "–")}`;
}

const isLiftOption = (o) => /lift|height/i.test(o.name);
const isSizeOption = (o) => /size/i.test(o.name);

function choiceInput(o, c, group) {
  return `type="radio" name="${group}" value="${text(c.value)}" data-option="${text(
    o.name
  )}" data-option-id="${text(o.id || "")}" data-label="${text(c.label)}"`;
}

/* --- the product page ---------------------------------------------------
 * One screen. The photograph, the two choices, how many pairs, the price and
 * the button, all visible at once. The four-step walk it replaces put three
 * gates between a visitor and the thing they came to buy, and every gate is
 * somewhere to leave from.
 */

/* --- bundle prices (display) ---
 * These MIRROR the automatic quantity discounts set in Wix. They never set
 * them. Wix is asked for the real total on every change and that is the
 * figure the button carries. */
const BUNDLES = CFG.bundles || null;

/* The only quantities Wix has a price for. The stepper walks this list, so
 * it cannot land on a number with no bundle behind it. */
const PACKS = [1, 2, 3, 5];

function aud(n) {
  if (n == null || !CFG.currency) return null;
  try {
    return new Intl.NumberFormat("en-AU", {
      style: "currency",
      currency: CFG.currency,
    }).format(Number(n));
  } catch {
    return null;
  }
}

function packPrice(n) {
  return BUNDLES?.packs?.[n] ?? null;
}

/* What the order comes to, shipping included — the only number the visitor
 * actually cares about.
 *
 * The pack price is what Wix charges for the insoles; shipping is A$9.95 on a
 * single pair and free on two or more. So one pair is A$49.95, not A$40, and
 * showing A$40 next to a "Shipping A$9.95" line asks the visitor to do the
 * addition themselves.
 *
 * This is a MIRROR of Wix's automatic quantity discounts, same as BUNDLES.
 * It is what the page can say before a full selection exists. The moment one
 * does, quoteOrder() replaces it with the total Wix itself calculates, which
 * stays the only figure the button carries into checkout. */
function packTotal(n) {
  const p = packPrice(n);
  if (p == null) return null;
  const ship = n === 1 ? BUNDLES?.single?.shipping ?? 0 : 0;
  return p + ship;
}

/* What the order costs, for the price line, the Checkout button and the
 * welcome line. One place, so the three can never disagree.
 *
 * `was` is the full pack price (A$49.95 for one pair with its shipping, then
 * A$60, A$80, A$115), struck through when the welcome coupon is on. `now` is
 * what they pay. The saving is was minus now.
 *
 * Before Wix has priced the cart, the figures are worked out here at once from
 * the pack price and the coupon's percent, so tapping a pack changes the price
 * and the button instantly (Harry, 16 Dec 2026). When Wix's quote lands, its
 * total replaces the estimate, so what shows is what Wix will charge.
 *
 * The struck figure is NOT built from the coupon amount in Wix's quote. With
 * different heights in one order the cart has one line per height, and Wix
 * reports the coupon once per line, so reading one entry gave the saving on a
 * single line (e.g. A$4.50 on two pairs instead of A$9.00) and a struck price
 * of A$55.50 instead of A$60. Fixed 16 Dec 2026. */
function priceView() {
  const full = packTotal(state.qty);
  const ship = state.qty === 1 ? BUNDLES?.single?.shipping ?? 0 : 0;
  if (state.total != null) {
    const now = state.total;
    const struck = state.couponOn && full != null && full - now > 0.004;
    return { now, was: struck ? full : null, ship };
  }
  if (full == null) return null;
  const p = packPrice(state.qty);
  const off = discounted(p);
  if (off != null && p - off > 0.004) {
    return { now: Math.round((off + ship) * 100) / 100, was: full, ship };
  }
  return { now: full, was: null, ship };
}

/* The Checkout button's label. With the welcome coupon on, the full pack price
 * is struck through beside what they pay, e.g. "Checkout · $60.00 $51.00" with
 * $60.00 struck. The button floats, so the discount stays in view wherever
 * they are on the page (Harry, 16 Dec 2026). Returns HTML; figures go through
 * aud(), which only formats numbers. */
function buyLabel() {
  const v = priceView();
  const now = v ? aud(v.now) : null;
  if (v?.was != null) {
    const was = aud(v.was);
    if (was && now) {
      return `<span class="btn-label">Checkout &middot; <s class="btn-was"><span class="sr-only">was </span>${was}</s> <span class="sr-only">now </span>${now}</span>`;
    }
  }
  return now ? `Checkout &middot; ${now}` : "Checkout";
}

/* The price line under the pair pills: what they pay. One pair reads
 * "$40.00 + $9.95 shipping", the same split checkout shows (Harry, 16 Dec
 * 2026), so the shipping is taken back out of the total. The full price is
 * struck through on the Checkout button, not here. Returns HTML; every figure
 * goes through aud(), which only formats numbers. */
function priceLine() {
  const v = priceView();
  if (!v) return "";
  // With a discount on, the pack's full price is struck through in front of
  // what they pay (New Year sale, Harry, 23 Dec 2026): "$40.00 $34.00 +
  // $9.95 shipping" with $40.00 struck. Shipping is never discounted.
  // Sale only: the welcome code keeps its old look (struck on the button).
  const was =
    v.was != null && activeDiscount()?.kind === "sale"
      ? aud(Math.round((v.was - v.ship) * 100) / 100)
      : null;
  const struck = was
    ? `<s class="price-was"><span class="sr-only">was </span>${was}</s> <span class="sr-only">now </span>`
    : "";
  if (state.qty === 1) {
    const b = aud(v.now - v.ship);
    if (!b) return "";
    return `${struck}${b} + ${aud(v.ship)} shipping`;
  }
  const t = aud(v.now);
  if (!t) return "";
  return `${struck}${t} &middot; free shipping`;
}

/* Under the price line on one pair: what a second pair costs, delivered.
 * 1 pair is A$40 + A$9.95 shipping, 2 pairs are A$60 with free shipping, so
 * the second pair is A$10.05 more (checked against Wix's own totals, 16 Dec
 * 2026). Worked out from the mirrored pack totals, never typed in, and only
 * shown at standard prices: hidden when a welcome coupon is on, and hidden
 * once Wix's real one-pair total differs from the mirror (some other
 * discount), so it can't state a saving that isn't real. */
function saveLine() {
  // The welcome code keeps the old rule (hidden). During the sale the line
  // is worked out at sale prices: 1 pair A$34 + A$9.95, 2 pairs A$51, so the
  // second pair is A$7.05 more delivered.
  if (state.qty !== 1 || (welcomeActive() && !saleActive())) return "";
  const p1 = discounted(packPrice(1));
  const p2 = discounted(packPrice(2));
  if (p1 == null || p2 == null) return "";
  const one = Math.round((p1 + (BUNDLES?.single?.shipping ?? 0)) * 100) / 100;
  const two = p2;
  if (state.total != null && Math.abs(state.total - one) > 0.004) return "";
  const diff = Math.round((two - one) * 100) / 100;
  if (!(diff > 0 && diff < one)) return "";
  const d = aud(diff);
  return d ? `Get a second pair for just ${d} more, delivered.` : "";
}

/* Price per pair on each pack pill (Harry, 16 Dec 2026): $40, $30, $26.67,
 * $23. Insole price only, from the mirrored pack prices, so one pair reads
 * $40 and its A$9.95 shipping stays on the price line. Whole dollars drop the
 * cents. Hidden while a welcome coupon is on, because the real per-pair price
 * is then lower and a figure here would be wrong. */
function perPair(n) {
  // Hidden with the welcome code (old rule). During the sale it shows the
  // sale price per pair: $34, $25.50, $22.67, $19.55.
  if (welcomeActive() && !saleActive()) return "";
  const p = discounted(packPrice(n));
  if (p == null || !n) return "";
  const each = Math.round((p / n) * 100) / 100;
  if (!CFG.currency) return "";
  try {
    const whole = Number.isInteger(each);
    return new Intl.NumberFormat("en-AU", {
      style: "currency",
      currency: CFG.currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(each);
  } catch {
    return "";
  }
}

/* Under the price while the welcome coupon is on: says so, with the saving
 * (full pack price minus what they pay). Empty otherwise. */
function couponLine() {
  const v = priceView();
  if (v?.was == null) return "";
  const d = activeDiscount();
  const save = aud(Math.round((v.was - v.now) * 100) / 100);
  if (!save) return "";
  if (d?.kind === "sale") {
    return `${SALE.name}: ${d.percent}% off applied. You save ${save}.`;
  }
  const pct = WELCOME?.percent ? `${WELCOME.percent}% ` : "";
  return `Welcome ${pct}off applied. You save ${save}.`;
}

/* --- the two choices --- */

function liftFace(c) {
  const l = liftFor(c.label);
  if (!l) return text(c.label);
  return (
    `<span class="opt-figure">${text(l.inch)}</span>` +
    `<span class="opt-sub">(${text(l.cm)}) &middot; ${text(l.name)}</span>`
  );
}

function sizeFace(c) {
  return `<span class="opt-figure">${text(sizeLabel(c.label))}</span>`;
}

/* One row of heights per pair. Each row is its own radio group, so the pairs
 * are independent — which is the whole point: someone whose work boots take a
 * 1.15" and whose dress shoes take a 0.5" can buy both in one order instead of
 * guessing which one will fit everything.
 *
 * Only the rows up to `state.revealed` are on screen. Nothing starts ticked:
 * a pre-ticked default would mean the visitor could reach checkout without
 * ever choosing a height, and with the rows revealed one at a time there would
 * be nothing for the first tap to advance. */
function heightRows() {
  const o = flow.liftOpt;
  if (!o) return "";
  return `<div class="pair-rows">${state.lifts
    .map(
      (chosen, i) => `
          <div class="pair-row"${i > state.revealed ? " hidden" : ""}>
            <span class="pair-label">Pair ${i + 1} of ${state.qty}</span>
            <div class="opt-grid opt-grid-lift" role="radiogroup" aria-label="Height for pair ${i + 1}">${o.choices
        .map(
          (c) => `
              <label class="opt">
                <input type="radio" name="lift-${i}" value="${text(c.value)}"
                       data-pair="${i}" data-option-id="${text(o.id || "")}"
                       data-label="${text(c.label)}"${
            chosen && chosen.choiceId === c.value ? " checked" : ""
          }>
                <span class="opt-face">${liftFace(c)}</span>
              </label>`
        )
        .join("")}</div>
            ${pairSizeBlock(i)}
          </div>`
    )
    .join("")}</div>`;
}

/* The optional per-pair size.
 *
 * Collapsed by default, and hidden outright until the Size step has been
 * answered — before that there is no default to change and the control would
 * be asking a question the visitor hasn't reached. Most orders are one size,
 * so five open size grids would bury the heights they sit under; the toggle
 * shows what the pair is currently on and opens the grid only on request.
 *
 * Rendered into the markup for every pair up front and shown or hidden by
 * renderPairSizes(), rather than re-rendered when the default size lands: a
 * full re-render of the rows would drop the lift radios mid-flow. */
function pairSizeBlock(i) {
  const o = flow.sizeOpt;
  if (!o) return "";
  return `
            <div class="pair-size" data-pair-size="${i}" hidden>
              <button type="button" class="pair-size-toggle" data-size-toggle="${i}"
                      aria-expanded="false" aria-controls="pair-size-grid-${i}">
                <span class="pair-size-current" data-size-current="${i}"></span>
                <span class="pair-size-action">Change size</span>
              </button>
              <div class="opt-grid opt-grid-size pair-size-grid" id="pair-size-grid-${i}"
                   role="radiogroup" aria-label="Size for pair ${i + 1}" hidden>${o.choices
    .map(
      (c) => `
                <label class="opt">
                  <input type="radio" name="size-${i}" value="${text(c.value)}"
                         data-size-pair="${i}" data-option-id="${text(o.id || "")}"
                         data-label="${text(c.label)}">
                  <span class="opt-face">${sizeFace(c)}</span>
                </label>`
    )
    .join("")}</div>
            </div>`;
}

function optionButtons(o, group, face) {
  if (!o) return "";
  const cls = group === "size" ? "opt-grid opt-grid-size" : "opt-grid";
  return `<div class="${cls}" role="radiogroup" aria-label="${text(o.name)}">${o.choices
    .map(
      (c) => `
          <label class="opt">
            <input ${choiceInput(o, c, group)}>
            <span class="opt-face">${face(c)}</span>
          </label>`
    )
    .join("")}</div>`;
}

/* --- the page --- */

/* The first slot shows the height that is currently chosen, so the picture
 * always matches the selection — including the middle lift the page opens on.
 * These are the same photographs the hero uses, which is the point: they were
 * shot from one distance on one baseline, so the only thing that changes
 * between them is the lift. */
const LIFT_SHOTS = {
  13: ["assets/img/cat-lift-13.jpg", "The Boost insole in profile, with 0.5 inch of lift."],
  20: ["assets/img/cat-lift-20.jpg", "The Air insole in profile, with 0.78 inch of lift."],
  29: ["assets/img/cat-lift-29.jpg", "The Max insole in profile, with 1.15 inch of lift."],
};

function shotForLift(label) {
  const l = liftFor(label);
  if (!l) return null;
  return LIFT_SHOTS[liftKey(l)] || null;
}

/* --- the atoms: one pair, at each height ---------------------------------
 *
 * These three are the only product photographs the order needs. A three-pack
 * of 0.78" is this photograph of a 0.78" pair, three times — so the strip
 * below composes any order out of these rather than needing a photograph of
 * the combination itself.
 *
 * That matters because the combinations cannot be photographed. Heights are
 * chosen per pair from three options across pack sizes 1/2/3/5, which is
 * **40 distinct combinations**, and only ONE pair of each height physically
 * exists. Seven of the forty are shootable; thirty-three need stock nobody
 * owns — every same-height multi-pack needs four or more insoles of one
 * height, and a five-pack needs ten. Shooting the combinations was never
 * going to finish, and forty photographs is ~7 MB against these three at
 * ~544 KB.
 *
 * `-480.webp` thumbnails are 7-8 KB each, and repeating one `src` five times
 * is a single cached request — so five pairs of one height costs no more
 * than one. */
const PAIR_SHOTS = {
  13: ["assets/img/pack-1-13.jpg", "One pair of Boost insoles, 0.5 inch of lift."],
  20: ["assets/img/pack-1-20.jpg", "One pair of Air insoles, 0.78 inch of lift."],
  29: ["assets/img/pack-1-29.jpg", "One pair of Max insoles, 1.15 inch of lift."],
};

/* --- the photograph at the top of the page -------------------------------
 *
 * Harry identified these against the physical samples on 2026-11-29. Keyed by
 * pack size and the heights in it, millimetres ascending, so [29,20] and
 * [20,29] are the same box.
 *
 * Six of the forty combinations have a real photograph. They are better
 * pictures than a row of thumbnails, so they are still used where they exist.
 * Everything else falls back to the first pair's profile up top and relies on
 * the strip underneath to show what the order actually contains.
 *
 * A missing combination is null, never the nearest photograph. Showing a
 * customer a box that is not the one they are buying is the whole reason this
 * table exists. */
const PACK_SHOTS = {
  "1:13": PAIR_SHOTS[13],
  "1:20": PAIR_SHOTS[20],
  "1:29": PAIR_SHOTS[29],
  "2:20-29": ["assets/img/pack-2-20-29.jpg", "Two pairs: one Air at 0.78 inch and one Max at 1.15 inch."],
  "2:13-20": ["assets/img/pack-2-13-20.jpg", "Two pairs: one Boost at 0.5 inch and one Air at 0.78 inch."],
  "3:13-20-29": ["assets/img/pack-3-13-20-29.jpg", "Three pairs: Boost, Air and Max, 0.5, 0.78 and 1.15 inch."],

  // Identified as missing by Harry, not merely unmapped. It is also the one
  // remaining combination that COULD still be shot with the insoles on hand:
  "2:13-29": null, // no photograph of a 0.5 + 1.15 two-pack was taken
  // Five-packs have no photograph and cannot have one: ten insoles, three own.
};

function packShot(qty, mms) {
  if (!qty || !mms || !mms.length) return null;
  const key = qty + ":" + mms.slice().sort((a, b) => a - b).join("-");
  return PACK_SHOTS[key] || null;
}

/* --- "In the box": one thumbnail per pair --------------------------------
 *
 * The strip is what makes every combination depictable. One slot per pair in
 * the order; a slot filled with the photograph of that pair's height once it
 * is chosen, an empty numbered slot until then. Three pairs look like three
 * pairs, five look like five, and a five-pack of one height is that height's
 * photograph five times — which is literally what arrives.
 *
 * Thumbnails carry no alt text: the visible label beside each one already
 * names the height, and five identical alts would be read out five times. */
function stripThumb(mm, label) {
  const shot = PAIR_SHOTS[mm];
  if (!shot) return "";
  const webp = shot[0].replace(/\.jpg$/, "-480.webp");
  return `
    <li class="pack-slot is-filled">
      <picture>
        <source type="image/webp" srcset="${text(webp)}">
        <img src="${text(shot[0])}" alt="" width="480" height="480"
             loading="lazy" decoding="async">
      </picture>
      <span class="pack-slot-label">${text(label)}</span>
    </li>`;
}

function emptySlot(i) {
  return `
    <li class="pack-slot">
      <span class="pack-slot-box" aria-hidden="true"></span>
      <span class="pack-slot-label">Pair ${i + 1}</span>
    </li>`;
}

function packStripInner() {
  const slots = state.lifts
    .map((l, i) => {
      const spec = l ? liftFor(l.label) : null;
      return spec ? stripThumb(liftKey(spec), spec.inch) : emptySlot(i);
    })
    .join("");

  const picked = state.lifts.filter(Boolean).length;
  const pairs = `${state.qty} ${state.qty === 1 ? "pair" : "pairs"}`;

  /* The shoe size belongs here too: the thumbnails say which heights are
   * coming, and without the size that is only half of what was ordered.
   * While something is still outstanding, say which — this line is the only
   * running summary of the order. */
  let rest;
  if (picked < state.qty) {
    rest = `${state.qty - picked} height${state.qty - picked === 1 ? "" : "s"} to pick`;
  } else {
    /* Sizes can now differ per pair, so a single "Size AU 7–8" would be a
     * false summary of a mixed order. Name the size when every pair shares
     * one, and say plainly that they don't when they don't — the per-pair
     * rows above carry the detail. */
    const sizes = state.lifts.map((_, i) => sizeFor(i));
    if (sizes.some((s) => !s)) rest = "pick a size";
    else if (sizesUniform()) rest = `Size AU ${sizeLabel(sizes[0].label)}`;
    else rest = "Mixed sizes";
  }

  return `
    <p class="pack-strip-title">
      <span class="pack-strip-label">Inside your order</span>
      <span class="pack-strip-sum">${text(pairs)} &middot; ${text(rest)}</span>
    </p>
    <ul class="pack-strip-items" style="--n:${state.qty}">${slots}</ul>`;
}

/* Rebuilt only when the order actually changes, so re-rendering the page for
 * an unrelated reason doesn't swap every <img> out and back in. */
let stripSignature = null;

function renderPackStrip() {
  const box = el("#pack-strip");
  if (!box) return;

  /* Nothing chosen yet: stay out of the way. A row of empty boxes on arrival
   * answers a question the visitor has not been asked — it sits ABOVE "How
   * many pairs?", and it costs ~160px of the first screen to say nothing.
   * It appears on the first height chosen and fills from there. */
  const picked = state.lifts.filter(Boolean).length;
  if (!picked) {
    box.hidden = true;
    box.innerHTML = "";
    stripSignature = null;
    return;
  }

  // The size is part of the summary line now, so a size change has to
  // invalidate the strip too — otherwise it keeps saying "pick a size".
  // Every pair's EFFECTIVE size goes in the signature, not just the order-wide
  // one: changing one pair's size changes the summary from a named size to
  // "Mixed sizes", and keying on the default alone would leave that stale.
  const sig =
    state.qty +
    "|" +
    state.lifts.map((l) => (l ? liftFor(l.label)?.mm ?? "?" : "")).join(",") +
    "|" +
    state.lifts.map((_, i) => sizeFor(i)?.choiceId || "").join(",");
  if (sig === stripSignature) return;
  stripSignature = sig;
  box.hidden = false;
  box.innerHTML = packStripInner();
}

/* The one picture at the top of the page: whatever is being bought right now.
 * Replaced at runtime by the pack photograph for this selection, or by the
 * profile of the chosen lift when no pack photograph has been identified. */
const SHOTS = [LIFT_SHOTS[20]];

function pairPills() {
  const BADGE = { 2: "Recommended", 5: "Best value" };
  return `<div class="opt-grid opt-grid-pairs" role="radiogroup" aria-label="Pairs">${PACKS.map(
    (n) => `
          <label class="opt">
            <input type="radio" name="pairs" value="${n}"${n === state.qty ? " checked" : ""}>
            <span class="opt-face">
              ${BADGE[n] ? `<span class="opt-badge">${BADGE[n]}</span>` : ""}
              <span class="opt-figure">${n}</span>
              <span class="opt-sub">${n === 1 ? "pair" : "pairs"}</span>
              ${perPair(n) ? `<span class="opt-each">${text(perPair(n))}<span class="opt-each-unit"> per pair</span></span>` : ""}
            </span>
          </label>`
  ).join("")}</div>`;
}

function productPage() {
  return `
    <div class="pdp">
      <div class="pdp-media">
        <img id="pdp-img" src="${SHOTS[0][0]}" alt="${text(SHOTS[0][1])}"
             width="1200" height="1200" decoding="async">
      </div>

      <div class="pdp-buy">
        <!-- Sticks to the top of the buy column while the order is being
             built, so what is being bought never scrolls out of sight. It
             lives here rather than in .pdp-media because a sticky element can
             only travel inside its own parent, and .pdp-media ends with the
             photograph. -->
        <figure class="pack-strip" id="pack-strip" hidden></figure>

        <h4 class="pdp-step">How many pairs?</h4>
        ${pairPills()}
        <p class="pdp-price" id="pdp-price" aria-live="polite">${priceLine()}</p>
        <p class="pdp-coupon" id="pdp-coupon">${text(couponLine())}</p>
        <p class="pdp-sale-ends sale-only">Sale ends in <span data-sale-countdown></span>
          <span class="pdp-sale-date">(Sun 10 Jan, 11:59 pm AEST)</span></p>
        <p class="pdp-save" id="pdp-save">${text(saveLine())}</p>

        <h4 class="pdp-step">Height</h4>
        <div id="pdp-heights">${heightRows()}</div>

        <h4 class="pdp-step" id="pdp-size-step">Size <span class="pdp-note">Australian men's</span></h4>
        ${optionButtons(flow.sizeOpt, "size", sizeFace)}
        <p class="pdp-hint">Used for every pair. Any pair can be changed above.
          Between sizes? Size up.</p>
      </div>

      <div class="pdp-checkout">
        <a class="btn btn-block" id="buy" role="button" href="#checkout">Checkout</a>
        <p class="fineprint pdp-ship">Shipping A$9.95 &middot; free on 2+ pairs &middot; Australia only</p>
        <p class="fineprint flow-msg" id="shop-msg" role="status" aria-live="polite"></p>
      </div>
    </div>`;
}

/* --- state on the page --- */

function setShot(src, alt) {
  const img = el("#pdp-img");
  if (!img || !src || img.getAttribute("src") === src) return;
  img.src = src;
  if (alt) img.alt = alt;
}

function chosen(opt) {
  return opt ? state.selection[opt.name] : null;
}

/* The size for one pair: its own override if it has one, otherwise the
 * order-wide size from the Size step. Everything downstream — the summary
 * strip, the cart lines, the variant lookup — goes through here, so there is
 * one answer to "what size is pair 3" rather than each caller deciding. */
function sizeFor(i) {
  return state.sizes[i] || chosen(flow.sizeOpt) || null;
}

/* Every pair on the same size — the normal case, and the one the summary line
 * can name a single size for. */
function sizesUniform() {
  const ids = state.lifts.map((_, i) => sizeFor(i)?.choiceId || null);
  return ids.length > 0 && ids.every((id) => id && id === ids[0]);
}

function ready() {
  return Boolean(
    state.lifts.length === state.qty &&
      state.lifts.every(Boolean) &&
      state.lifts.every((_, i) => sizeFor(i))
  );
}

/* The key a lift's photographs are filed under: whole millimetres.
 *
 * Max measures 29.2 mm and every photo table — LIFT_SHOTS, LIFT_IN_SHOE,
 * PACK_SHOTS — is keyed "29". The two single-lift tables already truncated;
 * chosenMm did not, so every PACK_SHOTS key containing Max was built as
 * "29.2" and missed: "1:29.2", "2:20-29.2", "3:13-20-29.2". The result was
 * that the pack photographs Harry identified against the physical samples
 * never appeared whenever Max was in the order, and the page fell back to a
 * single-insole profile for a multi-pair box. */
const liftKey = (l) => String(l.mm).split(".")[0];

/* The heights in the order, in whole millimetres, for looking up a pack photo. */
function chosenMm() {
  return state.lifts
    .map((l) => (l ? liftFor(l.label) : null))
    .filter(Boolean)
    .map((l) => Number(liftKey(l)));
}

function setQty(n) {
  state.qty = PACKS.indexOf(n) > -1 ? n : PACKS[0];
  // Growing the order keeps every height already chosen and leaves the new
  // pairs blank; shrinking it drops from the end. Size overrides travel with
  // their pair, so a pair that was deliberately put on a different size keeps
  // it when the pack grows. New pairs start with no override, which means they
  // follow the order-wide size — the stated default.
  const next = [];
  const nextSizes = [];
  for (let i = 0; i < state.qty; i++) {
    next.push(state.lifts[i] || null);
    nextSizes.push(state.sizes[i] || null);
  }
  state.lifts = next;
  state.sizes = nextSizes;
  // Show up to the first pair still without a height, so coming back and
  // changing the pack count doesn't hide a choice they already made.
  const blank = state.lifts.findIndex((l) => !l);
  state.revealed = blank === -1 ? state.qty - 1 : blank;
  /* Drop the last total Wix gave us. The pack count is the one thing that
   * changes the price, so the moment it changes that figure is wrong — and it
   * is the figure priceLine() prefers. Leaving it set showed A$80 on the
   * price line and the button after switching from three pairs down to one,
   * until a fresh quote happened to land. The mirrored total covers the gap. */
  state.total = null;
  state.couponOn = false;
  const rows = el("#pdp-heights");
  if (rows) {
    rows.innerHTML = heightRows();
    wireHeights(rows);
    wirePairSizes(rows);
  }
  updateActions();
}

/* Put `target` where `anchorTop` was on screen.
 *
 * The next pair lands exactly where the thumb just tapped, so a three-pack is
 * three taps in one place rather than three taps chasing the page. Scrolls the
 * flow panel, which is the scroller here — the window itself does not move. */
/* The top of the usable area: below the sticky "In the box" strip when it is
 * showing, otherwise the top of the panel. Anything scrolled above this line
 * is behind something. */
function usableTop() {
  const scroller = el("#flow-body");
  if (!scroller) return 0;
  const strip = el("#pack-strip");
  const base =
    strip && !strip.hidden
      ? strip.getBoundingClientRect().bottom
      : scroller.getBoundingClientRect().top;
  return base + 8;
}

/* Bring the size step into reach.
 *
 * Anchoring it to the thumb like a pair row put the *heading* where the thumb
 * was, around two thirds down — which left the size buttons running off the
 * bottom and the last row sitting behind the sticky Checkout bar, so the step
 * it had just scrolled to could not actually be used. Putting the heading at
 * the top of the usable area instead gives the buttons the whole screen. */
function revealSizeStep() {
  const scroller = el("#flow-body");
  const head = el("#pdp-size-step");
  if (!scroller || !head) return;
  const delta = head.getBoundingClientRect().top - usableTop();
  if (Math.abs(delta) < 2) return;
  scroller.scrollBy({
    top: delta,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

function slideTo(target, anchorTop) {
  const scroller = el("#flow-body");
  if (!scroller || !target || anchorTop == null) return;
  // Never leave the target underneath the sticky strip.
  const top = Math.max(anchorTop, usableTop());
  const delta = target.getBoundingClientRect().top - top;
  if (Math.abs(delta) < 2) return;
  scroller.scrollBy({
    top: delta,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/* Mark the pair whose height is being asked for.
 *
 * The page opens with 2 pairs ALREADY selected for them — it is the badged
 * recommendation, pre-ticked before the visitor has done anything. So the
 * next decision, picking a height, can read as optional: nothing on screen
 * says it is their turn. The active row gets a panel, an accent edge and a
 * "Pair 1 of 2" label so the count is visible from the row itself. */
function markActivePair() {
  const rows = [...document.querySelectorAll(".pair-row")];
  if (!rows.length) return;
  const blank = state.lifts.findIndex((l) => !l);
  rows.forEach((row, i) => row.classList.toggle("is-active", i === blank));
}

function wireHeights(root) {
  root.querySelectorAll("input[data-pair]").forEach((input) =>
    input.addEventListener("change", () => {
      if (!input.checked) return;
      const i = Number(input.dataset.pair);
      const row = input.closest(".pair-row");
      // Measured before anything is revealed, or the anchor has already moved.
      const anchorTop = row ? row.getBoundingClientRect().top : null;

      state.lifts[i] = {
        name: flow.liftOpt.name,
        optionId: input.dataset.optionId,
        choiceId: input.value,
        label: input.dataset.label,
      };

      /* Where to go next. Only ever forward: changing a pair they already
       * chose leaves the page where it is rather than yanking them somewhere
       * they didn't ask to go. */
      let target = null;
      let toSize = false;
      if (i === state.revealed && state.revealed < state.qty - 1) {
        state.revealed += 1;
        const next = root.querySelectorAll(".pair-row")[state.revealed];
        if (next) {
          next.hidden = false; // unhidden before measuring, so it has a position
          target = next;
        }
      } else if (
        i === state.revealed &&
        state.lifts.every(Boolean) &&
        !chosen(flow.sizeOpt)
      ) {
        // Last pair done and no size yet: the size step is the next decision.
        toSize = true;
      }

      // After updateActions, so the strip has rendered and the measurements
      // below are taken against the layout the visitor will actually see.
      updateActions();
      if (toSize) revealSizeStep();
      else if (target) slideTo(target, anchorTop);
    })
  );
}

/* The per-pair size controls: the "Change size" toggle and the grid behind it.
 *
 * Separate from wireHeights() because the two are wired at the same moments
 * but answer different questions, and a size change must NOT advance the flow
 * the way a height change does — someone correcting pair 2's size has not
 * finished a step and should be left where they are. */
function wirePairSizes(root) {
  root.querySelectorAll("[data-size-toggle]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.sizeToggle);
      const grid = root.querySelector(`#pair-size-grid-${i}`);
      if (!grid) return;
      const opening = grid.hidden;
      grid.hidden = !opening;
      btn.setAttribute("aria-expanded", opening ? "true" : "false");
      /* Tick what this pair is ACTUALLY on as the grid opens. A pair with no
       * override of its own has nothing checked in its grid, so without this
       * the open radiogroup would show an empty set while the summary beside
       * it names a size — and the first tap would read as "no change". */
      if (opening) {
        const cur = sizeFor(i);
        grid.querySelectorAll("input[data-size-pair]").forEach((inp) => {
          inp.checked = Boolean(cur && inp.value === cur.choiceId);
        });
      }
    })
  );

  root.querySelectorAll("input[data-size-pair]").forEach((input) =>
    input.addEventListener("change", () => {
      if (!input.checked) return;
      const i = Number(input.dataset.sizePair);
      state.sizes[i] = {
        name: flow.sizeOpt.name,
        optionId: input.dataset.optionId,
        choiceId: input.value,
        label: input.dataset.label,
      };
      /* state.total is deliberately NOT cleared. Every variant is the same
       * price and Wix's quantity discount counts total units across variants,
       * so changing one pair's size cannot change the total — and blanking it
       * would flick the price up from a couponed figure to the mirrored one
       * until the fresh quote landed. updateActions() re-quotes anyway. */
      updateActions();
    })
  );
}

/* Show the per-pair size controls once there is a default to change, and keep
 * each one's summary honest. */
function renderPairSizes() {
  const dflt = chosen(flow.sizeOpt);
  document.querySelectorAll("[data-pair-size]").forEach((box) => {
    const i = Number(box.dataset.pairSize);
    box.hidden = !dflt || i >= state.qty;
    const cur = sizeFor(i);
    const label = box.querySelector(`[data-size-current="${i}"]`);
    if (label) label.textContent = cur ? `Size ${sizeLabel(cur.label)}` : "";
  });
}

function updateActions() {
  const buy = el("#buy");
  const mms = chosenMm();
  const first = state.lifts[0] ? liftFor(state.lifts[0].label) : null;

  /* The picture at the top is this exact box where one has been identified —
   * a two-pack of 0.78" and 1.15" has its own photograph — and otherwise the
   * profile of the first pair's height. Never another box's photo. */
  const shot = packShot(state.qty, mms) || (first ? LIFT_SHOTS[liftKey(first)] : null);
  if (shot) setShot(shot[0], shot[1]);

  // What the order actually contains, pair by pair. This is what covers the
  // 34 combinations with no photograph of their own — including every
  // five-pack, which can never have one.
  renderPackStrip();

  /* The total, from the first paint. The pack count is the only thing that
   * changes it, so there is no reason to make anyone choose a height and a
   * size before they are told what they will pay. */
  const priceNode = el("#pdp-price");
  if (priceNode) priceNode.innerHTML = priceLine();
  const couponNode = el("#pdp-coupon");
  if (couponNode) couponNode.textContent = couponLine();
  const saveNode = el("#pdp-save");
  if (saveNode) saveNode.textContent = saveLine();

  // Which pair is being asked for, so the row can say so and stand out.
  markActivePair();

  // Reveal / refresh the optional per-pair size controls.
  renderPairSizes();

  if (buy) {
    const can = ready();
    buy.setAttribute("aria-disabled", can ? "false" : "true");
    // Lights up the moment the last choice is made — see .btn.is-ready.
    buy.classList.toggle("is-ready", can);
    buy.innerHTML = buyLabel();
  }

  if (ready()) quoteOrder();
}

/* The sale's end time passed while the page was open (sale.js fires this).
 * Back to standard prices in place, without a reload, so nobody loses the
 * pairs they already picked. The next Wix quote is made without the coupon. */
function onSaleEnded() {
  if (!state.product) return;
  state.total = null;
  state.couponOn = false;
  document.querySelectorAll('.opt-grid-pairs input[name="pairs"]').forEach((inp) => {
    const each = inp.parentElement?.querySelector(".opt-each");
    if (!each) return;
    const v = perPair(Number(inp.value));
    if (!v) each.remove();
    else if (each.firstChild) each.firstChild.textContent = v;
  });
  updateActions();
}

/* --- the total, from Wix ---
 * The review step builds the real cart (same as Checkout does) and asks Wix
 * to price it for delivery in Australia, so the total on screen is the one
 * Wix will charge: bundle price, any welcome coupon, and shipping. */
let quoteSeq = 0;

function wixMoney(v) {
  if (!v) return null;
  return v.formattedAmount || money({ amount: v.amount });
}

async function quoteOrder() {
  const seq = ++quoteSeq;
  const buy = el("#buy");
  try {
    await prepareCart();
    const t = await state.client.currentCart.estimateCurrentCartTotals({
      shippingAddress: { country: "AU" },
    });
    if (seq !== quoteSeq) return; // a newer choice is already being priced
    const p = t.priceSummary || {};
    state.total = Number(p.total?.amount) || null;
    // Whether Wix applied a coupon at all, so automatic pack discounts are
    // never mistaken for it. Its amount is not used: see priceView().
    state.couponOn = (t.appliedDiscounts || []).some((d) => d?.coupon);
    const priceNode = el("#pdp-price");
    if (priceNode) priceNode.innerHTML = priceLine();
    const couponNode = el("#pdp-coupon");
    if (couponNode) couponNode.textContent = couponLine();
    const saveNode = el("#pdp-save");
    if (saveNode) saveNode.textContent = saveLine();
    if (buy && ready()) buy.innerHTML = buyLabel();
  } catch (err) {
    if (seq !== quoteSeq) return;
    console.warn("[blaxland] could not price the order:", err);
    // A missing price is correct behaviour. Wix decides what is charged and
    // shows it at checkout; guessing here would be inventing a number.
  }
  // Both paths: a failed quote must not cost us the event, it just means the
  // value falls back to the mirrored pack total.
  trackAddToCart();
}

/* AddToCart, fired when the order first becomes complete.
 *
 * It used to sit beside the checkout redirect. Verified against the live site
 * on 2026-12-14: from there the event reached Meta and NEVER reached Google —
 * gtag.js dispatches from the dataLayer asynchronously and the navigation
 * destroyed the page first. Called the tracker directly with dwell time and
 * the same event arrived fine, which is what pinned it on the redirect rather
 * than on the payload.
 *
 * Fired from quoteOrder() so the value is Wix's real total rather than the
 * mirrored one, and so there is a round trip's worth of dwell time before
 * anything can navigate. It is also now genuinely distinct from
 * InitiateCheckout, which fires on the press — the two used to go out in the
 * same breath, so the funnel carried no signal between them.
 *
 * Once per page load, the same rule viewContent uses. Re-firing on every
 * change would inflate the count for anyone who adjusts their order. The cost
 * is that someone who completes a one-pair order and then switches to five is
 * counted at the first basket they formed. */
let addedToCart = false;
function trackAddToCart() {
  if (addedToCart || !ready()) return;
  addedToCart = true;
  const variantIds = cartVariantIds();
  track("addToCart", {
    value: state.total ?? packTotal(state.qty),
    qty: state.qty,
    ...(variantIds.length ? { contentId: variantIds } : {}),
  });
}

function renderProduct(prod) {
  const mount = el("#shop");
  if (!mount) return;

  flow.liftOpt = prod.options.find(isLiftOption) || null;
  flow.sizeOpt = prod.options.find(isSizeOption) || null;
  flow.otherOpts = prod.options.filter((o) => o !== flow.liftOpt && o !== flow.sizeOpt);
  if (!flow.liftOpt) {
    // Without a lift option there is no first step to show.
    fallback("No Lift option on the Wix product.");
    return;
  }

  // One slot per pair, all empty: the heights are asked for one pair at a
  // time and the first row is the first thing to tap. No size overrides —
  // every pair starts out following the order-wide size.
  state.lifts = Array.from({ length: state.qty }, () => null);
  state.sizes = Array.from({ length: state.qty }, () => null);
  state.revealed = 0;

  mount.innerHTML = productPage();

  wireHeights(mount);
  wirePairSizes(mount);

  mount.querySelectorAll("input[data-option]").forEach((input) =>
    input.addEventListener("change", () => {
      if (!input.checked) return;
      const name = input.dataset.option;
      state.selection[name] = {
        name,
        optionId: input.dataset.optionId,
        choiceId: input.value,
        label: input.dataset.label,
      };
      updateActions();
    })
  );

  mount.querySelectorAll('input[name="pairs"]').forEach((input) =>
    input.addEventListener("change", () => {
      if (input.checked) setQty(Number(input.value));
    })
  );

  /* Choosing a height from the hero.
   *
   * The hero panels are links carrying the Wix label they stand for. Rather
   * than invent a second way to select, this ticks the same radio the visitor
   * would have tapped and lets the existing change handler do the rest. With
   * the page no longer a walk, that is the whole job — they arrive on the
   * product with their height already chosen and the photograph showing it.
   *
   * Exposed for the case where the hero is tapped before the storefront has
   * loaded: site.js leaves the label in sessionStorage and it is applied the
   * moment the page exists. */
  function liftInputsNow() {
    return [...mount.querySelectorAll("input[data-pair]")];
  }

  function selectLift(label) {
    /* Match on the lift the label resolves to, not the label itself. The hero
     * carries whatever the catalogue said when the page was written, and a
     * rename in Wix should not quietly stop the hero from selecting
     * anything. */
    const want = liftFor(label);
    const all = liftInputsNow();
    const matches = all.filter(
      (i) => i.dataset.label === label || (want && liftFor(i.dataset.label) === want)
    );
    if (!matches.length) return false;
    /* Fills PAIR ONE only, then lets the normal change handler reveal pair
     * two. It used to set every pair at once, which with the rows revealed one
     * at a time would silently finish the whole height step from the home
     * page — the visitor would never see the other pairs they were buying. */
    const first = matches.find((i) => i.dataset.pair === "0") || matches[0];
    if (!first.checked) {
      first.checked = true;
      first.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return true;
  }

  window.blxPickLift = function (label) {
    if (!selectLift(label)) return false;
    window.blxNav?.go("#order");
    return true;
  };

  // A height chosen from the hero wins over that default.
  try {
    const pending = sessionStorage.getItem("blx_pick_lift");
    if (pending) {
      sessionStorage.removeItem("blx_pick_lift");
      selectLift(pending);
    }
  } catch {
    /* private mode — they pick it on the page like anyone else */
  }

  el("#buy")?.addEventListener("click", onBuy);

  // Live product in, static placeholder out.
  mount.hidden = false;
  const stat = el("#static-offers");
  if (stat) stat.hidden = true;

  setQty(state.qty);
  // The page is one screen now, so ViewContent fires on arrival rather than
  // off a step transition that no longer exists.
  // packTotal, not packPrice: the value Meta optimises against should be what
  // a single pair actually costs (A$49.95), not the price before shipping.
  track("viewContent", { value: packTotal(1), qty: 1 });
}

function showLoading() {
  // Hide the static fallback BEFORE fetching, not after, so a stale message
  // never flashes over a working store.
  const mount = el("#shop");
  const stat = el("#static-offers");
  if (stat) stat.hidden = true;
  if (mount) {
    mount.hidden = false;
    mount.innerHTML = `<p class="fineprint" style="margin:0">Loading…</p>`;
  }
  // The back arrow must work even before the product arrives.
  el("#flow-back")?.addEventListener("click", () => window.blxNav?.back());
}

function fallback(message) {
  // Put the static cards back — they are the honest default state.
  const mount = el("#shop");
  const stat = el("#static-offers");
  if (mount) {
    mount.hidden = true;
    mount.innerHTML = "";
  }
  if (stat) stat.hidden = false;

  // Customers see the normal
  // page with its honest "Opening soon" buttons; the real reason goes to the
  // console, where Harry can read it and a customer never has to.
  console.warn("[blaxland] Wix storefront unavailable:", message);

  // The raw reason is a diagnostic, not customer copy. It was shown on every
  // host while there was no traffic to embarrass, on the understanding that it
  // would be restricted again "once the first real order has gone through".
  // Paid traffic now arrives BEFORE that order, so the gate moves to the host:
  // a visitor who cost money to acquire must never read "Failed to fetch"
  // under the Opening soon panel. Same preview test as checkoutUrls().
  const onPreview =
    location.hostname.endsWith("github.io") || location.hostname === "localhost";
  const note = el("#shop-fallback");
  if (note && onPreview) {
    note.hidden = false;
    note.textContent = `Store not loading: ${message}`;
  }
}

/* ---------- cart + checkout ---------- */

function matchVariant(prod, selection) {
  // V3 only. Verified against the live store: a variant's choices look like
  //   { optionChoiceIds: { optionId, choiceId } }
  // There are no names in there at all, so matching must be on IDs.
  if (!prod.variants?.length) return null;
  const want = Object.values(selection);
  return (
    prod.variants.find((v) =>
      want.every((sel) =>
        (v.choices || []).some(
          (c) =>
            c.optionChoiceIds?.optionId === sel.optionId &&
            c.optionChoiceIds?.choiceId === sel.choiceId
        )
      )
    ) || null
  );
}

function variantPrice(variant) {
  return money(variant?.price?.actualPrice || variant?.price);
}

function refreshPrice() {
  // Once every option is chosen, show that exact variant's price straight from
  // Wix. Still no arithmetic — this reads a different field, it doesn't derive
  // a number from another one.
  const node = el("#shop-price");
  if (!node || state.version !== "v3") return;
  const chosen = Object.keys(state.selection).length;
  if (chosen < state.product.options.length) {
    node.textContent = state.product.price || "";
    return;
  }
  const v = matchVariant(state.product, state.selection);
  node.textContent = (v && variantPrice(v)) || state.product.price || "";
}

/* Put exactly what's chosen on the page into the visitor's Wix cart:
 * empty it, add the variant at the chosen quantity, apply the welcome coupon
 * if they signed up. Used by both the review step's total and Checkout. */
// Cart operations run one at a time. The review step prices the order while
// the visitor may already be pressing Checkout; both empty and refill the cart,
// and interleaved they could leave two copies in it.
let cartQueue = Promise.resolve();
function inCartQueue(fn) {
  const run = cartQueue.then(fn, fn);
  cartQueue = run.catch(() => {});
  return run;
}

function prepareCart() {
  return inCartQueue(fillCart);
}

/* The Wix variant ids in this order — one per distinct lift+size combination.
 *
 * This is what the Meta catalogue is keyed on. A catalogue feed and a pixel
 * only talk to each other if content_ids matches the item id, so sending the
 * product id — one value for all fifteen variants — would mean no retargeting
 * ever resolves to the lift and size the visitor actually chose.
 *
 * 🔴 This used to resolve `state.selection`, which stopped being a complete
 * selection the moment heights moved per-pair: it held nothing but the size.
 * matchVariant() then returned whichever variant carried that size FIRST — so
 * the id reported to Meta was for a lift nobody had chosen, silently, on every
 * checkout. Resolving per pair is the same lookup the cart does, so the ids
 * sent are by construction the ids bought. */
function cartVariantIds() {
  try {
    const ids = [];
    state.lifts.forEach((lift, i) => {
      const size = sizeFor(i);
      if (!lift || !size) return;
      const v = matchVariant(state.product, {
        [lift.name]: lift,
        [size.name]: size,
      });
      const id = v?._id || v?.id;
      if (id && !ids.includes(id)) ids.push(id);
    });
    return ids;
  } catch {
    return [];
  }
}

/* GA4 line items: one per distinct lift + size (the same grouping fillCart
 * sends to Wix), with how many pairs of it, so GA4's ecommerce reports show
 * what actually sold. Meta keeps using cartVariantIds(). Returns [] until every
 * pair has a height and a size, or if any pair has no Wix variant. */
function cartGaItems() {
  try {
    const byId = new Map();
    for (let i = 0; i < state.lifts.length; i++) {
      const lift = state.lifts[i];
      const size = sizeFor(i);
      if (!lift || !size) return [];
      const v = matchVariant(state.product, {
        [lift.name]: lift,
        [size.name]: size,
      });
      const id = v?._id || v?.id;
      if (!id) return [];
      const hit = byId.get(id);
      if (hit) hit.quantity += 1;
      else
        byId.set(id, {
          item_id: String(id),
          item_variant: `${lift.label} / ${sizeLabel(size.label)}`,
          quantity: 1,
        });
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}

/* Stable reorder of cart combos so the most-ordered lift leads. A tie goes to
 * Air if Air is among the tied lifts, otherwise to whichever tied lift was
 * picked first. Counts pairs, not lines. Never throws: on anything odd it
 * returns the combos as they came, because the order only matters to the
 * email's photo and must never get in the way of checkout. */
function leadLiftFirst(combos) {
  try {
    const count = new Map();
    for (const { lift, qty } of combos) {
      count.set(lift.choiceId, (count.get(lift.choiceId) || 0) + qty);
    }
    const top = Math.max(...count.values());
    const tied = combos.map((c) => c.lift).filter((l) => count.get(l.choiceId) === top);
    const lead = tied.find((l) => liftFor(l.label) === LIFTS.air) || tied[0];
    if (!lead) return combos;
    const first = combos.filter((c) => c.lift.choiceId === lead.choiceId);
    const rest = combos.filter((c) => c.lift.choiceId !== lead.choiceId);
    return [...first, ...rest];
  } catch {
    return combos;
  }
}

async function fillCart() {
  const prod = state.product;

  /* One line item per DISTINCT lift+SIZE combination, quantity = how many
   * pairs of it.
   *
   * Grouping on the height alone was correct only while the whole order shared
   * one size. With sizes per pair, two pairs at 13mm in different sizes are two
   * different Wix variants, and collapsing them onto one line would ship two of
   * whichever size happened to be grouped first. The key is both ids.
   *
   * Wix's quantity discount counts total units of the product across variants,
   * so a cart of one 0.5" and one 1.15" still prices as a two-pack. Verified
   * against the live store: 2 mixed = $60, 3 mixed = $80, 5 mixed = $115,
   * exactly the same as the matching single-height packs. That counts units,
   * not variants, so splitting a pack across more lines — which mixed sizes
   * does — does not change the pack price either. No catalogue change was
   * needed to sell mixed boxes, and none is needed for mixed sizes. */
  const byCombo = new Map();
  state.lifts.forEach((lift, i) => {
    if (!lift) throw new Error("Pick a height for every pair.");
    const size = sizeFor(i);
    if (!size) throw new Error("Pick a size for every pair.");
    const key = `${lift.choiceId}|${size.choiceId}`;
    const hit = byCombo.get(key);
    if (hit) hit.qty += 1;
    else byCombo.set(key, { lift, size, qty: 1 });
  });

  /* Lines for the lift this order has most of go first, Air on a tie.
   *
   * The Wix order confirmation email picks its one product photo from the
   * lift on the order's first line (Wix email conditions can't count), and
   * Wix keeps the cart's line order through checkout into the order. So the
   * line order here is what makes the email show the lift they bought most.
   * Verified 2026-12-15: a cart added as 29, 13, 20 reached checkout as
   * 29, 13, 20. Line order changes nothing else: price, discount and
   * shipping are counted across the whole cart. */
  const combos = leadLiftFirst([...byCombo.values()]);

  const lineItems = [];
  for (const { lift, size, qty } of combos) {
    let options;
    if (state.version === "v1") {
      options = { options: { [lift.name]: lift.label, [size.name]: size.label } };
    } else {
      // V3 takes the resolved variant. Same `_id` / `id` caveat as above.
      const variant = matchVariant(prod, { [lift.name]: lift, [size.name]: size });
      const variantId = variant?._id || variant?.id;
      if (!variantId) {
        throw new Error(
          `No Wix variant for ${lift.label} in size ${sizeLabel(size.label)}.`
        );
      }
      if (variant.inventoryStatus && variant.inventoryStatus.inStock === false) {
        throw new Error(
          `${lift.label} in size ${sizeLabel(size.label)} is out of stock in Wix.`
        );
      }
      options = { variantId };
    }
    lineItems.push({
      catalogReference: { appId: CFG.storesAppId, catalogItemId: prod.id, options },
      quantity: qty,
    });
  }

  // Start from an empty cart every time. Wix keeps a visitor's cart between
  // visits, so without this, coming back and pressing Checkout again would
  // stack a second lot on top of the first and drag old picks into checkout.
  // What they chose on this page is what they buy.
  try {
    await state.client.currentCart.deleteCurrentCart();
  } catch {
    /* no cart yet — expected on a first visit */
  }

  await state.client.currentCart.addToCurrentCart({ lineItems });

  // Signed up for the welcome discount? Put the coupon on. If Wix refuses
  // it (coupon missing, already used by this customer), carry on without
  // it — a full-price checkout beats a failed one, and the code can still
  // be typed at checkout.
  // During the New Year sale, the sale coupon goes on for everyone instead.
  const disc = activeDiscount();
  if (disc) {
    try {
      await state.client.currentCart.updateCurrentCart({
        couponCode: disc.coupon,
      });
    } catch (err) {
      console.warn(`[blaxland] ${disc.kind} coupon not applied:`, err?.details?.applicationError?.code || err);
    }
  }
}

async function onBuy(e) {
  e.preventDefault();
  const btn = el("#buy");
  const msg = el("#shop-msg");
  const prod = state.product;

  /* 🔴 This guard used to require state.selection[name] for EVERY product
   * option, including Lift. When heights became per-pair they moved out of
   * state.selection and into state.lifts, so state.selection["Lift"] was
   * never set again — every click bailed out with "Choose your lift first"
   * and Wix was never called. Checkout was dead for every order.
   *
   * ready() is the one definition of a complete order: a size, and a height
   * on every pair. The same function decides whether the button is live, so
   * the button and the handler can no longer disagree. */
  if (!ready()) {
    const blank = state.lifts.findIndex((l) => !l);
    const sizeless = state.lifts.findIndex((_, i) => !sizeFor(i));
    msg.textContent =
      blank !== -1
        ? `Choose a height for pair ${blank + 1} first.`
        : sizeless !== -1
          ? `Choose a size for pair ${sizeless + 1} first.`
          : "Choose your size first.";
    return;
  }
  msg.textContent = "";

  btn.setAttribute("aria-disabled", "true");
  const original = btn.innerHTML;
  btn.textContent = "Working…";

  /* InitiateCheckout fires HERE — on the press, before Wix is called — rather
   * than down beside the redirect, which buys Meta's beacon the widest margin
   * and is the correct reading of the event: the visitor did begin checkout,
   * even on the rare occasions the Wix call then fails.
   *
   * ⚠️ GA4 does NOT receive this event, and cannot be made to from this page.
   * Measured 2026-12-14 against the live store, intercepting at the network
   * layer so an unload beacon could not be missed:
   *   - fired beside `window.location = url` → never left the browser
   *   - event_callback fires in ~9ms, but only means "queued", not "sent"
   *   - transport_type: 'beacon' → no change
   *   - navigate after 1.2s / 2s / 3.5s → nothing sent; after 6s → sent
   * GA4 batches events and flushes on its own schedule, somewhere between
   * 3.5 and 6 seconds. No delay short enough to put in front of a buy button
   * closes that gap, so none is attempted.
   *
   * Do NOT "fix" this by firing the event when the order is merely complete.
   * That would report a checkout start for everyone who finished choosing and
   * never pressed the button, which overstates the step — and a wrong number
   * is worse here than a missing one. The only place the event could honestly
   * come from is Wix's own GA4 tag on the checkout page it owns, which brings
   * a double-counted `purchase` with it; the trade-off is written up in README
   * and is deliberately not taken. Meta has the full funnel either way, so ad
   * optimisation is unaffected. */
  const variantIds = cartVariantIds();
  const order = {
    /* Wix's own total when it has priced the order, else the mirrored total.
     *
     * packTotal, not packPrice: on the fallback path a single pair used to be
     * reported to the ad platform as A$40 when the customer is charged
     * A$49.95, so conversions were valued below what they earned.
     *
     * Spread the variant ids in only when there are some. Setting the key to
     * undefined would override the helper's product-id fallback and send no
     * content_ids at all, which is worse than sending the coarse one. */
    value: state.total ?? packTotal(state.qty),
    qty: state.qty,
    ...(variantIds.length ? { contentId: variantIds } : {}),
  };
  track("initiateCheckout", order);

  try {
    // Pre-fill the email they gave the popup, so checkout opens one field
    // shorter. Only ever the address typed on this browser.
    const email = readWelcome()?.email;
    const { checkoutId } = await inCartQueue(async () => {
      await fillCart();
      return state.client.currentCart.createCheckoutFromCurrentCart({
        channelType: state.ChannelType?.WEB || "WEB",
        ...(email ? { email } : {}),
      });
    });

    const urls = checkoutUrls();
    const redirect = await state.client.redirects.createRedirectSession({
      ecomCheckout: { checkoutId },
      callbacks: {
        // After a completed order.
        thankYouPageUrl: urls.thankYou,
        // If they abandon or the flow is interrupted.
        postFlowUrl: urls.postFlow,
      },
    });

    const url = redirect?.redirectSession?.fullUrl;
    if (!url) throw new Error("Wix did not return a checkout URL.");

    /* Both ad events have already fired: AddToCart from quoteOrder() when the
     * order was completed, InitiateCheckout at the top of this function.
     * Nothing is delayed here — see the note above on why no delay short
     * enough to be acceptable would help. */

    // Leave the thank-you page a note of what was bought, in case Wix doesn't
    // return the order there. Same browser only, ignored after 2 hours.
    try {
      localStorage.setItem(
        "blaxland_last_checkout",
        JSON.stringify({
          at: Date.now(),
          total: state.total ?? null,
          pairs: state.lifts.map((l, i) => {
            const lift = l ? liftFor(l.label) : null;
            return {
              lift: lift ? `${lift.name} ${lift.inch} (${lift.cm})` : l?.label || "",
              size: sizeLabel(sizeFor(i)?.label) + " AU",
            };
          }),
        })
      );
    } catch { /* private mode: the page falls back to the receipt line */ }

    // Pass the URL through untouched — its query string carries state Wix
    // needs to render the hosted page, and the docs are explicit that it must
    // not be stripped, reordered or rewritten.
    window.location = url;
  } catch (err) {
    btn.removeAttribute("aria-disabled");
    btn.innerHTML = original;

    // Show the ACTUAL reason, not a generic apology. Every failure used to
    // render the same sentence, which made the error useless for diagnosis —
    // it could equally have been a stale token, an unavailable variant or a
    // rejected redirect, and there was no way to tell them apart.
    const detail =
      err?.details?.applicationError?.description ||
      err?.message ||
      String(err);

    msg.innerHTML =
      '<strong>Checkout failed.</strong> ' +
      text(detail) +
      '<br>Please try again, or email ' +
      '<a href="mailto:support@blaxland.co">support@blaxland.co</a>.';

    // Full object to the console for anything the message doesn't capture.
    console.error("[blaxland] checkout failed:", err);
    console.error("[blaxland] order-wide selection:", JSON.stringify(state.selection));
    // Per-pair, because that is where a failing combination actually lives:
    // the order-wide selection no longer describes what was in the cart.
    console.error(
      "[blaxland] pairs:",
      JSON.stringify(
        state.lifts.map((l, i) => ({
          pair: i + 1,
          lift: l?.label ?? null,
          size: sizeFor(i)?.label ?? null,
        }))
      )
    );
    console.error("[blaxland] catalog version:", state.version);
    if (err?.response) console.error("[blaxland] response:", err.response);
  }
}

/* ---------- boot ---------- */

(async function init() {
  // Before anything else, so a signup that happens while the store is still
  // loading is not missed.
  captureWelcomeFromUrl();
  listenForSignup();
  window.addEventListener("blx:sale-ended", onSaleEnded);

  if (!el("#shop")) return;

  // Nothing configured yet: leave the page exactly as authored, say so in the
  // console, and don't hide anything.
  if (!CFG.clientId || CFG.clientId === "PASTE_CLIENT_ID") {
    fallback("No Wix client ID set in assets/js/wix-config.js.");
    return;
  }

  showLoading();
  try {
    state.client = await makeClient();
    const { version, product } = await fetchProduct(state.client);
    state.version = version;
    state.product = normalise(version, product);
    if (!state.product.id) throw new Error("Product came back without an ID.");
    renderProduct(state.product);
    console.info(`[blaxland] Wix Stores Catalog ${version.toUpperCase()}`);
  } catch (err) {
    fallback(err.message || String(err));
  }
})();

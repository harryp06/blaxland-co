/* BLAXLAND AIR product page, rebuilt (product/index.html).
 *
 * A fresh page and flow, built to be tested against the current one. The UI
 * here is new. The Wix layer underneath is the SAME as shop.js, function for
 * function, so the cart, the checkout handoff and the ad events behave
 * exactly as they do on the live order screen:
 *   makeClient / fetchProduct / normalise / matchVariant  (catalogue)
 *   fillCart / leadLiftFirst / estimateCurrentCartTotals  (cart + price)
 *   createCheckoutFromCurrentCart + createRedirectSession (handoff to Wix)
 *   blxTrack.viewContent / addToCart / initiateCheckout   (same payloads)
 * If one of those changes in shop.js, change it here in the same sitting.
 *
 * What is different from the live screen, on purpose:
 *   - One lift applies to every pair (Air to start), with "Mix lifts" for
 *     anyone who wants different ones. Pair 2 never has to be picked again.
 *   - One size applies to every pair, with "Different size for a pair?".
 *   - The Checkout button always says what is missing, never just greys out.
 *   - "Inside your order" updates as the pack, lift and size change.
 *   - No Omnisend popup on this page (it covered the order screen). A
 *     ?code=BLX15LND link still puts the welcome coupon on.
 *   - Step events go to GA4 only (pdp_step), so Meta sees exactly what it saw
 *     before. They show where visitors stop.
 *
 * window.BLX_MOCK, when set, replaces Wix with a local stand-in. Only the
 * claude.ai preview sets it; the real page never does.
 */

const CFG = window.WIX_CONFIG || {};
const MOCK = window.BLX_MOCK || null;
const TOKENS_KEY = "blaxland_wix_tokens";
const PACKS = [1, 2, 3, 5];
const BUNDLES = CFG.bundles || null;

const state = {
  client: null,
  version: null,
  product: null,
  ChannelType: null,
  liftOpt: null,
  sizeOpt: null,
  qty: 2,
  lift: null, // the lift for every pair, unless mixing
  mixLifts: false,
  lifts: [], // per pair, used only while mixing
  size: null, // the size for every pair
  mixSizes: false,
  sizes: [], // per pair overrides, null = follow `size`
  total: null, // Wix's own total once priced
  couponOn: false,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function text(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

/* ---------- tracking (same calls as shop.js) ---------- */

function track(name, extra) {
  const t = window.blxTrack;
  if (!t || typeof t[name] !== "function") return;
  try {
    t[name]({
      currency: CFG.currency || "AUD",
      contentId: state.product?.id || CFG.productId,
      contentName: state.product?.name || "BLAXLAND AIR",
      gaItems: cartGaItems(),
      ...extra,
    });
  } catch (err) {
    console.warn("[blaxland] tracking:", err);
  }
}

/* GA4-only step events, once each per page load. Not sent to Meta, so ad
 * optimisation is untouched. Register `step` as an event-scoped custom
 * dimension in GA4 to report on it. */
const stepsSent = new Set();
function step(name) {
  if (stepsSent.has(name)) return;
  stepsSent.add(name);
  try {
    if (typeof window.gtag === "function") {
      window.gtag("event", "pdp_step", { step: name, page_variant: document.body.dataset.variant || "rebuild-1" });
    }
  } catch { /* never let tracking break the page */ }
}

/* ---------- welcome coupon (same storage as shop.js) ---------- */

const WELCOME = CFG.welcome || null;
const WELCOME_KEY = "blaxland_welcome";

function readWelcome() {
  try { return JSON.parse(localStorage.getItem(WELCOME_KEY) || "null"); } catch { return null; }
}
function saveWelcome(data) {
  try {
    const prev = readWelcome() || {};
    localStorage.setItem(WELCOME_KEY, JSON.stringify({ ...prev, ...data, at: Date.now() }));
  } catch { /* private mode */ }
}
const welcomeActive = () => Boolean(WELCOME?.coupon && readWelcome()?.code);

/* New Year sale (assets/js/sale.js), same rules as shop.js: while it runs its
 * coupon goes on every cart and outranks the welcome code (Wix takes one
 * coupon per cart, both are 15%). When it ends the page goes back to standard
 * prices by itself. */
const SALE = window.BLX_SALE || null;
const saleActive = () => Boolean(SALE?.coupon && SALE.active?.());
function activeDiscount() {
  if (saleActive()) return { kind: "sale", coupon: SALE.coupon, percent: Number(SALE.percent) || 0 };
  if (welcomeActive()) return { kind: "welcome", coupon: WELCOME.coupon, percent: Number(WELCOME.percent) || 0 };
  return null;
}
/* A pack price less the active discount, to the cent (shop.js's sum). The
 * page's estimate only; Wix's quote replaces the total once a cart exists. */
function discounted(price) {
  const d = activeDiscount();
  if (price == null || !d || !(d.percent > 0)) return price;
  return Math.round((price - Math.round(price * d.percent) / 100) * 100) / 100;
}

function captureWelcomeFromUrl() {
  if (!WELCOME?.coupon) return;
  const code = new URLSearchParams(location.search).get("code");
  if (code && code.toLowerCase() === "off") {
    try { localStorage.removeItem(WELCOME_KEY); } catch { /* nothing */ }
    return;
  }
  if (code && code.toUpperCase() === WELCOME.coupon.toUpperCase()) saveWelcome({ code: true });
}

/* ---------- lifts and sizes (measured figures, as in shop.js) ---------- */

const LIFTS = {
  boost: { key: "boost", mm: 13, inch: '0.5"', cm: "1.3 cm", name: "Boost",
           fit: "Any shoe, down to low canvas sneakers" },
  air: { key: "air", mm: 20, inch: '0.78"', cm: "2.0 cm", name: "Air",
         fit: "Boots, dress shoes and most sneakers" },
  max: { key: "max", mm: 29.2, inch: '1.15"', cm: "2.9 cm", name: "Max",
         fit: "Boots and high-tops that hold your ankle" },
};
const LIFT_BY_LABEL = { 13: LIFTS.boost, 20: LIFTS.air, 29: LIFTS.max, 15: LIFTS.boost,
  25: LIFTS.air, 35: LIFTS.max, 29.2: LIFTS.max };

function liftFor(label) {
  const m = String(label || "").match(/(\d+(?:\.\d+)?)\s*mm/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (LIFT_BY_LABEL[n]) return LIFT_BY_LABEL[n];
  let best = null, gap = Infinity;
  for (const l of Object.values(LIFTS)) {
    const d = Math.abs(l.mm - n);
    if (d < gap) { gap = d; best = l; }
  }
  return gap <= 1.5 ? best : null;
}

const EU_TO_AU = { "35-36": "2.5–3.5", "37-38": "4–5.5", "39-40": "6–6.5", "41-42": "7–8.5", "43-44": "9–10" };
const AU_DISPLAY = { "7-8": "7.5–8", "8-10": "8.5–10" };
const AU_RANGE = /^\d+(?:\.\d+)?-\d+(?:\.\d+)?$/;

function sizeLabel(label) {
  const raw = String(label || "").trim();
  if (/\bau\b/i.test(raw)) {
    const bare = raw.replace(/\bau\b\s*/i, "").replace(/[–—]/g, "-").replace(/\s+/g, "");
    return AU_DISPLAY[bare] || bare.replace(/-/g, "–");
  }
  const key = raw.replace(/^eu\s*/i, "").replace(/[–—]/g, "-").replace(/\s+/g, "");
  if (EU_TO_AU[key]) return EU_TO_AU[key];
  if (AU_DISPLAY[key]) return AU_DISPLAY[key];
  if (AU_RANGE.test(key)) return key.replace(/-/g, "–");
  return `EU ${raw.replace(/-/g, "–")}`;
}

const isLiftOption = (o) => /lift|height/i.test(o.name);
const isSizeOption = (o) => /size/i.test(o.name);

/* ---------- money (mirrors wix-config bundles; Wix's quote replaces it) ---------- */

function aud(n, whole) {
  if (n == null || !CFG.currency) return "";
  const v = Number(n);
  const opts = { style: "currency", currency: CFG.currency };
  if (whole && Number.isInteger(v)) opts.maximumFractionDigits = 0;
  try { return new Intl.NumberFormat("en-AU", opts).format(v); } catch { return ""; }
}
const packPrice = (n) => BUNDLES?.packs?.[n] ?? null;
const shipFor = (n) => (n === 1 ? BUNDLES?.single?.shipping ?? 0 : 0);
const packTotal = (n) => (packPrice(n) == null ? null : packPrice(n) + shipFor(n));
const saleTotal = (n) => (packPrice(n) == null ? null : Math.round((discounted(packPrice(n)) + shipFor(n)) * 100) / 100);
const singlePrice = () => packPrice(1);

function money(v) {
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (typeof v !== "object") return null;
  const pre = v.formattedAmount || v.formattedPrice || v.formatted?.price || v.formatted?.amount;
  if (pre) return pre;
  const amount = v.amount ?? v.price ?? v.value;
  const currency = v.currency || v.currencyCode || CFG.currency;
  if (amount == null || !currency) return null;
  try { return new Intl.NumberFormat("en-AU", { style: "currency", currency }).format(Number(amount)); } catch { return null; }
}

function imageUrl(src) {
  if (!src) return null;
  const raw = typeof src === "string" ? src : src.url || src.src || src.image;
  if (!raw) return null;
  if (typeof raw === "object") return imageUrl(raw);
  if (raw.startsWith("http")) return raw;
  const m = raw.match(/^wix:image:\/\/v1\/([^/#]+)/);
  return m ? `https://static.wixstatic.com/media/${m[1]}` : null;
}

/* ---------- Wix SDK (same as shop.js) ---------- */

async function makeClient() {
  if (MOCK) return MOCK.client();
  if (!CFG.clientId || CFG.clientId === "PASTE_CLIENT_ID") {
    throw new Error("No Wix client ID set in assets/js/wix-config.js.");
  }
  const [core, stores, ecom, redirectsMod] = await Promise.all([
    import(/* @vite-ignore */ CFG.sdk.core),
    import(/* @vite-ignore */ CFG.sdk.stores),
    import(/* @vite-ignore */ CFG.sdk.ecom),
    import(/* @vite-ignore */ CFG.sdk.redirects),
  ]);

  let tokens = null;
  try {
    const saved = JSON.parse(localStorage.getItem(TOKENS_KEY) || "null");
    if (saved && saved.savedAt && Date.now() - saved.savedAt < 3 * 60 * 60 * 1000) tokens = saved.tokens;
    else if (saved) localStorage.removeItem(TOKENS_KEY);
  } catch { tokens = null; }

  const modules = { currentCart: ecom.currentCart, redirects: redirectsMod.redirects };
  if (stores.productsV3) modules.productsV3 = stores.productsV3;
  if (stores.products) modules.products = stores.products;

  const client = core.createClient({
    modules,
    auth: core.OAuthStrategy({ clientId: CFG.clientId, tokens }),
  });
  if (!tokens?.accessToken?.value) {
    const fresh = await client.auth.generateVisitorTokens();
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ tokens: fresh, savedAt: Date.now() }));
  }
  state.ChannelType = ecom.currentCart?.ChannelType;
  return client;
}

async function fetchProduct(client) {
  const errors = [];
  if (client.productsV3?.getProduct) {
    try {
      const r = await client.productsV3.getProduct(CFG.productId);
      const p = r?.product || r;
      if (p && (p._id || p.id)) return { version: "v3", product: p };
    } catch (e) { errors.push(`V3: ${e.message || e}`); }
  }
  if (client.products?.getProduct) {
    try {
      const r = await client.products.getProduct(CFG.productId);
      const p = r?.product || r;
      if (p && p._id) return { version: "v1", product: p };
    } catch (e) { errors.push(`V1: ${e.message || e}`); }
  }
  throw new Error(`Could not load the product. ${errors.join(" | ")}`);
}

function normalise(version, p) {
  const out = { id: p._id || p.id, name: p.name || "", price: null, images: [], options: [] };
  if (version === "v1") {
    out.price = money(p.priceData?.formatted?.price ? p.priceData.formatted : p.priceData) || money(p.price);
    out.options = (p.productOptions || []).map((o) => ({
      name: o.name,
      choices: (o.choices || []).map((c) => ({ label: c.description || c.value, value: c.value })),
    }));
  } else {
    const pr = p.actualPriceRange?.minValue || p.priceRange?.minValue || p.actualPrice || p.price;
    out.price = money(pr);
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
  out.options = out.options.filter((o) => o.name && o.choices.length);
  return out;
}

function matchVariant(prod, selection) {
  if (!prod.variants?.length) return null;
  const want = Object.values(selection);
  return prod.variants.find((v) =>
    want.every((sel) => (v.choices || []).some((c) =>
      c.optionChoiceIds?.optionId === sel.optionId && c.optionChoiceIds?.choiceId === sel.choiceId))
  ) || null;
}

/* A choice in the shape the cart code expects. */
function choiceOf(opt, c) {
  return { name: opt.name, optionId: opt.id, choiceId: c.value, label: c.label };
}

/* ---------- the order, per pair ---------- */

const liftAt = (i) => (state.mixLifts ? state.lifts[i] : state.lift) || null;
const sizeAt = (i) => (state.mixSizes && state.sizes[i]) || state.size || null;
const pairs = () => Array.from({ length: state.qty }, (_, i) => i);
const ready = () => pairs().every((i) => liftAt(i) && sizeAt(i));

/* The next step, worded as an invitation, never a demand. The Checkout
 * button carries it ("Next: your size") and stays live: pressing it simply
 * takes them to that step. Harry, 25 Dec: nothing on this page should feel
 * forced; the buyer should feel they are choosing freely. */
function nextStep() {
  const noLift = pairs().find((i) => !liftAt(i));
  if (noLift !== undefined) {
    return state.mixLifts
      ? { label: `Next: lift for pair ${noLift + 1}`, note: `Whenever you're ready, choose a lift for pair ${noLift + 1} above.`, target: "#step-lift" }
      : { label: "Next: your lift", note: "Whenever you're ready, choose the lift that suits your shoes above.", target: "#step-lift" };
  }
  const noSize = pairs().find((i) => !sizeAt(i));
  if (noSize !== undefined) {
    return state.mixSizes && state.size
      ? { label: `Next: size for pair ${noSize + 1}`, note: `Add a size for pair ${noSize + 1} above and you're set.`, target: "#step-size" }
      : { label: "Next: your size", note: "Add your size above and you're all set.", target: "#step-size" };
  }
  return null;
}

function cartVariantIds() {
  try {
    const ids = [];
    pairs().forEach((i) => {
      const lift = liftAt(i), size = sizeAt(i);
      if (!lift || !size) return;
      const v = matchVariant(state.product, { [lift.name]: lift, [size.name]: size });
      const id = v?._id || v?.id;
      if (id && !ids.includes(id)) ids.push(id);
    });
    return ids;
  } catch { return []; }
}

function cartGaItems() {
  try {
    if (!state.product) return [];
    const byId = new Map();
    for (const i of pairs()) {
      const lift = liftAt(i), size = sizeAt(i);
      if (!lift || !size) return [];
      const v = matchVariant(state.product, { [lift.name]: lift, [size.name]: size });
      const id = v?._id || v?.id;
      if (!id) return [];
      const hit = byId.get(id);
      if (hit) hit.quantity += 1;
      else byId.set(id, { item_id: String(id), item_variant: `${lift.label} / ${sizeLabel(size.label)}`, quantity: 1 });
    }
    return [...byId.values()];
  } catch { return []; }
}

function leadLiftFirst(combos) {
  try {
    const count = new Map();
    for (const { lift, qty } of combos) count.set(lift.choiceId, (count.get(lift.choiceId) || 0) + qty);
    const top = Math.max(...count.values());
    const tied = combos.map((c) => c.lift).filter((l) => count.get(l.choiceId) === top);
    const lead = tied.find((l) => liftFor(l.label) === LIFTS.air) || tied[0];
    if (!lead) return combos;
    return [...combos.filter((c) => c.lift.choiceId === lead.choiceId),
            ...combos.filter((c) => c.lift.choiceId !== lead.choiceId)];
  } catch { return combos; }
}

/* ---------- cart (same as shop.js fillCart) ---------- */

let cartQueue = Promise.resolve();
function inCartQueue(fn) {
  const run = cartQueue.then(fn, fn);
  cartQueue = run.catch(() => {});
  return run;
}

async function fillCart() {
  const prod = state.product;
  const byCombo = new Map();
  pairs().forEach((i) => {
    const lift = liftAt(i);
    if (!lift) throw new Error("Choose a lift for every pair.");
    const size = sizeAt(i);
    if (!size) throw new Error("Choose a size for every pair.");
    const key = `${lift.choiceId}|${size.choiceId}`;
    const hit = byCombo.get(key);
    if (hit) hit.qty += 1;
    else byCombo.set(key, { lift, size, qty: 1 });
  });
  const combos = leadLiftFirst([...byCombo.values()]);

  const lineItems = [];
  for (const { lift, size, qty } of combos) {
    let options;
    if (state.version === "v1") {
      options = { options: { [lift.name]: lift.label, [size.name]: size.label } };
    } else {
      const variant = matchVariant(prod, { [lift.name]: lift, [size.name]: size });
      const variantId = variant?._id || variant?.id;
      if (!variantId) throw new Error(`No Wix variant for ${lift.label} in size ${sizeLabel(size.label)}.`);
      if (variant.inventoryStatus && variant.inventoryStatus.inStock === false) {
        throw new Error(`${lift.label} in size ${sizeLabel(size.label)} is out of stock in Wix.`);
      }
      options = { variantId };
    }
    lineItems.push({ catalogReference: { appId: CFG.storesAppId, catalogItemId: prod.id, options }, quantity: qty });
  }

  try { await state.client.currentCart.deleteCurrentCart(); } catch { /* no cart yet */ }
  await state.client.currentCart.addToCurrentCart({ lineItems });

  const disc = activeDiscount();
  if (disc) {
    try {
      await state.client.currentCart.updateCurrentCart({ couponCode: disc.coupon });
    } catch (err) {
      console.warn("[blaxland] welcome coupon not applied:", err?.details?.applicationError?.code || err);
    }
  }
}

/* ---------- price from Wix ---------- */

let quoteSeq = 0;
let quoteTimer = null;
function scheduleQuote() {
  clearTimeout(quoteTimer);
  state.total = null;
  state.couponOn = false;
  if (!ready()) return;
  quoteTimer = setTimeout(quoteOrder, 250);
}

async function quoteOrder() {
  const seq = ++quoteSeq;
  try {
    await inCartQueue(fillCart);
    const t = await state.client.currentCart.estimateCurrentCartTotals({ shippingAddress: { country: "AU" } });
    if (seq !== quoteSeq) return;
    const p = t.priceSummary || {};
    state.total = Number(p.total?.amount) || null;
    state.couponOn = (t.appliedDiscounts || []).some((d) => d?.coupon);
    renderSummary();
  } catch (err) {
    if (seq !== quoteSeq) return;
    console.warn("[blaxland] could not price the order:", err);
  }
  if (ready()) step("order_ready");
}

/* ---------- add to cart (Harry, 30 Dec 2026) ----------
 * A real Add to cart press, so Meta's AddToCart and GA4's add_to_cart fire
 * when a shopper chooses to buy, not when the last choice happens to be
 * made. The press puts the order in the Wix cart and opens the cart sheet;
 * Checkout is its own press after that (InitiateCheckout). Changing any
 * choice after adding takes the order back to Add to cart. */

function orderKey() {
  return JSON.stringify([state.qty, pairs().map((i) => [liftAt(i)?.choiceId || liftAt(i)?.label || "", sizeAt(i)?.choiceId || ""])]);
}
const inCart = () => state.cartKey != null && state.cartKey === orderKey();

async function addToCart() {
  const variantIds = cartVariantIds();
  track("addToCart", {
    value: state.total ?? saleTotal(state.qty) ?? packTotal(state.qty),
    qty: state.qty,
    ...(variantIds.length ? { contentId: variantIds } : {}),
  });
  step("add_to_cart_pressed");
  state.cartKey = orderKey();
  try {
    await inCartQueue(fillCart);
  } catch (err) {
    console.warn("[blaxland] could not fill the cart:", err);
  }
  renderSummary();
  openCart();
}

function openCart() {
  const sheet = $("#cart-sheet");
  if (!sheet) return;
  const total = state.total ?? saleTotal(state.qty);
  const full = packPrice(state.qty);
  const save = full != null ? Math.round((full - discounted(full)) * 100) / 100 : 0;
  $("#cart-lines").innerHTML = orderLines().map((g) =>
    `<li><span class="qty">${g.n}×</span><span>${text(g.name)}</span><span class="sz">${text(g.size)}</span></li>`).join("");
  $("#cart-ship").textContent = shipFor(state.qty) ? aud(shipFor(state.qty)) : "Free";
  const saveRow = $("#cart-save-row");
  saveRow.hidden = !(save > 0.004);
  if (!saveRow.hidden) $("#cart-save").textContent = `−${aud(save)}`;
  $("#cart-total").textContent = aud(total);
  $("#cart-checkout .buy-label").textContent = `Checkout · ${aud(total)}`;
  sheet.hidden = false;
  document.documentElement.classList.add("cart-open");
  requestAnimationFrame(() => sheet.classList.add("show"));
  $("#cart-checkout").focus({ preventScroll: true });
}

function closeCart() {
  const sheet = $("#cart-sheet");
  if (!sheet || sheet.hidden) return;
  sheet.classList.remove("show");
  document.documentElement.classList.remove("cart-open");
  setTimeout(() => { sheet.hidden = true; }, 220);
}

/* ---------- rendering ---------- */

function liftOf(choice) {
  return liftFor(choice?.label);
}

function renderPacks() {
  const box = $("#packs");
  if (!box) return;
  const one = singlePrice();
  box.innerHTML = PACKS.filter((n) => packPrice(n) != null).map((n) => {
    const full = packPrice(n);
    const price = discounted(full);
    const onSale = saleActive() && price < full;
    const per = price / n;
    const save = one != null ? one * n - price : 0;
    const TRUCK = '<svg class="truck" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 6.5h11v9H2zM13 9.5h4.2l3.3 3.3v2.7H13z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="6.5" cy="16.8" r="1.9" fill="currentColor"/><circle cx="17" cy="16.8" r="1.9" fill="currentColor"/></svg>';
    const ship = n === 1 ? `+ ${aud(shipFor(1))} shipping` : `<b class="free">${TRUCK}Free shipping</b>`;
    const tag = n === 2 ? '<span class="tag">Recommended</span>' : "";
    return `<label class="pack${n === state.qty ? " on" : ""}">
      <input type="radio" name="pairs" value="${n}"${n === state.qty ? " checked" : ""}>
      ${tag}
      <span class="pack-n">${n} ${n === 1 ? "pair" : "pairs"}</span>
      <span class="pack-price">${onSale ? `<s class="was"><span class="sr">was </span>${aud(full, true)}</s> ` : ""}${aud(price, true)}</span>
      <span class="pack-per">${n === 1 ? "Single pair" : `${aud(per)} a pair`}</span>
      <span class="pack-ship">${ship}${save > 0 ? ` · save ${aud(save, true)}` : ""}</span>
    </label>`;
  }).join("");
  $$('input[name="pairs"]', box).forEach((inp) => inp.addEventListener("change", () => {
    if (!inp.checked) return;
    setQty(Number(inp.value));
    step("pairs_changed");
  }));
}

function liftCard(c, group, selected, compact) {
  const l = liftOf(c);
  const title = l ? l.name : c.label;
  const on = selected?.choiceId === c.value;
  if (compact) {
    return `<label class="seg${on ? " on" : ""}"><input type="radio" name="${group}" value="${text(c.value)}"${on ? " checked" : ""}>
      <b>${text(title)}</b><span>${l ? text(l.inch) : ""}</span></label>`;
  }
  return `<label class="lift${on ? " on" : ""}">
    <input type="radio" name="${group}" value="${text(c.value)}"${on ? " checked" : ""}>
    ${l === LIFTS.air ? '<span class="tag">Fits most shoes</span>' : ""}
    <span class="lift-bar" style="--h:${l ? l.mm / 29.2 : 0.5}"></span>
    <span class="lift-name">${text(title)}</span>
    <span class="lift-size">${l ? `${text(l.inch)} <small>${text(l.cm)}</small>` : ""}</span>
    <span class="lift-fit">${l ? text(l.fit) : ""}</span>
  </label>`;
}

function renderLifts() {
  const opt = state.liftOpt;
  const box = $("#lifts");
  if (!opt || !box) return;
  box.innerHTML = opt.choices.map((c) => liftCard(c, "lift", state.lift)).join("");
  $$('input[name="lift"]', box).forEach((inp) => inp.addEventListener("change", () => {
    if (!inp.checked) return;
    state.lift = choiceOf(opt, opt.choices.find((c) => c.value === inp.value));
    // The main cards set every pair, also while mixing (the rows then show it).
    state.lifts = pairs().map(() => state.lift);
    step("lift_chosen");
    refresh();
  }));

  const mix = $("#mix-lifts");
  mix.hidden = state.qty < 2;
  $("#mix-lifts-btn").setAttribute("aria-expanded", String(state.mixLifts));
  $("#mix-lifts-btn").textContent = state.mixLifts ? "Use one lift for every pair" : "Mix lifts across pairs";
  const rows = $("#lift-rows");
  rows.hidden = !state.mixLifts || state.qty < 2;
  if (!rows.hidden) {
    rows.innerHTML = pairs().map((i) => `<div class="pair-row"><span>Pair ${i + 1}</span>
      <div class="segs">${opt.choices.map((c) => liftCard(c, `lift-${i}`, state.lifts[i], true)).join("")}</div></div>`).join("");
    pairs().forEach((i) => $$(`input[name="lift-${i}"]`, rows).forEach((inp) => inp.addEventListener("change", () => {
      if (!inp.checked) return;
      state.lifts[i] = choiceOf(opt, opt.choices.find((c) => c.value === inp.value));
      refresh();
    })));
  }
}

function renderSizes() {
  const opt = state.sizeOpt;
  const box = $("#sizes");
  if (!opt || !box) return;
  box.innerHTML = opt.choices.map((c) => {
    const on = state.size?.choiceId === c.value;
    return `<label class="size${on ? " on" : ""}"><input type="radio" name="size" value="${text(c.value)}"${on ? " checked" : ""}>${text(sizeLabel(c.label))}</label>`;
  }).join("");
  $$('input[name="size"]', box).forEach((inp) => inp.addEventListener("change", () => {
    if (!inp.checked) return;
    state.size = choiceOf(opt, opt.choices.find((c) => c.value === inp.value));
    step("size_chosen");
    refresh();
  }));

  const mix = $("#mix-sizes");
  mix.hidden = state.qty < 2 || !state.size;
  $("#mix-sizes-btn").setAttribute("aria-expanded", String(state.mixSizes));
  $("#mix-sizes-btn").textContent = state.mixSizes ? "Use one size for every pair" : "Different size for a pair?";
  const rows = $("#size-rows");
  rows.hidden = !state.mixSizes || state.qty < 2 || !state.size;
  if (!rows.hidden) {
    rows.innerHTML = pairs().map((i) => `<div class="pair-row"><span>Pair ${i + 1}</span>
      <select id="size-${i}" aria-label="Size for pair ${i + 1}">${opt.choices.map((c) =>
        `<option value="${text(c.value)}"${sizeAt(i)?.choiceId === c.value ? " selected" : ""}>AU ${text(sizeLabel(c.label))}</option>`).join("")}</select></div>`).join("");
    pairs().forEach((i) => $(`#size-${i}`).addEventListener("change", (e) => {
      const c = opt.choices.find((x) => x.value === e.target.value);
      state.sizes[i] = choiceOf(opt, c);
      refresh();
    }));
  }
}

function orderLines() {
  // Group identical pairs: "2 × Air 0.78" · AU 8.5–10"
  const groups = new Map();
  pairs().forEach((i) => {
    const l = liftAt(i), s = sizeAt(i);
    const lift = l ? liftOf(l) : null;
    const name = lift ? `${lift.name} ${lift.inch}` : l ? l.label : "Lift to come";
    const size = s ? `AU ${sizeLabel(s.label)}` : "size to come";
    const key = `${name}|${size}`;
    groups.set(key, { name, size, n: (groups.get(key)?.n || 0) + 1, done: Boolean(l && s) });
  });
  return [...groups.values()];
}

function renderSummary() {
  const n = state.qty;
  const full = packPrice(n);
  const price = discounted(full);
  const ship = shipFor(n);
  const mirror = saleTotal(n);
  const total = state.total ?? mirror;
  const d = activeDiscount();

  $("#sum-lines").innerHTML = orderLines().map((g) =>
    `<li class="${g.done ? "" : "todo"}"><span class="qty">${g.n}×</span><span>${text(g.name)}</span><span class="sz">${text(g.size)}</span></li>`).join("");
  $("#sum-insoles").textContent = aud(full);
  const offRow = $("#sum-off-row");
  offRow.hidden = !(d && full - price > 0.004);
  if (!offRow.hidden) {
    $("#sum-off-label").textContent = d.kind === "sale" ? `${SALE.name} (${d.percent}% off)` : `Welcome ${d.percent}% off`;
    $("#sum-off").textContent = `−${aud(Math.round((full - price) * 100) / 100)}`;
  }
  $("#sum-ship").textContent = ship ? aud(ship) : "Free";
  $("#sum-total").textContent = aud(total);
  $("#sum-per").textContent = n > 1 ? `Works out at ${aud(total / n)} a pair` : "Add a second pair and shipping is free";
  const coupon = $("#sum-coupon");
  coupon.hidden = !state.couponOn || d?.kind === "sale";
  if (!coupon.hidden && WELCOME) coupon.textContent = `Your ${WELCOME.percent}% welcome discount is on.`;

  const next = nextStep();
  for (const btn of $$("[data-buy]")) {
    btn.setAttribute("aria-disabled", "false");
    btn.classList.toggle("is-next", Boolean(next));
    btn.classList.toggle("is-cart", !next && inCart());
    btn.querySelector(".buy-label").textContent = next
      ? next.label
      : inCart() ? `Checkout · ${aud(total)}` : `Add to cart · ${aud(total)}`;
  }
  $("#buy-why").textContent = next ? next.note : "";
  $("#bar-sum").textContent = `${n} ${n === 1 ? "pair" : "pairs"} · ${aud(total)}`;
}

function refresh() {
  renderLifts();
  renderSizes();
  renderSummary();
  scheduleQuote();
}

function setQty(n) {
  state.qty = n;
  state.lifts = pairs().map((i) => state.lifts[i] || state.lift);
  state.sizes = pairs().map((i) => state.sizes[i] || null);
  $$("#packs .pack").forEach((p) => p.classList.toggle("on", Number(p.querySelector("input").value) === n));
  refresh();
}

/* ---------- checkout (same handoff as shop.js onBuy) ---------- */

function checkoutUrls() {
  const onPreview = location.hostname.endsWith("github.io") || location.hostname === "localhost";
  if (!onPreview) return { postFlow: CFG.urls.postFlow, thankYou: CFG.urls.thankYou };
  const base = location.origin + "/";
  return { postFlow: base, thankYou: base + "thank-you/" };
}

async function onBuy(e) {
  e.preventDefault();
  const btn = e.currentTarget;
  const msg = $("#shop-msg");
  if (!state.product) return;

  const next = nextStep();
  if (next) {
    // Not a refusal: the button walks them to the next step and lights it up.
    const t = $(next.target);
    if (t) {
      t.scrollIntoView({ behavior: "smooth", block: "start" });
      t.classList.add("glow");
      setTimeout(() => t.classList.toggle("glow", false), 1600);
    }
    step("guided_to_next_step");
    return;
  }
  if (!inCart()) {
    await addToCart();
    return;
  }
  await goToCheckout(btn);
}

async function goToCheckout(btn) {
  const msg = $("#shop-msg");
  msg.textContent = "";
  const label = btn.querySelector(".buy-label");
  const original = label.textContent;
  btn.setAttribute("aria-disabled", "true");
  label.textContent = "Opening checkout…";

  const variantIds = cartVariantIds();
  track("initiateCheckout", {
    value: state.total ?? packTotal(state.qty),
    qty: state.qty,
    ...(variantIds.length ? { contentId: variantIds } : {}),
  });
  step("checkout_pressed");

  try {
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
      callbacks: { thankYouPageUrl: urls.thankYou, postFlowUrl: urls.postFlow },
    });
    const url = redirect?.redirectSession?.fullUrl;
    if (!url) throw new Error("Wix did not return a checkout URL.");

    try {
      localStorage.setItem("blaxland_last_checkout", JSON.stringify({
        at: Date.now(),
        total: state.total ?? null,
        pairs: pairs().map((i) => {
          const l = liftAt(i), lift = l ? liftOf(l) : null;
          return { lift: lift ? `${lift.name} ${lift.inch} (${lift.cm})` : l?.label || "",
                   size: sizeLabel(sizeAt(i)?.label) + " AU" };
        }),
      }));
    } catch { /* private mode */ }

    if (MOCK) {
      MOCK.checkout(url);
      btn.removeAttribute("aria-disabled");
      label.textContent = original;
      return;
    }
    window.location = url;
  } catch (err) {
    btn.removeAttribute("aria-disabled");
    label.textContent = original;
    const detail = err?.details?.applicationError?.description || err?.message || String(err);
    msg.innerHTML = "<strong>Checkout didn't open.</strong> " + text(detail) +
      '<br>Please try again, or email support@blaxland.co.';
    console.error("[blaxland] checkout failed:", err);
  }
}

/* ---------- page behaviour ---------- */

function wirePage() {
  for (const btn of $$("[data-buy]")) btn.addEventListener("click", onBuy);
  $("#cart-checkout")?.addEventListener("click", (e) => { e.preventDefault(); closeCart(); goToCheckout(e.currentTarget); });
  for (const el of $$("[data-cart-close]")) el.addEventListener("click", (e) => { e.preventDefault(); closeCart(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCart(); });

  $("#mix-lifts-btn").addEventListener("click", () => {
    state.mixLifts = !state.mixLifts;
    state.lifts = pairs().map(() => state.lift);
    if (state.mixLifts) step("mix_lifts");
    refresh();
  });
  $("#mix-sizes-btn").addEventListener("click", () => {
    state.mixSizes = !state.mixSizes;
    state.sizes = pairs().map(() => null);
    if (state.mixSizes) step("mix_sizes");
    refresh();
  });

  // Sticky bar: shown once the hero is gone, hidden while the summary's own
  // Checkout button is on screen.
  const bar = $("#bar");
  let heroGone = false, summaryOn = false;
  const show = () => { bar.hidden = !heroGone || summaryOn; };
  if ("IntersectionObserver" in window) {
    const heroObs = new IntersectionObserver(([e]) => { heroGone = !e.isIntersecting; show(); });
    heroObs.observe($("#hero-cta"));
    const sumObs = new IntersectionObserver(([e]) => { summaryOn = e.isIntersecting; show(); });
    sumObs.observe($("#summary-buy"));
    // Where people stop scrolling, for GA4.
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) step(`saw_${e.target.dataset.step}`);
    }, { threshold: 0.35 });
    $$("[data-step]").forEach((s) => seen.observe(s));
  }
}

function pickLiftFromUrl() {
  // Ads can link straight to a lift: /product/?lift=boost|air|max
  const want = (new URLSearchParams(location.search).get("lift") || location.hash.slice(1) || "").toLowerCase();
  const all = state.liftOpt.choices;
  const match = (l) => all.find((c) => liftOf(c) === l);
  return match(LIFTS[want]) || match(LIFTS.air) || null;
}

function fail(message) {
  console.warn("[blaxland] Wix storefront unavailable:", message);
  const note = $("#shop-msg");
  const onPreview = location.hostname.endsWith("github.io") || location.hostname === "localhost";
  note.innerHTML = "The store didn't load. Refresh to try again, or email support@blaxland.co." +
    (onPreview ? `<br><small>${text(message)}</small>` : "");
  for (const btn of $$("[data-buy]")) {
    btn.setAttribute("aria-disabled", "true");
    btn.querySelector(".buy-label").textContent = "Store unavailable";
  }
}

window.addEventListener("blx:sale-ended", () => {
  // Back to standard prices in place, with no reload.
  state.total = null;
  renderPacks();
  if (state.product) refresh();
});

(async function init() {
  captureWelcomeFromUrl();
  renderPacks();
  wirePage();
  try {
    state.client = await makeClient();
    const { version, product } = await fetchProduct(state.client);
    state.version = version;
    state.product = normalise(version, product);
    if (!state.product.id) throw new Error("Product came back without an ID.");
    state.liftOpt = state.product.options.find(isLiftOption) || null;
    state.sizeOpt = state.product.options.find(isSizeOption) || null;
    if (!state.liftOpt || !state.sizeOpt) throw new Error("The Wix product is missing its Lift or Size option.");
    const start = pickLiftFromUrl();
    state.lift = start ? choiceOf(state.liftOpt, start) : null;
    state.lifts = pairs().map(() => state.lift);
    state.sizes = pairs().map(() => null);
    document.body.classList.add("store-ready");
    refresh();
    track("viewContent", { value: packTotal(1), qty: 1 });
  } catch (err) {
    fail(err.message || String(err));
  }
})();

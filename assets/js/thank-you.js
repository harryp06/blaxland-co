/* Order confirmation page.
 *
 * Wix sends the buyer back here with ?orderId=<long id>. That id is never
 * shown. Instead the page asks Wix for the order, using the same visitor
 * tokens shop.js saved when this browser started checkout. Wix only returns
 * an order to the visitor who placed it, so nothing here can show anyone
 * else's order.
 *
 * Three outcomes, best first:
 *   1. Wix returns the order: real order number, what they bought, discount,
 *      shipping and total, all as Wix charged them.
 *   2. Wix doesn't, but shop.js left a checkout summary on this browser in
 *      the last 2 hours: show that, without an order number.
 *   3. Neither: hide the summary and point to the receipt email.
 *
 * Every value from Wix is written with textContent, never as HTML.
 */

const CFG = window.WIX_CONFIG || {};
const TOKENS_KEY = "blaxland_wix_tokens"; // same key shop.js uses
const SUMMARY_KEY = "blaxland_last_checkout"; // written by shop.js onBuy()
const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const orderId =
  params.get("orderId") || params.get("orderNumber") || params.get("order_id") || "";

/* ---------- read the order ---------- */

async function fetchOrder(id) {
  if (!id || !CFG.clientId || !CFG.sdk) return null;
  let tokens = null;
  try {
    tokens = JSON.parse(localStorage.getItem(TOKENS_KEY) || "null")?.tokens || null;
  } catch {
    tokens = null;
  }
  // No tokens means this browser didn't start the checkout, so Wix would
  // refuse anyway.
  if (!tokens?.accessToken?.value) return null;

  const [core, ecom] = await Promise.all([
    import(/* @vite-ignore */ CFG.sdk.core),
    import(/* @vite-ignore */ CFG.sdk.ecom),
  ]);
  const client = core.createClient({
    modules: { orders: ecom.orders },
    auth: core.OAuthStrategy({ clientId: CFG.clientId, tokens }),
  });
  const res = await client.orders.getOrder(id);
  return res?.order || res || null;
}

const txt = (v) => (v && typeof v === "object" ? v.translated || v.original || "" : v || "");
const money = (p) => {
  if (!p) return null;
  if (p.formattedAmount) return p.formattedAmount;
  const n = Number(p.amount);
  return Number.isFinite(n) ? "$" + n.toFixed(2) : null;
};

/* Wix names lifts in mm. Customers know them as Boost, Air and Max in
 * inches, the same way the product screen shows them (shop.js LIFTS). */
const LIFTS = [
  { mm: [13, 15], text: 'Boost 0.5" (1.3 cm)' },
  { mm: [20, 25], text: 'Air 0.78" (2.0 cm)' },
  { mm: [29, 29.2, 35], text: 'Max 1.15" (2.9 cm)' },
];
function liftText(v) {
  const m = String(v).match(/(\d+(?:\.\d+)?)\s*mm/i);
  if (!m) return v;
  const n = Number(m[1]);
  const hit = LIFTS.find((l) => l.mm.some((x) => Math.abs(x - n) <= 1));
  return hit ? hit.text : v;
}
function optText(name, value) {
  if (!value) return "";
  if (/lift|height/i.test(name)) return liftText(value);
  if (/size/i.test(name)) return "Size " + String(value).replace(/^au\s*/i, "").replace(/-/g, "–") + " AU";
  return name ? `${name}: ${value}` : value;
}

/* Wix order -> the plain shape render() takes. */
function fromOrder(o) {
  const ps = o.priceSummary || {};
  // Each discount on its own row: the pack price ("3 pairs for $80") and the
  // welcome code are different savings and read better apart.
  const discounts = (o.appliedDiscounts || [])
    .map((d) => {
      if (d.coupon) return [`Code ${d.coupon.code || ""}`.trim(), d.coupon.amount];
      if (d.discountRule) return [txt(d.discountRule.name) || "Pack price", d.discountRule.amount];
      if (d.merchantDiscount) return ["Discount", d.merchantDiscount.amount];
      return null;
    })
    .filter((r) => r && Number(r[1]?.amount) > 0)
    .map(([k, a]) => [k, "−" + money(a), "save"]);
  if (!discounts.length && Number(ps.discount?.amount) > 0) {
    discounts.push(["Discount", "−" + money(ps.discount), "save"]);
  }
  // Every line is the same insole, so the lift leads each row and the size
  // sits under it. The product name only shows if a line has no lift.
  const lines = (o.lineItems || []).map((li) => {
    const opts = (li.descriptionLines || []).map((d) => {
      const k = txt(d.name);
      return { lift: /lift|height/i.test(k), text: optText(k, txt(d.plainText) || txt(d.colorInfo)) };
    }).filter((x) => x.text);
    const lift = opts.find((x) => x.lift);
    return {
      name: lift ? lift.text : txt(li.productName) || "BLAXLAND AIR V3",
      opts: opts.filter((x) => x !== lift).map((x) => x.text).join(" · "),
      qty: Number(li.quantity) || 1,
      amount: money(li.totalPriceAfterTax || li.totalPriceBeforeTax || li.price),
    };
  });
  const shippingZero = Number(ps.shipping?.amount) === 0;
  return {
    number: o.number ? String(o.number) : "",
    date: o._createdDate || o.createdDate || "",
    firstName:
      o.billingInfo?.contactDetails?.firstName ||
      o.shippingInfo?.logistics?.shippingDestination?.contactDetails?.firstName ||
      "",
    email: o.buyerInfo?.email || "",
    lines,
    sums: [
      ["Subtotal", money(ps.subtotal)],
      ...discounts,
      ["Shipping", shippingZero ? "Free" : money(ps.shipping)],
    ].filter((r) => r && r[1]),
    total: money(ps.total),
  };
}

/* shop.js's own note of the checkout -> same shape, no order number. */
function fromSummary() {
  try {
    const s = JSON.parse(localStorage.getItem(SUMMARY_KEY) || "null");
    if (!s || !s.at || Date.now() - s.at > 2 * 60 * 60 * 1000) return null;
    return {
      number: "",
      date: "",
      firstName: "",
      email: "",
      lines: (s.pairs || []).map((p, i) => ({
        name: p.lift || `Pair ${i + 1}`,
        opts: p.size ? `Size ${p.size}` : "",
        qty: 1,
        amount: null,
      })),
      sums: [],
      total: Number.isFinite(Number(s.total)) && s.total != null ? "$" + Number(s.total).toFixed(2) : null,
    };
  } catch {
    return null;
  }
}

/* ---------- render ---------- */

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function render(v) {
  if (!v || !v.lines.length) return;

  if (v.firstName) $("ty-name").textContent = ", " + v.firstName;

  if (v.number) {
    $("ty-number").textContent = "Order #" + v.number;
    const d = v.date ? new Date(v.date) : null;
    $("ty-date").textContent =
      d && !isNaN(d)
        ? "Placed " + d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })
        : "";
    $("ty-meta").hidden = false;
  }

  if (v.email) {
    const note = $("ty-receipt");
    note.textContent = "";
    note.append("We’ll email your receipt to ", el("b", null, v.email), ".");
  }

  const pairs = v.lines.reduce((n, l) => n + l.qty, 0);
  $("ty-pack").textContent = pairs === 1 ? "1 pair" : `${pairs} pairs`;

  const ul = $("ty-lines");
  ul.textContent = "";
  for (const l of v.lines) {
    const li = el("li");
    li.append(el("span", "ty-item", l.qty > 1 ? `${l.name} × ${l.qty}` : l.name));
    if (l.amount) li.append(el("span", "ty-amt", l.amount));
    if (l.opts) li.append(el("span", "ty-opts", l.opts));
    ul.append(li);
  }

  const dl = $("ty-sums");
  dl.textContent = "";
  for (const [k, val, kind] of v.sums) {
    dl.append(el("dt", null, k), el("dd", kind === "save" ? "ty-save" : null, val));
  }
  // No Total line (Harry, 16 Dec 2026): when the page can't read the real
  // order it would show a figure that may not match what was charged. The
  // receipt email carries the final total.

  $("ty-card").hidden = false;
  $("ty-fallback").hidden = true;
}

/* ---------- delivery estimate ----------
 * Orders arrive 5 to 10 business days after the order is placed, counted from
 * the order date in Brisbane time (Kira's quote, 22 Dec 2026). Weekends and the
 * national public holidays below are skipped, so the range never lands on
 * Christmas Day. Change the two numbers here if that changes.
 */
const ETA_DAYS = [5, 10];
// Fixed-date national public holidays (month-day). Easter and the King's
// Birthday move each year and aren't counted.
const HOLIDAYS = new Set(["01-01", "01-26", "04-25", "12-25", "12-26"]);
const TZ = "Australia/Brisbane";

function ymdIn(date) {
  // The calendar day of `date` in Brisbane, as a UTC midnight.
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(date)
    .reduce((o, p) => ((o[p.type] = Number(p.value)), o), {});
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

function showEta(orderDate) {
  const placed = orderDate && !isNaN(new Date(orderDate)) ? new Date(orderDate) : new Date();
  const start = ymdIn(placed);
  const isWorkday = (d) => {
    const wd = d.getUTCDay();
    const md = `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    return wd !== 0 && wd !== 6 && !HOLIDAYS.has(md);
  };
  // The date n business days after the order day.
  const add = (n) => {
    let d = new Date(start.getTime());
    let left = n;
    while (left > 0) {
      d = new Date(d.getTime() + 864e5);
      if (isWorkday(d)) left--;
    }
    return d;
  };
  const fmt = (d, opts) => d.toLocaleDateString("en-AU", { timeZone: "UTC", ...opts });
  const day = (d) => `${fmt(d, { weekday: "short" })} ${fmt(d, { day: "numeric", month: "short" })}`;
  $("ty-eta-range").textContent = `${day(add(ETA_DAYS[0]))} to ${day(add(ETA_DAYS[1]))}`;
  $("ty-eta-basis").textContent =
    `${ETA_DAYS[0]} to ${ETA_DAYS[1]} business days from your order on ${fmt(start, { day: "numeric", month: "long" })}.`;
}

/* ---------- start ---------- */

async function main() {
  const yr = document.querySelector("[data-year]");
  if (yr) yr.textContent = new Date().getFullYear();

  let view = null;
  try {
    const order = await fetchOrder(orderId);
    if (order) view = fromOrder(order);
  } catch (err) {
    console.warn("[blaxland] order lookup failed:", err?.details?.applicationError?.code || err);
  }
  if (!view) view = fromSummary();
  render(view);
  showEta(view?.date);
  // The Purchase event is sent by the inline script in thank-you/index.html,
  // before this lookup, so a slow or failed Wix call can't hold it up.
}

main();

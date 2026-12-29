/* New Year sale (Harry, 23 Dec 2026).
 *
 * 15% off every pack for everyone, until the end time below. Loaded in <head>
 * on every page, before anything paints, so the sale prices never flash in
 * after the full ones.
 *
 * HOW IT ENDS. Everything sale-only keys off `ends`. Before it, <html> gets
 * the class "is-sale" (CSS shows .sale-only, hides .nosale-only) and shop.js
 * puts the sale coupon on the cart. After it, the class comes off, the coupon
 * stops being applied and the page is back to standard prices on its own: no
 * deploy needed. The Wix coupon itself expires at the same moment, so the
 * checkout total ends with the page.
 *
 * The countdown counts down to that one fixed moment. It is the same for every
 * visitor and never restarts (ACCC: a sale has to really end, and a "was" price
 * has to be the price it really was: A$40, the price since November).
 *
 * The end time is Brisbane time (UTC+10, no daylight saving). To change the
 * sale, change `ends` here, the coupon's end date in Wix, and the written end
 * date in index.html and faq.html (search "10 Jan").
 *
 * ?sale=off previews the page as it will be after the sale, on this visit
 * only. There is deliberately no way to turn the sale ON from the address bar.
 */
(function () {
  var SALE = {
    name: "New Year sale",
    // Wix coupon: Marketing > Coupons, 15% off, ends with the sale.
    coupon: "NEWYEAR15",
    percent: 15,
    ends: "2027-01-10T23:59:59+10:00",
  };

  var endMs = Date.parse(SALE.ends);
  var forcedOff = false;
  try {
    forcedOff = new URLSearchParams(window.location.search).get("sale") === "off";
  } catch (e) {
    /* old browser: no override */
  }

  SALE.endMs = endMs;
  // LIVE stays false until the NEWYEAR15 coupon exists in Wix, so the site
  // never shows a sale price that the checkout would not charge.
  var LIVE = true;
  SALE.active = function () {
    return LIVE && !forcedOff && !isNaN(endMs) && Date.now() < endMs;
  };
  window.BLX_SALE = SALE;

  var root = document.documentElement;
  if (!SALE.active()) return;
  root.classList.add("is-sale");

  function pad(n) {
    return n < 10 ? "0" + n : String(n);
  }

  // "9d 04h 12m 09s", dropping the days once under a day.
  function left(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    return (d > 0 ? d + "d " : "") + pad(h) + "h " + pad(m) + "m " + pad(sec) + "s";
  }

  var timer = null;
  function tick() {
    var ms = endMs - Date.now();
    if (ms <= 0) {
      clearInterval(timer);
      root.classList.remove("is-sale");
      // shop.js listens for this and goes back to standard prices.
      try {
        window.dispatchEvent(new CustomEvent("blx:sale-ended"));
      } catch (e) {
        /* very old browser: a reload shows standard prices */
      }
      return;
    }
    var t = left(ms);
    // Queried every tick: the order panel is drawn by shop.js after load.
    var nodes = document.querySelectorAll("[data-sale-countdown]");
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].textContent !== t) nodes[i].textContent = t;
    }
  }

  // Pinned top (Harry, 29 Dec 2026). The sale bar and the black nav sit in one
  // sticky block (.topbar), so nothing can ever show between them. When the
  // countdown has wrapped onto its own row, the block slides up by exactly the
  // height of the "New Year sale" line before it sticks, so that line is
  // either fully on screen or fully gone, never half. If the countdown shares
  // a row with it (wide screens), or this script fails, nothing slides and the
  // whole bar stays pinned. CSS in site.css reads --sale-shift.
  function pin() {
    var top = document.querySelector(".topbar");
    var bar = top && top.querySelector(".announce-sale");
    var line = bar && bar.firstElementChild;
    var count = bar && bar.querySelector(".announce-count");
    if (!top || !line || !count || line === count) return;
    root.classList.remove("sale-wrapped");
    var ownRow = count.getBoundingClientRect().top >= line.getBoundingClientRect().bottom - 1;
    // Breathing room above the countdown only when it sits on its own row.
    if (ownRow) root.classList.add("sale-wrapped");
    var shift = ownRow
      ? Math.ceil(line.getBoundingClientRect().bottom - bar.getBoundingClientRect().top)
      : 0;
    root.style.setProperty("--sale-shift", shift + "px");
    root.style.setProperty("--top-pinned", Math.ceil(top.offsetHeight - shift) + "px");
  }

  function start() {
    tick();
    timer = setInterval(tick, 1000);
    pin();
    window.addEventListener("resize", pin);
    window.addEventListener("orientationchange", pin);
    window.addEventListener("load", pin);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(pin);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

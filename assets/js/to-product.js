/* Sends every "Choose your lift" route on the home page to the rebuilt
 * product page (product/index.html) instead of the slide-in order screen.
 *
 * Loaded on index.html before site.js, so it sees clicks first. Covers:
 *   - links to #lift, #order, #size, #pairs, #checkout (buttons, nav, pill)
 *   - the hero panels, which carry their lift (13mm / 20mm / 29mm) and land
 *     on the product page with that lift already picked
 *   - ad and bookmark links that arrive with one of those hashes: they are
 *     forwarded straight away, with their ?utm_ query kept
 * The old order screen and shop.js stay in place underneath, untouched, so
 * taking this file out of index.html puts the old flow back.
 */
(function () {
  var HASHES = ["#lift", "#order", "#size", "#pairs", "#checkout"];
  // The claude.ai preview sets BLX_PRODUCT_URL, where query strings don't
  // survive; there the lift travels in the hash instead.
  var BASE = window.BLX_PRODUCT_URL || "product/";

  function liftKey(label) {
    var m = String(label || "").match(/(\d+(?:\.\d+)?)/);
    if (!m) return "";
    var n = Number(m[1]);
    if (Math.abs(n - 13) <= 2) return "boost";
    if (Math.abs(n - 20) <= 5) return "air";
    if (n >= 27) return "max";
    return "";
  }

  function productUrl(lift) {
    if (window.BLX_PRODUCT_URL) return BASE + (lift ? "#" + lift : "");
    var q = new URLSearchParams(location.search);
    if (lift) q.set("lift", lift);
    var s = q.toString();
    return BASE + (s ? "?" + s : "");
  }

  if (HASHES.indexOf(location.hash) > -1) {
    location.replace(productUrl(""));
    return;
  }

  window.addEventListener(
    "click",
    function (e) {
      var a = e.target.closest && e.target.closest("a[href]");
      if (!a) return;
      // Hero panels and the fit guide's buttons carry their lift.
      var panel = a.closest(".hero-panel, [data-lift]");
      var href = a.getAttribute("href");
      if (!panel && HASHES.indexOf(href) === -1) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      location.href = productUrl(panel ? liftKey(panel.getAttribute("data-lift")) : "");
    },
    true
  );
})();

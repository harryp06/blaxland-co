/* Ad and analytics tracking: Meta Pixel, plus GA4 once an ID is set.
 *
 * Ported from the Base44 build (src/lib/tracking.js). The Meta Pixel ID is the
 * one that was saved in Base44's Store Settings. Both IDs are PUBLIC — they
 * ship in every visitor's browser by design — so they belong in this repo.
 *
 * Each tag only loads when its ID is non-blank. Every event helper is a no-op
 * when its tag isn't loaded, so shop.js can call them unconditionally.
 *
 * Events sent (Meta standard events, GA4 recommended ecommerce events).
 * GA4 items carry each variant and its pair count (shop.js cartGaItems):
 *   PageView          every page load                     page_view (automatic)
 *   ViewContent       product screen opens                view_item
 *   AddToCart         every pair has a height and size    add_to_cart
 *   (Wix sends)       handing off to Wix checkout         begin_checkout
 *   (Wix sends)       thank-you page after a Wix order    purchase
 *
 * InitiateCheckout and Purchase go to Meta from Wix's own Meta connection,
 * not from this site, so each order counts once. See the note on send().
 *
 * AddToCart fires when the order is first COMPLETE, not on the Checkout press.
 * Next to the press it had no time to dispatch before the redirect, and it was
 * indistinguishable from InitiateCheckout because the two went out together.
 *
 * Purchase is only sent when this browser actually started a checkout (the
 * pending order saved at InitiateCheckout), and only once per order, so
 * reloading or revisiting /thank-you/ never counts a second sale.
 */

(function () {
  var TRACKING = {
    metaPixelId: "966645636064583",
    /* GA4 Measurement ID. Blank = GA4 not loaded.
     *
     * This is the BLAXLAND store property, created 2026-12-14. Do not swap in
     * `G-R417635MYX` — that is the AI-receptionist property, full of an
     * unrelated audience, and the same trap as the receptionist Meta pixel
     * `1349971437098076`. */
    ga4Id: "G-P91RNVXD0W",
  };

  var PENDING_KEY = "blaxland_pending_order";
  var SENT_KEY = "blaxland_purchases_sent";
  var meta = !!TRACKING.metaPixelId;
  var ga = !!TRACKING.ga4Id;

  /* ---------- Meta Pixel (Meta's standard base code) ---------- */
  if (meta) {
    /* eslint-disable */
    !(function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v;
      s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    })(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    /* eslint-enable */
    // The product screen changes the address bar (#lift, #size...). Without
    // this, Meta counts each of those as an extra PageView.
    window.fbq.disablePushState = true;
    window.fbq("init", TRACKING.metaPixelId);
    window.fbq("track", "PageView");
  }

  /* ---------- GA4 (gtag.js) ---------- */
  if (ga) {
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(TRACKING.ga4Id);
    document.head.appendChild(s);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());

    /* Cross-domain. The store is on blaxland.co; Wix's checkout is on
     * checkout.blaxland.co. Those are different hostnames, so when the visitor
     * comes back to /thank-you/ GA4 sees a referrer of checkout.blaxland.co,
     * counts it as a referral, and starts a NEW session — which overwrites
     * whatever campaign brought them in. The purchase then reports as
     * "referral / blaxland.co" instead of the ad that was paid for.
     *
     * The _ga cookie itself survives the trip (it is set on the registrable
     * domain, which covers both hosts), so this is an attribution problem,
     * not an identity one. Meta is unaffected — the pixel keys on the event,
     * not the session.
     *
     * ⚠️ The linker is only HALF the fix, and the half that cannot be done
     * from here. The other half is in the GA4 UI:
     *   Admin > Data streams > [web stream] > Configure tag settings
     *     - "Configure your domains": blaxland.co (Contains), which covers checkout.blaxland.co
     *     - "List unwanted referrals": blaxland.co
     * Without that, this config alone will not stop the self-referral. */
    var gaConfig = {
      linker: {
        domains: ["blaxland.co", "checkout.blaxland.co"],
        accept_incoming: true,
      },
    };

    /* GA4's DebugView only shows hits flagged as debug. Flagged on the preview
     * hosts only — debug hits are excluded from the normal reports, so
     * flagging real traffic would quietly empty them. On the live domain use
     * the Realtime report, or the Google Analytics Debugger extension. */
    if (location.hostname.endsWith("github.io") || location.hostname === "localhost") {
      gaConfig.debug_mode = true;
    }

    window.gtag("config", TRACKING.ga4Id, gaConfig);
  }

  /* ---------- helpers ---------- */
  function store(kind) {
    try { return window[kind]; } catch (e) { return null; }
  }
  function readJson(key) {
    try { return JSON.parse(store("localStorage").getItem(key) || "null"); } catch (e) { return null; }
  }
  function writeJson(key, v) {
    try { store("localStorage").setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ }
  }
  function num(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
  }

  // One shape in, both platforms out.
  //   d = { value, currency, qty, contentId, contentName }
  function metaParams(d) {
    var p = { currency: d.currency || "AUD", content_type: "product" };
    if (num(d.value) !== undefined) p.value = num(d.value);
    // contentId may be a single id or several: a mixed order is more than one
    // Wix variant, and content_ids has to list every one of them or the
    // catalogue can only ever match part of the basket.
    if (d.contentId) {
      p.content_ids = [].concat(d.contentId).map(String);
    }
    if (d.contentName) p.content_name = d.contentName;
    if (d.qty) p.num_items = d.qty;
    return p;
  }
  function gaParams(d) {
    var p = { currency: d.currency || "AUD" };
    var value = num(d.value);
    if (value !== undefined) p.value = value;

    // Preferred: shop.js's per-variant lines with real pair counts. Each line
    // gets the order's average price per pair, so GA4's item revenue adds up
    // to the order value (pack pricing has no per-variant price of its own).
    var lines = [].concat(d.gaItems || []).filter(function (l) {
      return l && l.item_id && l.quantity > 0;
    });
    if (lines.length) {
      var pairs = lines.reduce(function (n, l) { return n + l.quantity; }, 0);
      var each = value !== undefined ? Math.round((value / pairs) * 100) / 100 : undefined;
      p.items = lines.map(function (l) {
        var item = {
          item_id: String(l.item_id),
          item_name: d.contentName || "BLAXLAND AIR insoles",
          quantity: l.quantity,
        };
        if (l.item_variant) item.item_variant = l.item_variant;
        if (each !== undefined) item.price = each;
        return item;
      });
      return p;
    }

    // Fallback (product screen, or pairs not all chosen yet): one line per
    // known id. Quantity only when there is a single line, because `qty` is
    // the order's total pair count and repeating it would overstate the basket.
    var ids = d.contentId ? [].concat(d.contentId).map(String) : [];
    var multi = ids.length > 1;
    p.items = (ids.length ? ids : ["insole"]).map(function (id) {
      var item = {
        item_id: id,
        item_name: d.contentName || "BLAXLAND AIR insoles",
      };
      if (!multi) item.quantity = d.qty || 1;
      return item;
    });
    return p;
  }
  /* ⚠️ There is deliberately no completion callback here, and adding one will
   * not help. GA4's event_callback was tried on 2026-12-14 to hold a redirect
   * until a hit was away: it fires in ~9ms but only means "queued", and the
   * batch it is queued into does not flush for another 3.5-6 seconds. It is
   * also not guaranteed to fire at all — with gtag.js blocked, which any
   * tracking blocker does, our own `gtag` shim still exists and silently
   * queues into the dataLayer, so nothing ever calls back and a caller that
   * waited on it would hang the buy button.
   *
   * Any event that needs to reach GA4 must therefore be fired where the page
   * will still be alive seconds later, not next to a navigation. */
  /* Pass metaEvent as null to send a GA4-only event. InitiateCheckout and
   * Purchase are null here on purpose: Wix's own Meta connection on the
   * checkout domain already sends both to Meta (browser and server) with its
   * own event IDs, so sending them from this site too counted every order
   * twice in Meta. One sender per event. GA4 still gets both from here. */
  function send(metaEvent, gaEvent, d, eventId) {
    d = d || {};
    if (metaEvent && meta && window.fbq) {
      if (eventId) window.fbq("track", metaEvent, metaParams(d), { eventID: eventId });
      else window.fbq("track", metaEvent, metaParams(d));
    }
    if (ga && window.gtag) {
      var g = gaParams(d);
      if (eventId) g.transaction_id = eventId;
      window.gtag("event", gaEvent, g);
    }
  }

  var viewed = false;

  window.blxTrack = {
    viewContent: function (d) {
      if (viewed) return; // once per page load, not on every Back/Next
      viewed = true;
      send("ViewContent", "view_item", d);
    },
    addToCart: function (d) {
      send("AddToCart", "add_to_cart", d);
    },
    /* Reaches Meta; does NOT reach GA4, because a navigation follows it and
     * GA4's batch has not flushed by then. See the note on send(). */
    initiateCheckout: function (d) {
      // The pending order is written FIRST, before anything that could throw.
      // It is what lets the thank-you page report the sale, and it has to
      // survive the visitor abandoning the Wix page and coming back later.
      var pending = {};
      for (var k in d) pending[k] = d[k];
      pending.at = Date.now();
      writeJson(PENDING_KEY, pending);
      send(null, "begin_checkout", d); // Meta gets this from Wix
    },
    // Call on the thank-you page. orderId comes from Wix's return URL, if any.
    purchase: function (orderId) {
      var pending = readJson(PENDING_KEY);
      // No checkout started on this browser in the last 2 days: not a sale
      // we can vouch for, so don't report one.
      if (!pending || !pending.at || Date.now() - pending.at > 2 * 864e5) return;

      var id = orderId || "chk_" + pending.at;
      var sent = readJson(SENT_KEY) || [];
      if (sent.indexOf(id) !== -1) return;

      // The ID becomes Meta's eventID (de-dupes against a future server-side
      // event) and GA4's transaction_id (de-dupes repeat purchase hits).
      send(null, "purchase", pending, id); // Meta gets this from Wix
      sent.push(id);
      writeJson(SENT_KEY, sent.slice(-20));
      try { store("localStorage").removeItem(PENDING_KEY); } catch (e) { /* ignore */ }
    },
  };
})();

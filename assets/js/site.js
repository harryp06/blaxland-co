/* Page furniture: fallback buttons, marquee, footer year.
 * The live storefront lives in shop.js. No framework, no dependencies. */

(function () {
  "use strict";

  // The [data-offer] cards are the fallback shown only when the Wix
  // storefront cannot load. If Wix is unreachable there is no way to take an
  // order, so these are always disabled — they exist to keep the page intact,
  // not to sell. The real, live buy button is built by shop.js.
  document.querySelectorAll("[data-offer]").forEach(function (btn) {
    btn.removeAttribute("href");
    btn.setAttribute("aria-disabled", "true");
    btn.textContent = "Opening soon";
  });

  // Marquee needs its content tripled for the -33.3333% keyframe to loop
  // seamlessly. Done here so the text lives once in the HTML.
  var track = document.querySelector(".marquee-track");
  if (track && track.children.length === 1) {
    var original = track.children[0];
    for (var i = 0; i < 2; i++) {
      track.appendChild(original.cloneNode(true));
    }
  }

  /* ---------- hero: swipe through the three lifts ----------
   * All three lifts sit side by side on one track, plus a fourth panel that
   * repeats the first. The strip only ever travels one way: --at counts up,
   * so every move is right to left, and on reaching the repeat it jumps home
   * with transitions off — invisible, because the repeat and the destination
   * are the same picture.
   *
   * The visitor can drag it themselves. Once they do, the carousel stops
   * advancing and stays stopped until they have left it alone for ten
   * seconds, so it never drags a lift away from someone who is looking at it.
   *
   * JavaScript rather than a keyframe loop because a loop keeps running when
   * nobody is looking: the timer also stops when the tab is hidden and when
   * the hero scrolls out of view.
   */
  (function heroLifts() {
    var stage = document.querySelector(".hero-stage");
    var track = document.querySelector(".hero-track");
    if (!stage || !track) return;
    var panels = track.querySelectorAll(".hero-panel").length;
    if (panels < 2) return;

    var HOLD = 3600; // at rest between moves; the swipe is 1600ms in the CSS
    var IDLE = 5000; // hands off for this long before it starts again
    var REAL = panels - 1; // the final panel repeats the first
    var THRESHOLD = 0.18; // of the stage width, to count as a deliberate drag

    var at = 0;
    var timer = null;
    var idle = null;
    var onScreen = true;
    var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

    var drag = null; // { id, x, y, from, axis, moved, at }
    var pendingAt = null;
    var rafId = 0;

    /* Writing --at straight from pointermove sets a style on every event the
     * browser fires, which on a phone is more often than it paints. Coalescing
     * to one write per frame is what the finger actually follows. */
    function paintDrag(value) {
      pendingAt = value;
      if (rafId) return;
      rafId = requestAnimationFrame(function () {
        rafId = 0;
        track.style.setProperty("--at", pendingAt);
      });
    }
    // How far the last gesture travelled. Read by the click handler to tell a
    // tap from the end of a swipe, and only cleared when the next one starts —
    // pointerup fires BEFORE click, so clearing it there would make every
    // drag look like a tap on whichever panel it finished over.
    var lastMoved = 0;

    function setAt(value, mode) {
      at = value;
      track.classList.toggle("is-moving", mode === "move");
      track.classList.toggle("is-settling", mode === "settle");
      track.style.setProperty("--at", value);
    }

    function step() {
      setAt(at + 1, "move");
    }

    // Landing on the repeat means we are showing the first lift already, so
    // the index can be corrected without anything moving on screen.
    track.addEventListener("transitionend", function (e) {
      if (e.propertyName !== "transform" || e.target !== track) return;
      if (at >= REAL) setAt(0, null);
    });

    function startAuto() {
      stopAuto();
      // Holding still is a legitimate state, not a broken carousel: someone
      // who asked for less motion still sees the product.
      if (reduce.matches || !onScreen || document.hidden || drag) return;
      timer = setInterval(step, HOLD);
    }

    function stopAuto() {
      if (timer) clearInterval(timer);
      timer = null;
    }

    // Any touch defers the next automatic move by a full IDLE window. Keep
    // swiping and it keeps deferring, so it cannot interrupt a browse.
    function handsOn() {
      stopAuto();
      if (idle) clearTimeout(idle);
      idle = null;
    }

    function handsOff() {
      if (idle) clearTimeout(idle);
      idle = setTimeout(function () {
        idle = null;
        startAuto();
      }, IDLE);
    }

    /* ---- dragging ---- */

    function onDown(e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      handsOn();
      lastMoved = 0;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at, axis: null, moved: 0 };
      track.classList.remove("is-moving", "is-settling");
    }

    function onMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x;
      var dy = e.clientY - drag.y;

      if (!drag.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        // A mostly-vertical gesture is the page being scrolled, not the
        // carousel being dragged. Hand it back rather than fight it.
        drag.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        if (drag.axis === "y") {
          drag = null;
          handsOff();
          return;
        }
        stage.classList.add("is-dragging");
        stage.setPointerCapture(e.pointerId);
      }

      drag.moved = dx;
      lastMoved = Math.abs(dx);
      var width = stage.clientWidth || 1;
      var next = drag.from - dx / width;
      // Allow a little overshoot at the ends so it feels physical, but not a
      // free run into empty space.
      next = Math.max(-0.4, Math.min(REAL + 0.4, next));
      drag.at = next;
      paintDrag(next);
    }

    function onUp(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = drag.moved;
      var from = drag.from;
      var axis = drag.axis;
      var at = typeof drag.at === "number" ? drag.at : from;
      drag = null;
      stage.classList.remove("is-dragging");
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }

      if (axis === "x") {
        var width = stage.clientWidth || 1;
        var target = from;
        if (Math.abs(dx) > width * THRESHOLD) target = from + (dx < 0 ? 1 : -1);

        // Stepping back past the first lift lands on the repeat instead, so
        // the move still runs the way the hand went.
        if (target < 0) {
          setAt(REAL, null);
          void track.offsetWidth; // commit the jump before animating away
          target = REAL - 1;
        }
        if (target > REAL) target = REAL;

        /* A fixed-length settle is what made the release feel like a snap: a
         * finger two pixels from the edge got the same animation as one that
         * had barely moved. Scale it to the distance still to cover, so a
         * nearly-complete swipe finishes almost instantly and a half-hearted
         * one eases back. */
        var left = Math.abs(target - at);
        track.style.setProperty("--settle-ms", Math.round(200 + left * 460) + "ms");
        setAt(target, "settle");
      }
      handsOff();
    }

    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onUp);

    /* ---- a panel is a link to its own lift ---- */
    stage.addEventListener("click", function (e) {
      var panel = e.target.closest ? e.target.closest(".hero-panel") : null;
      if (!panel) return;
      // A drag that ended on a panel is not a click on it.
      if (lastMoved > 6) {
        e.preventDefault();
        return;
      }
      var lift = panel.getAttribute("data-lift");
      if (!lift) return;
      e.preventDefault();
      handsOn();
      handsOff();
      if (window.blxPickLift && window.blxPickLift(lift)) return;
      // The storefront has not finished loading; leave the choice for it.
      try {
        sessionStorage.setItem("blx_pick_lift", lift);
      } catch (err) {
        /* private mode — they can still pick it on the next screen */
      }
      if (window.blxNav) window.blxNav.go("#lift");
      else location.hash = "#lift";
    });

    setAt(0, null);
    startAuto();

    document.addEventListener("visibilitychange", startAuto);
    if (reduce.addEventListener) reduce.addEventListener("change", startAuto);
    else if (reduce.addListener) reduce.addListener(startAuto);

    if (window.IntersectionObserver) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[0].isIntersecting;
        if (onScreen && !idle) startAuto();
        else stopAuto();
      }).observe(track);
    }
  })();

  // Blur-up: fade each photo in over its placeholder once it has decoded.
  // Images already in cache fire no load event, so check .complete too —
  // otherwise a returning visitor sees a permanently blurred page.
  document.querySelectorAll(".ph img").forEach(function (img) {
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add("loaded");
    } else {
      img.addEventListener("load", function () {
        img.classList.add("loaded");
      });
      // If it fails, show it anyway rather than leave a blurred ghost.
      img.addEventListener("error", function () {
        img.classList.add("loaded");
      });
    }
  });

  /* ---------- home <-> product screen ----------
   * The product lives on its own screen (#order, class .flow) that slides in
   * from the right over the home page. The address bar carries where you are
   * (#lift, #size, #pairs, #checkout), so the phone's back gesture and the
   * browser back button walk back through the steps and out to the home page.
   * It is one page now — every one of those hashes opens the same product
   * screen, so old links and bookmarks still land somewhere sensible. This
   * file only opens and closes it. */

  var SHOP_HASHES = ["#lift", "#order", "#size", "#pairs", "#checkout"];
  var root = document.documentElement;
  var shop = document.getElementById("order");
  var home = document.getElementById("home");
  var lastTrigger = null;

  function inShop(hash) {
    return SHOP_HASHES.indexOf(hash) > -1;
  }

  function setShop(open, animate) {
    if (!shop) return;
    var wasOpen = root.classList.contains("shop-open");
    if (!animate) root.classList.add("no-anim");
    root.classList.toggle("shop-open", open);
    shop.inert = !open;
    shop.setAttribute("aria-hidden", String(!open));
    if (home) home.inert = open;
    if (!animate) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          root.classList.remove("no-anim");
        });
      });
    }
    if (open && !wasOpen) {
      var body = document.getElementById("flow-body");
      if (body) body.scrollTop = 0;
      setTimeout(function () {
        var target = shop.querySelector("[data-flow-focus]") || shop;
        if (target.focus) target.focus({ preventScroll: true });
      }, animate ? 480 : 0);
    }
    if (!open && wasOpen && lastTrigger && lastTrigger.focus) {
      lastTrigger.focus({ preventScroll: true });
    }
  }

  function route(animate) {
    setShop(inShop(location.hash), animate);
    window.dispatchEvent(
      new CustomEvent("blx:route", {
        detail: { hash: location.hash, animate: animate },
      })
    );
  }

  // Navigation helpers shop.js uses. Every move inside the site adds a history
  // entry marked {blx: true}; "back" only uses the browser's history when the
  // previous entry is ours, so someone who landed straight on a step (from an
  // ad or a shared link) is taken to the previous step or home — never off
  // the site.
  window.blxNav = {
    go: function (hash) {
      history.pushState({ blx: true }, "", hash || location.pathname + location.search);
      route(true);
    },
    back: function (fallbackHash) {
      if (history.state && history.state.blx) {
        history.back();
      } else {
        history.replaceState(
          null,
          "",
          fallbackHash || location.pathname + location.search
        );
        route(true);
      }
    },
    replace: function (hash) {
      history.replaceState(history.state, "", hash);
    },
  };

  // The wordmark on the product screen goes home. It closes the screen rather
  // than reloading the site, so the home page is still where it was left.
  var homeBtn = document.getElementById("flow-home");
  if (homeBtn) {
    homeBtn.addEventListener("click", function () {
      window.blxNav.go();
    });
  }

  window.addEventListener("popstate", function () {
    route(true);
  });
  window.addEventListener("hashchange", function () {
    route(true);
  });

  var reduceMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // A quick, eased run back to the top — fixed length whatever the distance,
  // so even from the footer it feels like one motion, not a long scroll.
  function scrollToTop(ms) {
    return new Promise(function (done) {
      var start = window.scrollY;
      if (start <= 0 || reduceMotion) {
        window.scrollTo(0, 0);
        return done();
      }
      var html = document.documentElement;
      var prev = html.style.scrollBehavior;
      html.style.scrollBehavior = "auto"; // the page's smooth scroll would fight each frame
      var t0 = null;
      function frame(t) {
        if (t0 === null) t0 = t;
        var p = Math.min(1, (t - t0) / ms);
        var eased = 1 - Math.pow(1 - p, 3);
        window.scrollTo(0, start * (1 - eased));
        if (p < 1) requestAnimationFrame(frame);
        else {
          html.style.scrollBehavior = prev;
          done();
        }
      }
      requestAnimationFrame(frame);
    });
  }

  // Any link on the page to the product goes through the router, so it
  // slides rather than jumps. The floating pill first runs the page back up
  // to the top, then slides across — one continuous movement.
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    var href = a.getAttribute("href");
    if (!inShop(href)) return;
    e.preventDefault();
    if (inShop(location.hash)) return;
    // A link that names a lift (the fit guide's Choose buttons) opens the
    // order with that lift already picked, the same as a hero panel.
    var lift = a.getAttribute("data-lift");
    if (lift && !(window.blxPickLift && window.blxPickLift(lift))) {
      try {
        sessionStorage.setItem("blx_pick_lift", lift);
      } catch (err) {
        /* private mode: they can still pick it on the next screen */
      }
    }
    var fromPill = a.classList.contains("jump-to-order");
    lastTrigger = fromPill ? document.querySelector(".hero .btn") || a : a;
    if (fromPill && window.scrollY > 0) {
      scrollToTop(450).then(function () {
        window.blxNav.go("#lift");
      });
    } else {
      window.blxNav.go("#lift");
    }
  });

  route(false);

  // "Choose your lift" pill: shown whenever the hero is off screen (and the
  // product screen isn't open), so there is always one tap back to buying.
  var jump = document.querySelector(".jump-to-order:not(.is-fixed)");
  var hero = document.querySelector(".hero");
  if (jump && hero && "IntersectionObserver" in window) {
    new IntersectionObserver(
      function (entries) {
        jump.hidden = entries[0].isIntersecting;
      },
      { threshold: 0.1 }
    ).observe(hero);
  }

  // Current year in the footer.
  var yr = document.querySelector("[data-year]");
  if (yr) yr.textContent = new Date().getFullYear();
})();

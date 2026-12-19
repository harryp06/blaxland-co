/* Home page extras: the X-ray before/after and the tabbed FAQ.
   Plain script, no dependencies. Without it the X-ray shows the standard
   insole with both buttons, and the FAQ shows both panels one after the
   other, so nothing is lost if it fails. */
(function () {
  "use strict";

  var reduce =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- X-ray ---------- */
  var stage = document.querySelector(".xray-stage");
  var buttons = document.querySelectorAll(".xray-toggle button");

  function show(which) {
    if (!stage || stage.getAttribute("data-show") === which) return;
    stage.setAttribute("data-show", which);
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      b.setAttribute("aria-pressed", b.getAttribute("data-show") === which ? "true" : "false");
    }
  }

  if (stage && buttons.length) {
    document.documentElement.classList.add("xray-ready");
    var touched = false;
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function () {
        touched = true;
        show(this.getAttribute("data-show"));
      });
    }
    /* Tap the picture itself to flip between the two. */
    stage.addEventListener("click", function () {
      touched = true;
      show(stage.getAttribute("data-show") === "air" ? "std" : "air");
    });

    /* The first time the picture is well on screen, run the scan once so the
       visitor sees the swap without having to find the button. */
    if (!reduce && "IntersectionObserver" in window) {
      var io = new IntersectionObserver(
        function (entries) {
          if (!entries[0].isIntersecting) return;
          io.disconnect();
          setTimeout(function () {
            if (!touched) show("air");
          }, 700);
        },
        { threshold: 0.6 }
      );
      io.observe(stage);
    }
  }

  /* ---------- FAQ tabs ---------- */
  var tabs = document.querySelectorAll(".faq-tabs [role=tab]");
  if (tabs.length) {
    document.documentElement.classList.add("faq-ready");

    function select(tab, focus) {
      for (var j = 0; j < tabs.length; j++) {
        var t = tabs[j];
        var on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        if (panel) panel.hidden = !on;
      }
      if (focus) tab.focus();
    }

    for (var k = 0; k < tabs.length; k++) {
      tabs[k].addEventListener("click", function () {
        select(this, false);
      });
      tabs[k].addEventListener("keydown", function (e) {
        var list = Array.prototype.slice.call(tabs);
        var n = list.indexOf(this);
        if (e.key === "ArrowRight") n = (n + 1) % list.length;
        else if (e.key === "ArrowLeft") n = (n - 1 + list.length) % list.length;
        else return;
        e.preventDefault();
        select(list[n], true);
      });
    }
    select(tabs[0], false);
  }
})();

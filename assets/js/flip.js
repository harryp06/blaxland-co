/* Flip clock for the sale bar. See assets/css/flip.css. */
{
        const clock = document.querySelector("[data-flip]");
        const end = window.BLX_SALE && window.BLX_SALE.endMs;
        if (clock && end) {
          const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
          const parts = (d) => {
            d.innerHTML = '<span class="t"><i></i></span><span class="b"><i></i></span><span class="ft"><i></i></span><span class="fb"><i></i></span>';
            const q = (c) => d.querySelector("." + c + " i");
            return { d, t: q("t"), b: q("b"), ft: q("ft"), fb: q("fb"), v: null };
          };
          const units = {};
          clock.querySelectorAll(".flip-u").forEach((u) => { units[u.dataset.u] = [...u.querySelectorAll(".flip-d")].map(parts); });
          const put = (c, ch) => {
            if (c.v === ch) return;
            const old = c.v;
            c.v = ch;
            // First paint, or reduced motion: no fold, just the number.
            if (old === null || still) { c.t.textContent = c.b.textContent = c.ft.textContent = c.fb.textContent = ch; return; }
            c.t.textContent = ch;   // new top waits behind the folding flap
            c.b.textContent = old;  // old bottom stays until the flap lands
            c.ft.textContent = old;
            c.fb.textContent = ch;
            c.d.classList.remove("go");
            void c.d.offsetWidth;
            c.d.classList.add("go");
          };
          Object.values(units).flat().forEach((c) => c.fb.parentNode.addEventListener("animationend", () => {
            c.b.textContent = c.ft.textContent = c.v;
            c.d.classList.remove("go");
          }));
          const set = (cells, n) => {
            const s = String(Math.min(n, 99)).padStart(2, "0");
            cells.forEach((c, i) => put(c, s[i]));
          };
          const tick = () => {
            const left = Math.max(0, Math.floor((end - Date.now()) / 1000));
            set(units.d, Math.floor(left / 86400));
            set(units.h, Math.floor((left % 86400) / 3600));
            set(units.m, Math.floor((left % 3600) / 60));
            set(units.s, left % 60);
            if (!left) clearInterval(timer);
          };
          const timer = setInterval(tick, 1000);
          tick();
        }
      }

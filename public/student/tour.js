/* WeRewards — the first-time tutorial
   =====================================================================
   Dims the screen, cuts a hole around one real button at a time, and says
   what that button does in a line or two. This module only knows how to
   show steps; app.js decides who sees it and when (runWelcome), and owns
   the words (TOUR_STEPS).

   Exposed as window.Tour (no bundler; loaded before app.js). Deliberately
   optional: app.js calls it as window.Tour?., so if this file fails to load
   the app loses the tutorial and nothing else.
   ===================================================================== */
(function () {
  'use strict';

  const PAD = 6;       // breathing room between a button and the ring
  const GAP = 14;      // ring to box
  const EDGE = 12;     // box to the edge of the screen

  let ui = null;       // the elements, built on first use
  let run = null;      // { steps, i, onDone, raf, drawn } while a tour is up

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // A step's hole is the box around everything its selector matches: the Earn
  // button is a circle poking out of the top of the bar plus its label.
  function targets(step) {
    return [...document.querySelectorAll(step.target)].filter(visible);
  }

  function rectOf(step) {
    const els = targets(step);
    if (!els.length) return null;
    const rs = els.map((el) => el.getBoundingClientRect());
    return {
      left: Math.min(...rs.map((r) => r.left)) - PAD,
      top: Math.min(...rs.map((r) => r.top)) - PAD,
      right: Math.max(...rs.map((r) => r.right)) + PAD,
      bottom: Math.max(...rs.map((r) => r.bottom)) + PAD,
    };
  }

  function build() {
    const root = document.createElement('div');
    root.className = 'tour';
    root.hidden = true;
    root.innerHTML = `
      <div class="tour-ring" aria-hidden="true"></div>
      <div class="tour-box" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
        <h2 id="tour-title" class="tour-title"></h2>
        <p id="tour-text" class="tour-text" aria-live="polite"></p>
        <div class="tour-foot">
          <button class="tour-skip" type="button">Skip</button>
          <span class="tour-count"></span>
          <button class="tour-next" type="button">Next</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    const q = (s) => root.querySelector(s);
    ui = {
      root, ring: q('.tour-ring'), box: q('.tour-box'), title: q('.tour-title'),
      text: q('.tour-text'), count: q('.tour-count'), skip: q('.tour-skip'), next: q('.tour-next'),
    };
    ui.next.addEventListener('click', () => go(run.i + 1));
    ui.skip.addEventListener('click', () => finish(true));
    // Nothing here may reach the page. The install prompt in particular waits on
    // document for the student's next tap ANYWHERE and spends it on Chrome's
    // install dialog, which would land in the middle of the tour.
    ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach((type) => {
      root.addEventListener(type, (e) => e.stopPropagation());
    });
  }

  // Esc skips. Capture on document, because focus may be outside the box, and
  // app.js's own Esc handler must not also close something underneath.
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    finish(true);
  }

  function place(r) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Kept 4px on screen, or the ring's outer edge is cut off around a button in
    // the corner (Account).
    const left0 = Math.max(4, r.left);
    const top0 = Math.max(4, r.top);
    Object.assign(ui.ring.style, {
      left: `${left0}px`, top: `${top0}px`,
      width: `${Math.min(w - 4, r.right) - left0}px`, height: `${Math.min(h - 4, r.bottom) - top0}px`,
    });
    const bw = ui.box.offsetWidth;
    const bh = ui.box.offsetHeight;
    const below = r.bottom + GAP;
    const above = r.top - GAP - bh;
    let top = below;
    if (below + bh > h - EDGE) top = above;
    if (top < EDGE) top = h - EDGE - bh;      // too tall for either side: sit at the bottom
    const left = Math.max(EDGE, Math.min((r.left + r.right) / 2 - bw / 2, w - EDGE - bw));
    ui.box.style.top = `${Math.max(EDGE, top)}px`;
    ui.box.style.left = `${left}px`;
  }

  // Home is still settling while this runs (cards, tier and banners load in), so
  // the hole follows its button instead of being measured once.
  function follow() {
    if (!run) return;
    const r = rectOf(run.steps[run.i]);
    if (!r) { go(run.i + 1); return; }        // the button went away: move on
    const key = [r.left, r.top, r.right, r.bottom, window.innerWidth, window.innerHeight].map(Math.round).join();
    if (key !== run.drawn) { run.drawn = key; place(r); }
    run.raf = requestAnimationFrame(follow);
  }

  function go(i) {
    cancelAnimationFrame(run.raf);
    while (i < run.steps.length && !targets(run.steps[i]).length) i += 1;
    if (i >= run.steps.length) { finish(false); return; }
    run.i = i;
    run.drawn = '';
    const step = run.steps[i];
    ui.title.textContent = step.title;
    ui.text.textContent = step.text;
    ui.count.textContent = `${i + 1} of ${run.steps.length}`;
    ui.next.textContent = i === run.steps.length - 1 ? 'Got it' : 'Next';
    // Pages scroll UNDER the bottom bar, so for anything outside it the screen
    // ends where the bar begins.
    const el = targets(step)[0];
    const bar = document.getElementById('tabbar');
    const floor = bar && !bar.contains(el) ? bar.getBoundingClientRect().top : window.innerHeight;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > floor) el.scrollIntoView({ block: 'center', inline: 'nearest' });
    follow();
  }

  function finish(skipped) {
    if (!run) return;
    const { onDone, i, raf } = run;
    close(raf);
    if (onDone) onDone({ skipped, step: i + 1 });
  }

  function close(raf) {
    cancelAnimationFrame(raf);
    run = null;
    ui.root.hidden = true;
    document.removeEventListener('keydown', onKey, true);
    const app = document.getElementById('app');
    if (app) app.inert = false;
  }

  window.Tour = {
    /** Returns false when there is nothing on screen to point at. */
    start(steps, onDone) {
      if (run) return false;
      const live = steps.filter((s) => targets(s).length);
      if (!live.length) return false;
      if (!ui) build();
      run = { steps: live, i: 0, onDone, raf: 0, drawn: '' };
      const app = document.getElementById('app');
      if (app) app.inert = true;               // screen readers and Tab stay in the box
      document.addEventListener('keydown', onKey, true);
      ui.root.hidden = false;
      go(0);
      if (run) ui.next.focus({ preventScroll: true });
      return true;
    },
    /** Take it down without calling it seen (sign-out). */
    stop() { if (run) close(run.raf); },
    isOpen() { return Boolean(run); },
  };
})();

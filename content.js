/*
 * ReadAloud content script.
 *
 * Runs in the page, extracts readable text, and speaks it with the browser's
 * built-in Web Speech API (window.speechSynthesis). The sentence being spoken
 * is highlighted non-destructively via the CSS Custom Highlight API, and the
 * page auto-scrolls to keep it in view.
 *
 * Speech runs one sentence-sized utterance at a time (chained via onend) which
 * keeps highlighting in sync and sidesteps Chrome's long-utterance cutoff bug.
 */
(() => {
  "use strict";
  if (window.__readAloudInjected) return;
  window.__readAloudInjected = true;

  const synth = window.speechSynthesis;
  const HL_NAME = "readaloud-current";
  const MAX_CHUNK = 240; // characters; keeps utterances short & responsive

  const supportsHighlight =
    typeof CSS !== "undefined" &&
    CSS.highlights &&
    typeof Highlight !== "undefined";

  const DEFAULTS = {
    voiceURI: "",
    rate: 1,
    pitch: 1,
    volume: 1,
    autoScroll: true,
    highlight: true,
    paraButtons: true,
  };
  let settings = { ...DEFAULTS };

  // Elements whose text we never read (chrome/navigation/boilerplate).
  const EXCLUDE_SELECTOR =
    "nav, header, footer, aside, form, script, style, noscript, " +
    "template, svg, [role='navigation'], [role='banner'], [role='contentinfo'], " +
    "[aria-hidden='true'], .visually-hidden, .sr-only, [data-readaloud-ui]";
  const BLOCK_SELECTOR =
    "p, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, dd, summary";

  // ---- state ----
  let chunks = []; // [{ text, range }]
  let idx = 0;
  let speaking = false;
  let paused = false;

  // ---- voices ----
  let voices = [];
  function loadVoices() {
    voices = synth.getVoices() || [];
  }
  loadVoices();
  if (typeof synth.addEventListener === "function") {
    synth.addEventListener("voiceschanged", loadVoices);
  }

  const docLang =
    document.documentElement.getAttribute("lang") ||
    navigator.language ||
    "en-US";

  function voiceByURI(uri) {
    return uri ? voices.find((v) => v.voiceURI === uri) : null;
  }

  function bestVoice() {
    if (!voices.length) return null;
    const base = (docLang.split("-")[0] || "en").toLowerCase();
    const matches = voices.filter((v) =>
      (v.lang || "").toLowerCase().startsWith(base)
    );
    const pool = matches.length ? matches : voices;
    const prefer = ["natural", "google", "microsoft", "premium", "enhanced"];
    for (const key of prefer) {
      const hit = pool.find((v) => (v.name || "").toLowerCase().includes(key));
      if (hit) return hit;
    }
    return pool.find((v) => v.default) || pool[0];
  }

  // ---- settings ----
  chrome.storage.sync.get(DEFAULTS, (v) => {
    settings = { ...DEFAULTS, ...v };
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [k, { newValue }] of Object.entries(changes)) {
      if (k in settings) settings[k] = newValue;
    }
    if ("paraButtons" in changes && !settings.paraButtons) hideButton();
  });

  // ---- content extraction ----
  function isVisible(el) {
    if (!el) return false;
    if (typeof el.checkVisibility === "function") {
      return el.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
    }
    return !!(el.offsetParent || el.getClientRects().length);
  }

  function findContentRoot() {
    const candidates = [
      document.querySelector("main"),
      document.querySelector("[role='main']"),
      document.querySelector("article"),
    ].filter((el) => el && isVisible(el) && el.innerText.trim().length > 40);
    if (candidates.length) {
      // pick the one with the most text
      candidates.sort(
        (a, b) => b.innerText.trim().length - a.innerText.trim().length
      );
      return candidates[0];
    }
    return document.body;
  }

  // Collect the outermost block elements (drop a block if an ancestor block is
  // also collected, so we never read the same text twice).
  function collectBlocks(root, restrictToSelection) {
    const found = new Set(
      Array.from(root.querySelectorAll(BLOCK_SELECTOR)).filter((el) => {
        if (!isVisible(el)) return false;
        if (el.closest(EXCLUDE_SELECTOR)) return false;
        if (!el.innerText || !el.innerText.trim()) return false;
        if (
          restrictToSelection &&
          !restrictToSelection.intersectsNode(el)
        )
          return false;
        return true;
      })
    );
    const blocks = [];
    for (const el of found) {
      let ancestor = el.parentElement;
      let nested = false;
      while (ancestor) {
        if (found.has(ancestor)) {
          nested = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!nested) blocks.push(el);
    }
    // document order
    blocks.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return blocks;
  }

  // Incrementally builds a normalized string plus a char->(node, offset) map.
  // Runs of whitespace (incl. the newlines that pervade HTML source) collapse
  // to a single space, so Intl.Segmenter doesn't break sentences at line feeds.
  function makeBuilder() {
    const parts = [];
    const map = [];
    let lastWasSpace = true; // drop leading whitespace
    return {
      push(node, start, end) {
        const data = node.data;
        for (let k = start; k < end; k++) {
          const ch = data[k];
          if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === " ") {
            if (lastWasSpace) continue;
            parts.push(" ");
            map.push({ node, offset: k });
            lastWasSpace = true;
          } else {
            parts.push(ch);
            map.push({ node, offset: k });
            lastWasSpace = false;
          }
        }
      },
      result() {
        return { concat: parts.join(""), map };
      },
    };
  }

  // Build a char->(textNode, offset) map for the visible text nodes in `el`.
  function mapForElement(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.data || !node.data.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest(EXCLUDE_SELECTOR))
          return NodeFilter.FILTER_REJECT;
        if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const builder = makeBuilder();
    let node;
    while ((node = walker.nextNode())) builder.push(node, 0, node.data.length);
    return builder.result();
  }

  // Build a map limited to a Selection range (clamps the boundary text nodes).
  function mapForSelection(range) {
    const root = range.commonAncestorContainer;
    const rootEl =
      root.nodeType === Node.TEXT_NODE ? root.parentElement : root;
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.data || !node.data.trim()) return NodeFilter.FILTER_REJECT;
        if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (parent && parent.closest(EXCLUDE_SELECTOR))
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const builder = makeBuilder();
    let node;
    while ((node = walker.nextNode())) {
      let start = 0;
      let end = node.data.length;
      if (node === range.startContainer) start = range.startOffset;
      if (node === range.endContainer) end = range.endOffset;
      if (end <= start) continue;
      builder.push(node, start, end);
    }
    return builder.result();
  }

  // Sentence spans over `text`, using Intl.Segmenter when available.
  function sentenceSpans(text) {
    const spans = [];
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      try {
        const seg = new Intl.Segmenter(docLang, { granularity: "sentence" });
        for (const s of seg.segment(text))
          spans.push([s.index, s.index + s.segment.length]);
        return spans;
      } catch (_) {
        /* fall through to regex */
      }
    }
    const re = /[^.!?\n]+[.!?]+[)\]"'”’]*|\S[^.!?\n]*$/g;
    let m;
    while ((m = re.exec(text))) spans.push([m.index, m.index + m[0].length]);
    return spans;
  }

  // Trim whitespace off a [start,end) span against `concat`.
  function trimSpan(concat, start, end) {
    while (start < end && /\s/.test(concat[start])) start++;
    while (end > start && /\s/.test(concat[end - 1])) end--;
    return [start, end];
  }

  // Split a long span at whitespace so no utterance exceeds MAX_CHUNK.
  function splitLong(concat, start, end) {
    const out = [];
    let s = start;
    while (end - s > MAX_CHUNK) {
      let cut = s + MAX_CHUNK;
      let back = cut;
      while (back > s && !/\s/.test(concat[back])) back--;
      if (back > s) cut = back;
      out.push([s, cut]);
      s = cut;
    }
    if (end > s) out.push([s, end]);
    return out;
  }

  function chunksFromMap(concat, map) {
    const result = [];
    for (const [s0, e0] of sentenceSpans(concat)) {
      const [s1, e1] = trimSpan(concat, s0, e0);
      if (e1 <= s1) continue;
      for (const [s, e] of splitLong(concat, s1, e1)) {
        const [a, b] = trimSpan(concat, s, e);
        if (b <= a) continue;
        const text = concat.slice(a, b);
        if (!text.trim()) continue;
        const startRef = map[a];
        const endRef = map[b - 1];
        if (!startRef || !endRef) continue;
        let range = null;
        try {
          range = document.createRange();
          range.setStart(startRef.node, startRef.offset);
          range.setEnd(endRef.node, endRef.offset + 1);
        } catch (_) {
          range = null;
        }
        result.push({ text, range });
      }
    }
    return result;
  }

  function buildChunks(mode) {
    if (mode === "selection") {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed && sel.toString().trim()) {
        const range = sel.getRangeAt(0);
        const { concat, map } = mapForSelection(range);
        return chunksFromMap(concat, map);
      }
      // no selection -> fall back to page
    }
    const all = [];
    for (const el of getPageBlocks()) {
      const { concat, map } = mapForElement(el);
      if (!concat.trim()) continue;
      const cs = chunksFromMap(concat, map);
      for (const c of cs) c.block = el; // remember source paragraph
      all.push(...cs);
    }
    return all;
  }

  // Content root is stable per page; cache it (recompute if detached).
  let cachedRoot = null;
  function contentRoot() {
    if (cachedRoot && document.contains(cachedRoot)) return cachedRoot;
    cachedRoot = findContentRoot();
    return cachedRoot;
  }
  function getPageBlocks() {
    return collectBlocks(contentRoot(), null);
  }

  // ---- highlight & scroll ----
  function highlightRange(range) {
    if (!settings.highlight || !supportsHighlight || !range) return;
    try {
      CSS.highlights.set(HL_NAME, new Highlight(range.cloneRange()));
    } catch (_) {
      /* ignore */
    }
  }
  function clearHighlight() {
    if (supportsHighlight) {
      try {
        CSS.highlights.delete(HL_NAME);
      } catch (_) {
        /* ignore */
      }
    }
  }
  function maybeScroll(range) {
    if (!settings.autoScroll || !range) return;
    let rect;
    try {
      rect = range.getBoundingClientRect();
    } catch (_) {
      return;
    }
    const margin = 80;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (rect.top < margin || rect.bottom > vh - margin) {
      const el =
        range.startContainer.nodeType === Node.TEXT_NODE
          ? range.startContainer.parentElement
          : range.startContainer;
      if (el && el.scrollIntoView)
        el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  // ---- speaking ----
  function applyVoice(u) {
    u.rate = clamp(settings.rate, 0.1, 10, 1);
    u.pitch = clamp(settings.pitch, 0, 2, 1);
    u.volume = clamp(settings.volume, 0, 1, 1);
    const v = voiceByURI(settings.voiceURI) || bestVoice();
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    } else {
      u.lang = docLang;
    }
  }
  function clamp(n, min, max, fallback) {
    n = Number(n);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function speakCurrent() {
    if (!speaking) return;
    if (idx >= chunks.length) {
      finish();
      return;
    }
    const c = chunks[idx];
    const u = new SpeechSynthesisUtterance(c.text);
    applyVoice(u);
    u.onstart = () => {
      if (!speaking) return;
      highlightRange(c.range);
      maybeScroll(c.range);
      report();
    };
    u.onend = () => {
      if (!speaking) return;
      idx++;
      report();
      speakCurrent();
    };
    u.onerror = (e) => {
      if (!speaking) return;
      if (e && (e.error === "canceled" || e.error === "interrupted")) return;
      idx++;
      speakCurrent();
    };
    synth.speak(u);
  }

  function start(mode) {
    hardStop();
    chunks = buildChunks(mode);
    if (!chunks.length) {
      report("empty");
      return;
    }
    idx = 0;
    speaking = true;
    paused = false;
    report();
    // Chrome sometimes needs a beat after cancel() before speak().
    setTimeout(speakCurrent, 0);
  }

  // Start reading from a specific paragraph element (the per-paragraph button).
  function startFromBlock(block) {
    hardStop();
    chunks = buildChunks("page");
    if (!chunks.length) {
      report("empty");
      return;
    }
    let at = chunks.findIndex((c) => c.block === block);
    if (at < 0) {
      // block not in the chunk list (e.g. dynamic DOM) — start at the first
      // chunk that is at or after it in document order.
      at = chunks.findIndex(
        (c) =>
          c.block &&
          (c.block === block ||
            block.compareDocumentPosition(c.block) &
              Node.DOCUMENT_POSITION_FOLLOWING)
      );
    }
    idx = at < 0 ? 0 : at;
    speaking = true;
    paused = false;
    report();
    setTimeout(speakCurrent, 0);
  }

  function pause() {
    if (speaking && !paused) {
      synth.pause();
      paused = true;
      report();
    }
  }
  function resume() {
    if (speaking && paused) {
      synth.resume();
      paused = false;
      report();
    }
  }
  function toggle(mode) {
    if (!speaking) start(mode || "page");
    else if (paused) resume();
    else pause();
  }
  function hardStop() {
    speaking = false;
    paused = false;
    try {
      synth.cancel();
    } catch (_) {
      /* ignore */
    }
    clearHighlight();
  }
  function stop() {
    hardStop();
    idx = 0;
    chunks = [];
    report();
  }
  function finish() {
    speaking = false;
    paused = false;
    clearHighlight();
    report("done");
  }

  // Work around Chrome pausing long sessions: nudge resume if it stalls.
  setInterval(() => {
    if (speaking && !paused && synth.paused) {
      try {
        synth.resume();
      } catch (_) {
        /* ignore */
      }
    }
  }, 8000);

  // ---- state reporting ----
  function statusString() {
    if (speaking && paused) return "paused";
    if (speaking) return "playing";
    return "idle";
  }
  function stateObj(extra) {
    return {
      status: statusString(),
      index: Math.min(idx, chunks.length),
      total: chunks.length,
      note: extra || "",
    };
  }
  function report(extra) {
    try {
      chrome.runtime.sendMessage({ type: "RA_STATE", state: stateObj(extra) });
    } catch (_) {
      /* popup may be closed */
    }
  }

  // ---- per-paragraph "read from here" button ----
  // A single floating button follows the paragraph under the cursor, so we
  // never mutate page layout or manage one node per paragraph.
  let paraBtn = null;
  let hoverBlock = null;
  let btnVisible = false;
  let repositionRAF = 0;

  function ensureButton() {
    if (paraBtn) return paraBtn;
    const b = document.createElement("button");
    b.id = "readaloud-play-btn";
    b.type = "button";
    b.setAttribute("data-readaloud-ui", "");
    b.setAttribute("aria-label", "Read aloud from here");
    b.title = "Read aloud from here";
    b.textContent = "▶"; // ▶
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (hoverBlock) startFromBlock(hoverBlock);
    });
    (document.documentElement || document.body).appendChild(b);
    paraBtn = b;
    return b;
  }
  function showButton() {
    ensureButton();
    if (!btnVisible) {
      btnVisible = true;
      paraBtn.classList.add("ra-visible");
    }
  }
  // Keep the button around for a grace period after the cursor leaves a
  // paragraph, so there's time to travel to it and click.
  const HIDE_DELAY = 4000;
  let hideTimer = 0;
  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = 0;
    }
  }
  function scheduleHide() {
    if (!btnVisible || hideTimer) return;
    hideTimer = setTimeout(() => {
      hideTimer = 0;
      hideButton();
    }, HIDE_DELAY);
  }
  function hideButton() {
    cancelHide();
    if (btnVisible && paraBtn) {
      btnVisible = false;
      paraBtn.classList.remove("ra-visible");
    }
    hoverBlock = null;
  }
  function positionButton(block) {
    let r;
    try {
      r = block.getBoundingClientRect();
    } catch (_) {
      return hideButton();
    }
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.bottom < 4 || r.top > vh - 4) return hideButton();
    const size = 26;
    const gap = 8;
    const b = ensureButton();
    b.style.left = Math.max(4, r.left - size - gap) + "px";
    b.style.top = Math.max(4, Math.min(r.top + 1, vh - size - 4)) + "px";
  }

  // Resolve the outermost readable block for a hovered node (matches the
  // block that buildChunks() would emit, so "start from here" lines up).
  function readableBlockFor(target) {
    if (!target || !target.closest) return null;
    if (target.closest("[data-readaloud-ui]")) return null;
    const node = target.closest(BLOCK_SELECTOR);
    if (!node) return null;
    let outer = node;
    let a = node.parentElement;
    while (a) {
      if (a.matches && a.matches(BLOCK_SELECTOR)) outer = a;
      a = a.parentElement;
    }
    if (outer.closest(EXCLUDE_SELECTOR)) return null;
    if (!outer.textContent || !outer.textContent.trim()) return null;
    if (!isVisible(outer)) return null;
    const root = contentRoot();
    if (root && root !== document.body && root !== outer && !root.contains(outer))
      return null;
    return outer;
  }

  document.addEventListener(
    "mouseover",
    (e) => {
      if (!settings.paraButtons) return;
      const t = e.target;
      if (t === paraBtn || (t && t.closest && t.closest("[data-readaloud-ui]"))) {
        cancelHide(); // over our own UI — keep it up
        return;
      }
      const block = readableBlockFor(t);
      if (block) {
        cancelHide();
        if (block !== hoverBlock) {
          hoverBlock = block;
          positionButton(block);
        }
        showButton();
      } else {
        scheduleHide(); // linger before disappearing
      }
    },
    true
  );

  function onScrollResize() {
    if (!btnVisible || !hoverBlock || repositionRAF) return;
    repositionRAF = requestAnimationFrame(() => {
      repositionRAF = 0;
      if (hoverBlock) positionButton(hoverBlock);
    });
  }
  window.addEventListener("scroll", onScrollResize, {
    passive: true,
    capture: true,
  });
  window.addEventListener("resize", onScrollResize);
  // Cursor left the page (into browser chrome) — start the grace timer too.
  document.documentElement.addEventListener("mouseleave", scheduleHide);

  // ---- keyboard: Space stops reading ----
  function isEditableTarget(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    const role = el.getAttribute && el.getAttribute("role");
    return role === "textbox" || role === "searchbox";
  }
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.code !== "Space" && e.key !== " ") return;
      // Only intercept while actually reading; otherwise Space scrolls as usual.
      if (!speaking) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Never steal Space from a text field / editable area.
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement))
        return;
      e.preventDefault(); // don't also scroll the page
      e.stopPropagation();
      stop();
    },
    true
  );

  // ---- messages ----
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg && msg.type) {
      case "RA_READ":
        start(msg.mode || "page");
        break;
      case "RA_TOGGLE":
        toggle(msg.mode);
        break;
      case "RA_PAUSE":
        pause();
        break;
      case "RA_RESUME":
        resume();
        break;
      case "RA_STOP":
        stop();
        break;
      case "RA_GET_STATE":
        sendResponse(stateObj());
        return true;
      case "RA_PING":
        sendResponse({ ok: true });
        return true;
    }
  });

  // Stop speech if the user navigates away (SPA route changes, bfcache, etc.).
  window.addEventListener("pagehide", hardStop);
})();

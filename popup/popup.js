/* ReadAloud popup controller. */
(() => {
  "use strict";

  const DEFAULTS = {
    voiceURI: "",
    rate: 1,
    pitch: 1,
    volume: 1,
    autoScroll: true,
    highlight: true,
    paraButtons: true,
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    play: $("play"),
    playIcon: document.querySelector(".play-icon"),
    playLabel: document.querySelector(".play-label"),
    stop: $("stop"),
    modePage: $("mode-page"),
    modeSelection: $("mode-selection"),
    status: $("status"),
    bar: $("progress-bar"),
    voice: $("voice"),
    rate: $("rate"),
    rateVal: $("rate-val"),
    pitch: $("pitch"),
    pitchVal: $("pitch-val"),
    volume: $("volume"),
    volumeVal: $("volume-val"),
    highlight: $("highlight"),
    autoScroll: $("autoScroll"),
    paraButtons: $("paraButtons"),
    options: $("options"),
  };

  let mode = "page";
  let status = "idle"; // idle | playing | paused
  let tabId = null;
  let tabOk = true;

  // ---------- voices ----------
  const synth = window.speechSynthesis;

  function populateVoices(selectedURI) {
    const voices = (synth.getVoices() || []).slice();
    if (!voices.length) return false;
    voices.sort((a, b) => {
      const la = (a.lang || "").localeCompare(b.lang || "");
      return la !== 0 ? la : (a.name || "").localeCompare(b.name || "");
    });
    el.voice.innerHTML = "";
    const auto = document.createElement("option");
    auto.value = "";
    auto.textContent = "Auto (recommended)";
    el.voice.appendChild(auto);
    for (const v of voices) {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      const local = v.localService ? "" : " · online";
      opt.textContent = `${v.name} (${v.lang})${local}`;
      el.voice.appendChild(opt);
    }
    el.voice.value = selectedURI || "";
    return true;
  }

  // ---------- settings ----------
  function loadSettings() {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      el.rate.value = s.rate;
      el.pitch.value = s.pitch;
      el.volume.value = s.volume;
      el.highlight.checked = !!s.highlight;
      el.autoScroll.checked = !!s.autoScroll;
      el.paraButtons.checked = !!s.paraButtons;
      renderControlLabels();
      if (!populateVoices(s.voiceURI)) {
        synth.addEventListener(
          "voiceschanged",
          () => populateVoices(s.voiceURI),
          { once: true }
        );
      }
    });
  }

  function renderControlLabels() {
    el.rateVal.textContent = `${Number(el.rate.value).toFixed(1)}×`;
    el.pitchVal.textContent = Number(el.pitch.value).toFixed(1);
    el.volumeVal.textContent = `${Math.round(Number(el.volume.value) * 100)}%`;
  }

  function saveSetting(key, value) {
    chrome.storage.sync.set({ [key]: value });
  }

  // ---------- messaging ----------
  async function getTab() {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    return tab;
  }

  async function ensureTab() {
    if (tabId == null) return false;
    try {
      const res = await chrome.runtime.sendMessage({
        type: "RA_ENSURE",
        tabId,
      });
      return !!(res && res.ok);
    } catch (_) {
      return false;
    }
  }

  async function send(message) {
    if (tabId == null) return;
    const ok = await ensureTab();
    if (!ok) {
      tabOk = false;
      setStatus("This page can't be read (browser or store page).");
      updateButtons();
      return;
    }
    try {
      await chrome.tabs.sendMessage(tabId, message);
    } catch (_) {
      /* content will report state separately */
    }
  }

  async function refreshState() {
    if (tabId == null) return;
    try {
      const st = await chrome.tabs.sendMessage(tabId, {
        type: "RA_GET_STATE",
      });
      if (st) applyState(st);
    } catch (_) {
      // content script not there yet; that's fine, it'll inject on play
    }
  }

  // ---------- UI state ----------
  function applyState(st) {
    status = st.status || "idle";
    const total = st.total || 0;
    const index = st.index || 0;
    el.bar.style.width = total ? `${Math.round((index / total) * 100)}%` : "0%";

    if (st.note === "empty") {
      setStatus(
        mode === "selection"
          ? "No text selected — select some text first."
          : "Couldn't find readable text on this page."
      );
    } else if (status === "playing") {
      setStatus(total ? `Reading ${index + 1} of ${total}…` : "Reading…");
    } else if (status === "paused") {
      setStatus(`Paused at ${index + 1} of ${total}.`);
    } else if (st.note === "done") {
      setStatus("Finished.");
      el.bar.style.width = "100%";
    } else {
      setStatus("Ready.");
    }
    updateButtons();
  }

  function setStatus(text) {
    el.status.textContent = text;
  }

  function updateButtons() {
    const playing = status === "playing";
    const paused = status === "paused";
    el.playIcon.textContent = playing ? "⏸" : "▶";
    el.playLabel.textContent = playing ? "Pause" : paused ? "Resume" : "Read";
    el.stop.disabled = !(playing || paused) || !tabOk;
    el.play.disabled = !tabOk;
  }

  function setMode(next) {
    mode = next;
    const isPage = next === "page";
    el.modePage.classList.toggle("is-active", isPage);
    el.modeSelection.classList.toggle("is-active", !isPage);
    el.modePage.setAttribute("aria-selected", String(isPage));
    el.modeSelection.setAttribute("aria-selected", String(!isPage));
  }

  // ---------- events ----------
  el.play.addEventListener("click", () => {
    if (status === "playing") send({ type: "RA_PAUSE" });
    else if (status === "paused") send({ type: "RA_RESUME" });
    else send({ type: "RA_READ", mode });
  });
  el.stop.addEventListener("click", () => send({ type: "RA_STOP" }));
  el.modePage.addEventListener("click", () => setMode("page"));
  el.modeSelection.addEventListener("click", () => setMode("selection"));

  el.voice.addEventListener("change", () => saveSetting("voiceURI", el.voice.value));
  el.rate.addEventListener("input", () => {
    renderControlLabels();
    saveSetting("rate", Number(el.rate.value));
  });
  el.pitch.addEventListener("input", () => {
    renderControlLabels();
    saveSetting("pitch", Number(el.pitch.value));
  });
  el.volume.addEventListener("input", () => {
    renderControlLabels();
    saveSetting("volume", Number(el.volume.value));
  });
  el.highlight.addEventListener("change", () =>
    saveSetting("highlight", el.highlight.checked)
  );
  el.autoScroll.addEventListener("change", () =>
    saveSetting("autoScroll", el.autoScroll.checked)
  );
  el.paraButtons.addEventListener("change", () =>
    saveSetting("paraButtons", el.paraButtons.checked)
  );
  el.options.addEventListener("click", () => chrome.runtime.openOptionsPage());

  // Live updates from the content script while the popup is open.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "RA_STATE") applyState(msg.state);
  });

  // ---------- init ----------
  (async () => {
    loadSettings();
    const tab = await getTab();
    if (tab) {
      tabId = tab.id;
      const restricted =
        !tab.url ||
        /^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(
          tab.url
        );
      if (restricted) {
        tabOk = false;
        setStatus("This page can't be read (browser page).");
      }
    }
    updateButtons();
    if (tabOk) refreshState();
  })();
})();

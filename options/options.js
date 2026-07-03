/* ReadAloud options page. */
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
    voice: $("voice"),
    voiceNote: $("voice-note"),
    rate: $("rate"),
    rateVal: $("rate-val"),
    pitch: $("pitch"),
    pitchVal: $("pitch-val"),
    volume: $("volume"),
    volumeVal: $("volume-val"),
    highlight: $("highlight"),
    autoScroll: $("autoScroll"),
    paraButtons: $("paraButtons"),
    preview: $("preview"),
    saved: $("saved"),
  };

  const synth = window.speechSynthesis;
  let voices = [];

  function populateVoices(selectedURI) {
    voices = (synth.getVoices() || []).slice();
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
      opt.textContent = `${v.name} (${v.lang})${v.localService ? "" : " · online"}`;
      el.voice.appendChild(opt);
    }
    el.voice.value = selectedURI || "";
    el.voiceNote.textContent = `${voices.length} voice${
      voices.length === 1 ? "" : "s"
    } available from your system.`;
    return true;
  }

  function renderLabels() {
    el.rateVal.textContent = `${Number(el.rate.value).toFixed(1)}×`;
    el.pitchVal.textContent = Number(el.pitch.value).toFixed(1);
    el.volumeVal.textContent = `${Math.round(Number(el.volume.value) * 100)}%`;
  }

  let savedTimer = null;
  function flashSaved() {
    el.saved.textContent = "Saved ✓";
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => (el.saved.textContent = ""), 1400);
  }

  function save(partial) {
    chrome.storage.sync.set(partial, flashSaved);
  }

  function load() {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      el.rate.value = s.rate;
      el.pitch.value = s.pitch;
      el.volume.value = s.volume;
      el.highlight.checked = !!s.highlight;
      el.autoScroll.checked = !!s.autoScroll;
      el.paraButtons.checked = !!s.paraButtons;
      renderLabels();
      if (!populateVoices(s.voiceURI)) {
        synth.addEventListener(
          "voiceschanged",
          () => populateVoices(s.voiceURI),
          { once: true }
        );
      }
    });
  }

  el.voice.addEventListener("change", () => save({ voiceURI: el.voice.value }));
  el.rate.addEventListener("input", () => {
    renderLabels();
    save({ rate: Number(el.rate.value) });
  });
  el.pitch.addEventListener("input", () => {
    renderLabels();
    save({ pitch: Number(el.pitch.value) });
  });
  el.volume.addEventListener("input", () => {
    renderLabels();
    save({ volume: Number(el.volume.value) });
  });
  el.highlight.addEventListener("change", () =>
    save({ highlight: el.highlight.checked })
  );
  el.autoScroll.addEventListener("change", () =>
    save({ autoScroll: el.autoScroll.checked })
  );
  el.paraButtons.addEventListener("change", () =>
    save({ paraButtons: el.paraButtons.checked })
  );

  el.preview.addEventListener("click", () => {
    synth.cancel();
    const u = new SpeechSynthesisUtterance(
      "This is how ReadAloud will sound on your pages."
    );
    u.rate = Number(el.rate.value);
    u.pitch = Number(el.pitch.value);
    u.volume = Number(el.volume.value);
    const v = voices.find((x) => x.voiceURI === el.voice.value);
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    }
    synth.speak(u);
  });

  load();
})();

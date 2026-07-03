/*
 * ReadAloud background service worker.
 * Wires up context menus, keyboard commands, and default settings, and makes
 * sure the content script is present before sending it a command (covers tabs
 * that were already open when the extension was installed/updated).
 */

const DEFAULTS = {
  voiceURI: "",
  rate: 1,
  pitch: 1,
  volume: 1,
  autoScroll: true,
  highlight: true,
  paraButtons: true,
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(DEFAULTS, (v) => {
    chrome.storage.sync.set({ ...DEFAULTS, ...v });
  });

  chrome.contextMenus.create({
    id: "readaloud-selection",
    title: "Read selection aloud",
    contexts: ["selection"],
  });
  chrome.contextMenus.create({
    id: "readaloud-page",
    title: "Read this page aloud",
    contexts: ["page"],
  });
  chrome.contextMenus.create({
    id: "readaloud-stop",
    title: "Stop reading",
    contexts: ["all"],
  });
});

// Pages the extension can't run on.
function isRestricted(url) {
  return (
    !url ||
    /^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(url) ||
    /^https:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url)
  );
}

// Ensure content.js is running in `tabId`, then run `after()`.
async function ensureInjected(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "RA_PING" });
    return true;
  } catch (_) {
    // not there yet — inject on demand
  }
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["content.css"],
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    return true;
  } catch (e) {
    console.warn("ReadAloud: could not inject into tab", tabId, e);
    return false;
  }
}

async function sendToTab(tabId, message) {
  const ok = await ensureInjected(tabId);
  if (!ok) return;
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch (e) {
    console.warn("ReadAloud: message failed", e);
  }
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  return tab;
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || isRestricted(tab.url)) return;
  if (info.menuItemId === "readaloud-selection") {
    sendToTab(tab.id, { type: "RA_READ", mode: "selection" });
  } else if (info.menuItemId === "readaloud-page") {
    sendToTab(tab.id, { type: "RA_READ", mode: "page" });
  } else if (info.menuItemId === "readaloud-stop") {
    sendToTab(tab.id, { type: "RA_STOP" });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const tab = await activeTab();
  if (!tab || isRestricted(tab.url)) return;
  if (command === "toggle-read") {
    sendToTab(tab.id, { type: "RA_TOGGLE", mode: "page" });
  } else if (command === "stop-read") {
    sendToTab(tab.id, { type: "RA_STOP" });
  }
});

// Popup asks the worker to guarantee injection before it talks to a tab.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "RA_ENSURE" && typeof msg.tabId === "number") {
    ensureInjected(msg.tabId).then((ok) => sendResponse({ ok }));
    return true; // async response
  }
});

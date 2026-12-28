// Site adapter: encapsulates everything that differs per chat web app.
// New sites (Gemini, Perplexity, ...) only need another object with the same
// fields plus an entry in manifest.json.

// Fallback when a site exposes no known theme flag: judge the page background
// by its luminance, or the system preference if the background is transparent.
function isPageBackgroundDark() {
  for (const el of [document.body, document.documentElement]) {
    const rgba = getComputedStyle(el).backgroundColor.match(/^rgba?\((.+)\)$/);
    if (!rgba) continue;
    const [r, g, b, a = 1] = rgba[1].split(/[\s,/]+/).map(Number);
    if (a === 0) continue;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

// Message record with lazily read text. innerText forces a synchronous layout
// and gets slow in long chats, while most callers only need the elements – so
// it is read on first access and then kept as a snapshot.
function createMessage(el, contentEl, role) {
  let text;
  return {
    el,
    contentEl,
    role,
    get text() {
      if (text === undefined) text = contentEl.innerText.trim();
      return text;
    },
  };
}

const ADAPTERS = [
  {
    name: "chatgpt",
    hosts: ["chatgpt.com", "chat.openai.com"],

    // Returns all messages of the main chat in document order. Current markup:
    // one [data-turn-key] block per turn, holding a [data-user-message-bubble]
    // and a [data-chatgpt-assistant-response]. The older UI, which marks each
    // message with data-message-author-role, stays supported as a fallback.
    // ChatGPT virtualizes long chats, so only turns in the DOM are returned.
    getMessages() {
      const current = document.querySelectorAll(
        "[data-user-message-bubble], [data-chatgpt-assistant-response]"
      );
      if (current.length) {
        return Array.from(current).map((el) => {
          const isAssistant = el.hasAttribute("data-chatgpt-assistant-response");
          // Skip the screen-reader heading when the answer is a single block.
          const blocks = isAssistant
            ? el.querySelectorAll(
                '[data-markdown-text-style="assistant-message"]'
              )
            : [];
          const contentEl = blocks.length === 1 ? blocks[0] : el;
          return createMessage(el, contentEl, isAssistant ? "assistant" : "user");
        });
      }
      return Array.from(
        document.querySelectorAll("[data-message-author-role]")
      ).map((el) =>
        createMessage(
          el,
          el,
          el.getAttribute("data-message-author-role") === "assistant"
            ? "assistant"
            : "user"
        )
      );
    },

    // Copy button in the action toolbar of an assistant answer – the "?"
    // button is inserted next to it. The toolbar is a sibling of the answer, so
    // look it up via the turn. Labels are matched exactly, because "Copy
    // message", "Copy code" and "Copy table" buttons live in the same turn.
    getCopyButton(messageEl) {
      const labels = ["Copy", "Kopieren", "Antwort kopieren", "Copiar", "Copier"]
        .map((label) => `button[aria-label="${label}"]`)
        .join(", ");
      const currentTurn = messageEl.closest(
        "[data-talvt-turn-state], [data-turn-key]"
      );
      if (currentTurn) {
        const actions = currentTurn.querySelector(".turn-action-controls");
        if (!actions) return null; // still streaming
        // Copy is the first action, which also covers other UI languages.
        return (
          actions.querySelector(labels) ||
          actions.querySelector("button:not([data-askaside])")
        );
      }

      const turn =
        messageEl.closest("article") ||
        messageEl.closest('[data-testid^="conversation-turn"]') ||
        messageEl.parentElement;
      if (!turn) return null;
      return (
        turn.querySelector('button[data-testid="copy-turn-action-button"]') ||
        turn.querySelector(labels)
      );
    },

    // Element whose children change when new messages arrive (for the observer).
    // <body> rather than <main>, which can be replaced on in-app navigation.
    getObserverRoot() {
      return document.body;
    },

    // Stable key for the current conversation (for thread storage).
    getConversationKey() {
      const m = location.pathname.match(/\/c\/([\w-]+)/);
      return m ? m[1] : location.pathname;
    },

    // Dark-mode detection: data-theme on <html>, formerly a "dark"/"light"
    // class. The logged-out page sets neither, hence the background check.
    isDark() {
      const html = document.documentElement;
      const theme = html.getAttribute("data-theme");
      if (theme === "dark" || html.classList.contains("dark")) return true;
      if (theme === "light" || html.classList.contains("light")) return false;
      return isPageBackgroundDark();
    },
  },

  {
    name: "gemini",
    hosts: ["gemini.google.com"],

    // Gemini currently serves two UIs. Angular: each dialog turn is a
    // <div.conversation-container> with a <user-query> and a <model-response>.
    // React: both are <section data-test-id="..."> elements.
    getMessages() {
      return Array.from(
        document.querySelectorAll(
          "div.conversation-container user-query, " +
            "div.conversation-container model-response, " +
            'section[data-test-id="user-query"], ' +
            'section[data-test-id="model-response"]'
        )
      ).map((el) => {
        const isAssistant = el.matches(
          'model-response, [data-test-id="model-response"]'
        );
        const contentEl =
          (isAssistant &&
            el.querySelector(
              ".model-response-text, message-content, [data-model-response-turn-id]"
            )) ||
          el;
        return createMessage(el, contentEl, isAssistant ? "assistant" : "user");
      });
    },

    // Action toolbar in the footer of an answer. The Angular UI wraps each
    // action in a custom element (copy-button > gem-icon-button > button); the
    // styled <button> is returned so the "?" can inherit its native classes.
    getCopyButton(messageEl) {
      if (messageEl.matches("section")) {
        const copy = messageEl.querySelector(
          '[data-testid="response-copy-button"]'
        );
        return copy && (copy.closest("button") || copy.querySelector("button"));
      }
      return (
        messageEl.querySelector("copy-button button") ||
        messageEl.querySelector('[data-test-id="copy-button"] button') ||
        messageEl.querySelector(
          'button[aria-label="Copy"], button[aria-label="Copy response"], button[aria-label="Antwort kopieren"], button[aria-label="Kopieren"]'
        ) ||
        messageEl.querySelector("message-actions button") ||
        messageEl.querySelector(".response-container-footer button") ||
        messageEl.querySelector("button[mat-icon-button]")
      );
    },

    // Flex row that holds the action buttons (Regenerate, Copy, More). The "?"
    // is inserted here as a sibling of the copy button's cell so it lines up
    // with the native buttons instead of nesting inside the copy wrapper.
    getToolbar(messageEl) {
      return (
        messageEl.querySelector(".buttons-container-v2") ||
        messageEl.querySelector(".actions-container-v2") ||
        messageEl.querySelector("message-actions") ||
        messageEl.querySelector('[data-testid="chat-response-action-bar"]')
      );
    },

    // <body>, because the chat container differs between the two UIs.
    getObserverRoot() {
      return document.body;
    },

    getConversationKey() {
      const m = location.pathname.match(/\/app\/([\w-]+)/);
      return m ? m[1] : location.pathname;
    },

    // Gemini sets "dark-theme"/"light-theme" on <body> or <html>.
    isDark() {
      const b = document.body.classList;
      const h = document.documentElement.classList;
      if (b.contains("dark-theme") || h.contains("dark-theme")) return true;
      if (b.contains("light-theme") || h.contains("light-theme")) return false;
      return isPageBackgroundDark();
    },
  },

  {
    name: "perplexity",
    hosts: ["www.perplexity.ai", "perplexity.ai"],

    // Perplexity renders each answer body in <div data-renderer="lm"> (styled as
    // Tailwind ".prose") and each user question in a
    // <div class="group/query" role="heading" aria-level="1"> above it. We match
    // both in one querySelectorAll (document order → interleaved user/assistant)
    // and, for answers, climb to the block that also holds the copy button so
    // getCopyButton() and selection checks resolve within one turn. The action
    // toolbar (Share, Download, Copy, Rewrite, …) is a sibling row just below the
    // prose, inside that block.
    getMessages() {
      const out = [];
      const seen = new Set();
      const nodes = document.querySelectorAll(
        '[data-renderer="lm"], [role="heading"][aria-level="1"], .group\\/query'
      );
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        if (node.matches('[data-renderer="lm"]')) {
          let block = node;
          for (let i = 0; i < 12 && block.parentElement; i++) {
            block = block.parentElement;
            if (this.getCopyButton(block)) break;
          }
          out.push(createMessage(block, node, "assistant"));
        } else if (node.textContent.trim()) {
          // textContent, unlike innerText, doesn't force a layout.
          out.push(createMessage(node, node, "user"));
        }
      }
      return out;
    },

    // Copy button in the answer toolbar – the "?" is inserted next to it. Match
    // the localized aria-label first, then fall back to the button that wraps
    // the copy icon (<use xlink:href="#pplx-icon-copy">) for language safety.
    getCopyButton(messageEl) {
      const byLabel = messageEl.querySelector(
        'button[aria-label="Copy"], button[aria-label="Kopieren"], button[aria-label="Copiar"], button[aria-label="Copier"], button[aria-label="Copia"]'
      );
      if (byLabel) return byLabel;
      for (const b of messageEl.querySelectorAll("button")) {
        const use = b.querySelector("use");
        const href =
          use && (use.getAttribute("xlink:href") || use.getAttribute("href"));
        if (href && /copy/i.test(href)) return b;
      }
      return null;
    },

    getObserverRoot() {
      return document.querySelector("main") || document.body;
    },

    // Thread URL: https://www.perplexity.ai/search/<slug> (also /page/<slug>).
    getConversationKey() {
      const m = location.pathname.match(/\/(?:search|page)\/([\w-]+)/);
      return m ? m[1] : location.pathname;
    },

    // Perplexity uses Tailwind class-based dark mode, but the exact theme flag
    // varies; fall back to sampling the page background luminance so the panel
    // always matches regardless of how the theme is signalled.
    isDark() {
      const html = document.documentElement;
      if (html.classList.contains("dark")) return true;
      if (html.classList.contains("light")) return false;
      const attr =
        html.getAttribute("data-color-scheme") ||
        html.getAttribute("data-theme") ||
        document.body.getAttribute("data-color-scheme");
      if (attr === "dark") return true;
      if (attr === "light") return false;
      return isPageBackgroundDark();
    },
  },
];

function getAdapter() {
  return ADAPTERS.find((a) => a.hosts.includes(location.hostname)) || null;
}

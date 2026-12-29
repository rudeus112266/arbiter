(() => {
  "use strict";

  /* -------------------------------------------------------------------
     API and app locations (see config.js). The hrefs in the HTML already
     work under /welcome/ without JavaScript; this points them at the
     configured host when the page is hosted on its own.
  ------------------------------------------------------------------- */
  const { apiBase: API_BASE, appBase: APP_BASE } = window.ARBITER_CONFIG;

  document.querySelectorAll("[data-app-path]").forEach((link) => {
    if (APP_BASE) link.href = `${APP_BASE}/${link.dataset.appPath}`;
  });
  document.querySelectorAll("[data-needs-app]").forEach((el) => {
    el.hidden = !APP_BASE;
  });
  const exampleApiBase = document.getElementById("example-api-base");
  if (exampleApiBase && API_BASE) exampleApiBase.textContent = API_BASE;

  /* -------------------------------------------------------------------
     Mobile nav toggle
  ------------------------------------------------------------------- */
  const navToggle = document.getElementById("nav-toggle");
  const nav = document.getElementById("primary-nav");

  function closeNav() {
    nav.classList.remove("is-open");
    navToggle.setAttribute("aria-expanded", "false");
  }

  if (navToggle && nav) {
    navToggle.addEventListener("click", () => {
      const isOpen = nav.classList.toggle("is-open");
      navToggle.setAttribute("aria-expanded", String(isOpen));
    });

    nav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeNav);
    });

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && nav.classList.contains("is-open")) {
        closeNav();
        navToggle.focus();
      }
    });

    document.addEventListener("click", (evt) => {
      if (!nav.classList.contains("is-open")) return;
      if (nav.contains(evt.target) || navToggle.contains(evt.target)) return;
      closeNav();
    });
  }

  /* -------------------------------------------------------------------
     Scroll-reveal — pure progressive enhancement. Content is visible by
     default (see .reveal in CSS); we only opt INTO the hidden-until-
     visible animation once we know IntersectionObserver exists and the
     user hasn't asked for reduced motion.
  ------------------------------------------------------------------- */
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if ("IntersectionObserver" in window && !prefersReducedMotion) {
    document.documentElement.classList.add("js-reveal-ready");

    const revealEls = document.querySelectorAll(".reveal");

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -40px 0px" },
    );

    revealEls.forEach((el) => observer.observe(el));

    // Safety net: IntersectionObserver normally fires reliably as a user
    // scrolls, but anything that can capture/render the page without a
    // real scroll (full-page screenshot tools, some prerendering/print
    // paths) can bypass it entirely — which would leave real content
    // permanently invisible. That's an unacceptable failure mode for a
    // page whose entire job is to be read, so force everything visible
    // shortly after load regardless of intersection state. Scrolling to
    // content within that window still gets the nice animate-in; anything
    // else just becomes visible a beat later instead of never.
    window.setTimeout(() => {
      revealEls.forEach((el) => el.classList.add("is-visible"));
      observer.disconnect();
    }, 2500);
  }

  /* -------------------------------------------------------------------
     Copy-to-clipboard on code snippets — genuinely useful for a
     developer-facing page, not decorative. Injected via JS so the
     snippet degrades to plain, manually-selectable text if this fails.
  ------------------------------------------------------------------- */
  document.querySelectorAll(".terminal").forEach((terminal) => {
    const bar = terminal.querySelector(".terminal-bar");
    const codeEl = terminal.querySelector("code");
    if (!bar || !codeEl || !navigator.clipboard) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-btn";
    button.textContent = "Copy";
    button.setAttribute("aria-label", "Copy code to clipboard");
    bar.appendChild(button);

    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(codeEl.textContent.trim());
        button.textContent = "Copied";
        button.classList.add("copy-btn-done");
      } catch (err) {
        button.textContent = "Press ⌘/Ctrl+C";
      }
      setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("copy-btn-done");
      }, 2000);
    });
  });

  /* -------------------------------------------------------------------
     "Try it" widget: a real call to the backend's free sandbox endpoint.
     The sandbox returns either a simulated result or, when the server has
     an AI key, one AI draft. It never reaches human verifiers, so every
     result is labelled with what actually produced it.
  ------------------------------------------------------------------- */
  const REQUEST_TIMEOUT_MS = 10_000;
  const RESULT_TIMEOUT_MS = 60_000; // the backend may retry a slow AI draft for ~45s
  const POLL_INTERVAL_MS = 400;

  const MESSAGES = {
    disconnected: "The live demo is not connected to this page yet.",
    rateLimited: "Too many demo questions from your network. Wait a minute, then ask again.",
    rejected: "The demo could not accept that question. Try a shorter or simpler one.",
    down: "The demo is not responding right now. Try again in a few minutes.",
    timeout: "The demo took too long to answer. Try asking again.",
  };

  const tryItForm = document.getElementById("try-it-form");
  const tryItInput = document.getElementById("try-it-input");
  const tryItResult = document.getElementById("try-it-result");
  const tryItSubmit = document.getElementById("try-it-submit");

  document.querySelectorAll('a[href="#try-it-input"]').forEach((link) => {
    link.addEventListener("click", (evt) => {
      evt.preventDefault();
      tryItForm.scrollIntoView({ block: "center" });
      tryItInput.focus({ preventScroll: true });
    });
  });

  class DemoError extends Error {
    constructor(kind) {
      super(kind);
      this.kind = kind;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Fetches JSON or throws a DemoError. A proxy or a stopped host answers
   * with HTML, so a body that isn't a JSON object counts as down. */
  async function requestJson(path, options = {}) {
    let res;
    let body;
    try {
      res = await fetch(`${API_BASE}${path}`, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      body = await res.json().catch((err) => {
        if (err.name === "TimeoutError") throw err;
        return null;
      });
    } catch (err) {
      throw new DemoError(err.name === "TimeoutError" ? "timeout" : "down");
    }
    if (res.status === 429) throw new DemoError("rateLimited");
    if (res.status === 400) throw new DemoError("rejected");
    if (!res.ok || !body || typeof body !== "object") throw new DemoError("down");
    return body;
  }

  async function askDemo(question) {
    const { statusUrl } = await requestJson("/oracle/sandbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    if (typeof statusUrl !== "string" || !statusUrl.startsWith("/oracle/")) throw new DemoError("down");

    const deadline = Date.now() + RESULT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const job = await requestJson(statusUrl);
      if (job.status === "settled") return job;
      await sleep(POLL_INTERVAL_MS);
    }
    throw new DemoError("timeout");
  }

  /** What to show for a settled sandbox job. */
  function describeResult(job) {
    if (job.outcome !== "resolved") {
      return {
        state: "refunded",
        status: "Simulated refund",
        note: `Reason: ${job.reason || "the answers did not agree"}. With a paid question, your full payment would go back to you.`,
      };
    }
    if (job.reconciliationMethod === "llm-draft") {
      const confidence = typeof job.confidence === "number" ? ` It rates its own confidence at ${Math.round(job.confidence * 100)}%.` : "";
      return {
        state: "resolved",
        status: "AI draft",
        answer: job.answer,
        note: `Written by one AI model and not checked by a person.${confidence}`,
      };
    }
    return {
      state: "resolved",
      status: "Simulated result",
      answer: job.answer,
      note: "This is placeholder text that shows how a result comes back. Nobody researched your question.",
    };
  }

  function addText(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    tryItResult.appendChild(el);
    return el;
  }

  function showResult({ state, status, answer, note }) {
    tryItResult.className = `try-it-result is-${state}`;
    tryItResult.replaceChildren();
    addText("span", "try-it-status", status);
    if (answer) addText("p", "try-it-answer", answer);
    if (note) addText("p", "try-it-note", note);
    if ((state === "resolved" || state === "refunded") && APP_BASE) {
      addText("a", "try-it-next", "Ask human verifiers in the app").href = `${APP_BASE}/dashboard.html`;
    }
    // Typing cancels the jump from "Try the free demo" half way, and on a phone
    // the result starts below the fold.
    tryItResult.scrollIntoView({ block: "nearest" });
  }

  if (tryItForm) {
    tryItForm.addEventListener("submit", async (evt) => {
      evt.preventDefault();
      if (tryItSubmit.disabled) return;
      const question = tryItInput.value.trim();
      if (!question) {
        showResult({ state: "error", status: "Type a question first." });
        tryItInput.focus();
        return;
      }
      if (!API_BASE) {
        showResult({ state: "error", status: MESSAGES.disconnected });
        return;
      }

      tryItSubmit.disabled = true;
      showResult({ state: "loading", status: "Getting a demo answer…" });
      try {
        showResult(describeResult(await askDemo(question)));
      } catch (err) {
        showResult({ state: "error", status: MESSAGES[err.kind] || MESSAGES.down });
      } finally {
        tryItSubmit.disabled = false;
      }
    });
  }

  /* -------------------------------------------------------------------
     Live platform stats: real settlements only. The line stays hidden if
     the API can't be reached.
  ------------------------------------------------------------------- */
  const instantNote = document.getElementById("instant-note");
  if (instantNote && API_BASE) {
    fetch(`${API_BASE}/config`)
      .then((res) => (res.ok ? res.json() : {}))
      .then((config) => {
        if (config.instantAvailable === false) instantNote.hidden = false;
      })
      .catch(() => {
        /* stays hidden */
      });
  }

  const trustLive = document.getElementById("trust-live");
  if (trustLive && API_BASE) {
    fetch(`${API_BASE}/stats`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
      .then((stats) => {
        if (![stats.totalResolved, stats.totalRefunded, stats.onlineWorkers].every(Number.isInteger)) return;
        trustLive.textContent = `Live: ${stats.totalResolved} resolved · ${stats.totalRefunded} refunded · ${stats.onlineWorkers} verifiers online right now`;
        trustLive.classList.add("is-visible");
      })
      .catch(() => {
        /* stays hidden */
      });
  }
})();

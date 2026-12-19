// Restore old Subscriptions page
//
// Replaces YouTube's "Latest / Most relevant" subscriptions layout with ONE
// list of videos, newest first. It never edits YouTube's own elements: it reads
// the videos YouTube has rendered, then shows them in its own pane on top of
// the page. To load more videos it scrolls the page underneath, the same way
// YouTube's own infinite scroll does.
//
// Debugging: click "Debug" in the pane header (or add ?chronoDebug to the URL).
// Console lines are prefixed with [chrono].

(() => {
  "use strict";

  const PATH = "/feed/subscriptions";
  const FIRST_LOAD_TARGET = 60;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem(k);
        return v === null ? d : v;
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };

  const state = {
    active: false,
    browse: null,
    root: null,
    grid: null,
    head: {},
    dbg: null,
    videos: new Map(), // id -> video record
    cards: new Map(), // id -> card element
    seq: 0,
    order: "",
    loading: false,
    done: false,
    rounds: 0,
    stats: {},
    observer: null,
    timers: [],
    debounce: null,
    debug:
      store.get("chronoDebug", "0") === "1" || /[?&]chronoDebug\b/.test(location.search),
    view: store.get("chronoView", "grid"),
    pageSize: Number(store.get("chronoPage", "48")) || 48,
    minW: Number(store.get("chronoMinW", "300")) || 300,
    limit: 0, // how many videos are shown; "Show more" / "Show less" change it
    menu: null,
    foot: null,
    onKey: null,
  };

  const log = (...a) => state.debug && console.log("[chrono]", ...a);

  // ---------------------------------------------------------------- parsing

  // Relative-age words in English and Hungarian. Add your language here.
  const UNITS = [
    [1, "seconds?|secs?|másodperc\\p{L}*"],
    [60, "minutes?|mins?|perc\\p{L}*"],
    [3600, "hours?|hrs?|[óo]r[aá]\\p{L}*"],
    [86400, "days?|nap\\p{L}*"],
    [604800, "weeks?|wks?|h[eé]t\\p{L}*"],
    [2592000, "months?|mos?|h[óo]nap\\p{L}*"],
    [31536000, "years?|yrs?|[eé]v\\p{L}*"],
  ].map(([secs, words]) => [secs, new RegExp(`(\\d+)\\s*(?:${words})(?![\\p{L}\\d])`, "iu")]);

  const LIVE_RE = /\bwatching\b|nézi|\blive now\b/i;
  const UPCOMING_RE = /\b(scheduled|premieres?|waiting)\b|várakoz|tervezett|premier/i;
  const DURATION_RE = /^\d{1,2}(:\d{2}){1,2}$/;

  function parseAge(line) {
    for (const [secs, re] of UNITS) {
      const m = re.exec(line);
      if (m) {
        return { seconds: Number(m[1]) * secs, label: m[0] };
      }
    }
    return null;
  }

  function textLines(node) {
    const out = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.nodeValue.replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    }
    return out;
  }

  function pickTitle(node, id) {
    const direct = node.querySelector("#video-title, .yt-lockup-metadata-view-model__title, h3");
    if (direct) {
      const t = (direct.getAttribute("title") || direct.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (t) return t;
    }
    let best = "";
    for (const a of node.querySelectorAll(`a[href*="v=${id}"]`)) {
      const s = (a.getAttribute("title") || a.textContent || "").replace(/\s+/g, " ").trim();
      if (s && !DURATION_RE.test(s) && s.length > best.length) best = s;
    }
    return best;
  }

  function pickChannel(node) {
    const links = node.querySelectorAll(
      'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'
    );
    for (const a of links) {
      const name = (a.textContent || "").replace(/\s+/g, " ").trim();
      if (name) return { name, href: a.getAttribute("href"), anchor: a };
    }
    return { name: "", href: "", anchor: null };
  }

  // ------------------------------------------------------------------- scan

  function scan() {
    const t0 = performance.now();
    const browse = state.browse;
    let selector = "ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer";
    let nodes = browse.querySelectorAll(selector);
    if (!nodes.length) {
      selector = "yt-lockup-view-model";
      nodes = browse.querySelectorAll(selector);
    }
    const s = {
      selector,
      nodes: nodes.length,
      shorts: 0,
      noId: 0,
      noAge: 0,
      upcoming: 0,
      added: 0,
      samples: [],
      firstNodes: [...nodes].slice(0, 2),
    };

    for (const node of nodes) {
      const link = node.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
      if (!link) {
        s.noId++;
        continue;
      }
      const href = link.getAttribute("href") || "";
      if (href.startsWith("/shorts/")) {
        s.shorts++;
        continue;
      }
      let id = null;
      try {
        id = new URL(href, location.origin).searchParams.get("v");
      } catch {}
      if (!id) {
        s.noId++;
        continue;
      }

      const known = state.videos.get(id);
      if (known) {
        known.anchor = link; // keep the live element for click-through
        continue;
      }

      const lines = textLines(node);
      const title = pickTitle(node, id);
      let age = null;
      let live = false;
      for (const line of lines) {
        if (line === title || (title && title.includes(line))) continue;
        age = parseAge(line);
        if (age) break;
      }
      if (!age) {
        const joined = lines.join(" | ");
        if (LIVE_RE.test(joined)) {
          live = true;
        } else if (UPCOMING_RE.test(joined)) {
          s.upcoming++;
          continue;
        } else {
          s.noAge++;
          if (s.samples.length < 3) s.samples.push({ title, lines: lines.slice(0, 12) });
          continue;
        }
      }

      const ch = pickChannel(node);
      state.videos.set(id, {
        id,
        href: "/watch?v=" + id,
        title: title || id,
        channel: ch.name,
        channelHref: ch.href,
        channelAnchor: ch.anchor,
        duration: lines.find((l) => DURATION_RE.test(l)) || "",
        live,
        ts: Date.now() - (age ? age.seconds * 1000 : 0),
        seq: state.seq++,
        anchor: link,
      });
      s.added++;
    }

    s.ms = Math.round(performance.now() - t0);
    state.stats = s;
    log("scan", { ...s, firstNodes: undefined, total: state.videos.size });
    return s.added;
  }

  // ----------------------------------------------------------------- render

  function fmtAge(v) {
    if (v.live) return "Live now";
    const s = Math.max(0, (Date.now() - v.ts) / 1000);
    const plural = (n, u) => `${n} ${u}${n === 1 ? "" : "s"} ago`;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
    if (s < 604800) return plural(Math.floor(s / 86400), "day");
    if (s < 2592000) return plural(Math.floor(s / 604800), "week");
    if (s < 31536000) return plural(Math.floor(s / 2592000), "month");
    return plural(Math.floor(s / 31536000), "year");
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function makeCard(v) {
    const card = el("article", "chrono-card");

    const thumb = el("a", "chrono-thumb");
    thumb.href = v.href;
    thumb.dataset.id = v.id;
    thumb.dataset.kind = "video";
    const img = el("img");
    img.src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`;
    img.loading = "lazy";
    img.alt = "";
    thumb.append(img);
    if (v.live) thumb.append(el("span", "chrono-dur chrono-live", "LIVE"));
    else if (v.duration) thumb.append(el("span", "chrono-dur", v.duration));

    const meta = el("div", "chrono-meta");
    const title = el("a", "chrono-title", v.title);
    title.href = v.href;
    title.title = v.title;
    title.dataset.id = v.id;
    title.dataset.kind = "video";
    meta.append(title);

    if (v.channel) {
      let ch;
      if (v.channelHref) {
        ch = el("a", "chrono-channel", v.channel);
        ch.href = v.channelHref;
        ch.dataset.id = v.id;
        ch.dataset.kind = "channel";
      } else {
        ch = el("span", "chrono-channel", v.channel);
      }
      meta.append(ch);
    }

    const age = el("div", "chrono-age", fmtAge(v));
    age.title = "≈ " + new Date(v.ts).toLocaleString();
    meta.append(age);

    card.append(thumb, meta);
    card._age = age;
    card._v = v;
    state.cards.set(v.id, card);
    return card;
  }

  function sortedVideos() {
    return [...state.videos.values()].sort((a, b) => b.ts - a.ts || a.seq - b.seq);
  }

  function render() {
    const all = sortedVideos();
    const list = all.slice(0, state.limit);
    const key = list.map((v) => v.id).join(",");
    if (key !== state.order) {
      state.order = key;
      // Existing cards are reused, so thumbnails are never re-fetched.
      state.grid.replaceChildren(...list.map((v) => state.cards.get(v.id) || makeCard(v)));
    }
    state.head.count.textContent =
      list.length < all.length ? `${list.length} of ${all.length} videos` : `${all.length} videos`;

    const f = state.foot;
    f.less.hidden = list.length <= state.pageSize;
    f.more.disabled = state.loading;
    f.more.textContent = state.loading ? "Loading…" : "Show more";
    f.msg.textContent = state.loading
      ? "Loading more videos…"
      : state.done && list.length >= all.length
      ? "That's everything YouTube has loaded. “Show more” checks again."
      : "";
    renderDebug();
  }

  function renderDebug() {
    state.head.copy.hidden = !state.debug;
    state.dbg.hidden = !state.debug;
    state.menu.debug.checked = state.debug;
    if (!state.debug) return;
    const s = state.stats;
    const lines = [
      `selector            ${s.selector}`,
      `items in YouTube DOM ${s.nodes}`,
      `videos in list       ${state.videos.size}`,
      `skipped: shorts ${s.shorts}, no id ${s.noId}, no age label ${s.noAge}, upcoming ${s.upcoming}`,
      `load rounds ${state.rounds}, loading ${state.loading}, finished ${state.done}, last scan ${s.ms} ms`,
    ];
    for (const smp of s.samples || []) {
      lines.push("", `UNPARSED: ${smp.title}`, ...smp.lines.map((l) => `   | ${l}`));
    }
    state.dbg.textContent = lines.join("\n");
  }

  function refreshAges() {
    for (const card of state.cards.values()) card._age.textContent = fmtAge(card._v);
  }

  function scanAndRender() {
    if (!state.active || !state.browse) return;
    scan();
    render();
  }

  // ---------------------------------------------------------------- loading

  function clickShowMore() {
    const re = /^(show more|több megjelenítése|többet mutat)$/i;
    let n = 0;
    for (const b of state.browse.querySelectorAll("button")) {
      const t = (b.textContent || "").replace(/\s+/g, " ").trim();
      if (re.test(t)) {
        b.click();
        n++;
      }
    }
    if (n) log("clicked Show more x" + n);
  }

  async function loadMore(rounds = 4) {
    if (state.loading || !state.active) return;
    state.loading = true;
    state.done = false;
    render();
    let stagnant = 0;
    try {
      for (let i = 0; i < rounds && state.active; i++) {
        const before = state.videos.size;
        clickShowMore();
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(1000);
        scanAndRender();
        state.rounds++;
        if (state.videos.size === before) {
          if (++stagnant >= 2) {
            state.done = true;
            break;
          }
        } else {
          stagnant = 0;
        }
      }
    } finally {
      state.loading = false;
      window.scrollTo(0, 0);
      if (state.active) render();
    }
  }

  function showMore() {
    state.limit += state.pageSize;
    if (state.videos.size < state.limit) {
      state.done = false;
      loadMore(4); // renders as soon as it starts
    } else {
      render();
    }
  }

  function showLess() {
    state.limit = state.pageSize;
    render();
    state.root.scrollTo({ top: 0 });
  }

  async function kickoff() {
    // Wait for YouTube to render its first items.
    for (let i = 0; i < 40 && state.active && !state.videos.size; i++) {
      await sleep(250);
      scanAndRender();
    }
    for (let i = 0; i < 6 && state.active; i++) {
      if (state.videos.size >= FIRST_LOAD_TARGET || state.done) break;
      await loadMore(3);
    }
  }

  // --------------------------------------------------------------------- UI

  const CSS = `
.chrono-root{position:fixed;right:0;bottom:0;z-index:1500;overflow-y:auto;overscroll-behavior:contain;
  background:var(--yt-spec-base-background,#0f0f0f);color:var(--yt-spec-text-primary,#f1f1f1);
  font:14px/1.4 Roboto,Arial,sans-serif;box-sizing:border-box}
.chrono-head{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:12px;padding:12px 24px;
  background:var(--yt-spec-base-background,#0f0f0f);border-bottom:1px solid var(--yt-spec-10-percent-layer,#ffffff1a)}
.chrono-head h1{margin:0;font-size:20px;font-weight:700}
.chrono-sub,.chrono-count{color:var(--yt-spec-text-secondary,#aaa)}
.chrono-spacer{flex:1}
.chrono-btn{font:inherit;color:inherit;background:var(--yt-spec-badge-chip-background,#ffffff1a);border:0;
  border-radius:18px;padding:6px 14px;cursor:pointer}
.chrono-btn:hover{background:var(--yt-spec-button-chip-background-hover,#ffffff33)}
.chrono-btn.on{background:var(--yt-spec-text-primary,#f1f1f1);color:var(--yt-spec-base-background,#0f0f0f)}
.chrono-btn:disabled{opacity:.6;cursor:default}
.chrono-debug{margin:0;padding:12px 24px;font:12px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;
  background:#00000040;border-bottom:1px solid #ffffff1a}
.chrono-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--chrono-min,300px),1fr));gap:24px 16px;padding:20px 24px}
.chrono-card{min-width:0}
.chrono-thumb{position:relative;display:block;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:#272727}
.chrono-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.chrono-dur{position:absolute;right:6px;bottom:6px;background:#000c;color:#fff;font-size:12px;font-weight:500;
  padding:1px 4px;border-radius:4px}
.chrono-live{background:#cc0000}
.chrono-meta{padding:10px 4px 0}
.chrono-title{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  font-size:16px;font-weight:500;line-height:22px;color:inherit;text-decoration:none}
.chrono-channel{display:block;margin-top:4px;color:var(--yt-spec-text-secondary,#aaa);text-decoration:none;font-size:14px}
a.chrono-channel:hover{color:var(--yt-spec-text-primary,#f1f1f1)}
.chrono-age{color:var(--yt-spec-text-secondary,#aaa);font-size:14px}
.chrono-foot{padding:8px 24px 40px;text-align:center}
.chrono-footmsg{min-height:20px;color:var(--yt-spec-text-secondary,#aaa)}
.chrono-footbtns{display:flex;gap:12px;justify-content:center;margin-top:8px}
.chrono-root[data-view=list] .chrono-grid{grid-template-columns:1fr;max-width:1100px;gap:16px}
.chrono-root[data-view=list] .chrono-card{display:flex;gap:16px}
.chrono-root[data-view=list] .chrono-thumb{flex:0 0 calc(var(--chrono-min,300px)*1.2);
  width:calc(var(--chrono-min,300px)*1.2);max-width:40vw}
.chrono-root[data-view=list] .chrono-meta{padding-top:0}
.chrono-menu{position:absolute;right:24px;top:calc(100% + 6px);z-index:5;min-width:300px;padding:14px 16px;
  border-radius:12px;background:var(--yt-spec-menu-background,#282828);box-shadow:0 8px 28px #0009;
  display:flex;flex-direction:column;gap:12px}
.chrono-menu[hidden]{display:none}
.chrono-row{display:flex;align-items:center;gap:10px}
.chrono-row>span:first-child{flex:0 0 100px}
.chrono-row input[type=range]{flex:1;min-width:0}
.chrono-row select{flex:1;font:inherit;color:inherit;background:var(--yt-spec-badge-chip-background,#ffffff1a);
  border:0;border-radius:8px;padding:4px 8px}
.chrono-row select option{background:var(--yt-spec-menu-background,#282828);color:var(--yt-spec-text-primary,#f1f1f1)}
.chrono-val{flex:0 0 54px;text-align:right;color:var(--yt-spec-text-secondary,#aaa)}
`;

  function buildMenu(root, gear) {
    const menu = el("div", "chrono-menu");
    menu.hidden = true;

    const row = (label, ...controls) => {
      const r = el("label", "chrono-row");
      r.append(el("span", "", label), ...controls);
      return r;
    };
    const select = (options) => {
      const s = el("select");
      for (const [value, text] of options) {
        const o = el("option", "", text);
        o.value = String(value);
        s.append(o);
      }
      return s;
    };

    const size = el("input");
    size.type = "range";
    size.min = "200";
    size.max = "520";
    size.step = "20";
    const sizeVal = el("span", "chrono-val");
    const layout = select([["grid", "Grid"], ["list", "List"]]);
    const page = select([24, 48, 96, 200].map((n) => [n, String(n)]));
    const debug = el("input");
    debug.type = "checkbox";
    const reset = el("button", "chrono-btn", "Reset to defaults");

    const apply = () => {
      root.dataset.view = state.view;
      root.style.setProperty("--chrono-min", state.minW + "px");
      size.value = String(state.minW);
      sizeVal.textContent = state.minW + " px";
      layout.value = state.view;
      page.value = String(state.pageSize);
      debug.checked = state.debug;
    };

    size.addEventListener("input", () => {
      state.minW = Number(size.value);
      store.set("chronoMinW", String(state.minW));
      apply();
    });
    layout.addEventListener("change", () => {
      state.view = layout.value;
      store.set("chronoView", state.view);
      apply();
    });
    page.addEventListener("change", () => {
      state.pageSize = Number(page.value);
      state.limit = state.pageSize;
      store.set("chronoPage", String(state.pageSize));
      render();
    });
    debug.addEventListener("change", () => {
      state.debug = debug.checked;
      store.set("chronoDebug", state.debug ? "1" : "0");
      render();
    });
    reset.addEventListener("click", () => {
      state.minW = 300;
      state.view = "grid";
      state.pageSize = state.limit = 48;
      store.set("chronoMinW", "300");
      store.set("chronoView", "grid");
      store.set("chronoPage", "48");
      apply();
      render();
    });

    gear.addEventListener("click", () => {
      menu.hidden = !menu.hidden;
    });
    // Close on outside click or Escape.
    root.addEventListener("click", (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !gear.contains(e.target)) menu.hidden = true;
    });
    state.onKey = (e) => {
      if (e.key === "Escape") menu.hidden = true;
    };
    window.addEventListener("keydown", state.onKey);

    menu.append(
      row("Card size", size, sizeVal),
      row("Layout", layout),
      row("Videos per page", page),
      row("Debug panel", debug),
      reset
    );
    apply();
    return { el: menu, debug };
  }

  function buildUI() {
    if (!document.getElementById("chrono-style")) {
      const style = el("style");
      style.id = "chrono-style";
      style.textContent = CSS;
      document.head.append(style);
    }

    const root = el("div", "chrono-root");
    root.dataset.view = state.view;

    const head = el("header", "chrono-head");
    const h1 = el("h1", "", "Subscriptions");
    const sub = el("span", "chrono-sub", "newest first");
    const count = el("span", "chrono-count", "");
    const spacer = el("span", "chrono-spacer");
    const copy = el("button", "chrono-btn", "Copy DOM sample");
    copy.hidden = true;
    const gear = el("button", "chrono-btn", "⚙ Settings");
    gear.title = "Settings";
    const menu = buildMenu(root, gear);
    head.append(h1, sub, count, spacer, copy, gear, menu.el);

    const dbg = el("pre", "chrono-debug");
    dbg.hidden = true;
    const grid = el("main", "chrono-grid");
    const foot = el("div", "chrono-foot");
    const footMsg = el("div", "chrono-footmsg");
    const less = el("button", "chrono-btn", "Show less");
    const more = el("button", "chrono-btn", "Show more");
    const footBtns = el("div", "chrono-footbtns");
    footBtns.append(less, more);
    foot.append(footMsg, footBtns);
    more.addEventListener("click", showMore);
    less.addEventListener("click", showLess);

    root.append(head, dbg, grid, foot);

    copy.addEventListener("click", async () => {
      const sample = (state.stats.firstNodes || [])
        .map((n) => n.outerHTML.slice(0, 20000))
        .join("\n\n<!-- next item -->\n\n");
      try {
        await navigator.clipboard.writeText(sample || "(no items found)");
        copy.textContent = "Copied!";
      } catch {
        copy.textContent = "Copy failed";
      }
      setTimeout(() => (copy.textContent = "Copy DOM sample"), 1500);
    });
    root.addEventListener("click", onClick);
    root.addEventListener(
      "scroll",
      () => {
        if (!state.loading && root.scrollTop + root.clientHeight > root.scrollHeight - 900) {
          if (state.limit < state.videos.size || !state.done) showMore();
        }
      },
      { passive: true }
    );

    state.root = root;
    state.grid = grid;
    state.dbg = dbg;
    state.foot = { msg: footMsg, more, less };
    state.menu = menu;
    state.head = { count, copy };
    document.body.append(root);
  }

  // Clicks are routed through YouTube's own links so navigation stays in-page.
  function onClick(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest("a[data-id]");
    if (!a) return;
    const v = state.videos.get(a.dataset.id);
    if (!v) return;
    const orig = a.dataset.kind === "channel" ? v.channelAnchor : v.anchor;
    if (orig && orig.isConnected) {
      e.preventDefault();
      orig.click();
    }
  }

  function place() {
    if (!state.root || !state.browse) return;
    if (!state.browse.isConnected) {
      teardown();
      return;
    }
    const mh = document.querySelector("#masthead-container, ytd-masthead");
    const top = mh ? Math.round(mh.getBoundingClientRect().bottom) : 56;
    const left = Math.round(state.browse.getBoundingClientRect().left);
    state.root.style.top = Math.max(top, 0) + "px";
    state.root.style.left = Math.max(left, 0) + "px";
  }

  // -------------------------------------------------------------- lifecycle

  function start(browse) {
    state.active = true;
    state.browse = browse;
    state.videos.clear();
    state.cards.clear();
    state.order = "";
    state.seq = 0;
    state.rounds = 0;
    state.done = false;
    state.loading = false;
    state.stats = {};
    state.limit = state.pageSize;
    buildUI();
    place();

    state.observer = new MutationObserver(() => {
      clearTimeout(state.debounce);
      state.debounce = setTimeout(scanAndRender, 500);
    });
    state.observer.observe(browse, { childList: true, subtree: true });
    state.timers.push(setInterval(place, 500), setInterval(refreshAges, 60000));

    scanAndRender();
    kickoff();
  }

  function teardown() {
    if (!state.active) return;
    state.active = false;
    state.observer && state.observer.disconnect();
    clearTimeout(state.debounce);
    state.timers.forEach(clearInterval);
    state.timers = [];
    window.removeEventListener("keydown", state.onKey);
    state.root && state.root.remove();
    state.root = state.browse = null;
  }

  function waitFor(fn, timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const timer = setInterval(() => {
        const r = fn();
        if (r || Date.now() - t0 > timeoutMs) {
          clearInterval(timer);
          resolve(r || null);
        }
      }, 250);
    });
  }

  let booting = false;
  async function boot() {
    if (location.pathname !== PATH) {
      teardown();
      return;
    }
    if (state.active || booting) return;
    booting = true;
    const browse = await waitFor(
      () => document.querySelector('ytd-browse[page-subtype="subscriptions"]'),
      15000
    );
    booting = false;
    if (browse && location.pathname === PATH && !state.active) start(browse);
  }

  window.addEventListener("yt-navigate-finish", boot);
  window.addEventListener("popstate", boot);
  setInterval(boot, 1500); // safety net if a navigation event is missed
  boot();

  // For debugging: pick this extension in the DevTools console context menu,
  // then inspect window.__chrono.
  window.__chrono = { state, scan, parseAge, fmtAge };
})();

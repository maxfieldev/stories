(function () {
  "use strict";

  var KEY_STORE = "storyKey";          // derived AES key, so the device stays unlocked
  var SIZE_STORE = "readerSizeStep";   // A− / A+ step
  var PLACE_STORE = "place:";          // + story id -> paragraph index
  var SIZE_STEPS = [0.75, 0.85, 0.93, 1, 1.1, 1.22, 1.36, 1.52, 1.7, 1.9, 2.15];
  var DEFAULT_STEP = 3;

  var $ = function (id) { return document.getElementById(id); };
  var screens = { login: $("login"), menu: $("menu"), reader: $("reader") };
  var site = null;     // decrypted { author, note, stories: [...] }
  var current = null;  // story being read

  // ---------- storage helpers (private browsing can throw) ----------
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function del(k) { try { localStorage.removeItem(k); } catch (e) {} }

  // ---------- crypto ----------
  function b64ToBytes(s) {
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(buf) {
    var bytes = new Uint8Array(buf), s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function deriveKey(password) {
    var d = window.SITE_DATA;
    return crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: b64ToBytes(d.salt), iterations: d.iter, hash: "SHA-256" },
          base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
      });
  }
  function decryptWith(key) {
    var d = window.SITE_DATA;
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(d.iv) }, key, b64ToBytes(d.ct))
      .then(function (plain) { return JSON.parse(new TextDecoder().decode(plain)); });
  }
  function importSavedKey(b64) {
    return crypto.subtle.importKey("raw", b64ToBytes(b64), { name: "AES-GCM" }, true, ["decrypt"]);
  }

  // ---------- screens ----------
  function show(name) {
    Object.keys(screens).forEach(function (n) { screens[n].hidden = n !== name; });
  }

  // ---------- login ----------
  function setPasswordVisible(visible) {
    var input = $("password"), btn = $("pw-toggle");
    input.type = visible ? "text" : "password";
    btn.textContent = visible ? "Hide" : "Show";
    btn.setAttribute("aria-pressed", String(visible));
    btn.setAttribute("aria-label", visible ? "Hide password" : "Show password");
  }
  $("pw-toggle").addEventListener("click", function () {
    var input = $("password");
    var pos = input.selectionStart;
    setPasswordVisible(input.type === "password");
    input.focus();                         // keep the keyboard up and the cursor where it was
    try { input.setSelectionRange(pos, pos); } catch (e) {}
  });
  $("pw-toggle").setAttribute("aria-label", "Show password");

  $("login-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var pw = $("password").value;
    var btn = $("login-btn");
    $("login-error").hidden = true;
    btn.disabled = true; btn.textContent = "Opening…";
    var key;
    deriveKey(pw)
      .then(function (k) { key = k; return decryptWith(k); })
      .then(function (data) {
        crypto.subtle.exportKey("raw", key).then(function (raw) { set(KEY_STORE, bytesToB64(raw)); });
        unlocked(data);
      })
      .catch(function () {
        $("login-error").hidden = false;
        $("password").select();
      })
      .then(function () { btn.disabled = false; btn.textContent = "Open"; });
  });

  function unlocked(data) {
    site = data;
    $("password").value = "";
    setPasswordVisible(false);
    $("note").innerHTML = site.note;
    $("byline").textContent = site.author ? "by " + site.author : "";
    route();
  }

  // ---------- menu ----------
  function minutes(words) { return Math.max(1, Math.round(words / 230)); }

  function renderMenu() {
    var list = $("story-list");
    list.innerHTML = "";
    site.stories.forEach(function (s) {
      var a = document.createElement("a");
      a.className = "story-card";
      a.href = "#/" + s.id;
      var h = document.createElement("h2"); h.textContent = s.title;
      var m = document.createElement("div"); m.className = "meta";
      m.textContent = "About " + minutes(s.words) + " minutes · " + s.words.toLocaleString() + " words" +
        (s.preface ? " · includes preface" : "");
      a.appendChild(h);
      if (s.blurb) {
        var bl = document.createElement("p"); bl.className = "blurb";
        bl.textContent = s.blurb;
        a.appendChild(bl);
      }
      a.appendChild(m);
      var place = parseInt(get(PLACE_STORE + s.id), 10);
      if (place > 0) {
        var r = document.createElement("div"); r.className = "resume";
        r.textContent = "Continue reading ›";
        a.appendChild(r);
      }
      list.appendChild(a);
    });
  }

  // ---------- reader ----------
  var sizeStep = (function () {
    var v = parseInt(get(SIZE_STORE), 10);
    return isNaN(v) ? DEFAULT_STEP : Math.min(SIZE_STEPS.length - 1, Math.max(0, v));
  })();

  function applySize() {
    document.documentElement.style.setProperty("--reader-scale", SIZE_STEPS[sizeStep]);
    document.querySelector('[data-action="smaller"]').disabled = sizeStep === 0;
    document.querySelector('[data-action="larger"]').disabled = sizeStep === SIZE_STEPS.length - 1;
  }

  var toastTimer;
  function toast(msg) {
    var t = $("size-toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 1200);
  }

  function changeSize(delta) {
    var next = Math.min(SIZE_STEPS.length - 1, Math.max(0, sizeStep + delta));
    if (next === sizeStep) return;
    var anchor = topParagraph();          // keep his place while the text reflows
    sizeStep = next;
    set(SIZE_STORE, String(sizeStep));
    applySize();
    scrollToParagraph(anchor);
    toast("Text size " + Math.round(SIZE_STEPS[sizeStep] * 100) + "%");
  }

  function paragraphs() { return $("story-body").children; }

  // Index of the first paragraph whose bottom is below the toolbar.
  function topParagraph() {
    var ps = paragraphs(), offset = $("toolbar").offsetHeight + 10;
    for (var i = 0; i < ps.length; i++) {
      if (ps[i].getBoundingClientRect().bottom > offset) return i;
    }
    return 0;
  }
  // Scrolls made by the page itself (resizing text, reopening a story) must not
  // hide the toolbar; only the reader's own scrolling should.
  var ignoreScrollUntil = 0;
  function scrollToParagraph(i) {
    ignoreScrollUntil = Date.now() + 300;
    var ps = paragraphs();
    if (!i || !ps[i]) { window.scrollTo(0, 0); return; }
    var y = ps[i].getBoundingClientRect().top + window.pageYOffset - $("toolbar").offsetHeight - 6;
    window.scrollTo(0, Math.max(0, y));
  }

  function openStory(story) {
    current = story;
    $("story-title").textContent = story.title;
    $("story-body").innerHTML = story.html;
    document.title = story.title;
    show("reader");
    applySize();
    $("toolbar").classList.remove("tucked");
    var place = parseInt(get(PLACE_STORE + story.id), 10) || 0;
    requestAnimationFrame(function () { scrollToParagraph(place); updateProgress(); });
  }

  // Save the reading position (debounced) and update the progress bar.
  var saveTimer, lastY = 0;
  function onScroll() {
    if (!current || screens.reader.hidden) return;
    updateProgress();
    var y = window.pageYOffset;
    var bar = $("toolbar");
    if (Date.now() < ignoreScrollUntil) bar.classList.remove("tucked");
    else if (y > lastY + 6 && y > 120) bar.classList.add("tucked");
    else if (y < lastY - 6) bar.classList.remove("tucked");
    lastY = y;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      var nearEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 40;
      set(PLACE_STORE + current.id, String(nearEnd ? 0 : topParagraph()));
    }, 250);
  }
  function updateProgress() {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    $("progress-bar").style.width = (max > 0 ? Math.min(100, window.pageYOffset / max * 100) : 0) + "%";
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  // Tapping the text brings the toolbar back.
  $("story").addEventListener("click", function () { $("toolbar").classList.remove("tucked"); });

  // ---------- theme ----------
  function toggleTheme() {
    var root = document.documentElement;
    var dark = root.dataset.theme
      ? root.dataset.theme === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    set("theme", root.dataset.theme);
  }

  // ---------- buttons ----------
  document.addEventListener("click", function (e) {
    var el = e.target.closest("[data-action]");
    if (!el) return;
    switch (el.dataset.action) {
      case "smaller": changeSize(-1); break;
      case "larger": changeSize(1); break;
      case "theme": toggleTheme(); break;
      case "menu": location.hash = ""; break;
      case "logout":
        del(KEY_STORE); site = null;
        location.hash = "";
        show("login");
        break;
    }
  });

  // Keyboard shortcuts on the laptop: + / − for size.
  document.addEventListener("keydown", function (e) {
    if (screens.reader.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") changeSize(1);
    else if (e.key === "-" || e.key === "_") changeSize(-1);
  });

  // ---------- routing ----------
  function route() {
    if (!site) { show("login"); return; }
    var id = location.hash.replace(/^#\/?/, "");
    var story = site.stories.filter(function (s) { return s.id === id; })[0];
    if (story) { openStory(story); return; }
    current = null;
    document.title = "Maxfield’s Stories";
    renderMenu();
    show("menu");
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);

  // ---------- start ----------
  if (!window.crypto || !crypto.subtle) {
    show("login");
    $("login-error").textContent = "This browser can’t open the stories. Try Safari or Chrome, and make sure the address starts with https://.";
    $("login-error").hidden = false;
    $("login-btn").disabled = true;
    return;
  }
  var saved = get(KEY_STORE);
  if (saved) {
    importSavedKey(saved).then(decryptWith).then(unlocked).catch(function () {
      del(KEY_STORE);          // stories were re-encrypted, so ask again
      show("login");
    });
  } else {
    show("login");
  }
})();

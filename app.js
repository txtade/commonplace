(function () {
  "use strict";
  var APP_VERSION = "4";
  var $ = function (id) { return document.getElementById(id); };

  var me = null;        // { name, email }
  var settings = null;  // { craft_on, craft_base, craft_folder, craft_folder_name }
  var notes = [];       // newest first
  var refls = [];       // newest first

  /* ---------- drafts: this device only ---------- */
  var mem = {};
  var store = {
    get: function (k) { try { var v = localStorage.getItem("cp_" + k); return v === null ? (mem[k] || "") : v; } catch (e) { return mem[k] || ""; } },
    set: function (k, v) { mem[k] = v; try { localStorage.setItem("cp_" + k, v); } catch (e) {} },
    del: function (k) { delete mem[k]; try { localStorage.removeItem("cp_" + k); } catch (e) {} }
  };

  function status(id, state, text) { var el = $(id); el.dataset.state = state || ""; el.textContent = text || ""; }
  function longDate(ms) { return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }
  function shortDate(ms) { var d = new Date(ms); return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }); }
  function oneLine(s) { return String(s).replace(/\s+/g, " ").trim(); }
  function titleFrom(text) { var t = oneLine(text); return t.length > 70 ? t.slice(0, 69).trim() + "…" : t; }
  function paragraphs(text) { return String(text).split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fillParagraphs(el, text) {
    el.textContent = "";
    paragraphs(text).forEach(function (p) { var x = document.createElement("p"); x.textContent = p; el.appendChild(x); });
  }
  /* ---------- tags ---------- */
  // A note has its own Tags box, so a quote stays exactly as it was said. In your own writing, #word anywhere is a tag.
  function normTags(raw) {
    var seen = {}, out = [];
    String(raw || "").split(/[\s,]+/).forEach(function (t) {
      t = t.replace(/^#+/, "").replace(/[^A-Za-z0-9_-]/g, "").toLowerCase().slice(0, 40);
      if (t && !seen[t] && out.length < 12) { seen[t] = 1; out.push(t); }
    });
    return out;
  }
  function tagText(list) { return list.map(function (t) { return "#" + t; }).join(" "); }
  function tagsInText(text) {
    var out = [], m, re = /(^|[\s(])#([A-Za-z0-9][A-Za-z0-9_-]{0,39})/g;
    while ((m = re.exec(String(text || "")))) out.push(m[2]);
    return out;
  }
  function noteTags(n) { return normTags(n.tags || ""); }
  function reflTags(r) {
    var n = notes.filter(function (x) { return x.id === r.note_id; })[0];
    return normTags(tagsInText((r.title || "") + " " + r.body).concat(n ? noteTags(n) : []).join(" "));
  }

  function safeUrl(u) { return /^https?:\/\//i.test(String(u || "")) ? u : ""; }
  // Craft hands back links that open the Craft app itself.
  function craftHref(u) { return /^(craftdocs:\/\/open\?|https:\/\/docs\.craft\.do\/)/.test(String(u || "")) ? u : ""; }

  /* ---------- where notes are kept ---------- */
  // "local" = kept in this browser on this computer, no sign-in. Otherwise the app's own server.
  var LOCAL = document.documentElement.getAttribute("data-mode") === "local";
  function api(method, path, body) { return LOCAL ? localApi(method, path, body) : remoteApi(method, path, body); }

  var LKEY = "cp_local_v1";
  function localLoad() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(LKEY) || "null"); } catch (e) { d = null; }
    if (d && typeof d === "object" && d.user && d.settings && Array.isArray(d.notes) && Array.isArray(d.reflections)) return d;
    d = { user: { name: "" }, settings: { craft_on: false, craft_base: "", craft_folder: "", craft_folder_name: "" }, notes: [], reflections: [] };
    // Carry over what the first version of this app kept on this device.
    var oldName = store.get("name"), oldLink = cleanLink(store.get("craft")), oldFolder = store.get("folder");
    if (oldName) d.user.name = String(oldName).slice(0, 80);
    if (oldLink && oldFolder) { d.settings.craft_base = oldLink; d.settings.craft_folder = oldFolder; d.settings.craft_on = true; }
    if (oldName || (oldLink && oldFolder)) { try { localStorage.setItem(LKEY, JSON.stringify(d)); } catch (e) {} }
    return d;
  }
  function lfail(status, error, message, extra) {
    var data = extra || {}; data.error = error; data.message = message;
    throw { code: "api", status: status, message: message, data: data };
  }
  function localSave(d) {
    try { localStorage.setItem(LKEY, JSON.stringify(d)); }
    catch (e) { lfail(507, "full", "This browser has no room left to save. Download your notes from Settings first."); }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  }
  function newId() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2); }
  function cut(v, max) { return typeof v === "string" ? v.trim().slice(0, max) : ""; }
  function newestFirst(a, b) { return b.created_at - a.created_at; }
  function localRoute(method, path, body) {
    var d = localLoad(), m, item;
    var meNow = function () { return { user: { name: d.user.name, email: "" }, settings: d.settings }; };
    if (path === "/api/me" && method === "GET") { if (!d.user.name) lfail(401, "signed_out", "", { signup_open: true }); return meNow(); }
    if (path === "/api/signup" && method === "POST") {
      if (!cut(body.name, 80)) lfail(400, "name", "Add your first name.");
      d.user.name = cut(body.name, 80); localSave(d); return { ok: true };
    }
    if (!d.user.name) lfail(401, "signed_out", "", { signup_open: true });
    if (path === "/api/settings" && method === "PUT") {
      var s = d.settings;
      if (typeof body.name === "string") { if (!cut(body.name, 80)) lfail(400, "name", "Add your first name."); d.user.name = cut(body.name, 80); }
      if (typeof body.craft_link === "string") {
        if (!body.craft_link.trim()) { s.craft_base = ""; s.craft_folder = ""; s.craft_folder_name = ""; s.craft_on = false; }
        else {
          var base = cleanLink(body.craft_link);
          if (!base) lfail(400, "craft_link", "That does not look like a Craft link. It should start with https://mcp.craft.do/links/ or https://connect.craft.do/links/");
          if (base !== s.craft_base) { s.craft_base = base; s.craft_folder = ""; s.craft_folder_name = ""; }
        }
      }
      if (typeof body.craft_folder === "string") { s.craft_folder = cut(body.craft_folder, 100); s.craft_folder_name = cut(body.craft_folder_name, 200); }
      if (typeof body.craft_on === "boolean") s.craft_on = body.craft_on;
      if (s.craft_on && !(s.craft_base && s.craft_folder)) lfail(400, "craft_setup", "Connect Craft and choose a folder before turning this on.");
      localSave(d); return meNow();
    }
    if (path === "/api/notes" && method === "GET") return { notes: d.notes.sort(newestFirst) };
    if (path === "/api/notes" && method === "POST") {
      var text = typeof body.text === "string" ? body.text.trim().slice(0, 20000) : "";
      if (!text) lfail(400, "empty", "There is nothing to save yet.");
      var q = body.kind !== "own";
      item = { id: newId(), kind: q ? "quote" : "own", text: text, who: q ? cut(body.who, 300) : "", work: q ? cut(body.work, 300) : "", author: q ? cut(body.author, 300) : "",
        place: q ? cut(body.place, 300) : "", link: q ? cut(body.link, 2000) : "", said: q ? cut(body.said, 100) : "", tags: tagText(normTags(body.tags)),
        created_at: Date.now(), craft_doc_id: "", craft_link: "" };
      d.notes.unshift(item); localSave(d); return { note: item };
    }
    m = /^\/api\/notes\/([^\/]+)(\/craft)?$/.exec(path);
    if (m) {
      item = d.notes.filter(function (n) { return n.id === m[1]; })[0];
      if (!item) lfail(404, "missing", "That note is not here anymore.");
      if (m[2] && method === "POST") { item.craft_doc_id = cut(body.doc_id, 100); item.craft_link = cut(body.link, 500); localSave(d); return { ok: true }; }
      if (!m[2] && method === "DELETE") {
        d.notes = d.notes.filter(function (n) { return n.id !== m[1]; });
        d.reflections = d.reflections.filter(function (r) { return r.note_id !== m[1]; });
        localSave(d); return { ok: true };
      }
    }
    if (path === "/api/reflections" && method === "GET") return { reflections: d.reflections.sort(newestFirst) };
    if (path === "/api/reflections" && method === "POST") {
      var words = typeof body.body === "string" ? body.body.trim().slice(0, 100000) : "";
      if (!words) lfail(400, "empty", "There is nothing to save yet.");
      if (!d.notes.some(function (n) { return n.id === body.note_id; })) lfail(404, "missing", "The note this is about is not here anymore.");
      item = { id: newId(), note_id: body.note_id, title: cut(body.title, 200), body: words, created_at: Date.now(), craft_doc_id: "", craft_link: "" };
      d.reflections.unshift(item); localSave(d); return { reflection: item };
    }
    m = /^\/api\/reflections\/([^\/]+)(\/craft)?$/.exec(path);
    if (m) {
      item = d.reflections.filter(function (r) { return r.id === m[1]; })[0];
      if (!item) lfail(404, "missing", "That reflection is not here anymore.");
      if (m[2] && method === "POST") { item.craft_doc_id = cut(body.doc_id, 100); item.craft_link = cut(body.link, 500); localSave(d); return { ok: true }; }
      if (!m[2] && method === "DELETE") { d.reflections = d.reflections.filter(function (r) { return r.id !== m[1]; }); localSave(d); return { ok: true }; }
    }
    lfail(404, "not_found", "There is nothing at that address.");
  }
  function localApi(method, path, body) {
    return new Promise(function (resolve, reject) {
      try { resolve(localRoute(method, path, body || {})); }
      catch (e) { reject(e && e.code ? e : { code: "api", status: 500, message: "" }); }
    });
  }
  function localExport() {
    var d = localLoad();
    var out = { exported_at: new Date().toISOString(), owner: { name: d.user.name }, notes: d.notes.sort(function (a, b) { return a.created_at - b.created_at; }), reflections: d.reflections.sort(function (a, b) { return a.created_at - b.created_at; }) };
    var url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
    var a = document.createElement("a"); a.href = url; a.download = "commonplace-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function remoteApi(method, path, body) {
    var opts = { method: method, headers: { "Accept": "application/json" }, credentials: "same-origin" };
    if (method !== "GET") { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body === undefined ? {} : body); }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          if (res.status === 401 && data.error === "signed_out" && me) signedOut(data, "You were signed out. Sign in again.");
          throw { code: "api", status: res.status, message: data.message || "", data: data };
        }
        return data;
      });
    }, function () { throw { code: "offline" }; });
  }
  function say(e) {
    if (e && e.code === "offline") return "Could not reach the app. Check your connection and try again.";
    if (e && e.message) return e.message;
    return "Something went wrong. Try again.";
  }

  /* ---------- Craft: only used for the optional copy ---------- */
  function cleanLink(raw) {
    var m = /^https:\/\/(?:connect|mcp)\.craft\.do\/links?\/([A-Za-z0-9_-]+)(?:\/(?:api\/v1|mcp|sse|docs\/v1))?\/?$/.exec(String(raw || "").trim());
    return m ? "https://connect.craft.do/links/" + m[1] + "/api/v1" : "";
  }
  function craft(method, path, body, base, attempt) {
    base = base || (settings && settings.craft_base);
    if (!base) return Promise.reject({ code: "no_link" });
    var opts = { method: method, headers: { "Accept": "application/json" } };
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    attempt = attempt || 0;
    return fetch(base + path, opts).then(function (res) {
      if ((res.status === 429 || res.status >= 502) && attempt < 2) return wait(1200 * (attempt + 1)).then(function () { return craft(method, path, body, base, attempt + 1); });
      if (!res.ok) throw { code: "http", status: res.status };
      return res.json();
    }, function () {
      if (attempt < 1) return wait(1200).then(function () { return craft(method, path, body, base, attempt + 1); });
      throw { code: "network" };
    });
  }
  function sayCraft(e) {
    if (!e) return "Something went wrong.";
    if (e.code === "no_link") return "Craft is not connected yet. Go to Settings.";
    if (e.code === "network") return "Could not reach Craft. Check your connection and try again.";
    if (e.code === "http" && (e.status === 401 || e.status === 403 || e.status === 404)) return "Craft did not accept the link. Check it in Settings. (" + e.status + ")";
    if (e.code === "http" && e.status === 429) return "Craft is asking us to slow down. Wait a minute and try again.";
    if (e.code === "http") return "Craft answered with an error. Try again. (" + e.status + ")";
    return say(e);
  }
  function flatten(folders, prefix, out) {
    (folders || []).forEach(function (f) {
      if (["unsorted", "daily_notes", "trash", "templates"].indexOf(f.id) === -1) out.push({ id: f.id, name: (prefix ? prefix + " / " : "") + f.name, leaf: f.name });
      flatten(f.folders, (prefix ? prefix + " / " : "") + f.name, out);
    });
    return out;
  }

  function sourceParts(n) {
    var out = [];
    [["Who said it", n.who], ["From", n.work], ["Author", n.author], ["Where", n.place], ["When", n.said], ["Link", n.link]].forEach(function (p) { if (p[1]) out.push({ label: p[0], value: p[1] }); });
    return out;
  }
  function sourceLine(n) {
    var parts = [n.who, n.work, n.place, n.said].filter(Boolean);
    if (n.author) parts.push("by " + n.author);
    return parts.join(", ");
  }
  function byline(verb, what, ms) { return "*" + verb + " by " + me.name + " in the notes app, " + longDate(ms) + ". " + what + "*"; }

  // Makes one page in Craft. If the text does not land, the empty page is removed so a retry does not leave a duplicate.
  function craftPage(title, blocks) {
    var doc;
    return craft("POST", "/documents", { documents: [{ title: title }], destination: { folderId: settings.craft_folder } }).then(function (d) {
      doc = d.items[0];
      return craft("POST", "/blocks", { blocks: blocks, position: { pageId: doc.id, position: "end" } });
    }).then(function () { return doc; }, function (e) {
      if (doc) return craft("DELETE", "/documents", { documentIds: [doc.id] }).then(function () { throw e; }, function () { throw e; });
      throw e;
    });
  }
  var inflight = {};
  function once(id, make) {
    if (inflight[id]) return inflight[id];
    inflight[id] = make().then(function (v) { delete inflight[id]; return v; }, function (e) { delete inflight[id]; throw e; });
    return inflight[id];
  }
  function copyNote(n) {
    if (n.craft_doc_id) return Promise.resolve();
    return once(n.id, function () { return copyNoteNow(n); });
  }
  function copyReflection(r) {
    if (r.craft_doc_id) return Promise.resolve();
    return once(r.id, function () { return copyReflectionNow(r); });
  }
  function copyNoteNow(n) {
    var quote = n.kind === "quote";
    var blocks = [{ type: "text", markdown: quote ? byline("Saved", "A quote, not my own words.", n.created_at) : byline("Written", "My own thought.", n.created_at) }];
    paragraphs(n.text).forEach(function (p) { blocks.push({ type: "text", markdown: (quote ? "> " : "") + p }); });
    sourceParts(n).forEach(function (s) { blocks.push({ type: "text", markdown: s.label + ": " + s.value }); });
    if (noteTags(n).length) blocks.push({ type: "text", markdown: "Tags: " + tagText(noteTags(n)) });
    return craftPage(titleFrom(n.text), blocks).then(function (doc) {
      n.craft_doc_id = doc.id; n.craft_link = doc.clickableLink || "";
      return api("POST", "/api/notes/" + n.id + "/craft", { doc_id: n.craft_doc_id, link: n.craft_link });
    });
  }
  function copyReflectionNow(r) {
    var n = notes.filter(function (x) { return x.id === r.note_id; })[0];
    var blocks = [{ type: "text", markdown: byline("Written", "My own words, about the note below.", r.created_at) }];
    if (n) {
      paragraphs(n.text).forEach(function (p) { blocks.push({ type: "text", markdown: "> " + p }); });
      var t = titleFrom(n.text), sl = sourceLine(n);
      blocks.push({ type: "text", markdown: "About: " + (n.craft_link ? "[" + t.replace(/[\[\]]/g, "") + "](" + n.craft_link + ")" : t) + (sl ? " (" + sl + ")" : "") });
    }
    paragraphs(r.body).forEach(function (p) { blocks.push({ type: "text", markdown: p }); });
    return craftPage("Reflection: " + (r.title || titleFrom(r.body)), blocks).then(function (doc) {
      r.craft_doc_id = doc.id; r.craft_link = doc.clickableLink || "";
      return api("POST", "/api/reflections/" + r.id + "/craft", { doc_id: r.craft_doc_id, link: r.craft_link });
    });
  }
  function craftReady() { return !!(settings && settings.craft_on && settings.craft_base && settings.craft_folder); }
  function waiting() {
    // Oldest first, notes before reflections, so a reflection can link to its note.
    var a = notes.filter(function (n) { return !n.craft_doc_id; }).reverse().map(function (n) { return { kind: "note", item: n }; });
    var b = refls.filter(function (r) { return !r.craft_doc_id; }).reverse().map(function (r) { return { kind: "refl", item: r }; });
    return a.concat(b);
  }
  var sending = false;
  function sendWaiting(statusId) {
    if (sending) return Promise.resolve();
    var list = waiting();
    if (!list.length) { showWaiting(); return Promise.resolve(); }
    sending = true;
    var i = 0;
    function next() {
      if (i >= list.length) return Promise.resolve();
      status(statusId, "", "Sending " + (i + 1) + " of " + list.length + " to Craft...");
      var w = list[i++];
      return (w.kind === "note" ? copyNote(w.item) : copyReflection(w.item)).then(function () { return wait(450); }).then(next);
    }
    return next().then(function () {
      status(statusId, "ok", list.length === 1 ? "Sent to Craft." : "All " + list.length + " sent to Craft.");
    }, function (e) {
      status(statusId, "bad", "Stopped after " + (i - 1) + " of " + list.length + ". " + sayCraft(e));
    }).then(function () { sending = false; showWaiting(); });
  }
  function showWaiting() {
    var n = craftReady() ? waiting().length : 0;
    var text = n === 1 ? "1 item is not in Craft yet." : n + " items are not in Craft yet.";
    $("lib-pending").hidden = !n; $("lib-pending-text").textContent = text;
    $("c-pending").hidden = !n; $("c-pending-text").textContent = text;
  }
  $("b-lib-send").addEventListener("click", function () { sendWaiting("r-library"); });
  $("b-send").addEventListener("click", function () { sendWaiting("r-craft"); });

  /* ---------- navigation ---------- */
  var views = ["auth", "save", "library", "write", "read", "settings"];
  var libNote = "";
  function go(name) {
    if (!me) name = "auth";
    if (name !== "library") libNote = "";
    $("boot").hidden = true;
    $("nav").hidden = !me;
    views.forEach(function (v) { $("v-" + v).hidden = v !== name; });
    document.querySelectorAll("nav button").forEach(function (b) {
      var on = b.dataset.go === name || ((name === "write" || name === "read") && b.dataset.go === "library");
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    window.scrollTo(0, 0);
    if (name === "library") loadLibrary();
    if (name === "settings") showSettings();
  }
  document.querySelectorAll("nav button").forEach(function (b) { b.addEventListener("click", function () { go(b.dataset.go); }); });
  $("b-back-write").addEventListener("click", function () { go("library"); });
  $("b-back-read").addEventListener("click", function () { go("library"); });

  /* ---------- sign in / create account ---------- */
  var authMode = "login";
  var signupOpen = false;
  function setAuthMode(mode) {
    authMode = mode;
    var signup = mode === "signup";
    if (LOCAL) {
      $("a-title").textContent = "Welcome";
      $("a-intro").textContent = "Start with your first name. It goes on every note, so it is always clear who wrote it.";
      $("a-intro").hidden = false; $("a-name-field").hidden = false;
      $("a-email").required = false; $("a-pass").required = false;
      $("b-auth").textContent = "Start"; $("b-auth-switch").hidden = true;
      return;
    }
    $("a-title").textContent = signup ? "Create your account" : "Sign in";
    $("a-intro").textContent = signup ? "This is the first time this app has been opened, so start by making your account. After that, new accounts are closed." : "";
    $("a-intro").hidden = !signup;
    $("a-name-field").hidden = !signup;
    $("a-pass-hint").hidden = !signup;
    $("a-pass").autocomplete = signup ? "new-password" : "current-password";
    $("b-auth").textContent = signup ? "Create my account" : "Sign in";
    $("b-auth-switch").hidden = !signupOpen;
    $("b-auth-switch").textContent = signup ? "I already have an account" : "Create an account";
  }
  function signedOut(data, message) {
    me = null; settings = null; notes = []; refls = [];
    signupOpen = !!(data && data.signup_open);
    setAuthMode(signupOpen ? "signup" : "login");
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    $("a2hs").hidden = !(ios && !window.navigator.standalone);
    status("r-auth", message ? "bad" : "", message || "");
    go("auth");
  }
  $("b-auth-switch").addEventListener("click", function () { status("r-auth", "", ""); setAuthMode(authMode === "signup" ? "login" : "signup"); });
  $("f-auth").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var body = { email: $("a-email").value.trim(), password: $("a-pass").value };
    if (LOCAL) {
      body = { name: $("a-name").value.trim() };
      if (!body.name) { status("r-auth", "bad", "Add your first name."); return; }
    } else if (authMode === "signup") {
      body.name = $("a-name").value.trim();
      if (!body.name) { status("r-auth", "bad", "Add your first name."); return; }
      if (body.password.length < 10) { status("r-auth", "bad", "Use a password of at least 10 characters."); return; }
    }
    $("b-auth").disabled = true;
    status("r-auth", "", LOCAL ? "" : (authMode === "signup" ? "Creating your account..." : "Signing in..."));
    api("POST", (LOCAL || authMode === "signup") ? "/api/signup" : "/api/login", body).then(function () {
      $("a-pass").value = "";
      status("r-auth", "", "");
      return start();
    }).catch(function (e) { status("r-auth", "bad", say(e)); }).then(function () { $("b-auth").disabled = false; });
  });

  function loadAll() {
    return Promise.all([api("GET", "/api/notes"), api("GET", "/api/reflections")]).then(function (r) {
      notes = r[0].notes || []; refls = r[1].reflections || [];
    });
  }
  function start() {
    return api("GET", "/api/me").then(function (d) {
      me = d.user; settings = d.settings;
      return loadAll().then(function () { showWaiting(); go("save"); });
    }, function (e) {
      if (e.code === "api" && e.status === 401) { signedOut(e.data, ""); return; }
      $("boot").hidden = false; $("boot").textContent = say(e);
    });
  }

  /* ---------- save ---------- */
  var kind = "quote";
  function setKind(k) {
    kind = k;
    $("k-quote").setAttribute("aria-pressed", String(k === "quote"));
    $("k-own").setAttribute("aria-pressed", String(k === "own"));
    $("n-source").hidden = k !== "quote";
    $("n-text-label").textContent = k === "quote" ? "Paste the quote or type it" : "Type your thought";
  }
  $("k-quote").addEventListener("click", function () { setKind("quote"); });
  $("k-own").addEventListener("click", function () { setKind("own"); });

  function saveNote(thenWrite) {
    var text = $("n-text").value.trim();
    if (!text) { status("r-save", "bad", "There is nothing to save yet."); return; }
    var body = { kind: kind, text: text, who: oneLine($("n-who").value), work: oneLine($("n-work").value), author: oneLine($("n-author").value), place: oneLine($("n-where").value), link: oneLine($("n-link").value), said: oneLine($("n-said").value), tags: tagText(normTags($("n-tags").value)) };
    $("b-save").disabled = true; $("b-save-write").disabled = true;
    status("r-save", "", "Saving...");
    api("POST", "/api/notes", body).then(function (d) {
      var note = d.note;
      notes.unshift(note);
      ["n-text", "n-link", "n-who", "n-work", "n-author", "n-where", "n-said", "n-tags"].forEach(function (id) { $(id).value = ""; });
      status("r-save", "ok", "Saved.");
      if (thenWrite) openWrite(note);
      if (craftReady()) {
        copyNote(note).then(function () { status("r-save", "ok", "Saved. A copy is in Craft."); }, function (e) {
          status("r-save", "bad", "Saved here. The Craft copy did not go through, and it is waiting in Settings. " + sayCraft(e));
        }).then(showWaiting);
      }
    }).catch(function (e) { status("r-save", "bad", "Not saved. Your words are still in the box. " + say(e)); })
      .then(function () { $("b-save").disabled = false; $("b-save-write").disabled = false; });
  }
  $("n-text").addEventListener("input", function () { if ($("r-save").dataset.state === "ok") status("r-save", "", ""); });
  $("b-save").addEventListener("click", function () { saveNote(false); });
  $("b-save-write").addEventListener("click", function () { saveNote(true); });

  /* ---------- library ---------- */
  var tagFilter = "";
  function chip(label, pressed, onClick) {
    var b = document.createElement("button"); b.type = "button"; b.className = "tag"; b.textContent = label;
    if (pressed !== null) b.setAttribute("aria-pressed", String(!!pressed));
    b.addEventListener("click", onClick);
    return b;
  }
  // Tags on a note or reflection. Tapping one opens the Library showing everything with that tag.
  function fillTags(el, tags) {
    el.textContent = ""; el.hidden = !tags.length;
    tags.forEach(function (t) { el.appendChild(chip("#" + t, null, function () { tagFilter = t; go("library"); })); });
  }
  function renderTagBar() {
    var count = {};
    notes.forEach(function (n) { noteTags(n).forEach(function (t) { count[t] = (count[t] || 0) + 1; }); });
    refls.forEach(function (r) { reflTags(r).forEach(function (t) { count[t] = (count[t] || 0) + 1; }); });
    var names = Object.keys(count).sort();
    if (tagFilter && names.indexOf(tagFilter) === -1) tagFilter = "";
    var bar = $("l-tags"); bar.textContent = ""; bar.hidden = !names.length;
    names.forEach(function (t) {
      bar.appendChild(chip("#" + t + " " + count[t], tagFilter === t, function () { tagFilter = tagFilter === t ? "" : t; renderLibrary(); }));
    });
    if (tagFilter) bar.appendChild(chip("Show everything", null, function () { tagFilter = ""; renderLibrary(); }));
  }
  function listButton(title, left, right, onClick, tags) {
    var b = document.createElement("button"); b.type = "button"; b.className = "item";
    var t = document.createElement("span"); t.className = "serif"; t.textContent = title || "(untitled)";
    if (tags && tags.length) { var tl = document.createElement("span"); tl.className = "tagline"; tl.textContent = tagText(tags); b.appendChild(t); b.appendChild(tl); t = null; }
    var m = document.createElement("span"); m.className = "meta";
    var l = document.createElement("span"); l.textContent = left; var r = document.createElement("span"); r.textContent = right;
    m.appendChild(l); m.appendChild(r); if (t) b.appendChild(t); b.appendChild(m);
    b.addEventListener("click", onClick);
    return b;
  }
  function renderLibrary() {
    $("l-notes").textContent = ""; $("l-refl").textContent = "";
    renderTagBar();
    var shownNotes = notes.filter(function (n) { return !tagFilter || noteTags(n).indexOf(tagFilter) !== -1; });
    var shownRefls = refls.filter(function (r) { return !tagFilter || reflTags(r).indexOf(tagFilter) !== -1; });
    $("h-notes").hidden = !shownNotes.length; $("h-refl").hidden = !shownRefls.length;
    if (!notes.length && !refls.length) { status("r-library", "", "Nothing saved yet. Start on the Save screen."); showWaiting(); return; }
    if (!sending) status("r-library", libNote ? "ok" : "", libNote);
    shownNotes.forEach(function (n) {
      var count = refls.filter(function (r) { return r.note_id === n.id; }).length;
      var left = count === 0 ? "Tap to write about it" : (count === 1 ? "You wrote about this once" : "You wrote about this " + count + " times");
      $("l-notes").appendChild(listButton(titleFrom(n.text), left, shortDate(n.created_at), function () { openWrite(n); }, noteTags(n)));
    });
    shownRefls.forEach(function (r) {
      $("l-refl").appendChild(listButton(r.title || titleFrom(r.body), "Tap to read", shortDate(r.created_at), function () { openRead(r); }, reflTags(r)));
    });
    showWaiting();
  }
  function loadLibrary() {
    renderLibrary();
    loadAll().then(renderLibrary, function (e) { status("r-library", "bad", say(e)); });
  }

  /* ---------- delete, with a second tap ---------- */
  function armable(btn, label, action) {
    var timer = null;
    function reset() { btn.dataset.armed = ""; btn.textContent = label; if (timer) { clearTimeout(timer); timer = null; } }
    btn.addEventListener("click", function () {
      if (btn.dataset.armed === "1") { reset(); action(); return; }
      btn.dataset.armed = "1"; btn.textContent = "Tap again to delete for good";
      timer = setTimeout(reset, 4000);
    });
    return reset;
  }

  /* ---------- write ---------- */
  var active = null;
  function showNote(n, quoteId, sourceId) {
    fillParagraphs($(quoteId), n.text);
    $(sourceId).textContent = sourceLine(n);
    $(sourceId).hidden = !$(sourceId).textContent;
  }
  function openWrite(note) {
    active = note;
    resetDelNote();
    $("w-kind").textContent = (note.kind === "quote" ? "The note you picked: a quote" : "The note you picked: your own thought") + ". Saved " + longDate(note.created_at) + ".";
    showNote(note, "w-quote", "w-source");
    fillTags($("w-tags"), noteTags(note));
    var href = safeUrl(note.link);
    $("w-link").hidden = !href; if (href) $("w-link").href = href; else $("w-link").removeAttribute("href");
    $("w-title").value = store.get("dt_" + note.id);
    $("w-body").value = store.get("db_" + note.id);
    status("r-write", "", "");
    renderPrev();
    go("write");
  }
  function renderPrev() {
    var mine = refls.filter(function (r) { return active && r.note_id === active.id; });
    $("w-prev").textContent = "";
    $("w-prev-wrap").hidden = !mine.length;
    mine.forEach(function (r) { $("w-prev").appendChild(listButton(r.title || titleFrom(r.body), "Tap to read", shortDate(r.created_at), function () { openRead(r); })); });
  }
  $("w-body").addEventListener("input", function () { if (active) store.set("db_" + active.id, $("w-body").value); });
  $("w-title").addEventListener("input", function () { if (active) store.set("dt_" + active.id, $("w-title").value); });
  $("b-reflect").addEventListener("click", function () {
    if (!active) return;
    var body = $("w-body").value.trim();
    if (!body) { status("r-write", "bad", "There is nothing to save yet."); return; }
    var note = active;
    $("b-reflect").disabled = true;
    status("r-write", "", "Saving...");
    api("POST", "/api/reflections", { note_id: note.id, title: oneLine($("w-title").value), body: body }).then(function (d) {
      var r = d.reflection;
      refls.unshift(r);
      store.del("db_" + note.id); store.del("dt_" + note.id);
      if (active === note) { $("w-body").value = ""; $("w-title").value = ""; renderPrev(); }
      status("r-write", "ok", "Saved. You will find it in the Library under Your reflections.");
      if (craftReady()) {
        var first = note.craft_doc_id ? Promise.resolve() : copyNote(note);
        first.then(function () { return copyReflection(r); }).then(function () {
          status("r-write", "ok", "Saved. A copy is in Craft.");
        }, function (e) {
          status("r-write", "bad", "Saved here. The Craft copy did not go through, and it is waiting in Settings. " + sayCraft(e));
        }).then(showWaiting);
      }
    }).catch(function (e) { status("r-write", "bad", "Not saved. Your writing is still in the box above. " + say(e)); })
      .then(function () { $("b-reflect").disabled = false; });
  });
  var resetDelNote = armable($("b-del-note"), "Delete this note", function () {
    if (!active) return;
    var note = active;
    api("DELETE", "/api/notes/" + note.id).then(function () {
      notes = notes.filter(function (n) { return n.id !== note.id; });
      refls = refls.filter(function (r) { return r.note_id !== note.id; });
      store.del("db_" + note.id); store.del("dt_" + note.id);
      active = null;
      libNote = "Deleted.";
      go("library");
    }).catch(function (e) { status("r-write", "bad", say(e)); });
  });

  /* ---------- read a reflection ---------- */
  var reading = null;
  function openRead(r) {
    reading = r;
    resetDelRefl();
    $("rd-title").textContent = r.title || titleFrom(r.body);
    $("rd-meta").textContent = "Written by " + me.name + ", " + longDate(r.created_at) + ". My own words.";
    var n = notes.filter(function (x) { return x.id === r.note_id; })[0];
    $("rd-note-card").hidden = !n;
    if (n) showNote(n, "rd-quote", "rd-source");
    fillParagraphs($("rd-body"), r.body);
    fillTags($("rd-tags"), reflTags(r));
    var href = craftHref(r.craft_link);
    $("rd-craft").hidden = !href; if (href) $("rd-craft").href = href; else $("rd-craft").removeAttribute("href");
    status("r-read", "", "");
    go("read");
  }
  var resetDelRefl = armable($("b-del-refl"), "Delete this reflection", function () {
    if (!reading) return;
    var r = reading;
    api("DELETE", "/api/reflections/" + r.id).then(function () {
      refls = refls.filter(function (x) { return x.id !== r.id; });
      reading = null;
      libNote = "Deleted.";
      go("library");
    }).catch(function (e) { status("r-read", "bad", say(e)); });
  });

  /* ---------- settings ---------- */
  function putSettings(body) {
    return api("PUT", "/api/settings", body).then(function (d) { me = d.user; settings = d.settings; return d; });
  }
  function showSettings() {
    $("s-name").value = me.name;
    $("acc-email").textContent = LOCAL ? "Your notes are kept on this computer, in this browser. They are not on your phone or on any other computer. Clearing this browser's saved data would erase them, so download a copy now and then." : "Signed in as " + me.email + ".";
    $("p-user").value = me.email;
    $("c-on").checked = !!settings.craft_on;
    var connected = !!settings.craft_base;
    $("s-link").value = "";
    $("s-link").placeholder = connected ? "Connected. Paste a new one to change it." : "https://mcp.craft.do/links/...";
    $("b-connect").textContent = connected ? "Check the Craft connection" : "Connect to Craft";
    $("b-forget").hidden = !connected;
    $("folder-field").hidden = true;
    status("r-name", "", ""); status("r-pass", "", "");
    if (connected) loadFolders(false).catch(function (e) { status("r-craft", "bad", sayCraft(e)); });
    showWaiting();
  }
  $("s-name").addEventListener("change", function () {
    var name = $("s-name").value.trim();
    if (!name) { status("r-name", "bad", "Add your first name."); return; }
    putSettings({ name: name }).then(function () { status("r-name", "ok", "Saved."); }, function (e) { status("r-name", "bad", say(e)); });
  });
  function loadFolders(announce, base) {
    return craft("GET", "/folders", undefined, base).then(function (d) {
      var list = flatten(d.items, "", []);
      var sel = $("s-folder"); sel.textContent = "";
      var saved = settings.craft_folder;
      var auto = list.filter(function (f) { return f.leaf === "Notes App"; })[0];
      var pick = saved || (auto ? auto.id : "");
      var first = document.createElement("option"); first.value = ""; first.textContent = "Choose a folder"; sel.appendChild(first);
      list.forEach(function (f) { var o = document.createElement("option"); o.value = f.id; o.textContent = f.name; if (f.id === pick) o.selected = true; sel.appendChild(o); });
      $("folder-field").hidden = false;
      return { pick: pick, name: pick ? (list.filter(function (f) { return f.id === pick; })[0] || {}).name || "" : "", announce: announce };
    });
  }
  $("b-connect").addEventListener("click", function () {
    var raw = $("s-link").value.trim();
    var base = raw ? cleanLink(raw) : settings.craft_base;
    if (!base) { status("r-craft", "bad", raw ? "That does not look like a Craft link. It should start with https://mcp.craft.do/links/ or https://connect.craft.do/links/" : "Paste your Craft link first."); return; }
    $("b-connect").disabled = true;
    status("r-craft", "", "Checking Craft...");
    // Try the link against Craft first. It is only kept if Craft accepts it.
    var saveLink = raw ? function () { return putSettings({ craft_link: raw }); } : function () { return Promise.resolve(); };
    craft("GET", "/folders", undefined, base).then(saveLink).then(function () { return loadFolders(true); }).then(function (f) {
      var done = (f.pick && f.pick !== settings.craft_folder) ? putSettings({ craft_folder: f.pick, craft_folder_name: f.name }) : Promise.resolve();
      return done.then(function () {
        status("r-craft", "ok", settings.craft_folder ? "Connected. Copies will go to the folder shown above." : "Connected. Now choose the folder for the copies.");
        showSettingsAfterConnect();
      });
    }).catch(function (e) { status("r-craft", "bad", e && e.code === "api" ? say(e) : sayCraft(e)); })
      .then(function () { $("b-connect").disabled = false; });
  });
  function showSettingsAfterConnect() {
    $("s-link").value = "";
    $("s-link").placeholder = "Connected. Paste a new one to change it.";
    $("b-connect").textContent = "Check the Craft connection";
    $("b-forget").hidden = false;
    showWaiting();
  }
  $("s-folder").addEventListener("change", function () {
    var sel = $("s-folder");
    var name = sel.value ? sel.options[sel.selectedIndex].textContent : "";
    var body = { craft_folder: sel.value, craft_folder_name: name };
    if (!sel.value) body.craft_on = false;
    putSettings(body).then(function () {
      $("c-on").checked = !!settings.craft_on;
      status("r-craft", sel.value ? "ok" : "", sel.value ? "Saved. Copies will go to " + name + "." : "Choose the folder for the copies.");
      showWaiting();
    }, function (e) { status("r-craft", "bad", say(e)); });
  });
  $("c-on").addEventListener("change", function () {
    var want = $("c-on").checked;
    putSettings({ craft_on: want }).then(function () {
      status("r-craft", "ok", want ? "On. New notes and reflections will also be copied to Craft." : "Off. Nothing new will be sent to Craft.");
      showWaiting();
    }, function (e) { $("c-on").checked = !want; status("r-craft", "bad", say(e)); });
  });
  $("b-forget").addEventListener("click", function () {
    putSettings({ craft_link: "" }).then(function () {
      status("r-craft", "ok", "Disconnected. Nothing in Craft was changed.");
      showSettings();
    }, function (e) { status("r-craft", "bad", say(e)); });
  });
  $("f-pass").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var next = $("p-next").value;
    if (next.length < 10) { status("r-pass", "bad", "Use a new password of at least 10 characters."); return; }
    $("b-pass").disabled = true;
    api("POST", "/api/password", { current: $("p-current").value, next: next }).then(function () {
      $("p-current").value = ""; $("p-next").value = "";
      status("r-pass", "ok", "Password changed. Your other devices were signed out.");
    }, function (e) { status("r-pass", "bad", say(e)); }).then(function () { $("b-pass").disabled = false; });
  });
  $("b-export-local").addEventListener("click", function () {
    try { localExport(); status("r-export", "ok", "Downloaded. Look in your Downloads folder."); } catch (e) { status("r-export", "bad", "The download did not start. Try again."); }
  });
  $("b-logout").addEventListener("click", function () {
    api("POST", "/api/logout").then(function () { me = null; return start(); }, function (e) { status("r-pass", "bad", say(e)); });
  });

  /* ---------- updates ---------- */
  function checkVersion() {
    fetch("version.json?t=" + Date.now(), { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
      if (v && String(v.version) !== APP_VERSION) $("update").hidden = false;
    }).catch(function () {});
  }
  $("b-refresh").addEventListener("click", function () { location.reload(); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkVersion(); });

  setKind("quote");
  start();
  checkVersion();
})();

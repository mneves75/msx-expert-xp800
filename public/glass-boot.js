(function () {
  "use strict";
  var ALLOWED_ORIGIN = "https://msx.mvneves.dev";
  var GLASS_HOST = "/_glass";
  var GLASS_SCRIPT = "/_glass/s.js";
  var PROJECT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

  if (typeof location === "undefined" || location.origin !== ALLOWED_ORIGIN) return;
  var script = typeof document !== "undefined" ? document.currentScript : null;
  if (!script) return;

  var project = script.getAttribute("data-project") || "";
  var host = script.getAttribute("data-host") || "";
  var persistence = script.getAttribute("data-persistence") || "cookieless";
  if (!PROJECT_PATTERN.test(project) || host !== GLASS_HOST || persistence !== "cookieless") return;

  function isGlassUrl(input) {
    try {
      var raw =
        typeof input === "string"
          ? input
          : input && typeof input.url === "string"
            ? input.url
            : typeof URL !== "undefined" && input instanceof URL
              ? input.href
              : "";
      if (!raw) return false;
      var parsed = new URL(raw, location.href);
      return (
        parsed.origin === location.origin &&
        (parsed.pathname === GLASS_HOST || parsed.pathname.indexOf(GLASS_HOST + "/") === 0)
      );
    } catch (_e) {
      return false;
    }
  }

  var origFetch =
    typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : null;

  if (origFetch && !window.fetch.__msxGlass) {
    var guardedFetch = function (input, init) {
      if (isGlassUrl(input)) {
        var next = {};
        if (init && typeof init === "object") {
          for (var k in init) {
            if (Object.prototype.hasOwnProperty.call(init, k)) next[k] = init[k];
          }
        }
        next.referrerPolicy = "no-referrer";
        return origFetch(input, next);
      }
      return origFetch(input, init);
    };
    guardedFetch.__msxGlass = true;
    window.fetch = guardedFetch;
  }

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function" &&
    origFetch &&
    !navigator.sendBeacon.__msxGlass
  ) {
    var origBeacon = navigator.sendBeacon.bind(navigator);
    var guardedBeacon = function (url, data) {
      if (isGlassUrl(url)) {
        try {
          var p = origFetch(url, {
            method: "POST",
            body: data,
            keepalive: true,
            referrerPolicy: "no-referrer",
          });
          if (p && typeof p.catch === "function") p.catch(function () {});
          return true;
        } catch (_e) {
          return false;
        }
      }
      return origBeacon(url, data);
    };
    guardedBeacon.__msxGlass = true;
    try {
      navigator.sendBeacon = guardedBeacon;
    } catch (_e) {}
  }

  function cleanUrl(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      u.search = "";
      u.hash = "";
      return u.href;
    } catch (_e) {
      return null;
    }
  }

  function cleanReferrer(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      if (u.origin === location.origin) {
        u.search = "";
        u.hash = "";
        return u.href;
      }
      return u.origin;
    } catch (_e) {
      return null;
    }
  }

  function beforeSend(ev) {
    if (!ev || typeof ev !== "object") return null;
    ev.distinct_id = null;
    ev.user_id = null;
    ev.session_id = null;
    ev.url = cleanUrl(ev.url) || location.origin + location.pathname;
    ev.referrer = cleanReferrer(ev.referrer);
    if (ev.props && typeof ev.props.source === "string") {
      ev.props.source = cleanUrl(ev.props.source) || "";
    }
    return ev;
  }

  function initGlass() {
    if (typeof window === "undefined" || !window.glass || typeof window.glass.init !== "function") {
      return;
    }
    window.glass.init({
      host: host,
      project: project,
      persistence: "cookieless",
      replay: false,
      flags: false,
      autocapture: { pageviews: true, clicks: false, errors: false, webVitals: true },
      beforeSend: beforeSend,
    });
  }

  if (typeof window !== "undefined" && window.glass && typeof window.glass.init === "function") {
    initGlass();
    return;
  }

  var loader = document.createElement("script");
  loader.src = GLASS_SCRIPT;
  loader.defer = true;
  loader.referrerPolicy = "no-referrer";
  loader.fetchPriority = "low";
  loader.addEventListener("load", initGlass, { once: true });
  (document.head || document.documentElement).appendChild(loader);
})();

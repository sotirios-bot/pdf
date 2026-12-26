// Frontend logic: homepage file picker and the upload/convert form on tool pages.
(function () {
  "use strict";

  var lang = document.documentElement.lang || "en";

  // Push a custom event to the GTM dataLayer (for GA4 tracking).
  function track(event, params) {
    window.dataLayer = window.dataLayer || [];
    var payload = { event: event };
    if (params) for (var k in params) payload[k] = params[k];
    window.dataLayer.push(payload);
  }

  // ----- Header menus: a mouse opens them by hovering, a tap or the keyboard
  // toggles them. Without this script, plain CSS opens them. -----
  document.documentElement.classList.add("js");
  var dropdowns = [].slice.call(document.querySelectorAll(".nav-dropdown, .lang-dropdown"));
  function openMenu(which) {
    dropdowns.forEach(function (d) {
      d.classList.toggle("open", d === which);
      d.querySelector("button").setAttribute("aria-expanded", d === which);
    });
  }
  openMenu(null);
  dropdowns.forEach(function (d) {
    var button = d.querySelector("button");
    var pointer = "";
    d.addEventListener("pointerenter", function (e) {
      if (e.pointerType === "mouse") openMenu(d);
    });
    d.addEventListener("pointerleave", function (e) {
      if (e.pointerType === "mouse") openMenu(null);
    });
    button.addEventListener("pointerdown", function (e) { pointer = e.pointerType; });
    button.addEventListener("click", function () {
      if (pointer !== "mouse") openMenu(d.classList.contains("open") ? null : d);
      pointer = ""; // keyboard clicks have no pointerdown
    });
    d.addEventListener("focusout", function (e) {
      if (e.relatedTarget && !d.contains(e.relatedTarget)) openMenu(null);
    });
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest(".nav-dropdown, .lang-dropdown")) openMenu(null);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    dropdowns.forEach(function (d) {
      if (d.classList.contains("open")) d.querySelector("button").focus();
    });
    openMenu(null);
  });

  // ----- Hand a file picked on the homepage over to the tool page, through the
  // browser's own storage (IndexedDB), so nobody has to pick it twice. -----
  function handoffStore(mode, use) {
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open("pdfconvertme", 1);
      open.onupgradeneeded = function () { open.result.createObjectStore("handoff"); };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var db = open.result;
        var tx = db.transaction("handoff", mode);
        var req = use(tx.objectStore("handoff"));
        tx.oncomplete = function () { db.close(); resolve(req && req.result); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
      };
    });
  }

  // ----- Homepage hero uploader: detect the dropped file's type and suggest
  // matching tools (the actual conversion happens on the tool page). -----
  var heroUpload = document.getElementById("heroUpload");
  if (heroUpload) {
    var heroFile = document.getElementById("heroFile");
    var heroDrop = heroUpload.querySelector(".drop-zone--hero");
    var heroSuggest = document.getElementById("heroSuggest");
    var heroList = heroSuggest.querySelector(".hero-suggest-list");
    var heroHeadingEl = document.getElementById("heroSuggestHeading");
    var heroUrl = document.getElementById("heroUrl");
    var heroUrlBtn = document.getElementById("heroUrlBtn");
    var suggestData = {}, suggestCopy = {};
    try { suggestData = JSON.parse(document.getElementById("heroSuggestData").textContent); } catch (e) {}
    try { suggestCopy = JSON.parse(document.getElementById("heroSuggestCopy").textContent); } catch (e) {}

    var extOf = function (name) {
      var m = /\.([a-z0-9]+)$/i.exec(name || "");
      return m ? m[1].toLowerCase() : "";
    };
    var saved = Promise.reject(); // resolves once the chosen file is stored
    saved.catch(function () {});
    var pick = function (file) {
      if ("indexedDB" in window) {
        saved = handoffStore("readwrite", function (store) { return store.put(file, "file"); });
        saved.catch(function () {});
      }
      showSuggestions(extOf(file.name));
    };
    // Open the tool with the file already loaded; if storing it failed, the link
    // simply opens the tool.
    heroList.addEventListener("click", function (e) {
      var a = e.target.closest("a");
      if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      saved.then(
        function () { window.location.href = a.href + "#file"; },
        function () { window.location.href = a.href; }
      );
    });
    var showSuggestions = function (ext) {
      var tools = suggestData[ext] || [];
      heroList.innerHTML = "";
      if (tools.length) {
        heroHeadingEl.textContent = suggestCopy.heading || "";
        tools.forEach(function (t) {
          var a = document.createElement("a");
          a.className = "hero-suggest-tool";
          a.href = t.href;
          a.textContent = t.name;
          heroList.appendChild(a);
        });
      } else {
        heroHeadingEl.textContent = suggestCopy.none || "";
      }
      heroSuggest.hidden = false;
      track("home_file_detected", { language: lang, file_type: ext || "unknown" });
    };
    heroFile.addEventListener("change", function () {
      if (this.files && this.files[0]) pick(this.files[0]);
    });
    ["dragenter", "dragover"].forEach(function (ev) {
      heroDrop.addEventListener(ev, function (e) { e.preventDefault(); heroDrop.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      heroDrop.addEventListener(ev, function (e) { e.preventDefault(); heroDrop.classList.remove("dragover"); });
    });
    heroDrop.addEventListener("drop", function (e) {
      if (e.dataTransfer.files.length) pick(e.dataTransfer.files[0]);
    });
    if (heroUrlBtn) {
      heroUrlBtn.addEventListener("click", function () {
        showSuggestions(extOf((heroUrl.value || "").split("?")[0].split("#")[0]));
      });
    }
  }

  // ----- Converter (tool pages only) -----
  var form = document.getElementById("convertForm");
  if (!form) return;

  var fileInput = document.getElementById("fileInput");
  var dropZone = document.getElementById("dropZone");
  var fileNameEl = document.getElementById("fileName");
  var convertBtn = document.getElementById("convertBtn");
  var statusMsg = document.getElementById("statusMsg");
  var downloadLink = document.getElementById("downloadLink");
  var resultInfo = document.getElementById("resultInfo");
  var againBtn = document.getElementById("againBtn");
  var originalSize = 0;

  // Sizes in the page's own units, counted in thousands like the exact-size pages.
  var units = (form.dataset.units || "KB|MB").split("|");
  function fmtSize(bytes) {
    var kb = bytes / 1000;
    var big = kb >= 999.5;
    var n = big ? kb / 1000 : kb;
    var digits = n < 10 ? 1 : 0;
    return n.toLocaleString(lang, { minimumFractionDigits: big ? digits : 0, maximumFractionDigits: digits }) + "\u00a0" + units[big ? 1 : 0];
  }
  function resetForm() {
    selectedFiles = [];
    fileInput.value = "";
    fileNameEl.hidden = true;
    if (downloadLink.href) { try { URL.revokeObjectURL(downloadLink.href); } catch (e) {} }
    downloadLink.hidden = true;
    if (resultInfo) resultInfo.hidden = true;
    if (againBtn) againBtn.hidden = true;
    if (paramInput) paramInput.value = "";
    convertBtn.disabled = true;
    setStatus("");
    showProgress(false);
  }

  var MAX_BYTES = 20 * 1024 * 1024; // 20 MB
  // The hosting platform rejects request bodies over 4.5 MB; larger files are
  // processed in the browser instead.
  var UPLOAD_LIMIT = 4 * 1024 * 1024;
  var msg = {
    converting: form.dataset.msgConverting,
    ready: form.dataset.msgReady,
    error: form.dataset.msgError,
    fileType: form.dataset.msgFiletype,
    tooLarge: form.dataset.msgToolarge
  };
  var errorCopy = {};
  try { errorCopy = JSON.parse(document.getElementById("errorCopy").textContent); } catch (e) {}
  // Server error code -> key in the translated error messages.
  var ERROR_KEYS = {
    LOCKED: "locked", WRONG_PASSWORD: "wrongPassword", NOT_ENCRYPTED: "notEncrypted",
    PASSWORD_CHARS: "passwordChars", NOT_PDF: "notPdf", NO_TEXT: "noText", NO_IMAGES: "noImages",
    NO_CONTENT: "noContent", BAD_PAGES: "badPages", ALL_PAGES: "allPages"
  };
  var endpoint = form.dataset.endpoint || "/api/convert";
  var outputExt = form.dataset.ext || "pdf";
  var acceptRe = new RegExp("\\.(" + (form.dataset.acceptExt || "pdf") + ")$", "i");
  var targetBytes = Number(form.dataset.targetBytes) || 0;
  var multiple = fileInput.multiple;
  var paramInput = document.getElementById("paramInput");
  var selectedFiles = [];

  function setStatus(text, isError) {
    statusMsg.textContent = text || "";
    statusMsg.classList.toggle("error", !!isError);
  }

  // Indeterminate progress bar, created once and shown during a conversion.
  var progressBar = null;
  function showProgress(on) {
    if (on && !progressBar) {
      progressBar = document.createElement("div");
      progressBar.className = "progress";
      progressBar.setAttribute("aria-hidden", "true");
      progressBar.innerHTML = "<span></span>";
      statusMsg.parentNode.insertBefore(progressBar, statusMsg.nextSibling);
    }
    if (progressBar) progressBar.hidden = !on;
  }

  function isAccepted(file) {
    return acceptRe.test(file.name);
  }

  function chooseFiles(list) {
    var arr = Array.prototype.slice.call(list || []).filter(isAccepted);
    if (!arr.length) {
      setStatus(msg.fileType, true);
      return;
    }
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].size > MAX_BYTES) {
        setStatus(msg.tooLarge, true);
        return;
      }
    }
    if (!multiple) arr = arr.slice(0, 1);
    selectedFiles = arr;
    originalSize = arr.reduce(function (s, f) { return s + f.size; }, 0);
    fileNameEl.textContent = arr.map(function (f) { return f.name; }).join(", ");
    fileNameEl.hidden = false;
    convertBtn.disabled = false;
    setStatus("");
    downloadLink.hidden = true;
    if (resultInfo) resultInfo.hidden = true;
    if (againBtn) againBtn.hidden = true;
  }

  if (againBtn) againBtn.addEventListener("click", resetForm);

  // "Try it with a sample file" on the compression pages.
  var sampleBtn = document.getElementById("sampleBtn");
  if (sampleBtn) {
    sampleBtn.addEventListener("click", function () {
      var url = sampleBtn.dataset.sample;
      sampleBtn.disabled = true;
      fetch(url)
        .then(function (res) {
          if (!res.ok) throw new Error(res.status);
          return res.blob();
        })
        .then(function (blob) {
          chooseFiles([new File([blob], url.split("/").pop(), { type: "application/pdf" })]);
          convertBtn.focus();
        })
        .catch(function () { setStatus(msg.error, true); })
        .then(function () { sampleBtn.disabled = false; });
    });
  }

  fileInput.addEventListener("change", function () {
    chooseFiles(this.files);
  });

  // Drag & drop
  ["dragenter", "dragover"].forEach(function (ev) {
    dropZone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropZone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    dropZone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropZone.classList.remove("dragover");
    });
  });
  dropZone.addEventListener("drop", function (e) {
    if (e.dataTransfer.files.length) chooseFiles(e.dataTransfer.files);
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!selectedFiles.length) return;
    if (multiple && selectedFiles.length < 2) {
      setStatus(form.dataset.msgMin || msg.error, true);
      return;
    }
    var paramVal = "";
    if (paramInput) {
      // Spaces can be part of a password; elsewhere they're typing noise.
      paramVal = paramInput.type === "password" ? paramInput.value : paramInput.value.trim();
      if (!paramVal) {
        setStatus(paramInput.labels[0].textContent, true);
        paramInput.focus();
        return;
      }
    }

    // GA4: file(s) uploaded for processing.
    track(
      "pdf_upload",
      multiple
        ? { language: lang, file_count: selectedFiles.length }
        : { language: lang, file_size_mb: Math.round((selectedFiles[0].size / 1048576) * 100) / 100 }
    );

    convertBtn.disabled = true;
    downloadLink.hidden = true;
    setStatus(msg.converting);
    showProgress(true);

    // Failures carry a `code`; HTTP 413 means the server won't take the size.
    function onServer() {
      var url = endpoint;
      var options = { method: "POST" };
      if (multiple) {
        options.body = new FormData();
        selectedFiles.forEach(function (f) {
          options.body.append("files", f);
        });
      } else {
        options.body = selectedFiles[0];
        options.headers = {
          "Content-Type": selectedFiles[0].type || "application/octet-stream",
          "X-Filename": encodeURIComponent(selectedFiles[0].name)
        };
        if (paramVal) {
          // Sensitive params (e.g. passwords) go in a header so they never land
          // in the URL/query string (and therefore not in access logs).
          if (paramInput.dataset.paramIn === "header") {
            options.headers[paramInput.dataset.paramHeader || "x-pdf-password"] = encodeURIComponent(paramVal);
          } else {
            url +=
              (url.indexOf("?") >= 0 ? "&" : "?") +
              encodeURIComponent(paramInput.dataset.param) +
              "=" +
              encodeURIComponent(paramVal);
          }
        }
      }
      return fetch(url, options).then(function (res) {
        if (res.ok) return res.blob();
        if (res.status === 413) throw { code: "TOO_LARGE" };
        return res.json().catch(function () { return {}; }).then(function (body) {
          throw { code: body.code };
        });
      });
    }
    // The same tools, run right here in the browser: nothing is uploaded, so
    // the server's size limit doesn't apply.
    function inBrowser() {
      return new Promise(function (go) { setTimeout(go, 50); }) // let the progress bar paint first
        .then(function () { return import(form.dataset.local); })
        .then(function (tools) { return tools.run(endpoint, selectedFiles, paramVal); });
    }

    var request =
      originalSize > UPLOAD_LIMIT
        ? inBrowser()
        : onServer().catch(function (err) {
            if (err.code === "TOO_LARGE") return inBrowser();
            throw err;
          });

    request
      .then(function (blob) {
        var url2 = URL.createObjectURL(blob);
        downloadLink.href = url2;
        var base = multiple ? "merged" : selectedFiles[0].name.replace(/\.[^.]+$/, "");
        downloadLink.download = base + "." + outputExt;
        downloadLink.hidden = false;
        if (resultInfo) {
          resultInfo.textContent = base + "." + outputExt + " · " + fmtSize(originalSize) + " → " + fmtSize(blob.size);
          resultInfo.hidden = false;
        }
        if (againBtn) againBtn.hidden = false;
        // Exact-size pages: say so when the file can't get that small.
        var missed = targetBytes && blob.size > targetBytes;
        setStatus(missed ? form.dataset.msgMissed : msg.ready, missed);
        showProgress(false);
        convertBtn.disabled = false;
      })
      .catch(function (err) {
        setStatus((err && errorCopy[ERROR_KEYS[err.code]]) || msg.error, true);
        showProgress(false);
        convertBtn.disabled = false;
      });
  });

  // Arriving from the homepage with a file already chosen.
  if (location.hash === "#file" && "indexedDB" in window) {
    history.replaceState(null, "", location.pathname + location.search);
    handoffStore("readonly", function (store) { return store.get("file"); })
      .then(function (file) {
        if (file) chooseFiles([file]);
        return handoffStore("readwrite", function (store) { return store.delete("file"); });
      })
      .catch(function () {});
  }

  // GA4: the user clicked to download the converted file. The event name is
  // per-tool (e.g. excel_download, download_word) via data-download-event.
  downloadLink.addEventListener("click", function () {
    track(form.dataset.downloadEvent || "file_download", { language: lang });
  });
})();

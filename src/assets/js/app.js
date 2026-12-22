// Frontend logic for the PDF → Excel converter.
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

  // Language switcher: navigate to the selected locale route.
  var langSelect = document.getElementById("langSelect");
  if (langSelect) {
    langSelect.addEventListener("change", function () {
      if (this.value) window.location.href = this.value;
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
      if (this.files && this.files[0]) showSuggestions(extOf(this.files[0].name));
    });
    ["dragenter", "dragover"].forEach(function (ev) {
      heroDrop.addEventListener(ev, function (e) { e.preventDefault(); heroDrop.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      heroDrop.addEventListener(ev, function (e) { e.preventDefault(); heroDrop.classList.remove("dragover"); });
    });
    heroDrop.addEventListener("drop", function (e) {
      if (e.dataTransfer.files.length) showSuggestions(extOf(e.dataTransfer.files[0].name));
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

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    var kb = bytes / 1024;
    if (kb < 1024) return (kb < 10 ? kb.toFixed(1) : Math.round(kb)) + " KB";
    var mb = kb / 1024;
    return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + " MB";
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
  var msg = {
    converting: form.dataset.msgConverting,
    ready: form.dataset.msgReady,
    error: form.dataset.msgError,
    fileType: form.dataset.msgFiletype,
    tooLarge: form.dataset.msgToolarge
  };
  var endpoint = form.dataset.endpoint || "/api/convert";
  var outputExt = form.dataset.ext || "pdf";
  var acceptRe = new RegExp("\\.(" + (form.dataset.acceptExt || "pdf") + ")$", "i");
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
    fileNameEl.textContent = arr.length === 1 ? arr[0].name : arr.length + " files";
    fileNameEl.hidden = false;
    convertBtn.disabled = false;
    setStatus("");
    downloadLink.hidden = true;
    if (resultInfo) resultInfo.hidden = true;
    if (againBtn) againBtn.hidden = true;
  }

  if (againBtn) againBtn.addEventListener("click", resetForm);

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
      paramVal = paramInput.value.trim();
      if (!paramVal) {
        setStatus(paramInput.placeholder, true);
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

    var request;
    if (multiple) {
      var fd = new FormData();
      selectedFiles.forEach(function (f) {
        fd.append("files", f);
      });
      request = fetch(endpoint, { method: "POST", body: fd });
    } else {
      var url = endpoint;
      var headers = {
        "Content-Type": selectedFiles[0].type || "application/octet-stream",
        "X-Filename": encodeURIComponent(selectedFiles[0].name)
      };
      if (paramVal) {
        // Sensitive params (e.g. passwords) go in a header so they never land
        // in the URL/query string (and therefore not in access logs).
        if (paramInput.dataset.paramIn === "header") {
          headers[paramInput.dataset.paramHeader || "x-pdf-password"] = encodeURIComponent(paramVal);
        } else {
          url +=
            (url.indexOf("?") >= 0 ? "&" : "?") +
            encodeURIComponent(paramInput.dataset.param) +
            "=" +
            encodeURIComponent(paramVal);
        }
      }
      request = fetch(url, {
        method: "POST",
        headers: headers,
        body: selectedFiles[0]
      });
    }

    request
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.blob();
      })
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
        setStatus(msg.ready);
        showProgress(false);
        convertBtn.disabled = false;
      })
      .catch(function () {
        setStatus(msg.error, true);
        showProgress(false);
        convertBtn.disabled = false;
      });
  });

  // GA4: the user clicked to download the converted file. The event name is
  // per-tool (e.g. excel_download, download_word) via data-download-event.
  downloadLink.addEventListener("click", function () {
    track(form.dataset.downloadEvent || "file_download", { language: lang });
  });
})();

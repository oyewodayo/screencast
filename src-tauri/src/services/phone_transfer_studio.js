// The phone app's studio tabs - Remote, Voice-over, Prompter and Beam - served by phone_transfer.rs
// as /studio.js next to phone_transfer_page.html, which hands it a small bridge (window.BC: send,
// on, toast, queue, haptic) over the same socket and uploads as everything else.
//
// One house style runs through all four: the three "cast arcs" of Briefcast's logo. They pulse as
// the on-air tally, fill one by one for a count-in, ripple with a voice, and radiate when something
// is beamed. Everything animates with CSS or requestAnimationFrame, and the microphone is only open
// while a take is rolling or VoicePace is listening.
(() => {
  const BC = window.BC;
  if (!BC) return;
  const $ = (id) => document.getElementById(id);
  const fmtClock = (secs) => {
    const s = Math.max(0, Math.floor(secs));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(r).padStart(2, "0")}`;
  };

  // ---- The cast arcs: a dot and three quarter-arcs, as in the logo. Each arc can be lit on its own.
  const ARCS = `<svg class="arcs" viewBox="0 0 48 48" aria-hidden="true"><circle cx="11" cy="37" r="4.2"/>` +
    [11, 20, 29].map((r, i) => `<path class="a${i + 1}" d="M11 ${37 - r} A${r} ${r} 0 0 1 ${11 + r} 37"/>`).join("") + `</svg>`;
  document.querySelectorAll("[data-arcs]").forEach((el) => (el.innerHTML = ARCS));
  const lightArcs = (el, n) => el && el.querySelectorAll("path").forEach((p, i) => p.classList.toggle("lit", i < n));

  // ---- Keep the screen awake while a studio tab is in use (a remote that dims mid-take is no remote).
  let wakeLock = null;
  let prompterOpen = false; // the Prompter's full-screen view (below)
  const wantAwake = () => ["remote", "voice", "prompter"].includes(BC.tab()) || prompterOpen || !!cam;
  async function syncWakeLock() {
    if (!("wakeLock" in navigator)) return;
    if (wantAwake() && document.visibilityState === "visible") {
      if (!wakeLock) try { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => (wakeLock = null)); } catch (_) {}
    } else if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  document.addEventListener("visibilitychange", syncWakeLock);
  BC.on("tab", syncWakeLock);
  window.addEventListener("focus", syncWakeLock);
  document.addEventListener("click", () => { if (wantAwake() && !wakeLock) syncWakeLock(); }, { passive: true });

  // ---- The desktop's state, mirrored (Dashboard sends "remote_state"; Whiteboard sends "slide_state").
  let pc = {
    recording: false, paused: false, elapsedMs: 0, canSwitchView: false, view: "screen",
    editing: null, playerTitle: null, playing: false, time: 0, duration: 0,
    volume: 1, muted: false, rate: 1, fullscreen: false, captions: false, hasCaptions: false,
    hasPrev: false, hasNext: false, canUndo: false, canRedo: false,
    mode: "sva", cameraSource: "none", phoneCam: "waiting",
  };
  let slide = { active: false, deckTitle: "", index: 0, total: 0, slideTitle: "", nextSlideTitle: null, notes: "", slides: [], laser: false, spotlight: false, pen: false, penColor: "#111111", canUndo: false, hasSlideInk: false, aspect: 16 / 9, preview: null };
  let slLaserMode = "touch"; // "touch" | "air"
  let slFullscreen = false;
  let pcAt = performance.now();
  let scrubbing = false;
  let volDragging = false;
  const recElapsed = () => (pc.elapsedMs + (pc.recording && !pc.paused ? performance.now() - pcAt : 0)) / 1000;
  const playTime = () => Math.min(pc.duration, pc.time + (pc.playing ? ((performance.now() - pcAt) / 1000) * (pc.rate || 1) : 0));

  BC.on("remote_state", (m) => {
    const was = pc;
    pc = { ...pc, ...(m.state || {}) };
    pcAt = performance.now();
    if (was.recording !== pc.recording) {
      BC.haptic(pc.recording ? [40, 60, 40] : [80]);
      if (pc.recording) prompterAutoStart(); else prompterAutoStop();
    }
    paintRemote();
    paintVoice();
  });
  let liveStudio = { active: false, layout: "grid", lowerThird: false, captions: false, recording: false, paused: false, sources: [] };
  function paintLiveStudio() {
    const card = $("studio-card");
    if (!card) return;
    const show = BC.connected() && !!liveStudio.active;
    card.hidden = !show;
    if (!show) return;
    const layoutNames = { grid: "Grid", spotlight: "Spotlight", pip: "PiP", "side-by-side": "Split", single: "Full" };
    $("st-layout-label").textContent = layoutNames[liveStudio.layout] || liveStudio.layout || "Live";
    const wrap = $("st-sources");
    wrap.innerHTML = "";
    (liveStudio.sources || []).forEach((src) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-btn" + (src.live ? " on" : "");
      btn.textContent = `${src.index} · ${src.name}`;
      btn.onclick = () => {
        BC.haptic(25);
        BC.send({ type: "remote", action: "studio-cut", value: src.index });
      };
      wrap.appendChild(btn);
    });
    document.querySelectorAll("[data-st-layout]").forEach((btn) => {
      const l = btn.getAttribute("data-st-layout");
      btn.classList.toggle("on", l === liveStudio.layout);
      btn.onclick = () => {
        BC.haptic(20);
        BC.send({ type: "remote", action: "studio-layout", value: l });
      };
    });
    const ltBtn = $("st-lower-third");
    ltBtn.classList.toggle("on", !!liveStudio.lowerThird);
    ltBtn.onclick = () => { BC.haptic(20); BC.send({ type: "remote", action: "studio-lower-third" }); };
    const ccBtn = $("st-captions");
    ccBtn.classList.toggle("on", !!liveStudio.captions);
    ccBtn.onclick = () => { BC.haptic(20); BC.send({ type: "remote", action: "studio-captions" }); };
    const markBtn = $("st-mark");
    markBtn.onclick = () => { BC.haptic(25); BC.send({ type: "remote", action: "studio-mark" }); };
    const recBtn = $("st-rec");
    recBtn.classList.toggle("danger", !!liveStudio.recording || !!liveStudio.paused);
    recBtn.textContent = liveStudio.recording || liveStudio.paused ? "Stop Rec" : "Rec";
    recBtn.onclick = () => { BC.haptic(35); BC.send({ type: "remote", action: "studio-record" }); };
    const stopBtn = $("st-stop");
    stopBtn.onclick = () => { BC.haptic(40); BC.send({ type: "remote", action: "studio-stop" }); };
  }
  BC.on("live_studio_state", (m) => {
    const prev = liveStudio.active;
    liveStudio = { ...liveStudio, ...(m.state || {}) };
    if (liveStudio.active && !prev) BC.haptic([20, 30, 20]);
    paintLiveStudio();
  });
  BC.on("slide_state", (m) => {
    const prevActive = slide.active;
    slide = { ...slide, ...(m.state || {}) };
    if (slide.active && !prevActive) BC.haptic([20, 30, 20]);
    paintSlideRemote();
    paintRemote();
  });
  BC.on("disconnected", () => {
    pc = { ...pc, recording: false, editing: null, playerTitle: null, playing: false, phoneCam: "waiting" };
    slide = { ...slide, active: false };
    liveStudio = { ...liveStudio, active: false };
    paintLiveStudio();
    paintSlideRemote();
    paintRemote();
    paintVoice();
  });

  // ---- Tally: while the computer records, the whole phone says so - on every tab.
  function paintTally() {
    const on = pc.recording && BC.connected();
    document.body.classList.toggle("onair", on && !pc.paused);
    document.body.classList.toggle("onair-paused", on && pc.paused);
    $("onair").hidden = !on;
    if (on) $("onair-time").textContent = fmtClock(recElapsed());
  }
  setInterval(() => { paintTally(); if (pc.recording && BC.tab() === "remote") $("rec-time").textContent = fmtClock(recElapsed()); if (pc.playing && BC.tab() === "remote") paintPadTime(); }, 250);

  // ---- Count-in: three arcs fill, one per second, each with a tap of the haptic engine. Tap to cancel.
  function countIn(label) {
    return new Promise((resolve) => {
      const el = $("countin");
      $("countin-label").textContent = label;
      el.hidden = false;
      const arcs = el.querySelector(".arcs");
      let n = 3, timer = 0;
      const step = () => {
        if (n === 0) { finish(true); return; }
        $("countin-num").textContent = n;
        lightArcs(arcs, 4 - n);
        BC.haptic(n === 1 ? 60 : 30);
        n--; timer = setTimeout(step, 1000);
      };
      const finish = (go) => { clearTimeout(timer); el.hidden = true; el.onclick = null; lightArcs(arcs, 0); resolve(go); };
      el.onclick = () => finish(false);
      step();
    });
  }

  // =============================== Remote ===============================
  const MODE_WORDS = { sva: "screen + camera", sa: "screen + mic", s: "the screen", va: "camera + mic", v: "the camera", a: "audio" };
  const recMain = $("rec-main");
  function paintSlideRemote() {
    const connected = BC.connected();
    const show = connected && !!slide.active && slide.total > 0;
    $("slide-card").hidden = !show;
    if (!show) {
      if (slFullscreen) setSlideFullscreen(false);
      stopAirPointer(false);
      hideLocalPointer();
      clearLocalInk();
      return;
    }
    const total = Math.max(1, slide.total || 1);
    const idx = Math.max(0, Math.min(total - 1, slide.index || 0));
    const titleText = slide.slideTitle || `Slide ${idx + 1}`;
    const nextText = slide.nextSlideTitle ? `Next: ${slide.nextSlideTitle}` : "End of presentation";
    $("sl-count").textContent = `${idx + 1} / ${total}`;
    $("sl-deck").textContent = slide.deckTitle || "Presentation";
    $("sl-progress").style.width = `${((idx + 1) / total) * 100}%`;
    $("sl-title").textContent = titleText;
    $("sl-next").textContent = nextText;
    $("sl-title-fb").textContent = titleText;
    $("sl-next-fb").textContent = nextText;
    $("sl-prev").disabled = idx <= 0;
    $("sl-next-btn").disabled = idx >= total - 1;
    $("sl-laser").classList.toggle("on", !!slide.laser);
    $("sl-spotlight").classList.toggle("spot-on", !!slide.spotlight);
    $("sl-pen").classList.toggle("on", !!slide.pen);

    const stage = $("sl-stage");
    const hasPreview = typeof slide.preview === "string" && slide.preview.startsWith("data:image/");
    const aspect = Number(slide.aspect) > 0.3 && Number(slide.aspect) < 4 ? Number(slide.aspect) : 16 / 9;
    const pointerActive = !!slide.laser || !!slide.spotlight;
    stage.style.setProperty("--sl-aspect", String(aspect));
    stage.classList.toggle("has-preview", hasPreview);
    stage.classList.toggle("laser-mode", !!slide.laser);
    stage.classList.toggle("spot-mode", !!slide.spotlight);
    stage.classList.toggle("pen-mode", !!slide.pen);
    const img = $("sl-preview");
    if (hasPreview) {
      if (img.src !== slide.preview) img.src = slide.preview;
      img.hidden = false;
    } else {
      img.hidden = true;
    }
    $("sl-fallback").hidden = hasPreview;
    $("sl-caption").hidden = !hasPreview;

    const pill = $("sl-pad-pill");
    if (slide.laser) {
      pill.hidden = false;
      pill.textContent = slLaserMode === "air" ? (airShining ? "Aiming laser" : "Air laser ready") : "Drag on slide to point";
    } else if (slide.spotlight) {
      pill.hidden = false;
      pill.textContent = slLaserMode === "air" ? (airShining ? "Aiming spotlight" : "Air spotlight ready") : "Drag on slide to spotlight";
    } else if (slide.pen) {
      pill.hidden = false;
      pill.textContent = "Draw on slide";
    } else {
      pill.hidden = true;
    }

    const laserBar = $("sl-laser-bar");
    laserBar.hidden = !pointerActive;
    laserBar.classList.toggle("spot-active", !!slide.spotlight);
    $("sl-pen-bar").hidden = !slide.pen;
    $("sl-laser-touch").classList.toggle("on", slLaserMode === "touch");
    $("sl-laser-air").classList.toggle("on", slLaserMode === "air");
    $("sl-air-wrap").hidden = slLaserMode !== "air";
    $("sl-air-label").textContent = slide.spotlight ? "Hold to Shine Spotlight" : "Hold to Shine Laser";
    $("sl-laser-hint").textContent = slLaserMode === "air"
      ? "Hold button & aim phone at screen"
      : slide.spotlight ? "Touch & drag to spotlight" : "Touch & drag on slide to point";

    if (!pointerActive) {
      stopAirPointer(false);
      hideLocalPointer();
    }
    if (!slide.pen) clearLocalInk();

    const activeColor = (slide.penColor || "#111111").toLowerCase();
    document.querySelectorAll("#sl-swatches .sl-swatch").forEach((b) => {
      b.classList.toggle("on", (b.dataset.color || "").toLowerCase() === activeColor);
    });
    $("sl-undo").disabled = !slide.canUndo;
    $("sl-clear-ink").disabled = !slide.hasSlideInk;

    const notesText = (slide.notes || "").trim();
    $("sl-notes-wrap").hidden = !notesText;
    if (notesText) $("sl-notes").textContent = notesText;
    const sel = $("sl-jump");
    const labels = Array.isArray(slide.slides) ? slide.slides : [];
    const sig = labels.join("\u0001");
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = "";
      labels.forEach((lbl, i) => {
        const opt = document.createElement("option");
        opt.value = String(i);
        opt.textContent = `${i + 1}. ${lbl}`;
        sel.appendChild(opt);
      });
    }
    if (document.activeElement !== sel) sel.value = String(idx);
  }

  function paintRemote() {
    paintTally();
    const connected = BC.connected();
    const activeMedia = connected ? (pc.playerTitle || pc.editing) : null;
    const dot = $("remote-dot");
    if (dot) dot.hidden = !(connected && (slide.active || activeMedia || pc.recording));
    recMain.classList.toggle("live", pc.recording);
    recMain.disabled = !connected;
    $("rec-label").textContent = pc.recording ? (pc.paused ? "Paused" : "Recording") : "Ready";
    $("rec-time").textContent = pc.recording ? fmtClock(recElapsed()) : "0:00";
    $("rec-hint").textContent = !connected ? "Connect to your computer to use the remote."
      : pc.recording ? "Hold to stop" : `Tap to record ${MODE_WORDS[pc.mode] || "on " + BC.host()}${cam && CAMERA_MODES.includes(pc.mode) ? " from this phone" : ""}`;
    $("rec-pause").hidden = !pc.recording;
    $("rec-pause").classList.toggle("on", pc.paused);
    $("rec-pause").setAttribute("aria-label", pc.paused ? "Resume" : "Pause");
    $("rec-view").hidden = !pc.canSwitchView;
    $("rec-view-label").textContent = pc.view === "camera" ? "Camera" : "Screen";
    paintModes();
    $("pad-card").hidden = !activeMedia;
    $("pad-empty").hidden = !!activeMedia || (connected && !!slide.active) || !connected;
    if (activeMedia) {
      $("pad-name").textContent = activeMedia;
      $("pad").classList.toggle("playing", pc.playing);
      $("pl-play").textContent = pc.playing ? "Pause" : "Play";
      $("pl-prev").hidden = !pc.hasPrev;
      $("pl-next").hidden = !pc.hasNext;
      $("pl-mute").textContent = pc.muted || pc.volume === 0 ? "🔇" : "🔊";
      $("pl-mute").classList.toggle("on", !!pc.muted);
      if (!volDragging) $("pl-vol").value = String(Math.round((pc.muted ? 0 : pc.volume ?? 1) * 100));
      const rate = pc.rate || 1;
      $("pl-rate").textContent = `${Number.isInteger(rate) ? rate : rate}×`;
      $("pl-rate").classList.toggle("on", rate !== 1);
      $("pl-cc").classList.toggle("on", !!pc.captions);
      $("pl-fs").classList.toggle("on", !!pc.fullscreen);
      $("pad-edit-row").hidden = !pc.editing;
      $("undo").disabled = !pc.canUndo; $("redo").disabled = !pc.canRedo;
      paintPadTime();
    }
  }
  function paintPadTime() {
    const t = playTime();
    $("pad-time").textContent = `${fmtClock(t)} / ${fmtClock(pc.duration)}`;
    if (!scrubbing) {
      $("pad-scrub").value = pc.duration > 0 ? String(Math.round((t / pc.duration) * 1000)) : "0";
    }
  }

  // Start: a count-in first, so you're ready when it rolls. Stop: hold - a pocket tap never ends a take.
  let holdTimer = 0;
  recMain.addEventListener("pointerdown", (e) => {
    if (!pc.recording || recMain.disabled) return;
    e.preventDefault();
    recMain.classList.add("holding");
    holdTimer = setTimeout(() => {
      recMain.classList.remove("holding");
      BC.send({ type: "remote", action: "record.toggle" });
      BC.haptic([30, 40, 90]);
    }, 750);
  });
  const cancelHold = () => { clearTimeout(holdTimer); recMain.classList.remove("holding"); };
  recMain.addEventListener("pointerup", cancelHold);
  recMain.addEventListener("pointerleave", cancelHold);
  recMain.addEventListener("pointercancel", cancelHold);
  recMain.addEventListener("click", async () => {
    if (pc.recording || recMain.disabled) return;
    if (await countIn("Recording starts")) BC.send({ type: "remote", action: "record.toggle" });
  });
  $("rec-pause").addEventListener("click", () => { BC.haptic(20); BC.send({ type: "remote", action: "record.pause" }); });
  $("rec-view").addEventListener("click", () => { BC.haptic(20); BC.send({ type: "remote", action: "view.toggle" }); });
  $("undo").addEventListener("click", () => { BC.haptic(12); BC.send({ type: "remote", action: "undo" }); });
  $("redo").addEventListener("click", () => { BC.haptic(12); BC.send({ type: "remote", action: "redo" }); });

  // ---- Slide Presenter controls (Prev / Next / Swipe / Laser & Spotlight Touchpad & Air Pointer / Pen / Fullscreen / Jump / Exit)
  $("sl-prev").addEventListener("click", () => { BC.haptic(18); BC.send({ type: "remote", action: "slide.prev" }); });
  $("sl-next-btn").addEventListener("click", () => { BC.haptic(18); BC.send({ type: "remote", action: "slide.next" }); });
  $("sl-laser").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "slide.laser" }); });
  $("sl-spotlight").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "slide.spotlight" }); });
  $("sl-pen").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "slide.pen" }); });
  $("sl-undo").addEventListener("click", () => { BC.haptic(12); BC.send({ type: "remote", action: "slide.undo" }); });
  $("sl-clear-ink").addEventListener("click", () => {
    BC.haptic([15, 25]);
    clearLocalInk();
    BC.send({ type: "remote", action: "slide.pen.clear" });
  });
  function setSlideFullscreen(open) {
    slFullscreen = !!open;
    document.body.classList.toggle("sl-fs-open", slFullscreen);
    const exp = $("sl-expand");
    if (exp) exp.hidden = slFullscreen;
    if (slFullscreen) {
      try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch (_) {}
      try { screen.orientation?.lock?.("landscape").catch(() => {}); } catch (_) {}
    } else {
      try { if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); } catch (_) {}
      try { screen.orientation?.unlock?.(); } catch (_) {}
    }
    setTimeout(syncInkCanvasSize, 80);
  }
  const slExpandBtn = $("sl-expand");
  slExpandBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  slExpandBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    BC.haptic(12);
    setSlideFullscreen(!slFullscreen);
  });
  $("sl-fs-close").addEventListener("click", () => {
    BC.haptic(10);
    setSlideFullscreen(false);
  });
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && slFullscreen) {
      // Allow CSS theater mode to remain open on user-initiated expand unless Escape exited browser fullscreen
      slFullscreen = false;
      document.body.classList.remove("sl-fs-open");
      if (slExpandBtn) slExpandBtn.hidden = false;
    }
  });
  $("sl-swatches").addEventListener("click", (e) => {
    const btn = e.target.closest(".sl-swatch");
    if (!btn || !btn.dataset.color) return;
    BC.haptic(10);
    slide.penColor = btn.dataset.color;
    paintSlideRemote();
    BC.send({ type: "remote", action: "slide.pen.color", value: btn.dataset.color });
  });
  $("sl-jump").addEventListener("change", (e) => {
    const idx = Number(e.target.value);
    if (Number.isFinite(idx)) { BC.haptic(15); BC.send({ type: "remote", action: "slide.jump", value: idx }); }
  });
  let slExitArm = 0;
  $("sl-exit").addEventListener("click", () => {
    const now = Date.now();
    if (now - slExitArm < 2500) {
      slExitArm = 0;
      BC.haptic([30, 30]);
      BC.send({ type: "remote", action: "slide.exit" });
    } else {
      slExitArm = now;
      BC.haptic(10);
      BC.toast("Tap Exit again to end presentation");
    }
  });

  // ---- Local slide overlay (laser dot + spotlight ring + live pen ink preview) + rAF-throttled streaming
  const slStage = $("sl-stage");
  const slWrap = $("sl-canvas-wrap");
  const slInk = $("sl-ink");
  const slDot = $("sl-laser-dot");
  const slSpot = $("sl-spot-ring");
  let localInkPts = [];
  let pendingPointerPt = null;
  let pointerRaf = 0;
  let pendingPenPt = null;
  let penRaf = 0;

  function syncInkCanvasSize() {
    const rect = slWrap.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (slInk.width !== w || slInk.height !== h) {
      slInk.width = w;
      slInk.height = h;
    }
  }
  function clearLocalInk() {
    localInkPts = [];
    const ctx = slInk.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, slInk.width, slInk.height);
  }
  function paintLocalInk() {
    syncInkCanvasSize();
    const ctx = slInk.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, slInk.width, slInk.height);
    if (localInkPts.length < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = slide.penColor || "#ef4444";
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    ctx.moveTo(localInkPts[0].x * slInk.width, localInkPts[0].y * slInk.height);
    for (let i = 1; i < localInkPts.length; i++) {
      ctx.lineTo(localInkPts[i].x * slInk.width, localInkPts[i].y * slInk.height);
    }
    ctx.stroke();
  }
  function showLocalPointer(kind, nx, ny) {
    const left = `${(nx * 100).toFixed(2)}%`;
    const top = `${(ny * 100).toFixed(2)}%`;
    if (kind === "spotlight") {
      slDot.hidden = true;
      slSpot.hidden = false;
      slSpot.style.left = left;
      slSpot.style.top = top;
    } else {
      slSpot.hidden = true;
      slDot.hidden = false;
      slDot.style.left = left;
      slDot.style.top = top;
    }
  }
  function hideLocalPointer() {
    slDot.hidden = true;
    slSpot.hidden = true;
    pendingPointerPt = null;
    if (pointerRaf) { cancelAnimationFrame(pointerRaf); pointerRaf = 0; }
  }
  function activePointerKind() {
    return slide.spotlight ? "spotlight" : "laser";
  }
  function queuePointerMove(nx, ny, isStart) {
    const kind = activePointerKind();
    const action = kind === "spotlight" ? "slide.spotlight.move" : "slide.laser.move";
    const cx = Math.max(0, Math.min(1, nx));
    const cy = Math.max(0, Math.min(1, ny));
    showLocalPointer(kind, cx, cy);
    if (isStart) {
      pendingPointerPt = null;
      BC.send({ type: "remote", action, value: { x: +cx.toFixed(4), y: +cy.toFixed(4), start: true } });
      return;
    }
    pendingPointerPt = { x: cx, y: cy, action };
    if (!pointerRaf) {
      pointerRaf = requestAnimationFrame(() => {
        pointerRaf = 0;
        if (!pendingPointerPt) return;
        const p = pendingPointerPt;
        pendingPointerPt = null;
        BC.send({ type: "remote", action: p.action, value: { x: +p.x.toFixed(4), y: +p.y.toFixed(4) } });
      });
    }
  }
  function releasePointer(kind) {
    hideLocalPointer();
    const k = kind || activePointerKind();
    BC.send({ type: "remote", action: k === "spotlight" ? "slide.spotlight.up" : "slide.laser.up" });
  }
  function queuePenMove(nx, ny) {
    const cx = Math.max(0, Math.min(1, nx));
    const cy = Math.max(0, Math.min(1, ny));
    localInkPts.push({ x: cx, y: cy });
    paintLocalInk();
    pendingPenPt = { x: cx, y: cy };
    if (!penRaf) {
      penRaf = requestAnimationFrame(() => {
        penRaf = 0;
        if (!pendingPenPt) return;
        const p = pendingPenPt;
        pendingPenPt = null;
        BC.send({ type: "remote", action: "slide.pen.move", value: { x: +p.x.toFixed(4), y: +p.y.toFixed(4) } });
      });
    }
  }
  function normalizedOnWrap(e) {
    const rect = slWrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  }

  let slSwipe = null;
  let slActiveTouchMode = null; // "laser" | "spotlight" | "pen" | null
  slStage.addEventListener("pointerdown", (e) => {
    if (slide.laser || slide.spotlight) {
      e.preventDefault();
      slActiveTouchMode = slide.spotlight ? "spotlight" : "laser";
      slStage.setPointerCapture(e.pointerId);
      const pt = normalizedOnWrap(e);
      if (pt) queuePointerMove(pt.x, pt.y, true);
      return;
    }
    if (slide.pen) {
      e.preventDefault();
      slActiveTouchMode = "pen";
      slStage.setPointerCapture(e.pointerId);
      const pt = normalizedOnWrap(e);
      if (pt) {
        localInkPts = [pt];
        paintLocalInk();
        BC.send({ type: "remote", action: "slide.pen.start", value: { x: +pt.x.toFixed(4), y: +pt.y.toFixed(4) } });
      }
      return;
    }
    slSwipe = { x: e.clientX, y: e.clientY };
    slStage.setPointerCapture(e.pointerId);
  });
  slStage.addEventListener("pointermove", (e) => {
    if (slActiveTouchMode === "laser" || slActiveTouchMode === "spotlight") {
      e.preventDefault();
      const pt = normalizedOnWrap(e);
      if (pt) queuePointerMove(pt.x, pt.y, false);
    } else if (slActiveTouchMode === "pen") {
      e.preventDefault();
      const pt = normalizedOnWrap(e);
      if (pt) queuePenMove(pt.x, pt.y);
    }
  });
  const endStagePointer = (e, cancelled) => {
    if (slActiveTouchMode === "laser" || slActiveTouchMode === "spotlight") {
      const prevKind = slActiveTouchMode;
      slActiveTouchMode = null;
      releasePointer(prevKind);
      return;
    }
    if (slActiveTouchMode === "pen") {
      slActiveTouchMode = null;
      if (penRaf) { cancelAnimationFrame(penRaf); penRaf = 0; }
      pendingPenPt = null;
      const pt = cancelled ? null : normalizedOnWrap(e);
      BC.send({
        type: "remote",
        action: "slide.pen.end",
        value: pt ? { x: +pt.x.toFixed(4), y: +pt.y.toFixed(4) } : undefined,
      });
      setTimeout(clearLocalInk, 180);
      return;
    }
    if (!slSwipe || cancelled) { slSwipe = null; return; }
    const dx = e.clientX - slSwipe.x, dy = e.clientY - slSwipe.y;
    slSwipe = null;
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      BC.haptic(18);
      BC.send({ type: "remote", action: dx < 0 ? "slide.next" : "slide.prev" });
    }
  };
  slStage.addEventListener("pointerup", (e) => endStagePointer(e, false));
  slStage.addEventListener("pointercancel", (e) => endStagePointer(e, true));

  // ---- Air Pointer (Gyroscope / DeviceOrientation) optional laser & spotlight mode
  let airListening = false;
  let airShining = false;
  let airOrigin = null;
  let airLastRaw = null;
  let airSmooth = { x: 0.5, y: 0.5 };
  let airStartNext = false;
  let airKind = "laser";
  const wrapAngleDelta = (cur, ref) => {
    let d = cur - ref;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  };
  function onAirOrientation(ev) {
    if (ev.alpha == null || ev.beta == null) return;
    airLastRaw = { alpha: ev.alpha, beta: ev.beta };
    if (!airShining || (!slide.laser && !slide.spotlight) || slLaserMode !== "air") return;
    if (!airOrigin) {
      airOrigin = { alpha: ev.alpha, beta: ev.beta };
      airSmooth = { x: 0.5, y: 0.5 };
    }
    // Turning phone right decreases compass alpha; tilting phone up increases beta.
    const yawDeg = -wrapAngleDelta(ev.alpha, airOrigin.alpha);
    const pitchDeg = ev.beta - airOrigin.beta;
    const rawX = Math.max(0, Math.min(1, 0.5 + yawDeg / 56));
    const rawY = Math.max(0, Math.min(1, 0.5 - pitchDeg / 36));
    airSmooth.x += (rawX - airSmooth.x) * 0.42;
    airSmooth.y += (rawY - airSmooth.y) * 0.42;
    const isStart = airStartNext;
    airStartNext = false;
    queuePointerMove(airSmooth.x, airSmooth.y, isStart);
  }
  async function enableAirPointerMode() {
    if (typeof DeviceOrientationEvent === "undefined") {
      BC.toast("Motion sensors unavailable — using Touchpad");
      return;
    }
    if (typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== "granted") {
          BC.toast("Motion permission denied — using Touchpad");
          return;
        }
      } catch (_) {
        BC.toast("Air Pointer needs HTTPS — using Touchpad");
        return;
      }
    }
    if (!airListening) {
      window.addEventListener("deviceorientation", onAirOrientation, true);
      airListening = true;
    }
    slLaserMode = "air";
    BC.haptic(12);
    paintSlideRemote();
  }
  function stopAirPointer(notifyDesktop) {
    if (!airShining) return;
    airShining = false;
    airOrigin = null;
    $("sl-air-btn").classList.remove("shining");
    if (notifyDesktop) releasePointer(airKind);
    else hideLocalPointer();
    paintSlideRemote();
  }
  $("sl-laser-touch").addEventListener("click", () => {
    stopAirPointer(true);
    slLaserMode = "touch";
    BC.haptic(10);
    paintSlideRemote();
  });
  $("sl-laser-air").addEventListener("click", () => { void enableAirPointerMode(); });
  $("sl-air-recenter").addEventListener("click", () => {
    airOrigin = airLastRaw ? { ...airLastRaw } : null;
    airSmooth = { x: 0.5, y: 0.5 };
    BC.haptic(12);
    if (airShining) queuePointerMove(0.5, 0.5, false);
    else BC.toast("Pointer centered");
  });
  const airBtn = $("sl-air-btn");
  airBtn.addEventListener("pointerdown", (e) => {
    if ((!slide.laser && !slide.spotlight) || slLaserMode !== "air") return;
    e.preventDefault();
    airBtn.setPointerCapture(e.pointerId);
    airShining = true;
    airKind = activePointerKind();
    airOrigin = airLastRaw ? { ...airLastRaw } : null;
    airSmooth = { x: 0.5, y: 0.5 };
    airStartNext = true;
    airBtn.classList.add("shining");
    BC.haptic(15);
    queuePointerMove(0.5, 0.5, true);
    paintSlideRemote();
  });
  airBtn.addEventListener("pointerup", () => stopAirPointer(true));
  airBtn.addEventListener("pointercancel", () => stopAirPointer(true));
  airBtn.addEventListener("lostpointercapture", () => stopAirPointer(true));

  // ---- Video Player transport, scrub bar, volume, speed, captions & fullscreen
  const padScrub = $("pad-scrub");
  padScrub.addEventListener("pointerdown", () => { scrubbing = true; });
  padScrub.addEventListener("input", () => {
    if (pc.duration > 0) {
      const target = (Number(padScrub.value) / 1000) * pc.duration;
      $("pad-time").textContent = `${fmtClock(target)} / ${fmtClock(pc.duration)}`;
    }
  });
  const commitScrub = () => {
    if (!scrubbing) return;
    scrubbing = false;
    if (pc.duration > 0) {
      const target = (Number(padScrub.value) / 1000) * pc.duration;
      pc.time = target;
      pcAt = performance.now();
      BC.haptic(10);
      BC.send({ type: "remote", action: "seek.to", value: Math.round(target * 10) / 10 });
    }
  };
  padScrub.addEventListener("change", commitScrub);
  padScrub.addEventListener("pointerup", commitScrub);
  padScrub.addEventListener("pointercancel", () => { scrubbing = false; });

  $("pl-play").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "play.toggle" }); });
  $("pl-back10").addEventListener("click", () => { BC.haptic(10); BC.send({ type: "remote", action: "seek", value: -10 }); });
  $("pl-fwd10").addEventListener("click", () => { BC.haptic(10); BC.send({ type: "remote", action: "seek", value: 10 }); });
  $("pl-prev").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "player.prev" }); });
  $("pl-next").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "player.next" }); });
  $("pl-mute").addEventListener("click", () => { BC.haptic(12); BC.send({ type: "remote", action: "player.mute" }); });
  const plVol = $("pl-vol");
  let volTimer = 0;
  plVol.addEventListener("pointerdown", () => { volDragging = true; });
  plVol.addEventListener("input", () => {
    clearTimeout(volTimer);
    volTimer = setTimeout(() => {
      BC.send({ type: "remote", action: "player.volume", value: Number(plVol.value) / 100 });
    }, 50);
  });
  const endVol = () => {
    volDragging = false;
    clearTimeout(volTimer);
    BC.send({ type: "remote", action: "player.volume", value: Number(plVol.value) / 100 });
  };
  plVol.addEventListener("change", endVol);
  plVol.addEventListener("pointerup", endVol);
  plVol.addEventListener("pointercancel", () => { volDragging = false; });

  const PLAY_RATES = [0.5, 1, 1.25, 1.5, 2];
  $("pl-rate").addEventListener("click", () => {
    const cur = pc.rate || 1;
    const idx = PLAY_RATES.findIndex((r) => Math.abs(r - cur) < 0.05);
    const next = PLAY_RATES[(idx + 1) % PLAY_RATES.length];
    pc.rate = next;
    BC.haptic(12);
    BC.send({ type: "remote", action: "player.rate", value: next });
    paintRemote();
  });
  $("pl-cc").addEventListener("click", () => { BC.haptic(12); BC.send({ type: "remote", action: "player.captions" }); });
  $("pl-fs").addEventListener("click", () => { BC.haptic(15); BC.send({ type: "remote", action: "player.fullscreen" }); });

  // The touch pad: tap plays or pauses, a swipe scrubs - each 70px is another 5 seconds.
  const pad = $("pad");
  let padStart = null;
  pad.addEventListener("pointerdown", (e) => { padStart = { x: e.clientX, t: performance.now() }; pad.setPointerCapture(e.pointerId); });
  pad.addEventListener("pointermove", (e) => {
    if (!padStart) return;
    const steps = Math.max(-8, Math.min(8, Math.trunc((e.clientX - padStart.x) / 70)));
    $("pad-ghost").textContent = steps ? `${steps > 0 ? "+" : "−"}${Math.abs(steps) * 5}s` : "";
  });
  pad.addEventListener("pointerup", (e) => {
    if (!padStart) return;
    const dx = e.clientX - padStart.x;
    padStart = null;
    $("pad-ghost").textContent = "";
    const steps = Math.max(-8, Math.min(8, Math.trunc(dx / 70)));
    if (Math.abs(dx) < 12) { BC.haptic(15); BC.send({ type: "remote", action: "play.toggle" }); return; }
    for (let i = 0; i < Math.abs(steps); i++) BC.send({ type: "remote", action: "seek", value: Math.sign(steps) * 5 });
    if (steps) BC.haptic(10);
  });
  pad.addEventListener("pointercancel", () => { padStart = null; $("pad-ghost").textContent = ""; });

  // ---- What to record, and with which camera - mirrored both ways with the computer's own picker.
  const CAMERA_MODES = ["sva", "va", "v"];
  document.querySelectorAll("#rec-modes .mode").forEach((b) => b.addEventListener("click", () => {
    if (pc.recording || b.disabled) return;
    pc.mode = b.dataset.mode; // shown at once; the computer's next state confirms it
    BC.haptic(25);
    BC.send({ type: "remote", action: "record.mode", value: b.dataset.mode });
    // A mode with no camera doesn't need this phone's camera on - and the computer gets its own back.
    if (cam && !CAMERA_MODES.includes(pc.mode)) stopPhoneCam(true);
    paintRemote();
  }));
  document.querySelectorAll("#cam-src button").forEach((b) => b.addEventListener("click", () => {
    if (pc.recording || b.disabled) return;
    BC.haptic(10);
    if (b.dataset.src === "phone") startPhoneCam(); else stopPhoneCam(true);
  }));
  // The mode changed on the computer to one with no camera: same as picking it here.
  let camRequested = false;
  BC.on("remote_state", () => { if (cam && !pc.recording && !CAMERA_MODES.includes(pc.mode)) stopPhoneCam(true); });
  BC.on("cam_request", (m) => {
    const active = !!(m && m.state && m.state.active);
    camRequested = active;
    if (active) {
      BC.showTab("remote");
      paintModes();
      if (!cam && window.isSecureContext) {
        BC.toast("Briefcast is ready for your camera — tap This phone to go live");
      }
    } else {
      paintModes();
    }
  });
  function paintModes() {
    const connected = BC.connected();
    document.querySelectorAll("#rec-modes .mode").forEach((b) => {
      b.classList.toggle("on", b.dataset.mode === pc.mode);
      b.setAttribute("aria-checked", String(b.dataset.mode === pc.mode));
      b.disabled = !connected || pc.recording;
    });
    const wantsCamera = CAMERA_MODES.includes(pc.mode) || camRequested;
    $("cam-src").hidden = !connected || !wantsCamera;
    const usingPhone = !!cam || pc.cameraSource === "phone";
    document.querySelectorAll("#cam-src button").forEach((b) => {
      b.classList.toggle("on", (b.dataset.src === "phone") === usingPhone);
      b.disabled = pc.recording;
    });
    $("vf").hidden = !cam;
    $("vf-controls").hidden = !cam;
    if (cam) {
      const live = pc.phoneCam === "live";
      $("vf-badge").classList.toggle("live", live);
      $("vf-status").textContent = live ? (pc.recording ? "ON AIR" : `Live on ${BC.host()}`) : "Connecting…";
      $("vf-quality").disabled = pc.recording; // a new resolution mid-take would break the file
    }
  }

  // ---- This phone as the camera. Its video goes over WebRTC straight to the computer (the same
  // path Briefcast's phone camera has always used - phone_camera.rs relays only the handshake), and
  // the computer records it like any camera. The viewfinder keeps the take honest: what you see is
  // what it gets, with a rule-of-thirds grid and the tally ring while recording - and the camera's
  // own controls (zoom, light, brightness, focus) for whatever this particular phone supports.
  const CAM_KEY = "briefcast-camera";
  let camPrefs = { quality: "hd", grid: true };
  try { camPrefs = { ...camPrefs, ...JSON.parse(localStorage.getItem(CAM_KEY) || "{}") }; } catch (_) {}
  const saveCamPrefs = () => { try { localStorage.setItem(CAM_KEY, JSON.stringify(camPrefs)); } catch (_) {} };
  const QUALITY = { hd: [1280, 720, "HD"], fhd: [1920, 1080, "Full HD"] };
  let cam = null; // { stream, peer, facing, caps, zoom, torch }

  async function openCamera(facing) {
    const [w, h] = QUALITY[camPrefs.quality] || QUALITY.hd;
    const base = { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } };
    // "exact" first so a flip really flips; phones that report facing loosely get the plain hint.
    try { return await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: { exact: facing } }, audio: false }); }
    catch (_) { return await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: facing }, audio: false }); }
  }

  async function startPhoneCam() {
    if (cam) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) { BC.toast("This browser can't share its camera"); return; }
    if (!window.isSecureContext) { BC.toast("The camera needs the encrypted connection - open Briefcast from its secure address"); return; }
    let stream;
    try { stream = await openCamera("user"); }
    catch (_) { BC.toast("Allow the camera to use this phone as Briefcast's camera"); return; }
    cam = { stream, peer: null, facing: "user", caps: {}, zoom: 1, torch: false };
    showStream(stream, "user");
    BC.send({ type: "remote", action: "camera.source", value: "phone" });
    paintModes();
    syncWakeLock();
    // The computer starts listening for a phone camera as it switches over - give it a moment.
    const t0 = performance.now();
    while (cam && pc.cameraSource !== "phone" && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 60));
    if (cam) offerCamera();
  }
  async function offerCamera() {
    if (!cam) return;
    if (cam.peer) try { cam.peer.close(); } catch (_) {}
    BC.send({ type: "cam.hello" });
    // Both ends are on the same network by construction: host candidates connect directly, and
    // it works with no internet at all.
    const peer = new RTCPeerConnection({ iceServers: [] });
    cam.peer = peer;
    cam.stream.getTracks().forEach((t) => peer.addTrack(t, cam.stream));
    peer.onicecandidate = (e) => { if (e.candidate) BC.send({ type: "cam.signal", data: JSON.stringify({ type: "ice", candidate: e.candidate.toJSON() }) }); };
    try {
      // A steady picture over a sharp one that stutters: room for detail, never more than Wi-Fi gives.
      const sender = peer.getSenders().find((s) => s.track && s.track.kind === "video");
      const params = sender.getParameters();
      if (params.encodings && params.encodings.length) {
        params.encodings[0].maxBitrate = camPrefs.quality === "fhd" ? 8_000_000 : 4_000_000;
        params.encodings[0].maxFramerate = 30;
      }
      params.degradationPreference = "maintain-framerate";
      await sender.setParameters(params).catch(() => {});
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      BC.send({ type: "cam.signal", data: JSON.stringify({ type: "offer", sdp: offer.sdp }) });
    } catch (_) { BC.toast("Couldn't start the camera link"); }
  }
  function stopPhoneCam(backToComputer) {
    if (cam) {
      BC.send({ type: "cam.signal", data: JSON.stringify({ type: "bye" }) });
      BC.send({ type: "cam.bye" });
      try { cam.peer && cam.peer.close(); } catch (_) {}
      cam.stream.getTracks().forEach((t) => t.stop());
      $("vf-video").srcObject = null;
      cam = null;
    }
    if (backToComputer) BC.send({ type: "remote", action: "camera.source", value: "pc" });
    paintModes();
    syncWakeLock();
  }
  BC.on("cam.signal", async (m) => {
    if (!cam || !cam.peer) return;
    let msg; try { msg = JSON.parse(m.data); } catch (_) { return; }
    try {
      if (msg.type === "answer") await cam.peer.setRemoteDescription({ type: "answer", sdp: msg.sdp });
      else if (msg.type === "ice" && msg.candidate) await cam.peer.addIceCandidate(msg.candidate);
    } catch (_) {}
  });
  // Back after a dropped connection: the computer forgot the old link, so offer a fresh one.
  BC.on("connected", () => { if (cam) offerCamera(); });

  // A new stream into the viewfinder (and onto the live link, with no renegotiation - the computer
  // never sees a gap), then the controls this camera actually has.
  async function showStream(stream, facing) {
    const v = $("vf-video");
    v.srcObject = stream;
    v.classList.toggle("selfie", facing === "user");
    const track = stream.getVideoTracks()[0];
    const sender = cam.peer && cam.peer.getSenders().find((s) => s.kind === "video" || (s.track && s.track.kind === "video"));
    if (sender) await sender.replaceTrack(track).catch(() => {});
    cam.stream = stream; cam.facing = facing; cam.torch = false;
    cam.zoom = (track.getSettings && track.getSettings().zoom) || 1;
    cam.caps = (track.getCapabilities && track.getCapabilities()) || {};
    paintCamControls();
  }
  // Reopens the camera - flip, or a new resolution. Many phones can run only one camera at a time,
  // so the current one is released first; if the other won't open, the one that worked comes back.
  async function reopenCamera(facing) {
    if (!cam || cam.busy) return;
    cam.busy = true;
    const vf = $("vf");
    vf.classList.add("flipping");
    const was = cam.facing;
    cam.stream.getTracks().forEach((t) => t.stop());
    try {
      showStream(await openCamera(facing), facing);
      BC.haptic(12);
    } catch (_) {
      try { showStream(await openCamera(was), was); BC.toast(facing !== was ? "This phone has only one camera available here" : "Couldn't change the camera"); }
      catch (_) { cam.busy = false; vf.classList.remove("flipping"); stopPhoneCam(true); BC.toast("The camera stopped - tap This phone to start it again"); return; }
    }
    setTimeout(() => vf.classList.remove("flipping"), 220);
    cam.busy = false;
  }
  $("vf-flip").addEventListener("click", () => cam && reopenCamera(cam.facing === "user" ? "environment" : "user"));
  $("vf-quality").addEventListener("click", () => {
    if (!cam || pc.recording) return;
    camPrefs.quality = camPrefs.quality === "hd" ? "fhd" : "hd";
    saveCamPrefs();
    reopenCamera(cam.facing).then(() => { if (cam) offerCamera(); }); // a new bitrate ceiling to match
  });
  $("vf-grid").addEventListener("click", () => { camPrefs.grid = !camPrefs.grid; saveCamPrefs(); paintCamControls(); BC.haptic(8); });
  $("vf-torch").addEventListener("click", async () => {
    if (!cam || !cam.caps.torch) return;
    const on = !cam.torch;
    try { await cam.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); cam.torch = on; BC.haptic(10); }
    catch (_) { BC.toast("The light isn't available on this camera"); }
    paintCamControls();
  });
  $("vf-exp").addEventListener("input", (e) => {
    if (!cam || !cam.caps.exposureCompensation) return;
    cam.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ exposureCompensation: Number(e.target.value) }] }).catch(() => {});
  });

  // Zoom: lens chips like a camera app (0.5× when the phone has an ultra-wide), plus pinch, with a
  // haptic detent as it passes 1× and 2×.
  let zoomRaf = 0, zoomWanted = 1;
  function setZoom(z, fromPinch) {
    const c = cam && cam.caps.zoom;
    if (!c) return;
    z = Math.max(c.min, Math.min(c.max, z));
    for (const stop of [1, 2]) if ((cam.zoom - stop) * (z - stop) < 0 && fromPinch) BC.haptic(8);
    cam.zoom = z; zoomWanted = z;
    $("vf-zoomtip").textContent = `${z < 10 ? z.toFixed(1) : Math.round(z)}×`;
    $("vf-zoomtip").classList.add("show");
    clearTimeout(setZoom.tip); setZoom.tip = setTimeout(() => $("vf-zoomtip").classList.remove("show"), 900);
    paintZoomChips();
    if (!zoomRaf) zoomRaf = requestAnimationFrame(() => {
      zoomRaf = 0;
      if (cam) cam.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ zoom: zoomWanted }] }).catch(() => {});
    });
  }
  function paintZoomChips() {
    const box = $("vf-zoom"), c = cam && cam.caps.zoom;
    box.hidden = !c || c.max <= 1;
    if (box.hidden) return;
    const stops = [c.min < 0.95 ? Math.max(c.min, 0.5) : null, 1, c.max >= 2 ? 2 : null, c.max >= 5 ? 5 : null].filter((x) => x != null);
    if (box.dataset.stops !== stops.join()) {
      box.dataset.stops = stops.join();
      box.innerHTML = "";
      for (const s of stops) {
        const b = document.createElement("button"); b.type = "button"; b.dataset.z = s;
        b.textContent = (s < 1 ? ".5" : s) + "×";
        b.addEventListener("click", () => { setZoom(s); BC.haptic(10); });
        box.appendChild(b);
      }
    }
    const nearest = stops.reduce((a, b) => (Math.abs(b - cam.zoom) < Math.abs(a - cam.zoom) ? b : a), stops[0]);
    box.querySelectorAll("button").forEach((b) => b.classList.toggle("on", Number(b.dataset.z) === nearest));
  }
  function paintCamControls() {
    if (!cam) return;
    const c = cam.caps;
    $("vf").classList.toggle("nogrid", !camPrefs.grid);
    $("vf-grid").classList.toggle("on", camPrefs.grid);
    $("vf-torch").hidden = !c.torch;
    $("vf-torch").classList.toggle("on", cam.torch);
    $("vf-quality").textContent = (QUALITY[camPrefs.quality] || QUALITY.hd)[2];
    const exp = c.exposureCompensation;
    $("vf-exp-row").hidden = !exp;
    if (exp) {
      const el = $("vf-exp");
      el.min = exp.min; el.max = exp.max; el.step = exp.step || 0.1;
      const cur = cam.stream.getVideoTracks()[0].getSettings().exposureCompensation;
      el.value = cur != null ? cur : 0;
    }
    paintZoomChips();
  }

  // Pinch to zoom, tap to focus (where the camera can) - on the viewfinder itself.
  const vfEl = $("vf"), touches = new Map();
  let pinch = null;
  vfEl.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, input")) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), moved: false });
    vfEl.setPointerCapture(e.pointerId);
    if (touches.size === 2 && cam) {
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.zoom };
    }
  });
  vfEl.addEventListener("pointermove", (e) => {
    const p = touches.get(e.pointerId);
    if (!p) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) p.moved = true;
    p.x = e.clientX; p.y = e.clientY;
    if (pinch && touches.size === 2) {
      const [a, b] = [...touches.values()];
      setZoom(pinch.z * (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d)), true);
    }
  });
  const endTouch = async (e) => {
    const p = touches.get(e.pointerId);
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    if (!p || p.moved || !cam || performance.now() - p.t > 400 || touches.size) return;
    const c = cam.caps;
    if (!c.pointsOfInterest && !(c.focusMode && c.focusMode.length > 1)) return;
    const r = vfEl.getBoundingClientRect();
    let x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (cam.facing === "user") x = 1 - x; // the preview is mirrored; the sensor isn't
    const focus = $("vf-focus");
    focus.style.left = `${e.clientX - r.left}px`; focus.style.top = `${e.clientY - r.top}px`;
    focus.classList.remove("on"); void focus.offsetWidth; focus.classList.add("on");
    BC.haptic(8);
    const advanced = {};
    if (c.pointsOfInterest) advanced.pointsOfInterest = [{ x, y }];
    if (c.focusMode && c.focusMode.includes("single-shot")) advanced.focusMode = "single-shot";
    if (c.exposureMode && c.exposureMode.includes("single-shot")) advanced.exposureMode = "single-shot";
    await cam.stream.getVideoTracks()[0].applyConstraints({ advanced: [advanced] }).catch(() => {});
  };
  vfEl.addEventListener("pointerup", endTouch);
  vfEl.addEventListener("pointercancel", (e) => { touches.delete(e.pointerId); pinch = null; });

  // =============================== Voice-over ===============================
  // Studio Silence: the computer mutes itself while a take rolls, so the mic hears only you.
  const takes = []; // { n, at, dur, upload, state: "recording"|"sending"|"placed"|"kept"|"failed", note }
  let take = null; // the one rolling
  let mic = null;  // { stream, ctx, analyser, data }
  let rolling = null; // { at } from the computer

  async function openMic(constraints) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    // Safari starts an AudioContext suspended unless told otherwise, even inside a tap.
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    return { stream, ctx, analyser, data: new Uint8Array(analyser.fftSize) };
  }
  function closeMic(m) {
    if (!m) return;
    m.stream.getTracks().forEach((t) => t.stop());
    m.ctx.close().catch(() => {});
  }
  // 0..1 loudness of the latest audio frame.
  function level(m) {
    m.analyser.getByteTimeDomainData(m.data);
    let sum = 0;
    for (let i = 0; i < m.data.length; i += 4) { const v = (m.data[i] - 128) / 128; sum += v * v; }
    return Math.min(1, Math.sqrt(sum / (m.data.length / 4)) * 3.2);
  }

  function paintVoice() {
    const synced = BC.connected() && !!pc.editing;
    $("vo-where").textContent = synced
      ? (take ? `Recording onto ${pc.editing}` : `Starts at ${fmtClock(pc.time)} in ${pc.editing}`)
      : take
      ? "Recording standalone voice note on this phone"
      : BC.connected()
      ? "Standalone mode — record now, save or send to library anytime (open a video to sync with timeline)."
      : "Offline Voice Studio — record voice-over takes anytime and send to Briefcast when connected.";
    $("vo-mic").disabled = false;
    $("vo-mic").classList.toggle("live", !!take);
    $("vo-mic-label").textContent = take ? "Stop" : "Record";
    const list = $("vo-takes");
    list.innerHTML = "";
    for (const t of takes.slice().reverse()) {
      const row = document.createElement("div"); row.className = "take";
      const info = document.createElement("div");
      const title = document.createElement("div"); title.className = "take-title";
      title.textContent = t.standalone
        ? `Take ${t.n} · ${fmtClock(t.dur)} (Phone draft)`
        : `Take ${t.n} · ${fmtClock(t.dur)} at ${fmtClock(t.at)}`;
      const st = document.createElement("div"); st.className = "take-state " + t.state;
      st.textContent = { recording: "Recording…", local: "Saved on phone", sending: "Sending…", placed: "✓ On the timeline", kept: t.note || "✓ Saved to library", failed: t.note || "Didn't send" }[t.state] || "";
      info.append(title, st);
      row.appendChild(info);
      const act = document.createElement("div");
      act.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap";
      if (t.audioUrl) {
        const play = document.createElement("button");
        play.type = "button"; play.className = "chip";
        play.textContent = t.playing ? "Stop" : "Play";
        play.addEventListener("click", () => {
          if (t.audioEl && !t.audioEl.paused) {
            t.audioEl.pause(); t.audioEl.currentTime = 0; t.playing = false; paintVoice(); return;
          }
          const a = new Audio(t.audioUrl);
          t.audioEl = a; t.playing = true; paintVoice();
          a.onended = () => { t.playing = false; paintVoice(); };
          a.play().catch(() => { t.playing = false; paintVoice(); });
        });
        act.appendChild(play);
      }
      if (t.file && (t.state === "local" || t.state === "failed")) {
        if (BC.connected()) {
          const send = document.createElement("button");
          send.type = "button"; send.className = "chip"; send.textContent = "Send to PC";
          send.addEventListener("click", () => {
            t.state = "sending"; paintVoice();
            BC.queue([t.file], pc.editing ? "voiceover" : "library", {
              at: pc.editing ? pc.time : undefined,
              dur: t.dur,
              onUpdate: (u) => {
                t.upload = u;
                if (u.state === "failed") { t.state = "failed"; t.note = u.error; }
                else if (u.state === "done" && !pc.editing) { t.state = "kept"; t.note = "✓ Sent to library"; }
                else if (u.placed === true) { t.state = "placed"; }
                else if (u.placed === false) { t.state = "kept"; t.note = u.note; }
                paintVoice();
              },
            });
          });
          act.appendChild(send);
        } else if (t.audioUrl) {
          const save = document.createElement("a");
          save.className = "chip"; save.href = t.audioUrl; save.download = t.file.name; save.textContent = "Save";
          save.style.textDecoration = "none";
          act.appendChild(save);
        }
      }
      if (t.state === "placed" && t === takes[takes.length - 1]) {
        const retake = document.createElement("button"); retake.className = "chip"; retake.textContent = "Retake";
        retake.disabled = !synced || !!take;
        retake.addEventListener("click", () => startTake(t));
        act.appendChild(retake);
      }
      if (act.children.length) row.appendChild(act);
      list.appendChild(row);
    }
  }

  // The live waveform: a scrolling ribbon of bars, and the arcs around the button ripple with the voice.
  const wave = $("vo-wave"), wctx = wave.getContext("2d");
  const bars = [];
  let waveRaf = 0;
  function drawWave() {
    const dpr = window.devicePixelRatio || 1;
    const w = wave.clientWidth, h = wave.clientHeight;
    if (wave.width !== w * dpr) { wave.width = w * dpr; wave.height = h * dpr; }
    const l = mic ? level(mic) : 0;
    bars.push(l); if (bars.length > Math.ceil(w / 5)) bars.shift();
    wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    wctx.clearRect(0, 0, w, h);
    const grad = wctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "#f58529"); grad.addColorStop(0.5, "#dd2a7b"); grad.addColorStop(1, "#515bd4");
    wctx.fillStyle = grad;
    bars.forEach((v, i) => { const bh = Math.max(2, v * h * 0.9); wctx.fillRect(w - (bars.length - i) * 5, (h - bh) / 2, 3, bh); });
    lightArcs($("vo-arcs").querySelector(".arcs"), l > 0.55 ? 3 : l > 0.3 ? 2 : l > 0.08 ? 1 : 0);
    if (take) $("vo-time").textContent = fmtClock((performance.now() - take.started) / 1000);
    waveRaf = requestAnimationFrame(drawWave);
  }

  const pickType = () => ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";

  async function startTake(replacing) {
    if (take) return;
    const synced = BC.connected() && !!pc.editing;
    try {
      mic = await openMic({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    } catch (_) { BC.toast("Allow the microphone to record a voice-over"); return; }
    if (!(await countIn(replacing ? `Retake ${replacing.n}` : synced ? "Voice-over starts" : "Recording starts"))) { closeMic(mic); mic = null; return; }
    rolling = null;
    if (synced) {
      BC.send({ type: "remote", action: "voiceover.start", value: replacing ? replacing.at : null });
      const t0 = performance.now();
      while (!rolling && performance.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 30));
      if (!rolling) { closeMic(mic); mic = null; BC.toast("Briefcast didn't start playback - is a video open?"); return; }
    }
    const type = pickType();
    const rec = new MediaRecorder(mic.stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    take = { n: takes.length + 1, at: rolling ? rolling.at : 0, standalone: !synced, started: performance.now(), rec, chunks, replacing, state: "recording", dur: 0 };
    takes.push(take);
    rec.start(250);
    BC.haptic(50);
    bars.length = 0;
    cancelAnimationFrame(waveRaf); drawWave();
    paintVoice();
  }

  function stopTake() {
    const t = take;
    if (!t) return;
    take = null;
    t.dur = (performance.now() - t.started) / 1000;
    if (!t.standalone) BC.send({ type: "remote", action: "voiceover.stop" });
    t.rec.onstop = () => {
      closeMic(mic); mic = null;
      cancelAnimationFrame(waveRaf); lightArcs($("vo-arcs").querySelector(".arcs"), 0);
      const type = t.rec.mimeType || "audio/webm";
      const ext = type.includes("mp4") ? "m4a" : "webm";
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "-");
      const file = new File(t.chunks, `Voice-over ${stamp}.${ext}`, { type: type.split(";")[0] });
      t.file = file;
      t.audioUrl = URL.createObjectURL(file);
      if (t.standalone) {
        t.state = "local";
        BC.toast("✓ Voice take saved on phone");
        paintVoice();
        return;
      }
      t.state = "sending";
      BC.queue([file], "voiceover", {
        at: t.at, dur: t.dur, replaces: t.replacing && t.replacing.upload && t.replacing.upload.id,
        onUpdate: (u) => {
          t.upload = u;
          if (u.state === "failed") { t.state = "failed"; t.note = u.error; }
          else if (u.placed === true) { t.state = "placed"; BC.toast(t.replacing ? `✓ Retake ${t.n} replaced take ${t.replacing.n}` : "✓ Voice-over on the timeline"); BC.haptic([18, 70, 18]); }
          else if (u.placed === false) { t.state = "kept"; t.note = u.note; }
          paintVoice();
        },
      });
      paintVoice();
    };
    t.rec.stop();
    BC.haptic([30, 40, 30]);
    paintVoice();
  }
  BC.on("voiceover", (m) => {
    const s = m.state || {};
    if (s.state === "rolling") rolling = { at: s.at };
    else if (s.state === "unavailable") BC.toast("Open a video in Briefcast first");
    else if (s.state === "idle" && take) stopTake(); // stopped on the computer
  });
  $("vo-mic").addEventListener("click", () => (take ? stopTake() : startTake(null)));

  // =============================== Prompter ===============================
  // VoicePace: the script moves while you speak and waits while you pause - no one at a speed dial.
  const SCRIPT_KEY = "briefcast-prompter";
  let prefs = { speed: 40, size: 34, mirror: false, voice: true, withRec: true };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(SCRIPT_KEY + "-prefs") || "{}") }; } catch (_) {}
  const savePrefs = () => { try { localStorage.setItem(SCRIPT_KEY + "-prefs", JSON.stringify(prefs)); } catch (_) {} };
  const script = $("pr-script");
  try { script.value = localStorage.getItem(SCRIPT_KEY) || ""; } catch (_) {}
  script.addEventListener("input", () => { try { localStorage.setItem(SCRIPT_KEY, script.value); } catch (_) {} });
  const bind = (id, key, fmt) => {
    const el = $(id);
    if (el.type === "checkbox") el.checked = prefs[key]; else el.value = prefs[key];
    const out = fmt && $(id + "-v");
    if (out) out.textContent = fmt(prefs[key]);
    el.addEventListener("input", () => { prefs[key] = el.type === "checkbox" ? el.checked : Number(el.value); if (out) out.textContent = fmt(prefs[key]); savePrefs(); applyPrompterLook(); });
  };
  bind("pr-speed", "speed", (v) => `${v}`); bind("pr-size", "size", (v) => `${v}px`);
  bind("pr-mirror", "mirror"); bind("pr-voice", "voice"); bind("pr-withrec", "withRec");

  let running = false, offset = 0, velocity = 0, lastFrame = 0, raf = 0;
  let voiceMic = null, floor = 0.02, lastVoice = 0;
  const view = $("prompter"), text = $("pr-text");
  function applyPrompterLook() {
    text.style.fontSize = `${prefs.size}px`;
    text.classList.toggle("mirror", prefs.mirror);
  }
  async function openPrompter() {
    if (!script.value.trim()) { BC.toast("Write or paste a script first"); script.focus(); return; }
    text.textContent = script.value;
    applyPrompterLook();
    offset = 0; velocity = 0;
    view.hidden = false; prompterOpen = true;
    syncWakeLock();
    if (prefs.voice) {
      try { voiceMic = await openMic({ echoCancellation: true, noiseSuppression: true, autoGainControl: false }); }
      catch (_) { BC.toast("No microphone - scrolling at a steady speed instead"); }
    }
    const armed = prefs.withRec && BC.connected() && !pc.recording;
    setRunning(!armed);
    $("pr-status").textContent = armed ? "Starts when recording starts" : "";
    lastFrame = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  function closePrompter() {
    view.hidden = true; prompterOpen = false; running = false;
    cancelAnimationFrame(raf);
    closeMic(voiceMic); voiceMic = null;
    syncWakeLock();
  }
  function setRunning(on) {
    running = on;
    view.classList.toggle("paused", !on);
    if (on) $("pr-status").textContent = "";
  }
  function frame(now) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    let target = running ? prefs.speed : 0;
    if (running && voiceMic) {
      const l = level(voiceMic);
      // The room's own noise is learned slowly; speech is whatever clearly rises above it.
      floor = l < floor ? l : floor + (l - floor) * 0.002;
      if (l > floor * 2.2 + 0.03) lastVoice = now;
      const speaking = now - lastVoice < 450;
      target = speaking ? prefs.speed : 0;
      lightArcs($("pr-arcs").querySelector(".arcs"), speaking ? Math.min(3, 1 + Math.floor(l * 4)) : 0);
    }
    velocity += (target - velocity) * Math.min(1, dt * 6); // eases in and out - never a jolt
    offset += velocity * dt;
    const max = Math.max(0, text.scrollHeight - view.clientHeight * 0.3);
    if (offset >= max) { offset = max; if (running) { setRunning(false); $("pr-status").textContent = "The end"; } }
    text.style.transform = `translate3d(0, ${-offset}px, 0)${prefs.mirror ? " scaleX(-1)" : ""}`;
    raf = requestAnimationFrame(frame);
  }
  // Drag to nudge, tap to pause or carry on.
  let drag = null;
  view.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; drag = { y: e.clientY, o: offset, moved: false }; });
  view.addEventListener("pointermove", (e) => { if (!drag) return; const dy = e.clientY - drag.y; if (Math.abs(dy) > 6) drag.moved = true; if (drag.moved) offset = Math.max(0, drag.o - dy); });
  view.addEventListener("pointerup", () => { if (drag && !drag.moved) setRunning(!running); drag = null; });
  $("pr-start").addEventListener("click", openPrompter);
  $("pr-close").addEventListener("click", closePrompter);
  $("pr-slower").addEventListener("click", () => { prefs.speed = Math.max(10, prefs.speed - 10); $("pr-speed").value = prefs.speed; $("pr-speed-v").textContent = prefs.speed; savePrefs(); });
  $("pr-faster").addEventListener("click", () => { prefs.speed = Math.min(200, prefs.speed + 10); $("pr-speed").value = prefs.speed; $("pr-speed-v").textContent = prefs.speed; savePrefs(); });
  function prompterAutoStart() { if (prompterOpen && prefs.withRec && !running) { setRunning(true); BC.toast("Recording - go"); } }
  function prompterAutoStop() { if (prompterOpen && prefs.withRec && running) { setRunning(false); $("pr-status").textContent = "Recording stopped"; } }
  $("pr-from-pc").addEventListener("click", async () => {
    const t = await pullClip();
    if (t) { script.value = t; script.dispatchEvent(new Event("input")); BC.toast("Script pasted from your computer"); }
  });

  // =============================== Beam ===============================
  // Text and links between the two clipboards. A link can open on the computer straight away.
  const HISTORY_KEY = "briefcast-beam-history";
  let history = [];
  try { history = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); } catch (_) {}
  const remember = (dir, txt) => {
    history = [{ dir, text: txt.slice(0, 4000), at: Date.now() }, ...history.filter((h) => h.text !== txt)].slice(0, 12);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (_) {}
    paintHistory();
  };
  const isLink = (t) => /^https?:\/\/\S+$/i.test(t.trim());
  const pending = new Map();
  let seq = 0;
  const request = (msg, reply) => new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); resolve(null); }, 6000);
    pending.set(id, (m) => { clearTimeout(timer); pending.delete(id); resolve(m); });
    BC.send({ ...msg, id });
  });
  ["clip.pushed", "clip.pulled"].forEach((type) => BC.on(type, (m) => { const f = pending.get(m.id); if (f) f(m); }));

  async function beam(txt, open) {
    txt = (txt || "").trim();
    if (!txt) { BC.toast("Nothing to beam"); return false; }
    if (!BC.connected()) { BC.toast("Connect to your computer first"); return false; }
    const card = $("beam-card");
    card.classList.remove("beaming"); void card.offsetWidth; card.classList.add("beaming");
    BC.haptic(25);
    const r = await request({ type: "clip.push", text: txt, open: !!open });
    if (!r || !r.ok) { BC.toast((r && r.error) || "Couldn't reach your computer"); return false; }
    remember("out", txt);
    BC.toast(r.opened ? `✓ Opened on ${BC.host()}` : `✓ On ${BC.host()}'s clipboard`);
    BC.haptic([15, 50, 15]);
    return true;
  }
  async function pullClip() {
    if (!BC.connected()) { BC.toast("Connect to your computer first"); return null; }
    const r = await request({ type: "clip.pull" });
    const txt = r && r.text;
    if (!txt) { BC.toast(`${BC.host()}'s clipboard has no text`); return null; }
    remember("in", txt);
    return txt;
  }
  window.BCBeam = beam; // the share card's "Beam to computer" for shared links and text

  const beamText = $("beam-text");
  const paintBeamButtons = () => {
    const t = beamText.value.trim();
    $("beam-open").hidden = !isLink(t);
    $("beam-send").className = isLink(t) ? "btn" : "btn primary";
    $("beam-send").disabled = $("beam-open").disabled = !t;
  };
  beamText.addEventListener("input", paintBeamButtons);
  $("beam-paste").addEventListener("click", async () => {
    try { beamText.value = await navigator.clipboard.readText(); paintBeamButtons(); }
    catch (_) { BC.toast("Long-press the box and choose Paste"); beamText.focus(); }
  });
  $("beam-send").addEventListener("click", async () => { if (await beam(beamText.value, false)) { beamText.value = ""; paintBeamButtons(); } });
  $("beam-open").addEventListener("click", async () => { if (await beam(beamText.value, true)) { beamText.value = ""; paintBeamButtons(); } });
  $("beam-pull").addEventListener("click", async () => {
    const txt = await pullClip();
    if (!txt) return;
    try { await navigator.clipboard.writeText(txt); BC.toast("✓ Copied from your computer"); }
    catch (_) { BC.toast("Got it - tap it below to copy"); }
    BC.haptic([15, 50, 15]);
  });
  function paintHistory() {
    const list = $("beam-history");
    list.innerHTML = "";
    $("beam-history-title").hidden = !history.length;
    for (const h of history) {
      const row = document.createElement("button"); row.type = "button"; row.className = "clip";
      const dir = document.createElement("span"); dir.className = "clip-dir " + h.dir; dir.textContent = h.dir === "out" ? "↗" : "↙";
      const body = document.createElement("span"); body.className = "clip-text"; body.textContent = h.text;
      row.append(dir, body);
      row.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(h.text); BC.toast("✓ Copied"); BC.haptic(12); } catch (_) { BC.toast("Couldn't copy"); }
      });
      list.appendChild(row);
    }
  }
  paintBeamButtons();
  paintHistory();

  BC.on("connected", () => { paintRemote(); paintVoice(); });
  paintRemote();
  paintVoice();
  if (BC.ready) BC.ready();
})();

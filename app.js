/**
 * Voice-Based Cricket Scoreboard — UI Controller
 * Homepage with "Join as Umpire" and "Join as Audience" + unique Match Code & Password.
 * Server-backed HttpOnly sessions ensure only the Umpire who started a match can edit it.
 */

(function () {
  "use strict";

  const { CricketScoreEngine, formatOvers, calcRunRate, createDefaultState, nameKey } = window.CricketEngine;
  const engine = new CricketScoreEngine();

  let recognition = null;
  let isListening = false;
  let demoTimer = null;
  let toastTimer = null;
  let eventSource = null;

  let session = {
    hasActiveMatch: false,
    role: "none", // "none" | "umpire" | "audience"
    isUmpire: false,
    matchCode: null,
    umpireName: null,
    viewerId: null,
    viewerName: null,
    hasMatchPassword: false,
    hasUmpirePassword: false,
    version: -1,
    audience: [],
    audienceCount: 0,
    onlineCount: 0
  };
  let preferredView = "umpire"; // Umpire may toggle to "audience" to preview read-only view

  const $ = (id) => document.getElementById(id);
  const DEFAULT_MIC_HINT = 'Click the mic and say "four runs", "wide ball", "no ball six", "bowled", or "undo".';

  function showConfirm(title, message, okLabel = "Confirm", isDanger = false) {
    return new Promise((resolve) => {
      const modal = $("confirmModal");
      const titleEl = $("confirmTitle");
      const msgEl = $("confirmMessage");
      const okBtn = $("confirmOkBtn");
      const cancelBtn = $("confirmCancelBtn");
      const closeBtn = $("closeConfirmBtn");

      titleEl.textContent = title || "Confirm";
      msgEl.textContent = message || "Are you sure?";
      okBtn.textContent = okLabel;
      okBtn.className = isDanger ? "btn btn-danger" : "btn btn-cream";
      modal.classList.remove("hidden");

      const cleanup = (result) => {
        modal.classList.add("hidden");
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        closeBtn.removeEventListener("click", onCancel);
        modal.removeEventListener("click", onBackdrop);
        resolve(result);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);
      const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };

      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      closeBtn.addEventListener("click", onCancel);
      modal.addEventListener("click", onBackdrop);
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(message, isOk = true) {
    const el = $("statusToast");
    el.className = `status-toast ${isOk ? "ok" : "error"}`;
    el.innerHTML = `<span>${escapeHtml(message)}</span>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 4500);
  }

  function canEdit() {
    return session.hasActiveMatch && session.isUmpire && preferredView === "umpire";
  }

  function stopActiveInputs() {
    wantListening = false;
    clearTimeout(interimCommitTimer);
    stopMicMeter();
    if (isListening && recognition) {
      try { recognition.stop(); } catch (e) {}
    }
    if (demoTimer) {
      clearInterval(demoTimer);
      demoTimer = null;
      $("simulateBtn").textContent = "▶ Auto Demo";
    }
  }

  function closeEventStream() {
    if (eventSource) {
      try { eventSource.close(); } catch (e) {}
      eventSource = null;
    }
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(okMsg || `Copied: ${text}`, true),
        () => prompt("Copy this:", text)
      );
    } else {
      prompt("Copy this:", text);
    }
  }

  function matchInviteUrl(viewerId) {
    const base = `${window.location.origin}${window.location.pathname}`;
    const code = session.matchCode || "";
    let url = `${base}?code=${encodeURIComponent(code)}`;
    if (viewerId) url += `&viewer=${encodeURIComponent(viewerId)}`;
    return url;
  }

  function randomPassword() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    let out = "";
    for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  // ==================== View & Session Management ====================
  function applySessionSnapshot(snap, fromSse = false) {
    if (!snap || typeof snap !== "object") return;

    if (snap.matchEnded) {
      stopActiveInputs();
      closeEventStream();
      session = {
        hasActiveMatch: false,
        role: "none",
        isUmpire: false,
        matchCode: null,
        umpireName: null,
        viewerId: null,
        viewerName: null,
        hasMatchPassword: false,
        hasUmpirePassword: false,
        version: -1,
        audience: [],
        audienceCount: 0,
        onlineCount: 0
      };
      applyViewUI();
      showToast("The Umpire ended this match. Returned to Homepage.", true);
      return;
    }

    session.hasActiveMatch = Boolean(snap.hasActiveMatch);
    if (!session.hasActiveMatch) {
      session.role = "none";
      session.isUmpire = false;
      session.matchCode = null;
      stopActiveInputs();
      closeEventStream();
      applyViewUI();
      return;
    }

    if (snap.matchCode) session.matchCode = snap.matchCode;
    if (snap.umpireName) session.umpireName = snap.umpireName;
    if (typeof snap.hasMatchPassword === "boolean") session.hasMatchPassword = snap.hasMatchPassword;
    if (typeof snap.hasUmpirePassword === "boolean") session.hasUmpirePassword = snap.hasUmpirePassword;
    if (Array.isArray(snap.audience)) session.audience = snap.audience;
    if (typeof snap.audienceCount === "number") session.audienceCount = snap.audienceCount;
    if (typeof snap.onlineCount === "number") session.onlineCount = snap.onlineCount;

    if (typeof snap.isUmpire === "boolean") session.isUmpire = snap.isUmpire;
    if (snap.role) session.role = snap.role;
    if (snap.viewerId !== undefined) session.viewerId = snap.viewerId;
    if (snap.viewerName !== undefined) session.viewerName = snap.viewerName;

    const versionChanged = typeof snap.version === "number" && snap.version !== session.version;
    if (typeof snap.version === "number") session.version = snap.version;

    if (snap.state && (!fromSse || !session.isUmpire || versionChanged)) {
      engine.state = snap.state;
      engine.saveState();
    }

    if (!session.isUmpire) {
      stopActiveInputs();
      preferredView = "audience";
    }

    applyViewUI();
    renderScoreboard();
    renderAudienceList();
  }

  function applyViewUI() {
    const inMatch = session.hasActiveMatch && Boolean(session.matchCode);
    const isOwner = inMatch && session.isUmpire;
    const showingAudience = inMatch && (!isOwner || preferredView === "audience");

    document.body.classList.toggle("home-mode", !inMatch);
    document.body.classList.toggle("audience-mode", showingAudience);
    $("homeView").classList.toggle("hidden", inMatch);
    $("scoreboardView").classList.toggle("hidden", !inMatch);

    if (!inMatch) return;

    // Header toggles
    const umpireBtn = $("modeUmpireBtn");
    const audienceBtn = $("modeAudienceBtn");
    umpireBtn.classList.toggle("active", !showingAudience);
    umpireBtn.classList.toggle("locked", !isOwner);
    audienceBtn.classList.toggle("active", showingAudience);

    umpireBtn.title = isOwner
      ? "Switch to Umpire controls"
      : `Locked: only ${session.umpireName || "the Umpire"} can edit this match`;

    $("sbMatchCode").textContent = session.matchCode;
    $("modalMatchCode").textContent = session.matchCode;
    $("modalPwStatus").textContent = session.hasMatchPassword
      ? "Protected by Match Password"
      : "No password required (open to anyone with code)";
    $("audienceCountBadge").textContent = String(session.audienceCount || 0);
    $("openSetupBtn").textContent = "Match Setup";

    if (showingAudience) {
      const displayName = session.viewerName || "Guest";
      $("audienceTitle").textContent = isOwner
        ? "Audience Preview (Read-Only)"
        : `Welcome, ${displayName} • Umpire: ${session.umpireName || "Umpire"}`;
      $("audienceDesc").innerHTML = isOwner
        ? "Previewing the live read-only view that audience members see."
        : `Only <strong>${escapeHtml(session.umpireName || "the Umpire")}</strong> can update this scoreboard. Scores sync live.`;
      $("switchToUmpireBtn").classList.toggle("hidden", !isOwner);
      $("audienceLockPill").classList.toggle("hidden", isOwner);
    }

    $("inningsBreakMsg").textContent = showingAudience
      ? `Innings Break — waiting for ${session.umpireName || "the Umpire"} to start the 2nd innings.`
      : "Innings Break Complete! Ready for the chase.";
  }

  function setViewMode(nextMode) {
    if (!session.hasActiveMatch) return;
    if (nextMode === "umpire" && !session.isUmpire) {
      showToast(`Locked: only ${session.umpireName || "the Umpire"} who started this match can be Umpire.`, false);
      return;
    }
    preferredView = nextMode === "audience" ? "audience" : "umpire";
    if (preferredView === "audience") stopActiveInputs();
    applyViewUI();
    showToast(
      preferredView === "umpire"
        ? "Umpire Mode active — you can update the scoreboard."
        : "Audience Preview active — read-only live view.",
      true
    );
  }

  // ==================== Server Sync ====================
  async function fetchSession() {
    try {
      const resp = await fetch("/api/session", { cache: "no-store", credentials: "same-origin" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const snap = await resp.json();
      if (snap.hasActiveMatch) {
        if (snap.isUmpire) preferredView = "umpire";
        applySessionSnapshot(snap, false);
        connectEventStream();
      } else {
        applyViewUI();
      }
    } catch (err) {
      showToast("Unable to reach server. Make sure server.py is running.", false);
    } finally {
      document.body.classList.remove("booting");
    }
  }

  async function pushStateToServer() {
    if (!session.hasActiveMatch || !session.isUmpire) return;
    try {
      const resp = await fetch("/api/match/state", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: engine.state })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        showToast(data.error || "Only the Umpire can update this scoreboard.", false);
        return;
      }
      if (typeof data.version === "number") session.version = data.version;
    } catch (err) {
      showToast("Network error while syncing scoreboard.", false);
    }
  }

  function connectEventStream() {
    if (!window.EventSource || !session.matchCode) return;
    closeEventStream();
    let url = `/api/events?code=${encodeURIComponent(session.matchCode)}`;
    if (session.viewerId) url += `&viewer=${encodeURIComponent(session.viewerId)}`;
    eventSource = new EventSource(url);
    eventSource.onmessage = (event) => {
      try {
        const snap = JSON.parse(event.data);
        applySessionSnapshot(snap, true);
      } catch (e) {}
    };
  }

  let pendingBowlerPromptAfterBatter = false;

  function parseSquadList(raw) {
    const seen = new Set();
    return String(raw || "")
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter((s) => {
        if (!s) return false;
        const key = s.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function getBattingSquad() {
    const s = engine.state;
    const cfg = s.config || {};
    const list = s.innings === 1 ? cfg.squadA : cfg.squadB;
    return Array.isArray(list) ? list : [];
  }

  function getBowlingSquad() {
    const s = engine.state;
    const cfg = s.config || {};
    const list = s.innings === 1 ? cfg.squadB : cfg.squadA;
    return Array.isArray(list) ? list : [];
  }

  function openSelectBatterModal(subtitle) {
    if (!canEdit()) return;
    const s = engine.state;
    const squad = getBattingSquad();
    const usedNames = new Set(
      s.batters
        .filter((b) => b.out || b.balls > 0 || nameKey(b.name) === nameKey(engine.getNonStriker()?.name))
        .map((b) => nameKey(b.name))
    );
    const available = squad.filter((name) => !usedNames.has(nameKey(name)));

    $("selBatSub").textContent = subtitle || `Select next batter for ${s.battingTeam} (or type a custom name)`;
    const grid = $("batterPickGrid");
    if (available.length > 0) {
      grid.innerHTML = available
        .map((name) => `
          <button type="button" class="pick-chip" data-pick-batter="${escapeHtml(name)}">
            <strong>${escapeHtml(name)}</strong>
            <small>Available in squad</small>
          </button>`)
        .join("");
    } else {
      grid.innerHTML = `<div class="empty-log" style="grid-column:1/-1;">No unused players left in ${escapeHtml(s.battingTeam)} squad list — type a batter name below.</div>`;
    }
    $("customBatterInput").value = "";
    $("selectBatterModal").classList.remove("hidden");
  }

  function closeSelectBatterModal() {
    $("selectBatterModal").classList.add("hidden");
    if (pendingBowlerPromptAfterBatter) {
      pendingBowlerPromptAfterBatter = false;
      setTimeout(() => openSelectBowlerModal("Over completed — choose the bowler for the next over"), 120);
    }
  }

  function openSelectBowlerModal(subtitle) {
    if (!canEdit()) return;
    const s = engine.state;
    const squad = getBowlingSquad();
    const prevBowlerKey = nameKey(engine.getCurrentBowler()?.name || "");

    // Combine squad names + any custom bowlers already used (normalized so trailing periods never duplicate)
    const names = [];
    const seen = new Set();
    [...squad, ...s.bowlers.map((b) => b.name)].forEach((n) => {
      if (!n) return;
      const k = nameKey(n);
      if (!seen.has(k)) {
        seen.add(k);
        names.push(n);
      }
    });

    $("selBowlSub").textContent = subtitle || `Choose next bowler for ${s.bowlingTeam} (or type a custom name)`;
    const grid = $("bowlerPickGrid");
    if (names.length > 0) {
      grid.innerHTML = names
        .map((name) => {
          const bw = s.bowlers.find((b) => nameKey(b.name) === nameKey(name));
          const isPrev = nameKey(name) === prevBowlerKey && s.fsmState === "OVER_COMPLETE";
          const statsLabel = bw
            ? `${formatOvers(bw.legalBalls)}-${bw.maidens}-${bw.runs}-${bw.wickets}${isPrev ? " • Just bowled" : ""}`
            : "0.0-0-0-0 • Fresh";
          return `
            <button type="button" class="pick-chip ${isPrev ? "prev-bowler" : ""}" data-pick-bowler="${escapeHtml(name)}">
              <strong>${escapeHtml(name)}</strong>
              <small>${escapeHtml(statsLabel)}</small>
            </button>`;
        })
        .join("");
    } else {
      grid.innerHTML = `<div class="empty-log" style="grid-column:1/-1;">Type a bowler name below to assign the next over.</div>`;
    }
    $("customBowlerInput").value = "";
    $("selectBowlerModal").classList.remove("hidden");
  }

  function closeSelectBowlerModal() {
    $("selectBowlerModal").classList.add("hidden");
  }

  // ==================== Command Execution ====================
  function executeCommand(rawText, sourceLabel) {
    if (!canEdit()) {
      showToast(`Read-only: only ${session.umpireName || "the Umpire"} can update this match.`, false);
      return;
    }
    const trimmed = (rawText || "").trim();
    if (!trimmed) return;
    const res = engine.processCommand(trimmed);
    const prefix = sourceLabel ? `[${sourceLabel}] ` : "";
    showToast(`${prefix}${res.message}`, res.ok);
    $("micTranscript").textContent = `Last heard: "${trimmed}" → ${res.event.event} (${res.latencyMs} ms)`;
    renderScoreboard();
    pushStateToServer();

    // Auto-prompt Umpire to choose next batter (after wicket) or next bowler (after over complete)
    if (res.ok && sourceLabel !== "DEMO") {
      const s = engine.state;
      const inningsStillLive = s.fsmState !== "INNINGS_BREAK" && s.fsmState !== "MATCH_OVER";
      if (inningsStillLive && res.wicketFell && res.overFinished) {
        pendingBowlerPromptAfterBatter = true;
        setTimeout(() => openSelectBatterModal("Wicket & End of Over — pick the incoming batter first"), 160);
      } else if (inningsStillLive && res.wicketFell) {
        setTimeout(() => openSelectBatterModal(`Wicket fallen (${s.runs}/${s.wickets}) — choose incoming batter`), 160);
      } else if (inningsStillLive && res.overFinished) {
        setTimeout(() => openSelectBowlerModal(`End of Over ${Math.floor(s.legalBalls / 6)} — choose next bowler`), 160);
      }
    }
  }

  // ==================== Theme Toggle ====================
  function initTheme() {
    const saved = localStorage.getItem("vbcs_theme") || "dark";
    document.documentElement.setAttribute("data-theme", saved);
    updateThemeLabel(saved);
  }

  function updateThemeLabel(theme) {
    $("themeLabel").textContent = theme === "light" ? "Studio Mode" : "Turf Mode";
  }

  function toggleTheme() {
    const curr = document.documentElement.getAttribute("data-theme") || "dark";
    const next = curr === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("vbcs_theme", next);
    updateThemeLabel(next);
  }

  // ==================== Scoreboard Renderer ====================
  function renderScoreboard() {
    const s = engine.state;
    if (!s || !s.config) return;

    $("sbBattingTeam").textContent = s.battingTeam;
    $("sbBowlingTeam").textContent = s.bowlingTeam;
    $("sbInningsPill").textContent = s.innings === 1 ? "1st Innings" : `2nd Innings • Target ${s.target}`;

    $("sbMainScore").innerHTML = `${s.runs} <span class="slash">/</span> ${s.wickets}`;
    $("sbOvers").innerHTML = `${formatOvers(s.legalBalls)} <span class="metric-sub">/ ${s.config.totalOvers}</span>`;
    $("sbCrr").textContent = calcRunRate(s.runs, s.legalBalls);
    $("sbExtras").textContent = String(s.extras.total);
    $("sbExtrasDetail").textContent = `Wd ${s.extras.wides} • Nb ${s.extras.noBalls} • B ${s.extras.byes} • Lb ${s.extras.legByes}`;

    if (s.innings === 2 && s.target !== null) {
      const remRuns = Math.max(0, s.target - s.runs);
      const remBalls = Math.max(0, s.config.totalOvers * 6 - s.legalBalls);
      const rrr = remBalls > 0 ? (remRuns / (remBalls / 6)).toFixed(2) : "—";
      $("sbRequired").innerHTML = `${remRuns} <span class="metric-sub">in ${remBalls}b (RRR ${rrr})</span>`;
    } else {
      $("sbRequired").innerHTML = `— <span class="metric-sub">(1st Inn)</span>`;
    }

    const pill = $("sbFsmPill");
    pill.className = "fsm-pill";
    if (s.fsmState === "FREE_HIT") pill.classList.add("freehit");
    else if (s.fsmState === "OVER_COMPLETE" || s.fsmState === "INNINGS_BREAK") pill.classList.add("warn");
    $("sbFsmText").textContent = s.fsmState;

    const freeHitActive = Boolean(s.freeHit && s.fsmState !== "MATCH_OVER" && s.fsmState !== "INNINGS_BREAK");
    $("freeHitBanner").classList.toggle("hidden", !freeHitActive);
    document.querySelectorAll('.qbtn[data-cmd="bowled"], .qbtn[data-cmd="caught"]').forEach((btn) => {
      btn.classList.toggle("fsm-disabled", freeHitActive);
      btn.setAttribute("aria-disabled", freeHitActive ? "true" : "false");
      btn.title = freeHitActive ? "Disabled on Free Hit (only Run Out is valid)" : "";
    });
    $("inningsBreakBanner").classList.toggle("hidden", s.fsmState !== "INNINGS_BREAK");
    const resBanner = $("matchResultBanner");
    if (s.fsmState === "MATCH_OVER" && s.matchResult) {
      resBanner.textContent = `🏆 ${s.matchResult}`;
      resBanner.classList.remove("hidden");
    } else {
      resBanner.classList.add("hidden");
    }

    $("sbLatencyPill").innerHTML = `Latency: <strong>${s.stats.lastLatencyMs ? `${s.stats.lastLatencyMs} ms` : "— ms"}</strong>`;

    // Toss summary banner on live scoreboard
    const tossEl = $("sbTossLine");
    if (s.config && s.config.toss && s.config.toss.summary) {
      tossEl.textContent = `🪙 ${s.config.toss.summary}`;
      tossEl.classList.remove("hidden");
    } else {
      tossEl.classList.add("hidden");
    }

    const tl = $("sbBallTimeline");
    if (s.currentOver.length === 0) {
      tl.innerHTML = `<span class="empty-over">Waiting for first delivery of the over…</span>`;
    } else {
      tl.innerHTML = s.currentOver
        .map((b) => `<span class="ball-pill ${b.badgeType}" title="${escapeHtml(b.desc)}">${escapeHtml(b.badge)}</span>`)
        .join("");
    }

    const visibleBatters = s.batters
      .map((b, idx) => ({ b, idx }))
      .filter(({ b, idx }) => !b.out && (idx === s.strikerIdx || idx === s.nonStrikerIdx));

    $("battersBody").innerHTML = visibleBatters.length
      ? visibleBatters
          .map(({ b, idx }) => {
            const isStriker = idx === s.strikerIdx;
            const sr = b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(1) : "0.0";
            return `
              <tr class="${isStriker ? "striker-row" : ""}">
                <td>
                  <span class="player-name" data-edit-batter="${idx}" title="${canEdit() ? "Click to rename" : ""}">${escapeHtml(b.name)}${isStriker ? " *" : ""}</span>
                </td>
                <td class="num">${b.runs}</td>
                <td class="num">${b.balls}</td>
                <td class="num">${b.fours}</td>
                <td class="num">${b.sixes}</td>
                <td class="num">${sr}</td>
              </tr>`;
          })
          .join("")
      : `<tr><td colspan="6" style="text-align:center; color:var(--text-dim); padding:14px;">All out — see Out Batters record below.</td></tr>`;

    $("bowlersBody").innerHTML = s.bowlers
      .map((bw, idx) => {
        const isCurr = idx === s.currentBowlerIdx;
        const econ = bw.legalBalls > 0 ? (bw.runs / (bw.legalBalls / 6)).toFixed(2) : "0.00";
        return `
          <tr class="${isCurr ? "striker-row" : ""}">
            <td><span class="player-name" data-edit-bowler="${idx}" title="${canEdit() ? "Click to rename" : ""}">${escapeHtml(bw.name)}${isCurr ? " *" : ""}</span></td>
            <td class="num">${formatOvers(bw.legalBalls)}</td>
            <td class="num">${bw.maidens}</td>
            <td class="num">${bw.runs}</td>
            <td class="num">${bw.wickets}</td>
            <td class="num">${econ}</td>
          </tr>`;
      })
      .join("");

    $("statCmds").textContent = `${s.stats.commandsProcessed} cmds`;
    $("statUndos").textContent = `${s.stats.undosPerformed} undos`;
    $("statRej").textContent = `${s.stats.fsmRejections} rejected`;

    const logEl = $("commentaryLog");
    if (s.log.length === 0) {
      logEl.innerHTML = `<div class="empty-log">Match is live! Waiting for the Umpire to record the first delivery.</div>`;
    } else {
      logEl.innerHTML = s.log
        .slice(0, 30)
        .map((item) => `
          <div class="log-item">
            <span class="log-over">${escapeHtml(item.over)}</span>
            <span class="log-badge ${item.badgeType}">${escapeHtml(item.badge)}</span>
            <div>
              <span class="log-text">${escapeHtml(item.text)}</span>
              ${item.transcript ? `<span class="log-transcript">"${escapeHtml(item.transcript)}"</span>` : ""}
            </div>
          </div>`)
        .join("");
    }

    renderMatchRecords(s);
  }

  // ==================== Match Records Renderer (Out Batters, Previous Overs, 1st Innings) ====================
  function renderMatchRecords(s) {
    const outBatters = s.batters
      .map((b, idx) => ({ b, idx }))
      .filter(({ b }) => b.out);
    const fow = Array.isArray(s.fallOfWickets) ? s.fallOfWickets : [];
    const prevOvers = Array.isArray(s.previousOvers) ? s.previousOvers : [];
    const archive = Array.isArray(s.inningsArchive) ? s.inningsArchive : [];

    $("outBattersCount").textContent = String(outBatters.length);
    $("prevOversCount").textContent = String(prevOvers.length);
    $("inn1RecTabBtn").classList.toggle("hidden", archive.length === 0);

    // 1. Fall of Wickets pill strip
    const fowStrip = $("fowStrip");
    if (fow.length === 0) {
      fowStrip.classList.add("hidden");
      fowStrip.innerHTML = "";
    } else {
      fowStrip.classList.remove("hidden");
      fowStrip.innerHTML =
        `<span class="fow-label">Fall of Wickets</span>` +
        fow
          .map((w) => `<span class="fow-pill">${w.wicketNumber}-${escapeHtml(w.score.split("/")[0])} (${escapeHtml(w.batter)}, ${escapeHtml(w.over)})</span>`)
          .join("");
    }

    // 2. Out Batters Table
    const outBox = $("outBattersContainer");
    if (outBatters.length === 0) {
      outBox.innerHTML = `<div class="empty-log">No wickets fallen yet in this innings.</div>`;
    } else {
      const rows = outBatters.map(({ b, idx }, i) => {
        const sr = b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(1) : "0.0";
        const fowItem = fow.find((w) => w.batterIdx === idx) || fow[i] || {};
        const howOut = `${b.dismissal || "OUT"}${b.outBowler && b.outBowler !== "Run Out" ? ` b ${b.outBowler}` : ""}`;
        return `
          <tr>
            <td>${i + 1}</td>
            <td><span class="player-name" data-edit-batter="${idx}" title="${canEdit() ? "Click to rename" : ""}"><strong>${escapeHtml(b.name)}</strong></span></td>
            <td><span class="dismissal-tag" style="margin:0;">${escapeHtml(howOut)}</span></td>
            <td class="num"><strong>${b.runs}</strong></td>
            <td class="num">${b.balls}</td>
            <td class="num">${b.fours}</td>
            <td class="num">${b.sixes}</td>
            <td class="num">${sr}</td>
            <td class="num">${escapeHtml(b.outScore || fowItem.score || "—")}</td>
            <td class="num">${escapeHtml(b.outOver || fowItem.over || "—")}</td>
          </tr>`;
      });

      outBox.innerHTML = `
        <div class="table-wrap">
          <table class="stat-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Out Batter</th>
                <th>Dismissal</th>
                <th class="num">R</th>
                <th class="num">B</th>
                <th class="num">4s</th>
                <th class="num">6s</th>
                <th class="num">SR</th>
                <th class="num">Fall</th>
                <th class="num">Over</th>
              </tr>
            </thead>
            <tbody>${rows.join("")}</tbody>
          </table>
        </div>`;
    }

    // 3. Previous Overs (newest first)
    const oversBox = $("prevOversContainer");
    if (prevOvers.length === 0) {
      oversBox.innerHTML = `<div class="empty-log">Completed overs will be saved here automatically after every 6 legal balls.</div>`;
    } else {
      oversBox.innerHTML = [...prevOvers]
        .reverse()
        .map((ov) => `
          <div class="prev-over-item">
            <div class="prev-over-top">
              <div class="prev-over-title">
                <span class="over-num-badge">Over ${ov.overNumber}${ov.partial ? " (partial)" : ""}</span>
                <strong>${escapeHtml(ov.bowler || "Bowler")}</strong>
                ${ov.isMaiden ? `<span class="maiden-badge">MAIDEN</span>` : ""}
              </div>
              <div class="over-meta-right">
                <span class="over-runs-chip">${ov.runs} run${ov.runs !== 1 ? "s" : ""}${ov.wickets > 0 ? ` • ${ov.wickets} wkt${ov.wickets !== 1 ? "s" : ""}` : ""}</span>
                <span class="over-score-chip">Score: ${escapeHtml(ov.scoreAfter)}</span>
              </div>
            </div>
            <div class="ball-timeline">
              ${(ov.balls || []).map((b) => `<span class="ball-pill ${b.badgeType}" title="${escapeHtml(b.desc || "")}">${escapeHtml(b.badge)}</span>`).join("")}
            </div>
          </div>`)
        .join("");
    }

    // 4. Archived 1st Innings Summary
    const inn1Box = $("inn1ArchiveContainer");
    if (archive.length > 0) {
      const inn1 = archive[0];
      const inn1BatRows = (inn1.batters || [])
        .filter((b) => b.out || b.balls > 0)
        .map((b) => {
          const sr = b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(1) : "0.0";
          const status = b.out ? `${b.dismissal}${b.outBowler && b.outBowler !== "Run Out" ? ` b ${b.outBowler}` : ""}` : "not out";
          return `
            <tr class="${b.out ? "out-row" : "striker-row"}">
              <td><strong>${escapeHtml(b.name)}</strong><span class="${b.out ? "dismissal-tag" : "hint-xs"}">${escapeHtml(status)}</span></td>
              <td class="num">${b.runs}</td>
              <td class="num">${b.balls}</td>
              <td class="num">${b.fours}</td>
              <td class="num">${b.sixes}</td>
              <td class="num">${sr}</td>
            </tr>`;
        })
        .join("");

      const inn1BowlRows = (inn1.bowlers || [])
        .map((bw) => {
          const econ = bw.legalBalls > 0 ? (bw.runs / (bw.legalBalls / 6)).toFixed(2) : "0.00";
          return `
            <tr>
              <td><strong>${escapeHtml(bw.name)}</strong></td>
              <td class="num">${formatOvers(bw.legalBalls)}</td>
              <td class="num">${bw.maidens}</td>
              <td class="num">${bw.runs}</td>
              <td class="num">${bw.wickets}</td>
              <td class="num">${econ}</td>
            </tr>`;
        })
        .join("");

      const inn1OversHtml = (inn1.previousOvers || [])
        .map((ov) => `
          <div class="prev-over-item">
            <div class="prev-over-top">
              <div class="prev-over-title">
                <span class="over-num-badge">Over ${ov.overNumber}${ov.partial ? " (partial)" : ""}</span>
                <strong>${escapeHtml(ov.bowler || "Bowler")}</strong>
              </div>
              <div class="over-meta-right">
                <span class="over-runs-chip">${ov.runs}r • ${ov.wickets}w</span>
                <span class="over-score-chip">${escapeHtml(ov.scoreAfter)}</span>
              </div>
            </div>
            <div class="ball-timeline">
              ${(ov.balls || []).map((b) => `<span class="ball-pill ${b.badgeType}">${escapeHtml(b.badge)}</span>`).join("")}
            </div>
          </div>`)
        .join("");

      inn1Box.innerHTML = `
        <div class="inn1-header-bar">
          <div>
            <strong>${escapeHtml(inn1.battingTeam)} — 1st Innings</strong><br/>
            <span class="hint-xs">Overs: ${escapeHtml(inn1.overs)} • CRR: ${escapeHtml(inn1.crr)} • Extras: ${inn1.extras.total} (Wd ${inn1.extras.wides}, Nb ${inn1.extras.noBalls}, B ${inn1.extras.byes}, Lb ${inn1.extras.legByes})</span>
          </div>
          <span class="inn1-score-big">${inn1.runs} / ${inn1.wickets}</span>
        </div>
        <div class="grid-2">
          <div class="table-wrap">
            <table class="stat-table">
              <thead><tr><th>Batter</th><th class="num">R</th><th class="num">B</th><th class="num">4s</th><th class="num">6s</th><th class="num">SR</th></tr></thead>
              <tbody>${inn1BatRows || `<tr><td colspan="6">No batting data</td></tr>`}</tbody>
            </table>
          </div>
          <div class="table-wrap">
            <table class="stat-table">
              <thead><tr><th>Bowler</th><th class="num">O</th><th class="num">M</th><th class="num">R</th><th class="num">W</th><th class="num">Econ</th></tr></thead>
              <tbody>${inn1BowlRows || `<tr><td colspan="6">No bowling data</td></tr>`}</tbody>
            </table>
          </div>
        </div>
        ${inn1OversHtml ? `<div class="divider"></div><div class="prev-overs-list">${inn1OversHtml}</div>` : ""}`;
    }
  }

  // ==================== Auto Turf Edge-Case Demo ====================
  function runAutoDemo() {
    if (!canEdit()) return;
    if (demoTimer) {
      stopActiveInputs();
      return;
    }
    const script = ["single run", "wide ball", "no ball four", "caught", "six", "dot ball", "two runs", "bowled", "four runs", "undo"];
    let idx = 0;
    $("simulateBtn").textContent = "■ Stop Demo";
    showToast("Auto Demo running: NLP parsing, Free Hit FSM rule, and Undo stack…", true);
    const step = () => {
      if (idx >= script.length || !canEdit()) {
        stopActiveInputs();
        return;
      }
      executeCommand(script[idx++], "DEMO");
    };
    step();
    demoTimer = setInterval(step, 1450);
  }

  // ==================== Web Speech API (Real Mic Meter + Interim Commit + Multi-Alt) ====================
  let wantListening = false;
  let lastVoiceCmd = { text: "", at: 0 };
  let interimCommitTimer = null;
  let lastInterimCommitted = "";
  let micStream = null;
  let micAudioCtx = null;
  let micRaf = null;
  let micPeakSeen = false;
  let micStartTime = 0;

  function showVoiceDiag(title, msg) {
    $("voiceDiagTitle").textContent = title;
    $("voiceDiagMsg").textContent = msg;
    $("voiceDiagBox").classList.remove("hidden");
  }

  function hideVoiceDiag() {
    $("voiceDiagBox").classList.add("hidden");
  }

  function stopMicMeter() {
    if (micRaf) {
      cancelAnimationFrame(micRaf);
      micRaf = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (e) {}
      });
      micStream = null;
    }
    if (micAudioCtx) {
      try { micAudioCtx.close(); } catch (e) {}
      micAudioCtx = null;
    }
    const wf = $("waveform");
    if (wf) {
      wf.classList.remove("active", "live-meter");
      wf.querySelectorAll("span").forEach((bar) => {
        bar.style.height = "";
      });
    }
  }

  async function startMicMeter() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    stopMicMeter();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!wantListening) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      micStream = stream;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      micAudioCtx = new AudioCtx();
      const source = micAudioCtx.createMediaStreamSource(stream);
      const analyser = micAudioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const bars = Array.from($("waveform").querySelectorAll("span"));
      $("waveform").classList.add("active", "live-meter");
      micPeakSeen = false;
      micStartTime = Date.now();

      const tick = () => {
        if (!wantListening) return;
        analyser.getByteFrequencyData(data);
        let maxLevel = 0;
        for (let i = 0; i < bars.length; i++) {
          const val = data[Math.min(i + 1, data.length - 1)] || 0;
          if (val > maxLevel) maxLevel = val;
          const h = Math.max(4, Math.round((val / 255) * 20));
          bars[i].style.height = `${h}px`;
        }
        if (maxLevel > 18) micPeakSeen = true;
        if (!micPeakSeen && Date.now() - micStartTime > 4500 && isListening) {
          $("micTranscript").textContent = "Mic connected, but no sound detected — check your mute button or selected input mic.";
        }
        micRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      // Let SpeechRecognition handle or report permission errors cleanly
      if (err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        showVoiceDiag(
          "Microphone permission blocked",
          "Allow Microphone access for localhost:8765 in your browser address bar and in macOS System Settings → Privacy & Security → Microphone."
        );
      } else if (err && err.name === "NotFoundError") {
        showVoiceDiag(
          "No microphone detected",
          "Connect or select an input microphone in your system sound settings."
        );
      }
    }
  }

  function pickBestAlternative(resultObj) {
    const alts = [];
    for (let j = 0; j < resultObj.length; j++) {
      const t = (resultObj[j].transcript || "").trim();
      if (t) alts.push(t);
    }
    if (alts.length === 0) return "";
    // Prefer the first alternative that our NLP parser actually recognizes
    for (const candidate of alts) {
      const parsed = window.CricketEngine.parseTranscript(candidate);
      if (parsed.intent !== "UNKNOWN") return candidate;
    }
    return alts[0];
  }

  function commitVoiceTranscript(text, isInterimCommit = false) {
    const clean = (text || "").trim();
    if (!clean) return;
    const now = Date.now();
    const key = clean.toLowerCase();

    // Prevent duplicate fires (interim->final OR Chrome continuous duplicate)
    if (lastVoiceCmd.text === key && now - lastVoiceCmd.at < 1400) return;
    if (!isInterimCommit && lastInterimCommitted && key.includes(lastInterimCommitted) && now - lastVoiceCmd.at < 1800) {
      lastInterimCommitted = "";
      return;
    }

    lastVoiceCmd = { text: key, at: now };
    if (isInterimCommit) lastInterimCommitted = key;
    else lastInterimCommitted = "";

    executeCommand(clean, "VOICE");
  }

  function initSpeech() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = $("micBtn");
    const langSelect = $("voiceLangSelect");

    const savedLang = localStorage.getItem("vbcs_voice_lang") || "en-IN";
    langSelect.value = savedLang;

    $("copyChromeUrlBtn").addEventListener("click", () => {
      copyText(window.location.href, "URL copied! Open it in Google Chrome, Edge, or Safari for live voice scoring.");
    });
    $("dismissVoiceDiagBtn").addEventListener("click", hideVoiceDiag);

    if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      showVoiceDiag(
        "Microphone requires HTTPS or localhost",
        "Browsers block microphone access on plain http:// LAN addresses. Open http://localhost:8765/ on the Umpire laptop."
      );
    }

    if (!SpeechRec) {
      $("micStatusTitle").textContent = "Voice API Unavailable";
      $("micTranscript").textContent = "This browser lacks Web Speech API. Use Chrome/Edge/Safari, or type/tap commands below.";
      micBtn.addEventListener("click", () => {
        showVoiceDiag(
          "Web Speech API not supported in this browser",
          "Copy this URL into Google Chrome, Edge, or Safari for live microphone scoring — or use the text box & quick-tap buttons."
        );
      });
      return;
    }

    function detachRecognizer(rec) {
      if (!rec) return;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
    }

    function stopMic() {
      wantListening = false;
      clearTimeout(interimCommitTimer);
      interimCommitTimer = null;
      if (recognition) {
        try { recognition.stop(); } catch (e) {}
      }
      stopMicMeter();
      isListening = false;
      micBtn.classList.remove("listening");
      $("micStatusTitle").textContent = "Voice Ready";
    }

    function createRecognizer(lang) {
      const rec = new SpeechRec();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 3;

      rec.onstart = () => {
        isListening = true;
        hideVoiceDiag();
        micBtn.classList.add("listening");
        $("waveform").classList.add("active");
        $("micStatusTitle").textContent = `Listening (${lang})…`;
        $("micTranscript").textContent = "Speak clearly: \"four\", \"six\", \"single\", \"wide ball\", \"no ball\", \"bowled\", or \"undo\".";
      };

      rec.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) {
            clearTimeout(interimCommitTimer);
            interimCommitTimer = null;
            const chosen = pickBestAlternative(res);
            commitVoiceTranscript(chosen, false);
          } else {
            interim += (res[0]?.transcript || "").trim() + " ";
          }
        }
        const trimmedInterim = interim.trim();
        if (trimmedInterim) {
          $("micTranscript").textContent = `Hearing: "${trimmedInterim}"…`;
          clearTimeout(interimCommitTimer);
          const parsed = window.CricketEngine.parseTranscript(trimmedInterim);
          // If Web Speech stays in interim mode without finalizing, commit after 650ms stability
          // Skip incomplete modifier prefixes like "no", "wide", "new", "leg"
          const isModifierOnly = /^(no|new|leg|run|hit|clean|swap|change|next|last)$/i.test(trimmedInterim);
          if (parsed.intent !== "UNKNOWN" && !isModifierOnly) {
            interimCommitTimer = setTimeout(() => {
              if (wantListening && canEdit()) {
                commitVoiceTranscript(trimmedInterim, true);
              }
            }, 650);
          }
        }
      };

      rec.onerror = (e) => {
        if (e.error === "no-speech" || e.error === "aborted") {
          return;
        }
        if (e.error === "language-not-supported" && lang !== "en-US") {
          detachRecognizer(rec);
          langSelect.value = "en-US";
          localStorage.setItem("vbcs_voice_lang", "en-US");
          recognition = createRecognizer("en-US");
          try { recognition.start(); } catch (err) {}
          showToast("Switched voice language to en-US (en-IN unavailable in this browser).", true);
          return;
        }

        // Fatal errors — stop retry loop & meter cleanly and explain exact fix
        wantListening = false;
        isListening = false;
        clearTimeout(interimCommitTimer);
        stopMicMeter();
        micBtn.classList.remove("listening");
        $("micStatusTitle").textContent = "Voice Unavailable";

        if (e.error === "network") {
          showVoiceDiag(
            "Browser Speech Service unreachable (error: network)",
            "Embedded preview tabs and Brave block Google's cloud Speech API. Click \"Copy Chrome URL\" and open it in Google Chrome, Edge, or Safari for live voice scoring."
          );
          $("cmdInput").focus();
        } else if (e.error === "not-allowed" || e.error === "service-not-allowed") {
          showVoiceDiag(
            "Microphone permission blocked",
            "Allow Microphone access for localhost:8765 in your browser address bar and in macOS System Settings → Privacy & Security → Microphone."
          );
        } else if (e.error === "audio-capture") {
          showVoiceDiag(
            "No microphone detected",
            "Connect or select an input microphone in your system sound settings, then click the mic button again."
          );
        } else {
          showVoiceDiag(
            `Voice recognition error: ${e.error}`,
            "Try opening this URL in Google Chrome or Safari, or use the text box & quick-tap buttons."
          );
        }
      };

      rec.onend = () => {
        isListening = false;
        if (rec !== recognition) return; // Ignore old detached recognizers
        if (wantListening && canEdit()) {
          setTimeout(() => {
            if (wantListening && canEdit() && rec === recognition) {
              try { rec.start(); } catch (err) {}
            }
          }, 180);
          return;
        }
        stopMicMeter();
        micBtn.classList.remove("listening");
        $("micStatusTitle").textContent = "Voice Ready";
      };

      return rec;
    }

    recognition = createRecognizer(savedLang);

    langSelect.addEventListener("change", () => {
      const nextLang = langSelect.value;
      localStorage.setItem("vbcs_voice_lang", nextLang);
      const wasActive = wantListening;
      detachRecognizer(recognition);
      stopMic();
      recognition = createRecognizer(nextLang);
      if (wasActive && canEdit()) {
        wantListening = true;
        startMicMeter();
        try { recognition.start(); } catch (err) {}
      }
      showToast(`Voice language set to ${nextLang}.`, true);
    });

    micBtn.addEventListener("click", () => {
      if (!canEdit()) return;
      if (wantListening || isListening) {
        stopMic();
      } else {
        wantListening = true;
        lastInterimCommitted = "";
        startMicMeter();
        try {
          recognition.start();
        } catch (err) {
          // Reset cleanly if recognizer was stuck in an invalid state
          detachRecognizer(recognition);
          recognition = createRecognizer(langSelect.value);
          try {
            recognition.start();
          } catch (err2) {
            wantListening = false;
            stopMicMeter();
            showVoiceDiag("Could not start microphone", "Please retry in Google Chrome, Edge, or Safari.");
          }
        }
      }
    });
  }

  // ==================== Audience Modal ====================
  function getInitials(name) {
    return (name || "V").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("");
  }

  function renderAudienceList() {
    const summary = $("audModalSummary");
    const container = $("audienceListContainer");
    if (!summary || !container) return;

    const list = session.audience || [];
    const onlineCount = list.filter((a) => a.online).length;
    summary.textContent = `${list.length} added • ${onlineCount} online now`;
    $("audienceCountBadge").textContent = String(list.length);

    if (list.length === 0) {
      container.innerHTML = `<div class="empty-log">No audience members yet. Share the Match Code &amp; Password or add someone above!</div>`;
      return;
    }

    container.innerHTML = list
      .map((a) => `
        <div class="aud-item">
          <div class="aud-meta">
            <span class="aud-avatar">${escapeHtml(getInitials(a.name))}</span>
            <div>
              <div class="aud-name-row">
                <strong>${escapeHtml(a.name)}</strong>
                <span class="aud-status ${a.online ? "online" : "invited"}">${a.online ? "Online" : "Invited"}</span>
              </div>
              <span class="hint-xs">${a.contact ? `${escapeHtml(a.contact)} • ` : ""}Added ${escapeHtml(a.addedAt || "now")}</span>
            </div>
          </div>
          <div class="aud-actions">
            <button type="button" class="btn btn-outline btn-sm" data-copy-viewer="${escapeHtml(a.id)}">Copy Link</button>
            <button type="button" class="btn btn-ghost btn-sm danger-text" data-remove-viewer="${escapeHtml(a.id)}">Remove</button>
          </div>
        </div>`)
      .join("");
  }

  // ==================== Toss Logic ====================
  let tossState = { call: "Heads", decision: "bat", flippedResult: null, flipping: false };

  function syncTossSelectors() {
    const teamA = $("cfgTeamA").value.trim() || "Team A";
    const teamB = $("cfgTeamB").value.trim() || "Team B";
    const callerSel = $("tossCallerSelect");
    const winnerSel = $("tossWinnerSelect");
    const prevCaller = callerSel.value === "B" ? "B" : "A";
    const prevWinner = winnerSel.value === "B" ? "B" : "A";

    callerSel.innerHTML = `<option value="A">${escapeHtml(teamA)}</option><option value="B">${escapeHtml(teamB)}</option>`;
    winnerSel.innerHTML = `<option value="A">${escapeHtml(teamA)}</option><option value="B">${escapeHtml(teamB)}</option>`;
    callerSel.value = prevCaller;
    winnerSel.value = prevWinner;
    updateTossSummary();
  }

  function updateTossSummary() {
    const teamA = $("cfgTeamA").value.trim() || "Team A";
    const teamB = $("cfgTeamB").value.trim() || "Team B";
    const winnerName = $("tossWinnerSelect").value === "B" ? teamB : teamA;
    const decLabel = tossState.decision === "bat" ? "bat first" : "bowl first";
    const batFirst = (winnerName === teamA && tossState.decision === "bat") || (winnerName === teamB && tossState.decision === "bowl")
      ? teamA
      : teamB;
    const bowlFirst = batFirst === teamA ? teamB : teamA;
    $("tossSummaryBar").textContent = `${winnerName} won the toss and elected to ${decLabel} • ${batFirst} bats first`;
    $("cfgStriker").placeholder = `Auto: 1st ${batFirst} player`;
    $("cfgNonStriker").placeholder = `Auto: 2nd ${batFirst} player`;
    $("cfgBowler").placeholder = `Auto: 1st ${bowlFirst} player`;
  }

  function handleCoinFlip() {
    if (tossState.flipping) return;
    tossState.flipping = true;
    const coin = $("tossCoin");
    const btn = $("flipCoinBtn");
    btn.disabled = true;
    btn.textContent = "Flipping…";
    coin.classList.remove("spinning");
    void coin.offsetWidth; // trigger CSS reflow for repeat flips
    coin.classList.add("spinning");

    const landed = Math.random() < 0.5 ? "Heads" : "Tails";
    const callerSide = $("tossCallerSelect").value === "B" ? "B" : "A";
    const otherSide = callerSide === "A" ? "B" : "A";
    const winnerSide = landed === tossState.call ? callerSide : otherSide;
    const winnerName = winnerSide === "B"
      ? ($("cfgTeamB").value.trim() || "Team B")
      : ($("cfgTeamA").value.trim() || "Team A");

    setTimeout(() => {
      coin.classList.remove("spinning");
      coin.querySelector(".coin-face").textContent = landed === "Heads" ? "H" : "T";
      tossState.flippedResult = landed;
      $("tossWinnerSelect").value = winnerSide;
      $("tossResultLabel").textContent = `Coin landed on ${landed.toUpperCase()} — ${winnerName} won the toss!`;
      updateTossSummary();
      tossState.flipping = false;
      btn.disabled = false;
      btn.textContent = "Flip Again";
    }, 900);
  }

  // ==================== Modals ====================
  function openCreateModal(isRestart = false) {
    const c = engine.state.config || {};
    $("cfgUmpireName").value = session.umpireName || localStorage.getItem("vbcs_umpire_name") || "Vedant";
    $("cfgTeamA").value = c.teamA || "VIT Strikers";
    $("cfgTeamB").value = c.teamB || "DESH Royals";
    $("cfgSquadA").value = Array.isArray(c.squadA) && c.squadA.length
      ? c.squadA.join(", ")
      : "Viraj S., Vedant V., Vedant I., Vijay J., Soumya V.";
    $("cfgSquadB").value = Array.isArray(c.squadB) && c.squadB.length
      ? c.squadB.join(", ")
      : "Rahul P., Aarav K., Rohan M., Kabir S., Arjun D.";
    $("cfgOvers").value = c.totalOvers || 6;
    $("cfgWickets").value = c.maxWickets || 10;
    $("cfgStriker").value = isRestart ? (c.striker || "") : "";
    $("cfgNonStriker").value = isRestart ? (c.nonStriker || "") : "";
    $("cfgBowler").value = isRestart ? (c.bowler || "") : "";
    $("cfgMatchPassword").value = "";
    $("cfgUmpirePassword").value = "";

    // Restore active toss state on Restart, or reset cleanly on Create
    const savedToss = (isRestart && c.toss) ? c.toss : null;
    const initCall = savedToss?.call || "Heads";
    const initDec = savedToss?.decision || "bat";
    tossState = { call: initCall, decision: initDec, flippedResult: savedToss?.result || null, flipping: false };
    $("tossCoin").querySelector(".coin-face").textContent = savedToss?.result === "Tails" ? "T" : "H";
    $("tossResultLabel").textContent = savedToss?.summary
      ? `Current toss: ${savedToss.summary}`
      : "Flip the coin or choose the winner manually";
    $("flipCoinBtn").textContent = savedToss ? "Flip Again" : "Flip Coin";
    document.querySelectorAll("[data-toss-call]").forEach((b) => b.classList.toggle("active", b.dataset.tossCall === initCall));
    document.querySelectorAll("[data-toss-dec]").forEach((b) => b.classList.toggle("active", b.dataset.tossDec === initDec));
    syncTossSelectors();
    if (savedToss) {
      if (nameKey(savedToss.winner) === nameKey($("cfgTeamB").value)) $("tossWinnerSelect").value = "B";
      else $("tossWinnerSelect").value = "A";
      if (nameKey(savedToss.caller) === nameKey($("cfgTeamB").value)) $("tossCallerSelect").value = "B";
      else $("tossCallerSelect").value = "A";
      updateTossSummary();
    }

    const pwRow = $("cfgMatchPassword").closest("label");
    pwRow.classList.toggle("hidden", isRestart);
    $("umpirePwField").classList.toggle("hidden", isRestart);

    $("setupTitle").textContent = isRestart ? "Restart Match (Same Code)" : "Create New Match (Umpire)";
    $("setupSubmitBtn").textContent = isRestart ? "Restart Match" : "Create Match & Get Code";
    $("setupModal").dataset.mode = isRestart ? "restart" : "create";
    $("setupModal").classList.remove("hidden");
  }

  // ==================== Event Bindings ====================
  function bindEvents() {
    $("themeToggle").addEventListener("click", toggleTheme);
    $("modeUmpireBtn").addEventListener("click", () => setViewMode("umpire"));
    $("modeAudienceBtn").addEventListener("click", () => setViewMode("audience"));
    $("switchToUmpireBtn").addEventListener("click", () => setViewMode("umpire"));

    // Home cards
    $("homeStartUmpireBtn").addEventListener("click", () => openCreateModal(false));
    $("homeRejoinUmpireBtn").addEventListener("click", () => {
      $("rejoinUmpireModal").classList.remove("hidden");
      setTimeout(() => $("rejoinCodeInput").focus(), 40);
    });
    $("closeRejoinBtn").addEventListener("click", () => $("rejoinUmpireModal").classList.add("hidden"));
    $("cancelRejoinBtn").addEventListener("click", () => $("rejoinUmpireModal").classList.add("hidden"));
    $("rejoinUmpireModal").addEventListener("click", (e) => {
      if (e.target === $("rejoinUmpireModal")) $("rejoinUmpireModal").classList.add("hidden");
    });

    $("rejoinUmpireForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = $("rejoinCodeInput").value.trim().toUpperCase();
      const umpirePassword = $("rejoinPasswordInput").value;
      try {
        const resp = await fetch("/api/match/join-umpire", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, umpirePassword })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showToast(data.error || "Could not rejoin as Umpire.", false);
          return;
        }
        $("rejoinUmpireModal").classList.add("hidden");
        $("rejoinPasswordInput").value = "";
        preferredView = "umpire";
        applySessionSnapshot(data, false);
        connectEventStream();
        showToast(`Rejoined match ${data.matchCode} as Umpire!`, true);
      } catch (err) {
        showToast("Network error while rejoining match.", false);
      }
    });

    $("joinAudienceForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const viewerName = $("joinAudName").value.trim() || "Guest";
      const code = $("joinAudCode").value.trim().toUpperCase();
      const password = $("joinAudPassword").value;
      try {
        const resp = await fetch("/api/match/join-audience", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, password, viewerName })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showToast(data.error || "Could not join match.", false);
          return;
        }
        $("joinAudPassword").value = "";
        preferredView = "audience";
        applySessionSnapshot(data, false);
        connectEventStream();
        showToast(`Joined match ${data.matchCode} in read-only Audience Mode!`, true);
      } catch (err) {
        showToast("Network error while joining match.", false);
      }
    });

    // Leave to Home (keeps match alive on server!)
    const goHome = async () => {
      if (!session.hasActiveMatch) return;
      const msg = session.isUmpire
        ? "Return to Homepage? Your match stays live so you can rejoin using its Match Code & Umpire Password (or click End Match to close it)."
        : "Leave this match and return to the Homepage?";
      if (!(await showConfirm("Return to Homepage?", msg, "Go Home"))) return;
      stopActiveInputs();
      closeEventStream();
      await fetch("/api/match/leave", { method: "POST", credentials: "same-origin" }).catch(() => {});
      session = {
        hasActiveMatch: false,
        role: "none",
        isUmpire: false,
        matchCode: null,
        umpireName: null,
        viewerId: null,
        viewerName: null,
        hasMatchPassword: false,
        hasUmpirePassword: false,
        version: -1,
        audience: [],
        audienceCount: 0,
        onlineCount: 0
      };
      try { window.history.replaceState({}, "", window.location.pathname); } catch (e) {}
      applyViewUI();
    };
    $("leaveMatchBtn").addEventListener("click", goHome);
    $("brandHome").addEventListener("click", goHome);

    // Match Code copy pill
    $("copyCodePill").addEventListener("click", () => {
      if (session.matchCode) copyText(session.matchCode, `Copied Match Code: ${session.matchCode}`);
    });
    $("copyCodeBtn").addEventListener("click", () => {
      if (session.matchCode) copyText(session.matchCode, `Copied Match Code: ${session.matchCode}`);
    });
    $("copyGeneralLinkBtn").addEventListener("click", () => {
      copyText(matchInviteUrl(""), `Copied invite link for ${session.matchCode}!`);
    });

    // Audience modal
    $("openAudienceBtn").addEventListener("click", () => {
      renderAudienceList();
      $("audienceModal").classList.remove("hidden");
      setTimeout(() => $("audNameInput").focus(), 40);
    });
    $("closeAudienceBtn").addEventListener("click", () => $("audienceModal").classList.add("hidden"));
    $("audienceModal").addEventListener("click", (e) => {
      if (e.target === $("audienceModal")) $("audienceModal").classList.add("hidden");
    });

    $("addAudienceForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("audNameInput").value.trim();
      const contact = $("audContactInput").value.trim();
      if (!name) return;
      const resp = await fetch("/api/audience/add", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, contact })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        showToast(data.error || "Could not add audience member.", false);
        return;
      }
      $("audNameInput").value = "";
      $("audContactInput").value = "";
      applySessionSnapshot(data, false);
      showToast(`Added ${name}! Click "Copy Link" to share.`, true);
    });

    $("audienceListContainer").addEventListener("click", async (e) => {
      const copyBtn = e.target.closest("[data-copy-viewer]");
      if (copyBtn) {
        const id = copyBtn.dataset.copyViewer;
        const member = session.audience.find((a) => a.id === id);
        copyText(matchInviteUrl(id), `Copied personal invite link for ${member ? member.name : "viewer"}!`);
        return;
      }
      const removeBtn = e.target.closest("[data-remove-viewer]");
      if (removeBtn) {
        const id = removeBtn.dataset.removeViewer;
        const resp = await fetch("/api/audience/remove", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showToast(data.error || "Could not remove audience member.", false);
          return;
        }
        applySessionSnapshot(data, false);
        showToast("Audience member removed.", true);
      }
    });

    // Scoreboard commands
    $("cmdForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("cmdInput");
      if (!input.value.trim()) return;
      executeCommand(input.value, "TEXT");
      input.value = "";
    });
    document.querySelectorAll(".qbtn").forEach((btn) => {
      btn.addEventListener("click", () => executeCommand(btn.dataset.cmd, "QUICK"));
    });
    $("startSecondInningsBtn").addEventListener("click", () => executeCommand("next innings", "CTRL"));
    $("simulateBtn").addEventListener("click", runAutoDemo);
    $("resetMatchBtn").addEventListener("click", async () => {
      if (!canEdit()) return;
      const confirmed = await showConfirm(
        "Reset Match?",
        `This clears all runs, wickets, overs, and commentary for match ${session.matchCode || ""}. Audience members will stay connected.`,
        "Reset to 0 / 0",
        true
      );
      if (!confirmed) return;
      stopActiveInputs();
      engine.resetMatch();
      $("micTranscript").textContent = DEFAULT_MIC_HINT;
      showToast("Match reset to 0 / 0.", true);
      renderScoreboard();
      pushStateToServer();
    });
    $("endMatchBtn").addEventListener("click", async () => {
      if (!session.isUmpire) return;
      if (!(await showConfirm("End Match?", `End match ${session.matchCode}? This closes the scoreboard for all audience viewers.`, "End Match", true))) return;
      stopActiveInputs();
      closeEventStream();
      const resp = await fetch("/api/match/end", { method: "POST", credentials: "same-origin" });
      if (resp.ok) {
        applySessionSnapshot({ matchEnded: true }, false);
        try { window.history.replaceState({}, "", window.location.pathname); } catch (e) {}
      }
    });

    $("soundToggle").addEventListener("change", (e) => { engine.soundEnabled = e.target.checked; });
    $("ttsToggle").addEventListener("change", (e) => {
      engine.voiceFeedback = e.target.checked;
      if (e.target.checked) engine.speak("Voice readout enabled.");
    });

    // Match Records tabs
    document.querySelectorAll(".rec-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.rectab;
        document.querySelectorAll(".rec-tab").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".rec-panel").forEach((p) => p.classList.toggle("active", p.id === `rec-${target}`));
      });
    });

    // Click-to-rename dismissed batters in Out Batters table (Umpire only)
    $("outBattersContainer").addEventListener("click", (e) => {
      if (!canEdit()) return;
      const target = e.target.closest("[data-edit-batter]");
      if (!target) return;
      const idx = parseInt(target.dataset.editBatter, 10);
      const curr = engine.state.batters[idx];
      const next = prompt("Enter batter name:", curr.name);
      if (next && next.trim()) {
        const clean = next.trim();
        curr.name = clean;
        if (Array.isArray(engine.state.fallOfWickets)) {
          engine.state.fallOfWickets.forEach((w) => {
            if (w.batterIdx === idx) w.batter = clean;
          });
        }
        engine.saveState();
        renderScoreboard();
        pushStateToServer();
      }
    });

    // Manual & Auto Batter / Bowler picker modals (Umpire only)
    $("changeBatterBtn").addEventListener("click", () => openSelectBatterModal("Select or change current batter on strike"));
    $("changeBowlerBtn").addEventListener("click", () => openSelectBowlerModal("Select or change the active bowler"));

    $("closeSelBatBtn").addEventListener("click", closeSelectBatterModal);
    $("skipSelBatBtn").addEventListener("click", closeSelectBatterModal);
    $("selectBatterModal").addEventListener("click", (e) => {
      if (e.target === $("selectBatterModal")) closeSelectBatterModal();
    });
    $("batterPickGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pick-batter]");
      if (!btn) return;
      executeCommand(`new batsman ${btn.dataset.pickBatter}`, "UMPIRE");
      closeSelectBatterModal();
    });
    $("customBatterForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("customBatterInput").value.trim();
      if (!name) return;
      executeCommand(`new batsman ${name}`, "UMPIRE");
      closeSelectBatterModal();
    });

    $("closeSelBowlBtn").addEventListener("click", closeSelectBowlerModal);
    $("skipSelBowlBtn").addEventListener("click", closeSelectBowlerModal);
    $("selectBowlerModal").addEventListener("click", (e) => {
      if (e.target === $("selectBowlerModal")) closeSelectBowlerModal();
    });
    $("bowlerPickGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pick-bowler]");
      if (!btn) return;
      executeCommand(`new bowler ${btn.dataset.pickBowler}`, "UMPIRE");
      closeSelectBowlerModal();
    });
    $("customBowlerForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("customBowlerInput").value.trim();
      if (!name) return;
      executeCommand(`new bowler ${name}`, "UMPIRE");
      closeSelectBowlerModal();
    });

    // Rename players (Umpire only)
    $("battersBody").addEventListener("click", (e) => {
      if (!canEdit()) return;
      const target = e.target.closest("[data-edit-batter]");
      if (!target) return;
      const idx = parseInt(target.dataset.editBatter, 10);
      const curr = engine.state.batters[idx];
      const next = prompt("Enter batter name:", curr.name);
      if (next && next.trim()) {
        curr.name = next.trim();
        engine.saveState();
        renderScoreboard();
        pushStateToServer();
      }
    });
    $("bowlersBody").addEventListener("click", (e) => {
      if (!canEdit()) return;
      const target = e.target.closest("[data-edit-bowler]");
      if (!target) return;
      const idx = parseInt(target.dataset.editBowler, 10);
      const curr = engine.state.bowlers[idx];
      const next = prompt("Enter bowler name:", curr.name);
      if (next && next.trim()) {
        curr.name = next.trim();
        engine.saveState();
        renderScoreboard();
        pushStateToServer();
      }
    });

    // Toss controls inside Create Match modal
    $("cfgTeamA").addEventListener("input", syncTossSelectors);
    $("cfgTeamB").addEventListener("input", syncTossSelectors);
    $("tossCallerSelect").addEventListener("change", updateTossSummary);
    $("tossWinnerSelect").addEventListener("change", updateTossSummary);
    $("flipCoinBtn").addEventListener("click", handleCoinFlip);
    document.querySelectorAll("[data-toss-call]").forEach((btn) => {
      btn.addEventListener("click", () => {
        tossState.call = btn.dataset.tossCall;
        document.querySelectorAll("[data-toss-call]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    document.querySelectorAll("[data-toss-dec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        tossState.decision = btn.dataset.tossDec;
        document.querySelectorAll("[data-toss-dec]").forEach((b) => b.classList.toggle("active", b === btn));
        updateTossSummary();
      });
    });

    // Create / Restart Match modal
    $("openSetupBtn").addEventListener("click", () => openCreateModal(true));
    $("closeSetupBtn").addEventListener("click", () => $("setupModal").classList.add("hidden"));
    $("cancelSetupBtn").addEventListener("click", () => $("setupModal").classList.add("hidden"));
    $("setupModal").addEventListener("click", (e) => {
      if (e.target === $("setupModal")) $("setupModal").classList.add("hidden");
    });
    $("genMatchPwBtn").addEventListener("click", () => {
      $("cfgMatchPassword").value = randomPassword();
    });

    $("setupForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const mode = $("setupModal").dataset.mode || "create";
      const umpireName = $("cfgUmpireName").value.trim() || "Umpire";
      localStorage.setItem("vbcs_umpire_name", umpireName);

      const rawTeamA = $("cfgTeamA").value.trim() || "Team A";
      const rawTeamB = $("cfgTeamB").value.trim() || "Team B";
      const rawSquadA = parseSquadList($("cfgSquadA").value);
      const rawSquadB = parseSquadList($("cfgSquadB").value);

      // Apply Toss Winner + Decision so the batting-first team automatically opens
      const winnerSide = $("tossWinnerSelect").value === "B" ? "B" : "A";
      const tossWinnerName = winnerSide === "B" ? rawTeamB : rawTeamA;
      const teamABatsFirst =
        (winnerSide === "A" && tossState.decision === "bat") ||
        (winnerSide === "B" && tossState.decision === "bowl");

      const battingTeamFirst = teamABatsFirst ? rawTeamA : rawTeamB;
      const bowlingTeamFirst = teamABatsFirst ? rawTeamB : rawTeamA;
      const battingSquadFirst = teamABatsFirst ? rawSquadA : rawSquadB;
      const bowlingSquadFirst = teamABatsFirst ? rawSquadB : rawSquadA;

      const striker = $("cfgStriker").value.trim() || battingSquadFirst[0] || "Batter 1";
      const nonStriker = $("cfgNonStriker").value.trim() || battingSquadFirst.find((p) => p.toLowerCase() !== striker.toLowerCase()) || battingSquadFirst[1] || "Batter 2";
      const bowler = $("cfgBowler").value.trim() || bowlingSquadFirst[0] || "Bowler 1";

      const tossRecord = {
        caller: $("tossCallerSelect").value === "B" ? rawTeamB : rawTeamA,
        call: tossState.call,
        result: tossState.flippedResult,
        winner: tossWinnerName,
        decision: tossState.decision,
        summary: `${tossWinnerName} won the toss and elected to ${tossState.decision === "bat" ? "bat" : "bowl"} first`
      };

      const newState = createDefaultState({
        teamA: battingTeamFirst,
        teamB: bowlingTeamFirst,
        squadA: battingSquadFirst,
        squadB: bowlingSquadFirst,
        toss: tossRecord,
        totalOvers: Math.max(1, Math.min(50, parseInt($("cfgOvers").value, 10) || 6)),
        maxWickets: Math.max(1, Math.min(10, parseInt($("cfgWickets").value, 10) || 10)),
        striker,
        nonStriker,
        bowler
      });

      const endpoint = mode === "restart" ? "/api/match/restart" : "/api/match/create";
      const payload = mode === "restart"
        ? { umpireName, state: newState }
        : {
            umpireName,
            matchPassword: $("cfgMatchPassword").value.trim(),
            umpirePassword: $("cfgUmpirePassword").value.trim(),
            state: newState
          };

      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showToast(data.error || "Could not start match.", false);
          return;
        }
        $("setupModal").classList.add("hidden");
        preferredView = "umpire";
        applySessionSnapshot(data, false);
        connectEventStream();
        showToast(
          mode === "restart"
            ? `Match ${data.matchCode} restarted!`
            : `Match created! Share Code: ${data.matchCode} (you are the sole Umpire).`,
          true
        );
      } catch (err) {
        showToast("Network error while creating match.", false);
      }
    });
  }

  // ==================== Boot ====================
  initTheme();
  // Pre-fill Match Code from invite URL (e.g. /?code=K7M9QX)
  const urlCode = (new URLSearchParams(window.location.search).get("code") || "").trim().toUpperCase();
  if (urlCode) {
    $("joinAudCode").value = urlCode;
    $("rejoinCodeInput").value = urlCode;
  }

  bindEvents();
  initSpeech();
  fetchSession();
})();

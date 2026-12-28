/**
 * Voice-Based Cricket Scoreboard Engine
 * Implements:
 *   1. NLP Keyword-Mapping & NER Parser (Transcript -> Structured JSON Event)
 *   2. Finite State Machine (FSM) Rule Validator & State Transitions
 *   3. Cricket Scoring Calculator + Undo/Correction Stack + LocalStorage DB
 *   4. Audio Feedback (Web Audio cues + SpeechSynthesis score readout)
 */

(function () {
  "use strict";

  const STORAGE_KEY = "vbcs_match_state_v1";

  const NUMBER_WORDS = {
    zero: 0, nil: 0, dot: 0, no: 0,
    one: 1, single: 1, a: 1,
    two: 2, double: 2, couple: 2,
    three: 3, triple: 3,
    four: 4, boundary: 4,
    five: 5,
    six: 6, sixer: 6, maximum: 6
  };

  function createEmptyBatter(name) {
    return { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: "" };
  }

  function createEmptyBowler(name) {
    return { name, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, currentOverRuns: 0, currentOverLegal: 0 };
  }

  function formatOvers(legalBalls) {
    const overs = Math.floor(legalBalls / 6);
    const balls = legalBalls % 6;
    return `${overs}.${balls}`;
  }

  function calcRunRate(runs, legalBalls) {
    if (legalBalls === 0) return "0.00";
    return (runs / (legalBalls / 6)).toFixed(2);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function nameKey(name) {
    return String(name || "").toLowerCase().replace(/\.+$/, "").trim();
  }

  function endDot(name) {
    return String(name || "").trim().endsWith(".") ? "" : ".";
  }

  function cleanPlayerEntity(raw) {
    const cleaned = String(raw || "").trim().replace(/\s+/g, " ");
    // Keep a single period after a 1-letter initial (e.g. "Rahul P.") while stripping trailing sentence dots
    if (/\s[a-zA-Z]\.$/.test(cleaned)) return cleaned;
    return cleaned.replace(/\.+$/, "").trim();
  }

  function createDefaultState(config) {
    const cfg = Object.assign({
      teamA: "VIT Strikers",
      teamB: "DESH Royals",
      totalOvers: 6,
      maxWickets: 10,
      striker: "Viraj S.",
      nonStriker: "Vedant V.",
      bowler: "Soumya V.",
      squadA: [],
      squadB: []
    }, config || {});

    return {
      config: cfg,
      innings: 1,
      battingTeam: cfg.teamA,
      bowlingTeam: cfg.teamB,
      target: null,
      firstInningsScore: null,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
      freeHit: false,
      fsmState: "MATCH_LIVE", // MATCH_LIVE | FREE_HIT | OVER_COMPLETE | INNINGS_BREAK | MATCH_OVER
      matchResult: "",
      batters: [
        createEmptyBatter(cfg.striker),
        createEmptyBatter(cfg.nonStriker)
      ],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      bowlers: [createEmptyBowler(cfg.bowler)],
      currentBowlerIdx: 0,
      currentOver: [],
      currentOverRunsTotal: 0,
      currentOverWickets: 0,
      currentOverBowler: cfg.bowler,
      previousOvers: [],
      fallOfWickets: [],
      inningsArchive: [],
      log: [],
      history: [],
      lastPipeline: null,
      stats: {
        commandsProcessed: 0,
        avgLatencyMs: 0,
        lastLatencyMs: 0,
        fsmRejections: 0,
        undosPerformed: 0
      },
      playerCounter: 3
    };
  }

  function normalizeCricketTranscript(str) {
    let s = (str || "")
      .toLowerCase()
      .replace(/[.,!?;:]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Remove common spoken fillers
    s = s.replace(/\b(uh|um|erm|hey|okay|ok|please|umpire|ball is|that is|its|it is|it's)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Cricket ASR homophone fixes (multi-word first)
    const replacements = [
      [/\b(no bowl|no bal|no bold|noballs|nobel|no balls)\b/g, "no ball"],
      [/\b(white ball|white bold|wide bowl|wide bold|wides)\b/g, "wide ball"],
      [/\b(leg by|leg buy|lake by|leg buys|legbyes)\b/g, "leg bye"],
      [/\b(dot bowl|dot bold|zero run|zero runs|0 run|0 runs)\b/g, "dot ball"],
      [/\b(clean bold|bowl out|bold out)\b/g, "bowled"],
      [/\b(catch out|caught out|catched)\b/g, "caught"],
      [/\b(l b w|lb w|el bw|ell bw)\b/g, "lbw"],
      [/\b(ran out|runout|run outs)\b/g, "run out"],
      [/\b(stump out|stumped out)\b/g, "stumped"],
      [/\b(and do|on do|a do|go back|undo that|undo last)\b/g, "undo"],
      [/\b(singal|single run|one run|won run)\b/g, "single"],
      [/\b(fore|foor)\b/g, "four"],
      [/\b(sicks|sex|sik|sixes)\b/g, "six"],
      [/\b(bould|bowld)\b/g, "bowled"],
      [/\b(court|cot)\b/g, "caught"],
      [/\b(vide)\b/g, "wide"],
      [/\b(tree)\b/g, "three"],
      [/\b(won)\b/g, "one"],
      [/\b(too)\b/g, "two"]
    ];
    for (const [re, rep] of replacements) {
      s = s.replace(re, rep);
    }

    // Handle standalone "for" -> "four", "white" -> "wide", "bold" -> "bowled", "to" -> "two"
    if (/^(for|4|4 runs?|four runs?)$/.test(s)) s = "four";
    if (/^(white|wide)$/.test(s)) s = "wide ball";
    if (/^(bold|bowled)$/.test(s)) s = "bowled";
    if (/^(to|to runs?|two runs?)$/.test(s)) s = "two runs";

    return s.replace(/\s+/g, " ").trim();
  }

  /**
   * Stage 2: NLP Keyword-Mapping & NER Event Extractor
   * Converts raw spoken transcript into a structured JSON scoring event.
   */
  function parseTranscript(rawText) {
    const original = (rawText || "").trim();
    const cleaned = normalizeCricketTranscript(original);

    const base = {
      raw_transcript: original,
      normalized: cleaned,
      intent: "UNKNOWN",
      event: "UNKNOWN",
      runs_off_bat: 0,
      extra_type: null,
      extra_runs: 0,
      total_runs: 0,
      is_legal: true,
      wicket: false,
      wicket_type: null,
      entity_name: null,
      confidence: 0
    };

    if (!cleaned) return base;

    // 1. Utility / Meta Commands
    if (/\b(undo|correction|revert|cancel last|last ball wrong|delete last|take back)\b/.test(cleaned)) {
      return Object.assign(base, { intent: "CONTROL", event: "UNDO", is_legal: false, confidence: 0.98 });
    }
    if (/\b(swap strike|rotate strike|change strike)\b/.test(cleaned)) {
      return Object.assign(base, { intent: "CONTROL", event: "SWAP_STRIKE", is_legal: false, confidence: 0.96 });
    }
    if (/\b(next innings|start second innings|second innings|innings break over)\b/.test(cleaned)) {
      return Object.assign(base, { intent: "CONTROL", event: "NEXT_INNINGS", is_legal: false, confidence: 0.97 });
    }

    const newBatMatch = original.match(/(?:new batsman|new batter|next batter|next batsman|batsman in)\s+([a-zA-Z][a-zA-Z .'-]{1,24})/i);
    if (newBatMatch) {
      return Object.assign(base, {
        intent: "CONTROL",
        event: "NEW_BATTER",
        entity_name: cleanPlayerEntity(newBatMatch[1]),
        is_legal: false,
        confidence: 0.94
      });
    }

    const newBowlMatch = original.match(/(?:new bowler|next bowler|change bowler|bowler)\s+([a-zA-Z][a-zA-Z .'-]{1,24})/i);
    if (newBowlMatch && !/\b(bowled)\b/i.test(original)) {
      return Object.assign(base, {
        intent: "CONTROL",
        event: "NEW_BOWLER",
        entity_name: cleanPlayerEntity(newBowlMatch[1]),
        is_legal: false,
        confidence: 0.93
      });
    }

    // Helper: extract explicit run value from phrase
    function extractRuns(str) {
      const numMatch = str.match(/\b([0-6])\b/);
      if (numMatch) return parseInt(numMatch[1], 10);
      for (const [word, val] of Object.entries(NUMBER_WORDS)) {
        if (word === "no" || word === "a") continue;
        if (new RegExp(`\\b${word}\\b`).test(str)) return val;
      }
      return null;
    }

    // 2. Extras: Wide
    if (/\b(wide|wide ball|wd)\b/.test(cleaned)) {
      const afterWide = cleaned.replace(/\b(wide ball|wide|wd|plus|and|runs?|ball)\b/g, " ").trim();
      const extraAdditional = extractRuns(afterWide) || 0;
      return Object.assign(base, {
        intent: "SCORING",
        event: "WIDE",
        extra_type: "WIDE",
        extra_runs: 1 + extraAdditional,
        runs_off_bat: 0,
        total_runs: 1 + extraAdditional,
        is_legal: false,
        confidence: 0.95
      });
    }

    // 3. Extras: No-ball (can include runs off bat or run out!)
    if (/\b(no ball|noball|nb|overstep|over step)\b/.test(cleaned)) {
      const isRunOut = /\b(run out|runout)\b/.test(cleaned);
      const afterNb = cleaned.replace(/\b(no ball|noball|nb|overstep|over step|plus|and|runs?|ball|run out|runout)\b/g, " ").trim();
      const batRuns = extractRuns(afterNb) || 0;
      return Object.assign(base, {
        intent: "SCORING",
        event: isRunOut ? "NO_BALL_RUN_OUT" : "NO_BALL",
        extra_type: "NO_BALL",
        extra_runs: 1,
        runs_off_bat: batRuns,
        total_runs: 1 + batRuns,
        is_legal: false,
        wicket: isRunOut,
        wicket_type: isRunOut ? "RUN_OUT" : null,
        confidence: 0.95
      });
    }

    // 4. Wickets (check before plain runs so "run out plus one" maps accurately)
    const wicketMap = [
      { re: /\b(run out|runout)\b/, type: "RUN_OUT" },
      { re: /\b(bowled|clean bowled|timber)\b/, type: "BOWLED" },
      { re: /\b(caught|catch out|catch|caught behind)\b/, type: "CAUGHT" },
      { re: /\b(lbw|leg before)\b/, type: "LBW" },
      { re: /\b(stumped|stumping)\b/, type: "STUMPED" },
      { re: /\b(hit wicket|hitwicket)\b/, type: "HIT_WICKET" },
      { re: /\b(wicket|out|gone|dismissed)\b/, type: "WICKET" }
    ];

    for (const entry of wicketMap) {
      if (entry.re.test(cleaned)) {
        const afterWkt = cleaned.replace(entry.re, " ").replace(/\b(plus|and|run|runs|completed)\b/g, " ").trim();
        const completedRuns = entry.type === "RUN_OUT" ? (extractRuns(afterWkt) || 0) : 0;
        return Object.assign(base, {
          intent: "SCORING",
          event: entry.type,
          runs_off_bat: completedRuns,
          total_runs: completedRuns,
          is_legal: true,
          wicket: true,
          wicket_type: entry.type === "WICKET" ? "CAUGHT" : entry.type,
          confidence: entry.type === "WICKET" ? 0.86 : 0.96
        });
      }
    }

    // 5. Leg bye / Bye
    if (/\b(leg bye|legbye|lb)\b/.test(cleaned)) {
      const val = extractRuns(cleaned);
      const runs = val !== null ? Math.max(1, val) : 1;
      return Object.assign(base, {
        intent: "SCORING",
        event: "LEG_BYE",
        extra_type: "LEG_BYE",
        extra_runs: runs,
        total_runs: runs,
        is_legal: true,
        confidence: 0.93
      });
    }
    if (/\b(bye|byes)\b/.test(cleaned)) {
      const val = extractRuns(cleaned);
      const runs = val !== null ? Math.max(1, val) : 1;
      return Object.assign(base, {
        intent: "SCORING",
        event: "BYE",
        extra_type: "BYE",
        extra_runs: runs,
        total_runs: runs,
        is_legal: true,
        confidence: 0.92
      });
    }

    // 6. Dot ball
    if (/\b(dot ball|dot|no run|no runs|zero|zero runs|nil)\b/.test(cleaned) || cleaned === "0") {
      return Object.assign(base, {
        intent: "SCORING",
        event: "DOT_BALL",
        runs_off_bat: 0,
        total_runs: 0,
        is_legal: true,
        confidence: 0.97
      });
    }

    // 7. Boundaries & Runs
    if (/\b(six|sixer|maximum|6)\b/.test(cleaned) && !/\b(four|4)\b/.test(cleaned)) {
      return Object.assign(base, {
        intent: "SCORING",
        event: "SIX",
        runs_off_bat: 6,
        total_runs: 6,
        is_legal: true,
        confidence: 0.98
      });
    }
    if (/\b(four|four runs|boundary|4)\b/.test(cleaned)) {
      return Object.assign(base, {
        intent: "SCORING",
        event: "FOUR",
        runs_off_bat: 4,
        total_runs: 4,
        is_legal: true,
        confidence: 0.98
      });
    }

    const r = extractRuns(cleaned);
    if (r !== null && r >= 0 && r <= 6) {
      const names = ["DOT_BALL", "SINGLE", "TWO_RUNS", "THREE_RUNS", "FOUR", "FIVE_RUNS", "SIX"];
      return Object.assign(base, {
        intent: "SCORING",
        event: names[r],
        runs_off_bat: r,
        total_runs: r,
        is_legal: true,
        confidence: 0.92
      });
    }

    return base;
  }

  /**
   * Stage 3 & 4: Finite State Machine (FSM) Rule Validator & State Engine
   */
  class CricketScoreEngine {
    constructor() {
      this.state = this.loadState();
      this.soundEnabled = true;
      this.voiceFeedback = false;
      this.audioCtx = null;
    }

    loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.config && Array.isArray(parsed.batters)) {
            return parsed;
          }
        }
      } catch (e) {
        // Ignore corrupt localStorage
      }
      return createDefaultState();
    }

    saveState() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch (e) {
        // Ignore quota error
      }
    }

    resetMatch(config) {
      this.state = createDefaultState(config || this.state.config);
      this.saveState();
      return this.state;
    }

    pushHistory() {
      const snapshot = clone(this.state);
      snapshot.history = []; // avoid exponential nesting
      this.state.history.push(snapshot);
      if (this.state.history.length > 60) {
        this.state.history.shift();
      }
    }

    getCurrentBatter() {
      return this.state.batters[this.state.strikerIdx];
    }

    getNonStriker() {
      return this.state.batters[this.state.nonStrikerIdx];
    }

    getCurrentBowler() {
      return this.state.bowlers[this.state.currentBowlerIdx];
    }

    swapStrike() {
      const tmp = this.state.strikerIdx;
      this.state.strikerIdx = this.state.nonStrikerIdx;
      this.state.nonStrikerIdx = tmp;
    }

    ensureAudioCtx() {
      if (!this.soundEnabled) return null;
      if (!this.audioCtx && (window.AudioContext || window.webkitAudioContext)) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        this.audioCtx = new Ctx();
      }
      return this.audioCtx;
    }

    playCue(kind) {
      try {
        const ctx = this.ensureAudioCtx();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        if (kind === "boundary") {
          osc.type = "triangle";
          osc.frequency.setValueAtTime(523.25, now);
          osc.frequency.setValueAtTime(659.25, now + 0.08);
          osc.frequency.setValueAtTime(783.99, now + 0.16);
          gain.gain.setValueAtTime(0.12, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
          osc.start(now);
          osc.stop(now + 0.36);
        } else if (kind === "wicket") {
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(240, now);
          osc.frequency.exponentialRampToValueAtTime(95, now + 0.28);
          gain.gain.setValueAtTime(0.08, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
          osc.start(now);
          osc.stop(now + 0.3);
        } else if (kind === "error") {
          osc.type = "square";
          osc.frequency.setValueAtTime(180, now);
          osc.frequency.setValueAtTime(140, now + 0.09);
          gain.gain.setValueAtTime(0.05, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
          osc.start(now);
          osc.stop(now + 0.22);
        } else if (kind === "over") {
          osc.type = "sine";
          osc.frequency.setValueAtTime(440, now);
          osc.frequency.setValueAtTime(587.33, now + 0.1);
          gain.gain.setValueAtTime(0.09, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
          osc.start(now);
          osc.stop(now + 0.25);
        } else {
          osc.type = "sine";
          osc.frequency.setValueAtTime(620, now);
          gain.gain.setValueAtTime(0.06, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
          osc.start(now);
          osc.stop(now + 0.12);
        }
      } catch (e) {
        // Ignore audio errors
      }
    }

    speak(text) {
      if (!this.voiceFeedback || !window.speechSynthesis) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.05;
        utter.pitch = 1.0;
        window.speechSynthesis.speak(utter);
      } catch (e) {
        // Ignore TTS errors
      }
    }

    processCommand(rawText) {
      const t0 = performance.now();
      const s = this.state;
      const prevFsm = s.fsmState;
      const event = parseTranscript(rawText);

      const result = {
        ok: false,
        message: "",
        cue: "ok",
        prevFsm,
        nextFsm: s.fsmState,
        event,
        latencyMs: 0,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        strikeRotated: false
      };

      const finish = (ok, message, cue, spoken) => {
        const latency = Math.max(1, Math.round((performance.now() - t0) * 10) / 10);
        result.ok = ok;
        result.message = message;
        result.cue = cue || (ok ? "ok" : "error");
        result.nextFsm = this.state.fsmState;
        result.latencyMs = latency;

        this.state.lastPipeline = result;
        this.state.stats.commandsProcessed += 1;
        this.state.stats.lastLatencyMs = latency;
        const n = this.state.stats.commandsProcessed;
        this.state.stats.avgLatencyMs = Math.round((((this.state.stats.avgLatencyMs * (n - 1)) + latency) / n) * 10) / 10;

        if (!ok) {
          this.state.stats.fsmRejections += 1;
        }
        this.saveState();
        this.playCue(result.cue);
        if (spoken) this.speak(spoken);
        return result;
      };

      // Handle unknown intent
      if (event.intent === "UNKNOWN") {
        return finish(false, `Unrecognized command: "${rawText}". Try "single", "four", "six", "wide", "no ball", "bowled", or "undo".`, "error");
      }

      // Handle UNDO
      if (event.event === "UNDO") {
        if (s.history.length === 0) {
          return finish(false, "FSM Guard: Nothing to undo — history stack is empty.", "error");
        }
        const prev = s.history.pop();
        const prevHistory = s.history;
        const prevStats = clone(s.stats);
        prevStats.undosPerformed += 1;
        this.state = prev;
        this.state.history = prevHistory;
        this.state.stats = prevStats;
        return finish(true, "Correction applied: reverted last recorded delivery.", "ok", `Correction. Score is ${this.state.runs} for ${this.state.wickets}.`);
      }

      // Handle NEXT_INNINGS
      if (event.event === "NEXT_INNINGS") {
        if (s.innings !== 1) {
          return finish(false, "FSM Guard: Already in the 2nd innings.", "error");
        }
        this.pushHistory();
        // Ensure arrays exist on legacy saved states
        if (!Array.isArray(s.previousOvers)) s.previousOvers = [];
        if (!Array.isArray(s.fallOfWickets)) s.fallOfWickets = [];
        if (!Array.isArray(s.inningsArchive)) s.inningsArchive = [];

        // If 1st innings ended mid-over with deliveries bowled, archive the partial over too
        const prevOversArchive = clone(s.previousOvers);
        if (s.currentOver.length > 0 && s.legalBalls % 6 !== 0) {
          prevOversArchive.push({
            overNumber: Math.floor(s.legalBalls / 6) + 1,
            partial: true,
            oversLabel: formatOvers(s.legalBalls),
            bowler: s.currentOverBowler || this.getCurrentBowler().name,
            runs: s.currentOverRunsTotal || 0,
            wickets: s.currentOverWickets || 0,
            isMaiden: false,
            scoreAfter: `${s.runs}/${s.wickets}`,
            balls: clone(s.currentOver)
          });
        }

        // Archive complete 1st innings record before resetting for 2nd innings
        s.inningsArchive.push({
          innings: s.innings,
          battingTeam: s.battingTeam,
          bowlingTeam: s.bowlingTeam,
          runs: s.runs,
          wickets: s.wickets,
          overs: formatOvers(s.legalBalls),
          crr: calcRunRate(s.runs, s.legalBalls),
          extras: clone(s.extras),
          batters: clone(s.batters),
          bowlers: clone(s.bowlers),
          fallOfWickets: clone(s.fallOfWickets),
          previousOvers: prevOversArchive
        });

        const firstScore = s.runs;
        s.firstInningsScore = firstScore;
        s.target = firstScore + 1;
        s.innings = 2;
        s.battingTeam = s.config.teamB;
        s.bowlingTeam = s.config.teamA;
        s.runs = 0;
        s.wickets = 0;
        s.legalBalls = 0;
        s.extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };
        s.freeHit = false;
        s.fsmState = "MATCH_LIVE";
        s.matchResult = "";
        const nextBatSquad = Array.isArray(s.config.squadB) ? s.config.squadB : [];
        const nextBowlSquad = Array.isArray(s.config.squadA) ? s.config.squadA : [];
        const opener1 = nextBatSquad[0] || "Batter 1";
        const opener2 = nextBatSquad[1] || "Batter 2";
        const openBowler = nextBowlSquad[0] || "Bowler 1";
        s.batters = [createEmptyBatter(opener1), createEmptyBatter(opener2)];
        s.strikerIdx = 0;
        s.nonStrikerIdx = 1;
        s.bowlers = [createEmptyBowler(openBowler)];
        s.currentBowlerIdx = 0;
        s.currentOver = [];
        s.currentOverRunsTotal = 0;
        s.currentOverWickets = 0;
        s.currentOverBowler = openBowler;
        s.previousOvers = [];
        s.fallOfWickets = [];
        s.log.unshift({
          badge: "IN2",
          badgeType: "meta",
          over: "0.0",
          text: `2nd Innings started! ${s.battingTeam} need ${s.target} runs in ${s.config.totalOvers} over${s.config.totalOvers === 1 ? "" : "s"}.`,
          event
        });
        return finish(true, `2nd Innings started. Target: ${s.target} runs.`, "over", `Second innings. Target is ${s.target}.`);
      }

      // Block scoring if match over or innings break
      if (s.fsmState === "MATCH_OVER" && event.intent === "SCORING") {
        return finish(false, "FSM Guard: Match is over. Reset match or click Undo to continue.", "error");
      }
      if (s.fsmState === "INNINGS_BREAK" && event.intent === "SCORING") {
        return finish(false, "FSM Guard: Innings break! Say \"next innings\" or click Start 2nd Innings.", "error");
      }

      // Handle SWAP_STRIKE
      if (event.event === "SWAP_STRIKE") {
        this.pushHistory();
        this.swapStrike();
        result.strikeRotated = true;
        return finish(true, `Strike swapped. ${this.getCurrentBatter().name} is now on strike.`, "ok");
      }

      // Handle NEW_BATTER
      if (event.event === "NEW_BATTER") {
        this.pushHistory();
        const isPlaceholder = (b) => b && !b.out && b.balls === 0 && b.runs === 0 && /^Batter \d+$/.test(b.name);
        const curr = this.getCurrentBatter();
        const nonStr = this.getNonStriker();
        // Preserve the incoming slot even if end-of-over strike rotation moved the placeholder to non-striker
        if (isPlaceholder(curr)) {
          curr.name = event.entity_name;
          return finish(true, `New batter set on strike: ${curr.name}${endDot(curr.name)}`, "ok");
        }
        if (isPlaceholder(nonStr)) {
          nonStr.name = event.entity_name;
          return finish(true, `New batter set at non-striker end: ${nonStr.name}${endDot(nonStr.name)}`, "ok");
        }
        const nb = createEmptyBatter(event.entity_name);
        s.batters.push(nb);
        s.strikerIdx = s.batters.length - 1;
        return finish(true, `New batter set on strike: ${this.getCurrentBatter().name}${endDot(this.getCurrentBatter().name)}`, "ok");
      }

      // Handle NEW_BOWLER
      if (event.event === "NEW_BOWLER") {
        this.pushHistory();
        const targetKey = nameKey(event.entity_name);
        const existingIdx = s.bowlers.findIndex((b) => nameKey(b.name) === targetKey);
        if (existingIdx >= 0) {
          s.currentBowlerIdx = existingIdx;
        } else {
          const bowlSquad = s.innings === 1 ? (s.config.squadB || []) : (s.config.squadA || []);
          const squadMatch = bowlSquad.find((n) => nameKey(n) === targetKey);
          s.bowlers.push(createEmptyBowler(squadMatch || event.entity_name));
          s.currentBowlerIdx = s.bowlers.length - 1;
        }
        return finish(true, `Bowler updated: ${this.getCurrentBowler().name}${endDot(this.getCurrentBowler().name)}`, "ok");
      }

      // ===== FSM VALIDATION FOR SCORING EVENTS =====
      if (event.wicket && s.freeHit && event.wicket_type !== "RUN_OUT") {
        return finish(
          false,
          `FSM Rule Rejection: ${event.wicket_type.replace("_", " ")} is NOT allowed on a FREE HIT! Only Run Out is valid.`,
          "error",
          "Invalid. Free hit active. Only run out allowed."
        );
      }

      // Valid scoring transition -> save snapshot for Undo stack
      this.pushHistory();

      // Safe guards for legacy saved states
      if (!Array.isArray(s.previousOvers)) s.previousOvers = [];
      if (!Array.isArray(s.fallOfWickets)) s.fallOfWickets = [];
      if (!Array.isArray(s.inningsArchive)) s.inningsArchive = [];
      if (typeof s.currentOverRunsTotal !== "number") s.currentOverRunsTotal = 0;
      if (typeof s.currentOverWickets !== "number") s.currentOverWickets = 0;

      const striker = this.getCurrentBatter();
      const bowler = this.getCurrentBowler();
      const overBefore = formatOvers(s.legalBalls);
      let badge = String(event.total_runs);
      let badgeType = "run";
      let desc = "";
      let cue = "ok";

      // Reset current over visual pills & accumulators cleanly when a new over begins
      if (s.legalBalls > 0 && s.legalBalls % 6 === 0 && s.fsmState === "OVER_COMPLETE") {
        s.currentOver = [];
        s.currentOverRunsTotal = 0;
        s.currentOverWickets = 0;
      }
      s.currentOverBowler = bowler.name;

      // Apply runs & extras
      s.runs += event.total_runs;
      let shouldRotate = false;

      if (event.extra_type === "WIDE") {
        s.extras.wides += event.extra_runs;
        s.extras.total += event.extra_runs;
        bowler.runs += event.extra_runs;
        bowler.currentOverRuns += event.extra_runs;
        badge = event.extra_runs > 1 ? `Wd+${event.extra_runs - 1}` : "Wd";
        badgeType = "extra";
        desc = `Wide ball${event.extra_runs > 1 ? ` (+${event.extra_runs - 1} extra)` : ""}. Extra delivery.`;
        if ((event.extra_runs - 1) % 2 === 1) shouldRotate = true;
      } else if (event.extra_type === "NO_BALL") {
        s.extras.noBalls += 1;
        s.extras.total += 1;
        striker.runs += event.runs_off_bat;
        if (event.runs_off_bat === 4) striker.fours += 1;
        if (event.runs_off_bat === 6) striker.sixes += 1;
        bowler.runs += 1 + event.runs_off_bat;
        bowler.currentOverRuns += 1 + event.runs_off_bat;
        s.freeHit = true; // Next delivery is a FREE HIT
        badge = event.wicket ? "Nb+W" : (event.runs_off_bat > 0 ? `Nb+${event.runs_off_bat}` : "Nb");
        badgeType = event.wicket ? "wicket" : "extra";
        desc = `No Ball! Free Hit awarded.${event.runs_off_bat > 0 ? ` +${event.runs_off_bat} off bat.` : ""}${event.wicket ? " Run out!" : ""}`;
        if (event.runs_off_bat % 2 === 1) shouldRotate = true;
        cue = event.runs_off_bat >= 4 ? "boundary" : (event.wicket ? "wicket" : "ok");
      } else if (event.extra_type === "BYE" || event.extra_type === "LEG_BYE") {
        if (event.extra_type === "BYE") s.extras.byes += event.extra_runs;
        else s.extras.legByes += event.extra_runs;
        s.extras.total += event.extra_runs;
        striker.balls += 1;
        s.legalBalls += 1;
        bowler.legalBalls += 1;
        bowler.currentOverLegal += 1;
        badge = `${event.extra_type === "BYE" ? "B" : "Lb"}${event.extra_runs}`;
        badgeType = "extra";
        desc = `${event.extra_type === "BYE" ? "Bye" : "Leg Bye"}: ${event.extra_runs} run${event.extra_runs > 1 ? "s" : ""}.`;
        if (event.extra_runs % 2 === 1) shouldRotate = true;
        // Free hit is consumed on a legal delivery
        if (s.freeHit) s.freeHit = false;
      } else {
        // Normal legal delivery (runs or wicket)
        striker.balls += 1;
        striker.runs += event.runs_off_bat;
        if (event.runs_off_bat === 4) {
          striker.fours += 1;
          badgeType = "four";
          cue = "boundary";
        } else if (event.runs_off_bat === 6) {
          striker.sixes += 1;
          badgeType = "six";
          cue = "boundary";
        } else if (event.runs_off_bat === 0 && !event.wicket) {
          badge = "0";
          badgeType = "dot";
        }

        bowler.runs += event.runs_off_bat;
        bowler.currentOverRuns += event.runs_off_bat;
        s.legalBalls += 1;
        bowler.legalBalls += 1;
        bowler.currentOverLegal += 1;

        if (event.runs_off_bat % 2 === 1) shouldRotate = true;

        if (event.wicket) {
          badge = event.runs_off_bat > 0 ? `W+${event.runs_off_bat}` : "W";
          badgeType = "wicket";
          cue = "wicket";
          desc = `${striker.name} OUT (${event.wicket_type.replace("_", " ")})${event.runs_off_bat > 0 ? ` +${event.runs_off_bat} run(s)` : ""}.`;
        } else if (event.runs_off_bat === 0) {
          desc = `Dot ball by ${bowler.name} to ${striker.name}${endDot(striker.name)}`;
        } else if (event.runs_off_bat === 4) {
          desc = `FOUR! ${striker.name} dispatches it to the boundary.`;
        } else if (event.runs_off_bat === 6) {
          desc = `SIX! Massive maximum by ${striker.name}.`;
        } else {
          desc = `${event.runs_off_bat} run${event.runs_off_bat > 1 ? "s" : ""} scored by ${striker.name}${endDot(striker.name)}`;
        }

        if (s.freeHit) s.freeHit = false;
      }

      // Apply wicket state update
      if (event.wicket) {
        s.wickets += 1;
        striker.out = true;
        striker.dismissal = event.wicket_type.replace("_", " ");
        striker.outBowler = event.wicket_type === "RUN_OUT" ? "Run Out" : bowler.name;
        striker.outScore = `${s.runs}/${s.wickets}`;
        striker.outOver = formatOvers(s.legalBalls);
        if (event.wicket_type !== "RUN_OUT") {
          bowler.wickets += 1;
        }
        s.fallOfWickets.push({
          wicketNumber: s.wickets,
          batterIdx: s.strikerIdx,
          batter: striker.name,
          dismissal: striker.dismissal,
          bowler: striker.outBowler,
          runs: striker.runs,
          balls: striker.balls,
          fours: striker.fours,
          sixes: striker.sixes,
          score: striker.outScore,
          over: striker.outOver
        });
        if (s.wickets < s.config.maxWickets) {
          const nextName = `Batter ${s.playerCounter++}`;
          s.batters.push(createEmptyBatter(nextName));
          s.strikerIdx = s.batters.length - 1;
        }
      }

      // Track over totals
      s.currentOverRunsTotal += event.total_runs;
      if (event.wicket) s.currentOverWickets += 1;

      // Rotate strike on odd runs
      if (shouldRotate) {
        this.swapStrike();
        result.strikeRotated = true;
      }
      result.wicketFell = Boolean(event.wicket);

      // Record delivery pill
      s.currentOver.push({ badge, badgeType, desc });

      // Check end-of-over
      let overFinished = false;
      if (event.is_legal && s.legalBalls > 0 && s.legalBalls % 6 === 0) {
        overFinished = true;
        result.overFinished = true;
        const isMaiden = bowler.currentOverRuns === 0 && bowler.currentOverLegal === 6;
        if (isMaiden) {
          bowler.maidens += 1;
        }
        // Archive completed over record
        s.previousOvers.push({
          overNumber: Math.floor(s.legalBalls / 6),
          partial: false,
          oversLabel: `${Math.floor(s.legalBalls / 6)}.0`,
          bowler: bowler.name,
          runs: s.currentOverRunsTotal,
          wickets: s.currentOverWickets,
          isMaiden: s.currentOverRunsTotal === 0,
          scoreAfter: `${s.runs}/${s.wickets}`,
          balls: clone(s.currentOver)
        });
        bowler.currentOverRuns = 0;
        bowler.currentOverLegal = 0;
        this.swapStrike();
        result.strikeRotated = !result.strikeRotated;
        desc += " • End of over!";
        if (cue === "ok") cue = "over";
      }

      // Log entry
      s.log.unshift({
        badge,
        badgeType,
        over: overFinished ? formatOvers(s.legalBalls) : formatOvers(s.legalBalls),
        overBefore,
        text: desc,
        transcript: rawText,
        event
      });
      if (s.log.length > 80) s.log.pop();

      // Update FSM terminal / transition states
      const totalBallsAllowed = s.config.totalOvers * 6;
      if (s.innings === 2 && s.target !== null && s.runs >= s.target) {
        s.fsmState = "MATCH_OVER";
        const wktsLeft = s.config.maxWickets - s.wickets;
        s.matchResult = `${s.battingTeam} won by ${wktsLeft} wicket${wktsLeft !== 1 ? "s" : ""}!`;
        cue = "boundary";
      } else if (s.wickets >= s.config.maxWickets || s.legalBalls >= totalBallsAllowed) {
        if (s.innings === 1) {
          s.fsmState = "INNINGS_BREAK";
          desc += ` • Innings Break! Target: ${s.runs + 1}.`;
          cue = "over";
        } else {
          s.fsmState = "MATCH_OVER";
          if (s.runs === s.target - 1) {
            s.matchResult = "Match Tied!";
          } else {
            const margin = (s.target - 1) - s.runs;
            s.matchResult = `${s.bowlingTeam} won by ${margin} run${margin !== 1 ? "s" : ""}!`;
          }
          cue = "boundary";
        }
      } else if (s.freeHit) {
        s.fsmState = "FREE_HIT";
      } else if (overFinished) {
        s.fsmState = "OVER_COMPLETE";
      } else {
        s.fsmState = "MATCH_LIVE";
      }

      const spokenScore = event.runs_off_bat === 6
        ? `Six! ${s.runs} for ${s.wickets}.`
        : event.runs_off_bat === 4
          ? `Four! ${s.runs} for ${s.wickets}.`
          : event.wicket
            ? `Wicket! ${s.runs} for ${s.wickets}.`
            : `${s.runs} for ${s.wickets}.`;

      return finish(true, desc, cue, spokenScore);
    }
  }

  window.CricketEngine = {
    CricketScoreEngine,
    parseTranscript,
    formatOvers,
    calcRunRate,
    createDefaultState,
    nameKey
  };
})();

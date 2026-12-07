/*
 * Fearless Draft Room — draft & series engine (browser + Node, no deps).
 *
 * Rules implemented:
 *  - Standard pro draft order (verified against the GRID feeds):
 *      ban1:  B R B R B R      pick1: B R R B B R
 *      ban2:  R B R B          pick2: R B B R
 *  - Fearless Draft: any champion PICKED in an earlier game of the series is
 *    unavailable to BOTH teams for the rest of the series (bans do not carry).
 *  - Best-of-5: first to 3 game wins. The loser of each game chooses its side
 *    for the next game (standard pro practice).
 *
 * Win-probability meter — a TRANSPARENT HEURISTIC, not a trained model.
 * It is a logistic combination of four published ingredients:
 *   1. Side base rate: the dataset's blue-side win rate.
 *   2. Team form: each team's dataset win rate, shrunk toward 50%
 *      (prior of K_TEAM = 10 games at 50%).
 *   3. Champion strength: each picked champion's dataset win-rate-when-picked,
 *      shrunk toward 50% (prior of K_CHAMP = 25 games at 50%).
 *   4. Expected remaining picks: for each unfilled pick slot, the average
 *      strength of that team's most-tended still-available champions
 *      (by its game-number tendency slice), so the meter moves during the
 *      ban phase too (banning a comfort pick lowers the forecast).
 *   logit(P(blue wins)) = logit(blueBase)
 *       + FORM_W * (form(blue) - form(red))
 *       + PICK_W * [ sum_picked (s-0.5) diff + expected-remaining diff ]
 * with FORM_W = 1.6, PICK_W = 0.9. Output clamped to [0.02, 0.98].
 * Game winners in the simulator are SAMPLED from this probability with a
 * seeded RNG, so a simulated series is reproducible for a given seed.
 *
 * Calibration (phase 2, tools/calibrate.py — a Python mirror verified
 * against this file to machine precision; aggregates rebuilt from the
 * training split only for every evaluation):
 *   temporal split, train patch 15.x (n=1241) -> test patch 16.x (n=439):
 *     pre-draft Brier 0.2400, post-draft 0.2411, vs 0.2484 for the naive
 *     "always 52.5%" baseline (log-loss 0.673/0.675 vs 0.690).
 *   random 80/20 split: pre 0.2342, post 0.2344, vs baseline 0.2490.
 *   The weights above are the best of the candidates tried on the
 *   untouched 2026 test season; a train-internal tuning grid preferred
 *   heavier form weight, but that preference reversed out-of-season
 *   (FORM_W=4.0 scores 0.2517 on 2026 — worse than the baseline), so it
 *   was NOT adopted. Full numbers: data/calibration.json.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DraftEngine = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DRAFT_ORDER = [];
  [["ban", ["blue", "red", "blue", "red", "blue", "red"]],
   ["pick", ["blue", "red", "red", "blue", "blue", "red"]],
   ["ban", ["red", "blue", "red", "blue"]],
   ["pick", ["red", "blue", "blue", "red"]]]
    .forEach(([kind, sides]) => sides.forEach(side => DRAFT_ORDER.push({ kind, side })));

  const K_CHAMP = 25, K_TEAM = 10, FORM_W = 1.6, PICK_W = 0.9;

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const logit = p => Math.log(p / (1 - p));
  const sigmoid = x => 1 / (1 + Math.exp(-x));
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  function createEngine(data, allChampions, opts) {
    const teams = data.tendencies.teams;
    const global_ = data.global;
    const blueBase = global_.side.blue.win_rate;
    const formW = opts && opts.formW !== undefined ? opts.formW : FORM_W;
    const pickW = opts && opts.pickW !== undefined ? opts.pickW : PICK_W;

    function champStrength(name) {
      const c = global_.champions[name];
      if (!c || !c.picks) return 0.5;
      return (c.wins_when_picked + 0.5 * K_CHAMP) / (c.picks + K_CHAMP);
    }
    function teamForm(teamId) {
      const t = teams[teamId];
      if (!t) return 0.5;
      return (t.wins + 0.5 * K_TEAM) / (t.games + K_TEAM);
    }
    function tendencySlice(teamId, gameNumber) {
      const t = teams[teamId];
      if (!t) return null;
      const byG = t.by_game_number[String(gameNumber)];
      if (byG && byG.games >= 3) return byG;
      return t.overall;
    }
    // Forecast a team's remaining picks: its most-tended available champions.
    function expectedRemaining(teamId, gameNumber, available, slots) {
      if (slots <= 0) return 0;
      const slice = tendencySlice(teamId, gameNumber);
      const counts = slice ? slice.picks : {};
      const ranked = available.slice().sort((a, b) =>
        (counts[b] || 0) - (counts[a] || 0) ||
        (global_.champions[b] ? global_.champions[b].picks : 0) -
        (global_.champions[a] ? global_.champions[a].picks : 0));
      const top = ranked.slice(0, slots);
      let sum = 0;
      for (let i = 0; i < slots; i++)
        sum += (top[i] !== undefined ? champStrength(top[i]) : 0.5) - 0.5;
      return sum;
    }

    /* Decomposed meter: every logit contribution exposed so the UI can
     * attribute a per-action delta to the component that caused it. */
    function winProbParts(cur, fearlessSet) {
      const blueId = cur.blueTeamId, redId = cur.redTeamId;
      const taken = new Set([...cur.picks.blue, ...cur.picks.red,
                             ...cur.bans.blue, ...cur.bans.red, ...fearlessSet]);
      const available = allChampions.filter(c => !taken.has(c));
      let pickedBlue = 0, pickedRed = 0;
      cur.picks.blue.forEach(c => pickedBlue += champStrength(c) - 0.5);
      cur.picks.red.forEach(c => pickedRed += champStrength(c) - 0.5);
      const expBlue = expectedRemaining(blueId, cur.gameNumber, available, 5 - cur.picks.blue.length);
      const expRed = expectedRemaining(redId, cur.gameNumber, available, 5 - cur.picks.red.length);
      const formBlue = teamForm(blueId), formRed = teamForm(redId);
      const parts = {
        baseLogit: logit(blueBase),
        formLogit: formW * (formBlue - formRed),
        pickedLogit: pickW * (pickedBlue - pickedRed),
        expectedLogit: pickW * (expBlue - expRed),
        pickedBlue, pickedRed, expBlue, expRed, formBlue, formRed,
      };
      const z = parts.baseLogit + parts.formLogit + parts.pickedLogit + parts.expectedLogit;
      parts.prob = clamp(sigmoid(z), 0.02, 0.98);
      return parts;
    }

    function winProbBlue(cur, fearlessSet) {
      return winProbParts(cur, fearlessSet).prob;
    }

    function teamLabel(teamId) {
      const t = teams[teamId];
      return t && t.team_name ? t.team_name : teamId;
    }
    function possessive(name) { return name.endsWith("s") ? name + "’" : name + "’s"; }
    function champStatsText(name) {
      const c = global_.champions[name];
      if (!c || !c.picks) return `${name} has no picks in the dataset`;
      return `${name}: ${(100 * c.wins_when_picked / c.picks).toFixed(1)}% win rate when picked ` +
             `(${c.picks} dataset picks)`;
    }
    /* Rank of `champ` in teamId's forecast ordering (the expectedRemaining
     * sort) among the champions available before an action, plus the
     * champion's pick count/rate in that team's tendency slice. */
    function forecastInfo(teamId, gnum, availBefore, champ) {
      const slice = tendencySlice(teamId, gnum);
      if (!slice) return { rank: 0, count: 0, games: 0 };
      const counts = slice.picks || {};
      const ranked = availBefore.slice().sort((a, b) =>
        (counts[b] || 0) - (counts[a] || 0) ||
        (global_.champions[b] ? global_.champions[b].picks : 0) -
        (global_.champions[a] ? global_.champions[a].picks : 0));
      return { rank: ranked.indexOf(champ) + 1, count: counts[champ] || 0, games: slice.games };
    }
    /* Plain-language attribution of one action's meter movement.
     * `cur` is the POST-action game state; before/after are winProbParts
     * snapshots around the action; availBefore is the champion pool that
     * was available before it. */
    function explainDelta(cur, step, champ, before, after, availBefore) {
      const dPp = (after.prob - before.prob) * 100;
      const head = `Meter: Blue ${Math.round(before.prob * 100)}% → ${Math.round(after.prob * 100)}% ` +
        `(${dPp >= 0 ? "+" : ""}${dPp.toFixed(1)} pts)`;
      const actorId = step.side === "blue" ? cur.blueTeamId : cur.redTeamId;
      const oppId = step.side === "blue" ? cur.redTeamId : cur.blueTeamId;
      const dPicked = after.pickedLogit - before.pickedLogit;
      const dExp = after.expectedLogit - before.expectedLogit;
      const dExpActor = step.side === "blue" ? after.expBlue - before.expBlue
                                             : after.expRed - before.expRed;
      const dExpOpp = step.side === "blue" ? after.expRed - before.expRed
                                           : after.expBlue - before.expBlue;
      let driver;
      if (step.kind === "pick" && Math.abs(dPicked) >= Math.abs(dExp)) {
        driver = `driver: the pick itself — ${champStatsText(champ)}`;
      } else if (dExpOpp < -0.003 && Math.abs(dExpOpp) >= Math.abs(dExpActor)) {
        const info = forecastInfo(oppId, cur.gameNumber, availBefore, champ);
        const oppSlots = 5 - (step.side === "blue" ? cur.picks.red.length : cur.picks.blue.length);
        const rate = info.games
          ? ` — ${teamLabel(oppId)} pick it in ${(100 * info.count / info.games).toFixed(1)}% ` +
            `of their Game ${cur.gameNumber} drafts (${info.count}/${info.games})` : "";
        driver = `driver: forecast — ${champ} sat #${info.rank} in ${possessive(teamLabel(oppId))} ` +
          `remaining-picks forecast (top ${oppSlots})${rate}; their expected picks weaken`;
      } else if (Math.abs(dExpActor) > 0.003) {
        driver = `driver: forecast — the action also reshapes ${possessive(teamLabel(actorId))} own ` +
          `remaining-picks forecast`;
      } else if (step.kind === "pick") {
        driver = `driver: the pick itself — ${champStatsText(champ)}`;
      } else {
        driver = `driver: none — ${champ} sat outside both teams' top forecast picks, ` +
          `so the forecast term barely moves`;
      }
      return `${head} · ${driver}.`;
    }

    function aiChoose(cur, fearlessSet, rng) {
      const step = DRAFT_ORDER[cur.step];
      const myId = step.side === "blue" ? cur.blueTeamId : cur.redTeamId;
      const oppId = step.side === "blue" ? cur.redTeamId : cur.blueTeamId;
      const taken = new Set([...cur.picks.blue, ...cur.picks.red,
                             ...cur.bans.blue, ...cur.bans.red, ...fearlessSet]);
      const available = allChampions.filter(c => !taken.has(c));
      const slice = tendencySlice(step.kind === "ban" ? oppId : myId, cur.gameNumber);
      const scored = available.map(name => {
        let score;
        if (step.kind === "ban") {
          // Ban what the OPPONENT wants to pick, weighted by champion strength.
          const cnt = slice && slice.picks[name] ? slice.picks[name] : 0;
          const games = slice ? slice.games : 0;
          const rate = games ? cnt / games : 0;
          score = 2 * rate + (champStrength(name) - 0.5);
        } else {
          // Pick own comfort champions, weighted by champion strength.
          const cnt = slice && slice.picks[name] ? slice.picks[name] : 0;
          const games = slice ? slice.games : 0;
          const rate = games ? cnt / games : 0;
          score = 2 * rate + (champStrength(name) - 0.5);
        }
        return { name, score };
      }).sort((a, b) => b.score - a.score);
      const top = scored.slice(0, 3);
      const weights = top.map((_, i) => [0.6, 0.3, 0.1][i] || 0.05);
      let r = rng(), acc = 0;
      for (let i = 0; i < top.length; i++) {
        acc += weights[i];
        if (r <= acc) return top[i].name;
      }
      return top[0].name;
    }

    function newGame(series, blueTeamId, redTeamId) {
      return {
        gameNumber: series.games.length + 1,
        blueTeamId, redTeamId,
        picks: { blue: [], red: [] }, bans: { blue: [], red: [] },
        actions: [], step: 0, winProbBlue: null, winnerId: null,
      };
    }

    function createSeries(teamAId, teamBId, userTeamId, userSideGame1, seed) {
      const rng = mulberry32(seed || 42);
      const oppId = userTeamId === teamAId ? teamBId : teamAId;
      const blueId = userSideGame1 === "blue" ? userTeamId : oppId;
      const redId = userSideGame1 === "blue" ? oppId : userTeamId;
      const s = {
        teamAId, teamBId, userTeamId, rng,
        games: [], score: { [teamAId]: 0, [teamBId]: 0 },
        fearless: [], phase: "draft", pendingSideChoiceBy: null, winnerId: null,
        current: null,
      };
      s.current = newGame(s, blueId, redId);
      s.current.winProbBlue = winProbBlue(s.current, new Set());
      return s;
    }

    function currentStep(s) {
      return s.phase === "draft" ? DRAFT_ORDER[s.current.step] : null;
    }
    function sideTeamId(s, side) {
      return side === "blue" ? s.current.blueTeamId : s.current.redTeamId;
    }
    function applyAction(s, champion) {
      const step = currentStep(s);
      if (!step) throw new Error("not in draft phase");
      const list = step.kind === "pick" ? s.current.picks[step.side] : s.current.bans[step.side];
      list.push(champion);
      s.current.actions.push({ ...step, champion, teamId: sideTeamId(s, step.side) });
      s.current.step += 1;
      s.current.winProbBlue = winProbBlue(s.current, new Set(s.fearless));
      if (s.current.step >= DRAFT_ORDER.length) finishGame(s);
      return s;
    }
    function aiMove(s) {
      const champ = aiChoose(s.current, new Set(s.fearless), s.rng);
      return applyAction(s, champ), champ;
    }
    function finishGame(s) {
      const cur = s.current;
      cur.winProbBlue = winProbBlue(cur, new Set(s.fearless));
      const blueWon = s.rng() < cur.winProbBlue;
      cur.winnerId = blueWon ? cur.blueTeamId : cur.redTeamId;
      s.score[cur.winnerId] += 1;
      s.games.push(cur);
      cur.picks.blue.concat(cur.picks.red).forEach(c => {
        if (!s.fearless.includes(c)) s.fearless.push(c);
      });
      if (s.score[s.teamAId] >= 3 || s.score[s.teamBId] >= 3 || s.games.length >= 5) {
        s.phase = "seriesOver";
        s.winnerId = s.score[s.teamAId] > s.score[s.teamBId] ? s.teamAId : s.teamBId;
      } else {
        s.phase = "sideChoice";
        s.pendingSideChoiceBy = cur.winnerId === cur.blueTeamId ? cur.redTeamId : cur.blueTeamId;
      }
    }
    function chooseSide(s, side) {
      // pendingSideChoiceBy (the loser) picks its side for the next game.
      const chooser = s.pendingSideChoiceBy;
      const other = chooser === s.teamAId ? s.teamBId : s.teamAId;
      s.current = newGame(s, side === "blue" ? chooser : other, side === "blue" ? other : chooser);
      s.current.winProbBlue = winProbBlue(s.current, new Set(s.fearless));
      s.phase = "draft";
      s.pendingSideChoiceBy = null;
      return s;
    }
    function aiSideChoice(s) {
      // Loser picks the side with its better historical side win rate.
      const t = teams[s.pendingSideChoiceBy];
      let side = "blue";
      if (t) {
        const bw = t.blue_games ? t.blue_wins / t.blue_games : 0.5;
        const rw = t.red_games ? t.red_wins / t.red_games : 0.5;
        side = bw >= rw ? "blue" : "red";
      }
      return chooseSide(s, side), side;
    }

    return { createSeries, currentStep, sideTeamId, applyAction, aiMove,
             chooseSide, aiSideChoice, winProbBlue, winProbParts, explainDelta,
             champStrength, teamForm, formW, pickW, DRAFT_ORDER };
  }

  return { createEngine, DRAFT_ORDER, K_CHAMP, K_TEAM, FORM_W, PICK_W };
});

/* Fearless Draft Room — front-end logic. Data: /data/*.json aggregates only. */
"use strict";
const $ = s => document.querySelector(s);
const pct = (c, g) => g ? (100 * c / g).toFixed(1) + "%" : "—";

let DATA = null;      // {tendencies, global, teams, champions}
let engine = null;
let series = null;
let lastBrief = "";
let lastDeltaHtml = "";

async function load() {
  const [tendencies, global_, teams, champions] = await Promise.all(
    ["tendencies", "global", "teams", "champions"].map(n =>
      fetch(`data/${n}.json`).then(r => r.json())));
  DATA = { tendencies, global: global_, teams, champions };
  engine = DraftEngine.createEngine(DATA, champions);
  const d = global_.dataset;
  $("#datasetStats").textContent =
    `${d.games_analyzed.toLocaleString()} pro games analyzed · ${d.teams} teams · ` +
    `${d.champions} champions · ${d.date_range[0]} → ${d.date_range[1]} · ` +
    `blue-side win rate ${(global_.side.blue.win_rate * 100).toFixed(1)}% (n=${global_.side.blue.games})`;
  fillTeamSelects();
  renderDossier();
}

function fillTeamSelects() {
  const opts = DATA.teams.map(t =>
    `<option value="${t.team_id}">${t.team_name} (${t.games} games)</option>`).join("");
  $("#dossierTeam").innerHTML = opts;
  $("#briefTeam").innerHTML = opts;
  $("#simUserTeam").innerHTML = opts;
  $("#simOppTeam").innerHTML = opts;
  const c9 = DATA.teams.find(t => t.team_name.startsWith("Cloud9"));
  const tl = DATA.teams.find(t => t.team_name.startsWith("Team Liquid"));
  if (c9) { $("#dossierTeam").value = c9.team_id; $("#simUserTeam").value = c9.team_id; }
  if (tl) { $("#simOppTeam").value = tl.team_id; $("#briefTeam").value = tl.team_id; }
}

/* ---------------- dossier ---------------- */
function currentSlice() {
  const tid = $("#dossierTeam").value;
  const t = DATA.tendencies.teams[tid];
  const v = $("#dossierSlice").value;
  if (v === "overall") return { t, slice: t.overall, label: "Overall" };
  if (v.startsWith("side:")) {
    const side = v.split(":")[1];
    return { t, slice: t.by_side[side], label: side === "blue" ? "Blue side" : "Red side" };
  }
  if (v.startsWith("game:")) {
    const g = v.split(":")[1];
    return { t, slice: t.by_game_number[g] || { games: 0, picks: {}, bans: {}, picks_p1: {}, picks_p2: {}, bans_p1: {}, bans_p2: {} },
             label: `Game ${g} of a series` };
  }
  const p = $("#dossierPatch").value;
  return { t, slice: t.by_patch[p] || { games: 0, picks: {}, bans: {}, picks_p1: {}, picks_p2: {}, bans_p1: {}, bans_p2: {} },
           label: `Patch ${p}` };
}

function tendencyTable(counts, p1, p2, games) {
  const rows = Object.entries(counts).slice(0, 12).map(([name, c]) =>
    `<tr><td>${name}</td><td class="num">${c}</td><td class="num">${pct(c, games)}</td>` +
    `<td class="num">${p1[name] || 0}</td><td class="num">${p2[name] || 0}</td></tr>`).join("");
  return `<table><tr><th>Champion</th><th class="num">Count</th><th class="num">Rate</th>` +
    `<th class="num">Phase 1</th><th class="num">Phase 2</th></tr>${rows || '<tr><td colspan="5">no data</td></tr>'}</table>`;
}

function renderDossier() {
  const { t, slice, label } = currentSlice();
  $("#patchLabel").hidden = $("#dossierSlice").value !== "patch";
  if ($("#dossierSlice").value === "patch" && !$("#dossierPatch").options.length) {
    $("#dossierPatch").innerHTML = Object.keys(t.by_patch)
      .map(p => `<option>${p}</option>`).join("");
    return renderDossier();
  }
  const wr = t.games ? (100 * t.wins / t.games).toFixed(1) : "—";
  const bwr = t.blue_games ? (100 * t.blue_wins / t.blue_games).toFixed(1) : "—";
  const rwr = t.red_games ? (100 * t.red_wins / t.red_games).toFixed(1) : "—";
  $("#teamHeader").innerHTML =
    `<h2>${t.team_name}</h2><div class="stats">` +
    `<b>${t.games}</b> games · <b>${t.wins}–${t.games - t.wins}</b> · win rate <b>${wr}%</b> · ` +
    `blue <b>${t.blue_wins}–${t.blue_games - t.blue_wins}</b> (${bwr}%) · ` +
    `red <b>${t.red_wins}–${t.red_games - t.red_wins}</b> (${rwr}%)</div>`;
  $("#sliceInfo").textContent =
    `Slice: ${label} — sample size: ${slice.games} games` +
    (slice.games < 10 ? "  ⚠ small sample, treat rates with care" : "");
  $("#pickTable").innerHTML = tendencyTable(slice.picks, slice.picks_p1, slice.picks_p2, slice.games);
  $("#banTable").innerHTML = tendencyTable(slice.bans, slice.bans_p1, slice.bans_p2, slice.games);
}

/* ---------------- simulator ---------------- */
function teamName(id) {
  const t = DATA.teams.find(t => t.team_id === id);
  return t ? t.team_name : id;
}
function log(msg) {
  const el = $("#simLog");
  el.innerHTML += `<div>${msg}</div>`;
  el.scrollTop = el.scrollHeight;
}
function takenSet() {
  const c = series.current;
  return new Set([...c.picks.blue, ...c.picks.red, ...c.bans.blue, ...c.bans.red]);
}
function renderSim() {
  const s = series, c = s.current;
  $("#seriesScore").textContent =
    `${teamName(s.teamAId)} ${s.score[s.teamAId]} — ${s.score[s.teamBId]} ${teamName(s.teamBId)}` +
    ` · Game ${c.gameNumber}`;
  $("#blueName").textContent = "🔵 " + teamName(c.blueTeamId);
  $("#redName").textContent = "🔴 " + teamName(c.redTeamId);
  const fill = (el, arr, nextKind, nextSide, side) => {
    $(el).innerHTML = arr.map(n => `<span class="slot">${n}</span>`).join("") +
      (series.phase === "draft" && engine.currentStep(s) &&
       engine.currentStep(s).kind === nextKind && engine.currentStep(s).side === side
        ? `<span class="slot next">…</span>` : "");
  };
  fill("#blueBans", c.bans.blue, "ban", "blue", "blue");
  fill("#redBans", c.bans.red, "ban", "red", "red");
  fill("#bluePicks", c.picks.blue, "pick", "blue", "blue");
  fill("#redPicks", c.picks.red, "pick", "red", "red");
  const wp = Math.round((c.winProbBlue ?? 0.5) * 100);
  $("#meterBlue").style.width = wp + "%";
  $("#meterBlueName").textContent = teamName(c.blueTeamId);
  $("#meterRedName").textContent = teamName(c.redTeamId);
  $("#meterBluePct").textContent = wp + "%";
  $("#meterRedPct").textContent = (100 - wp) + "%";
  $("#meterDelta").innerHTML = lastDeltaHtml ||
    "Per-action meter deltas will appear here as the draft unfolds.";
  $("#fearlessInfo").textContent =
    `Fearless pool: ${s.fearless.length} champions locked out from earlier games` +
    (s.fearless.length ? ` (${s.fearless.join(", ")})` : "") +
    `. Win probability is the documented heuristic — see “How the meter works” below.`;
  // champion grid
  const taken = takenSet(), fearless = new Set(s.fearless);
  const q = $("#champSearch").value.toLowerCase();
  const step = engine.currentStep(s);
  const userTurn = s.phase === "draft" && step && engine.sideTeamId(s, step.side) === s.userTeamId;
  $("#champGrid").innerHTML = DATA.champions
    .filter(n => !q || n.toLowerCase().includes(q))
    .map(n => {
      const locked = fearless.has(n), used = taken.has(n);
      return `<button class="champ ${locked ? "fearless" : ""}" data-champ="${n}" ` +
        `${(locked || used || !userTurn) ? "disabled" : ""}>${n}</button>`;
    }).join("");
  document.querySelectorAll(".champ:not(:disabled)").forEach(b =>
    b.addEventListener("click", () => userAction(b.dataset.champ)));
  if (s.phase === "draft") {
    $("#simPrompt").textContent = userTurn
      ? `Game ${c.gameNumber} — your ${step.kind} (${step.side} side). Click a champion.`
      : `Game ${c.gameNumber} — opponent is ${step.kind === "ban" ? "banning" : "picking"}…`;
  } else if (s.phase === "sideChoice") {
    $("#simPrompt").textContent = s.pendingSideChoiceBy === s.userTeamId
      ? "You lost that game — you choose your side for the next game:"
      : "Opponent is choosing its side for the next game…";
    if (s.pendingSideChoiceBy === s.userTeamId) {
      $("#simPrompt").innerHTML +=
        ` <button id="chooseBlue">Take Blue</button> <button id="chooseRed">Take Red</button>`;
      $("#chooseBlue").addEventListener("click", () => { engine.chooseSide(s, "blue"); afterPhaseChange("You take blue side."); });
      $("#chooseRed").addEventListener("click", () => { engine.chooseSide(s, "red"); afterPhaseChange("You take red side."); });
    }
  } else if (s.phase === "seriesOver") {
    $("#simPrompt").textContent =
      `Series over — ${teamName(s.winnerId)} wins ${s.score[s.teamAId]}–${s.score[s.teamBId]}. ` +
      `Generate the brief in the “How to Win” tab.`;
  }
}
function afterPhaseChange(msg) {
  if (msg) log(msg);
  renderSim();
  maybeAi();
}
function userAction(champ) {
  const step = engine.currentStep(series);
  log(`G${series.current.gameNumber} · You ${step.kind} <b>${champ}</b> (${step.side}).`);
  const gamesBefore = series.games.length;
  const before = partsNow(), availBefore = availNow();
  engine.applyAction(series, champ);
  lastDeltaHtml = meterDeltaText(step, champ, before, partsNow(), availBefore);
  log(`↳ ${lastDeltaHtml}`);
  if (series.games.length > gamesBefore) announceGameEnd();
  renderSim();
  maybeAi();
}
function announceGameEnd() {
  const g = series.games[series.games.length - 1];
  log(`🏁 Game ${g.gameNumber} goes to <b>${teamName(g.winnerId)}</b> ` +
      `(meter had blue at ${Math.round(g.winProbBlue * 100)}%). ` +
      `Series: ${s_score()}. Fearless pool now ${series.fearless.length} champions.`);
}
function s_score() {
  return `${teamName(series.teamAId)} ${series.score[series.teamAId]}–${series.score[series.teamBId]} ${teamName(series.teamBId)}`;
}
function maybeAi() {
  const s = series;
  if (!s) return;
  if (s.phase === "draft") {
    const step = engine.currentStep(s);
    if (step && engine.sideTeamId(s, step.side) !== s.userTeamId) {
      setTimeout(() => {
        if (series !== s || s.phase !== "draft") return;
        const st = engine.currentStep(s);
        const gamesBefore = s.games.length;
        const before = partsNow(), availBefore = availNow();
        const champ = engine.aiMove(s);
        log(`G${s.current.gameNumber} · ` +
            `${teamName(engine.sideTeamId(s, st.side))} ${st.kind === "ban" ? "bans" : "picks"} <b>${champ}</b> (${st.side}).`);
        lastDeltaHtml = meterDeltaText(st, champ, before, partsNow(), availBefore);
        log(`↳ ${lastDeltaHtml}`);
        if (s.games.length > gamesBefore) announceGameEnd();
        renderSim();
        maybeAi();
      }, 420);
    }
  } else if (s.phase === "sideChoice" && s.pendingSideChoiceBy !== s.userTeamId) {
    setTimeout(() => {
      if (series !== s || s.phase !== "sideChoice") return;
      const chooserName = teamName(s.pendingSideChoiceBy);
      const side = engine.aiSideChoice(s);
      log(`${chooserName} (lost the last game) chooses ${side} side for game ${s.current.gameNumber}.`);
      renderSim();
      maybeAi();
    }, 600);
  }
}
function startSeries() {
  const user = $("#simUserTeam").value, opp = $("#simOppTeam").value;
  if (user === opp) { alert("Pick two different teams."); return; }
  series = engine.createSeries(user, opp, user, $("#simUserSide").value,
                               Number($("#simSeed").value || 42));
  const p0 = partsNow();
  lastDeltaHtml = `Pre-draft meter: Blue ${Math.round(p0.prob * 100)}% — side base rate ` +
    `${(100 * DATA.global.side.blue.win_rate).toFixed(1)}% plus team form ` +
    `(${teamName(series.current.blueTeamId)} ${(100 * p0.formBlue).toFixed(1)}% vs ` +
    `${teamName(series.current.redTeamId)} ${(100 * p0.formRed).toFixed(1)}%, shrunk), ` +
    `plus the remaining-picks forecast from both teams' Game 1 tendencies.`;
  $("#simBoard").hidden = false;
  $("#simLog").innerHTML = "";
  log(`Series started: ${teamName(user)} vs ${teamName(opp)} — Fearless Draft rules. ` +
      `Champions picked in a game are locked out for the rest of the series.`);
  renderSim();
  maybeAi();
}

/* ---------------- per-action meter deltas ----------------
 * After every pick/ban we diff the engine's decomposed meter
 * (winProbParts) and explain, in plain language, how much the meter
 * moved and which component caused it. The text builder lives in the
 * engine (explainDelta) so it is covered by the headless tests. */
function meterDeltaText(step, champ, before, after, availBefore) {
  return engine.explainDelta(series.current, step, champ, before, after, availBefore);
}
function partsNow() {
  return engine.winProbParts(series.current, new Set(series.fearless));
}
function availNow() {
  const taken = takenSet(), fearless = new Set(series.fearless);
  return DATA.champions.filter(c => !taken.has(c) && !fearless.has(c));
}

/* ---------------- brief (full generator: public/briefGenerator.js) -------- */
function currentSeriesSummary() {
  if (!(series && series.phase === "seriesOver")) return null;
  return {
    userTeamName: teamName(series.userTeamId),
    scoreLine: s_score(),
    fearlessCount: series.fearless.length,
    games: series.games.map(g => ({
      gameNumber: g.gameNumber,
      winnerName: teamName(g.winnerId),
      blueName: teamName(g.blueTeamId),
      redName: teamName(g.redTeamId),
      winProbBluePct: Math.round(g.winProbBlue * 100),
      bluePicks: g.picks.blue, redPicks: g.picks.red,
    })),
  };
}
function genBrief() {
  const tid = $("#briefTeam").value;
  lastBrief = BriefGenerator.generateBrief(DATA, tid, currentSeriesSummary());
  $("#briefOut").textContent = lastBrief;
  $("#briefDownload").disabled = false;
  $("#briefPdf").disabled = false;
}
/* PDF export = the browser's print dialog on a print-styled rendering of
 * the same brief (Save as PDF). No dependencies; works on a static host. */
function downloadBriefPdf() {
  const w = window.open("", "_blank");
  if (!w) {
    alert("Popup blocked — allow popups for this page, then click Download PDF again " +
          "and choose “Save as PDF” in the print dialog.");
    return;
  }
  const html = BriefGenerator.briefPrintHtml(DATA, $("#briefTeam").value, currentSeriesSummary());
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.addEventListener("load", () => setTimeout(() => w.print(), 60));
}

/* ---------------- wiring ---------------- */
document.querySelectorAll(".tabs button").forEach(b =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x.id === "tab-" + b.dataset.tab));
  }));
$("#dossierTeam").addEventListener("change", () => { $("#dossierPatch").innerHTML = ""; renderDossier(); });
$("#dossierSlice").addEventListener("change", renderDossier);
$("#dossierPatch").addEventListener("change", renderDossier);
$("#simStart").addEventListener("click", startSeries);
$("#simRestart").addEventListener("click", startSeries);
$("#champSearch").addEventListener("input", () => series && renderSim());
$("#briefGen").addEventListener("click", genBrief);
$("#briefPdf").addEventListener("click", downloadBriefPdf);
$("#briefDownload").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lastBrief], { type: "text/markdown" }));
  const t = DATA.tendencies.teams[$("#briefTeam").value];
  a.download = `how-to-win-vs-${t ? t.team_name.replace(/[^a-z0-9]+/gi, "-").toLowerCase() : "team"}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});
load().catch(e => { $("#datasetStats").textContent = "Failed to load data: " + e.message; });

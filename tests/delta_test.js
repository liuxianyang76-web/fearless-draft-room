/*
 * Headless test of the per-action meter-delta explanations (phase 2).
 * Plays an AI-vs-AI Bo5, generating the explanation for every action the
 * same way public/app.js does, and asserts the text is consistent with
 * the decomposed meter (winProbParts).
 * Usage: node tests/delta_test.js
 */
const fs = require("fs");
const path = require("path");
const { createEngine } = require("../public/draftEngine.js");

const dataDir = path.join(__dirname, "..", "data");
const tendencies = JSON.parse(fs.readFileSync(path.join(dataDir, "tendencies.json"), "utf8"));
const global_ = JSON.parse(fs.readFileSync(path.join(dataDir, "global.json"), "utf8"));
const champions = JSON.parse(fs.readFileSync(path.join(dataDir, "champions.json"), "utf8"));
const teamsIdx = JSON.parse(fs.readFileSync(path.join(dataDir, "teams.json"), "utf8"));

const A = teamsIdx.find(t => t.team_name === "T1");
const B = teamsIdx.find(t => t.team_name.startsWith("Gen.G"));
const engine = createEngine({ tendencies, global: global_ }, champions);
const s = engine.createSeries(A.team_id, B.team_id, A.team_id, "blue", 42);

let failures = 0;
const check = (cond, msg) => { console.log((cond ? "  ok  " : "FAIL  ") + msg); if (!cond) failures++; };

let nActions = 0, nForecastBans = 0, nPickValue = 0, nDenialPicks = 0;
const samples = [];
while (s.phase !== "seriesOver") {
  if (s.phase === "sideChoice") { engine.aiSideChoice(s); continue; }
  while (s.phase === "draft") {
    const step = engine.currentStep(s);
    const taken = new Set([...s.current.picks.blue, ...s.current.picks.red,
                           ...s.current.bans.blue, ...s.current.bans.red]);
    const fearless = new Set(s.fearless);
    const availBefore = champions.filter(c => !taken.has(c) && !fearless.has(c));
    const before = engine.winProbParts(s.current, fearless);
    const champ = engine.aiMove(s);
    const after = engine.winProbParts(s.current, new Set(s.fearless));
    const text = engine.explainDelta(s.current, step, champ, before, after, availBefore);
    nActions++;
    if (!text.startsWith("Meter: Blue ") || !text.includes("driver:")) {
      check(false, `malformed delta text: ${text}`);
    }
    const m = text.match(/\(([+-][\d.]+) pts\)/);
    const stated = m ? parseFloat(m[1]) : NaN;
    const actual = (after.prob - before.prob) * 100;
    if (Math.abs(stated - actual) > 0.15) {
      check(false, `stated delta ${stated} != actual ${actual.toFixed(2)} (${text})`);
    }
    if (step.kind === "ban" && text.includes("driver: forecast")) nForecastBans++;
    if (step.kind === "pick" && text.includes("driver: the pick itself")) nPickValue++;
    if (step.kind === "pick" && text.includes("driver: forecast")) nDenialPicks++;
    if (samples.length < 3 || (step.kind === "ban" && text.includes("driver: forecast") && samples.length < 6)) {
      samples.push(`G${s.games.length + 1} ${step.side} ${step.kind} ${champ}: ${text}`);
    }
    if (s.current.step === 0 || s.phase !== "draft") {
      const g = s.games[s.games.length - 1];
      if (g && Math.abs(after.prob - g.winProbBlue) > 1e-12) {
        check(false, `final parts prob ${after.prob} != game winProbBlue ${g.winProbBlue}`);
      }
    }
  }
}
check(nActions >= 60, `series produced ${nActions} explained actions (>= 60)`);
check(nForecastBans > 0, `${nForecastBans} bans explained via the forecast term (> 0)`);
check(nPickValue > 0, `${nPickValue} picks explained via pick value (> 0)`);
console.log(`denial/forecast picks: ${nDenialPicks}`);
console.log("\nsample explanations:");
samples.forEach(t => console.log("  " + t));
console.log(failures ? `\n${failures} FAILURES` : "\nALL DELTA TESTS PASSED");
process.exit(failures ? 1 : 0);

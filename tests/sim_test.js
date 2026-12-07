/*
 * Headless end-to-end test of the Fearless Draft Room engine.
 * Runs a full AI-vs-AI Bo5 and asserts the Fearless invariants.
 * Usage: node tests/sim_test.js [teamAName] [teamBName] [seed]
 */
const fs = require("fs");
const path = require("path");
const { createEngine } = require("../public/draftEngine.js");

const dataDir = path.join(__dirname, "..", "data");
const tendencies = JSON.parse(fs.readFileSync(path.join(dataDir, "tendencies.json"), "utf8"));
const global_ = JSON.parse(fs.readFileSync(path.join(dataDir, "global.json"), "utf8"));
const champions = JSON.parse(fs.readFileSync(path.join(dataDir, "champions.json"), "utf8"));
const teamsIdx = JSON.parse(fs.readFileSync(path.join(dataDir, "teams.json"), "utf8"));

function findTeam(q) {
  const t = teamsIdx.find(t => t.team_name.toLowerCase().includes(q.toLowerCase()));
  if (!t) throw new Error("team not found: " + q);
  return t;
}

const [qa, qb, seedArg] = process.argv.slice(2);
const A = findTeam(qa || "T1");
const B = findTeam(qb || "Team Liquid");
const engine = createEngine({ tendencies, global: global_ }, champions);
const s = engine.createSeries(A.team_id, B.team_id, A.team_id, "blue", Number(seedArg || 42));

let failures = 0;
const check = (cond, msg) => { console.log((cond ? "  ok  " : "FAIL  ") + msg); if (!cond) failures++; };

check(engine.DRAFT_ORDER.length === 20, "draft order has 20 steps");
check(engine.DRAFT_ORDER[0].kind === "ban" && engine.DRAFT_ORDER[0].side === "blue",
      "first action is blue ban");

const pickedEarlier = new Set();
while (s.phase !== "seriesOver") {
  if (s.phase === "sideChoice") { engine.aiSideChoice(s); continue; }
  const before = s.games.length;
  while (s.phase === "draft") engine.aiMove(s);
  const g = s.games[s.games.length - 1];
  if (s.games.length === before) { check(false, "game did not finish"); break; }
  const allPicks = [...g.picks.blue, ...g.picks.red];
  check(allPicks.length === 10, `game ${g.gameNumber}: 10 picks`);
  check(g.bans.blue.length + g.bans.red.length === 10, `game ${g.gameNumber}: 10 bans`);
  check(new Set(allPicks).size === 10, `game ${g.gameNumber}: picks unique within game`);
  const fearlessViolations = allPicks.filter(c => pickedEarlier.has(c));
  check(fearlessViolations.length === 0,
        `game ${g.gameNumber}: no previously-picked champion re-picked` +
        (fearlessViolations.length ? " (violations: " + fearlessViolations.join(",") + ")" : ""));
  check(g.winProbBlue >= 0.02 && g.winProbBlue <= 0.98,
        `game ${g.gameNumber}: final win prob ${(g.winProbBlue * 100).toFixed(1)}% in range`);
  allPicks.forEach(c => pickedEarlier.add(c));
  console.log(`    G${g.gameNumber}: ${A.team_name} ${s.score[A.team_id]} - ${s.score[B.team_id]} ${B.team_name}` +
              ` | winner: ${g.winnerId === g.blueTeamId ? "blue" : "red"} team` +
              ` | pre-game-5th-pick win prob (blue): ${(g.winProbBlue * 100).toFixed(1)}%`);
}
check(s.games.length >= 3 && s.games.length <= 5, `series lasted ${s.games.length} games`);
check(s.score[s.winnerId] === 3, `series winner reached 3 wins`);
console.log(`Series winner: ${s.winnerId === A.team_id ? A.team_name : B.team_name} ` +
            `(${s.score[A.team_id]}-${s.score[B.team_id]}), fearless pool size: ${s.fearless.length}`);
console.log(failures ? `\n${failures} FAILURES` : "\nALL SIM TESTS PASSED");
process.exit(failures ? 1 : 0);

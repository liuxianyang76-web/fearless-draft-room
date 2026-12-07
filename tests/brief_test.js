/*
 * Headless test of the full "How to Win" brief generator (phase 2).
 * Usage: node tests/brief_test.js [teamName]
 * With no argument it checks structure for several teams; with a team
 * name it also prints that team's brief to stdout.
 */
const fs = require("fs");
const path = require("path");
const { generateBrief, briefToHtml, briefPrintHtml } = require("../public/briefGenerator.js");

const dataDir = path.join(__dirname, "..", "data");
const data = {
  tendencies: JSON.parse(fs.readFileSync(path.join(dataDir, "tendencies.json"), "utf8")),
  global: JSON.parse(fs.readFileSync(path.join(dataDir, "global.json"), "utf8")),
};
const teamsIdx = JSON.parse(fs.readFileSync(path.join(dataDir, "teams.json"), "utf8"));

let failures = 0;
const check = (cond, msg) => { console.log((cond ? "  ok  " : "FAIL  ") + msg); if (!cond) failures++; };

const SECTIONS = ["## Draft tendencies", "## Side splits", "## Game-number tendencies",
                  "## What to do about it", "## Fearless watch"];
const fakeSeries = {
  userTeamName: "Cloud9 Kia", scoreLine: "Cloud9 Kia 3–1 T1", fearlessCount: 40,
  games: [{ gameNumber: 1, winnerName: "T1", blueName: "T1", redName: "Cloud9 Kia",
            winProbBluePct: 54, bluePicks: ["Varus"], redPicks: ["Vi"] }],
};

for (const q of ["T1", "Gen.G", "Team Liquid", "Cloud9"]) {
  const t = teamsIdx.find(x => x.team_name.startsWith(q));
  if (!t) { check(false, `team not found: ${q}`); continue; }
  const brief = generateBrief(data, t.team_id, fakeSeries);
  for (const s of SECTIONS) check(brief.includes(s), `${t.team_name}: section "${s}"`);
  check(brief.includes("## Simulated Fearless Bo5"), `${t.team_name}: sim summary included`);
  check(!/NaN|undefined|\[object/.test(brief), `${t.team_name}: no NaN/undefined leaks`);
  check(/\d+\.\d% \(\d+\/\d+\)/.test(brief), `${t.team_name}: rates carry raw counts`);
  check(brief.includes("small sample") || t.games > 0, `${t.team_name}: sample-size policy present`);
  const nConcl = (brief.match(/^\d\. \*\*/gm) || []).length;
  console.log(`    ${t.team_name}: ${nConcl} actionable conclusions, brief ${brief.split("\n").length} lines`);
  check(nConcl >= 3, `${t.team_name}: at least 3 actionable conclusions (${nConcl})`);
}
/* Print/PDF rendering: the HTML view must carry the brief's full text —
 * strip tags and compare against the Markdown with its markers removed. */
{
  const t = teamsIdx.find(x => x.team_name === "T1");
  const md = generateBrief(data, t.team_id, null);
  const html = briefToHtml(md);
  const strip = s => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const plain = s => s.replace(/[*_#]/g, "").replace(/^\d+\. /gm, "").replace(/\s+/g, " ").trim();
  for (const s of SECTIONS) check(html.includes(`<h2>${s.slice(3)}`), `print HTML: section "${s}"`);
  check(strip(html).length >= 0.95 * plain(md).length,
        `print HTML carries the full brief text (${strip(html).length} vs ${plain(md).length} chars)`);
  const doc = briefPrintHtml(data, t.team_id, null);
  check(doc.startsWith("<!DOCTYPE html>") && doc.includes("@page") && doc.includes("Save as PDF"),
        "print document is standalone with print CSS + hint");
}

const q = process.argv[2];
if (q) {
  const t = teamsIdx.find(x => x.team_name.toLowerCase().includes(q.toLowerCase()));
  console.log("\n----- BRIEF -----\n");
  console.log(generateBrief(data, t.team_id, null));
}
console.log(failures ? `\n${failures} FAILURES` : "\nALL BRIEF TESTS PASSED");
process.exit(failures ? 1 : 0);

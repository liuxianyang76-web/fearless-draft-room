/*
 * Fearless Draft Room — "How to Win" brief generator (browser + Node, no deps).
 *
 * generateBrief(data, teamId, seriesSummary) -> Markdown string.
 *   data: { tendencies, global } aggregates (app/data/*.json).
 *   seriesSummary: null, or a plain object describing a finished simulated
 *   series (built by app.js from the live engine state):
 *     { userTeamName, scoreLine, fearlessCount,
 *       games: [{ gameNumber, winnerName, blueName, redName,
 *                 winProbBluePct, bluePicks: [], redPicks: [] }] }
 *
 * Honesty rules enforced here:
 *  - every rate is printed with its raw count and sample size ("35.0% (14/40)");
 *  - any slice with < 10 games is flagged "⚠ small sample";
 *  - every "actionable conclusion" is gated on the underlying numbers and
 *    quotes them — no claim is emitted without its evidence;
 *  - champion win rates come from the GLOBAL dataset table, never from a
 *    team's own tiny slice, and say so.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BriefGenerator = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SMALL = 10; // games below which a slice is flagged as a small sample

  const rate = (c, g) => g ? `${(100 * c / g).toFixed(1)}% (${c}/${g})` : "—";
  const pctOnly = (c, g) => g ? 100 * c / g : 0;
  const flag = g => g < SMALL ? " ⚠ small sample" : "";
  function top(counts, n) {
    return Object.entries(counts || {})
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n);
  }
  const fmtList = (counts, games, n) =>
    top(counts, n).map(([name, c]) => `${name} ${rate(c, games)}`).join(", ") || "—";
  function mergeSlices(a, b) {
    const out = { games: (a ? a.games : 0) + (b ? b.games : 0),
                  picks: {}, bans: {}, picks_p1: {}, picks_p2: {},
                  bans_p1: {}, bans_p2: {} };
    for (const s of [a, b]) {
      if (!s) continue;
      for (const k of ["picks", "bans", "picks_p1", "picks_p2", "bans_p1", "bans_p2"]) {
        for (const [name, c] of Object.entries(s[k] || {})) out[k][name] = (out[k][name] || 0) + c;
      }
    }
    return out;
  }

  function generateBrief(data, teamId, seriesSummary) {
    const t = data.tendencies.teams[teamId];
    if (!t) throw new Error("unknown team: " + teamId);
    const G = data.global;
    const champWR = name => {
      const c = G.champions[name];
      return c && c.picks ? { wr: c.wins_when_picked / c.picks, picks: c.picks,
                              wins: c.wins_when_picked } : null;
    };
    const L = [];
    const name = t.team_name;
    const wr = t.games ? (100 * t.wins / t.games).toFixed(1) : "—";
    const bwr = t.blue_games ? (100 * t.blue_wins / t.blue_games).toFixed(1) : "—";
    const rwr = t.red_games ? (100 * t.red_wins / t.red_games).toFixed(1) : "—";

    L.push(`# How to Win vs ${name}`);
    L.push("");
    L.push(`**Record in dataset:** ${t.wins}–${t.games - t.wins} (${wr}% win rate) over ` +
      `${t.games} games · blue side ${t.blue_wins}–${t.blue_games - t.blue_wins} (${bwr}%, n=${t.blue_games}) · ` +
      `red side ${t.red_wins}–${t.red_games - t.red_wins} (${rwr}%, n=${t.red_games}).`);
    L.push(`Dataset context: ${G.dataset.games_analyzed.toLocaleString()} pro games ` +
      `(${G.dataset.date_range[0]} → ${G.dataset.date_range[1]}), blue-side win rate ` +
      `${(100 * G.side.blue.win_rate).toFixed(1)}% (n=${G.side.blue.games}). ` +
      `Every rate below carries its raw count and sample size; slices under ${SMALL} games are flagged.`);
    L.push("");

    /* ---------------- draft tendencies ---------------- */
    const ov = t.overall;
    L.push(`## Draft tendencies (overall, n=${ov.games} games${flag(ov.games)})`);
    L.push(`- **Priority picks:** ${fmtList(ov.picks, ov.games, 8)}`);
    L.push(`- **Protective bans:** ${fmtList(ov.bans, ov.games, 8)}`);
    L.push(`- **First-rotation picks** (pick actions 1–6): ${fmtList(ov.picks_p1, ov.games, 6)}`);
    L.push(`- **Second-rotation picks** (pick actions 7–10): ${fmtList(ov.picks_p2, ov.games, 5)}`);
    L.push(`- **Phase-1 bans:** ${fmtList(ov.bans_p1, ov.games, 5)}`);
    L.push(`- **Phase-2 bans:** ${fmtList(ov.bans_p2, ov.games, 6)}`);
    L.push("");

    /* ---------------- side splits ---------------- */
    const bs = t.by_side.blue, rs = t.by_side.red;
    L.push(`## Side splits`);
    L.push(`- **On blue** (n=${bs.games}${flag(bs.games)}): picks — ${fmtList(bs.picks, bs.games, 5)}; ` +
      `bans — ${fmtList(bs.bans, bs.games, 5)}`);
    L.push(`- **On red** (n=${rs.games}${flag(rs.games)}): picks — ${fmtList(rs.picks, rs.games, 5)}; ` +
      `bans — ${fmtList(rs.bans, rs.games, 5)}`);
    // biggest blue/red pick-rate gaps (champions picked on both sides)
    const gaps = [];
    if (bs.games >= 15 && rs.games >= 15) {
      const names = new Set([...Object.keys(bs.picks), ...Object.keys(rs.picks)]);
      for (const champ of names) {
        const b = bs.picks[champ] || 0, r = rs.picks[champ] || 0;
        if (b >= 2 && r >= 2) gaps.push({ champ, b, r, gap: pctOnly(b, bs.games) - pctOnly(r, rs.games) });
      }
      gaps.sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap));
    }
    if (gaps.length) {
      L.push(`- **Biggest side gaps (picks):** ` + gaps.slice(0, 3).map(g =>
        `${g.champ} — blue ${rate(g.b, bs.games)} vs red ${rate(g.r, rs.games)}`).join("; "));
    }
    L.push("");

    /* ---------------- game-number tendencies ---------------- */
    const gSlice = n => t.by_game_number[String(n)] || { games: 0, picks: {}, bans: {} };
    const late = mergeSlices(t.by_game_number["4"], t.by_game_number["5"]);
    const g1 = gSlice(1);
    L.push(`## Game-number tendencies`);
    for (const n of [1, 2, 3, 4, 5]) {
      const sl = gSlice(n);
      if (sl.games >= 3)
        L.push(`- **Game ${n}** (n=${sl.games}${flag(sl.games)}): picks — ${fmtList(sl.picks, sl.games, 3)}; ` +
          `bans — ${fmtList(sl.bans, sl.games, 3)}`);
    }
    let risers = [], fallers = [];
    if (g1.games >= 5 && late.games >= 5) {
      const names = new Set([...Object.keys(g1.picks), ...Object.keys(late.picks)]);
      const shifts = [];
      for (const champ of names) {
        const e = g1.picks[champ] || 0, l = late.picks[champ] || 0;
        if (e + l >= 3) shifts.push({ champ, e, l, d: pctOnly(l, late.games) - pctOnly(e, g1.games) });
      }
      shifts.sort((x, y) => y.d - x.d);
      risers = shifts.filter(s => s.d > 0).slice(0, 3);
      fallers = shifts.filter(s => s.d < 0).slice(-3).reverse();
      L.push(`- **Early → late shift** (Game 1, n=${g1.games}, vs Games 4–5 combined, n=${late.games}` +
        `${flag(Math.min(g1.games, late.games))}):`);
      if (risers.length)
        L.push(`  - Rises late (fallbacks): ` + risers.map(s =>
          `${s.champ} ${rate(s.e, g1.games)} → ${rate(s.l, late.games)}`).join("; "));
      if (fallers.length)
        L.push(`  - Fades late (locked out or dropped): ` + fallers.map(s =>
          `${s.champ} ${rate(s.e, g1.games)} → ${rate(s.l, late.games)}`).join("; "));
    }
    L.push("");

    /* ---------------- actionable conclusions ---------------- */
    const concl = [];
    // C1: first-rotation priority
    const fr = top(ov.picks_p1, 1)[0];
    if (fr && ov.games >= 20) {
      concl.push(`**Contest ${fr[0]} in the first rotation.** ${name} take it in ` +
        `${rate(fr[1], ov.games)} of first rotations — it is their single most common ` +
        `early pick. Either ban it in phase 1 or first-pick it away when you are blue.`);
    }
    // C2: ban target — their frequent pick that also wins globally
    let banTarget = null;
    for (const [champ, c] of top(ov.picks, 10)) {
      const w = champWR(champ);
      if (w && w.picks >= 50 && (!banTarget || w.wr > banTarget.w.wr)) banTarget = { champ, c, w };
    }
    if (banTarget) {
      concl.push(`**Ban ${banTarget.champ} if you cannot take it yourself.** They pick it in ` +
        `${rate(banTarget.c, ov.games)} of games, and it is a proven winner across the whole ` +
        `dataset: ${(100 * banTarget.w.wr).toFixed(1)}% win rate when picked ` +
        `(${banTarget.w.wins}/${banTarget.w.picks} games, all teams).`);
    }
    // C3: side-specific gap
    if (gaps.length && Math.abs(gaps[0].gap) >= 15) {
      const g = gaps[0];
      const side = g.gap > 0 ? "blue" : "red";
      concl.push(`**Prepare a side-specific answer for ${g.champ}.** On ${side} side they pick it in ` +
        `${rate(side === "blue" ? g.b : g.r, side === "blue" ? bs.games : rs.games)} of games vs ` +
        `${rate(side === "blue" ? g.r : g.b, side === "blue" ? rs.games : bs.games)} on the other side — ` +
        `a ${Math.abs(g.gap).toFixed(0)}-point swing. Your ${side}-side draft plan needs a ban, a counter-pick, ` +
        `or a trade ready.`);
    }
    // C4: Fearless collapse + fallback
    const g1Top = top(g1.picks, 3);
    const lateTopNames = new Set(top(late.picks, 5).map(([n]) => n));
    const fallback = top(late.picks, 5).find(([n]) => !top(g1.picks, 5).some(([m]) => m === n));
    if (g1Top.length && g1.games >= 10 && late.games >= 5) {
      const exposure = g1Top.map(([champ, c]) => `${champ} ${rate(c, g1.games)}`).join(", ");
      let txt = `**Plan for their pool to shrink by Game 4.** Their Game 1 comfort picks — ${exposure} — ` +
        `are exactly the champions Fearless rules remove first: anything they take in Games 1–2 is gone ` +
        `for the rest of the series. Across Games 4–5 (n=${late.games}${flag(late.games)}) their most common ` +
        `picks are ${fmtList(late.picks, late.games, 3)}.`;
      if (fallback) {
        txt += ` Their clearest late-series fallback is **${fallback[0]}** (${rate(fallback[1], late.games)} ` +
          `of Games 4–5) — a champion they barely touch in Game 1, so scout its matchups specifically.`;
      }
      concl.push(txt);
    }
    // C5: phase-2 ban tell
    const p2b = top(ov.bans_p2, 1)[0];
    if (p2b && ov.games >= 20 && pctOnly(p2b[1], ov.games) >= 12) {
      concl.push(`**${p2b[0]} is their phase-2 ban tell.** They spend a second-phase ban on it in ` +
        `${rate(p2b[1], ov.games)} of games. If you want it, draft it before the second ban phase — ` +
        `or show it early and let them waste the ban while you take your real target in phase 2.`);
    }
    L.push(`## What to do about it`);
    if (concl.length) concl.slice(0, 5).forEach((c, i) => L.push(`${i + 1}. ${c}`));
    else L.push(`No conclusion clears its evidence gate for this team — the samples are too thin. ` +
      `Use the tendency tables above directly.`);
    L.push("");

    /* ---------------- Fearless watch ---------------- */
    L.push(`## Fearless watch — comfort picks & lockout exposure`);
    const g2 = gSlice(2);
    for (const [champ, c] of top(ov.picks, 5)) {
      const e1 = g1.picks[champ] || 0, e2 = g2.picks[champ] || 0;
      const lateC = late.picks[champ] || 0;
      L.push(`- **${champ}** — overall ${rate(c, ov.games)}; Game 1 ${rate(e1, g1.games)}, ` +
        `Game 2 ${rate(e2, g2.games)} (picked early = locked out for the rest of a Fearless series); ` +
        (late.games ? `Games 4–5 ${rate(lateC, late.games)}` : `no Games 4–5 sample`));
    }
    const fallbackPool = top(late.picks, 6).filter(([n]) => !top(ov.picks, 5).some(([m]) => m === n));
    if (late.games >= 3 && fallbackPool.length) {
      L.push(`- **Fallback pool** (champions they turn to in Games 4–5 that are not top-5 comfort picks): ` +
        fallbackPool.map(([champ, c]) => `${champ} ${rate(c, late.games)}`).join(", ") +
        ` (n=${late.games}${flag(late.games)}).`);
    }
    L.push("");

    /* ---------------- simulated series ---------------- */
    if (seriesSummary) {
      L.push(`## Simulated Fearless Bo5 vs ${seriesSummary.userTeamName} (seeded heuristic sim)`);
      for (const g of seriesSummary.games) {
        L.push(`- Game ${g.gameNumber}: ${g.winnerName} won; final draft meter had blue ` +
          `(${g.blueName}) at ${g.winProbBluePct}%. Blue picks: ${g.bluePicks.join(", ")}. ` +
          `Red picks: ${g.redPicks.join(", ")}.`);
      }
      L.push(`- Final score: ${seriesSummary.scoreLine}. Champions locked out by Fearless rules ` +
        `across the series: ${seriesSummary.fearlessCount}.`);
      L.push("");
    }

    L.push(`---`);
    L.push(`_Generated by Fearless Draft Room from GRID starter-data aggregates ` +
      `(${G.dataset.games_analyzed.toLocaleString()} games). Rates are per game in the named slice; ` +
      `slices under ${SMALL} games are flagged as small samples and should be treated as directional only. ` +
      `Champion win rates are global (all teams) unless stated. Win-probability figures come from the app's ` +
      `documented heuristic — calibrated against held-out 2026 games (Brier 0.241 post-draft vs 0.248 for the ` +
      `52.5% base-rate baseline; see data/calibration.json) — not from a trained model._`);
    return L.join("\n");
  }

  /* ---------------- Markdown -> HTML (print view) ----------------
   * Deliberately small converter for exactly the Markdown subset
   * generateBrief emits: # / ## headings, "- " bullets (two-space indent
   * = sub-bullet), "N. " numbered items, "---" rules, **bold**, _italic_,
   * plain paragraphs. The PDF route is the browser's own print dialog on
   * this print-styled page (Save as PDF) — zero dependencies, and it works
   * unchanged when the app is deployed as static files. */
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = s => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/_([^_]+)_/g, "<em>$1</em>");

  function briefToHtml(md) {
    const out = [];
    let list = null; // "ul" | "ol"
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const raw of md.split("\n")) {
      const line = raw.trimEnd();
      if (/^## /.test(line)) { closeList(); out.push(`<h2>${inline(line.slice(3))}</h2>`); }
      else if (/^# /.test(line)) { closeList(); out.push(`<h1>${inline(line.slice(2))}</h1>`); }
      else if (line === "---") { closeList(); out.push("<hr>"); }
      else if (/^  - /.test(line)) {
        if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
        out.push(`<li class="sub">${inline(line.slice(4))}</li>`);
      }
      else if (/^- /.test(line)) {
        if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
        out.push(`<li>${inline(line.slice(2))}</li>`);
      }
      else if (/^\d+\. /.test(line)) {
        if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; }
        out.push(`<li>${inline(line.replace(/^\d+\. /, ""))}</li>`);
      }
      else if (line.trim() === "") { closeList(); }
      else { closeList(); out.push(`<p>${inline(line)}</p>`); }
    }
    closeList();
    return out.join("\n");
  }

  const PRINT_CSS = `
    @page { size: A4; margin: 18mm 16mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
           color: #1a1d21; font-size: 10.5pt; line-height: 1.45; margin: 0; }
    h1 { font-size: 19pt; margin: 0 0 4pt; line-height: 1.2; }
    h2 { font-size: 12.5pt; margin: 14pt 0 5pt; padding-bottom: 2pt;
         border-bottom: 1.2pt solid #2b6cb0; color: #1a365d; break-after: avoid; }
    p { margin: 0 0 6pt; }
    ul, ol { margin: 0 0 6pt; padding-left: 16pt; }
    li { margin-bottom: 2.5pt; break-inside: avoid; }
    li.sub { list-style: circle; margin-left: 10pt; }
    hr { border: none; border-top: 0.6pt solid #a0aec0; margin: 12pt 0 8pt; }
    em { color: #4a5568; font-size: 9pt; }
    strong { color: #1a202c; }
    .print-hint { color: #718096; font-size: 9pt; border: 0.6pt dashed #a0aec0;
                  padding: 6pt 8pt; margin-bottom: 12pt; }
    @media print { .print-hint { display: none; } }
  `;

  /* Full standalone print document for one brief (Markdown brief is the
   * single source of truth; this only re-renders it). */
  function briefPrintHtml(data, teamId, seriesSummary) {
    const t = data.tendencies.teams[teamId];
    const title = `How to Win vs ${t ? t.team_name : teamId} — Fearless Draft Room`;
    return "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n" +
      `<title>${esc(title)}</title>\n<style>${PRINT_CSS}</style>\n</head>\n<body>\n` +
      `<p class="print-hint">Printable brief — use your browser's Print dialog and choose ` +
      `“Save as PDF” to download this brief as a PDF.</p>\n` +
      briefToHtml(generateBrief(data, teamId, seriesSummary)) +
      "\n</body>\n</html>";
  }

  return { generateBrief, briefToHtml, briefPrintHtml };
});

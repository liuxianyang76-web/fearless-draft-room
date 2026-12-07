# Fearless Draft Room

A draft-scouting and Fearless Draft simulation tool for League of Legends
coaching staffs, built for the Cloud9 × JetBrains "Sky's The Limit" Hackathon
2026 (Category 2 — Macro Scouting & Draft Management).

**Features**
- **Team Dossier** — pick/ban tendencies for 44 pro teams, sliced by side
  (blue/red), game number within a series (G1–G5), and patch, with first/second
  phase splits and the sample size behind every rate.
- **Fearless Draft Bo5 Simulator** — draft a full best-of-5 against an AI that
  drafts from your opponent's real tendency tables. Champions picked in earlier
  games are locked out (Fearless rules); the series loser picks its side for the
  next game. A transparent, documented win-probability heuristic (no black-box
  ML claims) updates live as the draft unfolds.
- **"How to Win" Brief** — a full narrative scouting brief: draft tendencies
  with sample sizes, up to five evidence-gated "what to do about it"
  conclusions (first-rotation contests, ban targets, side-specific answers,
  the Fearless pool collapse, phase-2 ban tells), a Fearless lockout watch
  with the opponent's late-series fallback pool, and — if run — the simulated
  series summary, downloadable as a Markdown file or as a PDF (via a
  print-styled view of the same brief — “Save as PDF” in the print dialog).
- **Calibrated meter, explained moves** — the win-probability heuristic was
  validated on held-out games (`tools/calibrate.py`): trained on patch 15.x
  aggregates only, it scores Brier 0.240 pre-draft / 0.241 post-draft on the
  unseen patch 16.x season, vs 0.248 for the naive 52.5% base-rate baseline
  (details in `data/calibration.json`). After every pick or ban, the
  simulator shows how much the meter moved and which component caused it
  (the pick's own value vs the remaining-picks forecast).

**Run it**

```bash
python3 server.py          # run from this directory (server.py, public/
                           # and data/ side by side), then open
                           # http://localhost:8765
```

No dependencies — Python 3 standard library only. The simulator engine
(`public/draftEngine.js`) also runs headlessly: `node tests/sim_test.js`,
plus `node tests/delta_test.js` (per-action meter explanations) and
`node tests/brief_test.js` (brief generator).

**Data**

All numbers come from the official GRID starter data published for this
hackathon (LCK · LEC · LCS · LTA North/South, 2025–2026): 1,680 games with
complete drafts, parsed from the per-series event feeds. Only statistical
aggregates live in `data/` — raw GRID event data is never distributed with
this app (it is licensed for hackathon use only). Rebuild the aggregates with
`tools/parse_drafts.py` + `tools/build_aggregates.py` (requires the starter
repo downloaded alongside this project); verify them with
`tools/verify_tendencies.py` (independent recount from `rosters.csv`).

**License**

MIT — see `LICENSE`. (Data aggregates describe GRID/Riot event data; the
underlying data remains © GRID / Riot Games.)

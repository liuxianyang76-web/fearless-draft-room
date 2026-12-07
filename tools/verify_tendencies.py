#!/usr/bin/env python3
"""
Independent verification of the tendency aggregates.

Uses a DIFFERENT source for picks than the pipeline: meta/rosters.csv lists
every player's champion per game, so a team's pick counts can be recounted
from rosters alone and compared with tendencies.json. Bans are spot-checked
against a manual read of series 2754338 game 1 (BRION vs DRX, 2025-01-15)
taken directly from the raw feed during development.

Usage: python3 tools/verify_tendencies.py ["T1"] ["Team Liquid"]
"""
import csv, json, os, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.normpath(os.path.join(HERE, "..", "..", "data-raw"))
APP_DATA = os.path.normpath(os.path.join(HERE, "..", "data"))


def main():
    team_queries = sys.argv[1:] or ["T1", "Team Liquid"]
    teams_idx = {t["team_name"]: t for t in json.load(open(os.path.join(APP_DATA, "teams.json")))}
    tendencies = json.load(open(os.path.join(APP_DATA, "tendencies.json")))["teams"]

    # Game set = exactly the aggregates' definition: finished + session_valid
    # (games.csv) AND an extracted draft that is complete (10 picks / 10 bans).
    # (One LYON vs Team Liquid game has only 8 ban events in the feed itself and
    # is excluded by completeness; the recount must use the same set. The pick
    # COUNTING below stays fully independent — it comes from rosters.csv.)
    included = {}
    with open(os.path.join(RAW, "meta", "games.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol" and row["finished"] == "True" and row["session_valid"] == "True":
                included[row["game_id"]] = row
    complete = set()
    with open(os.path.join(RAW, "drafts_extracted.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            g = json.loads(line)
            p = sum(1 for a in g["actions"] if a["kind"] == "pick")
            b = sum(1 for a in g["actions"] if a["kind"] == "ban")
            if p == 10 and b == 10 and g["game_id"] in included:
                complete.add(g["game_id"])
    included = {gid: r for gid, r in included.items() if gid in complete}

    # roster-based pick recount: team_id -> Counter(champion).
    # Rows with a blank character_name (25 exist — players listed without a
    # champion) are not picks and are skipped.
    roster_picks = defaultdict(Counter)
    roster_games = defaultdict(set)
    with open(os.path.join(RAW, "meta", "rosters.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] != "lol" or row["game_id"] not in included:
                continue
            if row["participation_status"] != "active" or not row["character_name"]:
                continue
            roster_picks[row["team_id"]][row["character_name"]] += 1
            roster_games[row["team_id"]].add(row["game_id"])

    ok = True
    for q in team_queries:
        match = [n for n in teams_idx if q.lower() in n.lower()]
        if not match:
            print(f"!! no team matching {q!r}"); ok = False; continue
        name = match[0]
        tid = teams_idx[name]["team_id"]
        agg = tendencies[tid]["overall"]["picks"]
        rec = roster_picks[tid]
        diffs = []
        for champ in set(agg) | set(rec):
            if agg.get(champ, 0) != rec.get(champ, 0):
                diffs.append((champ, agg.get(champ, 0), rec.get(champ, 0)))
        status = "OK " if not diffs else "MISMATCH"
        if diffs:
            ok = False
        print(f"[{status}] {name} (id {tid}): aggregate games={tendencies[tid]['games']}, "
              f"roster games={len(roster_games[tid])}, pick counters compared over "
              f"{len(set(agg) | set(rec))} champions, diffs={len(diffs)}")
        for d in diffs[:10]:
            print(f"    {d[0]}: aggregate={d[1]} roster={d[2]}")

    # ---- ban/pick spot check: series 2754338 game 1, read by hand from feed --
    # BRION (52817, blue) bans: Ashe Varus Aurora | Ambessa Jax
    # DRX   (47961, red ) bans: Kalista Rumble Azir | Ziggs Kai'Sa
    # BRION picks: Skarner K'Sante Yone | Miss Fortune Rell
    # DRX   picks: Viktor Corki Sejuani | Leona Jayce
    ext = {}
    with open(os.path.join(RAW, "drafts_extracted.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            g = json.loads(line)
            if g["series_id"] == "2754338" and g["game_number"] == 1:
                ext = g; break
    exp_bans = {"52817": {"Ashe", "Varus", "Aurora", "Ambessa", "Jax"},
                "47961": {"Kalista", "Rumble", "Azir", "Ziggs", "Kai'Sa"}}
    exp_picks = {"52817": {"Skarner", "K'Sante", "Yone", "Miss Fortune", "Rell"},
                 "47961": {"Viktor", "Corki", "Sejuani", "Leona", "Jayce"}}
    for tid, exp in exp_bans.items():
        got = {a["champion"] for a in ext["actions"] if a["kind"] == "ban" and a["team_id"] == tid}
        print(f"[{'OK ' if got == exp else 'MISMATCH'}] spot bans team {tid}: {sorted(got)}")
        ok = ok and got == exp
    for tid, exp in exp_picks.items():
        got = {a["champion"] for a in ext["actions"] if a["kind"] == "pick" and a["team_id"] == tid}
        print(f"[{'OK ' if got == exp else 'MISMATCH'}] spot picks team {tid}: {sorted(got)}")
        ok = ok and got == exp

    print("\nRESULT:", "ALL CHECKS PASSED" if ok else "FAILURES PRESENT")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

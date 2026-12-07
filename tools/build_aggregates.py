#!/usr/bin/env python3
"""
Fearless Draft Room — Step 2: build tendency aggregates for the app.

Reads data-raw/drafts_extracted.jsonl (intermediate, outside the repo) plus
meta CSVs, and writes ONLY statistical aggregates into app/data/:
  tendencies.json  per-team pick/ban counts by side / game number / patch,
                   every count paired with the slice's game sample size
  global.json      champion pick/ban/win counts (overall and by inferred
                   role — see tools/role_assign.py), side win rates,
                   dataset stats
  teams.json       team id/name/games index
  champions.json   champion name list

Included games: finished == True, session_valid == True, complete 10p/10b draft.
Phase split (standard pro draft order, verified against the feeds):
  bans 1-6 -> ban phase 1, bans 7-10 -> ban phase 2
  picks 1-6 -> pick rotation 1, picks 7-10 -> pick rotation 2

Usage: python3 tools/build_aggregates.py [--data-raw PATH]
"""
import argparse, csv, json, os, sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import role_assign


def new_slice():
    return {"games": 0, "picks": Counter(), "bans": Counter(),
            "picks_p1": Counter(), "picks_p2": Counter(),
            "bans_p1": Counter(), "bans_p2": Counter()}


def slice_out(s):
    return {"games": s["games"],
            "picks": dict(s["picks"].most_common()),
            "bans": dict(s["bans"].most_common()),
            "picks_p1": dict(s["picks_p1"].most_common()),
            "picks_p2": dict(s["picks_p2"].most_common()),
            "bans_p1": dict(s["bans_p1"].most_common()),
            "bans_p2": dict(s["bans_p2"].most_common())}


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    default_raw = os.path.normpath(os.path.join(here, "..", "..", "data-raw"))
    ap.add_argument("--data-raw", default=default_raw)
    args = ap.parse_args()
    app_data = os.path.normpath(os.path.join(here, "..", "data"))
    os.makedirs(app_data, exist_ok=True)

    # ---- meta lookups -------------------------------------------------------
    team_name = {}
    with open(os.path.join(args.data_raw, "meta", "teams.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol":
                team_name[row["team_id"]] = row["name"]
    champ_names = []
    with open(os.path.join(args.data_raw, "meta", "characters.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol":
                champ_names.append(row["name"])
    game_meta = {}
    with open(os.path.join(args.data_raw, "meta", "games.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol":
                game_meta[row["game_id"]] = row

    # ---- role inference (shared with calibrate.py; see role_assign.py) -----
    role_map, role_stats = role_assign.build_role_map(
        os.path.join(args.data_raw, "meta"))
    print(f"role inference: {role_stats['groups_assigned']}/{role_stats['groups_total']} "
          f"team-games assigned, player purity {role_stats['player_purity_mean']}")

    # ---- aggregate ----------------------------------------------------------
    teams = {}
    champ = defaultdict(lambda: {"picks": 0, "bans": 0, "wins_when_picked": 0,
                                 "by_role": defaultdict(lambda: {"picks": 0, "wins_when_picked": 0}),
                                 "role_unknown_picks": 0})
    picks_with_role = 0
    side_games = Counter(); side_wins = Counter()
    used = skipped = 0
    skip_reasons = Counter()
    dates = []
    patches_seen = set()

    def team_rec(tid):
        if tid not in teams:
            teams[tid] = {
                "team_id": tid, "team_name": team_name.get(tid, tid),
                "games": 0, "wins": 0, "blue_games": 0, "red_games": 0,
                "blue_wins": 0, "red_wins": 0,
                "overall": new_slice(),
                "by_side": {"blue": new_slice(), "red": new_slice()},
                "by_game_number": defaultdict(new_slice),
                "by_patch": defaultdict(new_slice),
            }
        return teams[tid]

    with open(os.path.join(args.data_raw, "drafts_extracted.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            g = json.loads(line)
            picks = [a for a in g["actions"] if a["kind"] == "pick"]
            bans = [a for a in g["actions"] if a["kind"] == "ban"]
            if g["finished"] != "True":
                skipped += 1; skip_reasons["not finished"] += 1; continue
            if g["session_valid"] != "True":
                skipped += 1; skip_reasons["session_valid != True"] += 1; continue
            if len(picks) != 10 or len(bans) != 10:
                skipped += 1; skip_reasons["incomplete draft"] += 1; continue
            used += 1
            meta = game_meta.get(g["game_id"], {})
            if meta.get("started_at"):
                dates.append(meta["started_at"])
            patch = g["patch"] or "unknown"
            if g["patch"]:
                patches_seen.add(g["patch"])
            winner = g["winner_team_id"]
            # side per team from games.csv (authoritative)
            side_of = {}
            if meta:
                side_of[meta["team1_id"]] = meta["team1_side"]
                side_of[meta["team2_id"]] = meta["team2_side"]
            gnum = str(g["game_number"])
            for tid, side in side_of.items():
                side_games[side] += 1
                if winner == tid:
                    side_wins[side] += 1
            for idx, a in enumerate(picks):
                a["_phase"] = "p1" if idx < 6 else "p2"
            for idx, a in enumerate(bans):
                a["_phase"] = "p1" if idx < 6 else "p2"
            for a in picks + bans:
                tid = a["team_id"]
                rec = team_rec(tid)
                side = side_of.get(tid) or a.get("side") or "unknown"
                key = "picks" if a["kind"] == "pick" else "bans"
                phase_key = f"{key}_{a['_phase']}"
                for s in (rec["overall"], rec["by_side"].get(side),
                          rec["by_game_number"][gnum], rec["by_patch"][patch]):
                    if s is not None:
                        s[key][a["champion"]] += 1
                        s[phase_key][a["champion"]] += 1
                if a["kind"] == "pick":
                    champ[a["champion"]]["picks"] += 1
                    if winner == tid:
                        champ[a["champion"]]["wins_when_picked"] += 1
                    role = role_map.get((g["game_id"], tid, a["champion"]))
                    if role:
                        picks_with_role += 1
                        cr = champ[a["champion"]]["by_role"][role]
                        cr["picks"] += 1
                        if winner == tid:
                            cr["wins_when_picked"] += 1
                    else:
                        champ[a["champion"]]["role_unknown_picks"] += 1
                else:
                    champ[a["champion"]]["bans"] += 1
            # per-team game-level counters (once per team per game)
            for tid, side in side_of.items():
                rec = team_rec(tid)
                rec["games"] += 1
                rec["overall"]["games"] += 1
                if side in rec["by_side"]:
                    rec["by_side"][side]["games"] += 1
                rec["by_game_number"][gnum]["games"] += 1
                rec["by_patch"][patch]["games"] += 1
                if side == "blue":
                    rec["blue_games"] += 1
                elif side == "red":
                    rec["red_games"] += 1
                if winner == tid:
                    rec["wins"] += 1
                    if side == "blue":
                        rec["blue_wins"] += 1
                    elif side == "red":
                        rec["red_wins"] += 1

    # ---- write outputs --------------------------------------------------------
    teams_out = {}
    for tid, rec in teams.items():
        teams_out[tid] = {
            "team_id": tid, "team_name": rec["team_name"],
            "games": rec["games"], "wins": rec["wins"],
            "blue_games": rec["blue_games"], "red_games": rec["red_games"],
            "blue_wins": rec["blue_wins"], "red_wins": rec["red_wins"],
            "overall": slice_out(rec["overall"]),
            "by_side": {k: slice_out(v) for k, v in rec["by_side"].items()},
            "by_game_number": {k: slice_out(v) for k, v in sorted(rec["by_game_number"].items())},
            "by_patch": {k: slice_out(v) for k, v in sorted(rec["by_patch"].items())},
        }
    with open(os.path.join(app_data, "tendencies.json"), "w", encoding="utf-8") as fh:
        json.dump({"teams": teams_out}, fh, ensure_ascii=False, separators=(",", ":"))

    total_picks = sum(c["picks"] for c in champ.values())

    def champ_out(stats):
        out = {"picks": stats["picks"], "bans": stats["bans"],
               "wins_when_picked": stats["wins_when_picked"],
               "by_role": {r: dict(v) for r, v in
                           sorted(stats["by_role"].items(),
                                  key=lambda kv: role_assign.ROLES.index(kv[0]))}}
        if stats["role_unknown_picks"]:
            out["role_unknown_picks"] = stats["role_unknown_picks"]
        return out

    global_out = {
        "dataset": {
            "games_analyzed": used,
            "games_skipped": skipped,
            "skip_reasons": dict(skip_reasons),
            "teams": len(teams_out),
            "champions": len(champ),
            "date_range": [min(dates)[:10], max(dates)[:10]] if dates else [],
            "patches": sorted(patches_seen),
            "source": "GRID official starter data (Cloud9 x JetBrains hackathon), LoL feeds only",
            "roles": {
                "method": "Inferred per (game, team, champion) from rosters.csv by "
                          "maximum-weight role matching under a slot prior, EM-refined; "
                          "no outcome data used. See tools/role_assign.py.",
                "player_purity_mean": role_stats["player_purity_mean"],
                "picks_with_role": picks_with_role,
                "picks_total": total_picks,
            },
        },
        "side": {s: {"games": side_games[s], "wins": side_wins[s],
                     "win_rate": round(side_wins[s] / side_games[s], 4) if side_games[s] else None}
                 for s in ("blue", "red")},
        "champions": {name: champ_out(stats) for name, stats in
                      sorted(champ.items(), key=lambda kv: -(kv[1]["picks"] + kv[1]["bans"]))},
    }
    with open(os.path.join(app_data, "global.json"), "w", encoding="utf-8") as fh:
        json.dump(global_out, fh, ensure_ascii=False, separators=(",", ":"))

    teams_index = sorted(
        ({"team_id": t["team_id"], "team_name": t["team_name"], "games": t["games"],
          "wins": t["wins"]} for t in teams_out.values()),
        key=lambda t: -t["games"])
    with open(os.path.join(app_data, "teams.json"), "w", encoding="utf-8") as fh:
        json.dump(teams_index, fh, ensure_ascii=False, indent=1)
    # Champion pool = union of meta lookup names and champions actually seen in
    # the feeds (meta list misses at least 'Graves'; the feeds are authoritative).
    all_champs = sorted(set(champ_names) | set(champ))
    with open(os.path.join(app_data, "champions.json"), "w", encoding="utf-8") as fh:
        json.dump(all_champs, fh, ensure_ascii=False, indent=1)

    print(f"games used: {used}, skipped: {skipped} {dict(skip_reasons)}")
    print(f"teams: {len(teams_out)}, champions with draft presence: {len(champ)}")
    print(f"side win rates: " + ", ".join(
        f"{s} {side_wins[s]}/{side_games[s]} = {side_wins[s]/side_games[s]:.3f}" for s in ('blue','red')))
    for f in ("tendencies.json", "global.json", "teams.json", "champions.json"):
        p = os.path.join(app_data, f)
        print(f"  {f}: {os.path.getsize(p)/1024:.0f} KiB")


if __name__ == "__main__":
    main()

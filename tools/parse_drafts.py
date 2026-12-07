#!/usr/bin/env python3
"""
Fearless Draft Room — Step 1: extract per-game drafts from GRID LoL event feeds.

Reads the raw GRID event files (data-raw/lol/events_<seriesId>_grid.jsonl.zst,
OUTSIDE this repo) purely as data (zstd stream + JSON lines; no repository code
is executed) and writes an intermediate extraction file to data-raw/ as well.
Nothing from the raw feeds is written into the app repo.

Draft segmentation: in the GRID feed, a game's pick/ban events occur BEFORE the
`series-started-game` event that opens that game, so draft actions are buffered
and flushed to the game whose start event follows them. The game_id is taken
from that event's stateDelta.games[-1].id and cross-checked against
meta/games.csv (patch, winner, sides, game_number).

Undo events (type prefix `team-!`) retract the most recent matching action.

Usage:  python3 tools/parse_drafts.py [--data-raw PATH] [--limit N]
Output: <data-raw>/drafts_extracted.jsonl  +  a summary printed to stdout.
"""
import argparse
import csv
import io
import json
import os
from collections import Counter

import zstandard


def load_games_meta(meta_dir):
    games = {}
    with open(os.path.join(meta_dir, "games.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] != "lol":
                continue
            games[row["game_id"]] = row
    return games


def extract_series(path, games_meta, anomalies):
    """Yield per-game draft dicts for one series event file."""
    series_id = os.path.basename(path).split("_")[1]
    pending = []  # draft actions buffered for the next game to start
    game_no = 0
    series_valid = None
    undo_count = 0
    with open(path, "rb") as fh:
        reader = zstandard.ZstdDecompressor().stream_reader(fh)
        text = io.TextIOWrapper(reader, encoding="utf-8")
        for line in text:
            line = line.strip()
            if not line:
                continue
            env = json.loads(line)
            for ev in env.get("events", []):
                etype = ev.get("type", "")
                if etype == "tournament-started-series":
                    st = ev.get("target", {}).get("state") or {}
                    if "valid" in st:
                        series_valid = st["valid"]
                elif etype in ("team-picked-character", "team-banned-character",
                               "team-!picked-character", "team-!banned-character"):
                    actor = ev.get("actor") or {}
                    target = ev.get("target") or {}
                    tdelta = target.get("stateDelta") or {}
                    # undo events omit the name in stateDelta; it lives in state
                    champ = tdelta.get("name") or (target.get("state") or {}).get("name")
                    char_id = target.get("id")
                    team_id = actor.get("id")
                    side = (actor.get("state") or {}).get("side")
                    kind = "pick" if "picked" in etype else "ban"
                    if etype.startswith("team-!"):
                        undo_count += 1
                        # retract most recent matching pending action
                        for i in range(len(pending) - 1, -1, -1):
                            a = pending[i]
                            if a["team_id"] == team_id and a["char_id"] == char_id and a["kind"] == kind:
                                del pending[i]
                                break
                        else:
                            anomalies.append(f"{series_id}: undo with no matching action {kind} {champ} team {team_id}")
                        continue
                    if champ is None or team_id is None:
                        anomalies.append(f"{series_id}: draft event missing champ/team: {etype}")
                        continue
                    pending.append({"kind": kind, "team_id": team_id, "char_id": char_id,
                                    "champion": champ, "side": side})
                elif etype == "series-started-game":
                    game_no += 1
                    # Draft-restart heuristic: if a draft was restarted without
                    # undo events, the segment holds >10 picks/bans; the FINAL
                    # attempt is the one actually played, so keep the last 10
                    # of each kind (order preserved).
                    pk = [a for a in pending if a["kind"] == "pick"]
                    bn = [a for a in pending if a["kind"] == "ban"]
                    if len(pk) > 10 or len(bn) > 10:
                        keep = {id(a) for a in pk[-10:]} | {id(a) for a in bn[-10:]}
                        anomalies.append(
                            f"{series_id}: draft-restart heuristic applied "
                            f"({len(pk)} picks / {len(bn)} bans buffered, kept last 10/10)")
                        pending = [a for a in pending if id(a) in keep]
                    delta = (ev.get("actor") or {}).get("stateDelta") or {}
                    glist = delta.get("games") or []
                    game_id = glist[-1]["id"] if glist else None
                    meta = games_meta.get(game_id, {}) if game_id else {}
                    yield {
                        "series_id": series_id,
                        "game_id": game_id,
                        "game_number_feed": game_no,
                        "game_number": int(meta["game_number"]) if meta.get("game_number") else game_no,
                        "patch": meta.get("patch", ""),
                        "winner_team_id": meta.get("winner_team_id", ""),
                        "finished": meta.get("finished", ""),
                        "session_valid": meta.get("session_valid", ""),
                        "series_valid": series_valid,
                        "actions": pending,
                    }
                    pending = []
    if pending:
        anomalies.append(f"{series_id}: {len(pending)} draft actions left after final game start")
    if undo_count:
        anomalies.append(f"{series_id}: {undo_count} undo draft events applied")


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    default_raw = os.path.normpath(os.path.join(here, "..", "..", "data-raw"))
    ap.add_argument("--data-raw", default=default_raw)
    ap.add_argument("--limit", type=int, default=0, help="process at most N series files (debug)")
    args = ap.parse_args()

    lol_dir = os.path.join(args.data_raw, "lol")
    meta_dir = os.path.join(args.data_raw, "meta")
    games_meta = load_games_meta(meta_dir)
    files = sorted(f for f in os.listdir(lol_dir) if f.endswith(".jsonl.zst"))
    if args.limit:
        files = files[: args.limit]

    anomalies = []
    out_path = os.path.join(args.data_raw, "drafts_extracted.jsonl")
    n_games = 0
    shape = Counter()
    with open(out_path, "w", encoding="utf-8") as out:
        for fname in files:
            for game in extract_series(os.path.join(lol_dir, fname), games_meta, anomalies):
                picks = sum(1 for a in game["actions"] if a["kind"] == "pick")
                bans = sum(1 for a in game["actions"] if a["kind"] == "ban")
                shape[(picks, bans)] += 1
                if picks != 10 or bans != 10:
                    anomalies.append(
                        f"{game['series_id']} game {game['game_number']} ({game['game_id']}): "
                        f"{picks} picks / {bans} bans")
                out.write(json.dumps(game, ensure_ascii=False) + "\n")
                n_games += 1

    print(f"series files processed: {len(files)}")
    print(f"games extracted:        {n_games}")
    print(f"(picks,bans) shapes:    {dict(shape)}")
    print(f"anomalies:              {len(anomalies)}")
    for a in anomalies[:40]:
        print("  !", a)
    print(f"wrote {out_path}")


if __name__ == "__main__":
    main()

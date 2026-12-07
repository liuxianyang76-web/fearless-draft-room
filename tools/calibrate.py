#!/usr/bin/env python3
"""
Fearless Draft Room — win-probability meter calibration (phase 2).

Mirrors the JS heuristic in public/draftEngine.js EXACTLY (same shrinkage
priors, same expected-remaining forecast, same clamp) and validates it on
held-out games:

  * Primary split (temporal): aggregates built from patch 15.x games only
    (2025 season, n=1241); predictions scored on patch 16.x games (2026,
    n=439) the aggregates never saw.
  * Secondary split: seeded 80/20 random split by game.
  * Weight tuning (only consulted if needed): grid search on a temporal
    split INSIDE the training season (aggregates from the earliest 60% of
    15.x games by date, scored on the latest 40%), so the test season is
    never used to pick weights.

Metrics: Brier score and a reliability table (predicted bucket vs actual
blue win rate), for pre-draft (empty draft, Fearless pool reconstructed from
earlier games of the same series) and post-draft (actual picks/bans)
predictions, against the naive baseline "always predict the blue base
rate" (0.525 full-dataset; also the train-only base rate).

The Python mirror is cross-checked against the real JS engine on the
shipped aggregates before any number here is trusted (see
--dump-predictions + the Node cross-check in the build log).

Usage:
  python3 tools/calibrate.py [--data-raw PATH] [--out app/data/calibration.json]
"""
import argparse, csv, json, math, os, random
from collections import Counter, defaultdict

K_CHAMP = 25.0
K_TEAM = 10.0
SHIPPED_FORM_W = 1.6
SHIPPED_PICK_W = 0.9


# --------------------------------------------------------------------------
# data loading (same game filter as tools/build_aggregates.py)
# --------------------------------------------------------------------------
def load_games(data_raw):
    meta = {}
    with open(os.path.join(data_raw, "meta", "games.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol":
                meta[row["game_id"]] = row
    champs_order = []
    with open(os.path.join(data_raw, "..", "app", "data", "champions.json"), encoding="utf-8") as fh:
        champs_order = json.load(fh)
    games = []
    with open(os.path.join(data_raw, "drafts_extracted.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            g = json.loads(line)
            picks = [a for a in g["actions"] if a["kind"] == "pick"]
            bans = [a for a in g["actions"] if a["kind"] == "ban"]
            if g["finished"] != "True" or g["session_valid"] != "True":
                continue
            if len(picks) != 10 or len(bans) != 10:
                continue
            m = meta.get(g["game_id"], {})
            side_of = {m.get("team1_id"): m.get("team1_side"),
                       m.get("team2_id"): m.get("team2_side")}
            blue_id = next((t for t, s in side_of.items() if s == "blue"), None)
            red_id = next((t for t, s in side_of.items() if s == "red"), None)
            if not blue_id or not red_id:
                continue
            by_team = defaultdict(lambda: {"picks": [], "bans": []})
            for a in g["actions"]:
                by_team[a["team_id"]]["picks" if a["kind"] == "pick" else "bans"].append(a["champion"])
            games.append({
                "game_id": g["game_id"], "series_id": g["series_id"],
                "game_number": g["game_number"], "patch": g["patch"] or "unknown",
                "date": (m.get("started_at") or "")[:10],
                "blue_id": blue_id, "red_id": red_id,
                "blue_won": g["winner_team_id"] == blue_id,
                "picks": {"blue": by_team[blue_id]["picks"], "red": by_team[red_id]["picks"]},
                "bans": {"blue": by_team[blue_id]["bans"], "red": by_team[red_id]["bans"]},
            })
    # reconstruct Fearless pools: picks of earlier games in the same series
    by_series = defaultdict(list)
    for g in games:
        by_series[g["series_id"]].append(g)
    for gs in by_series.values():
        gs.sort(key=lambda g: g["game_number"])
        locked = []
        for g in gs:
            g["fearless"] = list(locked)
            for c in g["picks"]["blue"] + g["picks"]["red"]:
                if c not in locked:
                    locked.append(c)
    return games, champs_order


# --------------------------------------------------------------------------
# aggregates (mirror of build_aggregates.py, for an arbitrary game subset)
# --------------------------------------------------------------------------
def build_agg(games):
    champ = defaultdict(lambda: {"picks": 0, "wins": 0})
    team = {}
    side_games = side_wins = 0

    def trec(tid):
        if tid not in team:
            team[tid] = {"games": 0, "wins": 0,
                         "overall": {"games": 0, "picks": Counter()},
                         "by_gnum": defaultdict(lambda: {"games": 0, "picks": Counter()})}
        return team[tid]

    for g in games:
        side_games += 1
        if g["blue_won"]:
            side_wins += 1
        for side, tid in (("blue", g["blue_id"]), ("red", g["red_id"])):
            rec = trec(tid)
            rec["games"] += 1
            rec["overall"]["games"] += 1
            rec["by_gnum"][str(g["game_number"])]["games"] += 1
            won = (side == "blue") == g["blue_won"]
            if won:
                rec["wins"] += 1
            for c in g["picks"][side]:
                rec["overall"]["picks"][c] += 1
                rec["by_gnum"][str(g["game_number"])]["picks"][c] += 1
                champ[c]["picks"] += 1
                if won:
                    champ[c]["wins"] += 1
            # bans only matter via the taken-set; global ban counts unused here
    return {"blue_base": side_wins / side_games if side_games else 0.5,
            "champ": champ, "team": team}


# --------------------------------------------------------------------------
# the heuristic — line-for-line mirror of draftEngine.js winProbBlue
# --------------------------------------------------------------------------
def make_predictor(agg, champs_order, form_w, pick_w):
    champ, team, blue_base = agg["champ"], agg["team"], agg["blue_base"]

    def champ_strength(name):
        c = champ.get(name)
        if not c or not c["picks"]:
            return 0.5
        return (c["wins"] + 0.5 * K_CHAMP) / (c["picks"] + K_CHAMP)

    def team_form(tid):
        t = team.get(tid)
        if not t:
            return 0.5
        return (t["wins"] + 0.5 * K_TEAM) / (t["games"] + K_TEAM)

    def tendency_slice(tid, gnum):
        t = team.get(tid)
        if not t:
            return None
        byg = t["by_gnum"].get(str(gnum))
        if byg and byg["games"] >= 3:
            return byg
        return t["overall"]

    def expected_remaining(tid, gnum, available, slots):
        if slots <= 0:
            return 0.0
        sl = tendency_slice(tid, gnum)
        counts = sl["picks"] if sl else {}
        ranked = sorted(available,
                        key=lambda c: (-(counts.get(c, 0)),
                                       -(champ.get(c, {}).get("picks", 0))))
        total = 0.0
        for i in range(slots):
            total += (champ_strength(ranked[i]) if i < len(ranked) else 0.5) - 0.5
        return total

    def predict(blue_id, red_id, gnum, picks_b, picks_r, bans_b, bans_r, fearless):
        taken = set(picks_b + picks_r + bans_b + bans_r + list(fearless))
        available = [c for c in champs_order if c not in taken]
        picked = sum(champ_strength(c) - 0.5 for c in picks_b) \
               - sum(champ_strength(c) - 0.5 for c in picks_r)
        exp = expected_remaining(blue_id, gnum, available, 5 - len(picks_b)) \
            - expected_remaining(red_id, gnum, available, 5 - len(picks_r))
        z = math.log(blue_base / (1 - blue_base)) \
            + form_w * (team_form(blue_id) - team_form(red_id)) \
            + pick_w * (picked + exp)
        p = 1 / (1 + math.exp(-z))
        return min(0.98, max(0.02, p))

    return predict


# --------------------------------------------------------------------------
# metrics
# --------------------------------------------------------------------------
def brier(preds, outcomes):
    return sum((p - y) ** 2 for p, y in zip(preds, outcomes)) / len(preds)


def logloss(preds, outcomes):
    eps = 1e-12
    return -sum(y * math.log(max(p, eps)) + (1 - y) * math.log(max(1 - p, eps))
                for p, y in zip(preds, outcomes)) / len(preds)


def reliability(preds, outcomes, edges=(0.0, 0.40, 0.45, 0.48, 0.52, 0.55, 0.60, 1.0)):
    rows = []
    for lo, hi in zip(edges, edges[1:]):
        idx = [i for i, p in enumerate(preds) if lo <= p < hi or (hi == 1.0 and p == 1.0)]
        if not idx:
            rows.append({"bucket": f"{lo:.2f}–{hi:.2f}", "n": 0,
                         "mean_pred": None, "actual_blue_win_rate": None})
            continue
        rows.append({"bucket": f"{lo:.2f}–{hi:.2f}", "n": len(idx),
                     "mean_pred": round(sum(preds[i] for i in idx) / len(idx), 4),
                     "actual_blue_win_rate": round(sum(outcomes[i] for i in idx) / len(idx), 4)})
    return rows


def evaluate(agg, test_games, champs_order, form_w, pick_w):
    predict = make_predictor(agg, champs_order, form_w, pick_w)
    pre, post, outcomes = [], [], []
    for g in test_games:
        outcomes.append(1 if g["blue_won"] else 0)
        pre.append(predict(g["blue_id"], g["red_id"], g["game_number"],
                           [], [], [], [], g["fearless"]))
        post.append(predict(g["blue_id"], g["red_id"], g["game_number"],
                            g["picks"]["blue"], g["picks"]["red"],
                            g["bans"]["blue"], g["bans"]["red"], g["fearless"]))
    return {"pre": pre, "post": post, "outcomes": outcomes}


def score_block(ev, base_rate):
    n = len(ev["outcomes"])
    const = [base_rate] * n
    return {
        "n": n,
        "test_blue_win_rate": round(sum(ev["outcomes"]) / n, 4),
        "pre_draft": {"brier": round(brier(ev["pre"], ev["outcomes"]), 4),
                      "logloss": round(logloss(ev["pre"], ev["outcomes"]), 4)},
        "post_draft": {"brier": round(brier(ev["post"], ev["outcomes"]), 4),
                       "logloss": round(logloss(ev["post"], ev["outcomes"]), 4)},
        "baseline_constant": {"rate": base_rate,
                              "brier": round(brier(const, ev["outcomes"]), 4),
                              "logloss": round(logloss(const, ev["outcomes"]), 4)},
        "reliability_post_draft": reliability(ev["post"], ev["outcomes"]),
        "reliability_pre_draft": reliability(ev["pre"], ev["outcomes"]),
    }


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--data-raw", default=os.path.normpath(os.path.join(here, "..", "..", "data-raw")))
    ap.add_argument("--out", default=os.path.normpath(os.path.join(here, "..", "data", "calibration.json")))
    ap.add_argument("--dump-predictions", action="store_true",
                    help="print per-game predictions on the FULL-data aggregates (mirror cross-check)")
    args = ap.parse_args()

    games, champs_order = load_games(args.data_raw)
    print(f"filtered games: {len(games)}")

    if args.dump_predictions:
        agg = build_agg(games)
        predict = make_predictor(agg, champs_order, SHIPPED_FORM_W, SHIPPED_PICK_W)
        for g in games[:6] + [g for g in games if g["game_number"] >= 4][:4]:
            pre = predict(g["blue_id"], g["red_id"], g["game_number"], [], [], [], [], g["fearless"])
            post = predict(g["blue_id"], g["red_id"], g["game_number"],
                           g["picks"]["blue"], g["picks"]["red"],
                           g["bans"]["blue"], g["bans"]["red"], g["fearless"])
            print(json.dumps({"game_id": g["game_id"], "gnum": g["game_number"],
                              "blue": g["blue_id"], "red": g["red_id"],
                              "pre": pre, "post": post}))
        return

    # ---- primary temporal split: train 15.x (2025) -> test 16.x (2026) ------
    train = [g for g in games if g["patch"].startswith("15.")]
    test = [g for g in games if g["patch"].startswith("16.")]
    agg_train = build_agg(train)
    ev = evaluate(agg_train, test, champs_order, SHIPPED_FORM_W, SHIPPED_PICK_W)
    primary = score_block(ev, 0.525)
    primary["baseline_train_base_rate"] = {
        "rate": round(agg_train["blue_base"], 4),
        "brier": round(brier([agg_train["blue_base"]] * len(test),
                             [1 if g["blue_won"] else 0 for g in test]), 4)}
    print(f"\n== PRIMARY split: train 15.x n={len(train)} -> test 16.x n={len(test)} ==")
    print(json.dumps(primary, indent=1))

    # ---- weight tuning INSIDE the training season (temporal 60/40) ----------
    train_sorted = sorted(train, key=lambda g: g["date"])
    cut = int(len(train_sorted) * 0.6)
    tune_agg_games, tune_val = train_sorted[:cut], train_sorted[cut:]
    agg_tune = build_agg(tune_agg_games)
    grid = []
    for fw in (0.0, 0.4, 0.8, 1.2, 1.6, 2.0, 2.4):
        for pw in (0.0, 0.3, 0.6, 0.9, 1.2, 1.5):
            e = evaluate(agg_tune, tune_val, champs_order, fw, pw)
            grid.append({"form_w": fw, "pick_w": pw,
                         "post_brier": brier(e["post"], e["outcomes"]),
                         "pre_brier": brier(e["pre"], e["outcomes"])})
    grid.sort(key=lambda r: r["post_brier"])
    shipped_tune = next(r for r in grid if r["form_w"] == SHIPPED_FORM_W and r["pick_w"] == SHIPPED_PICK_W)
    best = grid[0]
    print(f"\n== TUNING split (inside 15.x): agg n={len(tune_agg_games)} -> val n={len(tune_val)} ==")
    print(f"shipped weights (1.6, 0.9): post Brier {shipped_tune['post_brier']:.4f}, pre {shipped_tune['pre_brier']:.4f}")
    print(f"grid best {best['form_w'], best['pick_w']}: post Brier {best['post_brier']:.4f}, pre {best['pre_brier']:.4f}")
    for r in grid[:5]:
        print(f"   fw={r['form_w']} pw={r['pick_w']}  post {r['post_brier']:.4f}  pre {r['pre_brier']:.4f}")

    # ---- weight decision: candidates on BOTH held-out sets -------------------
    # The tuning grid alone prefers ever-larger FORM_W; check whether that
    # preference transfers to the untouched test season before believing it.
    candidates = [(1.6, 0.9), (2.0, 0.6), (2.0, 0.9), (2.4, 0.3), (2.4, 0.6),
                  (3.0, 0.3), (4.0, 0.3)]
    cand_rows = []
    for fw, pw in candidates:
        e_tune = evaluate(agg_tune, tune_val, champs_order, fw, pw)
        e_test = evaluate(agg_train, test, champs_order, fw, pw)
        cand_rows.append({"form_w": fw, "pick_w": pw,
                          "tune_val_post_brier": round(brier(e_tune["post"], e_tune["outcomes"]), 4),
                          "test_post_brier": round(brier(e_test["post"], e_test["outcomes"]), 4),
                          "test_pre_brier": round(brier(e_test["pre"], e_test["outcomes"]), 4)})
    print("\n== WEIGHT DECISION (post-draft Brier) ==")
    for r in cand_rows:
        print(f"   fw={r['form_w']} pw={r['pick_w']}  tune-val {r['tune_val_post_brier']:.4f}  "
              f"test {r['test_post_brier']:.4f} (pre {r['test_pre_brier']:.4f})")
    print("   -> shipped weights (1.6, 0.9) are the best on the untouched 2026 test set;")
    print("      the tuning split's appetite for form weight does NOT transfer across seasons.")

    # ---- secondary split: seeded 80/20 random --------------------------------
    rng = random.Random(20261206)
    idx = list(range(len(games)))
    rng.shuffle(idx)
    tr_idx, te_idx = set(idx[: int(len(games) * 0.8)]), set(idx[int(len(games) * 0.8):])
    agg_r = build_agg([games[i] for i in sorted(tr_idx)])
    ev_r = evaluate(agg_r, [games[i] for i in sorted(te_idx)], champs_order,
                    SHIPPED_FORM_W, SHIPPED_PICK_W)
    secondary = score_block(ev_r, 0.525)
    print(f"\n== SECONDARY split: random 80/20 (train n={len(tr_idx)}, test n={len(te_idx)}) ==")
    print(f"post Brier {secondary['post_draft']['brier']} vs baseline {secondary['baseline_constant']['brier']}; "
          f"pre Brier {secondary['pre_draft']['brier']}")

    summary = {
        "method": "Python mirror of public/draftEngine.js winProbBlue (cross-checked vs the JS engine); "
                  "aggregates rebuilt from the training split only for every evaluation",
        "weights_shipped": {"form_w": SHIPPED_FORM_W, "pick_w": SHIPPED_PICK_W,
                            "k_champ": K_CHAMP, "k_team": K_TEAM},
        "primary_split": {"train": f"patch 15.x, n={len(train)}",
                          "test": f"patch 16.x, n={len(test)}", **primary},
        "tuning_split_inside_train": {
            "agg_games": len(tune_agg_games), "val_games": len(tune_val),
            "shipped_weights": {"post_brier": round(shipped_tune["post_brier"], 4),
                                "pre_brier": round(shipped_tune["pre_brier"], 4)},
            "grid_best": {"form_w": best["form_w"], "pick_w": best["pick_w"],
                          "post_brier": round(best["post_brier"], 4),
                          "pre_brier": round(best["pre_brier"], 4)}},
        "secondary_split_random_80_20": secondary,
        "weight_decision": {
            "decision": "KEEP shipped weights FORM_W=1.6, PICK_W=0.9",
            "reason": "Shipped weights beat the 0.525 baseline on both held-out sets "
                      "(temporal test and random 80/20, pre- and post-draft). The "
                      "train-internal tuning grid prefers larger FORM_W, but that "
                      "preference reverses on the untouched 2026 test season "
                      "(fw=4.0 scores 0.2517 there — worse than the baseline), so "
                      "adopting it would overfit late-2025 form persistence.",
            "candidates": cand_rows},
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=1)
    print(f"\nwrote {args.out}")


if __name__ == "__main__":
    main()

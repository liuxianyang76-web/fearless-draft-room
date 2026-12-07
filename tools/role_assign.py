#!/usr/bin/env python3
"""
Fearless Draft Room — role inference from GRID roster data (shared by
tools/build_aggregates.py and tools/calibrate.py so the shipped aggregates
and the calibration mirror can never drift apart).

Why inference is needed: neither the draft events nor meta/rosters.csv /
meta/players.csv carry an explicit role field. What the data does carry:

  * rosters.csv lists, per (game, team), the 5 active players and the
    champion each played. The ROW ORDER is a per-series convention: within
    one series a player keeps one slot (99.9% of player-series pairs), but
    across series the order permutes arbitrarily (verified 2026-12-06 —
    e.g. T1's support Keria is slot 4 in one series and the whole T1 row
    order is shuffled in another). So the slot index alone is NOT a role.
  * The GLOBAL slot pools are nevertheless clean — slot 0 pools are top
    champions (Rumble/Ambessa/K'Sante), slot 1 jungle (Xin Zhao/Vi),
    slot 2 mid (Azir/Taliyah), slot 3 bot (Ezreal/Varus), slot 4 support
    (Rell/Rakan) — because most series use the canonical order
    Top/Jungle/Mid/Bot/Support. That majority signal gives a usable
    prior P(role | champion).
  * A player always plays his own role's champions, whichever slot he
    sits in (verified on anchors: Oner in slot 0 still plays Xin Zhao).

Method: for each (game, team) with exactly 5 active, champion-named roster
rows, assign the 5 roles by maximum-weight bipartite matching (brute force
over the 120 permutations) maximising sum log P(role | champion) under the
slot prior (Laplace alpha = 1). The assignment therefore uses the game's
actual champions and guarantees 5 distinct roles per team-game. The prior
is then refined EM-style: P(role | champion) is recomputed from the
assignments themselves and the matching re-run (3 assignment passes in
total). This lifts mean per-player role purity from 0.955 (raw slot prior)
to 0.980 and yields sensible flex splits (Poppy: Support/Jungle/Top;
Aurora: Mid/Top; Corki: Bot/Mid). No win/loss outcome is used anywhere in
the inference — it is unsupervised structure only, which is why the
calibration mirror may reuse the full-data role map while still building
its win-rate aggregates from training games only.

Validation (run by the callers, numbers in BUILD-LOG §8): per-player
assigned-role purity (a pro player's assigned role should be ~constant
across his games) and known-player anchors (Faker -> Mid, Keria ->
Support, ...). If those checks failed, by_role aggregates would not ship.
"""
import csv, itertools, math, os
from collections import Counter, defaultdict

ROLES = ["Top", "Jungle", "Mid", "Bot", "Support"]
SLOT_ROLE = ROLES  # canonical slot order, from the global slot pools
ALPHA = 1.0        # Laplace smoothing for P(role | champion)


def load_roster_rows(meta_dir):
    rows = []
    with open(os.path.join(meta_dir, "rosters.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["title"] == "lol":
                rows.append(row)
    return rows


def active_groups(rows, game_ids=None):
    """(game_id, team_id) -> active rows with a champion name, file order."""
    groups = defaultdict(list)
    for r in rows:
        if r["participation_status"] != "active" or not r["character_name"]:
            continue
        if game_ids is not None and r["game_id"] not in game_ids:
            continue
        groups[(r["game_id"], r["team_id"])].append(r)
    return groups


def slot_prior(rows, game_ids=None):
    """P(role | champion) counts from raw slot indices (majority-canonical)."""
    counts = defaultdict(Counter)   # champ -> Counter(role)
    totals = Counter()
    for rows_g in active_groups(rows, game_ids).values():
        if len(rows_g) != 5:
            continue
        for i, r in enumerate(rows_g):
            counts[r["character_name"]][SLOT_ROLE[i]] += 1
            totals[r["character_name"]] += 1
    return counts, totals


def _logp(counts, totals, champ, role):
    return math.log((counts.get(champ, {}).get(role, 0) + ALPHA) /
                    (totals.get(champ, 0) + ALPHA * len(ROLES)))


def assign_group_roles(rows_g, counts, totals):
    """rows_g: exactly 5 active rows (file order). Returns {champion: role}."""
    best, best_score = None, None
    for perm in itertools.permutations(ROLES):
        score = sum(_logp(counts, totals, r["character_name"], perm[i])
                    for i, r in enumerate(rows_g))
        if best_score is None or score > best_score:
            best, best_score = perm, score
    return {r["character_name"]: best[i] for i, r in enumerate(rows_g)}


EM_PASSES = 3  # assignment passes: slot prior, then 2 self-refined priors


def _assign_all(groups, counts, totals):
    role_map = {}
    player_roles = defaultdict(Counter)
    champ_role = defaultdict(Counter)
    n_assigned = 0
    for (gid, tid), rows_g in groups.items():
        if len(rows_g) != 5:
            continue
        n_assigned += 1
        assigned = assign_group_roles(rows_g, counts, totals)
        for r in rows_g:
            role = assigned[r["character_name"]]
            role_map[(gid, tid, r["character_name"])] = role
            player_roles[r["player_name"]][role] += 1
            champ_role[r["character_name"]][role] += 1
    return role_map, player_roles, champ_role, n_assigned


def build_role_map(meta_dir, prior_game_ids=None):
    """Returns (role_map, stats).

    role_map: {(game_id, team_id, champion): role} for every (game, team)
    with exactly 5 active champion-named roster rows.
    prior_game_ids: restrict the INITIAL slot prior to these games (the
    shipped aggregates use all games).
    stats: coverage + per-player purity + anchor checks, for the log.
    """
    rows = load_roster_rows(meta_dir)
    counts, totals = slot_prior(rows, prior_game_ids)
    groups = active_groups(rows)
    role_map, player_roles = {}, defaultdict(Counter)
    n_assigned = 0
    for _ in range(EM_PASSES):
        role_map, player_roles, champ_role, n_assigned = _assign_all(groups, counts, totals)
        totals = Counter({c: sum(v.values()) for c, v in champ_role.items()})
        counts = champ_role
    purity = []
    for p, c in player_roles.items():
        n = sum(c.values())
        if n >= 5:
            purity.append(c.most_common(1)[0][1] / n)
    anchors = {"Faker": "Mid", "Keria": "Support", "Gumayusi": "Bot",
               "Oner": "Jungle", "Zeus": "Top", "Doran": "Top",
               "Canyon": "Jungle", "Chovy": "Mid", "Ruler": "Bot",
               "Kiin": "Top", "Peanut": "Jungle", "Bdd": "Mid"}
    anchor_out = {}
    for name, want in anchors.items():
        c = player_roles.get(name)
        if c:
            got, n = c.most_common(1)[0]
            anchor_out[name] = {"want": want, "got": got, "n": sum(c.values()),
                                "share": round(n / sum(c.values()), 3)}
    stats = {
        "groups_total": len(groups),
        "groups_assigned": n_assigned,
        "players_ge5": len(purity),
        "player_purity_mean": round(sum(purity) / len(purity), 4) if purity else None,
        "player_purity_min_ge20": round(min(
            (player_roles[p].most_common(1)[0][1] / sum(player_roles[p].values())
             for p in player_roles if sum(player_roles[p].values()) >= 20), default=0), 4),
        "anchors": anchor_out,
    }
    return role_map, stats

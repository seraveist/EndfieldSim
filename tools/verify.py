"""Validate file integrity, foreign keys, action ordering and pilot mechanics."""

import hashlib
import json
import math
from pathlib import Path
import sys


def check(condition, message):
    if not condition:
        raise ValueError(message)


def verify(folder):
    def read(name):
        return json.loads((folder / (name + ".json")).read_bytes())

    manifest = read("manifest")
    for path, digest in manifest["sha256"].items():
        check(hashlib.sha256((folder / path).read_bytes()).hexdigest() == digest, path)
    ops = read("operators")
    coverage = read("coverage")
    check(set(coverage["operators"]) == set(ops), "Operator coverage differs from roster")
    check(set(manifest["sha256"]) == {p.relative_to(folder).as_posix() for p in folder.rglob("*.json")
                                      if p != folder / "manifest.json"}, "Unindexed JSON files")
    check(len(ops) >= 36, "Incomplete 1.7 roster")
    for key, op in ops.items():
        check(op["name"]["ko"], f"{key}: missing Korean operator name")
        detail = read("operators/" + key)
        check(set(range(1, 91)) <= {r["level"] for r in detail["levels"]}, key + ": level coverage")
        for owner in detail["skillAndActionOwners"]:
            actions = read("actions/" + owner)
            for aid, action in actions.items():
                starts = [e["startFrame"] for e in action["events"]]
                check(starts == sorted(starts), aid + ": frames out of order")
            for sid, skill in read("skills/" + owner).items():
                levels = [r["level"] for r in skill["ranks"]]
                check(levels == sorted(set(levels)), sid + ": unordered or duplicate skill level")
    sets, gear = read("gear-sets"), read("gear")
    for k, piece in gear.items():
        if piece["suitID"]:
            check(piece["suitID"] in sets, k + ": missing set")
    for k, s in sets.items():
        check(set(s["equipList"]) <= gear.keys(), k + ": missing equipment")
    curves, weapon_skills, gems = read("weapon-growth"), read("weapon-skills"), read("essences")
    for k, weapon in read("weapons").items():
        check(weapon["levelTemplateId"] in curves["attack"], k + ": attack curve")
        check(weapon["breakthroughTemplateId"] in curves["breakthrough"], k + ": breakthrough curve")
        check(weapon["talentTemplateId"] in curves["potential"], k + ": potential curve")
        terms = weapon["essenceTermIds"]
        check(terms and len(terms) == len(weapon["weaponSkillList"]), k + ": missing essence slots")
        for term in terms:
            check(term in gems["terms"], k + ": essence term")
        for skill in weapon["weaponSkillList"]:
            check(skill in weapon_skills or skill in coverage["missingWeaponSkillPatches"], k + ": weapon skill")
    for preset in gems["presets"].values():
        check(all(t["termId"] in gems["terms"] for t in preset["termList"]), "Unknown preset term")
    set_skills = read("set-skills")
    for s in sets.values():
        for tier in s["list"]:
            if tier.get("skillID"):
                check(tier["skillID"] in set_skills or tier["skillID"] in coverage["missingSetSkillPatches"],
                      tier["skillID"])
    equipment = read("equipment-effects")
    check(set(equipment) | set(coverage["missingEquipmentEffectFiles"]) == weapon_skills.keys() | set_skills.keys(),
          "Incomplete equipment effect coverage")
    buffs = read("buffs/index")
    for group in set(buffs.values()):
        expected = {key for key, owner in buffs.items() if owner == group}
        check(read("buffs/" + group).keys() == expected, group + ": buff index")
    check(buffs["buff_wpn_claym_0003"] == "weapons" and
          buffs["buff_equipsuit_agi_01"] == "gear-sets", "Missing referenced equipment buffs")
    attrs = read("attributes")
    check(attrs["operatorBreakStages"]["4"]["maxCharLevel"] == 90 and
          math.isclose(attrs["battleConstants"]["atkRateOfMain"], 0.005, rel_tol=1e-6),
          "Incorrect growth stage or main attribute coefficient")

    def native_combo(operator, expected):
        skill = read("skills/" + operator)[operator + "_combo_skill"]
        row = {**skill["common"], **next(r for r in skill["ranks"] if r["level"] == 9)}
        numbers = {b["key"]: b["value"] for b in row["blackboard"]}
        check(row["coolDown"] == 19 and all(math.isclose(numbers[k], v, rel_tol=1e-6)
              for k, v in expected.items()), operator + ": native combo rank 9")

    def rank9(operator, label):
        op = read("operators/" + operator)
        combo = next(s for s in op["reference"]["skills"] if s["type"] == "Combo Skill")
        return next(r["values"][8] for r in combo["stats"] if r["label"] == label)

    yvonne, camille = "chr_0017_yvonne", "chr_0033_camille"
    native_combo(yvonne, {"atk_scale_tick": 0.8, "atk_scale_boom": 1.6, "maxcnt": 4, "interval": 0.75})
    native_combo(camille, {"atk_scale_1_1": 0.48, "atk_scale_1_2": 0.48, "atk_scale_1_3": 1.44,
                           "display_atk_scale": 2.4, "atb": 18})
    check(rank9(yvonne, "Number of Energy Releases") == 4 and
          rank9(yvonne, "Energy DMG Multiplier") == 0.8 and rank9(yvonne, "Explosion DMG Multiplier") == 1.6,
          "Yvonne combo rank 9")
    check(rank9(camille, "Cooldown") == 19 and rank9(camille, "SP Recovery") == 18,
          "Camille combo rank 9")
    for key in (yvonne, camille, "chr_0016_laevat"):
        check(read("actions/" + key) and read("skills/" + key), "Missing native combat data for " + key)
    print("Verified", len(manifest["sha256"]), "files and localized roster, references, ranks and frames.")


if __name__ == "__main__":
    verify(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "data")

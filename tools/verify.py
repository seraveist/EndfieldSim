"""Validate file integrity, foreign keys, action ordering and pilot mechanics."""

import hashlib
import json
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
                check(len(levels) == len(set(levels)), sid + ": duplicate skill level")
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
        for term in weapon["essenceTermIds"] or []:
            check(term in gems["terms"], k + ": essence term")
        for skill in weapon["weaponSkillList"]:
            check(skill in weapon_skills or skill in coverage["missingWeaponSkillPatches"], k + ": weapon skill")
    for preset in gems["presets"].values():
        check(all(t["termId"] in gems["terms"] for t in preset["termList"]), "Unknown preset term")
    read_set_skills = read("set-skills")
    for s in sets.values():
        for tier in s["list"]:
            if tier.get("skillID"):
                check(tier["skillID"] in read_set_skills or tier["skillID"] in coverage["missingSetSkillPatches"],
                      tier["skillID"])
    def rank9(operator, label):
        op = read("operators/" + operator)
        combo = next(s for s in op["reference"]["skills"] if s["type"] == "Combo Skill")
        return next(r["values"][8] for r in combo["stats"] if r["label"] == label)

    yvonne, camille = "chr_0017_yvonne", "chr_0033_camille"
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

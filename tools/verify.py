"""Validate file integrity, foreign keys, action ordering and pilot mechanics."""

import hashlib
import json
import math
from pathlib import Path
import sys


def check(condition, message):
    if not condition:
        raise ValueError(message)


def verify_combat(read, manifest):
    rules, targets, pilots = (read("combat/" + name) for name in ("rules", "targets", "pilots"))
    check(rules["gameVersion"] == manifest["gameVersion"], "Combat rules belong to a different release")
    check(set(pilots) == {op for p in rules["parties"].values() for op in p["members"]}, "Pilot roster")
    for preset in rules["parties"].values():
        check(len(set(preset["members"])) == 4 and preset["driver"] in preset["members"], "Invalid pilot party")
        for phase in ("opening", "branches"):
            for step in preset["rotation"][phase]:
                check(step["actor"] in preset["members"] and step["action"] in ("battle", "combo", "ultimate", "basicChain")
                      and step["when"], "Invalid pilot rotation")
        gear_test = preset["gearTest"]
        gear = read("gear")
        check({gear[k]["partType"] for k in gear_test["pieces"]} == {0, 1, 2} and
              all(gear[k]["suitID"] == gear_test["set"] for k in gear_test["pieces"]) and
              read("gear-sets")[gear_test["set"]]["list"][0]["equipCnt"] == len(gear_test["pieces"]),
              "Invalid gear threshold fixture")
    check(manifest["counts"]["targetProfiles"] == len(targets), "Target count")
    check({"Skill Points", "Ultimate Energy", "Damage calculation", "Arts Reaction", "Stagger"} <=
          read("combat/mechanics-sources").keys(), "Missing mechanics evidence")
    boss = targets["eny_0051_rodin"]
    check(boss["staggerGauge"] == 280 and boss["finisherSp"] == 100 and
          boss["clientResistancePoints"].get("Heat") == 0, "Reference target mismatch")
    check(boss["clientMaxHpAt90"] == 2292909, "Level 90 Rhodagn Max HP mismatch")
    check(all(x == 100 for x in boss["referenceDefenseSamples"]), "Reference defense mismatch")
    attrs = rules["damage"]["levelAttributes"]
    for owner, record in pilots.items():
        for row in read("operators/" + owner)["levels"]:
            for attr, divisor in ((attrs["physicalStatus"], 392), (attrs["artsBurstReactionShatter"], 196)):
                check(math.isclose(row["attributes"][attr], 1 + (row["level"] - 1) / divisor,
                                   abs_tol=0.00001), owner + ": level coefficient")
        check(set(record["unresolvedLiteralBuffIds"]) <= set(read("coverage")["unresolvedLiteralBuffIds"]),
              owner + ": inconsistent unresolved references")
    camille, wolf, laevat = "chr_0033_camille", "chr_0006_wolfgd", "chr_0016_laevat"
    def events(owner, suffix):
        return read("actions/" + owner)[owner + "_" + suffix]["events"]
    for owner, frame, hit_suffix in ((camille, 12, "normal_skill_projhit"),
                                     (wolf, 23, "normal_skill_projhit_FireSpellInfiction")):
        check(any(e["type"] == "LaunchProjectile" and e["startFrame"] == frame
                  and e["parameters"].get("projectileSkillId") == owner + "_" + hit_suffix
                  for e in events(owner, "normal_skill")), owner + ": projectile callback")
    check(any(e["type"] == "SpellInfliction" and e["parameters"].get("inflictionType") == 0
              for e in events(camille, "normal_skill_abilityrange_first")), "Camille Heat event")
    check(any(e["type"] == "CheckBuffStackNumAdvanced" and e["startFrame"] == 0 and
              "buff_chr_0016_laevat_energy" in e["parameters"].get("buffSettings", {}).get("buffIdList", []) and
              e["parameters"]["value"]["value"] == 4 for e in events(laevat, "normal_skill")),
          "Missing four-stack cast check")
    check(any(e["type"] == "ObtainCostAction" and e["startFrame"] == 47 and
              e["parameters"]["costValue"].get("blackboardKey") == "atb" for e in events(camille, "combo_skill")),
          "Camille SP frame anchor")
    cases = rules["acceptance"]
    def board(owner):
        sid = pilots[owner]["skills"]["combo"]["id"]
        sk = read("skills/" + owner)[sid]
        row = {**sk["common"], **next(r for r in sk["ranks"] if r["level"] == rules["baseline"]["skillRank"])}
        return {p["key"]: p["value"] for p in row["blackboard"]}
    sample = cases["camilleNeutral"]
    c = board(camille)
    unit = sample["attack"] * 100 / (100 + sample["defense"])
    hits = [unit * c[k] for k in ("atk_scale_1_1", "atk_scale_1_2", "atk_scale_1_3")]
    check(all(math.isclose(a, b, abs_tol=0.001) for a, b in zip(hits, sample["expectedPerHit"], strict=True))
          and math.isclose(sum(hits), sample["total"], abs_tol=0.001), "Camille damage fixture")
    sample = cases["yvonneNeutral"]
    y = board("chr_0017_yvonne")
    unit = sample["attack"] * 100 / (100 + sample["defense"])
    check(y["maxcnt"] == sample["tickCount"] and math.isclose(unit * y["atk_scale_tick"], sample["tick"], abs_tol=0.001)
          and math.isclose(unit * y["atk_scale_boom"], sample["explosion"], abs_tol=0.001)
          and sample["tickCount"] * sample["tick"] + sample["explosion"] == sample["total"], "Yvonne damage fixture")
    measured = cases["measuredCombustionRatio"]
    ratios = rules["status"]["damageRatiosByConsumedStacks"]["combustionPerSecond"]
    check(math.isclose(ratios[-1] / ratios[0], measured["fourStackHit"] / measured["oneStackHit"],
                       rel_tol=measured["relativeTolerance"]), "Measured Combustion ratio")
    measured = cases["measuredRegen"]
    frames = rules["sp"]["perSegment"] / rules["sp"]["regenPerWorldSecond"] * measured["fps"]
    check(abs(frames - measured["framesPer100Sp"]) <= measured["toleranceFrames"], "Measured regen")
    sample = cases["neutralCrit"]
    plain = sample["attack"] * sample["ratio"] * 100 / (100 + sample["defense"])
    critical = plain * (1 + sample["critBonus"])
    check((plain, critical, plain + (critical - plain) * sample["critChance"]) ==
          (sample["nonCrit"], sample["crit"], sample["expected"]), "Critical expectation")
    sp, energy = cases["spWait"], cases["eligibleEnergy"]
    check((sp["cost"] - sp["start"]) / rules["sp"]["regenPerWorldSecond"] == sp["secondsAtBaseRate"]
          and sp["start"] + c["atb"] == sp["cost"] and math.isclose(energy["eligibleSp"] / 100 *
          rules["ultimate"]["baselineEnergyPer100EligibleSp"] * (1 + energy["receiverEfficiencyBonus"]),
          energy["expected"]), "Resource fixtures")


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
    verify_combat(read, manifest)
    print("Verified", len(manifest["sha256"]), "files and localized roster, references, ranks and frames.")


if __name__ == "__main__":
    verify(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "data")

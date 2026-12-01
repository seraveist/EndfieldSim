"""Build immutable, localized foundation data from two pinned Git trees (Python 3.10+)."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from combat_data import pilot_operators, target_profiles, yvonne_basic_timing
from effects import buff_ids, collect_buffs, equipment_effects
from frames import read_actions

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "sources.lock.json").read_bytes())
TABLES = """CharacterTable CharacterPotentialTable PotentialTalentEffectTable CharGrowthTable
CharTypeTable CharProfessionTable WeaponBasicTable WeaponUpgradeTemplateTable
WeaponBreakThroughTemplateTable WeaponTalentTemplateTable GemTagKeyToWeaponTable
GemTable GemTagIdTable GemPresetTable GemEnhanceTable EquipTable EquipSuitTable
SkillPatchTable ItemTable UseItemTable AttributeMetaTable AttributeShowConfigTable I18nTextTable_KR
I18nTextTable_EN CharBreakStageTable BattleConst EnemyAttributeTemplateTable EnemyTable""".split()
SHARED = "chr_9000_endmin"


def checkout(source, patterns, cache):
    spec = LOCK[source]
    target = cache / source / spec["commit"]
    target.mkdir(parents=True, exist_ok=True)

    def git(*args, stdin=None, capture=False):
        return subprocess.run(["git", *args], cwd=target, input=stdin, text=True,
                              check=True, stdout=subprocess.PIPE if capture else None)

    if not (target / ".git").exists():
        git("init", "-q")
        git("remote", "add", "origin", "https://github.com/" + spec["repository"] + ".git")
        git("config", "remote.origin.promisor", "true")
        git("config", "remote.origin.partialclonefilter", "blob:none")
    git("sparse-checkout", "set", "--no-cone", "--stdin", stdin="\n".join(patterns) + "\n")
    if subprocess.run(["git", "cat-file", "-e", spec["commit"] + "^{commit}"], cwd=target,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        git("fetch", "-q", "--filter=blob:none", "--depth=1", "origin", spec["commit"])
    git("checkout", "-q", "--detach", spec["commit"])
    if git("rev-parse", "HEAD", capture=True).stdout.strip() != spec["commit"]:
        raise ValueError("Wrong source revision: " + source)
    return target


def load(path):
    return json.loads(path.read_bytes())


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, allow_nan=False, sort_keys=True,
                               separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


class Localizer:
    def __init__(self, folder):
        self.tables = {lang: load(folder / f"I18nTextTable_{suffix}.json")
                       for lang, suffix in (("ko", "KR"), ("en", "EN"))}

    def convert(self, obj):
        if isinstance(obj, list):
            return [self.convert(x) for x in obj]
        if isinstance(obj, dict):
            if set(obj) == {"id", "text"} and isinstance(obj["id"], int):
                key = str(obj["id"])
                return {"textId": key, **{lang: table.get(key) for lang, table in self.tables.items()},
                        **({"sourceText": obj["text"]} if obj["text"] else {})}
            return {k: self.convert(v) for k, v in obj.items()}
        if isinstance(obj, int) and abs(obj) > 2**53 - 1:
            return str(obj)
        return obj


def select(row, fields):
    return {key: row[key] for key in fields.split() if key in row}


def owner_of(key):
    match = re.match(r"chr_\d+_[a-z0-9]+", key)
    return match[0] if match else None


def ranks(bundle, loc):
    # Factor repeated properties without changing any rank-specific field.
    rows = sorted(bundle["SkillPatchDataBundle"], key=lambda row: row["level"])
    if not rows:
        return {"common": {}, "ranks": []}
    common = {k: v for k, v in rows[0].items() if k != "level" and
              all(k in row and row[k] == v for row in rows[1:])}
    return {"common": loc.convert(common),
            "ranks": [loc.convert({k: v for k, v in row.items() if k not in common}) for row in rows]}


def build(client, reference, out):
    tbl = client / "TableCfg"
    ref = reference / "data/endfield"
    loc = Localizer(tbl)

    def table(name):
        return load(tbl / (name + ".json"))

    items = table("ItemTable")
    patches = table("SkillPatchTable")
    characters = table("CharacterTable")
    potentials = table("CharacterPotentialTable")
    growth = table("CharGrowthTable")
    effects = table("PotentialTalentEffectTable")
    operators = sorted((characters.keys() & potentials.keys()) - {SHARED})
    owners = {*operators, SHARED}
    if not operators:
        raise ValueError("Empty playable character roster")
    frames = read_actions(client / "Json/SkillData", owners)
    reference_ops = {v["id"]: v for v in load(ref / "operators.json").values() if v.get("id")}
    timing = load(ref / "basic_attacks.json")
    timing_by_id = {v["id"]: v for v in timing["operators"].values()}
    yvonne = "chr_0017_yvonne"
    timing_by_id[yvonne] = yvonne_basic_timing(timing_by_id[yvonne], frames[yvonne])
    # Both playable forms may share the Endministrator reference timing profile.
    admin_timing = next((v for k, v in timing["operators"].items() if k == "Endministrator"), None)
    native_skills = {key: {} for key in owners}
    for key, bundle in patches.items():
        owner = owner_of(key)
        if owner in owners:
            native_skills[owner][key] = ranks(bundle, loc)
    operator_index = {}
    coverage = {}
    for key in sorted(owners):
        native = frames.get(key, {})
        write(out / "actions" / (key + ".json"), loc.convert(native))
        write(out / "skills" / (key + ".json"), native_skills[key])
        if key == SHARED:
            continue
        char = characters[key]
        by_level = []
        for entry in char.get("attributes", []):
            attrs = {str(a["attrType"]): a["attrValue"] for a in entry["Attribute"]["attrs"]}
            if 1 <= attrs["0"] <= 90:
                by_level.append({"level": int(attrs["0"]), "breakStage": entry["breakStage"],
                                 "attributes": attrs})
        by_level.sort(key=lambda row: (row["level"], row["breakStage"]))
        reference_op = reference_ops.get(key, {})
        is_admin = key in ("chr_0002_endminm", "chr_0003_endminf")
        profile = timing_by_id.get(key) or (admin_timing if is_admin else None)
        operator_index[key] = loc.convert(select(char, "name engName rarity profession charTypeId "
            "mainAttrType subAttrType weaponType defaultWeaponId"))
        detail = {"levels": by_level, "potential": loc.convert(potentials[key]),
                  "growth": loc.convert(growth.get(key)),
                  "effectIds": sorted(k for k in effects if owner_of(k) == key or
                                      (is_admin and owner_of(k) == SHARED)),
                  "skillAndActionOwners": [key, SHARED] if is_admin else [key],
                  "reference": select(reference_op, "name source talents potentials skills"),
                  "timingProfile": profile}
        write(out / "operators" / (key + ".json"), detail)
        coverage[key] = {"name": operator_index[key].get("name"), "levelRows": len(by_level),
                         "clientSkillPatches": len(native_skills[key]), "clientActionFiles": len(native),
                         "referenceSkillForms": len(reference_op.get("skills", [])),
                         "timingProfile": profile is not None,
                         "timingCaveat": profile.get("uncertain") if profile else None,
                         "explicitReferenceHitLists": sorted((profile or {}).get("skillHits", {}))}
    write(out / "operators.json", operator_index)
    talent_effects = {k: v for k, v in effects.items() if owner_of(k) in owners}
    write(out / "potential-and-talent-effects.json", loc.convert(talent_effects))

    weapons = table("WeaponBasicTable")
    tags = table("GemTagIdTable")
    gem_terms = table("GemTable")
    gems_by_weapon = {}
    for combination, row in table("GemTagKeyToWeaponTable").items():
        terms = [tags[tag] for tag in combination.split("+")]
        for weapon_id in row["list"]:
            if weapon_id in gems_by_weapon and gems_by_weapon[weapon_id] != terms:
                raise ValueError("Conflicting weapon terms: " + weapon_id)
            gems_by_weapon[weapon_id] = terms
    weapon_skills = set()
    for key, w in weapons.items():
        w["name"] = items.get(key, {}).get("name") or w.get("engName")
        skill_terms = []
        for skill_id in w["weaponSkillList"]:
            rows = patches.get(skill_id, {}).get("SkillPatchDataBundle", [])
            rank_terms = {tags.get(str(row.get("tagId"))) for row in rows}
            skill_terms.append(rank_terms.pop() if len(rank_terms) == 1 else None)
        by_skill = skill_terms if skill_terms and all(skill_terms) else None
        by_combination = gems_by_weapon.get(key)
        if by_combination and by_skill and by_combination != by_skill:
            raise ValueError("Weapon and skill essence tags disagree: " + key)
        w["essenceTermIds"] = by_combination or by_skill
        w["essenceTermSource"] = ("GemTagKeyToWeaponTable" if by_combination else
                                  "weaponSkillTags" if by_skill else None)
        weapon_skills.update(w["weaponSkillList"])
    write(out / "weapons.json", loc.convert(weapons))
    write(out / "weapon-skills.json", {key: ranks(patches[key], loc)
          for key in sorted(weapon_skills) if key in patches})
    write(out / "weapon-growth.json", loc.convert({"attack": table("WeaponUpgradeTemplateTable"),
          "breakthrough": table("WeaponBreakThroughTemplateTable"), "potential": table("WeaponTalentTemplateTable")}))
    write(out / "essences.json", loc.convert({"terms": gem_terms, "presets": table("GemPresetTable"),
          "enhance": table("GemEnhanceTable")}))

    gear = table("EquipTable")
    sets = table("EquipSuitTable")
    for key, piece in gear.items():
        piece["name"] = items.get(key, {}).get("name")
    set_skill_ids = {tier["skillID"] for s in sets.values() for tier in s["list"] if tier.get("skillID")}
    write(out / "gear.json", loc.convert(gear))
    write(out / "gear-sets.json", loc.convert(sets))
    write(out / "set-skills.json", {key: ranks(patches[key], loc) for key in sorted(set_skill_ids) if key in patches})
    equipment_skill_ids = weapon_skills | set_skill_ids
    equipment = equipment_effects(client / "Json/SkillData", equipment_skill_ids)
    write(out / "equipment-effects.json", loc.convert(equipment))
    roots = set(buff_ids(equipment)) | set(buff_ids(talent_effects))
    for native in frames.values():
        for action in native.values():
            roots.update(action["referencedBuffIds"])
    buff_index, buff_groups, missing_buffs = collect_buffs(client / "Json/BuffData", roots)
    write(out / "buffs" / "index.json", buff_index)
    for group, rows in buff_groups.items():
        write(out / "buffs" / (group + ".json"), loc.convert(rows))
    write(out / "attributes.json", loc.convert({"definitions": table("AttributeMetaTable"),
          "display": table("AttributeShowConfigTable"), "elements": table("CharTypeTable"),
          "professions": table("CharProfessionTable"), "battleConstants": table("BattleConst"),
          "operatorBreakStages": table("CharBreakStageTable")}))
    write(out / "coverage.json", {"operators": coverage,
          "missingWeaponSkillPatches": sorted(weapon_skills - patches.keys()),
          "missingSetSkillPatches": sorted(set_skill_ids - patches.keys()),
          "weaponsWithoutEssenceTerms": sorted(k for k, w in weapons.items() if not w["essenceTermIds"]),
          "missingEquipmentEffectFiles": sorted(equipment_skill_ids - equipment.keys()),
          "unresolvedLiteralBuffIds": missing_buffs})
    rules = load(ROOT / "tools/sources/first-release-rules.json")
    food_id = "item_corp3_animal_1"
    stew = table("UseItemTable")[food_id]
    food_buffs = {action["buffBBData"]["buffId"]: next(v["value"] for v in action["buffBBData"]["blackboard"]
                                                      if v["key"] == "value") for action in stew["useActions"]}
    rules["precombatFoods"] = {food_id: {"seconds": stew["duration"], "flatAttack": food_buffs["buff_common_atk_buff_potion_2"],
                                         "critRate": food_buffs["buff_common_ctr_buff_potion_1"]}}
    if rules["gameVersion"] != LOCK["gameVersion"]:
        raise ValueError("Review combat rules for the new client version")
    targets = target_profiles(load(ref / "enemies.json"), table("EnemyTable"), table("EnemyAttributeTemplateTable"))
    pilots = pilot_operators(rules, operator_index, native_skills, frames, talent_effects, weapons,
                            equipment, buff_groups, timing_by_id, sets)
    write(out / "combat/rules.json", rules)
    write(out / "combat/targets.json", targets)
    write(out / "combat/pilots.json", pilots)
    write(out / "combat/mechanics-sources.json", {name: page["source"] for name, page in
          load(ref / "mechanics.json").items() if page.get("source")})
    counts = {"targetProfiles": len(targets), "pilotOperators": len(pilots), "operatorForms": len(operators), "weapons": len(weapons), "gear": len(gear),
              "sets": len(sets), "essenceTerms": len(gem_terms), "weaponSkills": len(weapon_skills & patches.keys()),
              "clientOperatorSkillPatches": sum(map(len, native_skills.values())),
              "clientActionFiles": sum(map(len, frames.values())), "clientEquipmentEffects": len(equipment),
              "referencedBuffDefinitions": len(buff_index)}
    manifest = {**LOCK, "timingSource": timing["meta"], "counts": counts,
                "sha256": {p.relative_to(out).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                           for p in sorted(out.rglob("*.json"))}}
    write(out / "manifest.json", manifest)
    print(json.dumps(counts))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".source-cache")
    parser.add_argument("--out", type=Path, default=ROOT / "data")
    args = parser.parse_args()
    source = checkout("client", [f"/TableCfg/{name}.json" for name in TABLES] +
                      ["/Json/SkillData/*chr_*.json", "/Json/SkillData/*wpn*.json",
                       "/Json/SkillData/*equipsuit*.json", "/Json/BuffData/*.json"], args.cache.resolve())
    reference = checkout("reference", ["/data/endfield/operators.json", "/data/endfield/basic_attacks.json",
                         "/data/endfield/enemies.json", "/data/endfield/mechanics.json"],
                         args.cache.resolve())
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as temp:
        stage = Path(temp) / "data"
        build(source, reference, stage)
        from verify import verify
        verify(stage)
        args.out.mkdir(parents=True, exist_ok=True)
        old_manifest = args.out / "manifest.json"
        old_paths = set(load(old_manifest)["sha256"]) if old_manifest.exists() else set()
        shutil.copytree(stage, args.out, dirs_exist_ok=True)
        for name in old_paths - load(stage / "manifest.json")["sha256"].keys():
            stale = (args.out / name).resolve()
            if stale.is_relative_to(args.out.resolve()) and stale.is_file():
                stale.unlink()


if __name__ == "__main__":
    main()

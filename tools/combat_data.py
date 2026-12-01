"""Assemble target and pilot reference data from the same pinned sources as the roster."""

from effects import buff_ids

RESISTANCE_FIELDS = {"Physical": "physicalResistance", "Heat": "fireResistance",
                     "Cryo": "crystResistance", "Electric": "pulseResistance",
                     "Nature": "naturalResistance"}


def yvonne_basic_timing(profile, actions):
    """Build the ordinary route separately from the talent-gated shortcut."""
    owner = profile["id"]
    steps, hits = [], []
    for index in range(1, 6):
        action = actions[f"{owner}_attack{index}"]
        events = action["events"]
        if index < 5:
            next_skill = f"{owner}_attack{index+1}"
            frames = [e["startFrame"] for e in events if e["type"] == "AllowNextSkillAction"
                      and not e["conditionalOrNested"] and next_skill in e["parameters"]["allowedSkillIdList"]]
            release = min(frames)
            hit_frames = [e["startFrame"] for e in events if e["type"] == "LaunchProjectile"]
        else:
            release = action["exclusiveFrame"]
            hit_frames = sorted({e["startFrame"] for e in events if e["type"] == "DamageAction"})
        hits.append([round((sum(steps) + frame) / 30, 4) for frame in hit_frames])
        steps.append(release + 1)
    return {**profile, "basicStepFrames": steps, "chainHits": hits, "finalStrikeHit": hits[-1][-1],
            "sequenceSeconds": round(sum(steps) / 30, 4),
            "uncertain": "Client ordinary-route frames; projectile travel and player timing vary."}


def target_profiles(enemies, client_enemies, templates):
    result = {}
    for name, enemy in enemies.items():
        key = enemy["id"]
        if key in result:
            raise ValueError("Duplicate target ID: " + key)
        template_id = client_enemies.get(key, {}).get("attrTemplateId")
        template = templates.get(template_id, {})
        # Both single-target validation stages use level 90. Client types 0 and 1
        # identify the level and Max HP even when rows or attributes change order.
        level_stats = ({a["attrType"]: a["attrValue"] for a in row["attrs"]}
                       for row in template.get("levelDependentAttributes", []))
        max_hp_90 = next((row[1] for row in level_stats if row.get(0) == 90 and 1 in row), None)
        wiki_mult = enemy.get("resistances", {})
        native = {element: template[field] for element, field in RESISTANCE_FIELDS.items()
                  if field in template}
        mismatches = [e for e, value in native.items() if e in wiki_mult and
                      abs(1 - value / 100 - wiki_mult[e]) > 0.00001]
        result[key] = {"name": name, "templateId": template_id, "class": enemy.get("class"),
                       "reference": enemy.get("source"), "referenceDefenseSamples": enemy.get("def"),
                       "clientMaxHpAt90": max_hp_90, "clientResistancePoints": native, "referenceResistanceMultipliers": wiki_mult,
                       "disagreeingResistanceElements": sorted(mismatches),
                       "clientStaggerNodes": template.get("poiseKnotPctList"),
                       "staggerGauge": enemy.get("stagger_hp"), "staggerRecovery": enemy.get("stagger_recovery"),
                       "finisherMultiplier": enemy.get("finisher_multiplier"), "finisherSp": enemy.get("finisher_sp")}
    return result


def missing_references(roots, buffs):
    pending, visited, missing = list(roots), set(), set()
    while pending:
        key = pending.pop()
        if key in visited:
            continue
        visited.add(key)
        if key in buffs:
            pending.extend(buff_ids(buffs[key]))
        else:
            missing.add(key)
    return sorted(missing)


def pilot_operators(rules, operators, skills, actions, effects, weapons, equipment, groups, profiles, sets):
    buffs = {key: row for group in groups.values() for key, row in group.items()}
    result = {}
    rank = rules["baseline"]["skillRank"]
    for party in rules["parties"].values():
        for owner in party["members"]:
            op = operators[owner]
            profile = profiles[owner]
            selected = {}
            for slot, suffix in (("battle", "normal_skill"), ("combo", "combo_skill"), ("ultimate", "ultimate_skill")):
                skill_id = owner + "_" + suffix
                bundle = skills[owner][skill_id]
                row = {**bundle["common"], **next(r for r in bundle["ranks"] if r["level"] == rank)}
                selected[slot] = {"id": skill_id, "rank": rank, "costType": row["costType"],
                                  "cost": row["costValue"], "cooldownSeconds": row["coolDown"]}
            roots = {key for action in actions[owner].values() for key in action["referencedBuffIds"]}
            roots.update(buff_ids({k: v for k, v in effects.items() if k.startswith(owner + "_")}))
            checked_weapons = [op["defaultWeaponId"]]
            if owner == party["driver"]:
                checked_weapons.append(party["weaponTest"])
            by_source = {"operator": missing_references(roots, buffs)}
            for key in checked_weapons:
                direct = buff_ids([equipment[sid] for sid in weapons[key]["weaponSkillList"]])
                by_source[key] = missing_references(direct, buffs)
            if owner == party["driver"]:
                set_id = party["gearTest"]["set"]
                direct = buff_ids([equipment[tier["skillID"]] for tier in sets[set_id]["list"] if tier.get("skillID")])
                by_source[set_id] = missing_references(direct, buffs)
            missing = sorted({k for ids in by_source.values() for k in ids})
            result[owner] = {"name": op["name"]["ko"], "skills": selected, "defaultWeapon": op["defaultWeaponId"],
                             "checkedWeapons": checked_weapons, "finalStrikeSp": profile.get("finalStrikeSp"),
                             "explicitSkillHitLists": sorted(profile.get("skillHits", {})),
                             "timingCaveat": profile.get("uncertain"), "missingLiteralBuffIdsBySource": by_source,
                             "unresolvedLiteralBuffIds": missing}
    return result

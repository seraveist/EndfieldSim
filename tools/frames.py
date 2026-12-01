"""Export source-frame anchors. A spawn, shot or callback is not an impact."""

from collections import defaultdict
import json
import re

from effects import buff_ids


def action_type(node):
    return node.get("$type", "").split("+")[0].split(".")[-1]


EVENT_TYPES = {
    "DamageAction", "LaunchProjectile", "SpawnAbilityEntity", "AllowNextSkillAction",
    "HitStopAction", "TimeDilationAction", "ObtainCostAction", "UltimateTimeAction",
    "CreateBuffAction", "SpellInfliction", "ComboCacheAction", "HideUIAction",
    "CheckBuffStackNum", "CheckBuffStackNumAdvanced", "FinishBuffAction",
}
PARAMETERS = {
    "allowedSkillIdList", "abilityEntitySkillId", "abilityEntityId", "projectileId",
    "buffId", "duration", "affectType", "curveKey", "timeScale", "costType", "costValue",
    "influenceSkillCdTime", "useTimeScaleForSkillCdTick", "assignPairs", "projectileSkillId",
    "inflictionType", "isExtra", "serverActionIndex", "buffIds",
}


def markers(node, path=(), guarded=False):
    if isinstance(node, list):
        for i, value in enumerate(node):
            yield from markers(value, (*path, str(i)), guarded)
        return
    if not isinstance(node, dict) or node.get("isEnable") is False:
        return
    guarded = guarded or bool(node.get("onlyExecuteWhenSourceIsGuard")
                              or node.get("onlyExecuteWhenSourceIsMainChar"))
    kind = action_type(node)
    if kind in EVENT_TYPES:
        mark = {"type": kind, "path": "/".join(path), "conditionalOrNested": guarded,
                "parameters": {k: v for k, v in node.items() if k in PARAMETERS}}
        if kind in ("CheckBuffStackNum", "CheckBuffStackNumAdvanced"):
            for key in ("buffSettings", "buffId", "value", "compareType", "buffStackNumType"):
                if key in node:
                    mark["parameters"][key] = node[key]
        if kind == "CreateBuffAction":
            mark["parameters"]["buffs"] = [
                {k: v for k, v in buff.items() if k in ("buffId", "buffIdKey", "readIdFromBlackboard")}
                for buff in (node.get("buffs") or [])]
        if kind == "DamageAction":
            mark["damageUnits"] = [
                {k: v for k, v in unit.items() if k in
                 ("atkScale", "damageType", "damageDecorateMask", "costDataList",
                  "damageSource", "damageAttribute", "atkCalculation", "damageScale")}
                for unit in node.get("damageUnits", [])]
        yield mark
    for key, value in node.items():
        if isinstance(value, (list, dict)):
            # Anything inside another action may depend on its runtime outcome.
            yield from markers(value, (*path, key), guarded or bool(kind))


def read_actions(folder, owners):
    by_owner = defaultdict(dict)
    for file in sorted(folder.glob("*.json")):
        match = re.search(r"chr_\d+_[A-Za-z0-9]+", file.stem)
        if not match or match[0] not in owners:
            continue
        raw = json.loads(file.read_bytes())
        groups = raw.get("actionGroupData") or {}
        events = []
        for n, segment in enumerate(groups.get("timelineActions") or []):
            for mark in markers(segment.get("_sequenceActionData", {})):
                mark.update(startFrame=segment["_startFrame"], endFrame=segment["_endFrame"],
                            segment=n)
                events.append(mark)
        skill = {k: raw[k] for k in ("skillId", "durationFrame", "exclusiveFrame",
                 "aiExclusiveFrame", "useAIExclusiveFrame", "dontInterruptCombo",
                 "castData", "blackboard", "buffs", "toggleBuffs", "cardAttributeModifier",
                 "skillSpecification", "skillTags") if k in raw}
        if groups.get("passiveEventActions"):
            skill["passiveEventActions"] = groups["passiveEventActions"]
        skill["referencedBuffIds"] = sorted(set(buff_ids(raw)))
        skill["events"] = sorted(events, key=lambda e: (e["startFrame"], e["segment"]))
        by_owner[match[0]][file.stem] = skill
    return by_owner

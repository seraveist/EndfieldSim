"""Follow literal buff references from the skills and talents in the snapshot."""

from collections import defaultdict
import json
import re


def buff_ids(node):
    if isinstance(node, list):
        for value in node:
            yield from buff_ids(value)
    elif isinstance(node, dict):
        for key, value in node.items():
            if key.lower() in ("buffid", "buffids", "buffidlist", "smarttargetbuffids"):
                values = value if isinstance(value, list) else [value]
                yield from (v for v in values if isinstance(v, str) and v)
            if isinstance(value, (list, dict)):
                yield from buff_ids(value)


def equipment_effects(folder, skills):
    result = {}
    for key in sorted(skills):
        path = folder / (key + ".json")
        if path.is_file():
            raw = json.loads(path.read_bytes())
            result[key] = {k: raw[k] for k in ("skillId", "buffs", "toggleBuffs", "blackboard",
                           "cardAttributeModifier", "actionGroupData", "skillTags") if k in raw}
    return result


def collect_buffs(folder, roots):
    files = {p.stem: p for p in folder.glob("*.json")}
    pending = set(roots)
    index, missing = {}, set()
    groups = defaultdict(dict)
    while pending:
        key = pending.pop()
        if key in index or key in missing:
            continue
        if key not in files:
            missing.add(key)
            continue
        row = json.loads(files[key].read_bytes())
        owner = re.search(r"chr_\d+_[a-zA-Z0-9]+", key)
        if owner:
            group = owner[0]
        elif "wpn" in key:
            group = "weapons"
        elif "equipsuit" in key:
            group = "gear-sets"
        else:
            group = "shared"
        index[key] = group
        groups[group][key] = row
        pending.update(buff_ids(row))
    return index, groups, sorted(missing)

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {defaultBuild, expectedDamage, loadModel, sheet, skillRow, weaponSlots} from '../model.mjs';
import {simulate} from '../engine.mjs';
import {checkRossiCycle} from './rossi-cycle.mjs';

const readData = async path => JSON.parse(await readFile(new URL('../../data/'+path+'.json', import.meta.url)));
const model = await loadModel(readData,{includeRossiParty:true});
const boss = 'eny_0051_rodin';
const rossi = 'chr_0028_wulfa', tang = 'chr_0027_tangtang', gil = 'chr_0013_aglina';
const zhuang = 'chr_0030_zhuangfy', antal = 'chr_0023_antal', arc = 'chr_0007_ikut', perlica = 'chr_0004_pelica';
const sum = values => values.reduce((a,b) => a+b, 0);
const round = Math.round;
const pct = (value, actual) => +(100*(value/actual-1)).toFixed(2);

const rawDirectory=process.argv[2];
const snapshot=rawDirectory ? null : JSON.parse(gunzipSync(await readFile(new URL('fixtures/rodin-party-records.json.gz',import.meta.url))));

async function readSource(id,hasExport) {
  if (snapshot) return snapshot[id];
  const html=await readFile(join(rawDirectory,id+'.html'),'utf8');
  const flight=[...html.matchAll(/self\.__next_f\.push\((\[1,.*?\])\)<\/script>/gs)]
    .map(match=>JSON.parse(match[1])[1]).join('');
  const line=flight.split('\n').find(row=>row.includes('"detail":{"battle"'));
  assert.ok(line,'Expected a public battle detail in '+id);
  const {detail}=JSON.parse(line.slice(line.indexOf(':')+1)).at(-1);
  const exported=hasExport ? JSON.parse(await readFile(join(rawDirectory,id+'-export.json'),'utf8')) : null;
  return {detail,exported};
}

async function record(id, hasExport) {
  const name='btl_upload_'+id;
  const {detail,exported}=await readSource(id,hasExport);
  const {battle, participants, timelineEvents} = detail;
  const hits = timelineEvents.filter(e => e.laneType==='skill' && e.value>0).sort((a,b) => a.tsMsFromStart-b.tsMsFromStart);
  assert.equal(battle.id, name);
  assert.equal(battle.bossKey, boss);
  assert.ok(hits.every(e => e.targetCharacterKey===boss && e.tsMsFromStart<=battle.durationMs));
  assert.equal(sum(hits.map(e => e.value)), battle.totalDamage);
  const roster = participants.map(p => p.characterKey).sort();
  const isRossi = roster.includes(rossi);
  assert.deepEqual(roster, (isRossi ? [rossi,gil,tang,perlica] : [zhuang,antal,arc,perlica]).sort());
  for (const p of participants) assert.equal(sum(hits.filter(e => e.sourceCharacterKey===p.characterKey).map(e => e.value)), p.totalDamage);
  if (exported) {
    assert.equal(exported.battleId, name);
    assert.equal(exported.durationMs, battle.durationMs);
    assert.deepEqual(exported.roster.map(r => r.characterKey).sort(), roster);
  }
  console.log('\n',id, {durationMs:battle.durationMs, total:battle.totalDamage, hits:hits.length,
    supportedDamage:sum(participants.filter(p => model.ops[p.characterKey]).map(p => p.totalDamage)),
    damage:Object.fromEntries(participants.map(p => [p.characterKey,p.totalDamage]))});
  return {hits, detail, exported, isRossi};
}

function buildFor(row, weaponLevel=row.weapon.weaponLevel, m=model) {
  const id=row.characterKey, weapon=row.weapon;
  const ranks=Object.fromEntries(row.skills.map(s => [s.skillKey,s.level]));
  const equips=[1,0,2,3].map(slot => row.equips.find(e => e.slot===slot));
  const build={...defaultBuild(m,id), level:row.characterLevel, potential:row.characterPotential,
    weapon:weapon.weaponTemplate, weaponLevel, weaponStage:4, weaponPotential:weapon.weaponRefine-1,
    gear:equips.map(e => e.itemId), forge:equips.map(e => Object.fromEntries(e.stats
      .filter(s => /^sub\d+$/.test(s.slot) && s.level!==null).map(s => [+s.slot.slice(3),s.level]))),
    ranks:{basic:ranks[id+'_attack1'],battle:ranks[id+'_normal_skill'],ultimate:ranks[id+'_ultimate_skill'],combo:ranks[id+'_combo_skill']??ranks[id+'_combo_2_skill']}};
  const levels=Object.fromEntries(weapon.skills.map(s => [s.skillKey,s.level]));
  const stages=m.growth.breakthrough[m.weapons[build.weapon].breakthroughTemplateId].list;
  const maxLevel=Math.max(...m.growth.attack[m.weapons[build.weapon].levelTemplateId].list.map(r=>r.weaponLv));
  const feasible=stages.map((r,i)=>({i,low:r.breakthroughLv,high:stages[i+1]?.breakthroughLv??maxLevel}))
    .filter(({i,low,high})=>(weaponLevel==null||low<=weaponLevel&&weaponLevel<=high) &&
      weaponSlots(m,{...build,weaponStage:i}).every(s=>s.low<=levels[s.key] && levels[s.key]<=s.high));
  assert.ok(feasible.length,'No compatible weapon stage for '+id);
  const chosen=feasible.at(-1);
  build.weaponStage=chosen.i;
  build.weaponLevel=weaponLevel??chosen.high;
  build.essence=weaponSlots(m,build).map(s=>levels[s.key]-s.low);
  assert.ok(weaponSlots(m,build).every(s=>s.rank===levels[s.key]));
  return build;
}

async function recordedSheet(row, weaponLevel) {
  const id=row.characterKey, op=await readData('operators/'+id);
  const stage=Math.max(...op.levels.filter(l=>l.level===row.characterLevel).map(l=>l.breakStage));
  const level=op.levels.find(l=>l.level===row.characterLevel && l.breakStage===stage);
  // These foundation-only operators have no potential handling in sheet(). Apply flat core-stat nodes.
  for (const bundle of op.potential.potentialUnlockBundle.filter(p=>p.level<=row.characterPotential)) {
    for (const {attrModifier:a} of model.talentEffects[bundle.potentialEffectId].dataList) {
      if (id!==rossi && a.modifierType===5 && [39,40,41,42].includes(a.attrType)) level.attributes[a.attrType]+=a.attrValue;
    }
  }
  const local={...model,ops:{...model.ops,[id]:{...model.operators[id],...op,key:id.split('_').at(-1)}}};
  const build={...buildFor(row,weaponLevel,local),stage};
  return {...sheet(local,build),weaponLevel:build.weaponLevel,stage};
}

function isolate(builds, driver, actions) {
  const result=simulate(model,{members:builds,driver,duration:12,target:boss,defense:100,
    initialSp:200,charged:true,flight:.25,companionBasics:false,actions},{diagnoseHits:true});
  assert.ok(result.rows.every(r => r.valid));
  return result.rows;
}

function tangUltimate(rec) {
  const build=buildFor(rec.exported.roster.find(r => r.characterKey===tang));
  const observed=rec.hits.filter(e => e.eventKey===tang+'_ultimate_skill');
  const landing=rec.hits.find(e => e.eventKey===rossi+'_plunging_attack_end'
    && e.tsMsFromStart>=observed[0].tsMsFromStart && e.tsMsFromStart<=observed.at(-1).tsMsFromStart);
  const actions=[{id:'field',time:0,actor:tang,kind:'ultimate'}];
  // Use a supported ally for the external landing signal. Compare only the field owner's damage.
  if (landing) actions.push({id:'landing',kind:'dive',actor:gil,time:model.ops[tang].timingProfile.skillWindows.ULT.cutscene
    +(landing.tsMsFromStart-observed[0].tsMsFromStart)/1000});
  const [field]=isolate([build,defaultBuild(model,gil)],gil,actions);
  const hits=field.events.filter(e => e.damage && ['낙하 연계 파도','궁극기'].includes(e.label));
  assert.equal(hits.length,observed.length);
  const fieldSkill=skillRow(model.ops[tang].skills[tang+'_ultimate_skill'],build.ranks.ultimate).bb;
  assert.equal(-observed.at(-1).poiseDamage.value, landing?fieldSkill.poise3:fieldSkill.poise2);
  console.log('Tang field (isolated, no party buffs)',{dive:!!landing, recordedPackets:observed.length, modeledPackets:hits.length,
    recordedFinalPoise:-observed.at(-1).poiseDamage.value, modeledFinalRatio:hits.at(-1).ratio,
    recordedDamage:sum(observed.map(h=>h.value)), modeledDamage:round(sum(hits.map(h=>h.damage))),
    observedFinal:observed.at(-1).value, modeledFinal:round(hits.at(-1).damage)});
}

async function rossiOpening(rec) {
  const row=rec.exported.roster.find(r=>r.characterKey===rossi);
  const stats=await recordedSheet(row,row.weapon.weaponLevel);
  const first=rec.hits.find(h=>h.sourceCharacterKey===rossi);
  // Normal A4 has five damage frames before its alternate animation. A5 has one.
  const skills=await readData('skills/'+rossi), actions=await readData('actions/'+rossi);
  const move=actions[first.eventKey];
  assert.ok([rossi+'_attack4',rossi+'_attack5'].includes(first.eventKey));
  const chainWindow=move.events.find(e=>e.type==='AllowNextSkillAction')?.startFrame??move.exclusiveFrame;
  const attackFrames=move.events.filter(e=>e.type==='DamageAction' && e.startFrame<=chainWindow);
  const ratio=skillRow(skills[first.eventKey],row.skills.find(s=>s.skillKey===first.eventKey).level).bb.atk_scale/attackFrames.length;
  const hit=crit=>round(expectedDamage(stats.attack,ratio,100,0,crit,stats.attrs[10],(stats.attrs[50]??0)+(stats.attrs[17]??0)));
  assert.ok(Math.abs(hit(0)-first.value)<=1);
  console.log('Rossi opening from equipped stats',{stage:first.eventKey,components:attackFrames.length,normal:hit(0),critical:hit(1),recorded:first.value});
}

async function rossiUltimate(rec) {
  const row=rec.exported.roster.find(r => r.characterKey===rossi), key=rossi+'_ultimate_skill';
  const skills=await readData('skills/'+rossi);
  const native=k=>skillRow(skills[k],row.skills.find(s=>s.skillKey===k).level).bb;
  const bb=native(key), combo=native(rossi+'_combo_3_skill');
  const stats=await recordedSheet(row,row.weapon.weaponLevel);
  const thrusts=round(bb.display_atk_scale_1_max/bb.atk_scale_1);
  const casts=rec.exported.casts.filter(c => c.skillKey===key);
  for (const [index,cast] of casts.entries()) {
    const hits=rec.hits.filter(e=>e.eventKey===key && e.tsMsFromStart>=cast.tsMsFromStart
      && e.tsMsFromStart<(casts[index+1]?.tsMsFromStart??Infinity));
    const counts=new Map();
    for (const hit of hits.slice(0,thrusts)) counts.set(hit.value,1+(counts.get(hit.value)??0));
    const [modal,n]=[...counts].sort((a,b)=>b[1]-a[1])[0];
    // Same damage branch and common modifiers as the most frequent opening thrust.
    if (counts.size===2) {
      const [low,high]=[...counts.keys()].sort((a,b)=>a-b);
      const multiplier=1+stats.attrs[10]+combo.crit_damage_increase_rate+bb.crit_damage_up_to_bleed;
      console.log('Rossi two stable thrust bands',{normalBand:low,upperBand:high,observedRatio:high/low,
        clientCritFactorWithCombo:multiplier,upperBandHits:counts.get(high)});
    }
    const cut=hits.slice(thrusts,thrusts+2);
    assert.equal(cut.length,2);
    const predicted=[bb.atk_scale_2,bb.atk_scale_3].map(scale=>round(modal*scale/bb.atk_scale_1));
    console.log('Rossi ultimate',{cast:cast.tsMsFromStart, thrusts, modal, frequency:n, heat:hits.every(h=>h.damageElement==='fire'),
      expectedCuts:predicted, recordedCuts:cut.map(h=>h.value), cutGapMs:cut[1].tsMsFromStart-cut[0].tsMsFromStart,
      kill:cut[1]===rec.hits.at(-1), additionalPackets:hits.length-thrusts-2});
  }
}

function ampAt(intervals, time) {
  // The report may duplicate a single Antal buff row at the same instant.
  return Math.max(0,...intervals.filter(r=>r.startTsMsFromStart<=time && time<r.startTsMsFromStart+r.durationMs)
    .flatMap(r=>r.effects.filter(e=>e.zone==='amp' && e.element==='pulse').map(e=>e.rate)));
}

async function zhuangBattle(rec) {
  const key=zhuang+'_normal_skill_ult';
  const row=rec.exported?.roster.find(r=>r.characterKey===zhuang);
  const ranks=(await readData('skills/'+zhuang))[key];
  // The older report does not publish ranks. Use only rank-invariant constants for its ratio test.
  assert.ok(ranks.ranks.every(r=>skillRow(ranks,r.level).bb.final_rate===6));
  const bb=skillRow(ranks,row?.skills.find(s=>s.skillKey===key).level??1).bb;
  const talent=model.talentEffects[zhuang+'_talent_1_2'].dataList[0].attachSkill.blackboard;
  const {base_rate,enhance_rate}=Object.fromEntries(talent.map(b=>[b.key,b.value]));
  const state=rec.detail.characterStates.find(s=>s.characterKey===zhuang);
  const external=state.buffsReceived.filter(r=>r.sourceCharacterKey===antal);
  const pulses=rec.hits.filter(e=>[key,key+'_abilityrange'].includes(e.eventKey));
  const volleys=[];
  const casts=rec.exported?.casts.filter(c=>c.skillKey===key);
  if (casts) {
    for (const [i,c] of casts.entries()) volleys.push(pulses.filter(e=>e.tsMsFromStart>=c.tsMsFromStart && e.tsMsFromStart<(casts[i+1]?.tsMsFromStart??Infinity)));
  } else {
    // Legacy hits have no cast IDs. A gap above 2s splits the four well-separated bursts.
    for (const hit of pulses) {
      if (!volleys.length || hit.tsMsFromStart-volleys.at(-1).at(-1).tsMsFromStart>2000) volleys.push([]);
      volleys.at(-1).push(hit);
    }
  }
  if (casts) {
    const spawned=rec.exported.casts.filter(c=>c.skillKey===zhuang+'_normal_skill_sword');
    const expected=casts.map((c,i)=>Math.min(bb.remain_sword_limit,spawned.filter(s=>s.tsMsFromStart>=c.tsMsFromStart-bb.sword_duration*1000
      && s.tsMsFromStart<(casts[i+1]?.tsMsFromStart??Infinity)).length));
    assert.deepEqual(expected,volleys.map(group=>group.length));
    console.log('Zhuang strikes from recorded sword spawns and client limit',expected);
  }
  for (const volley of volleys) {
    const first=volley[0], last=volley.at(-1);
    const critical=h=>h.hitContext?.critical;
    const critFactor=h=>critical(h)?.isCritical ? 1+critical(h).critDamageBonus : 1;
    const amp=(hit,index)=>1+base_rate+enhance_rate*(index+1)+ampAt(external,hit.tsMsFromStart);
    const initial=first.value/critFactor(first)/amp(first,0);
    const estimate=(h,i)=>initial*amp(h,i)*critFactor(h)*(i===volley.length-1?bb.final_rate:1);
    const predicted=estimate(last,volley.length-1);
    const raw=critical(last)?.uncappedDamage;
    const killing=last===rec.hits.at(-1);
    console.log('Zhuang strike series from first packet',{firstMs:first.tsMsFromStart,count:volley.length,first:first.value,
      expectedFinal:round(predicted),recordedFinal:last.value,rawFinal:raw??null,cap:critical(last)?.damageCap??null,
      finalErrorPct:raw!=null||!killing?pct(predicted,raw??last.value):null,
      midErrorsPct:volley.slice(1,-1).map((h,i)=>pct(estimate(h,i+1),h.value))});
  }
  if (row) {
    for (const h of rec.hits) {
      const crit=h.hitContext.critical;
      assert.equal(crit.status,'verified');
      assert.equal(h.value,Math.min(crit.uncappedDamage,crit.damageCap));
    }
    await zhuangDamage(rec, row, state, volleys, base_rate, enhance_rate);
  }
}

async function zhuangDamage(rec, row, state, volleys, baseAmp, ampStep) {
  // Use the stat sheet without registering a playable pilot. Weapon level is missing from this export.
  const stats=await recordedSheet(row,90), skills=await readData('skills/'+zhuang);
  const ranks=Object.fromEntries(row.skills.map(s=>[s.skillKey,s.level]));
  const native=suffix=>skillRow(skills[zhuang+'_'+suffix],ranks[zhuang+'_'+suffix]).bb;
  const battle=native('normal_skill_ult');
  const potential=model.talentEffects[zhuang+'_potential_1'].dataList.find(v=>v.skillBbModifier.skillId===zhuang+'_normal_skill_ult'
    && v.skillBbModifier.bbKey==='atk_scale').skillBbModifier.floatValue;
  const casts=rec.exported.casts.filter(c=>c.characterKey===zhuang);
  const debuffs=rec.detail.characterStates.flatMap(s=>s.debuffsApplied).filter(r=>r.targetCharacterKey===boss);
  const buffLimit=new Map([
    ['buff_wpn_funnel_0015_combo',stats.slots.find(s=>s.key==='sk_wpn_funnel_0015').row.bb.max_stack],
    ['buff_equipsuit_expend_spelldamage',stats.activeSets.find(s=>s.id==='suit_expend_spell01').bb.max_stack],
    ['buff_wpn_sword_0012_atk_up',skillRow(model.weaponSkills.sk_wpn_sword_0012,1).bb.max_stack]
  ]);
  const swordCounts=casts.filter(c=>c.skillKey.endsWith('_normal_skill_ult')).map((cast,i,list)=>
    casts.filter(c=>c.skillKey.endsWith('_normal_skill_sword') && c.tsMsFromStart>=cast.tsMsFromStart
      && c.tsMsFromStart<(list[i+1]?.tsMsFromStart??Infinity)).length);
  // Buff removals share a packet timestamp with hits resolved just before expiration.
  const active=(buff,time)=>buff.startTsMsFromStart<time && time<=buff.startTsMsFromStart+buff.durationMs;
  const activeAfter=(buff,time)=>buff.startTsMsFromStart<=time && time<buff.startTsMsFromStart+buff.durationMs;
  const groups={};
  for (const hit of rec.hits.filter(h=>h.sourceCharacterKey===zhuang)) {
    const time=hit.tsMsFromStart;
    const pulseIndex=volleys.findIndex(group=>group.includes(hit));
    const buffs=state.buffsReceived.filter(r=>active(r,time));
    const buffsByKey=new Map();
    for (const buff of buffs) {
      const group=buffsByKey.get(buff.eventKey)??[];
      group.push(buff);
      buffsByKey.set(buff.eventKey,group);
    }
    let bonus=stats.attrs[52]??0, attack=stats.attack;
    for (const [key,group] of buffsByKey) {
      // Both signature-weapon procs affect battle-skill electric damage only.
      if (pulseIndex<0 && ['buff_wpn_funnel_0015_combo','buff_wpn_funnel_0015_ultimate'].includes(key)) continue;
      const stacks=Math.min(group.length,buffLimit.get(key)??1);
      for (const e of group[0].effects) {
        if (e.zone==='dmg_inc' && ['pulse','all'].includes(e.element)) bonus+=e.rate*stacks;
        if (e.zone==='atk') attack+=stats.attackPerPct*e.rate*stacks;
      }
    }
    const currentBuff=buffs.find(r=>r.sourceCharacterKey===zhuang && r.eventKey==='buff_common_affixes_enhance_pulse');
    const fired=currentBuff ? volleys.flat().filter(h=>h.tsMsFromStart>=currentBuff.startTsMsFromStart && (h.tsMsFromStart<time || h.tsMsFromStart===time && rec.hits.indexOf(h)<=rec.hits.indexOf(hit))).length : 0;
    const amp=ampAt(buffs.filter(r=>r.sourceCharacterKey===antal),time)+(currentBuff?baseAmp+fired*ampStep:0);
    // The enhanced combo deals damage with its newly applied Electrification level.
    const isCombo=hit.eventKey===zhuang+'_combo_skill';
    const taken=Math.max(0,...debuffs.filter(r=>isCombo ? activeAfter(r,time) : active(r,time))
      .flatMap(r=>r.effects.filter(e=>e.zone==='vuln_taken').map(e=>e.rate)));
    let group,ratio;
    if (pulseIndex>=0) {
      const conduct=pulseIndex===0?0:swordCounts[pulseIndex]-1;
      ratio=(battle.atk_scale+conduct*battle.atk_up_per_conduct)*potential*(hit===volleys[pulseIndex].at(-1)?battle.final_rate:1);
      bonus+=stats.attrs[32]??0;
      group='battle';
    } else if (isCombo) {
      ratio=native('combo_skill_ult').atk_scale;
      bonus+=stats.attrs[33]??0;
      group='combo';
    } else {
      assert.ok([zhuang+'_attack1_ult_2_abilityrange',zhuang+'_attack3_ult_abilityrange'].includes(hit.eventKey));
      const cast=casts.filter(c=>c.tsMsFromStart<=time && /_attack[123]_ult$/.test(c.skillKey)).at(-1);
      ratio=skillRow(skills[cast.skillKey],ranks[cast.skillKey]).bb.atk_scale;
      bonus+=stats.attrs[17]??0;
      group='basic';
    }
    const crit=hit.hitContext.critical;
    assert.equal(crit.status,'verified');
    const value=expectedDamage(attack,ratio,100,model.targets[boss].clientResistancePoints.Electric,
      Number(crit.isCritical),crit.critDamageBonus,bonus)*(1+amp)*(1+taken);
    (groups[group]??=[]).push({time,predicted:value,actual:crit.uncappedDamage,credited:hit.value});
  }
  if (process.env.ENDFIELD_AUDIT_DETAIL) console.table(Object.entries(groups).flatMap(([type,v])=>v.map(h=>({type,ms:h.time,predicted:round(h.predicted),actual:h.actual,delta:pct(h.predicted,h.actual)}))));
  for (const [type,results] of Object.entries(groups)) {
    const total=sum(results.map(h=>h.actual)), predicted=sum(results.map(h=>h.predicted));
    const largest=results.reduce((a,b)=>Math.abs(a.predicted/a.actual-1)>Math.abs(b.predicted/b.actual-1)?a:b);
    console.log('Zhuang absolute, '+type,{hits:results.length, expected:round(predicted),raw:total, errorPct:pct(predicted,total),
      largestErrorMs:largest.time,largestErrorPct:pct(largest.predicted,largest.actual)});
  }
  const all=Object.values(groups).flat();
  console.log('Zhuang absolute subtotal',{predicted:round(sum(all.map(h=>h.predicted))),raw:sum(all.map(h=>h.actual)),
    withinOne:all.filter(h=>Math.abs(round(h.predicted)-h.actual)<=1).length,hits:all.length});
  console.log('Zhuang first and last lightning, absolute',groups.battle.filter((h,i,list)=>!i||i===list.length-1));
  const supports=await supportingDamage(rec);
  const teamHits=all.concat(supports);
  const predicted=sum(teamHits.map(h=>h.predicted));
  const raw=sum(teamHits.map(h=>h.actual));
  const absoluteError=sum(teamHits.map(h=>Math.abs(h.predicted-h.actual)));
  assert.equal(teamHits.length,rec.hits.length);
  console.log('Whole party on recorded contacts',{packets:rec.hits.length,predicted:round(predicted),raw,
    agreementPct:100-Math.abs(pct(predicted,raw)),weightedAbsErrorPct:+(100*absoluteError/raw).toFixed(2)});
}

async function supportingDamage(rec) {
  const results=[];
  for (const row of rec.exported.roster.filter(r=>r.characterKey!==zhuang)) {
    const id=row.characterKey, stats=await recordedSheet(row,null);
    const skills=await readData('skills/'+id);
    const buffs=rec.detail.characterStates.find(s=>s.characterKey===id).buffsReceived;
    const debuffs=rec.detail.characterStates.flatMap(s=>s.debuffsApplied).filter(r=>r.targetCharacterKey===boss);
    const ranks=Object.fromEntries(row.skills.map(s=>[s.skillKey,s.level]));
    const actorHits=[];
    for (const hit of rec.hits.filter(h=>h.sourceCharacterKey===id)) {
      const key=hit.eventKey.replace(/(?:_powerattack)?_projhit$/,'');
      const combo=key.endsWith('_combo_skill'), time=hit.tsMsFromStart;
      const element=hit.damageElement;
      let ratio=skillRow(skills[key],ranks[key]).bb.atk_scale;
      // Antal's last two basic stages each divide their listed multiplier across two contacts.
      if (id===antal && /_attack[34]$/.test(key)) ratio/=2;
      let attack=stats.attack, bonus=(stats.attrs[element==='physical'?50:52]??0)+(stats.attrs[combo?33:17]??0);
      // Perlica's combo applies Electrification and its associated procs on impact.
      const active=b=>combo && id===perlica ? b.startTsMsFromStart<=time && time<b.startTsMsFromStart+b.durationMs
        : b.startTsMsFromStart<time && time<=b.startTsMsFromStart+b.durationMs;
      const stacks=new Map();
      for (const b of buffs.filter(active)) {
        const key=b.eventKey;
        const stackCap=key==='buff_wpn_sword_0012_atk_up'||key==='buff_chr_0004_pelica_potential_3_atkup'?2:
          key==='buff_equipsuit_combo_cd01_spellup'?stats.activeSets.find(s=>s.id==='suit_combo_cd01')?.bb.max_stack??1:1;
        const n=stacks.get(key)??0;
        if (n>=stackCap) continue;
        stacks.set(key,n+1);
        // Qingbo lists three skill categories. Exactly one applies to a combo.
        if (key==='buff_equipsuit_combo_cd01_spellup' && !combo) continue;
        const inc=b.effects.find(e=>e.zone==='dmg_inc' && [element,'all'].includes(e.element));
        if (inc) bonus+=inc.rate;
        const atk=b.effects.find(e=>e.zone==='atk');
        if (atk) attack+=stats.attackPerPct*atk.rate;
      }
      const electric=element==='pulse';
      const amp=electric?ampAt(buffs.filter(b=>b.sourceCharacterKey===antal),time):0;
      const activeDebuffs=debuffs.filter(active);
      const taken=electric?Math.max(0,...activeDebuffs.flatMap(b=>b.effects.filter(e=>e.zone==='vuln_taken').map(e=>e.rate))):0;
      const crit=hit.hitContext.critical;
      assert.equal(crit.status,'verified');
      const predicted=expectedDamage(attack,ratio,100,0,Number(crit.isCritical),crit.critDamageBonus,bonus)*(1+amp)*(1+taken);
      actorHits.push({time,predicted,actual:crit.uncappedDamage});
    }
    if (process.env.ENDFIELD_AUDIT_DETAIL) console.table(actorHits.map(h=>({id,time:h.time,predicted:round(h.predicted),actual:h.actual})));
    const predicted=sum(actorHits.map(h=>h.predicted)),actual=sum(actorHits.map(h=>h.actual));
    console.log('Support, highest compatible weapon level',{id,weaponLevel:stats.weaponLevel,stage:stats.stage,hits:actorHits.length,predicted:round(predicted),actual,errorPct:pct(predicted,actual)});
    results.push(...actorHits);
  }
  return results;
}

for (const [id,hasExport] of [['4fcc195aaaf6',true],['69f6ae9f0a93',true],['4c4bfaa5c238',true],['2ffc81be0404',false]]) {
  const rec=await record(id,hasExport);
  if (rec.isRossi) {await rossiOpening(rec); await rossiUltimate(rec); tangUltimate(rec); checkRossiCycle(model,rec,buildFor);}
  else await zhuangBattle(rec);
}

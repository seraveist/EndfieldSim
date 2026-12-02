import {actionProfiles} from './action-profiles.mjs';

export const names = {chain:'일반 공격 체인', basic:'일반 공격', battle:'배틀 스킬', combo:'연계 스킬', ultimate:'궁극기', finisher:'처형', dive:'낙하 공격 · 착지', swap:'교대'};
export const elements = {Fire:'열기', Cryst:'냉기', Natural:'자연', Grass:'자연', Pulse:'전기', Physical:'물리'};
export const elementKeys = {Fire:'Heat',Cryst:'Cryo',Natural:'Nature',Grass:'Nature',Pulse:'Electric',Physical:'Physical'};
export const tags = {chain:'평타',basic:'평타',battle:'배틀',combo:'연계',ultimate:'궁극',finisher:'처형',dive:'낙하',swap:'교대'};
export const elemAttr = {Heat:51,Cryo:53,Nature:54,Electric:52,Physical:50};
export const limits=[20,40,60,80,90], rankCaps=[1,3,6,9,12];
export const code = id => id.split('_').at(-1);
export const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,Number.isFinite(+v)?+v:lo));
export const ko = obj => obj?.ko || obj?.en || '';
export function skillRow(skill,rank){
  const row=skill?.ranks?.find(x=>x.level===rank);
  const data={...skill?.common,...row};
  return {...data, bb:Object.fromEntries((data.blackboard??[]).map(v=>[v.key,v.value]))};
}
export async function loadModel(read,{includeRossiParty=false}={}) {
  const paths={attributes:'attributes',operators:'operators',weapons:'weapons',gear:'gear',sets:'gear-sets',growth:'weapon-growth',weaponSkills:'weapon-skills',effects:'equipment-effects',talentEffects:'potential-and-talent-effects',setSkills:'set-skills',pilots:'combat/pilots',rules:'combat/rules',targets:'combat/targets'};
  const model=Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([k,p])=>[k,await read(p)])));
  model.ops={};
  // The expanded roster is available to cycle replays independently of the packaged UI presets.
  const roster=Object.keys(model.pilots);
  if(includeRossiParty)roster.push('chr_0028_wulfa','chr_0004_pelica');
  await Promise.all(roster.map(async id=>{
    const [detail,skills]=await Promise.all([read('operators/'+id),read('skills/'+id)]);
    const groups=Object.values(detail.growth.skillGroupMap);
    const skillNames=Object.fromEntries(['basic','battle','ultimate','combo'].map((k,i)=>[k,ko(groups.find(g=>g.skillGroupType===i)?.name)]));
    const chainIds=groups.find(g=>g.skillGroupType===0).skillIdList.filter(k=>/_attack\d+$/.test(k));
    let pilot=model.pilots[id];
    if(!pilot){
      const ids={battle:id+'_normal_skill',combo:id+(id.endsWith('wulfa')?'_combo_2_skill':'_combo_skill'),ultimate:id+'_ultimate_skill'};
      pilot={skills:Object.fromEntries(Object.entries(ids).map(([kind,key])=>[kind,{id:key}])),finalStrikeSp:detail.timingProfile.finalStrikeSp};
    }
    if(id.endsWith('wulfa')){
      // The timing export also contains a second A4 animation six seconds later.
      detail.timingProfile={...detail.timingProfile,chainHits:detail.timingProfile.chainHits.map((h,i)=>i===3?h.slice(0,5):h),
        skillWindows:{...detail.timingProfile.skillWindows,CS:{seconds:38/30,dilation:.633}}};
    }
    const profile=actionProfiles[id],frames=detail.timingProfile.basicStepFrames;
    const actionProfile=frames?{...profile,basicSteps:frames.map(f=>f/30)}:profile;
    model.ops[id]={...model.operators[id],id,...detail,skills,skillNames,chainIds,pilot,key:code(id),actionProfile};
  }));
  return model;
}
// Stage-time intervals are half-open. Touching intervals are one interruption.
export function companionPauses(intervals=[]){
  if(!Array.isArray(intervals)||intervals.some(pair=>!Array.isArray(pair)||pair.length!==2||
    !pair.every(Number.isFinite)||pair[0]<0||pair[1]<=pair[0]))throw Error('Invalid companion pause interval');
  const merged=[];
  for(const [start,end] of [...intervals].sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    if(last&&start<=last[1])last[1]=Math.max(last[1],end);
    else merged.push([start,end]);
  }
  return merged;
}
// Each passive slot uses only its highest unlocked upgrade. Values come from the
// pinned client's attached skill, attached buff, or skill blackboard override.
export function combatTalents(m,b){
  const slots=[];
  if(!b.nodes)return slots;
  for(const {passiveSkillNodeInfo:node} of Object.values(m.ops[b.id].growth.talentNodeMap)){
    if(!node?.talentEffectId||node.breakStage>b.stage||slots[node.index]?.level>=node.level)continue;
    const bb={};
    for(const row of m.talentEffects[node.talentEffectId].dataList){
      for(const pair of [...row.attachSkill.blackboard,...row.attachBuff.blackboard])bb[pair.key]=pair.value;
      const mod=row.skillBbModifier;
      if(mod.bbKey)bb[mod.bbKey]=mod.floatValue;
    }
    slots[node.index]={name:ko(node.name),level:node.level,bb};
  }
  return slots;
}
export function defaultBuild(m,id){
  return {id,level:90,stage:4,ranks:{basic:9,battle:9,combo:9,ultimate:9},nodes:true,potential:0,weapon:m.ops[id].defaultWeaponId,weaponLevel:1,weaponStage:0,weaponPotential:0,essence:[0,0,0],gear:['','','',''],forge:[0,0,0,0]};
}
export function makePlan(m,preset='heat'){
  const spec=m.rules.parties[preset], members=spec.members.map(id=>defaultBuild(m,id));
  const rows=preset==='heat'?[
    [0,0,'chain'],[0,1,'battle'],[1.35,2,'combo'],[3.8,1,'combo'],[4.7,0,'chain'],[7.55,3,'combo'],[10.55,0,'combo'],[11.95,3,'battle'],[13,2,'battle'],[14,0,'chain'],[18.2,0,'battle'],[23,0,'chain'],[27.85,1,'battle'],[28.9,2,'combo'],[30,0,'chain'],[33.7,1,'combo'],[36.7,0,'battle'],[40.6,0,'chain'],[44.2,0,'chain'],[46,3,'combo'],[49,0,'combo'],[51,2,'battle'],[52,0,'chain'],[56,0,'battle']
  ]:[
    [0,2,'battle'],[0,0,'chain'],[3.9,0,'chain'],[7.2,2,'combo'],[8,1,'combo'],[9.1,1,'battle'],[11,0,'battle'],[12.5,0,'chain'],[15.7,0,'combo'],[17,3,'combo'],[21,2,'battle'],[23,0,'chain'],[26.9,0,'chain'],[30.2,2,'combo'],[31.5,1,'combo'],[33,1,'battle'],[39.1,0,'battle'],[40.4,0,'chain'],[44,0,'combo'],[45.5,0,'chain'],[48.8,1,'battle'],[50,0,'chain'],[54,0,'chain'],[58,0,'battle']
  ];
  return {version:1,preset,members,driver:spec.driver,duration:60,initialSp:200,charged:false,flight:0.25,target:'neutral',defense:100,actions:rows.map(([time,slot,kind],i)=>({id:'p'+i,time,actor:members[slot].id,kind}))};
}
export function weaponSlots(m,b){
  const w=m.weapons[b.weapon];if(!w)return [];
  const bounds=m.growth.breakthrough[w.breakthroughTemplateId]?.list[b.weaponStage]?.skillLevelBounds??[];
  const extra=m.growth.potential[w.talentTemplateId]?.list.find(x=>x.talentLv===b.weaponPotential)?.skillLevelExtraBounds??[];
  return w.weaponSkillList.map((key,i)=>{
    const range=bounds[i]??{lowerBound:1,upperBound:1},plus=extra[i]??{};
    const low=range.lowerBound+(plus.lowerBound??0), high=range.upperBound+(plus.upperBound??0);
    const rank=clamp(low+(b.essence[i]??0),low,Math.min(9,high));
    return {key,rank,low,high:Math.min(9,high),row:skillRow(m.weaponSkills[key],rank)};
  });
}
// Older plans store one level per item. New plans key each refinable option by
// attrIndex so a dual-element option upgrades both native modifiers together.
export function forgeLevel(slot,index){
  const level=typeof slot==='number'?slot:slot?.[index];
  return Number.isInteger(level)?clamp(level,0,3):0;
}
export function sheet(m,b){
  const o=m.ops[b.id],native=o.levels.find(x=>x.breakStage===b.stage&&x.level===b.level);
  if(!native)throw Error('지원 범위를 벗어난 레벨·승진 조합입니다.');
  const attrs={...native.attributes,10:native.attributes[10]??0.5,26:native.attributes[26]??1,47:native.attributes[47]??1};
  const pct={},flat={},activeSets=[],warnings=[];
  const add=(type,mod,val,mode=0)=>{
    if(!val)return;
    if(mode===1)type=o.mainAttrType;
    if(mode===2)type=o.subAttrType;
    if(mod===6)pct[type]=(pct[type]??0)+val;
    else if(mod===7)flat[type]=(flat[type]??0)+val;
    else if(mod===8)attrs[type]=(attrs[type]??1)*val;
    else attrs[type]=(attrs[type]??0)+val;
  };
  if(b.nodes)for(const n of Object.values(o.growth.talentNodeMap)){
    const info=n.attributeNodeInfo;if(n.nodeType===3&&info.breakStage<=b.stage)
      for(const a of info.attributeModifiers)add(a.attrType,a.modifierType,a.attrValue,a.modifyAttributeType);
  }
  const applyCard=(key,row)=>{
    for(const a of m.effects[key]?.cardAttributeModifier?.attributeModifiers??[]){
      add(a.attributeType,a.formulaItem,a.param.useBlackboardKey?row.bb[a.param.blackboardKey]:a.param.value,a.modifyAttributeType);
    }
  };
  const w=m.weapons[b.weapon],weaponAtk=m.growth.attack[w.levelTemplateId].list.find(r=>r.weaponLv===b.weaponLevel).baseAtk;
  attrs[2]+=weaponAtk;
  const slots=weaponSlots(m,b);
  for(const s of slots)applyCard(s.key,s.row);
  const counts={};
  b.gear.forEach((id,i)=>{
    const g=m.gear[id];if(!g)return;
    if(g.suitID)counts[g.suitID]=(counts[g.suitID]??0)+1;
    for(const a of g.equipAttrModifiers)add(a.attrType,a.modifierType,a.attrValues[forgeLevel(b.forge?.[i],a.attrIndex)],a.modifyAttributeType);
  });
  for(const [id,count] of Object.entries(counts))for(const rule of m.sets[id].list){
    if(count<rule.equipCnt)continue;
    const row=skillRow(m.setSkills[rule.skillID],rule.skillLv);
    activeSets.push({id,name:ko(rule.suitName),bb:row.bb});
    applyCard(rule.skillID,row);
    if(!['suit_fire_natr01','suit_atb01','suit_combo_cd01','suit_usp02','suit_attri01','suit_criti01'].includes(id))warnings.push(ko(rule.suitName)+' 조건부 세트 효과');
  }
  if(slots.some(s=>s.key.startsWith('sk_wpn')&&Object.keys(s.row.bb).length>1)&&!['wpn_sword_0006','wpn_lance_0015','wpn_lance_0007','wpn_funnel_0013','wpn_funnel_0005','wpn_pistol_0010','wpn_pistol_0011'].includes(b.weapon))warnings.push(ko(w.name)+' 조건부 무기 효과');
  const p=b.potential,k=o.key;
  if(k==='laevat'&&p>=2){add(41,5,20);add(17,5,.15);}
  if(k==='wulfa'&&p>=2){add(40,5,20);add(9,5,.07);}
  if(k==='yvonne'&&p>=2){add(41,5,20);add(9,5,.07);}
  if(k==='camille'&&p>=2){add(40,5,20);add(41,5,20);}
  if(k==='wolfgd'&&p>=1){add(39,5,15);add(40,5,15);}
  if(k==='tangtang'&&p>=2){add(40,5,20);add(53,5,.1);}
  if(k==='seraph'&&p>=4)add(41,5,15);
  if(p>0)warnings.push('일부 잠재의 조건부 효과');
  const baseAttack=attrs[2];
  for(const id of Object.keys(attrs).concat(Object.keys(flat),Object.keys(pct)).filter((x,i,a)=>a.indexOf(x)===i)){
    attrs[id]=(attrs[id]??0)*(1+(pct[id]??0))+(flat[id]??0);
  }
  const attributeScale=1+Math.floor(attrs[o.mainAttrType])*.005+Math.floor(attrs[o.subAttrType])*.002;
  const attack=attrs[2]*attributeScale;
  return {attack,attributeScale,attackPerPct:baseAttack*attributeScale,attrs,activeSets,warnings,slots};
}
export const rankData=(o,b,kind)=>skillRow(o.skills[o.pilot.skills[kind].id],b.ranks[kind]);
export function duration(o,kind){
  if(kind==='swap')return 0;
  if(kind==='perfectDodge')return .89;
  if(kind==='dive')return o.actionProfile.diveRecoveryFrames/30;
  if(kind==='finisher')return o.timingProfile.finisher.seconds;
  if(kind==='chain')return o.timingProfile.sequenceSeconds;
  if(kind==='basic')return o.timingProfile.sequenceSeconds/o.chainIds.length;
  return o.timingProfile.skillWindows[{battle:'BS',combo:'CS',ultimate:'ULT'}[kind]]?.seconds??1;
}
export function expectedDamage(attack,ratio,defense,resistance,crit,critBonus,bonus=0){
  const def=defense>=0?100/(100+defense):2-Math.pow(.99,-defense);
  return attack*ratio*def*(1-resistance/100)*(1+clamp(crit,0,1)*critBonus)*(1+bonus);
}

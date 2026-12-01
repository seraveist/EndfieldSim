// Single-target investigation. The original estimates stay frozen in heat-replays.json.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {records,scenario,openingScenario} from './replay-scenario.mjs';
import {simulate} from '../engine.mjs';
import {skillRow} from '../model.mjs';
const fixture=JSON.parse(await readFile(new URL('fixtures/rodin-cycle.json',import.meta.url)));
const record=records.find(r=>r.reportId===fixture.reportId);
const {m,p}=scenario(record),observed=fixture.observed;
console.log('Independent level-90 HP check',{hp:m.targets[p.target].clientMaxHpAt90,reported:record.measuredDamage,
  totalMinusHp:record.measuredDamage-m.targets[p.target].clientMaxHpAt90});
const driver=p.driver,profile=m.ops[driver].actionProfile;
const opening=openingScenario(p,m,record.firstEvidencedBasic);
// Undo other actors' independently predicted slow windows before subtracting
// the native hit offsets. Stop at the previous legal stage in actor time.
function reconstruct(base,phaseRows){
  const phases=phaseRows.filter(r=>r.valid&&['combo','ultimate'].includes(r.kind)).map(r=>{
    const w=m.ops[r.actor].timingProfile.skillWindows;
    const length=r.kind==='combo'?w.CS.dilation:w.ULT.seconds;
    return {kind:r.kind,start:r.time,end:r.time+length,rate:r.actor===driver?1:r.kind==='ultimate'?0:m.rules.clocks.comboSlowWorldFactorRepresentative};
  });
  phases.forEach((v,i)=>{if(phases[i+1])v.end=Math.min(v.end,phases[i+1].start);});
  const local=wall=>wall-phases.reduce((lost,v)=>lost+Math.max(0,Math.min(wall,v.end)-v.start)*(1-v.rate),0);
  function wall(target){
    let lo=0,hi=record.duration;
    for(let i=0;i<35;i++){const mid=(lo+hi)/2;if(local(mid)<target)lo=mid;else hi=mid;}
    return Math.round(hi*100000)/100000;
  }
  const plan={...base,actions:base.actions.filter(a=>a.actor!==driver||a.kind!=='chain')};
  const steps=profile.basicSteps,op=m.ops[driver];
  const finalOffset=op.timingProfile.chainHits[4][0]-steps.slice(0,4).reduce((sum,v)=>sum+v,0);
  let localStart=local(fixture.openingFinalStrikeHits[0])-finalOffset;
  const firstFive=plan.actions.filter(a=>a.actor===driver&&a.kind==='basic').slice(0,5);
  const starts=new Map();
  for(let i=4;i>=0;i--){
    starts.set(firstFive[i].id,wall(localStart));
    if(i)localStart-=steps[i-1];
  }
  plan.actions=plan.actions.map(a=>starts.has(a.id)?{...a,time:starts.get(a.id)}:a);
  for(const [index,sequence] of fixture.enhancedBasicSequences.entries()){
    let free=0;
    sequence.forEach((hits,i)=>{
      const offsets=profile.ultimateHits[i];
      if(hits.length!==offsets.length)return;
      const lastCut=phases.filter(ph=>ph.kind==='ultimate'&&ph.end<=hits[0]).at(-1);
      const wallStart=Math.max(lastCut?.end??0,wall(Math.max(free,local(hits[0])-offsets[0])));
      plan.actions.push({id:'u'+index+'-'+i,time:wallStart,actor:driver,kind:'basic',seq:i+1});
      free=local(wallStart)+profile.ultimateSteps[i];
    });
  }
  return plan;
}
function align(base){
  let plan=base;
  for(let i=0;i<8;i++){
    const next=reconstruct(base,simulate(m,plan).rows);
    if(next.actions.length===plan.actions.length&&next.actions.every((a,j)=>a.time===plan.actions[j].time))return next;
    plan=next;
  }
  throw Error('Inferred input times did not converge');
}
const reconstructed=align(opening);
const cinematic={...opening,actions:opening.actions.map(a=>({...a}))};
let nextFree=0;
for(const a of cinematic.actions.filter(a=>a.kind==='ultimate')){
  const o=m.ops[a.actor],boundary=Math.max(a.time,nextFree);
  if(boundary>a.time){
    const observedHits=fixture.alliedUltimateHits[o.key];
    if(!observedHits||boundary+o.timingProfile.skillHits.ULT[0].at>observedHits[1])continue;
    a.time=boundary;
  }
  nextFree=a.time+o.timingProfile.skillWindows.ULT.seconds;
}
const bounded=align(cinematic);
function metrics(result){
  const find=label=>result.log.find(e=>e.label===label)?.time??null;
  const skills=result.rows.filter(r=>r.valid&&r.actor===driver&&r.kind==='battle'&&r.transformed);
  const direct=skills.flatMap(r=>r.events.filter(e=>e.label==='배틀 스킬'||e.label==='4스택 추가타'));
  const basicRows=result.rows.filter(r=>r.actor===driver&&r.transformed&&['chain','basic'].includes(r.kind));
  const basic=basicRows.flatMap(r=>r.events.filter(e=>e.damage&&(e.label.startsWith('일반 공격')||e.label==='강력한 일격')));
  const firstEnd=basicRows.findIndex(r=>r.kind==='chain'||r.seq===profile.ultimateSteps.length);
  const firstIds=new Set(basicRows.slice(0,firstEnd+1).map(r=>r.id));
  return {dps:Math.round(result.dps),agreement:(100*Math.max(0,1-Math.abs(result.total-record.measuredDamage)/record.measuredDamage)).toFixed(2),
    accepted:result.rows.filter(r=>r.valid).length,inputs:result.rows.length,
    firstFour:find('녹아내린 불꽃 4스택'),suscept:find('물리·아츠 취약 부여'),set:find('식양의 숨결 발동'),
    enhancedBattle:skills.length,extraHits:direct.filter(e=>e.label==='4스택 추가타').length,
    battleHits:direct.length,battleDamage:Math.round(direct.reduce((s,e)=>s+e.damage,0)),
    firstChainDamage:Math.round(basic.filter(e=>firstIds.has(e.id)).reduce((sum,e)=>sum+e.damage,0)),
    basicHits:basic.length,basicDamage:Math.round(basic.reduce((s,e)=>s+e.damage,0))};
}
// The original fixed comparison disables modeled breaks (no measured window
// in the fixture). Also run Rhodagn's native gauge independently.
const controlled={...m,targets:{...m.targets,[p.target]:{...m.targets[p.target],staggerGauge:0}}};
// A stable group of hits shares an unknown scale (ATK, defense and active buffs).
// Each displayed integer permits one damage point of rounding. Intersect the
// scale intervals within each group; never use the encounter total to choose ranks.
function rankCandidates(owner,groups){
  const skills=m.ops[owner].skills;
  const fits=rank=>groups.every(group=>{
    let lower=0,upper=Infinity;
    for(const [suffix,key,damage] of group){
      const ratio=skillRow(skills[owner+'_'+suffix],rank).bb[key];
      lower=Math.max(lower,(damage-1)/ratio);
      upper=Math.min(upper,(damage+1)/ratio);
    }
    return lower<=upper;
  });
  return Array.from({length:12},(_,i)=>i+1).filter(fits);
}
const ranks=Object.fromEntries(Object.entries(fixture.rankProbes).map(([kind,groups])=>{
  const candidates=rankCandidates(driver,groups);
  assert.equal(candidates.length,1,kind+' rank candidates: '+candidates);
  return [kind,candidates[0]];
}));
const ids=Object.fromEntries(p.members.map(b=>[m.ops[b.id].key,b.id]));
let openingStage=0;
const fullCycle={...p,actions:fixture.replayedInputs.map(([time,operator,kind,seq],id)=>{
  const action={id,time,actor:ids[operator],kind,seq};
  if(kind==='basic'&&action.actor===driver&&++openingStage<=fixture.openingUnobservedStages)action.contact=false;
  return action;
})};
const ranked={...fullCycle,members:p.members.map(b=>b.id===driver?{...b,ranks:{...b.ranks,...ranks}}:b)};
console.log('Ranks inferred from within-skill ratios',ranks);
const comparisons=[];
for(const [name,plan] of Object.entries({frozen:p,opening,hitLed:reconstructed,cinematic:bounded,fullCycle,ranked})){
  const fixed=metrics(simulate(controlled,plan)),native=simulate(m,plan);
  comparisons.push({name,...fixed,nativeDps:Math.round(native.dps),
    firstNativeBreak:native.log.find(e=>e.brokenUntil!=null)?.time??null});
}
console.table(comparisons);
// Evaluate the goal with expected crit, zero initial stacks, and no external break bonus.
const result=simulate(controlled,ranked),battles=result.rows.filter(r=>r.valid&&r.actor===driver&&r.kind==='battle'&&r.transformed);
assert.equal(battles.length,observed.enhancedBattleHits.length);
const pairedHits=battles.flatMap((r,i)=>{
  const hits=r.events.filter(e=>e.label==='배틀 스킬'||e.label==='4스택 추가타');
  assert.equal(hits.length,observed.enhancedBattleHits[i].length);
  return hits.map((e,j)=>({cast:r.time,hit:j+1,observed:observed.enhancedBattleHits[i][j],simulated:e.time,damage:Math.round(e.damage),recordedDamage:observed.enhancedBattleDamageByHit[i][j]}));
});
console.table(pairedHits);
const phases=metrics(result);
assert.deepEqual(ranks,{basic:12,battle:12,ultimate:12});
assert.equal(phases.accepted,ranked.actions.length);
assert.equal(phases.basicHits,18); // The interrupted two-hit stage has just one recorded hit.
assert.ok(Number(phases.agreement)>=70);
assert.ok(pairedHits.every(h=>Math.abs(h.observed-h.simulated)<.25));
const afterForm=result.rows.find(r=>r.actor===driver&&r.kind==='basic'&&!r.transformed&&r.time>observed.lastEnhancedBasic);
const lastEnhanced=result.rows.filter(r=>r.actor===driver&&r.transformed&&r.kind==='basic').at(-1);
console.log('Form transition, simulated/recorded',lastEnhanced.events.find(e=>e.damage).time,observed.lastEnhancedBasic,
  afterForm.events.find(e=>e.damage).time,observed.firstNormalAfterForm);
const lastBattle=result.rows.filter(r=>r.actor===driver&&r.kind==='battle').at(-1);
const lastExtra=lastBattle.events.find(e=>e.label==='4스택 추가타');
assert.ok(lastExtra&&!lastBattle.transformed);
const finalCombo=result.rows.filter(r=>r.actor===driver&&r.kind==='combo').at(-1);
const second=battles[1].events.filter(e=>e.label==='배틀 스킬'||e.label==='4스택 추가타');
console.log('Held-out second transformed battle',Math.round(second.reduce((s,e)=>s+e.damage,0)),
  '/',observed.enhancedBattleDamageByHit[1].reduce((a,b)=>a+b));
console.log('Last ordinary battle extra',lastExtra.time,Math.round(lastExtra.damage),'vs',observed.lastBattleExtra,
  'final combo hit inside the window:',finalCombo.events.some(e=>e.damage),'observed:',observed.finalComboHit,
  'party damage:',Math.round(result.total));
assert.equal(phases.extraHits,2);
assert.ok(Math.abs(phases.suscept-observed.supportApplied)<.002);
assert.ok(Math.abs(phases.set-observed.supportApplied)<.002);
console.log('Direct transformed battle damage',phases.battleDamage,'/',observed.enhancedBattleDamage,
  'first full basic chain',phases.firstChainDamage,'/',observed.firstEnhancedChainDamage,
  'transformed basics',phases.basicDamage,'/',observed.enhancedBasicDamage);
const sensitivity=[0,1,2,3].map(initialMeltingFlame=>{
  const result=simulate(controlled,ranked,{initialMeltingFlame}),summary=metrics(result);
  return {initialMeltingFlame,firstFour:summary.firstFour,dps:summary.dps,extraHits:summary.extraHits};
});
console.table(sensitivity);
assert.ok(Math.abs(sensitivity[2].firstFour-observed.firstFourStackMarker)<.002);
const wolf=result.rows.find(r=>m.ops[r.actor].key==='wolfgd'&&r.kind==='ultimate');
assert.ok(wolf.valid);
console.log('Wulfgard ultimate at',wolf.time,'hits:',wolf.events.filter(e=>e.label==='궁극기'&&e.damage).map(e=>e.time));

// The original 53 inferred presses remain the control. Only the two ambiguous
// inputs are reconstructed here; the final contact time is used to infer a press.
const maxRanks={basic:12,battle:12,combo:12,ultimate:12};
const all12={...fullCycle,members:p.members.map(b=>({...b,ranks:maxRanks}))};
const partial={actor:driver,kind:'basic',seq:fixture.partialBasic.seq,time:fixture.partialBasic.time,id:'partial'};
const corrected={...all12,actions:all12.actions.map((a,i)=>i===all12.actions.length-1?{...a,time:fixture.finalComboEstimatedInput}:a).concat(partial)};
const contacts=Object.entries(fixture.companionContactsMs).flatMap(([op,groups])=>
  Object.entries(groups).flatMap(([tag,times])=>{
    const [seq,component]=tag.split('/');
    return times.map(ms=>({actor:ids[op],time:ms/1000,seq:Number(seq),component}));
  }));
const totalCompanions=run=>Object.values(run.companionTotals).reduce((sum,v)=>sum+v,0);
const describe=(mode,run)=>({mode,inputs:run.rows.length,accepted:run.rows.filter(r=>r.valid).length,
  hits:run.log.filter(e=>e.companion).length,companionDamage:Math.round(totalCompanions(run)),
  party:Math.round(run.total),dps:Math.round(run.dps),signedErrorPct:+((run.total/record.measuredDamage-1)*100).toFixed(2)});
const modelOnly=simulate(controlled,{...all12,companionCadence:'continuous'});
const continuous=simulate(controlled,{...corrected,companionCadence:'continuous'});
const cadence=simulate(controlled,corrected);
const observedContacts=simulate(controlled,corrected,{companionContacts:contacts});
console.table([
  describe('same 53, no AI',simulate(controlled,{...all12,companionBasics:false})),
  describe('same 53, continuous AI',modelOnly),
  describe('same 53, observed AI contacts',simulate(controlled,all12,{companionContacts:contacts})),
  describe('54, continuous AI',continuous),
  describe('54, independent AI cadence',cadence),
  describe('54, no AI',simulate(controlled,{...corrected,companionBasics:false})),
  describe('54, observed AI contacts',observedContacts)
]);
assert.ok(observedContacts.rows.every(r=>r.valid));
const partialRow=observedContacts.rows.find(r=>r.id===partial.id);
const partialHits=partialRow.events.filter(e=>e.damage);
assert.equal(partialHits.length,1);assert.ok(partialRow.interrupted);
assert.ok(Math.abs(partialHits[0].time-fixture.partialBasic.observedHit)<.002);
assert.equal(metrics(observedContacts).basicHits,19);
const last=observedContacts.rows.filter(r=>r.actor===driver&&r.kind==='combo').at(-1);
const contact=last.events.find(e=>e.damage);
assert.ok(contact&&Math.abs(contact.time-observed.finalComboHit)<.002);
assert.ok(!simulate(controlled,{...corrected,duration:contact.time}).log.some(e=>e.id===last.id&&e.damage));
assert.equal(observedContacts.log.filter(e=>e.companion).length,106);
console.table(Object.entries(fixture.weaponWindows).flatMap(([key,windows])=>{
  const edges=observedContacts.log.filter(e=>e.effectKey===key);
  const starts=edges.filter(e=>e.label==='무기 효과 발동');
  assert.equal(starts.length,windows.length);
  return windows.map(([on,off],i)=>{
    const end=edges.find(e=>e.label==='무기 효과 종료'&&e.time>starts[i].time);
    return {key,on,modeledOn:starts[i].time,off,modeledOff:end?.time??null,nextApplication:starts[i+1]?.time??null};
  });
}));
console.table(Object.entries(observedContacts.totals).map(([id,value])=>({op:m.ops[id].key,total:Math.round(value),companion:Math.round(observedContacts.companionTotals[id])})));
console.table([0,1,2,3].map(forge=>{
  const members=corrected.members.map(b=>b.id===driver?{...b,forge:b.gear.map(()=>forge)}:b);
  return describe('lead forge +'+forge,simulate(controlled,{...corrected,members},{companionContacts:contacts}));
}));

const {wolfgd,ardelia}=fixture.companionRankProbes;
for(const sample of wolfgd)assert.deepEqual(rankCandidates(ids.wolfgd,[sample]),[10]);
const sheepRanks=rankCandidates(ids.ardelia,ardelia);
assert.deepEqual(sheepRanks,[3,9]);
// Camille's rank and the team's weapon levels are unpublished. Report the
// extrema of the compatible basic ranks, never choose a build by total damage.
for(const [label,camRank,sheepRank] of [['lower',1,sheepRanks[0]],['upper',12,sheepRanks.at(-1)]]){
  const levels={wolfgd:10,camille:camRank,ardelia:sheepRank};
  const members=corrected.members.map(b=>({...b,ranks:{...b.ranks,basic:levels[m.ops[b.id].key]??b.ranks.basic}}));
  const run=simulate(controlled,{...corrected,members},{companionContacts:contacts});
  console.log('Companion rank sensitivity',label,levels,describe(label,run));
}
const byActor=(run,id)=>run.log.filter(e=>e.companion&&e.actor===id);
console.table(Object.entries(fixture.observedCompanionDamage).map(([op,measured])=>{
  const id=ids[op];
  return {op,recordedHits:byActor(observedContacts,id).length,continuousHits:byActor(continuous,id).length,
    estimatedHits:byActor(cadence,id).length,measured,computed:Math.round(observedContacts.companionTotals[id])};
}));
const errorInHits=run=>Math.abs(run.log.filter(e=>e.companion).length-contacts.length);
assert.ok(errorInHits(cadence)<errorInHits(continuous));

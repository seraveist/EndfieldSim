// Single-target investigation. The original estimates stay frozen in heat-replays.json.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {records,scenario,openingScenario} from './replay-scenario.mjs';
import {simulate} from '../engine.mjs';
const fixture=JSON.parse(await readFile(new URL('fixtures/rodin-cycle.json',import.meta.url)));
const record=records.find(r=>r.reportId===fixture.reportId);
const {m,p}=scenario(record),observed=fixture.observed;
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
  const firstIds=new Set(basicRows.filter(r=>r.kind==='chain'?r===basicRows[0]:String(r.id).startsWith('u0-')).map(r=>r.id));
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
const comparisons=[],nativeResults={};
for(const [name,plan] of Object.entries({frozen:p,opening,hitLed:reconstructed,cinematic:bounded})){
  const fixed=metrics(simulate(controlled,plan)),native=simulate(m,plan);
  nativeResults[name]=native;
  comparisons.push({name,...fixed,nativeDps:Math.round(native.dps),
    firstNativeBreak:native.log.find(e=>e.brokenUntil!=null)?.time??null});
}
console.table(comparisons);
const result=nativeResults.cinematic,battles=result.rows.filter(r=>r.valid&&r.actor===driver&&r.kind==='battle'&&r.transformed);
assert.equal(battles.length,observed.enhancedBattleHits.length);
const pairedHits=battles.flatMap((r,i)=>{
  const hits=r.events.filter(e=>e.label==='배틀 스킬'||e.label==='4스택 추가타');
  assert.equal(hits.length,observed.enhancedBattleHits[i].length);
  return hits.map((e,j)=>({cast:r.time,hit:j+1,observed:observed.enhancedBattleHits[i][j],simulated:e.time,damage:Math.round(e.damage)}));
});
console.table(pairedHits);
const phases=metrics(result);
assert.equal(phases.extraHits,2);
assert.ok(Math.abs(phases.suscept-observed.supportApplied)<.002);
assert.ok(Math.abs(phases.set-observed.supportApplied)<.002);
console.log('Direct transformed battle damage',phases.battleDamage,'/',observed.enhancedBattleDamage,
  'first full basic chain',phases.firstChainDamage,'/',observed.firstEnhancedChainDamage,
  'transformed basics',phases.basicDamage,'/',observed.enhancedBasicDamage);
const sensitivity=[0,1,2,3].map(initialMeltingFlame=>{
  const result=simulate(controlled,bounded,{initialMeltingFlame}),summary=metrics(result);
  return {initialMeltingFlame,firstFour:summary.firstFour,dps:summary.dps,extraHits:summary.extraHits};
});
console.table(sensitivity);
assert.ok(Math.abs(sensitivity[2].firstFour-observed.firstFourStackMarker)<.002);
const wolf=result.rows.find(r=>m.ops[r.actor].key==='wolfgd'&&r.kind==='ultimate');
console.log('Wulfgard ultimate at',wolf.time,wolf.valid?'accepted':wolf.reason);

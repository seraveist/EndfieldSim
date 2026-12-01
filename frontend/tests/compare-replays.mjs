// Re-run the frozen input reconstruction from the first three heat reports.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,makePlan} from '../model.mjs';
import {simulate} from '../engine.mjs';
const model=await loadModel(async p=>JSON.parse(await readFile(new URL('../../data/'+p+'.json',import.meta.url))));
const records=JSON.parse(await readFile(new URL('fixtures/heat-replays.json',import.meta.url)));

function scenario(record){
  const m={...model,gear:{...model.gear}},p=makePlan(m);
  Object.assign(p,{duration:record.duration,target:record.target,charged:true,members:JSON.parse(JSON.stringify(record.build))});
  for(const b of p.members){
    b.gear=b.gear.map((id,slot)=>{
      // Reports can specify a different refinement level for each affix of the same item.
      const gear=JSON.parse(JSON.stringify(m.gear[id])),key=b.id+'/'+slot+'/'+id;
      gear.equipAttrModifiers.forEach((attr,i)=>{
        const level=record.forgeLevels[b.id][slot][i];
        if(!Number.isInteger(level)||attr.attrValues[level]==null)throw Error('Unknown refinement '+id);
        attr.attrValues=Array(4).fill(attr.attrValues[level]);
      });
      m.gear[key]=gear;
      return key;
    });
  }
  p.actions=record.actions.map(([time,key,kind,seq],id)=>({time,actor:p.members.find(b=>m.ops[b.id].key===key).id,kind,seq,id}));
  return {m,p};
}
const within=(ms,start,length)=>ms>=start&&ms<start+length;
function replayDps(result,record,useObservedBreak){
  let total=0;
  for(const hit of result.log.filter(e=>e.damage)){
    const ms=hit.time*1000;
    const stage=record.stageBuffs.find(([start,len,actor])=>actor===hit.actor&&within(ms,start,len));
    const br=useObservedBreak&&record.observedBreak;
    const breakBonus=br&&within(ms,br[0],br[1])?br[2]:0;
    total+=hit.damage*(1+breakBonus)*(1+(stage?.[3]??0));
  }
  return Math.round(total/record.duration);
}
// Published comparison immediately before the conditional-effect update (01e0ddf).
const baseline={
  '940e62ec14d2':{dps:5581,accepted:17},
  'ba687565b50f':{dps:7074,accepted:31},
  '386ce2af6e6e':{dps:7832,accepted:39}
};
// Sensitivity test only: reconstruct missing leading basic presses backwards
// from the first evidenced stage using this pilot's unbuffed, on-hit cadence.
function openingScenario(p,m,anchorSeq){
  const opening=p.actions.filter(a=>a.actor===p.driver&&a.kind==='basic').slice(0,anchorSeq);
  if(opening.some((a,i)=>a.seq!==i+1)||opening.length!==anchorSeq)throw Error('Unexpected opening stages');
  const replacements=new Map(),steps=m.ops[p.driver].actionProfile.basicSteps;
  let t=opening.at(-1).time;
  for(let i=opening.length-2;i>=0;i--){
    t-=steps[i];
    replacements.set(opening[i].id,Math.round(t*100000)/100000);
  }
  return {...p,actions:p.actions.map(a=>replacements.has(a.id)?{...a,time:replacements.get(a.id)}:a)};
}
const agreement=(sim,observed)=>100*Math.max(0,1-Math.abs(sim-observed)/observed);
const openingResults=[];
const results=records.map(record=>{
  const {m,p}=scenario(record);
  // Only the fixed comparison uses the first study's logged break overlay.
  const target=m.targets[p.target];
  const controlled={...m,targets:{...m.targets,[p.target]:{...target,staggerGauge:0}}};
  const fixed=simulate(controlled,p),single=simulate(m,p);
  const revised=simulate(controlled,openingScenario(p,m,record.firstEvidencedBasic));
  openingResults.push({report:record.reportId,reconstructedPresses:record.firstEvidencedBasic-1,
    fixedDps:replayDps(fixed,record,true),openingDps:replayDps(revised,record,true),accepted:revised.rows.filter(r=>r.valid).length});
  let finisher=null;
  if(record.observedFinisher!=null){
    const observed={time:record.observedFinisher,actor:p.driver,kind:'finisher',id:'observed'};
    const row=simulate(m,{...p,actions:[...p.actions,observed]}).rows.find(r=>r.id==='observed');
    finisher=row.valid?'실행':row.reason;
  }
  const before=baseline[record.reportId],observed=record.measuredDamage/p.duration,fixedDps=replayDps(fixed,record,true);
  return {report:record.reportId,observedDps:Math.round(observed),
    beforeDps:before.dps,fixedDps,beforePct:agreement(before.dps,observed).toFixed(2),afterPct:agreement(fixedDps,observed).toFixed(2),
    singleTargetDps:replayDps(single,record,false),previousAccepted:before.accepted,fixedAccepted:fixed.rows.filter(r=>r.valid).length,inputs:p.actions.length,
    breakTimes:single.log.filter(e=>e.brokenUntil!=null).map(e=>e.time),observedFinisher:finisher};
});
console.table(results);
console.table(openingResults);


// Oct 22, the same non-critical sequence-2 hit before/after Camille's wing.
// 1193 ms: 955; 1926 and 2818 ms: 1138. Same target group, no stage bonus
// at either point. Use legal separated sequences to isolate the two states.
const probe=records.find(r=>r.reportId==='386ce2af6e6e');
const {m,p}=scenario(probe);
const camille=p.members.find(b=>m.ops[b.id].key==='camille').id;
const step=m.ops[p.driver].actionProfile.basicSteps[0];
p.duration=5;
p.actions=[[0,p.driver,'basic',1],[step,p.driver,'basic',2],[1.088,camille,'battle'],
  [3,p.driver,'basic',1],[3+step,p.driver,'basic',2]].map(([time,actor,kind,seq],id)=>({time,actor,kind,seq,id}));
const phase=simulate(m,p);
if(phase.rows.some(r=>!r.valid))throw Error('Isolated damage probe has an invalid action');
function nonCrit(hit){return hit.damage/(1+hit.crit*hit.critBonus);}
const expectedNonCrit=id=>{
  const hit=phase.rows.find(r=>r.id===id).events.find(e=>e.damage);
  return nonCrit(hit);
};
const beforeHit=expectedNonCrit(1),afterHit=expectedNonCrit(4);
console.table([{report:probe.reportId,unbuffedObserved:955,unbuffedModel:Math.round(beforeHit),
  buffedObserved:1138,buffedModel:Math.round(afterHit),observedGainPct:((1138/955-1)*100).toFixed(2),
  modeledGainPct:((afterHit/beforeHit-1)*100).toFixed(2)}]);

assert.deepEqual([Math.round(beforeHit),Math.round(afterHit)],[955,1138],'Oct 22 non-critical pair');

// First available matching target and stage under Camille's wing in the
// older reports. Their uploader does not identify individual criticals.
const olderHits=records.filter(record=>record.openingDamageProbe).map(record=>{
  const {m,p}=scenario(record),cam=p.members.find(b=>m.ops[b.id].key==='camille');
  p.actions=[{id:'apply',time:0,kind:'battle',actor:cam.id},{id:'chain',time:0,kind:'chain',actor:p.driver}];
  const row=simulate(m,p).rows.find(r=>r.id==='chain');
  const {stage,value}=record.openingDamageProbe;
  const label=stage===m.ops[p.driver].chainIds.length?'강력한 일격':'일반 공격 '+stage+'단';
  const hit=row.events.filter(e=>e.label===label).at(-1);
  return {report:record.reportId,stage,observed:value,
    modeledNonCrit:Math.round(nonCrit(hit)),modeledCrit:Math.round(nonCrit(hit)*(1+hit.critBonus))};
});
console.table(olderHits);

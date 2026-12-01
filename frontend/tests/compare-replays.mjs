// Re-run the frozen input reconstruction from the first three heat reports.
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
const results=records.map(record=>{
  const {m,p}=scenario(record);
  // Only the fixed comparison uses the first study's logged break overlay.
  const target=m.targets[p.target];
  const controlled={...m,targets:{...m.targets,[p.target]:{...target,staggerGauge:0}}};
  const fixed=simulate(controlled,p),single=simulate(m,p);
  let finisher=null;
  if(record.observedFinisher!=null){
    const observed={time:record.observedFinisher,actor:p.driver,kind:'finisher',id:'observed'};
    const row=simulate(m,{...p,actions:[...p.actions,observed]}).rows.find(r=>r.id==='observed');
    finisher=row.valid?'실행':row.reason;
  }
  return {report:record.reportId,observedDps:Math.round(record.measuredDamage/p.duration),
    oldDps:Math.round(record.previousDps),fixedDps:replayDps(fixed,record,true),singleTargetDps:replayDps(single,record,false),
    previousAccepted:record.previousAccepted,fixedAccepted:fixed.rows.filter(r=>r.valid).length,inputs:p.actions.length,
    breakTimes:single.log.filter(e=>e.brokenUntil!=null).map(e=>e.time),observedFinisher:finisher};
});
console.table(results);

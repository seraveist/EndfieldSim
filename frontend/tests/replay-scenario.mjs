import {readFile} from 'node:fs/promises';
import {loadModel,makePlan} from '../model.mjs';
const model=await loadModel(async p=>JSON.parse(await readFile(new URL('../../data/'+p+'.json',import.meta.url))));
export const records=JSON.parse(await readFile(new URL('fixtures/heat-replays.json',import.meta.url)));

export function scenario(record){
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

export function openingScenario(p,m,anchorSeq){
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

// Standalone diagnostic. Run from any directory with node frontend/tests/rodin-cryo-cycle.mjs.
// All damage is calculated by the production engine. Published damage is used only after simulation.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,makePlan,weaponSlots} from '../model.mjs';
import {simulate} from '../engine.mjs';
const readJson=async path=>JSON.parse(await readFile(new URL(path,import.meta.url)));
const fixture=await readJson('fixtures/rodin-cryo-cycle.json');
const model=await loadModel(path=>readJson('../../data/'+path+'.json'));
const plan=makePlan(model,'cryo');
Object.assign(plan,{duration:fixture.duration,target:fixture.target,defense:100,initialSp:200,charged:true});
const actors=Object.fromEntries(plan.members.map(b=>[model.ops[b.id].key,b.id]));
for(const build of plan.members){
  const {weaponSkillRanks,...published}=fixture.members.find(b=>b.id===build.id);
  Object.assign(build,published,{stage:4,nodes:true,weaponStage:4});
  build.essence=weaponSlots(model,build).map(s=>weaponSkillRanks[s.key]-s.low);
  assert.ok(weaponSlots(model,build).every(s=>s.rank===weaponSkillRanks[s.key]));
}
// The report records damage and action spans, not a stream of button presses.
// The opening Yvonne 1–4 advanced to her recorded Final Strike without recorded damage.
// Her 14.710s post-freeze Final Strike is attempted directly. The 15.436s combo
// marker has no damage; preserve it in the original input comparison.
// Tangtang was controlled for the first chain (stagger at 9.730s), then Yvonne.
// The last two ultimates use first/last hit anchors subject to legal cast recovery.
// Distances, exact input times and individual critical outcomes are unknown.
plan.actions=fixture.reconstructedInputs.map(([time,key,kind,seq,contact],id)=>({id,time,actor:actors[key],kind,seq,contact}));
const contacts=Object.entries(fixture.observedCompanionContactMs).flatMap(([key,times])=>{
  const [actor,seq,component]=key.split('/');
  return times.map(ms=>({actor:actors[actor],time:ms/1000,seq:Number(seq),component}));
});
const sum=values=>values.reduce((acc,v)=>acc+v,0);
const measured=fixture.measuredDamage;
const observedAllies=sum(Object.values(fixture.observedCompanionDamage));
const opMeasured=Object.fromEntries(Object.entries(fixture.observedSkillHits).map(([op,skills])=>
  [op,sum(Object.values(skills).map(s=>s.damage))]));
assert.equal(sum(Object.values(opMeasured)),measured);
const noAI=simulate(model,{...plan,companionBasics:false});
const fixedContacts=simulate(model,plan,{companionContacts:contacts});
const estimated=simulate(model,plan);
function summarize(mode,r,denominator){
  assert.ok(Math.abs(sum(Object.values(r.totals))-r.total)<1e-5);
  return {mode,observed:denominator,model:Math.round(r.total),dps:Math.round(r.dps),
    pctOfObserved:+(100*r.total/denominator).toFixed(2),
    allyHits:r.log.filter(e=>e.companion).length,allyDamage:Math.round(sum(Object.values(r.companionTotals)))};
}
console.table([summarize('controlled actions and skills',noAI,measured-observedAllies),
  summarize('recorded ally contacts',fixedContacts,measured),summarize('automatic ally attacks',estimated,measured)]);
assert.equal(fixedContacts.log.filter(e=>e.companion).length,contacts.length);
console.table(Object.entries(actors).map(([key,id])=>({operator:key,observed:opMeasured[key],simulated:Math.round(fixedContacts.totals[id]),
  allyObserved:fixture.observedCompanionDamage[key],allySimulated:Math.round(fixedContacts.companionTotals[id])})));
for(const actor of ['yvonne','tangtang']){
  const row=fixedContacts.rows.find(r=>r.actor===actors[actor]&&r.kind==='ultimate');
  const hits=row.events.filter(e=>e.damage),[time,...values]=fixture.finalHits[actor];
  console.log(actor,'ultimate',hits.length,Math.round(row.damage),'vs',fixture.observedSkillHits[actor].ultimate_skill,
    'final contacts',hits.filter(e=>e.time===hits.at(-1).time).map(e=>[e.time,Math.round(e.damage)]),'vs',time/1000,values);
}
console.table(fixedContacts.rows.map(r=>({time:r.time,op:model.ops[r.actor].key,action:r.kind+(r.seq??''),valid:r.valid,
  firstHit:r.events.find(e=>e.damage)?.time,damage:Math.round(r.damage),reason:r.reason})));
for(const shift of [-.1,.1]){
  const p={...plan,actions:plan.actions.map(a=>({...a,time:+(a.time+shift).toFixed(5)}))};
  console.log('Inputs shifted',shift,summarize('recorded contacts',simulate(model,p,{companionContacts:contacts}),measured));
}

// Sensitivity only: respect the order of damage/buff-producing actions, omit the
// zero-damage marker, and retry just time-locked inputs at the first legal ms.
// Both the fixed 31.570s cutoff and every damage formula are identical.
const ordered=[];
for(const a of plan.actions){
  if(a.kind==='combo'&&a.actor===actors.yvonne)continue;
  let time=Math.max(a.time,ordered.at(-1)?.time??0);
  while(time<plan.duration){
    const candidate={...a,time};
    const check=simulate(model,{...plan,actions:[...ordered,candidate]},{companionContacts:contacts});
    const row=check.rows.find(r=>r.id===a.id);
    if(row.valid||row.retryAt==null){ordered.push(candidate);break;}
    const next=Math.ceil(row.retryAt*1000)/1000;
    assert.ok(next>time,'A timed rejection must advance the clock');
    time=next;
  }
}
const queued=simulate(model,{...plan,actions:ordered},{companionContacts:contacts});
console.log('Order-preserving burst sensitivity',summarize('recorded contacts',queued,measured));
console.table(queued.rows.filter(r=>r.time!==plan.actions.find(a=>a.id===r.id).time)
  .map(r=>({actor:model.ops[r.actor].key,kind:r.kind,planned:plan.actions.find(a=>a.id===r.id).time,earliest:r.time})));
const queuedUlt=queued.rows.find(r=>r.actor===actors.yvonne&&r.kind==='ultimate');
console.log('Within cutoff',queued.rows.filter(r=>r.valid).length,'/',ordered.length,'of',plan.actions.length-1,
  'confirmed or reconstructed actions; Yvonne ultimate',queuedUlt.events.filter(e=>e.damage).length,Math.round(queuedUlt.damage));
assert.equal(ordered.length,plan.actions.length-1);
assert.ok(queued.rows.every(r=>r.valid));
const replayStrike=fixedContacts.rows.find(r=>r.actor===actors.yvonne&&r.talentFinal);
assert.ok(replayStrike?.events.some(e=>e.label==='강력한 일격'&&e.damage>0));

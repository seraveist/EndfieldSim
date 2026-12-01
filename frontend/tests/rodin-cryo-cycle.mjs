// Standalone diagnostic. Run from any directory with node frontend/tests/rodin-cryo-cycle.mjs.
// All damage is calculated by the production engine. Published damage is used only after simulation.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,makePlan,weaponSlots,rankData} from '../model.mjs';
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
    'final contacts',hits.filter(e=>e.time===hits.at(-1)?.time).map(e=>[e.time,Math.round(e.damage)]),'vs',time/1000,values);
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
function earliestLegal(inputs,engine=model){
  const ordered=[];
  for(const a of inputs){
    let time=Math.max(a.time,ordered.at(-1)?.time??0);
    while(time<plan.duration){
      const candidate={...a,time};
      const check=simulate(engine,{...plan,actions:[...ordered,candidate]},{companionContacts:contacts});
      const row=check.rows.find(r=>r.id===a.id);
      if(row.valid||row.retryAt==null){ordered.push(candidate);break;}
      const next=Math.ceil(row.retryAt*1000)/1000;
      assert.ok(next>time,'A timed rejection must advance the clock');
      time=next;
    }
  }
  return ordered;
}
const historical=simulate(model,{...plan,actions:earliestLegal(plan.actions)},{companionContacts:contacts});
console.log('Historical fixed accepted',fixedContacts.rows.filter(r=>r.valid).length,'/',plan.actions.length);
console.log('Historical 22 inputs after timing correction',summarize('earliest legal',historical,measured),
  'accepted',historical.rows.filter(r=>r.valid).length);

// The cast export distinguishes a parent cast from its projectiles/summons. A
// packet time is an observation, not the precise keypress. Use one whole chain
// for Tangtang; the confirmed fifth stage recovered SP at its target contact.
const castFile=await readJson('fixtures/rodin-cryo-casts.json');
const casts=castFile.casts;
function parent(actor,suffix,occurrence=0){
  const id=actors[actor];
  const matches=casts.filter(([ms,,owner,skill])=>ms>=0&&owner===id&&skill===id+'_'+suffix);
  assert.ok(matches[occurrence],actor+'/'+suffix);
  return matches[occurrence][0]/1000;
}
const y=actors.yvonne,tang=actors.tangtang;
const dodge=casts.find(c=>c[2]===y&&c[3]==='common_character_perfect_dodge');
assert.ok(dodge&&dodge[0]<dodge[1]&&dodge[1]===parent('yvonne','attack5')*1000);
const openingBasics=Array.from({length:4},(_,i)=>({id:'opening-'+i,actor:y,kind:'basic',seq:i+1,
  time:parent('yvonne','attack'+(i+1)),contact:false}));
const switches=[parent('tangtang','attack1'),parent('yvonne','attack1',1)];
const suffix={battle:'normal_skill',combo:'combo_skill',ultimate:'ultimate_skill'};
const legacy=plan.actions;
const packetActions=[legacy[0],...openingBasics,{id:'dodge',actor:y,kind:'perfectDodge',time:dodge[0]/1000},
  {...legacy[5],time:parent('yvonne','attack5')},
  {...legacy[6],time:switches[0]},{...legacy[7],time:switches[0]},
  {...legacy[8],time:switches[1]},{...legacy[9],time:switches[1]},
  ...legacy.slice(10).map(a=>({...a,time:a.kind==='basic'?parent('yvonne','attack5',1):
    parent(model.ops[a.actor].key,suffix[a.kind],a.id===legacy.at(-1).id?1:0)}))];
// For allied casts with an observed impact already used to reconstruct the
// original input, retain the independent client-based reconstruction as a
// second scenario. It avoids treating a delayed/batched packet as an extra
// cinematic after the fact.
const alliesWithImpact=new Set(legacy.filter(a=>a.actor!==y&&a.time>=10&&
  !(a.actor===actors.aglina&&a.kind==='combo')&&suffix[a.kind]).map(a=>a.id));
plan.actions=packetActions.map(a=>alliesWithImpact.has(a.id)?{...a,time:legacy.find(o=>o.id===a.id).time}:a);
const literal=simulate(model,{...plan,actions:packetActions},{companionContacts:contacts});
const packetQueued=simulate(model,{...plan,actions:earliestLegal(packetActions)},{companionContacts:contacts});
console.log('Exported cast times before / after retrying time locks', [literal,packetQueued].map(run=>({
  ...summarize('packet times',run,measured),accepted:run.rows.filter(r=>r.valid).length,actions:packetActions.length})));
const ordered=earliestLegal(plan.actions.filter(a=>!(a.kind==='combo'&&a.actor===actors.yvonne)));
const queued=simulate(model,{...plan,actions:ordered},{companionContacts:contacts});
console.log('Order-preserving burst sensitivity',summarize('recorded contacts',queued,measured));
console.table(queued.rows.filter(r=>r.time!==plan.actions.find(a=>a.id===r.id).time)
  .map(r=>({actor:model.ops[r.actor].key,kind:r.kind,planned:plan.actions.find(a=>a.id===r.id).time,earliest:r.time})));
const queuedUlt=queued.rows.find(r=>r.actor===actors.yvonne&&r.kind==='ultimate');
console.log('Within cutoff',queued.rows.filter(r=>r.valid).length,'/',ordered.length,'of',plan.actions.length-1,
  'confirmed or reconstructed actions; Yvonne ultimate',queuedUlt.events.filter(e=>e.damage).length,Math.round(queuedUlt.damage));
assert.equal(ordered.length,plan.actions.length-1);
assert.ok(queued.rows.every(r=>r.valid));
const replayStrike=queued.rows.find(r=>r.actor===actors.yvonne&&r.talentFinal);
assert.ok(replayStrike?.events.some(e=>e.label==='강력한 일격'&&e.damage>0));

// The uploader labels all 83 packets below as ultimate. Combo-critical weapon
// activations overlap that bucket; aggregate both sources without reassigning
// individual measured hits to the summon based on the size of the number.
const burst=earliestLegal(plan.actions);
const both=simulate(model,{...plan,actions:burst},{companionContacts:contacts});
assert.equal(burst.length,plan.actions.length);
assert.ok(both.rows.every(r=>r.valid));
console.table([summarize('buffered with recorded combo marker',both,measured)]);
const observed=fixture.yvonneBurstPacketsMs;
assert.equal(observed.length,fixture.observedSkillHits.yvonne.ultimate_skill.count);
assert.equal(sum(observed.map(hit=>hit[1])),fixture.observedSkillHits.yvonne.ultimate_skill.damage);
const finalMs=fixture.finalHits.yvonne[0];
const modeled=r=>r.rows.filter(a=>a.actor===actors.yvonne&&['ultimate','combo'].includes(a.kind))
  .flatMap(a=>a.events.filter(e=>e.damage));
const hits=modeled(both);
for(const [from,to] of [[0,24466],[24466,finalMs],[finalMs,fixture.duration*1000]]){
  const actual=observed.filter(([t])=>t>=from&&t<to);
  const sim=hits.filter(e=>e.time*1000>=from&&e.time*1000<to);
  console.log('Burst wall-time interval',from,to,'reported / simulated',actual.length,sim.length,
    sum(actual.map(h=>h[1])),Math.round(sum(sim.map(h=>h.damage))));
}
console.log('Weapon activation times (ms)',fixture.yvonneWeaponActivationMs);
assert.ok(fixture.yvonneWeaponActivationMs.every(t=>observed.some(([ms])=>ms===t)));
const full=simulate(model,{...plan,actions:burst,duration:fixture.duration+5},{companionContacts:contacts,diagnoseHits:true});
const late=modeled(full).filter(e=>e.label==='강화 막타'||e.label==='동결 추가타');
console.log('Terminal hits including post-cutoff diagnostics',late.map(e=>[e.time,Math.round(e.damage)]),
  'reported',fixture.finalHits.yvonne);
console.log('Burst action shifts (s)',both.rows.filter(r=>r.time!==plan.actions.find(a=>a.id===r.id).time)
  .map(r=>[model.ops[r.actor].key,r.kind,plan.actions.find(a=>a.id===r.id).time,r.time]));

const strikeTime=run=>run.rows.find(r=>r.talentFinal)?.events.find(e=>e.damage)?.time;
// Use the two independent action-span starts. Keep the actual hit and release
// out of the inputs, and leave the gameplay clocks and eligibility checks on.
const quick=fixture.observedQuickFinal;
const segmentStart=3;
const segmentOffset=quick.startMs/1000-segmentStart;
const localPlan={...plan,companionBasics:false,actions:[
  {id:'apply',time:0,actor:actors.tangtang,kind:'battle'},
  {id:'freeze',time:1,actor:actors.yvonne,kind:'battle'},
  {id:'strike',time:segmentStart,actor:actors.yvonne,kind:'basic'},
  {id:'slow',time:quick.overlappingGilbertaComboStartMs/1000-segmentOffset,actor:actors.aglina,kind:'combo'}
]};
const segment=simulate(model,localPlan);
assert.ok(segment.rows.every(r=>r.valid));
const segmentStrike=segment.rows.find(r=>r.talentFinal);
console.log('Source-span segment (s)',{hit:segmentOffset+strikeTime(segment),reported:quick.hitMs/1000,
  release:segmentOffset+segmentStrike.time+segmentStrike.duration,reportedSpanEnd:quick.endMs/1000});

const op=model.ops[actors.yvonne],profile=op.timingProfile.ultimateBarrage;
const span=fixture.observedBurstActionSpans;
const endHit=profile.end.hit/30;
const terminalTime=late[0].time;
const ultRow=full.rows.find(r=>r.actor===actors.yvonne&&r.kind==='ultimate');
const opening=ultRow.time+profile.opens/30;
const supportCuts=full.rows.filter(r=>r.actor!==actors.yvonne&&r.kind==='ultimate'&&r.time>=opening&&r.time<terminalTime);
assert.ok(supportCuts.every(r=>r.time+r.duration<=terminalTime-endHit));
const cutSeconds=sum(supportCuts.map(r=>model.ops[r.actor].timingProfile.skillWindows.ULT.seconds));
const activeSeconds=rankData(op,plan.members.find(b=>b.id===actors.yvonne),'ultimate').bb.duration;
console.log('Independent burst timing anchors (s)',{
  modeledOpening:opening,sourceOpening:span.firstStartMs/1000,modeledTerminalStart:terminalTime-endHit,
  sourceTerminalStart:span.terminalStartMs/1000,impactFromFirstSpan:span.firstStartMs/1000+activeSeconds+cutSeconds+endHit,
  impactFromTerminalSpan:span.terminalStartMs/1000+endHit,reportedImpact:finalMs/1000});

// Adjacent full-stack rapid shots use the same basic-attack modifiers as
// the two finishers. Reprice the nearest available shots on either side of the
// reported time without inserting the repriced damage into the rotation.
const shots=ultRow.events.filter(e=>e.label==='궁극기 연사');
const before=shots.findLast(e=>e.time<finalMs/1000),after=shots.find(e=>e.time>=finalMs/1000);
assert.ok(before&&late.length===2);
const quote=(e,ratio)=>({expected:Math.round(e.damage*ratio/e.ratio),
  ordinary:e.outcomes.ordinary==null?null:Math.round(e.outcomes.ordinary*ratio/e.ratio),
  critical:e.outcomes.critical==null?null:Math.round(e.outcomes.critical*ratio/e.ratio)});
for(const e of late){
  console.log('Terminal damage at available rapid-shot samples and at the modeled hit',e.label,
    [before,after,e].filter(Boolean).map(h=>({at:h.time,...quote(h,e.ratio),amp:h.amplification,susceptibility:h.susceptibility})));
}
const hp=model.targets[plan.target].clientMaxHpAt90;
const [,measuredFirst,measuredLast]=fixture.finalHits.yvonne;
assert.equal(fixture.damageBeforeTerminalPair+measuredFirst+measuredLast,measured);
const damageBefore=sum(both.log.filter(e=>e.time<finalMs/1000&&e.damage).map(e=>e.damage));
const missingBefore=fixture.damageBeforeTerminalPair-damageBefore;
const missingEnd=measuredFirst+measuredLast-(both.total-damageBefore);
console.log('Team damage split at reported terminal impact',{
  before:Math.round(damageBefore),beforePct:100*damageBefore/fixture.damageBeforeTerminalPair,
  atOrAfter:Math.round(both.total-damageBefore),missingBefore:Math.round(missingBefore),
  missingEnd:Math.round(missingEnd),endShareOfShortfall:missingEnd/(measured-both.total)});

console.log('Independent level-90 HP check',{hp,beforePair:fixture.damageBeforeTerminalPair,
  remainingBeforeLast:hp-fixture.damageBeforeTerminalPair-measuredFirst,creditedLast:measuredLast,totalMinusHp:measured-hp});

// The late paired damage levels are reported integers. Extrapolate one step
// from the last distinct high levels before looking at the first terminal hit.
const latePackets=observed.filter(([ms])=>ms>fixture.yvonneWeaponActivationMs.at(-1)&&ms<finalMs);
const levels=[...new Set(latePackets.map(([,d])=>d))].sort((a,b)=>a-b);
const high=levels.at(-1),previousHigh=levels.at(-2);
const projectedRapid=high+(high-previousHigh);
console.log('Last observed high / low pair and next high projected as primary terminal',
  {high,low:latePackets.at(-1)[1],projectedRapid,projectedPrimary:Math.round(projectedRapid*late[0].ratio/before.ratio),measuredFirst});

const {secondClear,nonlethal}=await readJson('fixtures/rodin-finisher-controls.json');
assert.equal(secondClear.damageBeforePair+secondClear.pair.first+secondClear.pair.last,secondClear.totalDamage);
const remaining=model.targets[secondClear.target].clientMaxHpAt90-secondClear.damageBeforePair-secondClear.pair.first;
console.log('Second clear, remaining HP / credited last hit',remaining,secondClear.pair.last);
const independentSteps=nonlethal.ordinaryFourthToFifthStartsMs.map(([start,end])=>end-start);
const meanError=frames=>sum(independentSteps.map(dt=>Math.abs(dt-frames*1000/30)))/independentSteps.length;
assert.ok(meanError(op.timingProfile.basicStepFrames[3])<50,'Ordinary release differs from independent neutral sequences');
console.log('Independent ordinary fourth-to-fifth casts (ms)',{samples:independentSteps.length,min:Math.min(...independentSteps),
  max:Math.max(...independentSteps),oldMeanAbsoluteError:meanError(1),nativeMeanAbsoluteError:meanError(op.timingProfile.basicStepFrames[3])});
const nativeImpactMs=endHit*1000,isolatedMs=nonlethal.hitMs-nonlethal.startMs;
console.log('Nonlethal end action, native / observed duration to impact (ms)',nativeImpactMs,isolatedMs,
  'no-damage marker to first rapid / drone hit (ms)',nonlethal.firstRapidHitMs-nonlethal.ultMarkerMs,
  nonlethal.firstDroneHitMs-nonlethal.comboMarkerMs);


// Duration observed between two packet events may be much shorter than their
// local animation. Only vary this one spawn-at-frame-zero combo in the
// diagnostic model. Native recovery, the independent combo-to-basic interval,
// and the primary report's combo-to-ultimate interval bound the sensitivity.
const yCombo=casts.find(r=>r[3]===y+'_combo_skill');
const yUlt=casts.find(r=>r[3]===y+'_ultimate_skill');
const cases=[
  ['native',op.timingProfile.skillWindows.CS.dilation],
  ['independent combo-to-basic',(nonlethal.nextBasicStartMs-nonlethal.comboMarkerMs)/1000],
  ['primary cast span',(yUlt[0]-yCombo[0])/1000]
];
for(const [assumption,seconds] of cases){
  const tp=op.timingProfile;
  const probe=assumption==='native'?model:{...model,ops:{...model.ops,[y]:{...op,timingProfile:{...tp,
    skillWindows:{...tp.skillWindows,CS:{...tp.skillWindows.CS,dilation:seconds,seconds}}}}}};
  const actions=earliestLegal(plan.actions,probe);
  const run=simulate(probe,{...plan,actions},{companionContacts:contacts});
  const extended=simulate(probe,{...plan,actions,duration:plan.duration+5},{companionContacts:contacts});
  const terminal=extended.log.find(e=>e.label==='강화 막타');
  assert.equal(run.rows.filter(r=>r.valid).length,plan.actions.length);
  console.log('Combo-to-ultimate sensitivity',{assumption,seconds,combo:actions.find(a=>a.actor===y&&a.kind==='combo').time,
    ult:actions.find(a=>a.actor===y&&a.kind==='ultimate').time,strike:strikeTime(run),terminal:terminal.time,
    terminalHitsInside:run.log.filter(e=>['강화 막타','동결 추가타'].includes(e.label)).length,
    total:Math.round(run.total),dps:Math.round(run.dps),percent:100*run.total/measured});
}

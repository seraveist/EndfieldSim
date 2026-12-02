import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,defaultBuild,expectedDamage,skillRow,weaponSlots} from '../model.mjs';
import {simulate} from '../engine.mjs';

const readJson=async path=>JSON.parse(await readFile(new URL(path,import.meta.url)));
const fixture=await readJson('fixtures/rodin-rossi-probe.json');
const model=await loadModel(path=>readJson('../../data/'+path+'.json'));
const {camille,rossi}=fixture;
const supportedDamage=Object.entries(fixture.observedDamage)
  .filter(([id])=>model.ops[id]).reduce((sum,[,damage])=>sum+damage,0);
const observedTotal=Object.values(fixture.observedDamage).reduce((sum,damage)=>sum+damage,0);
console.log(fixture.source, fixture.durationMs/1000, {observedTotal,supportedDamage});

// Isolate the first Camille cast. The report's damage and impact time are used
// for comparison after simulation. Assume max promotion and unlocked nodes.
const build={...defaultBuild(model,camille.build.id),...camille.build,weaponStage:4};
build.essence=weaponSlots(model,build).map(slot=>camille.weaponSkillRanks[slot.key]-slot.low);
assert.ok(weaponSlots(model,build).every(slot=>slot.rank===camille.weaponSkillRanks[slot.key]));
const driver=defaultBuild(model,'chr_0025_ardelia');
const plan={
  members:[driver,build],driver:driver.id,target:fixture.target,
  duration:fixture.durationMs/1000,defense:100,initialSp:200,charged:false,
  flight:.25,companionBasics:false,
  actions:[{id:'first-battle',time:camille.castMs/1000,actor:build.id,kind:'battle'}]
};
const run=simulate(model,plan,{diagnoseHits:true});
assert.ok(run.rows[0].valid);
const impacts=run.rows[0].events.filter(e=>e.damage);
assert.equal(impacts.length,1);
const [hit]=impacts;
console.log('Camille first battle', {
  observedMs:camille.hitMs,simulatedMs:Math.round(hit.time*1000),
  observedDamage:camille.damage,expectedDamage:Math.round(hit.damage),
  ordinary:Math.round(hit.outcomes.ordinary),critical:Math.round(hit.outcomes.critical)
});

// Only compare ratios within Rossi's opening chain. The first observed hit is
// the reference for the shared attack, defense, resistance and bonus factor.
const skills=await readJson('../../data/skills/'+rossi.id+'.json');
const basicRatio=seq=>skillRow(skills[rossi.id+'_attack'+seq],rossi.basicRank).bb.atk_scale;
const baseDamage=rossi.basic1[1]/basicRatio(1);
const secondStage=expectedDamage(baseDamage,basicRatio(2)/2,0,0,0,0);
const thirdStage=expectedDamage(baseDamage,basicRatio(3)/2,0,0,0,0);
assert.ok(rossi.basic2.every(([,damage])=>Math.abs(secondStage-damage)<=1));
console.table([
  ['Rossi basic 2, equal split',rossi.basic2[0][1],secondStage],
  ['Rossi basic 3, equal split',rossi.basic3[0][1],thirdStage],
  ['Rossi basic 3, critical branch',rossi.basic3[1][1],expectedDamage(rossi.basic3[0][1],1,0,0,1,.5)]
].map(([sample,recorded,predicted])=>({sample,recorded,predicted:Math.round(predicted),
  signedErrorPct:+(100*(predicted/recorded-1)).toFixed(2)})));
console.log('Rossi skill casts (ms)', {combo:rossi.comboCastMs,battle:rossi.battleCastMs,ultimate:rossi.ultimateCastMs});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,makePlan,sheet,weaponSlots,expectedDamage} from '../model.mjs';
import {simulate} from '../engine.mjs';
const m=await loadModel(async path=>JSON.parse(await readFile(new URL('../../data/'+path+'.json',import.meta.url))));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} ≠ ${b}`);
const action=(id,time,actor,kind,seq)=>({id,time,actor,kind,seq});
const base=(preset='heat')=>{const p=makePlan(m,preset);p.actions=[];return p;};
test('Neutral damage and expected critical use the audited numbers',()=>{
  const sample=m.rules.acceptance.neutralCrit;
  near(expectedDamage(1000,2,100,0,0,.5),sample.nonCrit);
  near(expectedDamage(1000,2,100,0,.05,.5),sample.expected);
});
for(const preset of ['heat','cryo'])test(preset+' has a deterministic legal 60s opening with conserved damage',()=>{
  const p=makePlan(m,preset),r=simulate(m,p);
  assert.deepEqual(r.rows.filter(x=>!x.valid).map(x=>[x.id,x.reason]),[]);
  assert.equal(r.rows.length,p.actions.length);assert.ok(r.total>0);
  near(r.total,r.log.reduce((acc,v)=>acc+(v.damage??0),0));near(r.dps,r.total/60);
  assert.equal(simulate(m,p).total,r.total);assert.ok(r.log.every(x=>x.time<60));
  assert.ok(r.points.every(x=>x.sp>=0&&x.sp<=300));
});
test('SP shortage and exact eligibility boundary never execute a failed cast',()=>{
  const p=base();p.initialSp=82;const cam=p.members[1].id;
  p.actions=[action('early',2.24,cam,'battle'),action('ready',2.25,cam,'battle')];
  const r=simulate(m,p);assert.match(r.rows[0].reason,/SP 부족/);near(r.rows[0].damage,0);assert.ok(r.rows[1].valid);near(r.rows[1].spBefore,100);
});
test('Frame-based Camille return can make an adjacent battle legal',()=>{
  const p=base();const [l,c,w,a]=p.members.map(b=>b.id);
  p.initialSp=164;p.actions=[action('first',0,c,'battle'),action('chain',0,l,'chain'),action('grenade',1.4,w,'combo'),action('cs',3.8,c,'combo')];
  const run=at=>simulate(m,{...p,actions:[...p.actions,action('test',at,a,'battle')]}).rows.at(-1);
  // Choose the initial resource so the final strike and natural regen still leave less than 100.
  p.initialSp=124;assert.equal(run(5.36).valid,false);assert.equal(run(5.37).valid,true);
});
test('Projectile hit opens a trigger, cooldown blocks a second input',()=>{
  const p=base();const [,c,w]=p.members.map(b=>b.id);p.flight=.25;
  p.actions=[action('cast',0,c,'battle'),action('early',.64,w,'combo'),action('hit',.65,w,'combo'),action('again',3,w,'combo')];
  const r=simulate(m,p);assert.match(r.rows[1].reason,/트리거/);assert.ok(r.rows[2].valid);assert.match(r.rows[3].reason,/쿨타임/);
});
test('Moving a valid Laevatain battle before the 4th stack changes its variant',()=>{
  const p=makePlan(m,'heat'),baseline=simulate(m,p),emp=baseline.rows.find(r=>r.variant==='4스택 강화형');assert.ok(emp);
  const a=p.actions.find(a=>a.id===emp.id), driver=p.members[0].id;
  // Swap order with the preceding Final Strike so the cast reads the previous stack count.
  p.actions=p.actions.filter(x=>!(x.actor===driver&&x.kind==='chain'&&x.time<emp.time&&x.time>emp.time-6));
  const row=simulate(m,p).rows.find(r=>r.id===a.id);assert.ok(row.valid);assert.equal(row.variant,'기본형');
});
test('Yvonne combo has four pulses and one explosion; ending exactly at the explosion clips it',()=>{
  const p=makePlan(m,'cryo'),r=simulate(m,p),cs=r.rows.find(v=>v.actor===p.driver&&v.kind==='combo');
  assert.deepEqual(cs.events.filter(e=>e.damage).map(e=>Math.round(e.ratio*100)),[80,80,80,80,160]);
  p.duration=cs.events.find(e=>e.label==='종료 폭발').time;const truncated=simulate(m,p);
  assert.equal(truncated.rows.find(v=>v.id===cs.id).events.filter(e=>e.damage).length,4);
});
test('Controlled basic steps need their predecessor, locked actors cannot double cast',()=>{
  const p=base(),driver=p.members[0].id,other=p.members[1].id;
  p.actions=[action('skip',0,driver,'basic',2),action('off',0,other,'chain'),action('first',.1,driver,'basic',1),action('overlap',.15,driver,'battle')];
  const rows=simulate(m,p).rows;assert.match(rows[0].reason,/선행/);assert.match(rows[1].reason,/교대/);assert.ok(rows[2].valid);assert.match(rows[3].reason,/행동 중/);
});
test('Weapon essence, promotion nodes and gear set threshold independently affect sheet',()=>{
  const p=base(),b=p.members[0],start=sheet(m,b).attack;b.essence[0]=2;
  assert.ok(weaponSlots(m,b)[0].rank>1);assert.ok(sheet(m,b).attack>start);
  b.nodes=false;assert.ok(sheet(m,b).attack<start+300);b.nodes=true;
  const sample=m.rules.parties.heat.gearTest;b.gear=[...sample.pieces,''];
  assert.equal(sheet(m,b).activeSets[0].id,sample.set);b.gear[2]='';assert.equal(sheet(m,b).activeSets.length,0);
});

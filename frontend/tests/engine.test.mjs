import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadModel,defaultBuild,makePlan,companionPauses,combatTalents,sheet,weaponSlots,expectedDamage} from '../model.mjs';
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
test('Camille recovery remains on her actor clock after the shared slowdown ends',()=>{
  const p=base();const [l,c,w,a]=p.members.map(b=>b.id);
  p.initialSp=164;p.actions=[action('first',0,c,'battle'),action('chain',0,l,'chain'),action('grenade',1.4,w,'combo'),action('cs',3.8,c,'combo')];
  const run=at=>simulate(m,{...p,actions:[...p.actions,action('test',at,a,'battle')]}).rows.at(-1);
  // Choose the initial resource so the final strike and natural regen still leave less than 100.
  p.initialSp=135;
  assert.ok(run(5.36).spBefore<100);assert.ok(run(5.37).spBefore>=100);
  assert.match(run(5.36).reason,/SP 부족/);assert.ok(run(5.37).valid);
});
test('Projectile hit opens a trigger, cooldown blocks a second input',()=>{
  const p=base();const [,c,w]=p.members.map(b=>b.id);p.flight=.25;
  p.actions=[action('cast',0,c,'battle'),action('early',.64,w,'combo'),action('hit',.65,w,'combo'),action('again',3,w,'combo')];
  const r=simulate(m,p);assert.match(r.rows[1].reason,/트리거/);assert.ok(r.rows[2].valid);assert.match(r.rows[3].reason,/쿨타임/);
});
test('Moving a valid Laevatain battle before the 4th stack changes its variant',()=>{
  const p=makePlan(m,'heat');p.initialSp=300;
  const baseline=simulate(m,p),emp=baseline.rows.find(r=>r.variant==='4스택 강화형');assert.ok(emp);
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

test('Ardelia evaluates Arts Infliction after eligible Final Strike absorption',()=>{
  const p=base(),[l,c,,a]=p.members.map(b=>b.id);
  p.actions=[action('heat',0,c,'battle'),action('chain',0,l,'chain'),action('combo',3.22,a,'combo')];
  assert.ok(simulate(m,p).rows.at(-1).valid);
  p.members[0].nodes=false;assert.match(simulate(m,p).rows.at(-1).reason,/트리거/);
  p.actions.shift();assert.ok(simulate(m,p).rows.at(-1).valid);
});
test('Physical Vulnerability blocks Ardelia after Heat absorption',()=>{
  const p=base();p.members[2]=base('cryo').members[3];p.charged=true;
  const [l,c,g,a]=p.members.map(b=>b.id);
  p.actions=[action('heat',0,c,'battle'),action('nature',.7,g,'ultimate'),action('lift',3,g,'combo'),
    action('heat2',7,c,'battle'),action('chain',7,l,'chain'),action('after',10.3,a,'combo')];
  const r=simulate(m,p);assert.ok(r.rows.slice(0,-1).every(x=>x.valid));
  const point=r.points.findLast(x=>x.time<=10.3);
  assert.equal(point.inf,null);assert.ok(point.stacks>0);assert.equal(point.physicalStacks,1);
  assert.match(r.rows.at(-1).reason,/트리거/);
});
test('Yvonne consuming Cryo opens no Ardelia window until a later Final Strike',()=>{
  const p=base('cryo');p.members[3]=base().members[3];p.initialSp=300;
  const [y,t,,a]=p.members.map(b=>b.id);
  p.actions=[action('cryo',0,t,'battle'),action('consume',1,y,'battle'),action('early',1.76,a,'combo'),
    action('final',3,y,'chain'),action('valid',6,a,'combo')];
  const r=simulate(m,p);assert.match(r.rows[2].reason,/트리거/);assert.ok(r.rows.at(-1).valid);
});
test('Node, full break, subsequent hit, one finisher and exact recovery have separate effects',()=>{
  const p=base(),[l,c,w]=p.members.map(b=>b.id);
  const model={...m,targets:{sample:{...m.targets.eny_0051_rodin,staggerGauge:20,staggerRecovery:4}}};
  p.target='sample';p.initialSp=200;
  p.actions=[action('early',0,l,'finisher'),action('heat',0,c,'battle'),action('grenade',1,w,'combo'),
    action('finish',1.9,l,'basic',1),action('again',3.8,l,'finisher'),action('after',5.9,l,'finisher')];
  const r=simulate(model,p),hits=r.rows[3].events.filter(e=>e.damage);
  assert.ok(!r.rows[0].valid&&!r.rows[4].valid&&!r.rows[5].valid);
  assert.equal(r.rows[3].executedKind,'finisher');assert.equal(r.log.filter(e=>e.node===10).length,1);
  near(r.rows[2].events.find(e=>e.damage).breakMultiplier,1);
  assert.deepEqual(hits.map(e=>e.time),[2.0667,3.45]);assert.ok(hits.every(e=>e.breakMultiplier===1.3));
  near(hits[1].ratio/hits[0].ratio,4);
  assert.equal(r.rows[3].events.filter(e=>e.label==='SP 회복 +100').length,1);
  assert.ok(!r.rows[3].events.some(e=>e.label.includes('아델리아 연계')));
  near(r.points.findLast(e=>e.time===5.9).gauge,20);
  p.target='neutral';assert.ok(!simulate(model,p).log.some(e=>e.brokenUntil));
});
test('Cold and Heat share a gauge and retain fractional poise',()=>{
  const p=base('cryo');p.target='eny_0051_rodin';const [y,t]=p.members.map(b=>b.id);
  p.actions=[action('y',0,y,'chain'),action('change',3.4,t,'swap'),action('t',3.4,t,'chain'),action('shots',8,t,'battle')];
  assert.deepEqual(simulate(m,p).log.filter(e=>e.label.startsWith('불균형 수치')).map(e=>e.gauge),[263,245,243,241,239,237,235]);
  const heat=base();heat.target=p.target;heat.actions=[action('bullets',0,heat.members[2].id,'battle')];
  const hr=simulate(m,heat);near(hr.log.find(e=>e.gauge!=null).gauge,280-5/3);near(hr.points.at(-1).gauge,275);
});
test('Both battle forms apply P1 only to the extra hit and return SP on impact',()=>{
  for(const transformed of [false,true]){
    const p=makePlan(m);p.charged=true;p.actions=p.actions.filter(a=>a.time<=18.2);
    const last=p.actions.at(-1);
    if(transformed){p.actions.splice(-1,0,action('ult',18.2,p.driver,'ultimate'));last.time=20.3;}
    const compare=potential=>{p.members[0].potential=potential;return simulate(m,p).rows.find(r=>r.id===last.id);};
    const a=compare(0),b=compare(1);assert.ok(a.valid&&b.valid);
    const x=a.events.find(e=>e.label==='4스택 추가타'),z=b.events.find(e=>e.label==='4스택 추가타');
    near(z.ratio/x.ratio,1.2);near(b.events.find(e=>e.damage).ratio,a.events.find(e=>e.damage).ratio);
    assert.equal(b.events.find(e=>e.label==='SP 반환 +20').time,z.time);
    assert.ok(!a.events.some(e=>e.label.startsWith('SP 반환')));
  }
});
test('Enhanced manual steps equal the macro and use the four-stage sequence',()=>{
  const p=base();p.charged=true;const l=p.driver,ult=action('ult',0,l,'ultimate');
  p.actions=[ult,action('chain',3,l,'chain')];const macro=simulate(m,p).rows[1];
  p.actions=[ult,...[3,3.6,4.53333,5.03333].map((t,i)=>action('b'+i,t,l,'basic',i+1)),action('bad',7,l,'basic',5)];
  const r=simulate(m,p);assert.ok(r.rows.slice(1,-1).every(x=>x.valid));assert.ok(!r.rows.at(-1).valid);
  const hits=r.rows.slice(1,-1).flatMap(x=>x.events.filter(e=>e.damage));
  assert.deepEqual(hits.map(e=>e.time),macro.events.filter(e=>e.damage).map(e=>e.time));near(hits.reduce((n,e)=>n+e.damage,0),macro.damage);
});
test('A chain converts its next scheduled press if another operator breaks the target',()=>{
  const p=base(),[l,c]=p.members.map(b=>b.id);p.target='small';
  const model={...m,targets:{small:{...m.targets.eny_0051_rodin,staggerGauge:10}}};
  p.actions=[action('chain',0,l,'chain'),action('heat',0,c,'battle')];
  const row=simulate(model,p).rows[0];assert.equal(row.variant,'체인 중 처형');
  assert.equal(row.events.filter(e=>e.label==='처형 시작').length,1);
  assert.ok(!row.events.some(e=>e.label==='강력한 일격'));assert.ok(row.duration<model.ops[l].timingProfile.sequenceSeconds);
});
test('Aug 30 Rhodagn cold report reproduces the first six gauge decrements',()=>{
  const p=base('cryo');p.target='eny_0051_rodin';p.initialSp=300;const [y,t,x]=p.members.map(b=>b.id);
  // The fixture compares hit order and gauge values; the input times below are reconstructed.
  p.actions=[action('crystals',0,x,'battle'),action('y1',0,y,'chain'),action('swap1',3.4,t,'swap'),
    action('t1',3.4,t,'chain'),action('x',7,x,'combo'),action('t',8.15,t,'combo'),
    action('swap2',9.25,y,'swap'),action('consume',9.25,y,'battle'),action('y2',10.5,y,'chain')];
  const r=simulate(m,p);assert.deepEqual(r.rows.filter(row=>!row.valid).map(row=>[row.id,row.reason]),[]);
  assert.deepEqual(r.log.filter(e=>e.label.startsWith('불균형 수치')).map(e=>e.gauge),[263,245,235,225,215,198]);
});
test('Eight pilot profiles cover all stages and conserve the finisher multiplier',()=>{
  for(const o of Object.values(m.ops)){
    const profile=o.actionProfile,tp=o.timingProfile;
    assert.equal(profile.basicSteps.length,o.chainIds.length);assert.equal(profile.basicExclusive.length,profile.basicSteps.length);
    assert.ok(Math.abs(profile.basicSteps.reduce((sum,dt)=>sum+dt,0)-tp.sequenceSeconds)<.001);
    const times=profile.finisherHits??tp.finisher.hits;assert.equal(times.length,profile.finisherShares.length);
    assert.ok(times.every((dt,i)=>dt>0&&dt<=tp.finisher.seconds&&(i===0||dt>=times[i-1])));
    near(profile.finisherShares.reduce((sum,f)=>sum+f,0),1);
  }
});
test('A 3-piece cooldown modifier leaves 85% of the base combo cooldown',()=>{
  const p=base(),[,cam,wolf]=p.members;
  const equip=Object.keys(m.gear).filter(id=>m.gear[id].suitID==='suit_combo_cd01');
  // Use one body, one glove and one accessory from the same set.
  wolf.gear=[...['_body_','_hand_','_edc_'].map(part=>equip.find(id=>id.includes(part))),''];
  assert.ok(wolf.gear.slice(0,3).every(Boolean));
  p.actions=[action('heat',0,cam.id,'battle'),action('combo',1,wolf.id,'combo')];
  const withSet=simulate(m,p);
  wolf.gear[2]='';
  const withoutSet=simulate(m,p);
  assert.ok(withSet.rows[1].valid&&withoutSet.rows[1].valid);
  near(withSet.team[wolf.id].cd.combo-1,(withoutSet.team[wolf.id].cd.combo-1)*.85);
  const bonus=result=>result.rows[1].events.find(e=>e.damage).bonus-result.team[wolf.id].stats.attrs[51]-(result.team[wolf.id].stats.attrs[33]??0);
  near(bonus(withSet)-bonus(withoutSet),.2);
});
test('Skill SP recovery activates separate team ATK and set damage windows',()=>{
  const p=base(),[driver,cam]=p.members;
  cam.weapon='wpn_lance_0015';
  cam.gear=['item_equip_t4_suit_atb01_body_05','item_equip_t4_suit_atb01_hand_03','item_equip_t4_suit_atb01_edc_04',''];
  p.actions=[action('apply',0,cam.id,'battle'),action('chain',0,driver.id,'chain'),
    action('combo',4,cam.id,'combo'),action('buffed',6,driver.id,'basic',1),
    action('setExpired',22,driver.id,'basic',1),action('bothExpired',27,driver.id,'basic',1)];
  const r=simulate(m,p),s=r.team[driver.id],weapon=r.team[cam.id].weapon;
  assert.ok(r.rows.every(row=>row.valid));
  const first=id=>r.rows.find(row=>row.id===id).events.find(e=>e.damage);
  const before=first('chain'),during=first('buffed'),later=first('setExpired'),expired=first('bothExpired');
  near(before.attack,s.stats.attack);
  near(during.attack,s.stats.attack+weapon.atk_up*s.stats.attackPerPct);
  near(later.attack,during.attack);near(expired.attack,before.attack);
  near(during.bonus-expired.bonus,.16+weapon.fire_dmg_up);
  near(later.bonus,expired.bonus);
});
test('Only a successful own skill pauses Twilight for its occupied time',()=>{
  const p=base(),[l,c]=p.members.map(b=>b.id);p.charged=true;
  const ult=action('ult',0,l,'ultimate');
  const expiration=simulate(m,{...p,actions:[ult]}).team[l].ult;
  p.actions=[ult,action('tooSoon',.1,l,'battle'),action('ally',2.2,c,'battle'),action('own',4,l,'battle'),
    action('late',expiration+.5,l,'basic',1)];
  const r=simulate(m,p);
  assert.ok(!r.rows[1].valid&&r.rows.slice(2).every(a=>a.valid));
  near(r.team[l].ult,expiration+r.rows[3].duration);
  assert.equal(r.rows.at(-1).seqCount,4);
});
test('The next basic stage survives a legal own battle skill and expires after idling',()=>{
  for(const preset of ['heat','cryo']){
    const p=base(preset),d=p.driver;
    const start=[action('first',0,d,'basic',1),action('skill',1,d,'battle')];
    const s=simulate(m,{...p,actions:start}).rows[1];
    assert.ok(s.valid);
    const run=delay=>simulate(m,{...p,actions:[...start,action('next',s.time+s.duration+delay,d,'basic',2)]}).rows.at(-1);
    assert.ok(run(.1).valid);assert.match(run(1).reason,/선행/);
  }
});
test('Ardelia uses the projectile source stage and native scale for each pellet',()=>{
  const p=base(),a=p.members[3].id;p.driver=a;p.actions=[action('chain',0,a,'chain')];
  const row=simulate(m,p).rows[0];
  for(const [stage,count,ratio] of [[1,1,.54],[2,2,.36],[3,15,.06]]){
    const hits=row.events.filter(e=>e.label==='일반 공격 '+stage+'단');
    assert.equal(hits.length,count);for(const e of hits)near(e.ratio,ratio);
  }
});
test('Overlapping combos spare the latest caster and delay the previous caster’s pending impact',()=>{
  const p=base(),[l,c,,a]=p.members.map(b=>b.id);
  p.actions=[action('heat',0,c,'battle'),action('chain',0,l,'chain'),action('first',4,a,'combo'),action('second',4.2,c,'combo')];
  const r=simulate(m,p);
  assert.ok(r.rows.every(row=>row.valid));
  // The new 0.6-second slowdown at 5% replaces Ardelia’s remaining slowdown.
  near(r.rows[2].events.find(e=>e.damage).time,4+.65+p.flight+.6*.95);
  near(r.rows[3].events.find(e=>e.damage).time,4.2+m.ops[c].timingProfile.skillHits.CS[0].at);
  near(r.rows[2].duration,m.ops[a].timingProfile.skillWindows.CS.seconds+.6*.95);
});
test('Ally cinematics pause SP, Twilight and the weapon countdown after its release',()=>{
  const p=base(),[l,c]=p.members.map(b=>b.id);
  p.initialSp=0;p.charged=true;p.members[0].weapon='wpn_sword_0006';
  const ult=action('twilight',0,l,'ultimate'),ally=action('ally',4,c,'ultimate');
  const cut=m.ops[l].timingProfile.skillWindows.ULT.seconds,otherCut=m.ops[c].timingProfile.skillWindows.ULT.seconds;
  const plain=simulate(m,{...p,duration:8,actions:[ult]});
  const probeTime=plain.team[l].ult+1;
  const r=simulate(m,{...p,duration:28,actions:[ult,ally,action('probe',probeTime,l,'basic',1),action('later',26,l,'basic',1)]});
  assert.ok(r.rows[2].transformed&&r.rows[3].valid);
  const bonus=row=>row.events.find(e=>e.damage).bonus;
  near(bonus(r.rows[2])-bonus(r.rows[3]),r.team[l].weapon.normal_atk_up);
  const edges=r.log.filter(e=>e.effectKey==='ultimateBasicDamage');
  assert.deepEqual(edges.map(e=>e.label),['무기 효과 발동','무기 효과 종료']);
  near(edges[0].time,cut);near(edges[1].time,cut+otherCut+r.team[l].weapon.duration);
  near(plain.sp,(8-cut)*8);
  near(r.points.findLast(v=>v.time===4).sp,(4-cut)*8);
  near(r.points.findLast(v=>Math.abs(v.time-4-otherCut)<1e-5).sp,(4-cut)*8);
});
test('Support set excludes its wearer and overlapping wearers give one ally bonus',()=>{
  const p=base(),[l,c,,a]=p.members;p.initialSp=300;
  const gear=Object.keys(m.gear).filter(id=>m.gear[id].suitID==='suit_usp02');
  const pieces=[...['_body_','_hand_','_edc_'].map(part=>gear.find(id=>id.includes(part))),''];
  p.actions=[action('heat',0,c.id,'battle'),action('chain',0,l.id,'chain'),action('sheep',4,a.id,'combo'),
    action('consume',8,a.id,'battle'),action('next',10,l.id,'basic',1)];
  const run=(cam,ardelia)=>{
    c.gear=cam?pieces:['','','',''];a.gear=ardelia?pieces:['','','',''];
    const r=simulate(m,p);assert.ok(r.rows.every(x=>x.valid));
    return {own:r.rows[0].events.find(e=>e.damage).bonus-(r.team[c.id].stats.attrs[51]??0)-(r.team[c.id].stats.attrs[32]??0),
      bonus:r.rows.at(-1).events.find(e=>e.damage).bonus,trigger:r.rows[3].events.some(e=>e.label==='식양의 숨결 발동')};
  };
  const none=run(false,false),one=run(false,true),both=run(true,true);
  near(one.bonus-none.bonus,.16);near(both.bonus,one.bonus);near(both.own,none.own);
  assert.ok(one.trigger);
});
test('Twilight starts on cast and Hot Work can buff the same hit that applies Combustion',()=>{
  const p=base(),l=p.members[0];p.charged=true;
  const gear=Object.keys(m.gear).filter(id=>m.gear[id].suitID==='suit_fire_natr01');
  l.gear=['_body_','_hand_','_edc_'].map(part=>gear.find(id=>id.includes(part))).concat('');
  const ult=action('ult',0,l.id,'ultimate'),battle=action('battle',3,l.id,'battle');
  near(simulate(m,{...p,actions:[ult]}).team[l.id].ult,15);
  for(const transformed of [false,true]){
    const r=simulate(m,{...p,actions:transformed?[ult,battle]:[battle]},{initialMeltingFlame:4});
    const events=r.rows.at(-1).events;
    const first=events.find(e=>e.label==='배틀 스킬'),extra=events.find(e=>e.label==='4스택 추가타');
    near(extra.bonus-first.bonus,.5);
    assert.ok(events.findIndex(e=>e.label==='연소 부여')<events.indexOf(extra));
    assert.ok(!events.some(e=>e.label.startsWith('열기 부착')||e.label==='열기 폭발'));
  }
});
test('An opening basic with no target contact advances the chain without hit effects',()=>{
  const p=base(),d=p.driver;
  p.actions=[{...action('miss',0,d,'basic',1),contact:false},action('next',.4,d,'basic',2)];
  const r=simulate(m,p);
  assert.ok(r.rows.every(row=>row.valid));assert.equal(r.rows[0].damage,0);assert.ok(r.rows[1].damage>0);
});

test('Companion strikes yield to swaps and never change player resources, triggers or stagger',()=>{
  const p=base(),[driver,ally]=p.members.map(b=>b.id);
  p.target='eny_0051_rodin';p.duration=14;
  p.actions=[action('engage',0,driver,'basic',1),action('swap',5,ally,'swap'),action('attack',5,ally,'basic',1)];
  const withAllies=simulate(m,p),without=simulate(m,{...p,companionBasics:false});
  const hits=withAllies.log.filter(e=>e.companion);
  assert.ok(hits.some(e=>e.actor===ally&&e.time<5)&&hits.some(e=>e.actor===driver&&e.time>5));
  assert.ok(hits.every(e=>e.actor!==(e.time<5?driver:ally)));
  assert.deepEqual(withAllies.rows.map(r=>r.damage),without.rows.map(r=>r.damage));
  assert.deepEqual(withAllies.log.filter(e=>!e.companion),without.log);
  near(withAllies.total-without.total,hits.reduce((sum,e)=>sum+e.damage,0));
  near(withAllies.sp,without.sp);
  assert.equal(simulate(m,{...p,actions:[]}).total,0);
});
test('Observed ally contacts replace the AI schedule and obey [0,T) and driver ownership',()=>{
  const p=base();p.duration=2;
  const ally=p.members[2].id,contact={actor:ally,seq:1,component:'atk_scale',time:1};
  const run=simulate(m,p,{companionContacts:[contact,{...contact,actor:p.driver},{...contact,time:2}]});
  assert.equal(run.log.filter(e=>e.damage).length,1);assert.ok(run.companionTotals[ally]>0);
  near(run.total,run.companionTotals[ally]);
  assert.equal(simulate(m,p,{companionContacts:[]}).total,0);
});
test('Per-option refinement preserves legacy levels and upgrades both halves of composite options',()=>{
  const b=base().members[0];b.gear[1]='item_equip_t4_suit_fire_natr01_hand_02';
  b.forge[1]=2;const uniform=sheet(m,b);
  b.forge[1]={1:2,2:2,3:2};assert.deepEqual(sheet(m,b).attrs,uniform.attrs);
  b.forge[1]={3:2};const grouped=sheet(m,b);
  b.forge[1]=0;const zero=sheet(m,b);
  near(grouped.attack,zero.attack);
  assert.ok(grouped.attrs[51]>zero.attrs[51]);near(grouped.attrs[51]-zero.attrs[51],grouped.attrs[54]-zero.attrs[54]);
});
test('During a transformed basic a rejected skill keeps pending hits; a successful skill cuts the macro',()=>{
  const p=base(),lead=p.driver;p.charged=true;p.duration=9;p.companionBasics=false;
  const start=[action('ult',0,lead,'ultimate'),action('chain',2.1,lead,'chain')];
  const baseRun=simulate(m,{...p,actions:start}),row=baseRun.rows[1];
  const [first,second]=row.events.filter(e=>e.label==='일반 공격 2단').map(e=>e.time);
  const at=(first+second)/2;
  const cancel=action('battle',at,lead,'battle');
  const run=sp=>simulate(m,{...p,initialSp:sp,actions:[...start,cancel]});
  const failed=run(0),success=run(200);
  assert.equal(failed.rows[2].valid,false);near(failed.rows[1].damage,row.damage);
  assert.ok(success.rows[2].valid&&success.rows[1].interrupted);
  near(success.rows[1].duration,at-row.time);
  assert.equal(success.rows[1].events.filter(e=>e.damage&&e.time>at).length,0);
});

test('Passive slots use the highest native node unlocked at this promotion',()=>{
  const [y]=base('cryo').members,[l,c,w]=base().members;
  const values=(b,stage)=>combatTalents(m,{...b,stage}).map(v=>v.bb);
  assert.deepEqual(values(y,0),[]);
  near(values(y,1)[0].dmg_up,0);near(values(y,2)[0].dmg_up,.5);
  near(values(y,2)[1].status_up,.2);near(values(y,3)[1].status_up,.4);
  near(values(l,0)[0].ignore_fire_resist,-10);
  near(values(c,2)[1].atk_up,.02);near(values(c,3)[1].atk_up,.04);
  near(values(w,2)[1].returnskillpower,5);near(values(w,3)[1].returnskillpower,10);
  assert.deepEqual(combatTalents(m,{...y,nodes:false}),[]);
});

test('Yvonne arms one Final Strike on her own Battle freeze, including the normal chain command',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);
  p.companionBasics=false;p.initialSp=300;
  const first=[action('inflict',0,t,'battle'),action('freeze',1,y,'battle')];
  for(const [kind,seq] of [['basic',1],['basic',5],['chain',undefined]]){
    p.actions=[...first,action('busy',1.8,y,'basic',5),action('final',3,y,kind,seq),action('repeat',5,y,'basic',5)];
    const {rows}=simulate(m,p),r=rows[3],hits=r.events.filter(e=>e.damage);
    assert.equal(rows[2].valid,false);assert.ok(r.valid&&r.talentFinal);assert.equal(r.seq,5);
    assert.equal(hits.length,1);near(hits[0].time,3.7);near(hits[0].critBonus,.9);
    near(hits[0].bonus,.5);assert.equal(r.events.filter(e=>e.label.startsWith('SP 회복')).length,1);
    assert.match(rows[4].reason,/선행/);
  }
  p.actions=[...first,action('expired',16.75,y,'basic',5)];
  assert.match(simulate(m,p).rows.at(-1).reason,/선행/);
  p.actions=[...first.slice(1),action('unarmed',3,y,'basic',5)];
  assert.match(simulate(m,p).rows.at(-1).reason,/선행/);
  p.actions=[...first,action('final',3,y,'basic',5)];p.members[0].nodes=false;
  assert.match(simulate(m,p).rows.at(-1).reason,/선행/);
});

test('Freezing Point checks the victim at each hit and never grants critical rate',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);
  p.companionBasics=false;p.initialSp=300;
  p.actions=[action('cold',0,t,'battle'),action('ordinary',1,y,'basic'),action('freeze',2,y,'battle'),action('final',4,y,'basic')];
  const run=b=>simulate(m,{...p,members:[b,...p.members.slice(1)]}).rows.map(r=>r.events.find(e=>e.damage));
  const on=run(p.members[0]),off=run({...p.members[0],nodes:false});
  near(on[1].critBonus-off[1].critBonus,.2);near(on[3].critBonus-off[3].critBonus,.4);
  near(on[1].crit,off[1].crit);near(on[0].critBonus,off[0].critBonus);
});

test('Wulfgard gains Heat on his own Combustion and returns SP only on successful consumption',()=>{
  const p=base(),[l,,w]=p.members.map(b=>b.id);
  p.companionBasics=false;p.charged=true;p.initialSp=200;
  p.actions=[action('burn',0,w,'ultimate'),action('consume',6,w,'battle'),action('ally',9,l,'battle'),action('expired',17,w,'battle')];
  const on=simulate(m,p);p.members[2].nodes=false;const off=simulate(m,p);
  assert.ok(on.rows.every(r=>r.valid));
  assert.equal(on.rows[1].events.filter(e=>e.label==='SP 반환 +10').length,1);
  assert.ok(on.rows[3].events.every(e=>!e.label.startsWith('SP 반환')));
  const b=(r,i)=>r.rows[i].events.find(e=>e.damage).bonus;
  near(b(on,1)-b(off,1),.3);near(b(on,2),b(off,2));near(b(on,3),b(off,3));
  assert.ok(off.rows[1].events.every(e=>!e.label.startsWith('SP 반환')));
  // A teammate's forced Combustion can be consumed but cannot grant Fangs.
  p.members[2].nodes=true;p.initialSp=300;
  p.actions=[action('other burn',0,l,'battle'),action('consume',4,w,'battle')];
  const other=simulate(m,p,{initialMeltingFlame:4}).rows[1];
  assert.ok(other.events.some(e=>e.label==='SP 반환 +10'));near(other.events.find(e=>e.damage).bonus,0);
});

test('Gilberta gives eligible professions Ultimate Gain Efficiency, including herself',()=>{
  const p=base('cryo'),[y,t,x,g]=p.members.map(b=>b.id);
  p.companionBasics=false;p.actions=[action('battery',0,t,'battle')];
  for(const [stage,inc] of [[0,0],[1,.04],[2,.07]]){
    p.members[3].stage=stage;p.members[3].level=[20,40,60][stage];
    const r=simulate(m,p),energy=r.points.at(-1).energy;
    near(energy[y],6.5);for(const id of [t,x,g])near(energy[id],6.5*(1+inc));
  }
  p.members[3].nodes=false;near(simulate(m,p).points.at(-1).energy[t],6.5);
});

test('Tangtang field ends only once on a controlled dive and grants talent waterspouts by promotion',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);
  p.charged=true;p.companionBasics=false;p.initialSp=300;
  p.actions=[action('cryo',0,t,'battle'),action('pool',2,t,'combo'),action('field',5,t,'ultimate'),
    action('off field',9,t,'dive'),action('landing',9,y,'dive'),action('again',10,y,'dive')];
  const run=stage=>{
    p.members[1].stage=stage;p.members[1].level=[20,40,60,80][stage];
    return simulate(m,p);
  };
  const low=run(1),mid=run(2),high=run(3);
  for(const r of [low,mid,high]){
    assert.match(r.rows[3].reason,/조작자 교대/);assert.ok(r.rows[4].valid&&r.rows[5].valid);
    const events=r.rows[2].events;
    assert.equal(events.filter(e=>e.label==='낙하 연계 파도').length,1);
    assert.ok(events.filter(e=>e.label==='궁극기'&&e.damage).every(e=>e.time<9));
    assert.ok(events.every(e=>!e.label.startsWith('SP 반환')));
  }
  const spouts=r=>r.rows.find(row=>row.id==='field').events.filter(e=>e.label==='풍랑의 주재자 · 용오름');
  assert.equal(spouts(low).length,0);assert.equal(spouts(mid).length,24);assert.equal(spouts(high).length,24);
  near(spouts(high)[0].ratio,spouts(mid)[0].ratio);near(spouts(high)[0].bonus-spouts(mid)[0].bonus,.2);
  assert.ok(high.rows[2].events.some(e=>e.label.includes('냉기')&&e.label.includes('폭발')));
  const noPool=simulate(m,{...p,actions:p.actions.filter(a=>a.id!=='pool')});
  assert.equal(spouts(noPool).length,12);near(spouts(high)[0].ratio,spouts(noPool)[0].ratio);
  near(spouts(high)[2].time-spouts(high)[0].time,.26);
  const full=simulate(m,{...p,actions:p.actions.slice(0,3)});
  assert.equal(full.rows[2].events.filter(e=>e.damage).length,9);
});

test('Camille links only after unlock; full-HP heat stacks use each promotion and owner share',()=>{
  const p=base(),[l,c,w]=p.members.map(b=>b.id);p.companionBasics=false;
  p.actions=[action('wing',0,c,'battle'),action('chain',0,l,'chain'),action('grenade',1.4,w,'combo'),
    action('hunter',3.8,c,'combo'),action('ally',7,l,'battle')];
  const run=(stage,enabled=true)=>{
    Object.assign(p.members[1],{stage,level:[20,40,60,80][stage],nodes:enabled});
    return simulate(m,p).rows;
  };
  const zero=run(0),one=run(1),two=run(2),three=run(3);
  assert.equal(zero.at(-1).link,undefined);assert.ok(one.at(-1).link>0);
  const selfHit=rows=>rows[3].events.filter(e=>e.damage).at(-1);
  const allyHit=rows=>rows[4].events.find(e=>e.damage);
  near(selfHit(two).bonus-selfHit(one).bonus,.04);near(selfHit(three).bonus-selfHit(one).bonus,.08);
  near(allyHit(two).bonus-allyHit(one).bonus,.01);near(allyHit(three).bonus-allyHit(one).bonus,.02);
  assert.equal(run(3,false).at(-1).link,undefined);
});

test('Xaihi Cryo damage taken checks the pre-hit state and uses her unlocked tier',()=>{
  const p=base('cryo'),[y,t,x]=p.members.map(b=>b.id);p.companionBasics=false;p.initialSp=300;
  p.actions=[action('crystals',0,x,'battle'),action('first',0,y,'chain'),action('second',4,y,'chain'),
    action('cold',5,t,'battle'),action('test',8,x,'combo'),action('inside',10,y,'basic'),action('outside',16,y,'basic')];
  const run=stage=>{
    Object.assign(p.members[2],{stage,level:[20,40,60][stage]});
    return simulate(m,p).rows;
  };
  const hit=(rows,id)=>rows.find(r=>r.id===id).events.find(e=>e.damage);
  const zero=run(0),one=run(1),two=run(2);
  near(hit(one,'inside').mult/hit(zero,'inside').mult,1.07);
  near(hit(two,'inside').mult/hit(zero,'inside').mult,1.10);
  near(hit(two,'test').mult,hit(zero,'test').mult);near(hit(two,'outside').mult,hit(zero,'outside').mult);
  p.actions=p.actions.filter(a=>a.id!=='cold');
  near(hit(run(2),'inside').mult,hit(run(0),'inside').mult);
});

test('Yvonne merges consumed infliction into one Battle hit after applying Solidification',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);
  p.companionBasics=false;p.actions=[action('ice',0,t,'battle'),action('bomb',1,y,'battle')];
  const r=simulate(m,p).rows[1],hits=r.events.filter(e=>e.damage);
  assert.equal(hits.length,1);near(hits[0].ratio,2+1.2+1.6);
  assert.ok(r.events.findIndex(e=>e.label==='동결 부여')<r.events.indexOf(hits[0]));
});

test('Yvonne P1 uses six half-second drone pulses; her own cinematic pauses the independent drone',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);p.companionBasics=false;p.charged=true;
  p.actions=[action('cold',0,t,'battle'),action('freeze',1,y,'battle'),action('final',3,y,'basic'),
    action('drone',5,y,'combo')];
  const events=()=>simulate(m,p).rows.find(r=>r.id==='drone').events;
  const pulses=()=>events().filter(e=>e.label==='에너지 방출').map(e=>e.time);
  const zero=pulses();assert.equal(zero.length,4);near(zero[1]-zero[0],.75);
  p.members[0].potential=1;const one=pulses();assert.equal(one.length,6);near(one[0],5+19/30);near(one.at(-1)-one[0],2.5);
  const explosion=events().find(e=>e.label==='종료 폭발');near(explosion.time,one[0]+3.5);
  p.actions.push(action('ult',6,y,'ultimate'));const paused=pulses();
  near(paused[0],one[0]);near(paused[1]-one[1],m.ops[y].timingProfile.skillWindows.ULT.seconds);
  const row=simulate(m,p).rows.at(-1),shots=row.events.filter(e=>e.label==='궁극기 연사');
  const terminal=row.events.filter(e=>['강화 막타','동결 추가타'].includes(e.label));
  assert.equal(terminal.length,2);near(terminal[0].time,terminal[1].time);near(terminal[0].crit,shots.at(-1).crit);
  near(terminal[0].critBonus,terminal[1].critBonus);near(terminal[0].critBonus,1.5);
  near(terminal[1].ratio/terminal[0].ratio,2);
  const clipped=simulate(m,{...p,duration:terminal[0].time});
  assert.ok(clipped.log.every(e=>!['강화 막타','동결 추가타'].includes(e.label)));
});

test('Crit equipment advances on landed eligible critical hits, after damage, and expires',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id),b=p.members[0];p.charged=true;p.companionBasics=false;p.duration=58;
  Object.assign(b,{weapon:'wpn_pistol_0010',gear:['item_equip_t4_suit_criti01_body_02','item_equip_t4_suit_criti01_hand_02','item_equip_t4_suit_criti01_edc_03','']});
  // Isolate proc rules at 0% and 100%, with the real items and skill data.
  const setCrit=value=>({...m,ops:{...m.ops,[y]:{...m.ops[y],levels:m.ops[y].levels.map(l=>({...l,attributes:{...l.attributes,9:value}}))}}});
  p.actions=[action('ice',0,t,'battle'),action('freeze',1,y,'battle'),action('final',3,y,'basic'),
    action('combo',5,y,'combo'),action('late',48,y,'basic')];
  const run=crit=>simulate(setCrit(crit),p);
  const on=run(2),off=run(-2),first=(r,id)=>r.rows.find(a=>a.id===id).events.find(e=>e.damage);
  const firstOn=first(on,'combo'),lastOn=on.rows.find(a=>a.id==='combo').events.find(e=>e.label==='종료 폭발');
  assert.ok(firstOn.attack>first(off,'combo').attack);
  assert.ok(lastOn.attack>firstOn.attack);assert.ok(lastOn.bonus>firstOn.bonus);
  const lateOn=first(on,'late'),lateOff=first(off,'late');
  near(lateOn.attack,lateOff.attack);near(lateOn.bonus,lateOff.bonus);
  near(on.total,run(2).total);
});

test('Diagnostic hit outcomes conserve expected damage with deterministic and mixed crit histories',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);
  p.charged=true;p.companionBasics=false;
  p.members[0].weapon='wpn_pistol_0010';
  p.members[0].gear=['item_equip_t4_suit_criti01_body_02','item_equip_t4_suit_criti01_hand_02','item_equip_t4_suit_criti01_edc_03',''];
  p.actions=[action('ice',0,t,'battle'),action('freeze',1,y,'battle'),action('strike',3,y,'basic'),
    action('drone',5,y,'combo'),action('ult',6,y,'ultimate')];
  for(const crit of [-2,.30,2]){
    const model={...m,ops:{...m.ops,[y]:{...m.ops[y],levels:m.ops[y].levels.map(l=>({...l,attributes:{...l.attributes,9:crit}}))}}};
    const normal=simulate(model,p),traced=simulate(model,p,{diagnoseHits:true});
    near(normal.total,traced.total);
    assert.deepEqual(normal.log.filter(e=>e.damage).map(e=>e.damage),traced.log.filter(e=>e.damage).map(e=>e.damage));
    for(const e of traced.log.filter(e=>e.damage)){
      const chance=Math.min(1,Math.max(0,e.crit)),{ordinary,critical}=e.outcomes;
      assert.equal(critical===null,chance===0);assert.equal(ordinary===null,chance===1);
      near((1-chance)*(ordinary??0)+chance*(critical??0),e.damage);
    }
  }
});

test('Two crystal recipients retain Arts Amp independently',()=>{
  const p=base('cryo'),[y,t,x]=p.members.map(b=>b.id);
  p.companionBasics=false;p.duration=25;
  p.actions=[action('crystal',0,x,'battle'),action('first',0,y,'chain'),action('swap',4,t,'swap'),
    action('second',4,t,'chain'),action('back',9,y,'swap'),action('test',9,y,'basic')];
  const withCrystal=simulate(m,p);
  assert.ok(withCrystal.rows.every(r=>r.valid));
  const without=simulate(m,{...p,actions:p.actions.slice(1)});
  near(withCrystal.rows.at(-1).events.find(e=>e.damage).mult/without.rows.at(-1).events.find(e=>e.damage).mult,1.13);
});

test('Tangtang and Gilberta retain their own Arts Susceptibility windows; Brigand is a separate damage-taken effect',()=>{
  const p=base('cryo'),[y,t,,g]=p.members.map(b=>b.id);
  p.companionBasics=false;p.charged=true;p.initialSp=300;p.members[1].weapon='wpn_pistol_0011';
  p.actions=[action('cold',0,t,'battle'),action('pool',2,t,'combo'),action('spout',5,t,'battle'),
    action('gravity',8,g,'ultimate'),action('both',11,y,'basic'),action('one',17,y,'basic')];
  const r=simulate(m,p);assert.ok(r.rows.every(q=>q.valid));
  const hit=id=>r.rows.find(q=>q.id===id).events.find(e=>e.damage);
  const gun=weaponSlots(m,p.members[1]).find(w=>w.key==='sk_wpn_pistol_0011').row.bb;
  const kit=(b,kind,key)=>m.ops[b.id].skills[m.ops[b.id].pilot.skills[kind].id].ranks
    .find(v=>v.level===b.ranks[kind]).blackboard.find(v=>v.key===key).value;
  const tang=kit(p.members[1],'battle','rate_spellvulnerable'),gil=kit(p.members[3],'ultimate','spell_vulnerable_rate');
  near(hit('both').mult,(1+tang+gil)*(1+gun.spell_damage_taken_up));
  near(hit('one').mult,(1+tang)*(1+gun.spell_damage_taken_up));
});

test('Bonekrusha is spent on the next Battle cast; Funeral Song targets a different element',()=>{
  const p=base('cryo'),[y,t,,g]=p.members.map(b=>b.id);
  p.companionBasics=false;p.initialSp=300;p.charged=true;
  p.members[1].gear=['item_equip_t4_suit_attri01_body_05','item_equip_t4_suit_attri01_hand_02','item_equip_t4_suit_attri01_edc_07',''];
  p.members[3].weapon='wpn_funnel_0005';
  p.actions=[action('base',0,t,'battle'),action('build',2,t,'combo'),action('used',5,t,'battle'),
    action('ult',8,g,'ultimate'),action('boost',11,y,'basic'),action('again',17,t,'battle')];
  const r=simulate(m,p);assert.ok(r.rows.every(q=>q.valid));
  near(r.rows.find(q=>q.id==='used').bonekrusha,.3);near(r.rows.find(q=>q.id==='again').bonekrusha,0);
  const song=weaponSlots(m,p.members[3]).find(w=>w.key==='sk_wpn_funnel_0005').row.bb;
  const st=sheet(m,p.members[0]);
  near(r.rows.find(q=>q.id==='boost').events.find(e=>e.damage).attack,st.attack+st.attackPerPct*song.atk_up);
  near(r.rows.find(q=>q.id==='ult').events.find(e=>e.damage).attack,sheet(m,p.members[3]).attack);
});

test('Yvonne ordinary fourth shot needs frame 25 to chain into her fifth shot',()=>{
  const p=base('cryo'),y=p.driver;p.companionBasics=false;
  p.actions=[action('a1',0,y,'basic',1),action('a2',.57,y,'basic',2),action('a3',1.07,y,'basic',3),
    action('a4',1.77,y,'basic',4),action('early',1.81,y,'basic',5),action('a5',2.61,y,'basic',5)];
  const r=simulate(m,p);
  assert.equal(r.rows.find(v=>v.id==='early').valid,false);assert.ok(r.rows.at(-1).valid);
  near(r.rows.at(-1).events.find(e=>e.damage).time,3.31);
  const chain=simulate(m,{...p,actions:[action('whole',0,y,'chain')]}).rows[0];
  near(chain.events.find(e=>e.label==='강력한 일격').time,3.3);
  assert.ok(r.rows.at(-1).events.every(e=>e.time>=r.rows.at(-1).time));
});

test('An outgoing driver can swap after a landed final without duplicating its damage or SP',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);p.companionBasics=false;
  p.actions=[action('chain',0,y,'chain'),action('early',3.2,t,'swap'),action('landed',3.3,t,'swap'),action('t',3.3,t,'basic',1)];
  const run=simulate(m,p);assert.equal(run.rows[1].valid,false);near(run.rows[1].retryAt,3.3);
  assert.ok(run.rows[2].valid&&run.rows[3].valid);
  assert.equal(run.rows[0].events.filter(e=>e.label==='강력한 일격').length,1);
  assert.equal(run.rows[0].events.filter(e=>e.label.startsWith('SP 회복')).length,1);
});

test('A battle after a normal multi-hit stage preserves the next stage and respects the last contact',()=>{
  const p=base('cryo'),y=p.driver;p.companionBasics=false;
  p.actions=[action('a1',0,y,'basic',1),action('a2',.57,y,'basic',2),action('early',.97,y,'battle'),
    action('skill',1.04,y,'battle'),action('resume',2.3,y,'basic',3)];
  const r=simulate(m,p);assert.equal(r.rows[2].valid,false);
  assert.ok(r.rows[2].retryAt>1.03&&r.rows[2].retryAt<=1.04);
  assert.equal(r.rows[1].events.filter(e=>e.damage).length,2);
  assert.ok(r.rows[3].valid&&r.rows[4].valid);
  p.actions[1].contact=false;assert.ok(!simulate(m,p).rows[3].valid);
});

test('A reported perfect dodge preserves the next stage through its recovery and rewards only the driver',()=>{
  const p=base('cryo'),[y,t]=p.members.map(b=>b.id);p.companionBasics=false;p.initialSp=50;
  p.actions=[action('basic',0,y,'basic',1),action('ally',.7,t,'perfectDodge'),action('dodge',.7,y,'perfectDodge'),
    action('busy',1.58,y,'basic',2),action('next',1.59,y,'basic',2)];
  const r=simulate(m,p);
  assert.deepEqual(r.rows.map(row=>row.valid),[true,false,true,false,true]);
  assert.equal(r.rows[2].events.filter(e=>e.label==='SP 회복 +7').length,1);
  assert.ok(r.rows[1].events.every(e=>!e.label.startsWith('SP 회복')));
  near(r.rows[4].spBefore,50+7+(.7+.6*.22+.29)*8);
});

test('A buffered Yvonne ultimate replaces only her own combo window and leaves the drone alive',()=>{
  const p=base('cryo'),[y,t,x]=p.members.map(b=>b.id);p.companionBasics=false;p.charged=true;
  p.actions=[action('ice',0,t,'battle'),action('freeze',1,y,'battle'),action('trigger',3,y,'basic'),
    action('drone',5,y,'combo'),action('wrong',5,x,'ultimate'),action('ult',5,y,'ultimate')];
  const run=simulate(m,p);
  assert.deepEqual(run.rows.map(r=>r.valid),[true,true,true,true,false,true]);
  near(run.rows[3].duration,0);assert.equal(run.rows[3].events.filter(e=>e.label==='에너지 방출').length,4);
  p.charged=false;
  const denied=simulate(m,p);assert.match(denied.rows.at(-1).reason,/에너지 부족/);
  assert.ok(denied.rows[3].duration>.6);
});

test('Xaihi grants cold amp on frame 58 after the cinematic releases the skill buttons',()=>{
  const p=base('cryo'),[,,x]=p.members.map(b=>b.id);p.companionBasics=false;p.charged=true;
  p.actions=[action('amp',0,x,'ultimate')];
  const r=simulate(m,p).rows[0];
  near(r.events.find(e=>e.label==='냉기·자연 증폭').time,58/30);
  assert.ok(r.duration<58/30);
});

test('Precombat food adds flat ATK before attribute scaling and expires for its wearer',()=>{
  const p=base('cryo'),[y]=p.members.map(b=>b.id);p.companionBasics=false;p.duration=305;
  p.actions=[action('first',0,y,'basic'),action('last',300,y,'basic')];
  const hits=()=>simulate(m,p).rows.map(r=>r.events.find(e=>e.damage));
  const plain=hits();p.members[0].precombatFood='item_corp3_animal_1';const fed=hits();
  near(fed[0].attack-plain[0].attack,180*sheet(m,p.members[0]).attributeScale);
  near(fed[0].crit-plain[0].crit,m.rules.precombatFoods.item_corp3_animal_1.critRate);
  near(fed[1].damage,plain[1].damage);
});

test('A seeded fight uses real critical branches with repeatable per-hit outcomes',()=>{
  const p=base('cryo'),y=p.driver;p.companionBasics=false;p.actions=[action('chain',0,y,'chain')];
  const first=simulate(m,p,{criticalSeed:0}).log.filter(e=>e.damage);
  assert.deepEqual(first,simulate(m,p,{criticalSeed:0}).log.filter(e=>e.damage));
  const analytic=simulate(m,p,{diagnoseHits:true}).log.filter(e=>e.damage);
  for(const [i,e] of first.entries())assert.ok(Object.values(analytic[i].outcomes).some(v=>Math.abs(v-e.damage)<1e-7));
  assert.notEqual(simulate(m,p,{criticalSeed:1}).total,simulate(m,p,{criticalSeed:2}).total);
});

test('World time pauses waterspouts and the Corrosion resistance ramp through ally cinematics',()=>{
  const p=base('cryo'),[,t,,g]=p.members.map(b=>b.id);p.companionBasics=false;p.charged=true;
  p.actions=[action('ice',0,t,'battle'),action('corrode',2,g,'ultimate'),action('field',4.1,t,'ultimate')];
  const r=simulate(m,p);
  assert.ok(r.rows.every(a=>a.valid));
  const spout=r.rows[0].events.filter(e=>e.label==='용오름');
  assert.equal(spout.length,12);
  assert.ok(spout.some(e=>e.time<2)&&spout.some(e=>e.time>6.86));
  assert.ok(spout.every(e=>e.time<2||e.time>=3.7667&&e.time<4.1||e.time>=6.8667-1e-5));
  const field=r.rows[2].events.filter(e=>e.damage);
  near(field[0].resistance,-3.6);near(field[2].resistance,-4.44);
});


test('A pilot can subscribe to a different party event without changing the emitter',()=>{
  const p=base(),[l,c,w]=p.members.map(b=>b.id),op=m.ops[w];
  const model={...m,ops:{...m.ops,[w]:{...op,actionProfile:{...op.actionProfile,
    comboTriggers:[{event:'inflictionConsumed',element:'Heat',source:'controlled'}]}}}};
  p.companionBasics=false;
  p.actions=[action('apply',0,c,'battle'),action('absorb',0,l,'chain')];
  const windows=simulate(model,p).log.filter(e=>e.recipient===w);
  assert.deepEqual(windows.map(e=>[e.id,e.trigger]),[['absorb','inflictionConsumed']]);
  const normal=simulate(m,p).log.filter(e=>e.recipient===w);
  assert.deepEqual(normal.map(e=>e.trigger),['inflictionApplied']);
});

test('Multi-hit basics use the same component ratios on the driver and the companion',()=>{
  for(const [id,preset,stage,expected] of [
    ['chr_0033_camille','heat',3,Array(4).fill(.135)],
    ['chr_0033_camille','heat',4,[.36,...Array(7).fill(.036)]],
    ['chr_0027_tangtang','cryo',3,[...Array(5).fill(.09),...Array(4).fill(.05)]]
  ]){
    const p=base(preset),lead=p.driver;p.duration=18;
    p.actions=[action('engage',0,lead,'basic',1)];
    const automatic=simulate(m,p).log.filter(e=>e.actor===id&&e.label==='동료 일반 공격 '+stage+'단');
    const first=automatic.filter(e=>e.id===automatic[0]?.id);
    const own=simulate(m,{...p,driver:id,actions:[action('chain',0,id,'chain')]}).rows[0];
    const controlled=own.events.filter(e=>e.label==='일반 공격 '+stage+'단');
    for(const hits of [controlled,first]){
      assert.equal(hits.length,expected.length);
      hits.forEach((e,i)=>near(e.ratio,expected[i]));
    }
  }
});

test('Per-operator pauses merge, cut pending AI hits and resume without affecting manual actions',()=>{
  assert.deepEqual(companionPauses([[3,4],[1,2],[2,3]]),[[1,4]]);
  assert.throws(()=>companionPauses([[2,1]]));
  const p=base(),[lead,cam,wolf]=p.members.map(b=>b.id);p.duration=16;
  p.actions=[action('lead',0,lead,'basic',1),action('skill',3,cam,'battle')];
  const full=simulate(m,p),early=full.log.filter(e=>e.companion&&e.actor===cam);
  const start=early[1].time;
  p.companionPauses={[cam]:[[start,4],[4,8]]};
  const paused=simulate(m,p);
  const hits=paused.log.filter(e=>e.companion&&e.actor===cam);
  assert.equal(hits.filter(e=>e.time<start).length,1);
  assert.ok(hits.every(e=>e.time<start||e.time>=8));
  assert.match(hits.find(e=>e.time>=8).label,/1단/);
  assert.deepEqual(paused.rows.map(r=>[r.valid,r.damage]),full.rows.map(r=>[r.valid,r.damage]));
  assert.deepEqual(paused.log.filter(e=>e.companion&&e.actor===wolf).map(e=>e.time),
    full.log.filter(e=>e.companion&&e.actor===wolf).map(e=>e.time));
  const observed=simulate(m,p,{companionContacts:[{actor:cam,seq:1,component:'atk_scale_1',time:2.5}]});
  assert.equal(observed.log.filter(e=>e.companion).length,1);
});

test('Companion attacks iterate the same theoretical cadence on Rhodagn and a neutral target',()=>{
  const p=base(), cam=p.members[1].id;
  p.duration=20;
  p.actions=[action('engage',0,p.driver,'basic',1)];
  const cadence=plan=>simulate(m,plan).log.filter(e=>e.companion&&e.actor===cam).map(e=>[e.time,e.label]);
  const neutral=cadence(p);
  const rodin={...p,target:'eny_0051_rodin'};
  assert.ok(neutral.filter(([,label])=>label.endsWith('1단')).length>2);
  assert.deepEqual(cadence(rodin),neutral);
  assert.deepEqual(cadence({...rodin,companionCadence:'reference'}),neutral);
});

test('Editable Rossi party chains Vulnerability, infliction, Final Strike and Electrification',()=>{
  const [rossi,perlica,gilberta,tang]=['chr_0028_wulfa','chr_0004_pelica','chr_0013_aglina','chr_0027_tangtang'];
  const plan={...base(),driver:rossi,initialSp:300,companionBasics:false,
    members:[rossi,perlica,gilberta,tang].map(id=>defaultBuild(m,id)),
    actions:[action('electric',0,perlica,'battle'),action('physical',1.8,rossi,'battle'),
      action('first',4.8,rossi,'combo',1),action('second',6.8,rossi,'combo',2),
      action('final',10,rossi,'chain'),action('shock',16.8,perlica,'combo')]};
  const replay=simulate(m,plan);
  assert.ok(replay.rows.every(r=>r.valid));
  assert.deepEqual(replay.log.filter(e=>e.trigger).map(e=>[e.recipient,e.trigger]),
    [[rossi,'vulnerableAndInflicted'],[perlica,'finalStrike'],[gilberta,'reactionApplied']]);
  assert.ok(replay.rows[3].events.some(e=>e.label==='방어 불능 3스택'));
  assert.ok(replay.rows[3].events.some(e=>e.label==='연계 2단'&&e.damage>0));
  plan.actions[3].perfect=false;
  assert.ok(simulate(m,plan).rows[3].events.some(e=>e.label==='방어 불능 2스택'));
  plan.actions.splice(2,1);
  assert.match(simulate(m,plan).rows[2].reason,/2단/);
});

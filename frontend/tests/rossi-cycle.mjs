// Replay the four recorded builds. Damage values are used only on the observation side.
import assert from 'node:assert/strict';
import {simulate} from '../engine.mjs';
import {sheet} from '../model.mjs';

const rossi='chr_0028_wulfa', perlica='chr_0004_pelica';
const skillKinds={normal_skill:'battle',combo_skill:'combo',combo_2_skill:'combo',combo_3_skill:'combo',ultimate_skill:'ultimate'};
const sum=values=>values.reduce((a,b)=>a+b,0);
const round=Math.round;
const error=(n,observed)=>+(100*(n/observed-1)).toFixed(2);

function commands(rec) {
  const opener=rec.hits.find(h=>h.sourceCharacterKey===rossi);
  const firstContact=rec.exported.casts.findLast(c=>c.skillKey===opener.eventKey&&c.tsMsFromStart<=opener.tsMsFromStart);
  const actions=[];
  for(const cast of rec.exported.casts){
    if(cast.endMsFromStart===cast.tsMsFromStart)continue;
    const actor=cast.characterKey,key=cast.skillKey.replace(actor+'_','');
    const stage=key.match(/^attack(\d)$/);
    let kind=skillKinds[key];
    if(actor===rossi&&!kind){
      if(stage)kind='basic';
      if(key==='plunging_attack_end')kind='dive';
      if(key==='common_character_perfect_dodge')kind='perfectDodge';
    }
    if(!kind)continue;
    const row={actor,kind,id:'replay'+actions.length,time:cast.tsMsFromStart/1000};
    if(stage){row.seq=Number(stage[1]);row.contact=cast.tsMsFromStart>=firstContact.tsMsFromStart;}
    if(actor===rossi&&kind==='combo')row.seq=key==='combo_3_skill'?2:1;
    actions.push(row);
  }
  return actions;
}

// Legacy exports mix animation-start and post-cinematic ultimate timestamps.
// Pick the interpretation closest to the observed first contact, in time only.
function reconstructUltimates(model,rec,actions){
  return actions.map(row=>{
    if(row.kind!=='ultimate')return row;
    const op=model.ops[row.actor],tp=op.timingProfile;
    const cut=tp.skillWindows.ULT.cutscene;
    const first=op.key==='wulfa'?op.actionProfile.thrustFrames[0]/30:tp.skillHits.ULT?.[0]?.at??cut;
    const hit=rec.hits.find(h=>h.eventKey===row.actor+'_ultimate_skill'&&h.tsMsFromStart>=round(row.time*1000));
    assert.ok(hit);
    const lag=hit.tsMsFromStart/1000-row.time;
    return Math.abs(lag-first+cut)<Math.abs(lag-first)?{...row,time:Math.max(0,row.time-cut)}:row;
  });
}

const families={
  ultimate:[rossi+'_ultimate_skill',h=>h.label.startsWith('궁극기')],
  combo:[rossi+'_combo_2_skill',h=>h.label.startsWith('연계 ')],
  mark:['buff_'+rossi+'_normal_bleed',h=>h.label==='표식 지속 피해'],
  criticalMark:['buff_'+rossi+'_normal_bleed_crit_extra_damage',h=>h.label==='표식 치명 추가타']
};

export function checkRossiCycle(model,rec,buildFor) {
  const raw=commands(rec),actions=reconstructUltimates(model,rec,raw);
  const plan={target:rec.detail.battle.bossKey,defense:100,initialSp:200,charged:true,flight:.25,
    driver:rossi,members:rec.exported.roster.map(r=>buildFor(r,r.weapon.weaponLevel,model)),duration:rec.exported.durationMs/1000,actions};
  const strict=simulate(model,{...plan,actions:raw});
  const replay=simulate(model,plan,{recordedCasts:true});
  assert.equal(replay.rows.filter(r=>r.valid).length,actions.length);
  const terminalCast=raw.findLast(r=>r.actor===rossi&&['battle','combo','ultimate'].includes(r.kind));
  const preObserved=sum(rec.hits.filter(h=>h.tsMsFromStart<round(terminalCast.time*1000)).map(h=>h.value));
  const trials=128,totals=[],byActor={},byFamily={},packets={};
  let pre=0,preCompanions=0,companions=0;
  for(let seed=1;seed<=trials;seed++){
    const run=simulate(model,plan,{recordedCasts:true,criticalSeed:seed});
    assert.ok(Number.isFinite(run.total)&&run.total>0);
    totals.push(run.total);
    for(const [id,n] of Object.entries(run.totals))byActor[id]=(byActor[id]??0)+n/trials;
    companions+=sum(Object.values(run.companionTotals))/trials;
    for(const hit of run.log.filter(h=>h.damage)){
      if(hit.time<terminalCast.time){pre+=hit.damage/trials;if(hit.companion)preCompanions+=hit.damage/trials;}
      if(hit.actor!==rossi)continue;
      for(const [key,[,matches]] of Object.entries(families)){
        if(!matches(hit))continue;
        byFamily[key]=(byFamily[key]??0)+hit.damage/trials;
        packets[key]=(packets[key]??0)+1/trials;
      }
    }
  }
  const total=sum(totals)/trials,actual=rec.detail.battle.totalDamage;
  assert.ok(Math.abs(total-sum(Object.values(byActor)))<1e-5);
  totals.sort((a,b)=>a-b);
  const allyBasics=rec.hits.filter(h=>h.sourceCharacterKey!==rossi&&/_attack\d+(?:_|$)/.test(h.eventKey));
  const observedCompanions=sum(allyBasics.map(h=>h.value));
  const preObservedOther=preObserved-sum(allyBasics.filter(h=>h.tsMsFromStart<round(terminalCast.time*1000)).map(h=>h.value));
  console.log('Full Rossi party',{inputs:actions.length,strictAccepted:strict.rows.filter(r=>r.valid).length,
    shifts:actions.flatMap((r,i)=>r.time===raw[i].time?[]:[[r.actor,raw[i].time,+r.time.toFixed(4)]]),
    mean:round(total),observed:actual,signedErrorPct:error(total,actual),p05:round(totals[Math.floor(trials*.05)]),p95:round(totals[Math.floor(trials*.95)]),
    beforeLastCast:[terminalCast.time,round(pre),preObserved,error(pre,preObserved)],
    beforeLastCastWithoutCompanions:[round(pre-preCompanions),preObservedOther,error(pre-preCompanions,preObservedOther)],
    companionBasics:[round(companions),observedCompanions],otherDamage:[round(total-companions),actual-observedCompanions]});
  console.table(rec.detail.participants.map(p=>({actor:p.characterKey,predicted:round(byActor[p.characterKey]),observed:p.totalDamage,
    signedErrorPct:error(byActor[p.characterKey],p.totalDamage)})));
  for(const [key,[eventKey]] of Object.entries(families)){
    const hits=rec.hits.filter(h=>h.eventKey===eventKey);
    assert.ok((packets[key]??0)>0 && hits.length);
    console.log(key,{predicted:round(byFamily[key]),observed:sum(hits.map(h=>h.value)),meanHits:+packets[key].toFixed(2),observedHits:hits.length});
  }

  const debuffs=rec.detail.characterStates.flatMap(c=>c.debuffsApplied).filter(d=>d.targetCharacterKey===plan.target);
  for(const [id,key,label,attr] of [[rossi,families.mark[0],'표식 부여','susceptibility'],
    [perlica,'buff_common_pulse_pulse_conduct_triggered_do','감전 부여','taken']]){
    const windows=debuffs.filter(d=>d.eventKey===key);
    const applied=replay.log.filter(e=>e.actor===id&&e.label===label);
    assert.ok(applied.length && windows.length);
    console.log(label,{applicationTimes:applied.map(e=>+e.time.toFixed(3)),observedWindowStarts:windows.map(w=>w.startTsMsFromStart/1000),
      predictedRate:applied[0][attr],observedRate:windows[0].effects[0].rate});
    if(id===rossi){
      for(const w of windows)assert.ok(w.effects.every(e=>Math.abs(e.rate-applied[0][attr])<1e-6));
    }else{
      assert.equal(applied.length,windows.length);
      const build=plan.members.find(b=>b.id===perlica);
      const equipped=sheet(model,build).attrs[87],withoutForge=sheet(model,{...build,forge:[]}).attrs[87];
      const noForgeRate=model.rules.status.breachAndElectrification.damageTaken[0]*1.33*(1+2*withoutForge/(withoutForge+300));
      // Independent check on effect potency. The full replay always retains the exported gear.
      console.log('Perlica Arts Intensity',{equipped,withoutForge,noForgeRate});
      for(const w of windows)assert.ok(Math.min(Math.abs(w.effects[0].rate-applied[0].taken),
        Math.abs(w.effects[0].rate-noForgeRate))<1e-5);
    }
  }
  // The opening ultimate in each record has exactly two stable damage bands.
  // Compare times and multiplicity, including simultaneous critical contacts.
  const thrusts=rec.hits.filter(h=>h.eventKey===families.ultimate[0]).slice(0,25);
  const values=[...new Set(thrusts.map(h=>h.value))].sort((a,b)=>a-b);
  assert.equal(values.length,2);
  const high=thrusts.filter(h=>h.value===values[1]).map(h=>h.tsMsFromStart);
  const markWindow=debuffs.find(d=>d.eventKey===families.mark[0]);
  const marked=time=>time>=markWindow.startTsMsFromStart&&time<markWindow.startTsMsFromStart+markWindow.durationMs;
  const thrustTimes=new Set(thrusts.map(h=>h.tsMsFromStart));
  const procs=rec.hits.filter(h=>h.eventKey===families.criticalMark[0]&&thrustTimes.has(h.tsMsFromStart)).map(h=>h.tsMsFromStart);
  assert.deepEqual(procs,high.filter(marked));
  console.log('First ultimate thrusts and mark procs',{high:high.length,markedHigh:high.filter(marked).length,procs:procs.length});
  const sequences=raw.filter(r=>r.actor===rossi&&r.kind==='combo');
  assert.deepEqual(sequences.map(r=>r.seq),sequences.map((_,i)=>i%2+1));
  console.log('Rossi second combo inputs',sequences.filter(r=>r.seq===2).map(r=>r.time));
  if(process.env.ENDFIELD_AUDIT_DETAIL){
    console.table(strict.rows.filter(r=>!r.valid).map(r=>({t:r.time,kind:r.kind,who:r.actor,reason:r.reason})));
    console.table(replay.rows.filter(r=>['ultimate','battle','combo'].includes(r.kind)).map(r=>({t:r.time,who:r.actor,k:r.kind,sum:round(r.damage),hits:r.events.filter(e=>e.damage).length})));
  }
}

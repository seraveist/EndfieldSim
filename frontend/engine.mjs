import {companionPauses,combatTalents,sheet,rankData,skillRow,elementKeys,elemAttr,expectedDamage,duration,clamp,names} from './model.mjs';

const EPS=1e-7;
const roundTime=v=>Math.round(v*100000)/100000;
const elemName={Heat:'열기',Nature:'자연',Cryo:'냉기',Physical:'물리',Electric:'전기'};
const reactions={Heat:'연소',Cryo:'동결',Nature:'부식',Electric:'감전'};
const skillKinds=new Set(['battle','combo','ultimate']);
const stackRatio=[1.6,2.4,3.2,4];
const frozenDuration=layers=>4.75+layers;
// Only crit-triggered equipment needs histories. Stratify 128 deterministic
// proc paths per hit; damage itself still uses the analytic crit expectation.
const procSamples=128;
// Mulberry32 supplies reproducible whole-fight critical outcomes for replays.
function criticalRolls(seed){
  let state=seed>>>0;
  return ()=>{
    state=(state+0x6d2b79f5)>>>0;
    let n=Math.imul(state^(state>>>15),state|1);
    n^=n+Math.imul(n^(n>>>7),n|61);
    return ((n^(n>>>14))>>>0)/4294967296;
  };
}
function critEquipment(s,base,now,weaponEligible,diagnoseHits,roll){
  const crimson=s.weaponKey==='sk_wpn_sword_0022'?s.weapon:null;
  const samples=roll?1:procSamples;
  const set=s.gearSets.suit_criti01,weapon=s.weaponKey==='sk_wpn_pistol_0010'?s.weapon:null;
  s.procPaths??=Array.from({length:samples},()=>({mi:0,miEnd:-1,wolf:0,wolfEnd:Infinity,artzy:[],nextArtzy:0}));
  const serial=s.procHit=(s.procHit??0)+1;
  // Permute the 128 strata differently at each successive contact.
  let hash=Math.imul(serial,0x9e3779b1);
  hash=Math.imul(hash^(hash>>>16),0x85ebca6b);
  let triggers=0,damageFactor=0,attack=0,bonus=0,crit=0,ordinarySum=0,criticalSum=0;
  for(const [index,path] of s.procPaths.entries()){
    if(now>=path.miEnd-EPS)path.mi=0;
    while(path.artzy.length&&path.artzy[0]<=now+EPS)path.artzy.shift();
    const atk=base.attack+s.stats.attackPerPct*path.mi*(set?.atk_up??0);
    if(now>=path.wolfEnd){path.wolf=0;path.wolfEnd=Infinity;}
    const wolfBonus=crimson&&base.wolfElement?path.wolf*crimson.dmg_up+(path.wolf===crimson.max_stack?crimson.dmg_up2:0):0;
    const dmg=base.bonus+wolfBonus+path.artzy.length*(weapon?.cryst_dmg_up2??0)*(base.cryo?1:0);
    const chance=base.noCrit?0:clamp(base.crit+(set&&path.mi===set.max_stack?set.crit_up2:0),0,1);
    const factor=atk*(1+dmg);
    const stratum=(Math.imul(index,(hash>>>8)|1)+hash)&(procSamples-1);
    const didCrit=(roll?roll():(stratum+.5)/procSamples)<chance;
    damageFactor+=factor*(1+(roll?Number(didCrit):chance)*base.cdmg);
    if(diagnoseHits){
      ordinarySum+=factor*(1-chance);
      criticalSum+=factor*chance*(1+base.cdmg);
    }
    attack+=atk;bonus+=dmg;crit+=chance;
    if(!didCrit)continue;
    triggers++;
    if(crimson&&path.wolf<crimson.max_stack){
      path.wolf++;
      if(path.wolf===crimson.max_stack)path.wolfEnd=now+crimson.duration;
    }
    if(set){path.mi=Math.min(set.max_stack,path.mi+1);path.miEnd=now+set.duration;}
    if(weapon&&weaponEligible&&now+EPS>=path.nextArtzy){
      if(path.artzy.length>=weapon.max_stack)path.artzy.shift();
      path.artzy.push(now+weapon.duration);path.nextArtzy=now+.1;
    }
  }
  return {criticalTrigger:roll?triggers:crit/samples,damageFactor:damageFactor/samples,attack:attack/samples,bonus:bonus/samples,crit:crit/samples,
    ordinaryFactor:crit<samples?ordinarySum/(samples-crit):null,
    criticalFactor:crit>0?criticalSum/crit:null};
}
export function simulate(m,plan,{initialMeltingFlame=0,companionContacts,diagnoseHits=false,criticalSeed,recordedCasts=false}={}){
  const roll=Number.isInteger(criticalSeed)?criticalRolls(criticalSeed):null;
  const team=Object.fromEntries(plan.members.map(b=>{
    const o=m.ops[b.id],k=o.key;
    const reduction=(b.potential>=4&&['laevat','tangtang','ardelia','wolfgd','camille','aglina','wulfa'].includes(k))?.15:(k==='seraph'&&b.potential>=2?.1:k==='pelica'&&b.potential>=2?.15:0);
    const cap=rankData(o,b,'ultimate').costValue*(1-reduction);
    const stats=sheet(m,b);
    const gearSets=Object.fromEntries(stats.activeSets.map(v=>[v.id,v.bb]));
    const weapon=stats.slots.find(v=>v.key.startsWith('sk_wpn_'));
    return [b.id,{o,b,stats,food:m.rules.precombatFoods?.[b.precombatFood],talents:combatTalents(m,b),gearSets,weaponKey:weapon?.key,weapon:weapon?.row.bb??{},effects:{},comboStacks:[],cap,energy:plan.charged?cap:0,lock:0,cd:{},window:-1,ult:-1}];
  }));
  const byKey=Object.fromEntries(Object.values(team).map(s=>[s.o.key,s]));
  const blood=byKey.camille?.talents[1]?.bb,heart=byKey.laevat?.talents[0]?.bb;
  const messenger=byKey.aglina?.talents[0]?.bb.add??0;
  for(const s of Object.values(team)){
    // Native profession IDs: Guard, Supporter, Caster.
    s.energyEfficiency=(s.stats.attrs[44]??0)+([0,4,5].includes(s.o.profession)?messenger:0);
  }
  const totals=Object.fromEntries(Object.keys(team).map(id=>[id,0]));
  const companionTotals=Object.fromEntries(Object.keys(team).map(id=>[id,0]));
  let engaged=false;
  const rows=[],log=[],queue=[],warnings=new Set(),points=[],pendingReleases=new Map();
  let sp=clamp(plan.initialSp,0,300),returned=0,t=0,serial=0,driver=plan.driver;
  let buttonsFree=0,chainFree=0;
  let stacks=byKey.laevat?clamp(Math.trunc(initialMeltingFlame),0,4):0,wing=-1,flameIgnore=-1,linkUntil=-1,linkCount=0,heatStacks=0,heatUntil=-1;
  let inf=null,infN=0,infEnd=-1,crystal=0,crystalEnd=-1,pools=[],pursuit=-1;
  let vul=0,vulEnd=-1,elementAmp=0,elementAmpEnd=-1,comboCryoEnd=-1,comboCryoTaken=0;
  let oldenStare=null;
  let serialBurn=0;
  const states={},target=m.targets[plan.target],rule=m.rules;
  const gaugeMax=target?.staggerGauge??0;
  let gauge=gaugeMax,brokenUntil=-1,canFinish=false,physicalStacks=0,physicalUntil=-1;
  // Inputs and cooldowns follow the stage clock. During a combo the caster
  // keeps moving while other actors and status timers slow. Cutscenes stop
  // other actors and SP regeneration; status timers continue through them.
  const drone=byKey.yvonne?'summon/'+byKey.yvonne.o.id:null;
  const clock={stage:0,status:0,world:0,...(drone?{[drone]:0}:{}),...Object.fromEntries(Object.keys(team).map(id=>[id,0]))};
  let phase=null;
  function rate(lane){
    if(!phase||lane==='stage'||lane===phase.actor)return 1;
    if(phase.kind==='ultimate')return lane==='status'?1:0;
    if(phase.kind==='perfectDodge')return .22; // Mean of the native 0.6s world curves.
    if(lane===drone&&phase.actor===byKey.yvonne?.o.id)return 1;
    return rule.clocks.comboSlowWorldFactorRepresentative;
  }
  function wallAt(lane,deadline){
    if(deadline<0)return deadline;
    const remaining=deadline-clock[lane];
    if(remaining<=EPS)return t;
    const span=phase?Math.max(0,phase.end-t):0, speed=rate(lane);
    if(speed>0&&remaining<=span*speed)return t+remaining/speed;
    return t+span+Math.max(0,remaining-span*speed);
  }
  function advance(to){
    const delta=to-t;
    sp=Math.min(300,sp+delta*rate('world')*rule.sp.regenPerWorldSecond);
    for(const lane of Object.keys(clock))clock[lane]+=delta*rate(lane);
    t=to;
  }
  const now=end=>clock.status<end-EPS;
  const formClock=s=>s.o.key==='laevat'?clock[s.o.id]:clock.status;
  const transformed=s=>formClock(s)+EPS<s.ult;
  let queueDirty=false;
  function add(at,order,fn,lane='stage'){
    queue.push({at,order,serial:serial++,fn,lane,wall:roundTime(wallAt(lane,at))});
    queueDirty=true;
  }
  function startPhase(kind,actor,seconds){
    const current={kind,actor,end:roundTime(t+seconds)};
    phase=current;
    for(const e of queue)e.wall=roundTime(wallAt(e.lane,e.at));
    add(current.end,-2,()=>{if(phase===current)phase=null;});
  }
  const entry=(r,label,extra={})=>{const e={time:t,actor:r.actor,id:r.id,label,...extra};log.push(e);r.events.push(e);return e;};
  const sample=()=>points.push({time:t,sp,spRate:rate('world')*rule.sp.regenPerWorldSecond,gauge,gaugeMax,brokenUntil:wallAt('status',brokenUntil),canFinish,physicalStacks:now(physicalUntil)?physicalStacks:0,physicalUntil:wallAt('status',physicalUntil),energy:Object.fromEntries(Object.entries(team).map(([id,s])=>[id,s.energy])),ready:Object.fromEntries(Object.entries(team).map(([id,s])=>[id,s.window])),stacks,infEnd:wallAt('status',infEnd),inf:now(infEnd)?inf:null,infN:now(infEnd)?infN:0});
  // Each effect has one expiry per source. Different sources of the same
  // non-stacking team effect contribute only their strongest active value.
  function apply(r,key,value,seconds,lane='status',label='무기 효과'){
    const buff={value,lane,end:clock[lane]+seconds};
    const source=team[r.actor];
    source.effects[key]=buff;
    if(lane==='world'){
      entry(r,label+' 발동',{effectKey:key});
      add(buff.end,-1,()=>{
        if(source.effects[key]===buff)entry(r,label+' 종료',{effectKey:key});
      },lane);
    }
  }
  function effect(s,key){
    const buff=s.effects[key];
    return buff&&clock[buff.lane??'status']<buff.end-EPS?buff.value:0;
  }
  const totalEffect=key=>Object.values(team).reduce((sum,s)=>sum+effect(s,key),0);
  const teamEffect=key=>Math.max(0,...Object.values(team).map(s=>effect(s,key)));
  function supportApplied(s,r){
    const set=s.gearSets.suit_usp02;
    if(!set)return;
    s.effects.allySupport={value:set.dmg_up,end:clock.status+set.duration};
    entry(r,'식양의 숨결 발동',{source:s.o.id});
  }
  function recover(r,qty,refund=false){
    if(qty<=0)return;
    const gain=Math.min(300-sp,qty);sp+=gain;if(refund)returned+=gain;
    if(!refund&&skillKinds.has(r.kind)){
      const s=team[r.actor],set=s.gearSets.suit_atb01;
      if(set)apply(r,'teamSkillSpDamage',set.dmg_up,set.duration);
      if(s.weaponKey==='sk_wpn_lance_0015')apply(r,'teamSpAttack',s.weapon.atk_up,s.weapon.duration);
    }
    entry(r,(refund?'SP 반환 +':'SP 회복 +')+Number(gain.toFixed(2)));
  }
  const gainEnergy=(s,n)=>{s.energy=clamp(s.energy+n*(1+s.energyEfficiency),0,s.cap);};
  // Subscribe only the current party. Event facts are sampled at the mechanic
  // that produced them, including pre-hit freeze and post-absorption infliction.
  const comboListeners=new Map();
  for(const member of Object.values(team)){
    for(const {event,source,...conditions} of member.o.actionProfile.comboTriggers??[]){
      if(!comboListeners.has(event))comboListeners.set(event,[]);
      comboListeners.get(event).push({member,source,conditions:Object.entries(conditions)});
    }
  }
  function combatEvent(event,r,facts={},actor=r.actor){
    const deadline=t+(rule.clocks.comboWindowRepresentativeSeconds??6);
    for(const {member,source,conditions} of comboListeners.get(event)??[]){
      if(source==='self'&&actor!==member.o.id)continue;
      if(source==='controlled'&&actor!==driver)continue;
      if(!conditions.every(([key,value])=>facts[key]===value))continue;
      if(t+EPS<(member.cd.combo??0)||member.window===deadline)continue;
      member.window=deadline;
      entry(r,member.o.name.ko+' 연계 활성',{trigger:event,recipient:member.o.id});
    }
  }
  function setStack(n,r){
    const prior=stacks;stacks=clamp(stacks+n,0,4);
    if(prior<4&&stacks===4&&heart)flameIgnore=clock.status+heart.ignore_fire_resist_duration;
    if(prior!==stacks)entry(r,'녹아내린 불꽃 '+stacks+'스택');
  }
  const state=(key)=>states[key]&&now(states[key].end)?states[key]:null;
  function stagger(r,raw){
    if(!gaugeMax||!raw||now(brokenUntil))return;
    const previous=gauge;
    gauge=Math.max(0,gauge-raw*team[r.actor].stats.attrs[26]);
    if(gauge<EPS)gauge=0;
    entry(r,'불균형 수치 −'+Number((previous-gauge).toFixed(2)),{gauge});
    for(const fraction of target.clientStaggerNodes??[]){
      const node=gaugeMax*fraction;
      if(previous>node+EPS&&gauge<=node+EPS)entry(r,'불균형 중간 노드',{gauge,node});
    }
    if(gauge>0)return;
    brokenUntil=clock.status+target.staggerRecovery;canFinish=true;
    entry(r,'불균형 발생 · 처형 가능',{gauge,brokenUntil:wallAt('status',brokenUntil)});
    add(brokenUntil,-1,()=>{
      gauge=gaugeMax;canFinish=false;brokenUntil=-1;
      entry(r,'불균형 회복',{gauge});
    },'status');
  }
  let markEnd=-1,markGeneration=0;
  const markActive=()=>clock.world+EPS<markEnd;
  function hit(r,ratio,label,options={}){
    if(!Number.isFinite(ratio)||ratio<=0)return;
    const s=team[r.actor],a=s.stats.attrs,k=s.o.key,el=options.element??elementKeys[s.o.charTypeId],kind=options.kind??r.kind;
    const cat={basic:17,chain:17,battle:32,combo:33,ultimate:28}[kind];
    let bonus=(a[elemAttr[el]]??0)+(options.system?0:a[cat]??0);
    if(el==='Heat'&&now(heatUntil))bonus+=heatStacks*blood.atk_up*(k==='camille'?1:blood.teammate_rate);
    bonus+=options.damageBonus??0;
    bonus+=teamEffect('teamSkillSpDamage');
    if(el!=='Physical')bonus+=teamEffect('liftArtsDamage');
    if(kind==='battle'&&['Cryo','Nature'].includes(el))bonus+=r.nextBattleBonus??0;
    if(k==='pelica'&&now(brokenUntil))bonus+=s.talents[0]?.bb.dmg??0;
    bonus+=Math.max(0,...Object.values(team).filter(ally=>ally!==s).map(ally=>effect(ally,'allySupport')));
    if(!options.system&&skillKinds.has(kind)){
      bonus+=s.comboStacks.filter(now).length*(s.gearSets.suit_combo_cd01?.spell_up??0);
    }
    if(el==='Heat')bonus+=effect(s,'scorchingFangs')+effect(s,'combustionHeat')+teamEffect('teamInflictHeat');
    if(el==='Cryo')bonus+=effect(s,'brigandCryo');
    if(!options.system&&kind==='battle'&&r.bonekrusha)bonus+=r.bonekrusha;
    if(el==='Nature')bonus+=effect(s,'corrosionNature');
    if(el==='Heat'||el==='Physical')bonus+=effect(s,'selfInflictDamage')+teamEffect('teamHeatSusceptDamage');
    if(!options.system&&(kind==='chain'||kind==='basic'))bonus+=effect(s,'ultimateBasicDamage');
    const extraAmp=(el!=='Physical'?effect(s,'crystalArtsAmp'):0)+(now(elementAmpEnd)&&['Cryo','Nature'].includes(el)?elementAmp:0);
    const markSuscept=markActive()&&(el==='Physical'||el==='Heat')?byKey.wulfa.talents[0].bb.damage_up:0;
    const suscept=markSuscept+(now(vulEnd)?vul:0)+(el==='Heat'&&now(wing)?(byKey.camille?.wingVul??0):0)+(el!=='Physical'?totalEffect('fieldArtsSusceptibility'):0);
    const cor=state('부식'),shred=cor?Math.min(12,3.6+.84*Math.floor(clock.world-cor.worldStart)):0;
    const resist=(target?.clientResistancePoints?.[el]??0)-shred+(k==='laevat'&&el==='Heat'&&now(flameIgnore)?heart.ignore_fire_resist:0);
    const breakMultiplier=now(brokenUntil)?rule.damage.staggerAfterBreak:1;
    if(now(brokenUntil))bonus+=a[61]??0;
    const artsTaken=el==='Physical'?0:teamEffect('corrosionArtsTaken')+teamEffect('brigandArtsTaken')+(state('감전')?.taken??0);
    const mult=(1+artsTaken)*breakMultiplier*(options.finisherMultiplier??1)*(1+extraAmp)*(1+suscept)*(1+(options.system||options.ignoreLink?0:r.link??0))*(el==='Cryo'&&now(comboCryoEnd)?1+comboCryoTaken:1);
    let crit=options.noCrit?0:(a[9]??.05)+(options.crit??0),cdmg=(a[10]??.5)+(options.critDmg??0);
    if(k==='wulfa'){if(!options.noCrit)crit+=effect(s,'redCrit');cdmg+=effect(s,'redCritDamage');}
    if(k==='yvonne'&&s.talents[1]){
      const frost=s.talents[1].bb;
      cdmg+=state('동결')?frost.status_up+(s.b.potential>=3?.2:0):now(infEnd)&&inf==='Cryo'?frost.inflict_up+(s.b.potential>=3?.1:0):0;
    }
    const anthem=Math.max(0,...Object.values(team).filter(ally=>ally.o.charTypeId!==s.o.charTypeId).map(ally=>effect(ally,'differentElementAttack')));
    const food=s.food&&t<s.food.seconds?s.food:null;
    if(food&&!options.noCrit)crit+=food.critRate;
    let attack=(food?.flatAttack??0)*s.stats.attributeScale+s.stats.attack+s.stats.attackPerPct*(teamEffect('teamSpAttack')+anthem+(s.electroAttack??[]).filter(end=>clock.world<end).length*.2+(options.attackPct??0));
    let value,ordinaryFactor,criticalFactor,criticalTrigger;
    if(s.gearSets.suit_criti01||['sk_wpn_pistol_0010','sk_wpn_sword_0022'].includes(s.weaponKey)){
      const weighted=critEquipment(s,{attack,bonus,crit,cdmg,cryo:el==='Cryo',wolfElement:el==='Heat'||el==='Physical',noCrit:options.noCrit},clock.world,!options.system&&(kind==='combo'||kind==='battle'),diagnoseHits,roll);
      ({attack,bonus,crit,ordinaryFactor,criticalFactor,criticalTrigger}=weighted);
      value=expectedDamage(weighted.damageFactor,ratio,plan.defense,resist,0,0)*mult;
    }else{
      const appliedCrit=roll?Number(roll()<clamp(crit,0,1)):crit;
      criticalTrigger=appliedCrit;
      value=expectedDamage(attack,ratio,plan.defense,resist,appliedCrit,cdmg,bonus)*mult;
      if(diagnoseHits){
        const factor=attack*(1+bonus);
        ordinaryFactor=crit<1?factor:null;
        criticalFactor=crit>0?factor*(1+cdmg):null;
      }
    }
    // Conditional means across the same equipment histories as the expected hit.
    // A zero-probability outcome has no conditional damage estimate.
    const diagnostics=diagnoseHits?{outcomes:{
      ordinary:ordinaryFactor==null?null:expectedDamage(ordinaryFactor,ratio,plan.defense,resist,0,0)*mult,
      critical:criticalFactor==null?null:expectedDamage(criticalFactor,ratio,plan.defense,resist,0,0)*mult},
      amplification:extraAmp,susceptibility:suscept}:undefined;
    r.damage+=value;totals[r.actor]+=value;
    if(r.companion)companionTotals[r.actor]+=value;
    if(!engaged&&plan.companionBasics!==false&&companionContacts==null){
      engaged=true;
      for(const ally of Object.values(team))restartCompanion(ally);
    }
    entry(r,label,{companion:!!r.companion,damage:value,ratio,element:elemName[el],attack,defense:plan.defense,resistance:resist,crit,critBonus:cdmg,bonus,mult,breakMultiplier,...diagnostics});
    stagger(r,options.poise);
    const talent=s.talents[1]?.bb;
    if(k==='wulfa'&&markActive()&&skillKinds.has(kind)&&!options.system&&!options.passive&&talent&&criticalTrigger){
      const scale=talent.bleed_critical_damage_scale+(s.b.potential>=3?.08:0);
      hit(r,scale*criticalTrigger*(state('연소')?talent.talent2_burning_damage_scale:1),'표식 치명 추가타',
        {element:'Heat',kind:'talent',passive:true,ignoreLink:true});
    }
  }
  const system=(r,v,name,el,noCrit=false)=>hit(r,v*(1+(team[r.actor].stats.attrs[87]??0)/100)*(team[r.actor].stats.attrs[49]??1),name,{element:el,noCrit,system:true});
  function reaction(name,secs,r,n=1){
    states[name]={worldStart:clock.world,end:clock.status+secs,n};
    if(name==='감전'){
      const source=team[r.actor],intensity=source.stats.attrs[87]??0;
      if(source.o.key==='pelica'&&source.b.potential>=3)source.electroAttack=[...(source.electroAttack??[]).filter(end=>clock.world<end),clock.world+5].slice(-2);
      const forceBonus=team[r.actor].o.key==='pelica'&&r.kind==='combo'&&team[r.actor].b.potential>=4?1.33:1;
      states[name].taken=rule.status.breachAndElectrification.damageTaken[n-1]*(1+2*intensity/(intensity+300))*forceBonus;
    }
    entry(r,name+' 부여',name==='감전'?{taken:states[name].taken}:{});
    combatEvent('reactionApplied',r,{reaction:name});
    const set=team[r.actor].gearSets.suit_fire_natr01;
    if(set&&name==='부식')apply(r,'corrosionNature',set.nature_dmg_up,set.duration2);
    if(name==='연소'){
      const s=team[r.actor],fangs=s.o.key==='wolfgd'&&s.talents[0]?.bb;
      if(fangs)apply(r,'scorchingFangs',fangs.add,fangs.duration);
      if(set)apply(r,'combustionHeat',set.fire_dmg_up,set.duration);
      const token=++serialBurn;
      for(let i=1;i<=secs;i++)add(clock.status+i,0,()=>{if(token===serialBurn&&states['연소']?.end+EPS>=clock.status)system(r,[.24,.36,.48,.60][n-1],'연소 지속 피해','Heat',true);},'status');
    }
  }
  function inflict(el,r){
    const s=team[r.actor];
    if(el==='Cryo'&&s.weaponKey==='sk_wpn_pistol_0011'&&['battle','ultimate'].includes(r.kind))apply(r,'brigandCryo',s.weapon.cryst_dmg_up2,s.weapon.duration,'world');
    if(el==='Heat'&&skillKinds.has(r.kind)){
      if(s.weaponKey==='sk_wpn_lance_0015')apply(r,'teamInflictHeat',s.weapon.fire_dmg_up,s.weapon.duration2);
      if(s.weaponKey==='sk_wpn_lance_0007')apply(r,'selfInflictDamage',s.weapon.dmg_up,s.weapon.duration);
    }
    combatEvent('inflictionApplied',r,{element:el});
    if(!now(infEnd)){inf=null;infN=0;}
    if(inf===el){system(r,1.6,elemName[el]+' 폭발',el);infN=Math.min(4,infN+1);combatEvent('artsBurst',r,{element:el});}
    else if(inf){
      const old=inf,n=infN;inf=null;infN=0;infEnd=-1;
      combatEvent('inflictionConsumed',r,{element:old});
      system(r,stackRatio[n-1],'아츠 반응',el);
      reaction(reactions[el],({Heat:10,Cryo:frozenDuration(n),Nature:15,Electric:12})[el],r,n);return;
    }else{inf=el;infN=1;}
    infEnd=clock.status+20;if(now(physicalUntil))combatEvent('vulnerableAndInflicted',r);entry(r,elemName[el]+' 부착 '+infN+'스택');
  }
  function absorbHeat(r){
    if(now(infEnd)&&inf==='Heat'&&heart){
      setStack(infN,r);inf=null;infN=0;infEnd=-1;combatEvent('inflictionConsumed',r,{element:'Heat'});
    }
  }
  function finalStrike(r,spValue,wasFrozen=!!state('동결')){
    if(driver!==r.actor)return;
    absorbHeat(r);
    combatEvent('finalStrike',r,{inflictionAfter:now(infEnd)?inf:null,
      vulnerableAfter:now(physicalUntil),frozenBefore:wasFrozen});
    if(crystal&&now(crystalEnd)){
      crystal--;const s=byKey.seraph;const d=rankData(s.o,s.b,'battle').bb;
      apply(r,'crystalArtsAmp',d.atk_up+(s.b.potential>=1?.05:0),d.buff_duration);supportApplied(s,r);
      if(!crystal)combatEvent('crystalDepleted',r,{},s.o.id);
    }
    recover(r,spValue);
  }
  function finisher(r,s,next){
    canFinish=false;s.nextSeq=1;s.seqUntil=-1;s.otherActionLock=0;
    delete r.recoveryHitAt;
    const profile=s.o.actionProfile,timing=s.o.timingProfile.finisher;
    const times=profile.finisherHits??timing.hits;
    const ratio=skillRow(s.o.skills[s.o.id+'_power_attack'],s.b.ranks.basic).bb.atk_scale;
    if(t===r.time)r.executedKind='finisher';
    else r.variant='체인 중 처형';
    r.duration=t-r.time+timing.seconds;s.lock=clock[r.actor]+timing.seconds;
    entry(r,'처형 시작');
    times.forEach((dt,i)=>next(dt,()=>{
      hit(r,ratio*profile.finisherShares[i],'처형 '+(i+1)+'타',{kind:'finisher',finisherMultiplier:target.finisherMultiplier});
      if(driver===r.actor)absorbHeat(r);
      if(i===times.length-1)recover(r,target.finisherSp);
    }));
  }
  function basicStage(s,i,enh){
    const {o,b}=s,tp=o.timingProfile,profile=o.actionProfile;
    const steps=enh?profile.ultimateSteps:profile.basicSteps;
    const start=steps.slice(0,i).reduce((sum,v)=>sum+v,0);
    const native=skillRow(o.skills[enh?o.id+'_ult_attack'+(i+1):o.chainIds[i]],enh?b.ranks.ultimate:b.ranks.basic).bb;
    let times=enh?profile.ultimateHits[i].map(dt=>start+dt):tp.chainHits[i];
    if(!times.length){
      const total=enh?tp.enhancedChain.sequenceSeconds:tp.sequenceSeconds;
      times=[i===steps.length-1?(tp.finalStrikeHit??total-.12):total*(i+.75)/steps.length];
    }
    const groups=!enh&&profile.basicHitGroups?.[i+1];
    const share=!enh?(profile.basicShares?.[i]??1):1;
    const hits=times.flatMap((at,index)=>{
      const group=groups?.[index];
      const ratio=native[group?.key??'atk_scale'];
      if(!Number.isFinite(ratio))throw Error('Missing basic damage component: '+o.id+' stage '+(i+1));
      return Array.from({length:group?.count??1},(_,tick)=>({at:at+tick*(group?.interval??0),ratio:ratio*share}));
    });
    return {native,start,hits};
  }
  // Fixed target, in range. Use the midpoint of AIGlobalSetting.randomStopAttackTime (0–0.5s).
  // AI basics yield to commands, never reserve the player's buttons or trigger final-strike effects.
  function restartCompanion(s){
    const actor=s.o.id,token=s.companionToken=(s.companionToken??0)+1;
    if(!engaged||actor===driver||s.companionPaused)return;
    const active=()=>token===s.companionToken&&actor!==driver;
    const idle=.25;
    function stage(i){
      if(!active())return;
      const profile=s.o.actionProfile,at=clock[actor];
      const enhanced=s.o.key==='laevat'&&transformed(s);
      const steps=enhanced?profile.ultimateSteps:profile.basicExclusive;
      const quickFinal=now(s.quickFinalUntil);
      if(quickFinal){i=steps.length-1;s.quickFinalUntil=-1;}
      else if(i>=steps.length)i=0;
      const {hits,start}=basicStage(s,i,enhanced);
      const row={actor,kind:'basic',companion:true,id:'auto/'+actor+'/'+serial,damage:0,events:[]};
      for(const hitInfo of hits)add(at+Math.max(0,hitInfo.at-start),0,()=>{
        if(!active())return;
        hit(row,hitInfo.ratio*(enhanced&&s.b.potential>=5?1.2:1),'동료 일반 공격 '+(i+1)+'단',{damageBonus:quickFinal?s.talents[0].bb.dmg_up:0});
      },actor);
      const occupied=Math.max(steps[i],hits.at(-1).at-start);
      add(at+occupied+idle,2,()=>stage((i+1)%steps.length),actor);
    }
    add(Math.max(clock[actor],s.lock)+idle,2,()=>stage(0),actor);
  }
  function control(actor){
    if(driver===actor)return;
    const previous=team[driver];driver=actor;
    restartCompanion(team[actor]);restartCompanion(previous);
  }
  function basic(r,s,next){
    const o=s.o,b=s.b,tp=o.timingProfile,enh=o.key==='laevat'&&transformed(s);
    const seqs=enh?tp.enhancedChain.sequences:o.chainIds.length;
    const single=r.kind==='basic'||r.talentFinal;
    const indices=single?[r.seq-1]:Array.from({length:seqs},(_,i)=>i);
    const total=enh?tp.enhancedChain.sequenceSeconds:tp.sequenceSeconds;
    const profile=o.actionProfile,steps=enh?profile.ultimateSteps:profile.basicSteps;
    const startOf=i=>steps.slice(0,i).reduce((a,v)=>a+v,0);
    const len=single?steps[r.seq-1]:total;
    r.duration=len;s.lock=clock[r.actor]+len;
    if(single&&!enh)s.otherActionLock=clock[r.actor]+profile.basicExclusive[r.seq-1];
    let replacedFrom=Infinity;
    for(const i of indices){
      if(!single&&i>0)add(clock[r.actor]+startOf(i),.5,()=>{
        if(r.interrupted||i>=replacedFrom||!canFinish||driver!==r.actor)return;
        replacedFrom=i;
        finisher(r,s,next);trackRelease(r,s);
      },r.actor);
      const stage=basicStage(s,i,enh);
      const {hits,native}=stage;
      if(!enh&&i===indices.at(-1)&&r.contact!==false){
        r.recoveryHitAt=clock[r.actor]+Math.max(0,hits.at(-1).at-(single?startOf(i):0));
      }
      hits.forEach(({at:pos,ratio},j)=>next(Math.max(0,pos-(single?startOf(i):0)),()=>{
        // An opening swing can advance the animation without hitting the target.
        if(i>=replacedFrom||r.contact===false||r.interrupted)return;
        const final=i===seqs-1&&(enh||tp.finalStrikeHit==null?j===hits.length-1:Math.abs(pos-tp.finalStrikeHit)<.0002);
        hit(r,ratio*(enh&&b.potential>=5?1.2:1),i===seqs-1?'강력한 일격':'일반 공격 '+(i+1)+'단',{damageBonus:r.talentFinal?s.talents[0].bb.dmg_up:0,poise:final?(enh?tp.enhancedChain.finalStrikeStagger:native.poise):0});
        // A normal attack's recovery may overlap a change of control or the
        // attacker's battle skill once the last contact of the command landed.
        if(!enh&&i===indices.at(-1)&&j===hits.length-1)r.basicRecovery=true;
        if(enh)r.canInterrupt=j<hits.length-1;
        if(enh&&i===2&&j===hits.length-1)inflict('Heat',r);
        if(final)finalStrike(r,enh?tp.enhancedChain.finalStrikeSp:o.pilot.finalStrikeSp);
      }));
    }
    s.nextSeq=indices.at(-1)===seqs-1?1:indices.at(-1)+2;s.seqUntil=clock[r.actor]+len+.8;s.seqEnhanced=enh;
  }
  function waterspouts(r,s,bb,fromDive){
    const n=pools.filter(now).length,p=s.b.potential;
    pools=[];
    inflict('Cryo',r);
    if(!fromDive)recover(r,n*(bb.atb_return+(p>=1?5:0)),true);
    if(n){
      apply(r,'fieldArtsSusceptibility',(n>1?bb.rate_spellvulnerable_02:bb.rate_spellvulnerable)+(p>=3?.05:0),bb.duration_spellvulnerable);
      if(s.weaponKey==='sk_wpn_pistol_0011')apply(r,'brigandArtsTaken',s.weapon.spell_damage_taken_up,s.weapon.duration2,'world');
      supportApplied(s,r);
    }
    const talentBonus=fromDive?s.talents[1].bb.dmg_up_water_ult+(p>=5?.8:0):0;
    // Each spawned entity has its own 3s channel with a 0.26s tick
    // interval. Cinematics stop the entities, including the caster's own ult.
    const interval=.26,ticks=Math.ceil(bb.duration_tornado/interval);
    const ratio=bb.display_atk_scale2*(p>=3?1.1:1)/ticks;
    for(let tick=0;tick<ticks;tick++)add(clock.world+tick*interval,0,()=>{
      for(let i=0;i<=n;i++)hit(r,ratio,fromDive?'풍랑의 주재자 · 용오름':'용오름',{kind:'battle',damageBonus:talentBonus,ignoreLink:fromDive});
    },'world');
  }
  function dive(r,s){
    // The timeline event is the landing, so jump height and airtime are not inputs.
    const row=skillRow(s.o.skills[s.o.id+'_plunging_attack_end'],s.b.ranks.basic).bb;
    hit(r,row.display_atk_scale??row.atk_scale,'낙하 공격',{kind:'basic'});
    s.lock=clock[r.actor]+r.duration;s.otherActionLock=0;s.nextSeq=1;s.seqUntil=-1;
    const field=oldenStare;
    if(!field)return;
    oldenStare=null;
    const tang=team[field.row.actor],ult=rankData(tang.o,tang.b,'ultimate').bb;
    hit(field.row,ult.atk_scale_3*field.scale,'낙하 연계 파도',{poise:ult.poise3});
    if(tang.talents[1])waterspouts(field.row,tang,rankData(tang.o,tang.b,'battle').bb,true);
  }
  function lift(r,s,extraStack=0){
    const forced=s.o.key==='aglina';
    const intensity=s.stats.attrs[87]??0;
    const liftRatio=rule.status.damageRatiosByConsumedStacks.lift[0]*(s.stats.attrs[25]??1)*(1+intensity/100);
    if(forced||now(physicalUntil))hit(r,liftRatio,forced?'강제 띄우기':'띄우기',{element:'Physical',system:true,poise:10*(1+intensity/200)});
    physicalStacks=Math.min(4,(now(physicalUntil)?physicalStacks:0)+1+extraStack);physicalUntil=clock.status+20;
    entry(r,'방어 불능 '+physicalStacks+'스택');
    if(state('동결')){system(r,[2.4,3.6,4.8,6][state('동결').n-1],'쇄빙','Physical');delete states['동결'];}
    if(now(infEnd))combatEvent('vulnerableAndInflicted',r);
  }
  function mark(r,s){
    const talent=s.talents[0]?.bb;
    if(!talent)return;
    const token=++markGeneration;
    markEnd=clock.world+talent.duration_bleed;
    entry(r,'표식 부여',{susceptibility:talent.damage_up});
    for(let i=0;i<=talent.duration_bleed;i++)add(clock.world+i,0,()=>{
      if(token===markGeneration)hit(r,talent.atk_scale_bleed,'표식 지속 피해',{kind:'talent',element:'Physical',passive:true});
    },'world');
  }
  function skills(r,s,data,next,enh){
    const k=s.o.key,p=s.b.potential,bb=data.bb,kind=r.kind,flight=plan.flight;
    const impact=(dt,ratio,fn,label,poise=0)=>next(dt,()=>{hit(r,ratio,label??names[kind],{poise});fn?.();});
    const onTeamEnergy=()=>{if(r.eligible){for(const a of Object.values(team))gainEnergy(a,.065*r.eligible);r.eligible=0;}};
    const addImpact=(dt,ratio,fn,label,poise=0)=>impact(dt,ratio,()=>{onTeamEnergy();fn?.();},label,poise);
    const applyLink=()=>{
      const hunter=s.talents[0];
      if(!hunter)return;
      linkCount=Math.min(4,now(linkUntil)?linkCount+1:1);linkUntil=clock.status+hunter.bb.combo_duration;
      if(blood){heatStacks=Math.min(5,(now(heatUntil)?heatStacks:0)+2);heatUntil=clock.status+blood.duration;}
    };
    if(kind==='battle'){
      if(s.weaponKey==='sk_wpn_pistol_0007'){
        r.nextBattleBonus=(s.homeStacks??[]).filter(end=>clock.world<end).length*s.weapon.dmg_up;s.homeStacks=[];
      }
      if(k==='pelica')addImpact(13/30,bb.atk_scale,()=>inflict('Electric',r),null,bb.poise);
      if(k==='wulfa'){
        const pot=p>=1?1.15:1;
        [0,1,2].forEach(i=>addImpact(s.o.timingProfile.skillHits.BS[i].at,bb.atk_scale_1*pot*[.3,.3,.4][i],()=>{
          if(i!==2)return;
          const hadVulnerability=now(physicalUntil);
          gainEnergy(s,bb.usp_1);lift(r,s);
          // After the frame-35 hit, frame 37 jumps to 215; projectiles launch on 230.
          if(hadVulnerability)next((37-35+230-215)/30+flight,()=>{
            mark(r,s);
            for(let j=0;j<4;j++)hit(r,bb.atk_scale_3*pot/4,'울프팀의 진주',{element:'Heat',poise:j===3?bb.poise_2:0});
            gainEnergy(s,bb.usp_2);if(p>=1)recover(r,10,true);
          });
        },null,i===2?bb.poise_1:0));
      }
      if(k==='camille'&&!enh)addImpact(.4+flight,bb.atk_scale,()=>{inflict('Heat',r);wing=clock.status+bb.bat_duration+(p>=1?15:0);s.wingVul=bb.vulnerable_scale+(p>=1?.05:0);supportApplied(s,r);
        if(s.weaponKey==='sk_wpn_lance_0007')apply(r,'teamHeatSusceptDamage',s.weapon.dmg_up2,s.weapon.duration2);},null,bb.poise);
      if(k==='camille'&&enh){
        const v=skillRow(s.o.skills[s.o.id+'_combo_skill_2'],s.b.ranks.combo).bb;
        // Hunter Pursuit uses two ComboSkill slowdowns, including prior hit stops before frame 52.
        for(const [delay,seconds] of s.o.actionProfile.pursuitSlowdowns){
          const begin=()=>{
            startPhase('combo',r.actor,seconds);
            buttonsFree=Math.max(buttonsFree,t+seconds);
          };
          if(delay===0)begin();else next(delay,begin);
        }
        const times=[20/30,33/30+.06,49/30+.16,70/30+.26];
        times.forEach((dt,i)=>next(dt,()=>{
          hit(r,v['atk_scale_2_'+(i+1)]*(p>=3?1.3:1),'사냥꾼의 추격 '+(i+1)+'타',{kind:'combo',poise:[0,v.poise,0,v.poise_2][i]});
          if(i===1||i===3)recover(r,(i===1?v.atb:v.atb_ex)*(p>=3?1.15:1));
          if(i===3){applyLink();gainEnergy(s,v.usp);}
        }));pursuit=-1;
        r.duration=80/30+.66;s.lock=clock[r.actor]+r.duration;
      }
      if(k==='wolfgd'){
        [.23,.43,.63].forEach(dt=>addImpact(dt,bb.atk_scale,null,null,bb.poise_first_bullet_display/3));
        next(23/30+flight,()=>{if(state('연소')||state('감전')){if(state('연소')){delete states['연소'];serialBurn++;}else delete states['감전'];hit(r,bb.atk_scale_plus,'반응 소모 추가탄',{poise:bb.poise_extra_bullet});recover(r,s.talents[1]?.bb.returnskillpower??0,true);}
          else{hit(r,bb.atk_scale_plus_fail,'부착 탄환');inflict('Heat',r);}});
      }
      if(k==='laevat'){
        const empowered=stacks===4;if(empowered){stacks=0;r.variant='4스택 강화형';}
        const extraHit=(dt,v,energy)=>{
          next(dt,()=>{
            // Both native branches apply forced Combustion before the damage action.
            reaction('연소',(v.duration??5)*(p>=3?1.5:1),r);
            hit(r,v.atk_scale_3*(p>=1?1.2:1),'4스택 추가타',{poise:v.poise_extra??v.poise});
            if(!enh)r.extraLanded=true;
            onTeamEnergy();
            if(energy)gainEnergy(s,energy);
            if(p>=1)recover(r,20,true);
          });
        };
        // Branch jumps skip animation frames. The core is a separate damage entity.
        if(enh){
          const v=skillRow(s.o.skills[s.o.id+'_normal_skill_during_ult'],s.b.ranks.battle).bb;
          // The SpellInfliction nodes on these two hits are disabled in the client.
          addImpact(13/30,v.atk_scale,()=>setStack(1,r),null,v.poise);
          addImpact(23/30+.15,v.atk_scale_2,null,null,v.poise);
          if(empowered)extraHit((98-51)/30+.4,v,0);
          r.duration=empowered?(116-51)/30+1.05:40/30+.4;
        }else{
          addImpact(.43,bb.atk_scale,()=>setStack(1,r),null,bb.poise);
          for(let i=0;i<10;i++)impact(.66+i*.27,bb.atk_scale_2,null,'몰튼 코어');
          if(empowered)extraHit((104-50)/30,bb,bb.extra_usp);
          r.duration=empowered?(118-50)/30+.35:38/30;
        }
        s.lock=clock[r.actor]+r.duration;
      }
      if(k==='ardelia')addImpact(1.0667,bb.atk_scale,()=>{if(!state('부식'))return;delete states['부식'];
        if(s.weaponKey==='sk_wpn_funnel_0013')apply(r,'corrosionArtsTaken',s.weapon.spell_dmg_taken_up,s.weapon.duration,'world');
        vul=bb.rate_vul_base+(p>=1?.08:0);vulEnd=clock.status+bb.duration_vul;supportApplied(s,r);
        entry(r,'물리·아츠 취약 부여',{susceptibility:vul});
        if(s.talents[1])impact(6.3,bb.atk_scale,null,'재능 추가 돌진',bb.poise);},null,bb.poise);
      if(k==='seraph')next(.4,()=>{onTeamEnergy();crystal=2;crystalEnd=clock.status+bb.duration;entry(r,'보조 결정 · 회복 2회');});
      if(k==='yvonne')next(.5+flight,()=>{
        let ratio=bb.atk_scale;
        if(now(infEnd)&&['Cryo','Nature'].includes(inf)){
          const n=infN,old=inf;inf=null;infN=0;infEnd=-1;
          combatEvent('inflictionConsumed',r,{element:old});
          reaction('동결',frozenDuration(n),r,n);ratio+=bb.atk_scale2+bb.atk_scale_layer*n;
          if(s.talents[0]){s.quickFinalUntil=clock.status+15;entry(r,s.talents[0].name+' · 다음 평타는 강력한 일격');}
          gainEnergy(s,bb.usp_base+n*bb.usp_layer);
        }
        hit(r,ratio,names.battle,{poise:bb.poise});onTeamEnergy();if(p>=4)recover(r,10,true);
      });
      if(k==='tangtang'){
        const scale=p>=3?1.1:1;
        for(let i=1;i<5;i++)impact(.9+i*.1,bb.atk_scale_1*scale,null,'배틀 스킬 '+(i+1)+'타',bb.poise1);
        // The moving entity is created on frame 11 and spawns the waterspouts
        // on its frame 12. Frame 27 belongs to the operator's first gunshot.
        next(11/30,()=>add(clock.world+12/30,0,()=>waterspouts(r,s,bb,false),'world'));
        addImpact(.9,bb.atk_scale_1*scale,null,null,bb.poise1);
      }
      if(k==='aglina')s.o.timingProfile.skillHits.BS.forEach((h,i)=>addImpact(h.at,i<4?bb.atk_scale_pull:bb.atk_scale_explosion,i===4?()=>inflict('Nature',r):null,null,i===4?bb.poise:0));
    }
    if(kind==='combo'){
      const set=s.gearSets.suit_combo_cd01;
      if(set)s.comboStacks=[...s.comboStacks.filter(now),clock.status+set.duration].slice(-set.max_stack);
      let awarded=false;
      const earned=()=>{if(!awarded){gainEnergy(s,bb.usp??bb.usp_1_display??10);awarded=true;}};
      if(s.weaponKey==='sk_wpn_pistol_0007')s.homeStacks=[...(s.homeStacks??[]).filter(end=>clock.world<end),clock.world+s.weapon.duration].slice(-s.weapon.max_stack);
      if(k==='pelica')next(24/30+flight,()=>{
        reaction('감전',bb.duration*(p>=1?1.75:1),r);
        hit(r,bb.atk_scale,names.combo,{poise:bb.poise});earned();
      });
      if(k==='wulfa'){
        const pot=p>=1?1.15:1;
        if(r.seq===2){
          const end=skillRow(s.o.skills[s.o.id+'_combo_3_skill'],s.b.ranks.combo).bb;
          apply(r,'redCrit',end.crit_increase_rate,end.crit_increase_duration,'world');
          apply(r,'redCritDamage',end.crit_damage_increase_rate,end.crit_increase_duration,'world');
          next(r.perfect===false?(227-212)/30:29/30,()=>{
            const n=now(infEnd)?infN:0;
            if(n){combatEvent('inflictionConsumed',r,{element:inf});inf=null;infN=0;infEnd=-1;}
            lift(r,s,r.perfect===false?0:1);
            const perfect=r.perfect!==false;
            hit(r,((perfect?end.atk_scale_s:end.atk_scale_f)+n*end.damage_add)*pot,'연계 2단',{poise:perfect?end.poise_s:end.poise_f});
            gainEnergy(s,perfect?end.usp_s:end.usp_f);
          });
        }else{
          for(const [delay,share] of [[13/30,.35],[1.04,.35],[1.25,.1],[1.35,.1],[1.45,.1]])
            impact(delay,bb.atk_scale*pot*share,earned,'연계 1단');
        }
      }
      if(k==='camille'){
        [bb.atk_scale_1_1,bb.atk_scale_1_2,bb.atk_scale_1_3].forEach((v,i)=>impact(s.o.timingProfile.skillHits.CS[i].at,v*(p>=3?1.3:1),()=>{earned();if(!i&&now(wing)){applyLink();impact(.4,rankData(s.o,s.b,'battle').bb.bat_atk_scale,null,'날개 지연 폭발');}},null,i===2?bb.poise:0));
        next(47/30,()=>recover(r,bb.atb*(p>=3?1.15:1)));
      }
      if(k==='wolfgd')impact(.65+flight,bb.atk_scale,()=>{earned();inflict('Heat',r);},null,bb.poise);
      if(k==='laevat')impact(.85,bb.atk_scale,()=>{earned();setStack(1,r);},null,bb.poise);
      if(k==='ardelia'){impact(.65+flight,bb.atk_scale,earned);impact(2.53+flight,bb.atk_scale_boom*(p>=5?1.2:1),()=>reaction('부식',bb.duration_corrupt+(p>=5?4:0),r),null,bb.poise);}
      if(k==='seraph')impact(.55+flight,bb.atk_scale,()=>{earned();if(s.talents[0]&&(state('동결')||now(infEnd)&&inf==='Cryo')){comboCryoTaken=s.talents[0].bb.cryst_up;comboCryoEnd=clock.status+s.talents[0].bb.duration;}inflict('Cryo',r);},null,bb.poise);
      if(k==='tangtang')impact(.8667,bb.atk_scale*(p>=1?1.2:1),()=>{earned();pools=pools.filter(end=>now(end)).slice(-1);pools.push(clock.status+bb.duration_water);},null,bb.poise);
      if(k==='yvonne'){
        const count=p>=1?6:bb.maxcnt,interval=p>=1?.5:bb.interval;
        const armed=clock[drone]+19/30;
        for(let i=0;i<count;i++)add(armed+i*interval,0,()=>{
          hit(r,bb.atk_scale_tick,'에너지 방출');
          if(!awarded){earned();gainEnergy(s,p>=1?25:bb.usp_extra);}
        },drone);
        // The three-second pulse buff starts a separate finisher buff with a
        // 0.5s first tick. It forces tier-I Solidification before the explosion.
        add(armed+bb.duration+.5,0,()=>{
          reaction('동결',frozenDuration(1)+2,r);
          hit(r,bb.atk_scale_boom,'종료 폭발',{poise:bb.poise});
        },drone);
      }
      if(k==='aglina')impact(1.6,bb.atk_scale*(p>=5?1.3:1),()=>{
        earned();
        lift(r,s);
        if(s.weaponKey==='sk_wpn_funnel_0011')apply(r,'liftArtsDamage',s.weapon.spell_dmg_up+s.weapon.spell_dmg_up2,s.weapon.duration,'world');
      },null,bb.poise);
    }
    if(kind==='ultimate'){
      const cut=s.o.timingProfile.skillWindows.ULT.seconds;
      if(s.weaponKey==='sk_wpn_funnel_0005')next(cut,()=>apply(r,'differentElementAttack',s.weapon.atk_up,s.weapon.duration,'world'));
      if(s.weaponKey==='sk_wpn_sword_0006')next(cut,()=>apply(r,'ultimateBasicDamage',s.weapon.normal_atk_up,s.weapon.duration,'world'));
      if(['laevat','yvonne'].includes(k)){control(r.actor);s.ult=formClock(s)+bb.duration+(k==='yvonne'?cut:0);}
      if(k==='pelica')next(58/30,()=>hit(r,bb.atk_scale,names.ultimate,{poise:bb.poise,crit:p>=5?.3:0}));
      if(k==='wulfa'){
        const multiplier=p>=5?1.1:1;
        const modifiers={element:'Heat',critDmg:bb.crit_damage_up_to_bleed+(p>=5?.3:0)};
        for(const f of s.o.actionProfile.thrustFrames)next(f/30,()=>hit(r,bb.atk_scale_1*multiplier,'궁극기 찌르기',modifiers));
        next(122/30,()=>hit(r,bb.atk_scale_2*multiplier,'궁극기 베기 1',modifiers));
        next(131/30,()=>{hit(r,bb.atk_scale_3*multiplier,'궁극기 베기 2',{...modifiers,poise:bb.poise});inflict('Heat',r);});
      }
      if(k==='camille'){
        const times=s.o.timingProfile.skillHits.ULT;const total=bb.display_atk_scale;
        times.forEach((h,i)=>impact(h.at,[bb.atk_scale_1,bb.atk_scale_2,total-bb.atk_scale_1-bb.atk_scale_2][i],i===2?()=>{inflict('Heat',r);recover(r,bb.atb);pursuit=clock.status+bb.duration;}:null,null,i===2?bb.poise:0));
      }
      if(k==='wolfgd'){s.o.timingProfile.skillHits.ULT.forEach((h,i)=>impact(h.at,bb.atk_scale,i===4?()=>reaction('연소',10,r):null,null,bb.poise));if(p>=5)s.cd.combo=t;}
      if(k==='seraph')next(58/30,()=>{elementAmp=(bb.atk_up+Math.min(bb.wisd_max,bb.wisd_up*s.stats.attrs[41]))*(p>=5?1.1:1);elementAmpEnd=clock.status+bb.duration;supportApplied(s,r);entry(r,'냉기·자연 증폭');});
      if(k==='aglina')impact(2,bb.atk_scale,()=>{inflict('Nature',r);apply(r,'fieldArtsSusceptibility',bb.spell_vulnerable_rate*(1+(now(physicalUntil)?physicalStacks:0)*bb.spell_vulnerable_perstack),bb.duration,'world','중력장 아츠 취약');supportApplied(s,r);},null,bb.poise);
      if(k==='ardelia'){r.note='복제 양 전탄 명중 가정';for(let i=0;i<Math.floor((bb.duration+(p>=3?1:0))/bb.interval+.01);i++)impact(cut+i*bb.interval,bb.atk_scale,null,null,bb.poise);}
      if(k==='tangtang'){
        const field={row:r,scale:p>=5?1.15:1};
        next(cut,()=>{oldenStare=field;});
        for(let i=0;i<8;i++)next(cut+i*.5,()=>{
          if(oldenStare===field)hit(r,bb.atk_scale_1*field.scale,names.ultimate);
        });
        next(cut+bb.display_duration,()=>{
          if(oldenStare!==field)return;
          oldenStare=null;hit(r,bb.atk_scale_2*field.scale,names.ultimate,{poise:bb.poise2});
        });
      }
      if(k==='yvonne'){
        const seq=s.o.timingProfile.ultimateBarrage;
        const layer=skillRow(s.o.skills[s.o.id+'_ult_attack1_1'],s.b.ranks.ultimate).bb;
        const critEffects=stacks=>({kind:'basic',crit:stacks*layer.normal_dmg_up,
          critDmg:(stacks===layer.layer?stacks*layer.crit_rate_up:0)+(p>=5?.3:0),attackPct:p>=5?.1:0});
        let f=seq.opens,step=0,n=0;
        while(f<seq.opens+bb.duration*30){
          const move=seq.moves[Math.min(step,seq.loop)];
          move.hits.forEach((frame,i)=>{if(f+frame>=seq.opens+bb.duration*30)return;
            if(move.stacking[i])n=Math.min(layer.layer,n+1);
            const modifiers=critEffects(n);
            next((f+frame)/30,()=>hit(r,bb.atk_scale1,'궁극기 연사',modifiers));
          });f+=move.frames;step++;
        }
        const end=(seq.opens+bb.duration*30+seq.end.hit)/30;s.lock=clock[r.actor]+end;r.duration=end;
        next(end,()=>{
          const modifiers=critEffects(Math.min(layer.layer,n+1));
          hit(r,bb.atk_scale2,'강화 막타',{...modifiers,poise:bb.poise});
          const frozen=!!state('동결');
          if(frozen){hit(r,bb.atk_scale_extra,'동결 추가타',modifiers);delete states['동결'];}
          finalStrike(r,0,frozen);
        });
      }
    }
  }
  function execute(a){
    const s=team[a.actor];if(!s)return;
    const r={...a,valid:false,events:[],damage:0,duration:duration(s.o,a.kind),spBefore:sp,stacksBefore:stacks,energyBefore:s.energy};
    rows.push(r);const fail=(reason,retryAt)=>{r.reason=reason;if(retryAt!=null)r.retryAt=retryAt;entry(r,reason);};
    // Imported casts are server acknowledgements. Keep their stage and timestamp even if the
    // local input validator disagrees. The normal editor always validates input.
    if(a.kind==='swap'){
      const outgoing=team[driver];
      const outgoingRow=outgoing.current;
      const release=outgoingRow?.basicRecovery?0:wallAt(driver,outgoing.lock);
      const ready=Math.max(buttonsFree,chainFree,wallAt(a.actor,s.lock),release);
      if(!recordedCasts&&t+EPS<ready){
        const hit=outgoingRow?.recoveryHitAt;
        const retry=hit>clock[driver]+EPS?Math.max(buttonsFree,chainFree,wallAt(a.actor,s.lock),Math.min(release,wallAt(driver,hit))):ready;
        return fail('조작자 행동 중',retry);
      }
      control(a.actor);r.valid=true;entry(r,'조작자 교대');return;
    }
    // A successful dodge from a replay, with the shared client reward and the
    // measured recovery. The timeline editor doesn't require dodge inputs.
    if(a.kind==='perfectDodge'){
      if(driver!==a.actor)return fail('조작자 교대 필요');
      const ready=Math.max(buttonsFree,chainFree,wallAt(a.actor,s.lock));
      if(!recordedCasts&&t+EPS<ready)return fail('행동 중',ready);
      r.valid=true;s.lock=clock[a.actor]+r.duration;s.otherActionLock=0;
      if(clock[a.actor]+EPS<(s.seqUntil??-1))s.seqUntil=s.lock+.8;
      startPhase(a.kind,a.actor,.6);recover(r,7);entry(r,'완벽 회피');return;
    }
    const normal=['chain','basic','finisher','dive'].includes(a.kind);
    const previous=s.current;
    // Independent Yvonne casts can transition from her deployed combo straight
    // into her own ultimate. The ultimate replaces only that combo's active
    // slowdown. The deployed drone continues on its own clock.
    const comboToUlt=a.kind==='ultimate'&&s.o.key==='yvonne'&&previous?.kind==='combo'&&
      phase?.kind==='combo'&&phase.actor===a.actor&&buttonsFree<=phase.end+EPS;
    const canInterrupt=comboToUlt||previous&&(
      (a.kind==='battle'&&(previous.canInterrupt||previous.basicRecovery))||
      (a.kind==='combo'&&previous.kind==='battle'&&previous.extraLanded)
    );
    const ownLock=canInterrupt?0:normal?s.lock:Math.max(s.lock,s.otherActionLock??0);
    if(!recordedCasts&&ownLock>clock[a.actor]+EPS){
      const hit=previous?.recoveryHitAt;
      const retry=wallAt(a.actor,a.kind==='battle'&&hit>clock[a.actor]+EPS?Math.min(ownLock,hit):ownLock);
      return fail('행동 중 · '+retry.toFixed(2)+'초까지',retry);
    }
    const next=(dt,fn)=>add(clock[a.actor]+dt,0,fn,a.actor);
    if(recordedCasts&&previous?.kind==='basic')previous.interrupted=true;
    if(normal){
      if(driver!==a.actor)return fail('조작자 교대 필요');
      if(!recordedCasts&&t+EPS<chainFree)return fail('궁극기 연출 중',chainFree);
      if(a.kind==='dive'){r.valid=true;dive(r,s);return;}
      if(!recordedCasts&&canFinish){r.valid=true;finisher(r,s,next);return;}
      if(a.kind==='finisher')return fail('처형 기회 없음');
      r.seq=a.seq??1;
      const enhanced=Boolean(transformed(s)&&s.o.timingProfile.enhancedChain);
      const hasSequence=clock[r.actor]+EPS<(s.seqUntil??-1)&&s.seqEnhanced===enhanced;
      r.seqCount=enhanced?s.o.timingProfile.enhancedChain.sequences:s.o.chainIds.length;
      if(a.kind==='basic'&&(!Number.isInteger(r.seq)||r.seq<1||r.seq>r.seqCount))return fail('현재 형태에 없는 평타 단수');
      if(s.o.key==='yvonne'&&now(s.quickFinalUntil)){
        r.seq=r.seqCount;r.talentFinal=true;r.variant=s.talents[0].name;s.quickFinalUntil=-1;
      }
      if(!recordedCasts&&!r.talentFinal&&a.kind==='basic'&&r.seq!==(hasSequence?s.nextSeq:1))return fail('평타 선행 단수 필요');
      if(!r.talentFinal&&a.kind==='chain'&&hasSequence&&s.nextSeq!==1)return fail('진행 중인 평타 체인');
      r.valid=true;endPreviousPause(s);r.transformed=enhanced;entry(r,names[a.kind]+' 시작');basic(r,s,next);return;
    }
    const kind=a.kind,data=rankData(s.o,s.b,kind),key=s.o.key;
    const enh=kind==='battle'&&(key==='camille'&&now(pursuit)||key==='laevat'&&transformed(s));
    const cost=kind==='battle'?(enh&&key==='camille'?0:data.costValue):0;
    if(!recordedCasts&&t+EPS<buttonsFree&&!comboToUlt&&!(kind==='combo'&&phase?.kind==='combo'))return fail('공용 스킬 입력 대기 · '+buttonsFree.toFixed(2)+'초까지',buttonsFree);
    const second=kind==='combo'&&key==='wulfa'&&a.seq===2;
    if(!recordedCasts&&second&&!(clock[r.actor]<(s.followUntil??-1)))return fail('연계 2단 입력 창 만료');
    if(!recordedCasts&&!second&&(s.cd[kind]??0)>t+EPS)return fail('쿨타임 · '+s.cd[kind].toFixed(2)+'초까지',s.cd[kind]);
    if(!recordedCasts&&!second&&kind==='combo'&&t+EPS>=s.window)return fail('연계 트리거 미발생·만료');
    if(!recordedCasts&&kind==='ultimate'&&s.energy+EPS<s.cap)return fail('궁극기 에너지 부족 · '+(s.cap-s.energy).toFixed(1));
    if(!recordedCasts&&sp+EPS<cost)return fail('SP 부족 · '+(cost-sp).toFixed(1));
    if(canInterrupt&&s.lock>clock[a.actor]+EPS){
      previous.interrupted=true;previous.duration=t-previous.time;pendingReleases.delete(previous);
      if(!previous.basicRecovery&&(previous.kind==='basic'||previous.kind==='chain')){s.nextSeq=1;s.seqUntil=-1;}
      entry(previous,'후속 스킬로 동작 종료');
    }
    r.valid=true;endPreviousPause(s);r.eligible=cost-Math.min(cost,returned);returned=Math.max(0,returned-cost);sp=Math.max(0,sp-cost);
    const bone=s.gearSets.suit_attri01;
    if(bone&&kind==='combo')s.boneStacks=Math.min(bone.max_stack,(s.boneStacks??0)+1);
    if(bone&&kind==='battle'){r.bonekrusha=(s.boneStacks??0)*bone.dmg_up;s.boneStacks=0;}
    if(kind==='combo')s.window=-1;
    if(kind==='ultimate')s.energy=0;
    if(kind!=='combo'&&!(enh&&key==='camille')&&now(linkUntil)&&linkCount){r.link=rule.damage.linkByStack[kind][linkCount-1];linkCount=0;linkUntil=-1;}
    const pot=s.b.potential,cdCut=(key==='camille'&&pot>=3||key==='tangtang'&&pot>=1||['aglina','ardelia'].includes(key)&&pot>=5)?2:0;
    if(!second)s.cd[kind]=t+Math.max(0,kind==='combo'?(data.coolDown-cdCut)*s.stats.attrs[47]:data.coolDown);
    if(kind==='battle')buttonsFree=t+Math.min(r.duration,s.o.timingProfile.skillWindows.BS.other??r.duration);
    if(kind==='combo'){
      if(key==='wulfa'){
        s.followUntil=second?-1:clock[r.actor]+6;
        if(second)r.duration=53/30;
      }
      const slow=second?.4:s.o.timingProfile.skillWindows.CS.dilation;
      buttonsFree=t+slow;startPhase(kind,a.actor,slow);
    }
    if(kind==='ultimate'){buttonsFree=t+r.duration;chainFree=buttonsFree;startPhase(kind,a.actor,r.duration);}
    // All eight pilot BS/CS profiles have dontInterruptCombo. Once a manual
    // stage is complete, a legal own skill preserves its successor.
    const keepSequence=driver===r.actor&&kind!=='ultimate'&&clock[r.actor]+EPS<(s.seqUntil??-1)&&s.nextSeq>1;
    s.lock=clock[r.actor]+r.duration;s.otherActionLock=0;
    if(!keepSequence){s.nextSeq=1;s.seqUntil=-1;}
    r.variant=enh?'강화형':kind==='battle'?'기본형':'';
    r.transformed=key==='laevat'&&transformed(s);
    entry(r,names[kind]+' 시전'+(cost?' · −'+cost+' SP':''));
    const pauseTwilight=key==='laevat'&&transformed(s)&&(kind==='battle'||kind==='combo');
    skills(r,s,data,next,enh);
    if(keepSequence)s.seqUntil=clock[r.actor]+r.duration+.8;
    // Seethe can keep extending Twilight beyond its earliest cancel frame until the next own action.
    if(pauseTwilight){
      const pause=kind==='combo'?s.o.actionProfile.comboFormPause:r.duration;
      s.ult+=pause;s.pauseEnd=clock[a.actor]+pause;
    }
  }
  function trackRelease(row,actor){
    const end=actor.lock;
    pendingReleases.set(row,end);
    add(end,-1,()=>{
      if(pendingReleases.get(row)!==end)return;
      row.duration=t-row.time;
      pendingReleases.delete(row);
    },row.actor);
  }
  function endPreviousPause(s){
    if(s.pauseEnd!=null){
      s.ult-=Math.max(0,s.pauseEnd-clock[s.o.id]);
      delete s.pauseEnd;
    }
  }
  function input(a){
    const index=rows.length;
    execute(a);
    const row=rows[index];
    if(row?.valid&&a.kind!=='swap'){
      const actor=team[a.actor];
      actor.current=row;trackRelease(row,actor);
      if(actor.o.id!==driver)restartCompanion(actor);
    }
  }
  // A known loss of attack opportunity interrupts only autonomous basics.
  // Recorded contacts are already landed hits; they supersede the scheduler.
  if(plan.companionBasics!==false&&companionContacts==null){
    for(const member of Object.values(team)){
      for(const [start,end] of companionPauses(plan.companionPauses?.[member.o.id])){
        for(const [at,paused] of [[start,true],[end,false]]){
          if(at<plan.duration)add(at,-3,()=>{
            member.companionPaused=paused;
            restartCompanion(member);
          });
        }
      }
    }
  }
  for(const a of plan.actions)if(a.time>=0&&a.time<plan.duration)add(a.time,1,()=>input(a));
  // Replay observations supply only the identity and time of an already landed hit.
  // Equipment, skill rank, target defenses and all active effects still come from this run.
  if(plan.companionBasics!==false)for(const c of companionContacts??[]){
    const s=team[c.actor],skill=s?.o.skills[s.o.chainIds[c.seq-1]];
    const ratio=skillRow(skill,s?.b.ranks.basic).bb[c.component];
    if(!Number.isFinite(c.time)||c.time<0||!s||!Number.isFinite(ratio))throw Error('Invalid companion contact');
    if(c.time>=plan.duration)continue;
    add(c.time,0,()=>{
      if(c.actor===driver)return;
      const row={actor:c.actor,kind:'basic',companion:true,id:'contact/'+serial++,damage:0,events:[]};
      const quickFinal=c.seq===s.o.chainIds.length&&now(s.quickFinalUntil);
      if(quickFinal)s.quickFinalUntil=-1;
      hit(row,ratio,'동료 일반 공격 '+c.seq+'단',{damageBonus:quickFinal?s.talents[0].bb.dmg_up:0});
    });
  }
  sample();
  while(queue.length){
    if(queueDirty){queue.sort((a,b)=>b.wall-a.wall||b.order-a.order||b.serial-a.serial);queueDirty=false;}
    const e=queue.pop();if(e.wall>=plan.duration)break;
    advance(e.wall);sample();e.fn();sample();
  }
  advance(plan.duration);sample();
  for(const [row,end] of pendingReleases)row.duration=wallAt(row.actor,end)-row.time;
  for(const s of Object.values(team))for(const msg of s.stats.warnings)warnings.add(s.o.name.ko+' · '+msg);
  const total=Object.values(totals).reduce((a,b)=>a+b,0);
  return {rows,log,points,totals,companionTotals,total,dps:total/plan.duration,sp,team,warnings:[...warnings]};
}

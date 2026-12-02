import {companionPauses,loadModel,makePlan,defaultBuild,limits,rankCaps,names,tags,ko,elements,clamp,weaponSlots,sheet,forgeLevel} from './model.mjs';
import {simulate} from './engine.mjs';

const engineVersion=11;
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nfmt=n=>Math.round(n).toLocaleString('ko-KR');
const printTime=n=>Number(n).toFixed(2);
const tone=o=>({Fire:'heat',Cryst:'cryo',Natural:'nature',Pulse:'electric',Physical:'physical'}[o.charTypeId]??'nature');
const pic=id=>packed?.portraits[id]??'./frontend/assets/portraits/'+id+'.png';
const paths={users:'M3 20c0-4 3-6 7-6s7 2 7 6 M14 4c4-1 6 4 3 6 M17 14c3 0 5 2 5 5 M13.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',plus:'M12 5v14 M5 12h14',sliders:'M3 7h7m4 0h7M3 17h12m4 0h2M10 4v6m5 4v6',list:'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',copy:'M8 8h12v13H8zM4 16H3V3h13v2'};
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[el.dataset.icon]}"/></svg>`);
const embedded=document.getElementById('sim-data');
const packed=embedded?JSON.parse(embedded.textContent):null;
const model=await loadModel(async p=>{
  if(packed)return packed.tables[p];
  const res=await fetch(new URL('../data/'+p+'.json',import.meta.url));
  if(!res.ok)throw Error(p+' · HTTP '+res.status);return res.json();
}).catch(e=>{$('loading').innerHTML='데이터를 불러오지 못했습니다. '+esc(e.message)+' · <a href="./">다시 시도</a>';throw e;});
const storage='endfield-sim.workbench.v1';
let saved={},plan,result,selected,cursor=0,zoom='30',playing=false,lastFrame=0,frame=0,timer;
try{saved=JSON.parse(localStorage.getItem(storage))??{};}catch{}
const freshId=()=>crypto.randomUUID?.()??'a'+Date.now()+Math.random().toString(36).slice(2);
const deep=v=>JSON.parse(JSON.stringify(v));
function fetchPlan(key){
  const p=saved[key];
  if(p?.version===1&&p.preset===key&&p.members?.length===4&&new Set(p.members.map(b=>b.id)).size===4&&p.members.every(b=>model.ops[b.id]&&model.weapons[b.weapon])&&p.members.some(b=>b.id===p.driver)&&Array.isArray(p.actions)&&p.duration>=5&&p.duration<=300){
    try{simulate(model,p);return deep(p);}catch{}
  }
  return makePlan(model,key);
}
plan=fetchPlan(saved.active==='cryo'?'cryo':'heat');
function save(){saved.active=plan.preset;saved[plan.preset]=deep(plan);try{localStorage.setItem(storage,JSON.stringify(saved));}catch{toast('이 브라우저에서는 자동 저장이 제한됩니다.');}}
function toast(msg){$('toast').textContent=msg;clearTimeout(timer);timer=setTimeout(()=>$('toast').textContent='',2600);}
const options=(entries,value)=>entries.map(([v,l])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(l)}</option>`).join('');
const optionRange=(a,b)=>Array.from({length:Math.max(0,b-a+1)},(_,i)=>[a+i,a+i]);
const sel=(label,name,entries,value,wide=false)=>`<label class="${wide?'wide':''}">${esc(label)}<select name="${name}">${options(entries,value)}</select></label>`;
const num=(label,name,v,min,max,step=1)=>`<label>${esc(label)}<input type="number" name="${name}" value="${v}" min="${min}" max="${max}" step="${step}" required></label>`;
const check=(label,name,yes)=>`<label class="checkbox wide"><input type="checkbox" name="${name}" ${yes?'checked':''}>${esc(label)}</label>`;
const opOptions=()=>plan.members.map(b=>[b.id,ko(model.ops[b.id].name)]);
const rossiCombo=(actor,kind)=>model.ops[actor].key==='wulfa'&&kind==='combo';
function labelOf(a){
  if(a.executedKind==='finisher')return names.finisher;
  if(a.talentFinal)return '강력한 일격 · '+a.variant;
  if(a.kind==='basic')return (a.seq===(a.seqCount??model.ops[a.actor].chainIds.length)?'강력한 일격 · ':'일반 공격 ')+(a.seq??1)+'단';
  if(rossiCombo(a.actor,a.kind))return a.seq===2?'연계 2단 · '+(a.perfect===false?'일반 입력':'정확한 입력'):'연계 1단';
  return names[a.kind];
}
const skillName=(a)=>a.executedKind==='finisher'?names.finisher:a.kind==='basic'?labelOf(a):model.ops[a.actor].skillNames[a.kind]??labelOf(a);
const opName=id=>ko(model.ops[id].name);
function portrait(id,style=''){
  if(!model.pilots[id])return '';
  return `<img class="${style}" src="${pic(id)}" alt="">`;
}
function modal(title,html,submit){
  pause();$('dialog-title').textContent=title;$('dialog-body').innerHTML=html;
  if(!$('dialog').open)$('dialog').showModal();
  const form=$('dialog-body').querySelector('form');
  if(form)form.onsubmit=e=>{e.preventDefault();submit(new FormData(form),form);};
}
function close(){$('dialog').close();}
$('close').onclick=close;
$('dialog').onclick=e=>{if(e.target===$('dialog')){const b=$('dialog').getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)close();}};
const formShell=(body,action)=>`<form><div class="form-grid">${body}</div><div class="form-actions"><button type="submit" class="button primary">${action}</button></div></form>`;
const oById=id=>model.ops[id];
function buildDialog(slot,working){
  const old=plan.members[slot],b=working??deep(old),o=oById(b.id),wr=model.weapons[b.weapon];
  const allowed=Object.values(model.ops).filter(x=>!plan.members.some((v,i)=>i!==slot&&v.id===x.id));
  const stages=model.growth.breakthrough[wr.breakthroughTemplateId].list;
  const slotNames=['방어구','글러브','부품 I','부품 II'];
  const gearFields=b.gear.map((id,i)=>{
    const gear=model.gear[id];
    const item=sel(slotNames[i],'gear'+i,[['','미장착'],...Object.entries(model.gear).filter(([,v])=>v.partType===[0,1,2,2][i]&&v.minWearLv<=b.level).map(([k,v])=>[k,ko(v.name)])],id);
    return item+(gear?.displayAttrModifiers??[]).filter(a=>a.enhancedAttrValues?.length).map(a=>{
      const attrs=gear.equipAttrModifiers.filter(v=>v.attrIndex===a.attrIndex);
      const label=attrs.map(v=>ko(model.attributes.display[v.attrType]?.list.find(x=>x.attributeModifier===v.modifierType)?.name)).filter(Boolean).join(' / ');
      return sel((label||'옵션 '+a.attrIndex)+' 단조','forge'+i+'-'+a.attrIndex,optionRange(0,3),forgeLevel(b.forge[i],a.attrIndex));
    }).join('');
  }).join('');
  const slots=weaponSlots(model,b);
  const ws=slots.map((s,i)=>sel((ko(s.row.skillName)||'무기 스킬')+' · 기질 추가','ess'+i,optionRange(0,Math.max(0,s.high-s.low)).map(([n])=>[n,'+'+n+'  (Lv.'+(s.low+n)+')']),Math.min(b.essence[i]??0,Math.max(0,s.high-s.low)))).join('');
  const stats=sheet(model,b);
  const body=sel('오퍼레이터','id',allowed.map(x=>[x.id,ko(x.name)]),b.id,true)+sel('승진','stage',optionRange(0,4),b.stage)+num('오퍼레이터 레벨','level',b.level,b.stage?limits[b.stage-1]:1,limits[b.stage])+sel('잠재','potential',optionRange(0,5),b.potential)+check('현재 승진의 능력치 노드·전투 재능 적용','nodes',b.nodes)+
    '<h3>스킬 레벨</h3>'+['basic','battle','combo','ultimate'].map(k=>sel(names[k],k,optionRange(1,rankCaps[b.stage]),b.ranks[k])).join('')+
    '<h3>무기 · 기질</h3>'+sel('무기','weapon',Object.entries(model.weapons).filter(([,w])=>w.weaponType===o.weaponType&&!w.isStoryWeapon||w.weaponId===o.defaultWeaponId).map(([id,w])=>[id,ko(w.name)]),b.weapon,true)+
    sel('무기 돌파','weaponStage',stages.map(r=>[r.breakthroughShowLv,r.breakthroughShowLv]),b.weaponStage)+num('무기 레벨','weaponLevel',b.weaponLevel,stages[b.weaponStage].breakthroughLv,stages[b.weaponStage+1]?.breakthroughLv??wr.maxLv)+sel('무기 잠재','weaponPotential',optionRange(0,5),b.weaponPotential)+ws+
    '<h3>장비</h3>'+gearFields+`<p class="hint">계산 공격력 ${nfmt(stats.attack)} · ${stats.activeSets.map(x=>esc(x.name)).join(', ')||'활성 세트 없음'}<br>오퍼레이터를 교체하면 이 슬롯의 기존 액션을 비웁니다.</p>`;
  const read=(f)=>{
    const id=f.get('id');if(id!==b.id)return defaultBuild(model,id);
    b.stage=+f.get('stage');b.level=clamp(+f.get('level'),b.stage?limits[b.stage-1]:1,limits[b.stage]);b.nodes=f.has('nodes');b.potential=+f.get('potential');
    for(const k of Object.keys(b.ranks))b.ranks[k]=clamp(+f.get(k),1,rankCaps[b.stage]);
    const weaponChanged=b.weapon!==f.get('weapon');b.weapon=f.get('weapon');const w=model.weapons[b.weapon],st=model.growth.breakthrough[w.breakthroughTemplateId].list;
    b.weaponStage=weaponChanged?0:+f.get('weaponStage');b.weaponPotential=weaponChanged?0:+f.get('weaponPotential');b.weaponLevel=clamp(weaponChanged?1:+f.get('weaponLevel'),st[b.weaponStage].breakthroughLv,st[b.weaponStage+1]?.breakthroughLv??w.maxLv);
    b.essence=[0,1,2].map(i=>weaponChanged?0:+f.get('ess'+i)||0);
    b.essence=weaponSlots(model,b).map((s,i)=>clamp(b.essence[i],0,Math.max(0,s.high-s.low)));
    const oldGear=b.gear;
    b.gear=[0,1,2,3].map(i=>{const id=f.get('gear'+i);return id&&model.gear[id]?.minWearLv<=b.level?id:'';});b.forge=b.gear.map((id,i)=>{
      if(!id||oldGear[i]!==id)return 0;
      return Object.fromEntries(model.gear[id].displayAttrModifiers.map(a=>[a.attrIndex,+f.get('forge'+i+'-'+a.attrIndex)||0]));
    });
    return b;
  };
  modal('슬롯 '+(slot+1)+' · 오퍼레이터 세팅',formShell(body,'세팅 적용'),f=>{
    const next=read(f);if(old.id!==next.id){plan.actions=plan.actions.filter(a=>a.actor!==old.id);if(plan.companionPauses)delete plan.companionPauses[old.id];if(plan.driver===old.id)plan.driver=next.id;}
    plan.members[slot]=next;close();commit();
  });
  const form=$('dialog-body').querySelector('form');
  form.onchange=e=>{const scroll=$('dialog').scrollTop;const key=e.target.name;buildDialog(slot,read(new FormData(form)));$('dialog').scrollTop=scroll;$('dialog-body').querySelector('[name="'+key+'"]')?.focus({preventScroll:true});};
}
function actionDialog(item=null,slot=plan.driver,at=cursor){
  let actor=item?.actor??slot,kind=item?.kind??'battle';
  const draw=(actor,kind,time,seq,perfect=true)=>{
    let body=sel('오퍼레이터','actor',opOptions(),actor)+sel('액션','kind',Object.entries(names).map(([k,v])=>[k,['battle','combo','ultimate'].includes(k)?v+' · '+model.ops[actor].skillNames[k]:v]),kind)+num('입력 시각 (초)','time',+time.toFixed(2),0,plan.duration-.01,.01);
    if(kind==='basic')body+=sel('평타 단수','seq',optionRange(1,oById(actor).chainIds.length).map(([i])=>[i,i===oById(actor).chainIds.length?i+'단 · 기본 형태 막타':i+'단']),seq??1);
    if(rossiCombo(actor,kind)){
      body+=sel('연계 단계','comboStage',[[1,'1단'],[2,'2단 · 정확한 입력'],[3,'2단 · 일반 입력']],seq===2?(perfect?2:3):1);
    }
    modal(item?'액션 편집':'액션 추가',formShell(body,item?'변경 적용':'타임라인에 추가'),f=>{
      const a={id:item?.id??freshId(),actor:f.get('actor'),kind:f.get('kind'),time:+f.get('time')};
      if(a.kind==='basic')a.seq=+f.get('seq');
      if(rossiCombo(a.actor,a.kind)){
        const stage=+f.get('comboStage');
        a.seq=stage===1?1:2;
        if(a.seq===2)a.perfect=stage===2;
      }
      if(item){
        delete item.seq;delete item.perfect;
        Object.assign(item,a);
      }else plan.actions.push(a);
      selected=a.id;cursor=a.time;close();commit();
    });
    const form=$('dialog-body').querySelector('form');form.onchange=e=>{if(['kind','actor'].includes(e.target.name))draw(form.actor.value,form.kind.value,+form.time.value,1);};
  };draw(actor,kind,Math.min(item?.time??at,plan.duration-.01),item?.seq,item?.perfect);
}
function scenarioDialog(){
  const targets=[['neutral','중립 훈련 표적'],...Object.entries(model.targets).map(([id,t])=>[id,id==='eny_0051_rodin'?'로댄':t.name])];
  const body=sel('표적','target',targets,plan.target,true)+num('표적 방어력','defense',plan.defense,0,9999)+num('전투 시간 (초)','duration',plan.duration,5,300)+num('시작 공용 SP','initialSp',plan.initialSp,0,300)+num('대표 비행 지연 (초)','flight',plan.flight,0,3,.01)+sel('시작 조작자','driver',opOptions(),plan.driver)+check('동료 자동 평타 포함','companionBasics',plan.companionBasics!==false)+check('전원 궁극기 완충으로 시작','charged',plan.charged)+'<p class="hint">종료 시각 이후 액션은 보존됩니다. 계산에는 종료 직전까지 명중한 타격만 들어갑니다.</p>';
  const pauseInputs=opOptions().map(([id,name])=>{
    const value=(plan.companionPauses?.[id]??[]).map(pair=>pair.join('-')).join(', ');
    return `<label>${esc(name)}<input name="pause-${id}" value="${esc(value)}" placeholder="예: 5-8, 20-24.5"></label>`;
  }).join('');
  const pauseFields='<details class="wide"><summary>동료별 자동 평타 중단 구간</summary><p class="hint">이동·회피 등으로 동료가 평타를 쉬는 시작 초와 종료 초를 입력하세요. 비워 두면 선택한 평타 간격을 사용합니다. 실측 간격은 로댄의 카뮤·울프가드·아델리아·탕탕·자이히·질베르타에 적용됩니다. 그 밖의 대원과 표적에는 연속 공격 간격을 사용합니다.</p><div class="form-grid">'+pauseInputs+'</div></details>';
  modal('전투 조건',formShell(body+pauseFields,'조건 적용'),(f,form)=>{
    const pauses={};
    for(const [id] of opOptions()){
      const field=form.elements['pause-'+id],value=field.value.trim();
      if(!value)continue;
      try{
        const intervals=value.split(',').map(part=>{
          const match=/^\s*(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*$/.exec(part);
          if(!match)throw Error('Invalid interval');
          return [+match[1],+match[2]];
        });
        pauses[id]=companionPauses(intervals);
      }catch{
        field.closest('details').open=true;field.setCustomValidity('시작 초와 더 큰 종료 초를 5-8, 20-24.5 형식으로 입력하세요.');
        field.reportValidity();return;
      }
    }
    plan.companionPauses=pauses;
    for(const k of ['duration','defense','initialSp','flight'])plan[k]=+f.get(k);
    plan.companionBasics=f.has('companionBasics');plan.driver=f.get('driver');plan.target=f.get('target');plan.charged=f.has('charged');cursor=Math.min(cursor,plan.duration);close();commit();
  });
  const form=$('dialog-body').querySelector('form');
  form.oninput=e=>e.target.setCustomValidity?.('');
  form.elements.target.onchange=()=>{form.elements.defense.value=model.targets[form.elements.target.value]?.referenceDefenseSamples?.[0]??100;};
}
function method(){
  modal('계산 기준',`<div class="method"><h3>단일 표적 · 기대 피해</h3><p>배치한 액션의 명중 시각에 스탯, 타격 배율, 치명 기댓값, DEF·속성 저항과 지원하는 버프를 적용합니다. 평균 DPS는 총 피해를 설정한 전투 시간으로 나눈 값입니다.</p><h3>시간과 자원</h3><p>초 단위 입력을 고정하고, 같은 시각에는 앞서 예약된 명중·회복을 다음 입력보다 먼저 처리합니다. SP는 최대 300이고 평상시 초당 8 회복합니다. 연계 감속 중 회복 속도가 줄고 궁극기 연출 중에는 멈춥니다. 비용과 개인 궁극기 에너지는 스킬별 데이터를 읽습니다.</p><h3>불균형과 처형</h3><p>적 표적은 명중할 때마다 불균형 수치가 감소합니다. 중간 노드를 지나 0에 도달하면 이후 타격에 1.3배가 적용됩니다. 불균형마다 조작자의 다음 평타 입력 한 번이 처형으로 바뀝니다. 처형을 직접 배치해 타이밍을 확인할 수도 있습니다. 중립 훈련 표적에는 게이지가 없습니다.</p><h3>현재 비교 범위</h3><ul><li>편성 가능한 대원 10명의 수동 행동과 파생타를 계산합니다. 동료 평타는 첫 파티 명중부터 추정합니다. 사거리 안에서 각 단의 행동 점유와 AI 대기 시간을 적용합니다. 스킬·교대가 평타를 중단하며 동료 막타에서 SP나 불균형을 얻지 않습니다. 전투 조건에서 동료 평타를 끄거나 연속 공격으로 비교할 수 있고, 대원별로 평타를 쉬는 구간도 입력할 수 있습니다.</li><li>연계 감속은 대표 속도, 궁극기 연출은 스킬별 시간으로 계산합니다. 전투 재능은 승진과 명중 시점의 상태를 확인합니다. 낙하 공격은 착지 시각에 배치합니다. 전원 최대 HP·고정 거리로 계산하므로 피격·회복·이동 속도는 DPS에 영향을 주지 않습니다. 보스 페이즈와 일부 무기·세트 효과는 후속 범위입니다.</li><li>부착 투사체와 일부 다단·지속 피해에는 대표 명중 시각을 사용합니다. 비행 지연은 전투 조건에서 조절할 수 있습니다. 일부 상태의 지속시간·연소 틱은 근사값입니다. 치명타로 발동하는 예술의 폭군과 M. I. 경찰용은 128개 발동 경로에서 기대 피해를 계산합니다.</li></ul><a href="https://github.com/seraveist/EndfieldSim/blob/main/docs/first-release-audit.md" target="_blank" rel="noreferrer">전투 자료 점검서 ↗</a></div>`);
}
function party(){
  $('party').innerHTML=plan.members.map((b,i)=>{
    const o=model.ops[b.id];return `<button class="operator ${tone(o)}" data-slot="${i}" aria-label="${esc(opName(b.id))} 세팅">${portrait(b.id,'op-art')}<span class="op-meta">SLOT 0${i+1} ${b.id===plan.driver?'<em>조작</em>':''}</span><b class="op-name">${esc(opName(b.id))}</b><span class="op-foot"><span class="el">◆ ${elements[o.charTypeId]}</span> Lv.${b.level} · P${b.potential}</span></button>`;
  }).join('');$('party').querySelectorAll('button').forEach(el=>el.onclick=()=>buildDialog(+el.dataset.slot));
  document.querySelectorAll('[data-preset]').forEach(b=>{b.classList.toggle('active',b.dataset.preset===plan.preset);b.setAttribute('aria-pressed',String(b.dataset.preset===plan.preset));});
}
function ruler(){
  const region=$('track'),visible=zoom==='all'?plan.duration:Math.min(plan.duration,+zoom);
  const labelWidth=window.innerWidth<=720?86:110, available=Math.max(260,$('timeline-scroll').clientWidth-labelWidth-2);
  region.style.width=Math.max(available*(plan.duration/visible),Math.min(available,plan.duration*15))+labelWidth+'px';
  const step=visible<=15?1:visible<=40?5:visible<=90?10:30;
  region.style.setProperty('--step',(step/plan.duration*100)+'%');
  const ticks=[];for(let i=0;i<plan.duration;i+=step)ticks.push(`<span class="rail-tick" style="left:${100*i/plan.duration}%">${i}s</span>`);
  region.innerHTML=`<div class="axis"><div class="axis-label">TIME / s</div><div class="rail ruler">${ticks.join('')}<i class="cursor-line"></i></div></div>`+plan.members.map(b=>{
    const blocks=result.rows.filter(r=>r.actor===b.id).map(r=>{
      const width=Math.min(Math.max(r.duration,.65),plan.duration-r.time)*100/plan.duration;
      return `<button class="skill-block kind-${r.executedKind??r.kind} ${!r.valid?'bad':''} ${r.id===selected?'selected':''}" style="left:${r.time/plan.duration*100}%;width:${width}%" data-id="${esc(r.id)}" aria-label="${esc(opName(b.id)+' '+labelOf(r)+' '+printTime(r.time)+'초'+(r.reason?' '+r.reason:''))}" title="${esc(printTime(r.time)+'s · '+skillName(r)+' · '+labelOf(r)+' · '+(r.reason??r.variant??'정상'))}">${r.valid?tags[r.executedKind??r.kind]:'!'}${r.kind==='basic'&&!r.executedKind?r.seq:rossiCombo(r.actor,r.kind)?r.seq??1:''}</button>`;
    }).join('');
    const markers=result.log.filter(e=>e.actor===b.id&&/^(SP 회복|SP 반환|열기 부착|냉기 부착|자연 부착|전기 부착|감전 부여|표식 부여|동결 부여|부식 부여|연소 부여|녹아내린 불꽃|불균형 중간|불균형 발생|불균형 회복|처형 시작|방어 불능)/.test(e.label)).map(e=>`<button class="event-mark ${e.label.startsWith('SP')?'resource':'status-mark'}" data-source="${esc(e.id)}" data-time="${e.time}" style="left:${e.time/plan.duration*100}%" aria-label="${esc(printTime(e.time)+'초 '+e.label)}" title="${esc(printTime(e.time)+'s · '+e.label)}"></button>`).join('');
    return `<div class="lane"><div class="lane-label">${portrait(b.id)}${esc(opName(b.id))}</div><div class="rail" data-actor="${b.id}">${blocks}${markers}<i class="cursor-line"></i></div></div>`;
  }).join('');
  region.querySelectorAll('.skill-block').forEach(el=>{
    el.onclick=e=>{e.stopPropagation();select(el.dataset.id);};
    el.ondblclick=e=>{e.stopPropagation();actionDialog(plan.actions.find(a=>a.id===el.dataset.id));};
    el.onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const a=plan.actions.find(a=>a.id===el.dataset.id);shift(a,(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:.1));$('track').querySelector('[data-id="'+a.id+'"]')?.focus();}};
    el.onpointerdown=e=>{
      if(e.button!==0)return;pause();const a=plan.actions.find(x=>x.id===el.dataset.id),start=e.clientX,orig=a.time,rail=el.parentElement.getBoundingClientRect();let moved=false;
      el.setPointerCapture(e.pointerId);
      el.onpointermove=ev=>{if(Math.abs(ev.clientX-start)<3&&!moved)return;moved=true;el.classList.add('dragging');const next=clamp(orig+(ev.clientX-start)/rail.width*plan.duration,0,plan.duration-.01);el.style.left=next/plan.duration*100+'%';el.title=printTime(next)+'s';};
      el.onpointercancel=()=>{el.onpointermove=null;ruler();showCursor();};
      el.onpointerup=ev=>{el.onpointermove=null;el.onpointerup=null;if(moved){const next=orig+(ev.clientX-start)/rail.width*plan.duration;shift(a,next-orig);}else select(a.id);};
    };
  });
  region.querySelectorAll('.event-mark').forEach(b=>b.onclick=e=>{e.stopPropagation();select(b.dataset.source);cursor=+b.dataset.time;showCursor();});
  region.querySelectorAll('.rail').forEach(el=>{
    const time=e=>clamp((e.clientX-el.getBoundingClientRect().left)/el.clientWidth*plan.duration,0,plan.duration);
    el.onclick=e=>{if(e.target.closest('button'))return;pause();cursor=time(e);showCursor();};
    el.ondblclick=e=>{if(!e.target.closest('button')&&el.dataset.actor)actionDialog(null,el.dataset.actor,time(e));};
  });
}
function shift(a,delta){if(!a)return;pause();a.time=+clamp(a.time+delta,0,plan.duration-.01).toFixed(2);selected=a.id;cursor=a.time;commit();}
function select(id){pause();selected=id;cursor=plan.actions.find(a=>a.id===id)?.time??cursor;
  $('track').querySelectorAll('[data-id]').forEach(b=>b.classList.toggle('selected',b.dataset.id===id));inspector();showCursor();}
function inspector(){
  const row=result.rows.find(r=>r.id===selected),a=plan.actions.find(r=>r.id===selected);
  if(!row){$('inspector').innerHTML='<h2>선택한 액션</h2><p>타임라인의 바를 선택해 자원과 타격을 확인하세요. 빈 레인을 두 번 누르면 그 시각에 액션을 추가합니다.</p>';return;}
  const chips=[labelOf(row),row.valid?'정상 실행':row.reason,row.variant,'SP '+Number(row.spBefore.toFixed(1)),'궁극기 '+Number(row.energyBefore.toFixed(1)),...(byHeat()?['불꽃 '+row.stacksBefore+'스택']:[]),'기대 피해 '+nfmt(row.damage),row.note].filter(Boolean);
  $('inspector').innerHTML=`<div class="section-row"><div><div class="kicker">ACTION DETAIL</div><span class="sel-title">${esc(opName(row.actor))} · ${esc(skillName(row))}</span></div><div class="actions"><button id="minus" aria-label="0.1초 앞당기기">−0.1 s</button><button id="plus" aria-label="0.1초 늦추기">+0.1 s</button><button id="edit">${printTime(row.time)} s · 편집</button><button id="remove">삭제</button></div></div><div class="detail-list">${chips.map(x=>'<span class="chip">'+esc(x)+'</span>').join('')}</div><div class="eventlist">${row.events.map(e=>`<div class="log-row"><span class="time">${printTime(e.time)}s</span><span>${esc(e.element??'판정')}</span><span>${esc(e.label)}${e.damage?' · '+(100*e.ratio).toFixed(1)+'%':''}</span><span class="numeric">${e.damage?nfmt(e.damage):''}</span>${e.damage?`<details><summary>피해식</summary>공격력 ${nfmt(e.attack)} × 배율 ${(e.ratio*100).toFixed(2)}% · DEF ${e.defense} · 저항 ${e.resistance.toFixed(1)} · 치명률 ${(e.crit*100).toFixed(1)}% · 추가 치명 ${(e.critBonus*100).toFixed(1)}% · 피해 보너스 ${(e.bonus*100).toFixed(1)}% · 합산 배수 ${e.mult.toFixed(3)}배${e.breakMultiplier>1?' (불균형 ×'+e.breakMultiplier+' 포함)':''}</details>`:''}</div>`).join('')}</div>`;
  $('minus').onclick=()=>shift(a,-.1);$('plus').onclick=()=>shift(a,.1);$('edit').onclick=()=>actionDialog(a);
  $('remove').onclick=()=>{plan.actions=plan.actions.filter(v=>v.id!==selected);selected=null;commit();};
}
function byHeat(){return plan.members.some(b=>model.ops[b.id].key==='laevat');}
function renderChart(){
  const w=700,h=71,x=v=>30+v/plan.duration*(w-40),y=v=>5+(300-v)/300*50;
  const coords=result.points.map(p=>x(p.time).toFixed(2)+','+y(p.sp).toFixed(2)).join(' ');
  $('chart').innerHTML=`<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="전투 시간에 따른 공용 SP 변화">${[0,100,200,300].map(v=>`<line x1="30" x2="690" y1="${y(v)}" y2="${y(v)}" stroke="#dce2d8" stroke-dasharray="3 4"/><text x="1" y="${y(v)+3}">${v}</text>`).join('')}<polygon points="30,55 ${coords} 690,55" fill="#cdda7e" opacity=".37"/><polyline points="${coords}" fill="none" stroke="#788d32" stroke-width="2" vector-effect="non-scaling-stroke"/><line id="chart-cursor" y1="2" y2="57" stroke="#333e27" stroke-dasharray="3 3"/><text x="30" y="68">0s</text><text text-anchor="end" x="690" y="68">${plan.duration}s</text></svg>`;
  $('chart').onclick=e=>{pause();const b=$('chart').getBoundingClientRect();cursor=clamp(((e.clientX-b.left)/b.width*w-30)/(w-40)*plan.duration,0,plan.duration);showCursor();};
}
function showCursor(){
  $('clock').value=cursor.toFixed(1)+' / '+plan.duration+' s';
  $('track').querySelectorAll('.cursor-line').forEach(el=>el.style.left=clamp(cursor/plan.duration*100,0,100)+'%');
  const dot=$('chart-cursor'),x=30+cursor/plan.duration*660;if(dot){dot.setAttribute('x1',x);dot.setAttribute('x2',x);}
  const p=result.points.findLast(p=>p.time<=cursor)??result.points[0],sp=Math.min(300,p.sp+(cursor-p.time)*p.spRate);
  $('sp-value').textContent=Number(sp.toFixed(1))+' / 300 SP';
  $('live-state').innerHTML='<span>시점 상태</span>'+plan.members.map(b=>'<span>'+esc(opName(b.id))+' <b>'+Math.floor(p.energy[b.id])+'/'+Math.round(result.team[b.id].cap)+'</b></span>').join('')+(Object.keys(p.ready).some(id=>p.ready[id]>cursor)?'<span>연계 가능 <b>'+Object.keys(p.ready).filter(id=>p.ready[id]>cursor).map(opName).map(esc).join(' · ')+'</b></span>':'')+(p.gaugeMax?'<span>불균형 <b>'+Number(p.gauge.toFixed(2))+'/'+p.gaugeMax+'</b>'+ (cursor<p.brokenUntil?' · '+(p.canFinish?'처형 가능':'처형 사용')+' · '+printTime(p.brokenUntil)+'s까지':'')+'</span>':'')+(p.physicalStacks&&cursor<p.physicalUntil?'<span>방어 불능 <b>'+p.physicalStacks+'스택</b></span>':'')+(byHeat()?'<span>불꽃 <b>'+p.stacks+'/4</b></span>':'')+(p.inf&&cursor<(p.infEnd??Infinity)?'<span>부착 <b>'+esc(({Heat:'열기',Nature:'자연',Cryo:'냉기',Electric:'전기'})[p.inf])+' '+p.infN+'</b></span>':'');
}
function summary(){
  const allyDamage=Object.values(result.companionTotals).reduce((sum,value)=>sum+value,0);
  $('dps').textContent=nfmt(result.dps);const failures=result.rows.filter(r=>!r.valid),outside=plan.actions.length-result.rows.length;
  $('metrics').innerHTML=[['총 기대 피해',nfmt(result.total)],['전투 시간',plan.duration+' s'],['종료 공용 SP',Number(result.sp.toFixed(1))+' / 300']].map(([l,n])=>`<div class="metric"><span>${l}</span><strong>${n}</strong></div>`).join('');
  $('contrib').innerHTML=Object.entries(result.totals).sort((a,b)=>b[1]-a[1]).map(([id,v])=>{const n=result.total?100*v/result.total:0;return `<div class="${tone(model.ops[id])}"><div class="bar-head"><span>${esc(opName(id))}</span><span class="pct">${n.toFixed(1)}%</span></div><div class="bar-bg"><div style="width:${n}%"></div></div></div>`;}).join('');
  const base=saved.baseline;
  if(base?.plan&&base.engineVersion!==engineVersion){
    const recalculated=simulate(model,base.plan);
    base.conditions=conditions(base.plan);
    Object.assign(base,{dps:recalculated.dps,total:recalculated.total,engineVersion});
    save();
  }
  if(base&&base.plan){const diff=result.dps-base.dps,sign=diff>=0?'+':'−';
    $('compare').innerHTML=`<div class="comparison"><button id="clear-base" aria-label="기준안 해제">×</button><b>기준안 대비 ${sign}${nfmt(Math.abs(diff))} DPS</b><br>${esc(base.title)} · ${base.duration}초 · ${nfmt(base.dps)} DPS<br>총 피해 차이 ${result.total>=base.total?'+':'−'}${nfmt(Math.abs(result.total-base.total))}${base.conditions!==conditions()?' · 전투 조건 다름':''}<br><button class="restore" id="restore-base">기준안 불러오기</button></div>`;
    $('restore-base').onclick=()=>modal('기준안 불러오기',formShell('<p class="hint">현재 작업을 저장하고 기준안의 편성과 타임라인을 불러옵니다. 같은 편성이면 해당 편성의 현재 편집본을 교체합니다.</p>','불러오기'),()=>{save();plan=deep(base.plan);selected=null;cursor=0;close();commit();});
    $('clear-base').onclick=()=>{delete saved.baseline;save();summary();};
  }else $('compare').innerHTML='';
  $('status').innerHTML=`<h2 class="${failures.length?'warn':'ok'}">${failures.length?'실행 실패 '+failures.length+'건':'배치한 액션 정상'}</h2><p>${result.rows.length-failures.length} / ${result.rows.length}개 행동 실행${outside?' · 종료 밖 '+outside+'개 보존':''}</p>${failures.slice(0,3).map(r=>`<p><button class="failed" data-fail="${esc(r.id)}">${printTime(r.time)}s · ${esc(opName(r.actor)+' '+r.reason)}</button></p>`).join('')}<p>${plan.companionBasics===false?'동료 자동 평타 제외':'배치 행동 '+nfmt(result.total-allyDamage)+' · 동료 평타 추정 '+result.log.filter(e=>e.companion).length+'타 / '+nfmt(allyDamage)}</p>${result.warnings.length?'<p>'+esc(result.warnings.join(' / '))+' 일부 미반영</p>':''}`;
  $('status').querySelectorAll('[data-fail]').forEach(b=>b.onclick=()=>select(b.dataset.fail));
}
function conditions(p=plan){
  const pauses=p.companionBasics===false?[]:Object.entries(p.companionPauses??{}).filter(([,ranges])=>ranges.length).sort(([a],[b])=>a.localeCompare(b));
  return JSON.stringify([p.target,p.defense,p.duration,p.initialSp,p.flight,p.charged,p.companionBasics!==false,pauses]);
}
function logs(){
  const mode=$('log-filter').value,invalid=new Set(result.rows.filter(r=>!r.valid).map(r=>r.id));
  const events=result.log.filter(e=>mode==='all'||mode==='damage'&&e.damage!=null||mode==='resource'&&!e.damage&&!invalid.has(e.id)||mode==='fail'&&invalid.has(e.id));
  $('log').innerHTML=events.map(e=>`<div class="log-row"><span class="time">${printTime(e.time)}s</span><span>${esc(opName(e.actor))}</span><span class="${invalid.has(e.id)?'failed':''}">${esc(e.label)}</span><span class="numeric">${e.damage?nfmt(e.damage):''}</span></div>`).join('')||'<p class="empty">이 조건에 해당하는 이벤트가 없습니다.</p>';
}
function refresh(){result=simulate(model,plan);party();ruler();inspector();summary();logs();renderChart();showCursor();}
function commit(){pause();save();refresh();}
function pause(){playing=false;lastFrame=0;cancelAnimationFrame(frame);$('play').textContent='▶';$('play').setAttribute('aria-label','재생');}
function advance(ts){if(!playing)return;if(lastFrame)cursor=Math.min(plan.duration,cursor+(ts-lastFrame)/1000);lastFrame=ts;showCursor();if(cursor>=plan.duration){pause();return;}frame=requestAnimationFrame(advance);}
$('play').onclick=()=>{if(playing){pause();return;}if(cursor>=plan.duration)cursor=0;playing=true;$('play').textContent='Ⅱ';$('play').setAttribute('aria-label','일시 정지');frame=requestAnimationFrame(advance);};
$('rewind').onclick=()=>{pause();cursor=0;showCursor();};
$('zoom').onchange=()=>{zoom=$('zoom').value;ruler();showCursor();};
$('repeat').onclick=()=>{
  const end=Math.min(30,plan.duration);
  modal('구간 반복',formShell(num('시작 시각 (초)','from',0,0,299.99,.01)+num('종료 시각 (초, 미포함)','to',end,.01,300,.01)+num('추가 반복 횟수','count',1,1,10)+'<p class="hint">지정 구간의 입력을 바로 뒤에 복제합니다. SP, 연계 쿨, 적 부착과 개인 스택이 이어지며 필요한 만큼 전투 시간이 늘어납니다.</p>','반복 배치'),(f,form)=>{
    const from=+f.get('from'),to=+f.get('to'),count=+f.get('count'),width=to-from,until=to+count*width;
    const source=plan.actions.filter(v=>v.time>=from&&v.time<to);
    const error=width<=0?'종료 시각을 시작 시각보다 크게 입력하세요.':!source.length?'구간 안에 배치한 액션이 없습니다.':until>300?'반복 종료 시각은 최대 300초입니다.':'';
    if(error){const field=form.elements.to;field.setCustomValidity(error);field.reportValidity();form.oninput=()=>field.setCustomValidity('');return;}
    for(let i=1;i<=count;i++)for(const v of source)plan.actions.push({...v,id:freshId(),time:+(v.time+i*width).toFixed(2)});
    plan.duration=Math.max(plan.duration,Math.ceil(until));close();commit();toast(source.length*count+'개 액션을 반복 배치했습니다.');
  });
};
$('add').onclick=()=>actionDialog();$('scenario').onclick=scenarioDialog;$('method').onclick=method;$('log-filter').onchange=logs;
$('baseline').onclick=()=>{saved.baseline={engineVersion,title:plan.members.map(b=>opName(b.id)).join(' · '),duration:plan.duration,dps:result.dps,total:result.total,conditions:conditions(),plan:deep(plan)};save();summary();toast('비교 기준안을 저장했습니다.');};
document.querySelectorAll('[data-preset]').forEach(b=>b.onclick=()=>{if(b.dataset.preset===plan.preset)return;pause();plan=fetchPlan(b.dataset.preset);selected=null;cursor=0;commit();});
$('reset').onclick=()=>modal('현재 예제 초기화',formShell('<p class="hint">현재 편성의 세팅과 타임라인을 기본 예제로 복원합니다. 저장한 비교 기준안은 유지됩니다.</p>','초기화'),()=>{plan=makePlan(model,plan.preset);selected=null;cursor=0;close();commit();});
$('legend').innerHTML=['chain','battle','combo','ultimate','finisher','dive','swap'].map(k=>`<span class="kind-${k}"><i></i>${tags[k]}</span>`).join('')+'<span><i class="marker-key">◆</i>부착·상태</span><span><i class="marker-key sp">◆</i>SP 회복</span><span>빗금 · 실행 실패</span>';
$('loading').hidden=true;$('workspace').hidden=false;refresh();
let resizeWidth=$('timeline-scroll').clientWidth;
$('zoom').value=zoom;
new ResizeObserver(()=>{const width=$('timeline-scroll').clientWidth;if(width!==resizeWidth){resizeWidth=width;ruler();showCursor();}}).observe($('timeline-scroll'));

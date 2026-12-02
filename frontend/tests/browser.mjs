import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {resolve,extname,sep,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root=fileURLToPath(new URL('../../',import.meta.url)), prefix='/EndfieldSim/';
const mime={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  const file=resolve(root,decodeURIComponent(path.slice(prefix.length))||'index.html');
  if(!path.startsWith(prefix)||!file.startsWith(resolve(root)+sep)){res.writeHead(404).end();return;}
  try{const data=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]??'text/plain'}).end(data);}catch{res.writeHead(404).end();}
});
const offline=process.env.OFFLINE_PREVIEW;
if(!offline)await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
const url=offline?pathToFileURL(resolve(offline)).href:'http://127.0.0.1:'+server.address().port+prefix;
const profile=await mkdtemp(join(tmpdir(),'endfield-ui-'));
const binary=process.env.CHROME_BIN??(process.platform==='win32'?'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe':'google-chrome');
const chrome=spawn(binary,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
const pending=new Map(),faults=[];let sequence=0,buffer=Buffer.alloc(0),session;
function failAll(error){for(const job of pending.values())job.reject(error);pending.clear();}
chrome.once('error',failAll);chrome.once('exit',()=>failAll(Error('Browser closed')));
chrome.stdio[4].on('data',chunk=>{
  buffer=Buffer.concat([buffer,chunk]);let at;
  while((at=buffer.indexOf(0))!==-1){
    const msg=JSON.parse(buffer.subarray(0,at).toString());buffer=buffer.subarray(at+1);
    if(msg.method==='Runtime.exceptionThrown')faults.push(msg.params.exceptionDetails.exception?.description??msg.params.exceptionDetails.text);
    if(msg.id){const job=pending.get(msg.id);if(!job)continue;pending.delete(msg.id);msg.error?job.reject(Error(msg.error.message)):job.resolve(msg.result);}
  }
});
function call(method,params={},on=session){
  const id=++sequence,timeout=setTimeout(()=>{const j=pending.get(id);pending.delete(id);j?.reject(Error('Timeout: '+method));},15000);
  return new Promise((resolve,reject)=>{
    pending.set(id,{resolve:v=>{clearTimeout(timeout);resolve(v);},reject:e=>{clearTimeout(timeout);reject(e);}});
    chrome.stdio[3].write(JSON.stringify({id,method,params,...(on?{sessionId:on}:{})})+'\0');
  });
}
async function js(expression){
  const out=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
  if(out.exceptionDetails)throw Error(out.exceptionDetails.exception?.description??out.exceptionDetails.text);
  return out.result.value;
}
async function waitFor(exp){
  for(let i=0;i<100;i++){if(await js(exp))return;await delay(100);}
  throw Error('Missing UI state: '+exp+' | '+await js('document.body.innerText.slice(0,700)')+' | '+faults.join(' | '));
}
const ready="document.querySelectorAll('.operator').length===4 && !document.querySelector('#workspace').hidden";
const click=q=>js('document.querySelector('+JSON.stringify(q)+').click()');
const read=q=>js('document.querySelector('+JSON.stringify(q)+').textContent');
async function screenshot(label){
  const output=process.env.PREVIEW_DIR;if(!output)return;
  await mkdir(output,{recursive:true});
  const {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(join(output,label+'.png'),Buffer.from(data,'base64'));
}
try{
  const target=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId;
  await call('Runtime.enable');await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1040,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url});await waitFor(ready);
  await waitFor("Array.from(document.querySelectorAll('.op-art')).every(x=>x.complete && x.naturalWidth===120)");
  assert.match(await read('#status'),/정상/);assert.ok(Number((await read('#dps')).replaceAll(',',''))>0);
  await screenshot('heat-desktop');
  await click('#scenario');
  const pauseInput='input[name=pause-chr_0033_camille]';
  await js("document.querySelector('#dialog details').open=true");
  const setPause=async value=>js(`(()=>{const field=document.querySelector(${JSON.stringify(pauseInput)});field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await setPause('8-5');await click('#dialog form button[type=submit]');
  assert.ok(await js("document.querySelector('#dialog').open && !document.querySelector('input[name=pause-chr_0033_camille]').validity.valid"));
  await setPause('3-5, 0-3');await click('#dialog form button[type=submit]');
  await call('Page.reload');await waitFor(ready);await click('#scenario');
  assert.equal(await js("document.querySelector('input[name=pause-chr_0033_camille]').value"),'0-5');
  await setPause('');await click('#dialog form button[type=submit]');
  await click('#baseline');assert.match(await read('#compare'),/\+0 DPS/);
  await click('.skill-block.kind-combo');await click('#plus');assert.match(await read('#inspector'),/피해/);
  const id=await js("document.querySelector('.skill-block.selected').dataset.id");
  const b=await js("(()=>{const r=document.querySelector('.skill-block.selected').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  const beforeDrag=await read('#edit');
  for(const [type,dx] of [['mousePressed',0],['mouseMoved',24],['mouseReleased',24]])await call('Input.dispatchMouseEvent',{type,x:b.x+dx,y:b.y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  assert.equal(await js("document.querySelector('.skill-block.selected').dataset.id"),id);assert.notEqual(await read('#edit'),beforeDrag);
  await click('#add');await js("document.querySelector('input[name=time]').value='59.4'");await click('#dialog form button[type=submit]');assert.match(await read('#edit'),/59.40/);
  await click('#remove');await click('[data-preset=cryo]');await waitFor("document.querySelector('.op-name').textContent==='이본'");await waitFor("Array.from(document.querySelectorAll('.op-art')).every(x=>x.complete && x.naturalWidth===120)");
  await click('[data-slot="0"]');
  await js("(()=>{const s=document.querySelector('select[name=weapon]');s.value='wpn_pistol_0010';s.dispatchEvent(new Event('change',{bubbles:true}));})()");
  const selectBuild=(name,value)=>js(`(()=>{const s=document.querySelector('#dialog form').elements.namedItem(${JSON.stringify(name)});s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await selectBuild('gear1','item_equip_t4_suit_fire_natr01_hand_02');
  await selectBuild('forge1-1','1');await selectBuild('forge1-3','3');
  await click('#dialog form button[type=submit]');const modified=await read('#dps');
  await call('Page.reload');await waitFor(ready);assert.equal(await read('#dps'),modified);assert.match(await read('#party'),/이본/);
  await click('[data-slot="0"]');
  assert.equal(await js("document.querySelector('[name=forge1-1]').value"),'1');
  assert.equal(await js("document.querySelector('[name=forge1-3]').value"),'3');
  await click('#close');
  await click('#scenario');await js("document.querySelector('input[name=duration]').value='20';document.querySelector('select[name=target]').value='eny_0051_rodin'");await click('#dialog form button[type=submit]');
  assert.match(await read('#live-state'),/불균형/);
  await click('#add');await js("const form=document.querySelector('#dialog form');form.elements.kind.value='finisher';form.elements.kind.dispatchEvent(new Event('change',{bubbles:true}))");
  // Probe the idle gap after Yvonne's opening chain and before her next chain.
  await js("document.querySelector('input[name=time]').value='3.88'");await click('#dialog form button[type=submit]');
  assert.match(await read('#inspector'),/처형 기회 없음/);await click('#remove');
  assert.match(await read('#status'),/종료 밖/);assert.match(await read('#compare'),/전투 조건 다름/);
  await click('.event-mark');assert.match(await read('#inspector'),/기대 피해/);
  const beforeRepeat=await js("document.querySelectorAll('.skill-block').length");await click('#repeat');
  await js("document.querySelector('input[name=from]').value='0';document.querySelector('input[name=to]').value='2'");await click('#dialog form button[type=submit]');
  assert.ok(await js("document.querySelectorAll('.skill-block').length")>beforeRepeat);
  await click('#rewind');await click('#play');await delay(180);await click('#play');assert.notEqual(await js("document.querySelector('#clock').value"),'0.0 / 20 s');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await delay(150);
  assert.ok(await js('document.documentElement.scrollWidth<=window.innerWidth+1'));
  await screenshot('cryo-mobile');await click('#scenario');assert.ok(await js("document.querySelector('dialog').getBoundingClientRect().width<=innerWidth"));
  await click('#close');
  const rossi='chr_0028_wulfa',perlica='chr_0004_pelica';
  for(const [slot,actor] of [[0,rossi],[2,perlica]]){
    await click('[data-slot="'+slot+'"]');await selectBuild('id',actor);
    await click('#dialog form button[type=submit]');
  }
  await click('#add');await selectBuild('actor',rossi);await selectBuild('kind','combo');
  await selectBuild('comboStage','3');await click('#dialog form button[type=submit]');
  assert.match(await read('#inspector'),/연계 2단 · 일반 입력/);
  await call('Page.reload');await waitFor(ready);
  assert.match(await read('#party'),/로시/);assert.match(await read('#party'),/펠리카/);
  await click('[aria-label*="로시 연계 2단"]');await click('#edit');
  assert.equal(await js("document.querySelector('[name=comboStage]').value"),'3');
  await selectBuild('comboStage','1');await click('#dialog form button[type=submit]');
  assert.match(await read('#inspector'),/연계 1단/);
  assert.deepEqual(faults,[]);console.log('Passed project-path bootstrap, 8 portraits, fixed-time drag, numeric edit, add/remove, loadout persistence, A/B, cutoff, playback and mobile layout.');
}finally{
  chrome.kill();if(server.listening){server.closeAllConnections();server.close();}await delay(150);
  if(resolve(profile).startsWith(resolve(tmpdir())+sep+'endfield-ui-'))await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{});
}

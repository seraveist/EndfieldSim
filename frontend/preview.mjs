/** Package the same static application as a file that can be opened offline. */
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadModel} from './model.mjs';
const root=new URL('../',import.meta.url), text=p=>readFile(new URL(p,root),'utf8');
export async function buildPreview(output){
  const tables={},portraits={};
  const model=await loadModel(async p=>(tables[p]=JSON.parse(await text('data/'+p+'.json'))));
  for(const id of Object.keys(model.pilots)){
    const b=await readFile(new URL('frontend/assets/portraits/'+id+'.png',root));
    portraits[id]='data:image/png;base64,'+b.toString('base64');
  }
  const moduleUrl=str=>'data:text/javascript;base64,'+Buffer.from(str).toString('base64');
  const modules={};
  for(const k of ['action-profiles','model','engine','app']){
    const src=(await text('frontend/'+k+'.mjs')).replaceAll("'./model.mjs'","'endfield-model'").replaceAll("'./engine.mjs'","'endfield-engine'");
    modules['endfield-'+k]=moduleUrl(src.replaceAll("'./action-profiles.mjs'","'endfield-action-profiles'"));
  }
  const mark='data:image/svg+xml;base64,'+Buffer.from(await text('frontend/assets/mark.svg')).toString('base64');
  const html=(await text('index.html'))
    .replace('<link rel="stylesheet" href="./frontend/style.css">',()=>'<style>'+css+'</style>')
    .replaceAll('./frontend/assets/mark.svg',mark)
    .replace('class="brand" href="./"','class="brand" href="#"')
    .replace('href="./DATA-NOTICE.md"','href="https://github.com/seraveist/EndfieldSim/blob/main/DATA-NOTICE.md"')
    .replace('href="./frontend/assets/portraits/README.md"','href="https://github.com/seraveist/EndfieldSim/blob/main/frontend/assets/portraits/README.md"')
    .replace('<script type="module" src="./frontend/app.mjs"></script>',()=>'<script type="application/json" id="sim-data">'+JSON.stringify({tables,portraits}).replaceAll('<','\\u003c')+'</script><script type="importmap">'+JSON.stringify({imports:modules})+'</script><script type="module">import "endfield-app";</script>');
  await mkdir(dirname(output),{recursive:true});await writeFile(output,html);return output;
}
const css=await text('frontend/style.css');
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(!process.argv[2])throw Error('Usage: node frontend/preview.mjs <output.html>');
  console.log(await buildPreview(resolve(process.argv[2])));
}

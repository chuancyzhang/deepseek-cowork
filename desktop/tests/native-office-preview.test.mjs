import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
const require=createRequire(import.meta.url),directory=path.dirname(fileURLToPath(import.meta.url));

test('native readers render real Office bytes, scroll, find, refresh, and return to cached tabs',{skip:!process.env.COWORK_PYTHON,timeout:120000},async()=>{
  const desktop=path.resolve(directory,'..'),root=path.resolve(desktop,'..'),scratch=path.join(root,'.tmp/office-native-preview/ui');
  await mkdir(scratch,{recursive:true});const data=await mkdtemp(path.join(scratch,'case-'));
  const generated=spawnSync(process.env.COWORK_PYTHON,['-X','utf8','-B','-c',`
import json,sys,os,shutil
from pathlib import Path
from docx import Document
from pptx import Presentation
from openpyxl import Workbook
from core.native_office_preview import prepare_native_preview
folder=Path(sys.argv[1]);os.environ['COWORK_APP_DATA_DIR']=str(folder/'appdata')
doc=Document();doc.add_heading('原生预览验证',0);doc.add_heading('查找与阅读',1)
for i in range(32):doc.add_paragraph('正文验证 第 '+str(i+1)+' 段：内容可选择、复制和查找。')
doc.save(folder/'guide.docx')
deck=Presentation()
for i in range(5):
    slide=deck.slides.add_slide(deck.slide_layouts[0 if i==0 else 1]);slide.shapes.title.text='演示文稿 第 '+str(i+1)+' 页';slide.placeholders[1].text='正文验证：滚轮翻页，保留原有内容。'
deck.save(folder/'slides.pptx')
book=Workbook();book.active.append(['项目','金额']);book.active.append(['预算',120]);book.save(folder/'budget.xlsx')
paths=[folder/'guide.docx',folder/'slides.pptx',folder/'budget.xlsx']
from pptx.util import Inches
long_deck=Presentation();long_deck.slide_width=Inches(8);long_deck.slide_height=Inches(4.5)
for i in range(80):
    slide=long_deck.slides.add_slide(long_deck.slide_layouts[5]);slide.shapes.title.text=f'连续阅读验证 第 {i+1} 页'
long_deck.save(folder/'long.pptx');paths.append(folder/'long.pptx')
if os.environ.get('COWORK_NATIVE_XLS_FILE'):
    legacy=folder/'历史台账.xls';shutil.copyfile(os.environ['COWORK_NATIVE_XLS_FILE'],legacy);paths.append(legacy)
for value in json.loads(os.environ.get('COWORK_NATIVE_TEST_FILES','[]')):
    source=Path(value);target=folder/source.name;shutil.copyfile(source,target);paths.append(target)
print(json.dumps([prepare_native_preview(p,'native-ui') for p in paths],ensure_ascii=False))
`,data],{cwd:root,encoding:'utf8',windowsHide:true,env:{...process.env,TEMP:data,TMP:data}});
  assert.equal(generated.status,0,generated.stderr);await writeFile(path.join(data,'inputs.json'),generated.stdout);
  const modulePath=name=>JSON.stringify(path.join(desktop,'src',name).replaceAll('\\','/'));
  await writeFile(path.join(data,'entry.tsx'),`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {NativePreviewCache} from ${modulePath('FilePreview.tsx')};
import MoreActions from ${modulePath('MoreActions.tsx')};
import ReviewWorkspace from ${modulePath('ReviewWorkspace.tsx')};
import {FileToolbarProvider,FileToolbarControls} from ${modulePath('FileToolbar.tsx')};
import {StoreContext} from ${modulePath('host/context.tsx')};import {HostStore} from ${modulePath('host/store.ts')};
import ${modulePath('styles.css')};import ${modulePath('workspace.css')};import ${modulePath('management.css')};
const store=new HostStore();window.events=[];window.calls=[];window.fileInputs=[];
window.addEventListener('message',e=>{if(e.data?.channel==='cowork-editor-v1')window.events.push(e.data);});
window.cowork={onEvents:()=>()=>{},call:async(method,params)=>{window.calls.push({method,params});if(method==='file.renderers')return {candidates:[]};if(method==='file.release_preview')return;if(method==='reviews.get')return {id:'review',kind:'office',status:'ready',format:window.reviewSlide?'pptx':'docx',title:'审阅文档',revision:1,content:{},file_path:window.fileInputs[window.reviewSlide?1:0].path};if(method==='reviews.open'){if(window.holdReviewOpen)await new Promise(resolve=>window.resolveReviewOpen=resolve);return window.fileInputs[window.reviewSlide?1:0];}throw Error('Unexpected RPC '+method);}};
function Fixture(){const [files,setFiles]=useState([]),[selected,setSelected]=useState(''),[review,setReview]=useState(false);window.loadFiles=value=>{window.fileInputs=value;setFiles(value);setSelected(value[0].path);};window.selectFile=index=>setSelected(files[index].path);window.replaceFile=file=>setFiles(rows=>rows.map(row=>row.path===file.path?file:row));window.showReview=()=>setReview(true);window.closeReview=()=>setReview(false);
if(review)return <StoreContext.Provider value={store}><ReviewWorkspace cid="native-ui" id="review" conversation={{}} change={()=>{}} confirm={async()=>1} register={()=>{}} saved={()=>{}} openReview={()=>{}} openFile={async()=>{}}/></StoreContext.Provider>;
return <StoreContext.Provider value={store}><main style={{height:'100vh',display:'flex',flexDirection:'column',background:'var(--bg)'}}><nav style={{display:'flex',background:'var(--soft)',padding:'10px 14px',gap:12,flexWrap:'wrap'}}>{files.map(file=><button key={file.path} onClick={()=>setSelected(file.path)} aria-current={selected===file.path} style={{padding:'8px 12px',background:selected===file.path?'var(--bg)':'transparent',borderRadius:6,maxWidth:260,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</button>)}</nav><FileToolbarProvider><NativePreviewCache files={files} selected={selected} cid="native-ui" register={()=>{}} toolbar={<><FileToolbarControls/><button className="secondary">打开应用编辑</button><MoreActions label="更多文件操作" editorMenu actions={[]} error={message=>{throw Error(message)}}/></>}/></FileToolbarProvider></main></StoreContext.Provider>;}
createRoot(document.getElementById('root')).render(<Fixture/>);`);
  await writeFile(path.join(data,'index.html'),'<meta charset="utf-8"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
  await build({configFile:false,root:data,base:'./',logLevel:'silent',resolve:{alias:{react:path.join(desktop,'node_modules/react'),'react-dom':path.join(desktop,'node_modules/react-dom')}},esbuild:{jsx:'automatic'},build:{outDir:path.join(data,'dist')}});
  const env={...process.env,COWORK_NATIVE_TEST_DATA:data,TEMP:data,TMP:data};delete env.ELECTRON_RUN_AS_NODE;
  for(const offscreen of ['0','1']){
    const child=spawn(require('electron'),[path.join(directory,'native-office-preview.fixture.cjs')],{env:{...env,COWORK_NATIVE_OFFSCREEN:offscreen},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);
    const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    assert.equal(code,0,output);assert.match(output,/NATIVE_OFFICE_PREVIEW_OK/);console.log(output.trim());
  }
  await build({root:desktop,logLevel:'silent'});
  const fullEnv={...env,COWORK_APP_DATA_DIR:path.join(data,'shell-data'),APPDATA:path.join(data,'roaming'),LOCALAPPDATA:path.join(data,'local'),COWORK_FIX_SCREENSHOTS:path.join(data,'shell-screens')};
  const full=spawn(require('electron'),[path.join(directory,'document-library.fixture.cjs')],{env:fullEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let fullOutput='';full.stdout.on('data',chunk=>fullOutput+=chunk);full.stderr.on('data',chunk=>fullOutput+=chunk);
  const fullCode=await new Promise((resolve,reject)=>{full.on('exit',resolve);full.on('error',reject);});
  assert.equal(fullCode,0,fullOutput);assert.match(fullOutput,/NATIVE_OFFICE_WORKSPACE_LIBRARY_OK/);
});

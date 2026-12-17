import {useEffect, useRef, useState} from 'react';
import {BookOpen, Boxes, File, FileBarChart, FileImage, FileSpreadsheet, FileText, Folder, LibraryBig, Presentation, Users} from 'lucide-react';
import {rpc} from '../managementApi';
import {libraryItemId} from './libraryCatalog';

export const fileTitle = (item: any) => String(item?.title || item?.name || item?.file_name || '未命名资料');
export function fileType(row: any) {
  const ext = String(row.file_name || fileTitle(row)).split('.').at(-1)?.toLowerCase();
  return String(row.file_type || (row.type === 'manual' ? 'md' : ext) || '').toLowerCase().replace(/^\./,'');
}
function media(row: any) {
  const ext = fileType(row);
  if (/^pptx?$/.test(ext)) return ['slides', Presentation] as const;
  if (/^(xls[xm]?|csv|tsv|sheet)$/.test(ext)) return ['sheet', FileSpreadsheet] as const;
  if (/^(jpg|jpeg|gif|webp|png|bmp|svg)$/.test(ext)) return ['image', FileImage] as const;
  if (ext === 'pdf') return ['pdf', FileBarChart] as const;
  if (/^(docx?|document)$/.test(ext)) return ['doc', FileText] as const;
  return ['note', File] as const;
}

export function LibraryMark({source}: {source:string}) {
  const Icon = source === 'local' ? Boxes : source === 'weknora' ? BookOpen : source === 'lexiang' ? LibraryBig : FileText;
  return <Icon size={17} className={'library-symbol mark-'+source} strokeWidth={2.15}/>;
}

export function FileMark({item}: {item:any}) {
  const [type, Icon] = media(item);
  return <Icon size={17} className={'library-symbol mark-'+type}/>;
}

type Cover = {image?:string;text?:string};
const cache = new Map<string,Cover>();
const inFlight = new Map<string,Promise<Cover>>();
const waiting: Array<()=>void> = [];
let running = 0;
function load(key:string, request:()=>Promise<Cover>){
  if (cache.has(key)) return Promise.resolve(cache.get(key)!);
  const previous = inFlight.get(key);
  if (previous) return previous;
  const result = new Promise<Cover>((resolve,reject)=>{
    const start = () => {
      running++;
      void request().then(value=>{
        if (cache.size >= 96) cache.delete(cache.keys().next().value!);
        cache.set(key,value);resolve(value);
      },reject).finally(()=>{inFlight.delete(key);running--;waiting.shift()?.();});
    };
    if (running < 3) start(); else waiting.push(start);
  });
  inFlight.set(key,result);
  return result;
}

async function local(item:any):Promise<Cover>{
  const params = {source:'local',item:libraryItemId(item),collection:item.collection_id};
  if (fileType(item) !== 'pdf') return rpc('library.cover',params);
  const [{pdfCover},file] = await Promise.all([import('../PdfReader'),rpc('library.read',params)]);
  try {
    return file.payload.preview_kind==='pdf'?{image:await pdfCover(file.payload.url)}:{};
  }finally{
    await rpc('file.release_preview',{url:file.payload.url});
  }
}

function Illustration({kind,seed}: {kind:string;seed:number}) {
  if (kind==='sheet') return <span className="cover-table">{[0,1,2,3,4].map(i=><i key={i} style={{marginLeft:12+i*13+'%',width:20+(seed+i*9)%17+'%'}}/>)}</span>;
  if (kind==='slides') return <svg viewBox="0 0 360 216" preserveAspectRatio="none">
    {Array.from({length:29},(_,i)=><path key={i} d={`M-5 ${145+i*3} C 108 ${96+i*6}, 176 ${324-i*4}, 268 ${141-i*2} S 370 ${54+i*6}, 404 ${68+i*4}`} fill="none" stroke="currentColor" strokeWidth=".8"/>)}
  </svg>;
  if (kind==='doc') return <svg viewBox="0 0 360 216" preserveAspectRatio="none">
    <circle cx="280" cy="120" r="35" fill="currentColor" opacity=".16"/>
    {Array.from({length:40},(_,i)=>{const h=12+(seed+i*23)%33+(i>19&&i<34?35:0);return <rect key={i} x={i*9} y={216-h} width={8} height={h} fill="currentColor" opacity={.21+i%5*.09}/>})}
    <path fill="currentColor" d="m214 216 14-131 16 131zm55 0 15-85 8 85z" opacity=".69"/>
  </svg>;
  if (kind==='pdf'&&seed%2===0) return <svg viewBox="0 0 360 216" preserveAspectRatio="none">
    {Array.from({length:14},(_,i)=><path key={i} stroke="currentColor" strokeWidth=".75" opacity=".4" fill="none"
      d={`M ${180+i*8} 242 l 38 -37 v -58 l ${82-i*3} -58 h 94`}/>)}
    {[0,1,2,3].map(i=><path key={i} d={`M176 ${155-i*14} l66 -31 66 31 -66 32 Z`} stroke="currentColor" strokeWidth={1.4}
      fill="var(--cover-paper)" opacity={.46+i*.17}/>)}
  </svg>;
  if (kind==='pdf'||kind==='image') return <svg viewBox="0 0 360 216" preserveAspectRatio="none">
    <circle cx="283" cy="100" r="25" fill="var(--lib-sun)"/>
    {[0,1,2,3].map(j=><path key={j} fill="currentColor" opacity={.17+j*.14} d={'M0 216 '+Array.from({length:73},(_,i)=>'L'+i*5+' '+(119+20*j+17*Math.sin(i*.1+j*3+seed)+4*Math.sin(i*.49+j)+Math.cos(i*3))).join(' ')+'V216Z'}/>)}
  </svg>;
  return null;
}

export function LibraryCover({item,source,folder=false,space=false,collection=false}:{
  item:any;source:string;folder?:boolean;space?:boolean;collection?:boolean;
}) {
  const name=fileTitle(item), ext=fileType(item), [kind]=media(item);
  const element=useRef<HTMLSpanElement>(null);
  const key = JSON.stringify([source,libraryItemId(item),item.collection_id,item.revision,item.updated_at]);
  const [loaded,setLoaded] = useState<{key:string; data:Cover}>();
  const cover=loaded?.key===key?loaded.data:undefined;
  useEffect(()=>{
    const node=element.current;
    if(!node||folder||source!=='local'||!item.revision||item.size>25*1024*1024||!['docx','pptx','xlsx','pdf','md','log','txt','markdown','png','jpg','jpeg','webp','gif','bmp','csv','tsv'].includes(ext))return;
    let alive=true;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      void load(key,()=>local(item)).then(data=>{if(alive)setLoaded({key,data})},error=>console.warn('library_cover_unavailable',ext,error.name));
    },{rootMargin:'100px'});
    observer.observe(node);
    return ()=>{alive=false;observer.disconnect()};
  },[key,source,ext,folder]);
  const seed=Array.from(name).reduce((n,c)=>(n*31+c.charCodeAt(0))%997,0);
  if (folder) {
    const Icon=space?Users:collection?BookOpen:Folder;
    return <span className={'library-folder-cover tint-'+seed%4}><Icon size={28} strokeWidth={1.6}/></span>;
  }
  const variant=kind==='doc'?1:kind==='pdf'?(seed%2?1:3):seed%4;
  const excerpt=String(cover?.text || item.summary || item.description || '').replace(/[#*_]/g,'').trim();
  return <span aria-hidden="true" ref={element} className={'library-cover art-'+kind+' tint-'+variant}>
    {cover?.image?<img src={cover.image} alt=""/>:<>
      <Illustration kind={kind} seed={seed}/>
      <span className="cover-title">{name.replace(/\.[a-zA-Z0-9]{1,8}$/,'')}</span>
      {kind==='note'&&<span className="cover-excerpt">{excerpt.slice(0,200)}</span>}
    </>}
  </span>;
}

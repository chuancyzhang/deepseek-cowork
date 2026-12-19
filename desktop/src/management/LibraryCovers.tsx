import {memo, useEffect, useRef, useState} from 'react';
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

function titleSeed(name:string){
  // Mix the whole name so language variants of the same document keep distinct covers.
  return Array.from(name).reduce((n,c)=>Math.imul(n^c.charCodeAt(0),16777619),2166136261)>>>16;
}

export function FolderMark({name}:{name:string}){
  return <span aria-hidden="true" className={'lib-folder-mark tint-'+titleSeed(name)%5}/>;
}

const Illustration = memo(function Illustration({variant}:{variant:number}) {
  const series=(length:number,draw:(i:number)=>string)=>Array.from({length},(_,i)=>draw(i)).join(' ');
  const sun=<circle cx="149" cy="41" r="17" fill="var(--book-sun)"/>;
  let art;
  switch(variant){
    case 0:
    case 8:
      art=<>{sun}<path fill="none" stroke="currentColor" strokeWidth=".9"
        d={series(32,i=>'M-4 '+(135-i*1.6)+' C68 '+(58+i*2.7)+' 115 '+(195-i*5)+' 220 '+(-32+i*4.9))}/></>;
      break;
    case 1:
      art=<><path fill="none" strokeWidth="7" stroke="currentColor" d={series(7,i=>'M'+(42+i*11)+' 172V'+(98+i*2)+'a68 68 0 0 1 68 -68h100')}/>
        <circle cx="52" cy="37" r="20" fill="var(--book-sun)"/></>;
      break;
    case 2:
      art=<><path fill="none" stroke="currentColor" strokeWidth="2" d="M23 118h37V82h60v49h57m-57-49V34h61M60 82V41H33"/>
        <circle cx="61" cy="82" r="13"/><path d="M26 34h14v14H26zM121 67l15 15-15 15-15-15ZM166 121h19v19h-19Z"/>
        <circle cx="121" cy="131" r="12" fill="var(--book-sun)"/></>;
      break;
    case 3:
    case 11:
      art=<>{Array.from({length:20},(_,i)=><ellipse key={i} cx="109" cy="88" rx="78" ry={variant===3?29:44}
        transform={'rotate('+i*9+' 109 88)'} stroke="currentColor" strokeWidth=".85" fill="none"/>)}
        <circle cx="109" cy="88" r="15" fill="var(--book-sun)"/></>;
      break;
    case 4:
      art=<><path fill="none" strokeWidth="1.2" stroke="currentColor" d={series(13,i=>'M'+(14*i-30)+' 170l98 -119 -12 -16 84 -58')}/>
        <path fill="var(--book-sun)" d="M78 95l47-48 47 48-47 49Z"/><path fill="var(--book-paper)" opacity=".5" d="M78 95h94l-47 49Z"/></>;
      break;
    case 5:
    case 10:
      art=<><circle cx="159" cy="65" r="47" fill="var(--book-sun)"/>
        {Array.from({length:13},(_,i)=><path key={i} d={'M'+(15+i*10)+' 174v-'+(36+i*7)+'l65 -45v144'} stroke="currentColor" strokeWidth="1.2" fill="var(--book-paper)"/>)}</>;
      break;
    case 6:
      art=<>{Array.from({length:20},(_,i)=><ellipse key={i} cx={115+i*1.5} cy={104+i*1.7} rx={102-i*2.3} ry={32+i*.53}
        transform={'rotate('+(i*2-44)+' 114 100)'} stroke="currentColor" fill="none"/>)}{sun}</>;
      break;
    case 9:
      art=<>{[0,90,180,270].map(deg=><path key={deg} transform={'translate(109 84)rotate('+deg+')'} stroke="currentColor" strokeWidth="1.7" fill="none"
        d={series(8,i=>'M'+(-30+i*8)+' -32v-11l8 -8v-18')}/>)}
        <rect x="76" y="51" width="66" height="66" stroke="currentColor" fill="var(--book-sun)" strokeWidth="7"/>
        <path d={series(8,i=>'M'+(88+i*6)+' 62v44')} stroke="var(--book-paper)" strokeWidth="3"/></>;
      break;
    default:
      art=<><circle cx="135" cy="52" r="32"/><path d="M0 92Q59 55 123 82T205 68V166H0Z" fill="var(--book-sun)"/>
        <path d="M0 84Q43 113 112 102T204 82V166H0Z" fill="var(--book-ink)"/>
        <path d={series(10,i=>'M0 '+(110+i*5)+'q66 '+(21-i)+' 129 -4t74 -3')} stroke="var(--book-paper)" strokeWidth=".7" fill="none"/></>;
  }
  return <svg viewBox="0 0 200 164" preserveAspectRatio="none" fill="currentColor">{art}</svg>;
});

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
    if(!node||folder||source!=='local'||!item.revision||item.size>25*1024*1024||!['docx','pptx','xlsx','pdf','png','jpg','jpeg','webp','gif','bmp'].includes(ext))return;
    let alive=true;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      void load(key,()=>local(item)).then(data=>{if(alive)setLoaded({key,data})},error=>console.warn('library_cover_unavailable',ext,error.name));
    },{rootMargin:'100px'});
    observer.observe(node);
    return ()=>{alive=false;observer.disconnect()};
  },[key,source,ext,folder]);
  const seed=titleSeed(name);
  if (folder) {
    const Icon=space?Users:collection?BookOpen:Folder;
    return <span className={'library-folder-cover tint-'+seed%5}>{space||collection?<Icon size={24} strokeWidth={1.6}/>:<FolderMark name={name}/>}</span>;
  }
  const label=name.replace(/\.[a-zA-Z][a-zA-Z0-9]{0,7}$/,'')||name;
  const variant=seed%12;
  const readme=label.match(/^README_([a-z-]+)$/i);
  return <span aria-hidden="true" ref={element} className={'library-cover art-'+kind+' book-'+variant}>
    {cover?.image?<img src={cover.image} alt=""/>:<>
      <Illustration variant={variant}/>
      <span className="cover-title" data-long={label.length>12||/[A-Z_]{10}/.test(label)||undefined}>
        {readme?<>README<strong>{readme[1]}</strong></>:label}
      </span>
    </>}
  </span>;
}

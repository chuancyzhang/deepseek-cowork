import builtinIcon from '../../images/logo.ico?url';
import {useSyncExternalStore} from 'react';

export type DisplayBrand = {name:string; light:string; dark:string; revision:number};
const builtin:DisplayBrand = {name:'DeepSeek Cowork',light:'',dark:'',revision:0};
let current = window.cowork?.initialBrand?.() ?? builtin;
document.title = current.name;
const listeners = new Set<()=>void>();
window.cowork?.onEvents(events=>{
  for(const event of events) if(event.event==='branding_applied'){
    current=event.data;
    document.title=current.name;
    listeners.forEach(listener=>listener());
  }
});
export const currentBrand = () => current;
function subscribe(listener:()=>void){listeners.add(listener);return ()=>{listeners.delete(listener);};}
export function useBrand(){return useSyncExternalStore(subscribe,currentBrand);}
export function BrandLabel(){
  const brand=useBrand();
  return <span className="brand-label" title={brand.name}>
    <img className="brand-light" src={brand.light || builtinIcon} alt=""/>
    <img className="brand-dark" src={brand.dark || builtinIcon} alt=""/>
    <strong>{brand.name}</strong>
  </span>;
}

import {Building2, Check, ChevronsUpDown, LogOut, Settings, UserRound} from 'lucide-react';
import {enterpriseIdentity} from './host/enterpriseIdentity';
import SidebarMenu, {type MenuAnchor} from './SidebarMenu';
import type {useEnterpriseAccount} from './host/EnterpriseAccount';

export type SidebarIdentity = Pick<ReturnType<typeof useEnterpriseAccount>, 'state'|'statusFailure'|'signedIn'|'busy'|'loggingOut'|'logout'> & {packageBrandName?:string};
type Props = {account:SidebarIdentity; route:string; onRoute:(route:string)=>void; anchor:MenuAnchor|null; setAnchor:(anchor:MenuAnchor|null)=>void};

export default function SidebarAccount({account,route,onRoute,anchor,setAnchor}:Props) {
  const {state,statusFailure,signedIn,busy,loggingOut,logout}=account;
  const identity=enterpriseIdentity(state,statusFailure,signedIn,account.packageBrandName);
  const {title,heading,subtitle,action,initial,switching,warning,authorized,showLogout,unconnected}=identity;
  const detail=loggingOut?'正在退出…':identity.detail;
  const avatar=<span aria-hidden="true" className={'account-avatar'+(warning?' warning':authorized?' authorized':'')}>
    {switching?<Building2 size={15}/>:initial?initial:<UserRound size={15}/>}
  </span>;
  const open=(next:string)=>{setAnchor(null);onRoute(next);};
  return <div className="sidebar-utilities">
    <button aria-label={['账号与设置',showLogout?title:'',detail].filter(Boolean).join('，')} title={[title,detail].filter(Boolean).join(' · ')}
      aria-haspopup="menu" aria-expanded={Boolean(anchor)} className={anchor || route==='enterprise' || route==='settings'?'selected':''}
      onClick={event=>{
        const trigger=event.currentTarget, rect=trigger.getBoundingClientRect();
        setAnchor(anchor?null:{x:rect.left,above:rect.top-6,below:rect.bottom+6,trigger});
      }}>{avatar}<span className="account-label"><span>{title}</span>{detail&&<small className={warning && !loggingOut?'account-warning':''}>{detail}</small>}</span><ChevronsUpDown size={14}/></button>
    {anchor && <SidebarMenu anchor={anchor} preferAbove matchTriggerWidth label="账号与设置" className="account-menu" onClose={()=>setAnchor(null)}
      first={<>
        <div className="account-summary">{avatar}<div className="account-label"><strong>{heading}</strong>{(loggingOut || subtitle)&&<small>{loggingOut?'正在退出…':subtitle}</small>}</div></div>
        <button role="menuitem" data-route="enterprise" aria-current={route==='enterprise'?'page':undefined} onClick={()=>open('enterprise')}><Building2 size={15}/><span>{action}</span>{route==='enterprise'?<Check size={14}/>:unconnected&&<small>未连接</small>}</button>
        <button role="menuitem" data-route="settings" aria-current={route==='settings'?'page':undefined} onClick={()=>open('settings')}><Settings size={15}/><span>设置</span>{route==='settings'?<Check size={14}/>:<small>Ctrl+,</small>}</button>
        {showLogout && <><div className="sidebar-menu-separator" role="separator"/><button className="account-logout" role="menuitem" disabled={busy} onClick={()=>{setAnchor(null);void logout(anchor.trigger);}}><LogOut size={15}/><span>退出登录</span></button></>}
      </>}/>}
  </div>;
}

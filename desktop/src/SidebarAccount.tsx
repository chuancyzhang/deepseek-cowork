import {useLayoutEffect, useRef, type CSSProperties} from 'react';
import {ArrowDown, ArrowUp, ArrowUpRight, Building2, ChevronRight, ChevronsUpDown, CircleAlert, LoaderCircle, LogOut, Palette, Settings, UserRound} from 'lucide-react';
import {enterpriseIdentity} from './host/enterpriseIdentity';
import {footerUpdate, type FooterUpdate, type UpdateState} from './host/updates';
import {UpdateMenuContent, updateLabels} from './management/Updates';
import {useAppearanceInventory} from './management/appearance';
import SidebarAppearance from './SidebarAppearance';
import SidebarMenu, {type MenuAnchor} from './SidebarMenu';
import type {useEnterpriseAccount} from './host/EnterpriseAccount';

export type SidebarIdentity = Pick<ReturnType<typeof useEnterpriseAccount>,
  'state'|'statusFailure'|'signedIn'|'busy'|'loggingOut'|'logout'|'activeAction'|'job'|'failure'|'act'|'reopenLogin'|'cancelLogin'> & {packageBrandName?:string};
export type FooterMenu = {kind:'account'|'update';anchor:MenuAnchor};
type Props = {account:SidebarIdentity;route:string;onRoute:(route:string)=>void;update:UpdateState|null;
  onAppearanceSettings?:()=>void;onError:(message:string)=>void;
  onUpdateDetails:()=>void;menu:FooterMenu|null;setMenu:(menu:FooterMenu|null)=>void};

function UpdateMark({kind,percent}:{kind:FooterUpdate;percent:number}) {
  if(kind==='ready')return <span className="update-mark ready"><ArrowUp size={17}/></span>;
  if(['failed','installFailed','cleanupFailed','recovery'].includes(kind))
    return <span className="update-mark warning"><CircleAlert size={18}/></span>;
  if(kind==='download'||kind==='validate')return <span className="update-mark transfer">
    <span className={'update-ring'+(percent<0?' spin':'')} style={{'--progress':(percent<0?25:percent)+'%'} as CSSProperties}/>
    <ArrowDown size={14}/></span>;
  return <span className="update-mark"><LoaderCircle className="spin" size={18}/></span>;
}

export default function SidebarAccount({account,route,onRoute,update,onUpdateDetails,onAppearanceSettings,onError,menu,setMenu}:Props) {
  // The creation sample does not receive the real workbench's appearance actions.
  const appearance = useAppearanceInventory(!!onAppearanceSettings && menu?.kind === 'account');
  const currentTheme = appearance.value?.themes.find(theme => theme.id === appearance.value?.active)?.name;
  const {state,statusFailure,signedIn,busy,loggingOut,logout,activeAction,job}=account;
  const identity=enterpriseIdentity(state,statusFailure,signedIn,account.packageBrandName);
  const login=activeAction==='login';
  const company=account.packageBrandName || state?.connection?.platform_name || '企业账号';
  const title=login?company:identity.title;
  const detail=loggingOut?'正在退出…':login?'登录中…':identity.detail;
  const warning=identity.warning && !loggingOut && !login;
  const avatar=<span aria-hidden="true" className={'account-avatar'+(warning?' warning':identity.authorized?' authorized':'')}>
    {login?<LoaderCircle className="spin" size={15}/>:identity.initial?identity.initial:state?.connection?<Building2 size={15}/>:<UserRound size={15}/>}
  </span>;
  const kind=footerUpdate(update);
  const updateLabel=kind==='ready' ? update?.version+' 已就绪' : kind && updateLabels[kind];
  const row=useRef<HTMLDivElement>(null), accountButton=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    if(menu?.kind==='update' && !kind){setMenu(null);accountButton.current?.focus({preventScroll:true});}
  },[kind,menu,setMenu]);
  function toggle(next:FooterMenu['kind'],trigger:HTMLButtonElement) {
    const group=row.current;
    if(!group)return;
    const rect=group.getBoundingClientRect();
    setMenu(menu?.kind===next?null:{kind:next,anchor:{trigger,triggerGroup:group,width:rect.width,x:rect.left,above:rect.top-6,below:rect.bottom+6}});
  }
  const open=(next:string)=>{setMenu(null);onRoute(next);};
  const direct=!!state?.connection && !state.connection_error && !identity.switching && !signedIn;
  const enterpriseItem=(label:string,summary=false)=><button role="menuitem" data-route="enterprise"
    className={summary?'account-summary':undefined} aria-current={route==='enterprise'?'page':undefined} onClick={()=>open('enterprise')}>
    <Building2 size={15}/><span>{label}</span>{summary&&<ChevronRight size={14}/>}</button>;
  return <div ref={row} className="sidebar-utilities">
    <button ref={accountButton} className={'identity-trigger'+(menu?.kind==='account'?' selected':'')} title={[title,detail].filter(Boolean).join(' · ')}
      aria-label={['账号与设置',title,detail].filter(Boolean).join('，')} aria-haspopup="menu" aria-expanded={menu?.kind==='account'}
      onClick={event=>toggle('account',event.currentTarget)}>{avatar}<span className="account-label"><span>{title}</span>
      {detail&&<small className={warning?'account-warning':''}>{detail}</small>}</span>{!kind&&<ChevronsUpDown size={14}/>}</button>
    {kind&&update&&<button className="update-trigger" title={'软件更新 · '+updateLabel} aria-label={'软件更新，'+updateLabel}
      aria-haspopup="menu" aria-expanded={menu?.kind==='update'} onClick={event=>toggle('update',event.currentTarget)}>
      <UpdateMark kind={kind} percent={update.percent}/></button>}
    {menu?.kind==='update'&&kind&&update&&<SidebarMenu anchor={menu.anchor} preferAbove matchTriggerWidth label="软件更新" className="footer-update-menu"
      onClose={()=>setMenu(null)} first={<UpdateMenuContent state={update} kind={kind} onDetails={()=>{setMenu(null);onUpdateDetails();}}/>}/>}
    {menu?.kind==='account'&&<SidebarMenu anchor={menu.anchor} preferAbove matchTriggerWidth label="账号与设置" className="account-menu" onClose={()=>setMenu(null)}
      first={<>
        {(direct&&!state?.member || login)?enterpriseItem(title,true):
          <div className="account-summary">{avatar}<div className="account-label"><strong>{identity.heading}</strong>{identity.subtitle&&<small>{identity.subtitle}</small>}</div></div>}
        {login?<>{job?.url&&<button role="menuitem" onClick={()=>void account.reopenLogin()}>重新打开登录页 <ArrowUpRight size={14}/></button>}
          {job?.id&&<button role="menuitem" onClick={()=>void account.cancelLogin()}>取消登录</button>}</>:
          direct?<button role="menuitem" disabled={busy} onClick={()=>{setMenu(null);menu.anchor.trigger?.focus({preventScroll:true});void account.act('enterprise.login');}}>{identity.action} <ArrowUpRight size={14}/></button>:enterpriseItem(identity.action)}
        {account.failure&&<p className="inline-error" role="alert">{account.failure}</p>}
      </>}
      branch={onAppearanceSettings && {
        label:'外观与阅读', className:'sidebar-appearance', width:302, minWidth:258,
        trigger:<><Palette size={15}/><span>外观与阅读</span><small title={currentTheme}>{currentTheme}</small></>,
        content:<SidebarAppearance inventory={appearance} onError={onError} onMore={()=>{setMenu(null);onAppearanceSettings();}}/>,
      }}
      last={<>
        <button role="menuitem" data-route="settings" aria-current={route==='settings'?'page':undefined} onClick={()=>open('settings')}><Settings size={15}/><span>设置</span><small>Ctrl+,</small></button>
        {identity.showLogout&&!login&&<><div className="sidebar-menu-separator" role="separator"/><button className="account-logout" role="menuitem" disabled={busy} onClick={()=>{setMenu(null);void logout(menu.anchor.trigger);}}><LogOut size={15}/><span>退出登录</span></button></>}
      </>}/>}
  </div>;
}

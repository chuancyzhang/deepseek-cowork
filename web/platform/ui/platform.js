"use strict";
const base = document.querySelector('meta[name="platform-base"]').content;
const content = document.getElementById("content"), notice = document.getElementById("notice");
let me = null, platform = null, dirty = false, routeGeneration = 0, releasePoll = null;
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const esc = escapeHTML;
const date = value => value ? new Date(value * 1000).toLocaleString("zh-CN", {hour12:false}) : "—";
const formData = form => Object.fromEntries(new FormData(form));
const operationId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
const csrf = () => decodeURIComponent(document.cookie.split("; ").find(x => x.startsWith("cowork_csrf="))?.split("=").slice(1).join("=") || "");
const authNames={database:"平台账号密码",oauth2:"OAuth2",oidc:"OIDC",ldap:"LDAP"};
const statusNames = {draft:"草稿",processing:"处理中",failed:"失败",ready:"可发布",published:"已发布",withdrawn:"已撤下",deleted:"已删除"};
function message(text, kind="") {notice.textContent=text; notice.className=kind;}
function parseApiResponse(text, status) {
  let data;
  const ok = status >= 200 && status < 300;
  try { data = JSON.parse(text); }
  catch {
    if (ok) throw new Error(`服务响应不是有效 JSON（HTTP ${status}），输入已保留，请核对操作结果后重试。`);
  }
  if (!ok) {
    const detail = data?.error?.message || new DOMParser().parseFromString(text, "text/html").body.textContent.replace(/\s+/g, " ").trim().slice(0, 300);
    const error = new Error(`请求失败（HTTP ${status}）${detail ? "：" + detail : "，输入已保留，请重试。"}`);
    error.status = status;
    error.code = data?.error?.code;
    throw error;
  }
  return data;
}
async function api(path, options={}) {
  const generation=routeGeneration;
  const headers = {"X-CSRF-Token":csrf(), ...options.headers};
  if (options.body && typeof options.body !== "string") {headers["Content-Type"]="application/json"; options.body=JSON.stringify(options.body);}
  let response;
  try {response=await fetch(base+"/api/v1"+path, {...options,headers,credentials:"same-origin"});}
  catch {throw new Error("无法连接中心服务，输入已保留，请检查网络后重试。");}
  const text=await response.text();
  if(generation!==routeGeneration)throw new DOMException("页面已切换","AbortError");
  return parseApiResponse(text, response.status);
}
async function action(work) {
  try { message(""); await work(); }
  catch (error) {
    if (error.name === "AbortError") return;
    if (me && error.code === "authentication_required") {
      me = null;
      dirty = false;
      document.getElementById("detail").close();
      content.replaceChildren();
      try { await render(); }
      catch (loginError) { message(loginError.message, "error"); return; }
    }
    message(error.message, "error");
  }
}
function button(label, callback, {primary=false,danger=false}={}) {const b=document.createElement("button"); b.type="button"; b.textContent=label; b.className=primary?"primary":danger?"danger":""; b.onclick=()=>action(callback); return b;}
function heading(title, subtitle="", back="") {
  const route=location.pathname.slice(base.length);
  const topLevel=!back && /^\/app(?:\/(overview|members|models|capabilities(?:\/(?:skill|mcp|expert))?|data-security|audit(?:\/events)?|releases|settings))?\/?$/.test(route);
  content.innerHTML=`<div class="page-title ${topLevel?"section-title":""}"><div>
    <h1>${esc(title)}</h1>${subtitle?`<p>${esc(subtitle)}</p>`:""}</div>
    ${back?`<a href="${base+back}" data-route>返回列表</a>`:""}</div>`;
}
function empty(text) {return `<div class="empty">${esc(text)}</div>`;}
function watchForm(form) {const changed=event=>{if(!event.target.name?.startsWith("test_"))dirty=true;};form.addEventListener("input",changed);form.addEventListener("change",changed);}
function adminSplit(list, summary){
  return '<div class="admin-split"><div class="admin-overview">' + list + '</div><aside class="admin-detail" aria-label="选中项详情">' + summary + '</aside></div>';
}
function adminColumns(...names){
  return '<div class="admin-columns">' + names.map(name => '<span>' + esc(name) + '</span>').join("") + '</div>';
}
function adminFields(pairs){
  return '<dl class="admin-fields">' + pairs.map(([name, value]) => '<dt>' + esc(name) + '</dt><dd>' + esc(value) + '</dd>').join("") + '</dl>';
}
function adminRow(path, selected, name, status, scope, tone=""){
  return '<a class="admin-row" data-route href="' + esc(base + path) + '"' + (selected ? ' aria-current="page"' : '') +
    '><span>' + esc(name) + '</span><span class="admin-status ' + tone + '">' + esc(status) + '</span><span>' + esc(scope) + '</span></a>';
}
function adminViewLink(path, label, primary=false){
  return '<a class="button' + (primary ? ' primary' : '') + '" data-route href="' + esc(base + path) + '">' + esc(label) + '</a>';
}
function detail(title,text) {document.getElementById("detail-title").textContent=title; const el=document.getElementById("detail-body"); el.replaceChildren(); const pre=document.createElement("pre"); pre.textContent=text; el.append(pre); document.getElementById("detail").showModal();}
document.getElementById("close-detail").onclick=()=>document.getElementById("detail").close();
window.addEventListener("beforeunload",event=>{if(dirty){event.preventDefault();event.returnValue="";}});
document.addEventListener("click",event=>{const link=event.target.closest("a[data-route]");if(link){event.preventDefault();navigate(link.getAttribute("href").slice(base.length));}});
window.addEventListener("popstate",()=>{if(dirty&&!confirm("有尚未保存的修改，确定离开？")){history.forward();return;}dirty=false;action(render);});
function navigate(path){if(dirty&&!confirm("有尚未保存的修改，确定离开？"))return;dirty=false;history.pushState({},"",base+path);action(render);}
const navIcons = {
  "overview": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg>',
  "members": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  "models": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  "capabilities": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>',
  "data-security": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 4v3"/></svg>',
  "audit": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  "releases": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  "team-spaces": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  "settings": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
};
function updateChrome(){
  const nav = document.getElementById("navigation"), identity = document.getElementById("identity");
  identity.replaceChildren();
  nav.hidden = !me;
  document.body.classList.toggle("signed-in", Boolean(me));
  if (!me) {
    nav.replaceChildren();
    return;
  }
  const name = me.member.name;
  const role = me.can_assign_admin ? "超级管理员" : "平台管理员";
  identity.innerHTML = `<span class="admin-avatar" aria-hidden="true">${esc(Array.from(name)[0])}</span>
    <span class="admin-person"><strong>${esc(name)}</strong><small>${role}</small></span>`;
  identity.append(button("退出", async () => {
    await api("/auth/logout", {method:"POST"});
    me = null;
    dirty = false;
    navigate("/app");
  }));
  const active = location.pathname.slice(base.length).split("/")[2] || "overview";
  const groups = [["工作台", [["overview","平台总览"]]], ["资源管理", [["members","成员与部门"],["models","企业模型"],["capabilities","企业能力"]]],
    ["安全与交付", [["data-security","数据安全"],["audit","合规审计"],["releases","客户端发布"],...(spaceEnabled()?[["team-spaces","团队空间"]]:[])]]];
  const link = ([key,label]) => {
    const current = active === key || (key === "settings" && active === "sources");
    return `<a data-route href="${base}/app/${key}" title="${label}" ${current?'class="active" aria-current="page"':""}>${navIcons[key]}<span>${label}</span></a>`;
  };
  nav.innerHTML = groups.map(([name,links]) => `<div class="nav-group"><small>${name}</small>${links.map(link).join("")}</div>`).join("") + link(["settings","认证与系统设置"]);
}
async function login(){
  const setup=await api("/setup");
  if(setup.required)return administratorForm(true);
  const data=await api("/auth/providers");
  if(setup.administrator_login && (location.pathname.endsWith("/administrator") || !data.items.length)) {
    return administratorForm(false, data.items.length > 0);
  }
  content.innerHTML = `<section class="login"><h1>登录管理后台</h1><form id="login-form" class="form">
    <label ${data.items.length < 2 ? "hidden" : ""}>认证方式<select name="provider_id">${data.items.map(source =>
      `<option value="${esc(source.id)}">${esc(source.name)}${source.verified?"":" · 待管理员验证"}</option>`).join("")}</select></label>
    <div id="ldap-fields" hidden><label>账号<input name="username" autocomplete="username"></label>
    <label>密码<input type="password" name="password" autocomplete="current-password"></label></div>
    <button class="primary" ${data.items.length?"":"disabled"}>通过企业账号登录</button>
    ${data.items.length?"":'<p class="muted">尚未配置企业认证来源。</p>'}</form>
    <div class="login-links">${setup.administrator_login?`<a href="${base}/app/administrator" data-route>超级管理员登录</a>`:""}
    <a href="${base}/downloads" data-route>下载客户端</a></div></section>`;
  const form=document.getElementById("login-form"),select=form.elements.provider_id;
  const toggle=()=>{document.getElementById("ldap-fields").hidden=data.items.find(x=>x.id===select.value)?.mode!=="ldap";}; select.onchange=toggle;toggle();
  form.onsubmit=event=>{event.preventDefault();action(async()=>{const values=formData(form),source=data.items.find(x=>x.id===values.provider_id);form.querySelector("button").disabled=true;try{if(source.mode==="ldap"){await api("/auth/ldap",{method:"POST",body:{...values,mode:"web"}});me=await api("/me");dirty=false;await render();}else{const result=await api("/auth/transactions",{method:"POST",body:{provider_id:values.provider_id,mode:"web"}});location.assign(result.login_url);}}finally{form.querySelector("button").disabled=false;}});};
}
function administratorForm(setup, hasCorporateLogin=false){
  content.innerHTML=`<section class="login"><h1>${setup?"创建超级管理员":"超级管理员登录"}</h1><form id="administrator-form" class="form"><label>管理员账号<input required name="username" autocomplete="username" maxlength="64" ${setup?'minlength="3" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,63}" placeholder="例如 admin"':""}></label><label>密码<input required type="password" name="password" autocomplete="${setup?"new-password":"current-password"}" maxlength="256" ${setup?'minlength="12" placeholder="至少 12 个字符"':""}></label>${setup?'<label>确认密码<input required type="password" name="confirmation" autocomplete="new-password" minlength="12" maxlength="256"></label>':""}<button class="primary">${setup?"创建管理员并配置认证":"登录管理后台"}</button>${hasCorporateLogin?`<a href="${base}/app" data-route>返回企业账号登录</a>`:""}</form></section>`;
  const form=document.getElementById("administrator-form");watchForm(form);
  form.onsubmit=event=>{event.preventDefault();action(async()=>{const values=formData(form);if(setup&&values.password!==values.confirmation)throw new Error("两次输入的密码不一致，请核对。");const submit=form.querySelector("button");submit.disabled=true;try{await api(setup?"/setup":"/auth/administrator",{method:"POST",body:values});dirty=false;me=await api("/me");navigate("/app/settings");}finally{submit.disabled=false;}});};
}
const superMember = member => member.is_super_admin || member.provider_id==="__platform_admin__";
const memberRole = member => superMember(member)?"超级管理员":member.role==="admin"?"平台管理员":"普通员工";
const memberAvatar = member => `<span class="admin-avatar" aria-hidden="true">${esc(Array.from(member.name||member.username||"员")[0])}</span>`;
const memberSearch = () => content.querySelector("#member-search")?.value ?? new URLSearchParams(location.hash.slice(1)).get("member") ?? "";
function memberPath(id="",panel="",query=memberSearch()){
  return "/app/members"+(id?"/"+encodeURIComponent(id)+(panel?"/"+panel:""):"")+(new URLSearchParams(location.search).has("department")?"?"+new URLSearchParams({department:new URLSearchParams(location.search).get("department")}):"")+(query?"#"+new URLSearchParams({member:query}):"");
}
const memberLink = (label,path,classes="button") => `<a class="${classes}" data-route href="${esc(base+path)}">${esc(label)}</a>`;
const memberLabel = (member,source) => member.username || member.email || source?.name || (superMember(member)?"平台内置账号":"企业认证账号");
function focusAdminDetail(pane){
  if(!pane)return;
  pane.tabIndex=-1;
  requestAnimationFrame(()=>{
    if(!pane.isConnected)return;
    pane.focus({preventScroll:true});
    if(matchMedia("(max-width: 780px)").matches)pane.scrollIntoView({block:"start"});
  });
}

function departmentPath(units,id) {
  const path=[];
  for(let unit=units.find(d=>d.id===id);unit;unit=units.find(d=>d.id===unit.parent_id)) path.unshift(unit.name);
  return path.join(" / ");
}
function departmentOptions(units,selected="") {
  return units.map(d=>[d.id,departmentPath(units,d.id)]).sort((a,b)=>a[1].localeCompare(b[1],"zh-CN"))
    .map(([id,name])=>`<option value="${esc(id)}" ${selected===id?"selected":""}>${esc(name)}</option>`).join("");
}
function departmentChecks(units, selected) {
  return `<fieldset><legend>按部门分配</legend><p class="help">包含下级部门。成员调动后，授权随归属更新。</p><div class="check-list">${units.map(d=>`<label><input type="checkbox" name="department_ids" value="${esc(d.id)}" ${selected.includes(d.id)?"checked":""}>${esc(departmentPath(units,d.id))}</label>`).join("")||"尚未创建部门。"}</div></fieldset>`;
}
async function createDepartment() {
  const {items}=await api("/admin/departments");
  heading("创建部门","","/app/members");
  content.insertAdjacentHTML("beforeend",`<form class="form"><label>部门名称<input name="name" maxlength="80" required autofocus></label><label>上级部门<select name="parent_id"><option value="">无（一级部门）</option>${departmentOptions(items)}</select></label><div><button class="primary">创建部门</button></div></form>`);
  const form=content.querySelector("form");watchForm(form);
  form.onsubmit=e=>{e.preventDefault();action(async()=>{
    const submit=form.querySelector("button");submit.disabled=true;
    try {await api("/admin/departments",{method:"POST",body:formData(form)});dirty=false;navigate("/app/members");message("部门已创建。","success");}
    finally{submit.disabled=false;}
  });};
}
async function members(id="",panel=""){
  const [catalog,models,settings,{items:units}]=await Promise.all([api("/admin/members"),api("/admin/models"),api("/admin/settings"),api("/admin/departments")]);
  const unitId=new URLSearchParams(location.search).get("department")||"";
  const matchesUnit=member=>{
    if(!unitId)return true;
    if(unitId==="none")return !member.department_id;
    let id=member.department_id;
    while(id){if(id===unitId)return true;id=units.find(d=>d.id===id)?.parent_id;}
    return false;
  };
  const candidates=catalog.items.filter(matchesUnit);
  const creating=id==="new";
  const selected=creating?null:id?catalog.items.find(member=>member.id===id):candidates.find(member=>member.provider_id!=="__platform_admin__")||candidates[0];
  if(id&&!creating&&!selected)throw new Error("成员不存在，请返回列表。");
  const sources=new Map(settings.sources.map(source=>[source.id,source]));
  const dbSources=settings.sources.filter(source=>source.mode==="database");
  const source=sources.get(selected?.provider_id);
  const query=new URLSearchParams(location.hash.slice(1)).get("member")||"";
  heading("成员与部门");
  content.querySelector(".page-title").append(button("创建部门",()=>navigate("/app/members/departments/new")));
  content.querySelector(".page-title").append(button("添加员工",()=>navigate(memberPath("new")),{primary:true}));
  content.insertAdjacentHTML("beforeend",`<div class="admin-split"><div class="admin-overview">
    <div class="member-filters"><input aria-label="查找成员" id="member-search" type="search" placeholder="查找姓名、账号或邮箱" value="${esc(query)}"><select id="department-filter" aria-label="筛选部门"><option value="">全部部门</option><option value="none">未分部门</option>${departmentOptions(units)}</select></div>
    <div id="member-groups" class="admin-list" data-columns="two"></div>
  </div><aside class="admin-detail" aria-label="成员详情" id="member-detail"></aside></div>`);
  const list=document.getElementById("member-groups"),search=document.getElementById("member-search"),pane=document.getElementById("member-detail");
  const show=()=>{
    const query=search.value.trim().toLocaleLowerCase();
    const filtered=candidates.filter(member=>[member.name,member.username,member.email].some(value=>String(value||"").toLocaleLowerCase().includes(query)));
    const group=(title,items)=>`<section class="admin-group"><h2 class="admin-group-title">${esc(title)}</h2>${items.map(member=>{
      const label=memberLabel(member,sources.get(member.provider_id));
      const meta=member.role==="admin"?memberRole(member)+(member.enabled?"":" · 已停用"):member.enabled?"启用":"停用";
      return `<a class="admin-row admin-person-row" data-route data-member="${esc(member.id)}" href="${esc(base+memberPath(member.id))}" ${selected?.id===member.id?'aria-current="true"':""}>
        <span class="admin-person">${memberAvatar(member)}<span><strong>${esc(member.name)}</strong><small>${esc(label)}</small></span></span>
        <span class="admin-status ${member.enabled?"ok":"warning"}">${meta}</span></a>`;
    }).join("")}</section>`;
    const groups=new Map();
    for(const member of filtered){
      const key=member.provider_id==="__platform_admin__"?"platform":member.department_id;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(member);
    }
    list.innerHTML=Array.from(groups,([key,items])=>group(key==="platform"?"平台内置账号":departmentPath(units,key)||"未分部门",items)).join("") ||
      empty(query?"没有匹配的成员。":"当前部门暂无成员，可在成员详情调整归属。");
  };
  const unitFilter=document.getElementById("department-filter");
  unitFilter.value=new URLSearchParams(location.search).get("department")||"";
  unitFilter.onchange=()=>{const filter=unitFilter.value?"?"+new URLSearchParams({department:unitFilter.value}):"";navigate("/app/members"+filter+(search.value?"#"+new URLSearchParams({member:search.value}):""));};
  search.oninput=show;show();
  if(creating){
    pane.innerHTML='<h2>添加员工</h2><div id="member-account-editor"></div>';
    if(!dbSources.length){pane.insertAdjacentHTML("beforeend",empty("请先设置平台账号密码认证来源，再创建员工账号。")+memberLink("打开认证设置","/app/settings"));focusAdminDetail(pane);return;}
    const target=pane.querySelector("#member-account-editor");
    const defaultSource=dbSources.find(source=>source.id===settings.login_provider)||dbSources.find(source=>source.enabled)||dbSources[0];
    mountDatabaseAccountForm(target,defaultSource.id,null,{sources:dbSources,cancel:memberPath(),saved:account=>navigate(memberPath(account.id,"",""))});
    focusAdminDetail(pane);
    return;
  }
  if(!selected){pane.innerHTML=empty("请选择一位成员查看详情。");return;}
  await renderMemberDetail(pane,selected,source,models.items,panel,units);
  if(id)focusAdminDetail(pane);
}

async function renderMemberDetail(pane,member,source,models,panel,units){
  const founder=superMember(member),admin=member.role==="admin",path=memberPath(member.id),roleAction=admin?"收回后台权限":"授予平台管理员";
  const webOnly=member.provider_id==="__platform_admin__";
  const title=`<div class="admin-detail-head"><span class="admin-person">${memberAvatar(member)}<span><h2>${esc(member.name)}</h2><small>${esc(memberLabel(member,source))} · ${memberRole(member)}</small></span></span></div>`;
  const access=(label,status)=>`<div class="admin-access"><span>${label}</span><span class="admin-status ${status==="可登录"?"ok":""}">${status}</span></div>`;
  const desktopStatus=!member.enabled?"账号已停用":source&&!source.enabled?"认证来源已停用":"可登录";
  const rights=`<section class="admin-detail-section"><h3>访问权限</h3>${webOnly?"":access("桌面客户端",desktopStatus)}${access("企业管理后台",!admin?"未授权":!member.enabled?"账号已停用":"可登录")}</section>`;
  pane.innerHTML=title+rights;
  if(webOnly)return;

  const write=async (values,noticeText)=>{
    await api("/admin/members/"+encodeURIComponent(member.id),{method:"PUT",body:{revision:member.revision,...values}});
    dirty=false;navigate(path);message(noticeText,"success");
  };
  if(panel==="models"){
    mountMemberModels(pane,member,models,path,write);
    return;
  }
  if(panel==="role"&&!founder&&me.can_assign_admin){
    const impact=admin?"收回后，该成员仍可在 桌面客户端使用已授权资源。":"授权后，该成员可以管理成员、模型、企业能力、审计和客户端发布。";
    pane.insertAdjacentHTML("beforeend",`<section class="admin-detail-section"><h3>${roleAction}</h3><p>${impact}</p><div class="actions-row" id="member-role-actions">${memberLink("取消",path)}</div></section>`);
    const confirmRole=button(admin?"确认收回":"确认授权",async()=>{
      confirmRole.disabled=true;
      try{await write({role:admin?"member":"admin"},admin?"已收回后台权限。":"已授予平台管理员权限。");}
      finally{confirmRole.disabled=false;}
    },{primary:true});
    pane.querySelector("#member-role-actions").prepend(confirmRole);
    return;
  }
  if(panel==="account"&&source?.mode==="database"&&(!admin||me.can_assign_admin)){
    const accounts=await api("/admin/auth-sources/"+encodeURIComponent(source.id)+"/accounts");
    const account=accounts.items.find(item=>item.id===member.id);
    if(!account)throw new Error("此成员没有独立的员工账号可管理。");
    pane.insertAdjacentHTML("beforeend",'<section class="admin-detail-section"><h3>账号与密码</h3><div id="member-account-editor"></div></section>');
    mountDatabaseAccountForm(pane.querySelector("#member-account-editor"),source.id,account,{cancel:path,saved:()=>navigate(path)});
    return;
  }
  if(panel==="status"&&!founder){
    const label=member.enabled?"停用账号":"启用账号";
    const impact=member.enabled?"停用后，此成员的当前登录会失效，已授权的模型和能力仍会保留。":"启用后，此成员可以重新登录并使用已获授权的资源。";
    pane.insertAdjacentHTML("beforeend",`<section class="admin-detail-section"><h3>${label}</h3><p>${impact}</p><div class="actions-row" id="member-status-actions">${memberLink("取消",path)}</div></section>`);
    const confirmStatus=button(label,async()=>{confirmStatus.disabled=true;try{await write({enabled:!member.enabled},member.enabled?"账号已停用。":"账号已启用。");}finally{confirmStatus.disabled=false;}},{primary:!member.enabled,danger:member.enabled});
    pane.querySelector("#member-status-actions").prepend(confirmStatus);
    return;
  }
  const modelName=id=>models.find(model=>model.id===id)?.name||id;
  const shared=member.enabled && member.provider_id!=="__platform_admin__" ? models.filter(m=>m.available_to_all) : [];
  const labels=new Map(shared.map(m=>[m.id,m.enterprise_default?"（企业默认）":"（全员）"]));
  const all=new Set([...member.model_ids,...member.inherited_model_ids,...labels.keys()]);
  const summary=[...all].map(id=>modelName(id)+(labels.get(id)||(member.inherited_model_ids.includes(id)?"（部门授权）":""))).join("、")||"尚未分配模型";
  pane.insertAdjacentHTML("beforeend",`<form class="member-filters admin-detail-section"><label>所属部门<select name="department_id"><option value="">未分部门</option>${departmentOptions(units,member.department_id)}</select></label><button>保存归属</button></form>`);
  const departmentForm=pane.querySelector("form");watchForm(departmentForm);
  departmentForm.onsubmit=e=>{e.preventDefault();action(()=>write(formData(departmentForm),"成员归属已保存。"));};
  pane.insertAdjacentHTML("beforeend",`<section class="admin-detail-section"><div class="admin-access"><span>${esc(summary)}</span>${memberLink("分配模型",memberPath(member.id,"models"))}</div>
    ${member.default_model_id?`<p class="muted">默认模型 ${esc(modelName(member.default_model_id))}</p>`:""}</section>
    <section class="admin-detail-section"><div class="actions-row">
      ${!founder&&me.can_assign_admin?memberLink(roleAction,memberPath(member.id,"role")):""}
      ${source?.mode==="database"&&(!admin||me.can_assign_admin)?memberLink("账号与密码",memberPath(member.id,"account")):founder?"":memberLink(member.enabled?"停用账号":"启用账号",memberPath(member.id,"status"))}
      ${!member.enabled&&platform?.team_spaces?.version===1?memberLink("管理其空间所有权","/app/members/"+encodeURIComponent(member.id)+"/spaces"):""}
    </div><p class="muted">最近登录 ${date(member.last_login_at)}</p></section>`);
}

function mountMemberModels(pane,member,models,path,write){
  const visible=models.filter(model=>model.enabled||member.model_ids.includes(model.id)||member.inherited_model_ids.includes(model.id));
  pane.insertAdjacentHTML("beforeend",`<section class="admin-detail-section"><h3>分配模型</h3><form class="form" id="member-form">
    ${visible.length?`<fieldset><legend>可用模型（个人授权）</legend><div class="check-list">${visible.map(model=>`<label><input type="checkbox" name="models" value="${esc(model.id)}" ${member.model_ids.includes(model.id)?"checked":""}>${esc(model.name)}${model.enabled?"":"（已停用）"}</label>`).join("")}</div></fieldset>`:empty("暂无可分配的企业模型。请先在模型页启用模型。")}
    <label>默认模型<select name="default_model_id"></select></label><div class="actions-row"><button class="primary" ${visible.length?"":"disabled"}>保存模型授权</button>${memberLink("取消",path)}</div></form></section>`);
  const form=pane.querySelector("#member-form"),defaultModel=form.elements.default_model_id;
  const syncDefault=(current=defaultModel.value)=>{
    const checked=new FormData(form).getAll("models"), allowed=visible.filter(model=>checked.includes(model.id)||member.inherited_model_ids.includes(model.id));
    defaultModel.innerHTML=allowed.map(model=>`<option value="${esc(model.id)}">${esc(model.name)}</option>`).join("")||'<option value="">未分配模型</option>';
    if(allowed.some(model=>model.id===current))defaultModel.value=current;
  };
  watchForm(form);
  form.querySelectorAll('[name="models"]').forEach(input=>input.onchange=()=>syncDefault());syncDefault(member.default_model_id);
  form.onsubmit=event=>{event.preventDefault();action(async()=>{
    const submit=form.querySelector("button.primary");submit.disabled=true;
    try{await write({model_ids:new FormData(form).getAll("models"),default_model_id:defaultModel.value},"模型授权已保存。");}
    finally{submit.disabled=false;}
  });};
}
const modelProviders = {openai:"OpenAI 兼容",moonshot:"Moonshot / Kimi",anthropic:"Anthropic"};
const modelSelection = id => "/app/models?selected=" + encodeURIComponent(id);

async function models(selectedId=new URLSearchParams(location.search).get("selected"), assigning=false){
  const [catalog, memberList, units] = await Promise.all([api("/admin/models"), api("/admin/members"),api("/admin/departments")]);
  heading("模型");
  content.querySelector(".page-title").insertAdjacentHTML("beforeend", '<div class="actions-row">' +
    adminViewLink("/app/models/authorization", "模型授权设置") + adminViewLink("/app/models/new", "添加模型", true) + '</div>');
  const selected = catalog.items.find(model => model.id === selectedId) || catalog.items[0];
  if (assigning && selected?.id !== selectedId) throw new Error("模型不存在，请返回列表。");
  if (!selected) {
    content.insertAdjacentHTML("beforeend", empty("还没有企业模型。"));
    return;
  }
  if (!assigning) employeeModelSettings(catalog.items);
  const employees = memberList.items.filter(member => member.provider_id !== "__platform_admin__");
  const modelCounts = new Map();
  for (const member of employees) {
    for (const id of new Set([...member.model_ids,...member.inherited_model_ids])) modelCounts.set(id, (modelCounts.get(id) || 0) + 1);
  }
  const scope = model => model.enterprise_default ? "全员 · 默认" : model.available_to_all ? "全员" :
    modelCounts.has(model.id) ? modelCounts.get(model.id) + " 人" : "—";
  const rows = '<div class="admin-list">' + adminColumns("名称", "状态", "使用范围") + catalog.items.map(model =>
    adminRow(modelSelection(model.id), model.id === selected.id, model.name,
      model.enabled ? "已启用" : model.tested ? "未启用" : "待测试", scope(model), model.enabled ? "ok" : "warn")
  ).join("") + '</div>';
  const path = "/app/models/" + encodeURIComponent(selected.id);
  const fields = adminFields([["接入方式", modelProviders[selected.provider] || selected.provider],
    ["调用方式", selected.delivery === "direct" ? "客户端直连" : "企业后台转发"], ["模型标识", selected.model_name], ["基础地址", selected.base_url], ["授权范围", scope(selected)]]);
  const detailHead = '<div class="admin-detail-head"><h2>' + esc(selected.name) + '</h2></div>';
  const summary = '<div class="admin-detail-section">' + fields + '</div><div class="admin-record-actions">' +
    adminViewLink(path + "/grants", "分配部门或成员") + adminViewLink(path, "配置模型") + '</div>';
  content.insertAdjacentHTML("beforeend", adminSplit(rows, detailHead + (assigning ? "" : summary)));
  if (assigning) modelGrants(selected.id, employees, units.items, selected.department_ids);
  if (selected.id === selectedId) focusAdminDetail(content.querySelector(".admin-detail"));
}

function employeeModelSettings(models) {
  const enabled = models.filter(model => model.enabled);
  const shared = enabled.filter(model => model.available_to_all);
  const current = shared.find(model => model.enterprise_default);
  const previous = {model_ids:shared.map(model => model.id).sort(), default_model_id:current?.id || ""};
  const summary = current ? `全员可用 ${shared.length} 个模型 · 默认 ${esc(current.name)}` : "尚未设置全员可用模型";
  content.insertAdjacentHTML("beforeend", `<div class="actions-row"><strong>${summary}</strong>
    <button type="button" id="edit-employee-models" aria-expanded="false" ${enabled.length ? "" : "disabled"}>配置全员模型</button></div>
    <form id="employee-models" class="form" hidden><fieldset><legend>全员可用模型</legend>
      ${enabled.map(m => `<div class="employee-model-row">
        <label><input type="checkbox" name="shared" value="${esc(m.id)}" ${m.available_to_all?"checked":""}>${esc(m.name)}</label>
        <label><input type="radio" name="default_model_id" aria-label="${esc(m.name)}设为默认" value="${esc(m.id)}"
          ${m.enterprise_default?"checked":""} ${m.available_to_all?"":"disabled"}>默认</label></div>`).join("")}
      <p class="help">勾选的模型对所有登录员工开放。请选择其中一个作为企业默认。</p>
      <div class="actions-row"><button class="primary" type="submit" disabled>保存</button><button type="reset">取消</button></div>
    </fieldset></form>`);
  const form = content.querySelector("#employee-models");
  const edit = content.querySelector("#edit-employee-models");
  const radios = Array.from(form.querySelectorAll('input[type="radio"]'));
  const save = form.querySelector('[type="submit"]');
  const selectedIds = () => new FormData(form).getAll("shared").sort();
  function sync() {
    const ids = selectedIds();
    for (const radio of radios) {
      radio.disabled = !ids.includes(radio.value);
      if (radio.disabled) radio.checked = false;
      else if (ids.length === 1) radio.checked = true;
    }
    const chosen = new FormData(form).get("default_model_id") || "";
    dirty = chosen !== previous.default_model_id || JSON.stringify(ids) !== JSON.stringify(previous.model_ids);
    save.disabled = !dirty || (ids.length > 0 && !chosen);
  }
  edit.onclick = () => {
    form.hidden = false;
    edit.hidden = true;
    edit.setAttribute("aria-expanded","true");
    sync();
    form.querySelector("input")?.focus();
  };
  form.onchange = sync;
  form.onreset = () => {
    form.hidden = true;
    edit.hidden = false;
    edit.setAttribute("aria-expanded","false");
    dirty = false;
    edit.focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const body = {model_ids:selectedIds(), default_model_id:new FormData(form).get("default_model_id") || "", previous};
    action(async () => {
      form.querySelector("fieldset").disabled = true;
      try {
        await api("/admin/models/default", {method:"PUT",body});
        dirty = false;
        await render();
        message("全员模型已保存。","success");
      } finally { form.querySelector("fieldset").disabled = false; }
    });
  };
}

function modelGrants(id, employees, units, previousUnits){
  const panel = content.querySelector(".admin-detail");
  const before = employees.filter(member => member.model_ids.includes(id)).map(member => member.id);
  const selected = new Set(before);
  const options = employees.filter(member => member.enabled || selected.has(member.id));
  const rows = options.map(member => `<label data-model-candidate="${esc([member.name, member.username, member.email].filter(Boolean).join(" "))}">
    <input type="checkbox" name="member_ids" value="${esc(member.id)}" ${selected.has(member.id)?"checked":""}>
    ${esc(member.name)}${member.enabled?"":"（已停用）"}</label>`).join("");
  panel.insertAdjacentHTML("beforeend", `<form class="form admin-detail-section" id="model-grants-form">
    ${departmentChecks(units,previousUnits)}<fieldset><legend>按个人分配</legend>
    ${options.length?'<label>查找员工<input type="search" id="model-grant-search"></label><div class="check-list">'+rows+'</div>':'<p class="muted">暂无可分配的员工。</p>'}</fieldset>
    <div class="actions-row"><button class="primary" type="submit" ${options.length||units.length?"":"disabled"}>保存授权</button>
    <a data-route href="${esc(base+modelSelection(id))}">取消</a></div></form>`);
  const form = panel.querySelector("form");
  const search = form.querySelector('#model-grant-search');
  const submit = form.querySelector('button[type="submit"]');
  if (search) search.oninput = () => {
    const query = search.value.trim().toLocaleLowerCase();
    form.querySelectorAll("[data-model-candidate]").forEach(row => {
      row.hidden = !row.dataset.modelCandidate.toLocaleLowerCase().includes(query);
    });
  };
  form.onchange = event => { if (["member_ids","department_ids"].includes(event.target.name)) dirty = true; };
  form.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const values=new FormData(form), memberIds=values.getAll("member_ids"), departmentIds=values.getAll("department_ids");
      form.querySelectorAll("fieldset").forEach(f=>f.disabled=true);submit.disabled=true;
      try {
        await api("/admin/models/" + encodeURIComponent(id) + "/grants", {method:"PUT",
          body:{member_ids:memberIds, previous_member_ids:before, department_ids:departmentIds,previous_department_ids:previousUnits}});
        dirty = false;
        history.replaceState({}, "", base + modelSelection(id));
        await render();
        message("模型授权已保存。", "success");
      } finally {
        form.querySelectorAll("fieldset").forEach(f=>f.disabled=false);submit.disabled=false;
      }
    });
  };
}
async function modelAuthorization() {
  const {authorization: policy} = await api("/admin/models");
  const minutes = policy.duration_seconds / 60;
  const presets = [30, 60, 240, 480, 1440];
  heading("模型授权设置", "", "/app/models");
  content.insertAdjacentHTML("beforeend", `<form class="form" id="model-authorization">
    <p>仅适用于客户端直连的企业模型。员工无需手动续期。</p>
    <div class="row">
      <label>授权有效期<select name="duration">
        ${presets.map(n=>`<option value="${n}" ${n===minutes?"selected":""}>${n===30?"30 分钟":n/60+" 小时"}</option>`).join("")}
        <option value="custom" ${presets.includes(minutes)?"":"selected"}>自定义</option>
      </select></label>
      <label>剩余多少时自动续期（%）<input type="number" name="renew" required min="10" max="90" value="${policy.renew_percent}"></label>
    </div>
    <label id="custom-duration">自定义有效期（5–1440 分钟）<input type="number" name="minutes" min="5" max="1440" value="${minutes}" required></label>
    <label>企业后台暂时不可达时<select name="offline">
      <option value="yes" ${policy.allow_offline?"selected":""}>在授权有效期内继续使用</option>
      <option value="no" ${policy.allow_offline?"":"selected"}>暂停调用，每次请求前确认授权</option>
    </select></label>
    <p class="help">下次签发或续期时生效，不能超过员工登录有效期。失联时，撤权可能要到下次同步或本次授权到期时生效。</p>
    <div class="actions-row"><button class="primary">保存设置</button></div>
  </form>`);
  const form = document.getElementById("model-authorization");
  const fields = form.elements;
  function showDuration() {
    const custom = fields.duration.value === "custom";
    fields.minutes.disabled = !custom;
    form.querySelector("#custom-duration").hidden = !custom;
  }
  showDuration();
  fields.duration.onchange = showDuration;
  watchForm(form);
  form.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const duration = fields.minutes.disabled ? fields.duration : fields.minutes;
      const body = {duration_seconds:Number(duration.value)*60, renew_percent:Number(fields.renew.value),
        allow_offline:fields.offline.value === "yes", revision:policy.revision};
      const controls = Array.from(fields).filter(field => !field.disabled);
      controls.forEach(field => field.disabled = true);
      try {
        const saved = await api("/admin/settings/model-authorization", {method:"PUT",body});
        policy.revision = saved.revision;
        dirty = false;
        message("模型授权设置已保存。", "success");
      } finally { controls.forEach(field => field.disabled = false); }
    });
  };
}

function editModel(model, successor){
  const changeNotice = model?.enterprise_default
    ? (successor ? `保存配置或停用后，企业默认将改为「${successor.name}」。` : "保存配置或停用后，企业默认将清空。")
    : model?.available_to_all ? "保存配置或停用将移出全员可用范围。" : "";
  heading(model?"配置模型":"添加模型","",model?modelSelection(model.id):"/app/models");
  content.insertAdjacentHTML("beforeend",`<form class="form" id="model-form"><div class="row"><label>显示名称<input required name="name" maxlength="128" value="${esc(model?.name)}"></label><label>模型标识<input required name="model_name" value="${esc(model?.model_name)}" placeholder="模型服务提供的模型 ID"></label></div><div class="row"><label>服务类型<select name="provider">${["openai","moonshot","anthropic"].map(v=>`<option value="${v}" ${model?.provider===v?"selected":""}>${{openai:"OpenAI 兼容",moonshot:"Moonshot / Kimi",anthropic:"Anthropic"}[v]}</option>`).join("")}</select></label><label>API 协议<select name="protocol">${["chat_completions","responses","anthropic"].map(v=>`<option value="${v}" ${model?.protocol===v?"selected":""}>${v}</option>`).join("")}</select></label></div><label>服务基础地址<input type="url" required name="base_url" placeholder="https://models.example.com/v1" value="${esc(model?.base_url)}"></label><label>调用方式<select name="delivery"><option value="gateway">企业后台转发</option><option value="direct" ${model?.delivery==="direct"?"selected":""}>客户端直连</option></select></label>
    <p id="delivery-help" class="help"></p><label>服务密钥<input type="password" name="api_key" autocomplete="new-password" ${model?"":"required"} placeholder="${model?"留空保留现有密钥":"输入模型服务的 API Key"}"></label><details><summary>能力与高级参数</summary><textarea name="options" class="code">${esc(JSON.stringify(model?.options||{supports_vision:false,stream_usage_enabled:true},null,2))}</textarea></details><p class="help">${esc(changeNotice)}配置变更后需重新测试，启用后才可供员工调用。</p><div class="actions-row"><button class="primary">保存配置</button><button type="button" id="test-model" ${model&&!dirty?"":"disabled"}>测试调用</button><button type="button" id="toggle-model" ${model?"":"disabled"}>${model?.enabled?"停用":"启用"}</button></div></form>`);
  const form=document.getElementById("model-form");watchForm(form);form.elements.provider.onchange=()=>{form.elements.protocol.value=form.elements.provider.value==="anthropic"?"anthropic":"chat_completions";dirty=true;};
  const explain = () => {
    form.querySelector("#delivery-help").textContent = form.elements.delivery.value === "direct"
      ? "员工设备会接收固定密钥并在本机加密保存。正式部署需使用 HTTPS，员工网络须能访问该模型服务。授权到期后客户端停止调用，供应商密钥仍有效。"
      : "密钥仅保存在企业中心，所有请求由企业后台转发。";
  };
  form.elements.delivery.onchange = explain;
  explain();
  const payload=enabled=>{const v=formData(form);return {...v,options:JSON.parse(v.options),revision:model?.revision,enabled};};
  form.onsubmit=e=>{e.preventDefault();action(async()=>{model=await api("/admin/models"+(model?"/"+model.id:""),{method:model?"PUT":"POST",body:payload(false)});dirty=false;history.replaceState({}, "", base + "/app/models/" + encodeURIComponent(model.id));editModel(model);message("配置已保存。"+model.scope_notice+"请测试实际调用。","success");});};
  document.getElementById("test-model").onclick=()=>action(async()=>{if(dirty)throw new Error("请先保存修改，再测试。");await api("/admin/models/"+model.id+"/test",{method:"POST"});model.tested=true;message("实际调用测试通过，可以启用并分配给成员。","success");});
  document.getElementById("toggle-model").onclick=()=>action(async()=>{if(dirty)throw new Error("请先保存修改。");model=await api("/admin/models/"+model.id,{method:"PUT",body:payload(!model.enabled)});dirty=false;editModel(model);message((model.enabled?"模型已启用。":"模型已停用。")+model.scope_notice,"success");});
}
async function securityPage() {
  const path = "/admin/data-security";
  let policy = await api(path);
  const categories = {id_card:"身份证号", phone:"手机号", bank_card:"银行卡号", email:"电子邮箱",
    landline:"固定电话", passport:"护照号", credit_code:"统一社会信用代码", ip:"IP 地址"};
  const features = {skill_check:"Skill 风险检查", mcp_check:"MCP 配置与工具描述检查", credential_warning:"疑似凭证提醒"};
  const check = (key,label,on) => `<label class="check"><input type="checkbox" name="${key}" ${on?"checked":""}>${label}</label>`;
  heading("数据安全");
  content.insertAdjacentHTML("beforeend", `<form id="security-policy" class="form">
    ${check("enabled","启用数据安全",policy.enabled)}
    <p class="help">保存后对全企业生效。旧版客户端需升级后才能继续使用受保护的企业功能。</p>
    <fieldset><legend>风险提醒</legend>${Object.entries(features).map(([k,v])=>check(k,v,policy[k])).join("")}</fieldset>
    <fieldset><legend>模型请求</legend>${check("tokenize","自动脱敏",policy.tokenize)}
      <p class="help">在员工电脑上替换请求文本中的敏感信息，企业审计记录也使用脱敏后的文本。</p>
      <div class="security-categories">${Object.entries(categories).map(([k,v])=>check(k,v,policy.categories?.[k])).join("")}</div>
    </fieldset>
    <fieldset><legend>自定义脱敏规则</legend><div id="security-rules"></div>
      <div><button type="button" id="add-rule">＋ 添加规则</button></div>
    </fieldset>
    <div class="security-actions"><button type="button" id="reset-policy">取消</button><button class="primary">保存</button></div>
  </form>`);
  const form = document.getElementById("security-policy");
  const rules = form.querySelector("#security-rules");
  function addRule(rule) {
    const row = document.createElement("div");
    row.className = "security-rule";
    row.dataset.id = rule.id || operationId();
    row.innerHTML = `<div class="row"><label>规则名称<input name="rule_name" required value="${esc(rule.name)}" placeholder="员工工号"></label>
      <label>匹配表达式<input name="pattern" required value="${esc(rule.pattern)}" placeholder="EMP-[0-9]{8}"></label></div>
      <div class="security-actions">${check("active","启用",rule.enabled)}
      <button type="button" class="remove-rule">移除</button></div>
      <details><summary>测试匹配</summary><label>测试文本<input name="test_text" placeholder="请输入示例数据"></label>
      <button type="button" class="preview-rule">测试</button><output aria-live="polite"></output></details>`;
    row.querySelector(".remove-rule").onclick = () => {row.remove(); dirty=true;};
    const output = row.querySelector("output");
    row.oninput = () => {output.textContent="";};
    row.querySelector(".preview-rule").onclick = () => action(async()=>{
      const pattern = row.querySelector("[name=pattern]"), text = row.querySelector("[name=test_text]");
      const body = {pattern:pattern.value, text:text.value};
      const result = await api(path+"/test",{method:"POST", body});
      if (pattern.value===body.pattern && text.value===body.text) output.textContent=result.preview;
    });
    rules.append(row);
    return row;
  }
  (policy.custom_rules || []).forEach(addRule);
  watchForm(form);
  form.querySelector("#add-rule").onclick=()=>{dirty=true;addRule({enabled:true}).querySelector("input").focus();};
  form.querySelector("#reset-policy").onclick=()=>action(async()=>{await securityPage();dirty=false;});
  form.onsubmit = event => {
    event.preventDefault();
    action(async()=>{
      const flags = keys => Object.fromEntries(keys.map(k=>[k,form.elements[k].checked]));
      const body = {revision:policy.revision, ...flags(["enabled","tokenize",...Object.keys(features)]),
        categories:flags(Object.keys(categories)), custom_rules:Array.from(rules.children,row=>({
          id:row.dataset.id, name:row.querySelector("[name=rule_name]").value,
          pattern:row.querySelector("[name=pattern]").value, enabled:row.querySelector("[name=active]").checked}))};
      const controls = Array.from(form.querySelectorAll("input,button"));
      controls.forEach(el=>el.disabled=true);
      try {
        policy=await api(path,{method:"PUT",body});
        dirty=false;
        message("数据安全设置已保存。","success");
      } finally {controls.forEach(el=>el.disabled=false);}
    });
  };
}

const auditSections = [["", "聊天请求"], ["/events", "平台操作"]];

function auditHeader(section) {
  if (section === "/settings") {
    heading("审计设置", "聊天请求保留 30 天，平台操作保留 90 天。", "/app/audit");
    return;
  }
  heading("审计");
  content.querySelector(".page-title").insertAdjacentHTML("beforeend", adminViewLink("/app/audit/settings", "审计设置"));
  const links = document.createElement("div");
  links.className = "space-tabs";
  links.innerHTML = auditSections.map(([path, label]) => `<a ${section===path?'aria-current="page"':""} href="${base}/app/audit${path}" data-route>${label}</a>`).join("");
  content.append(links);
}

async function auditSettingsPage() {
  const [policy, platformSettings] = await Promise.all([api("/admin/chat-audit/policy"), api("/admin/settings")]);
  auditHeader("/settings");
  const cleanup = platformSettings.cleanup;
  content.insertAdjacentHTML("beforeend", `<form id="audit-policy" class="form section"><label class="check"><input type="checkbox" name="personal_enabled" ${policy.personal_enabled?"checked":""}>记录使用自配模型的企业任务请求</label><p class="help">默认关闭。保存后对后续任务生效，普通个人任务仍不记录。</p><div><button class="primary">保存设置</button></div></form><p class="muted">最近自动清理 ${date(cleanup.last_success_at)}，删除 ${cleanup.chats_deleted} 条聊天请求。</p>${cleanup.error?`<p class="danger">${esc(cleanup.error)}</p>`:""}`);
  const form = document.getElementById("audit-policy");
  watchForm(form);
  form.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const save = form.querySelector("button");
      save.disabled = true;
      try {
        const result = await api("/admin/chat-audit/policy", {method:"PUT", body:{revision:policy.revision, personal_enabled:form.elements.personal_enabled.checked}});
        policy.revision = result.revision;
        dirty = false;
        message("审计设置已保存。", "success");
      } finally {
        save.disabled = false;
      }
    });
  };
}

function renderAuditBody(container, item) {
  if (item.omitted) {
    container.insertAdjacentHTML("beforeend", '<div class="admin-detail-section"><p class="muted">请求内容超过大小限制，仅保留请求信息。</p></div>');
    return;
  }
  container.insertAdjacentHTML("beforeend", `<div class="admin-detail-section audit-body">
    <div class="audit-body-actions">
      <button type="button" class="audit-body-toggle" aria-expanded="false" aria-controls="audit-json">展开请求正文</button>
      <button type="button" class="audit-body-copy">复制 JSON</button>
    </div>
    <p class="muted" role="status" hidden></p>
    <pre id="audit-json" tabindex="0" aria-label="请求正文 JSON" aria-live="off" hidden></pre>
  </div>`);
  const toggle = container.querySelector(".audit-body-toggle");
  const copy = container.querySelector(".audit-body-copy");
  const status = container.querySelector('[role="status"]');
  const pre = container.querySelector("#audit-json");
  let formatted;
  const json = () => formatted ??= JSON.stringify(item.parameters, null, 2);
  function expand(open) {
    if (open && !pre.hasChildNodes()) pre.textContent = json();
    pre.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "收起请求正文" : "展开请求正文";
  }
  toggle.onclick = () => {
    status.hidden = true;
    expand(pre.hidden);
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(json());
    } catch {
      if (!pre.isConnected) return;
      const wasHidden = pre.hidden;
      expand(true);
      pre.focus({preventScroll:true});
      const range = document.createRange();
      range.selectNodeContents(pre);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      // Intranet HTTP and browsers with restricted clipboard access can still copy a selection.
      let copied = false;
      try {
        copied = document.execCommand("copy");
      } catch {
        // Leave the full text selected for a keyboard copy.
      }
      if (!copied) {
        status.textContent = "已选中正文，请按 Ctrl+C（Mac 用 ⌘C）复制。";
        status.hidden = false;
        return;
      }
      selection.removeAllRanges();
      expand(!wasHidden);
      copy.focus({preventScroll:true});
    }
    status.textContent = "已复制完整 JSON。";
    status.hidden = false;
  };
}

async function chatAuditPage() {
  const route = location.pathname.slice((base + "/app/audit").length);
  if (route === "/settings") return auditSettingsPage();
  const events = route === "/events";
  const members = await api("/admin/members");
  auditHeader(events?"/events":"");
  content.insertAdjacentHTML("beforeend", `<form id="audit-filters" class="toolbar"><label>成员<select name="member_id"><option value="">所有成员</option>${members.items.map(member=>`<option value="${esc(member.id)}">${esc(member.name)}</option>`).join("")}</select></label><label>开始时间<input name="since" type="datetime-local"></label><label>结束时间<input name="until" type="datetime-local"></label><label>${events?"操作名称":"聊天标识或模型"}<input name="keyword" maxlength="${events?80:240}"></label><button class="primary">查询</button><button type="button" id="export-audit" disabled>导出 Excel</button></form>` +
    adminSplit('<div id="audit-items" aria-live="polite"></div><div id="audit-pager" class="pager"></div>',
      '<div id="audit-detail" aria-live="polite"><p class="muted">选择一条记录查看详情。</p></div>'));
  const form = document.getElementById("audit-filters"), list = document.getElementById("audit-items"), pager = document.getElementById("audit-pager");
  const summary = document.getElementById("audit-detail");
  const actionName = value => ({"model.grants_changed":"调整模型授权", "member.updated":"调整成员权限",
    "session_duration.saved":"修改登录有效期", "capability.published":"发布企业能力", "release.publish":"发布客户端",
    "release.test_link":"生成测试下载链接"})[value] || value;
  let offset = 0, revision = 0, selectedRevision = 0;
  const load = async () => {
    const pending = ++revision;
    ++selectedRevision;
    const filters = formData(form);
    const params = new URLSearchParams({member_id:filters.member_id, keyword:filters.keyword, offset:String(offset)});
    const download=form.querySelector("#export-audit");
    download.disabled=true;
    if(filters.since)params.set("since",String(new Date(filters.since).getTime()/1000));
    if(filters.until)params.set("until",String(new Date(filters.until).getTime()/1000+60));
    if(filters.since && filters.until && filters.since>filters.until) throw new Error("结束时间应晚于或等于开始时间。");
    const result = await api("/admin/chat-audit" + (events?"/events":"") + "?" + params);
    if (pending !== revision) return;
    const exportFilters=new URLSearchParams(params);exportFilters.delete("offset");exportFilters.set("kind",events?"events":"chats");
    download.disabled=false;
    download.onclick=()=>action(async()=>{
      download.disabled=true;
      try {
        const response=await fetch(base+"/api/v1/admin/chat-audit/export.xlsx?"+exportFilters);
        if(!response.ok)throw new Error("导出失败，请重新查询并重试。");
        const url=URL.createObjectURL(await response.blob()),link=document.createElement("a");
        link.href=url;link.download=(events?"平台操作":"聊天请求")+".xlsx";link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
      }finally{if(pending===revision)download.disabled=false;}
    });
    summary.innerHTML = '<p class="muted">选择一条记录查看详情。</p>';
    if (!result.items.length) list.innerHTML = empty("没有符合条件的记录。");
    else list.innerHTML = '<div class="admin-list">' + adminColumns(events ? "操作" : "聊天", "成员", "时间") +
      result.items.map((item,index) => `<button class="admin-row" type="button" data-audit-row="${index}"
        aria-pressed="false"><span>${esc(events?actionName(item.action):item.conversation_id)}</span>
        <span>${esc(item.member_name||"系统")}</span><span>${esc(date(events?item.created_at:item.captured_at))}</span></button>`).join("") + '</div>';
    list.querySelectorAll("[data-audit-row]").forEach(control => control.onclick = () => action(async () => {
      const requestRevision = ++selectedRevision;
      const row = result.items[Number(control.dataset.auditRow)];
      list.querySelectorAll("[data-audit-row]").forEach(button => button.setAttribute("aria-pressed", String(button === control)));
      if (events) {
        summary.innerHTML = '<h2>' + esc(actionName(row.action)) + '</h2>' +
          adminFields([["成员",row.member_name || "系统"],["时间",date(row.created_at)],["对象",row.target || "—"],["结果",row.outcome]]);
        focusAdminDetail(summary);
        return;
      }
      summary.innerHTML = '<p class="muted">正在读取请求…</p>';
      try {
        const item = await api("/admin/chat-audit/" + encodeURIComponent(row.id));
        if (requestRevision !== selectedRevision) return;
        summary.innerHTML = '<h2>最近一次请求</h2>' +
          adminFields([["成员",row.member_name],["模型", row.model_name + (row.model_source === "personal" ? " · 自配模型" : "")],
            ["时间",date(item.captured_at)]]);
        renderAuditBody(summary, item);
        focusAdminDetail(summary);
      } catch (error) {
        if (requestRevision !== selectedRevision || error.name === "AbortError") return;
        summary.innerHTML = '<p class="danger">' + esc(error.message) + '</p>';
        summary.append(button("重新读取", () => control.click()));
        if (error.code === "authentication_required") throw error;
      }
    }));
    const previous = button("上一页", async () => { offset = Math.max(0, offset - 50); await load(); });
    const next = button("下一页", async () => { offset += 50; await load(); });
    previous.disabled = offset === 0;
    next.disabled = offset + 50 >= result.total;
    const count = document.createElement("span");
    count.textContent = `共 ${result.total} 条`;
    pager.replaceChildren(previous, count, next);
  };
  form.oninput=()=>{++revision;form.querySelector("#export-audit").disabled=true;pager.replaceChildren();};
  form.onsubmit = event => { event.preventDefault(); offset = 0; action(load); };
  await load();
}

async function settingsPage(){
  const data = await api("/admin/settings");
  heading("设置");
  content.querySelector(".page-title").insertAdjacentHTML("beforeend", adminViewLink("/app/settings/branding", "品牌标识"));
  content.querySelector(".page-title").insertAdjacentHTML("beforeend", adminViewLink("/app/sources/new", "添加认证来源", true));
  const sources = data.sources.map(source => `<div class="source-row"><div class="summary"><strong>${esc(source.name)}</strong>
    <small>${esc(authNames[source.mode] || source.mode)} · ${source.enabled ? "已启用" : "草稿"}</small></div>
    <button type="button" data-source="${esc(source.id)}">配置</button>
    <button type="button" class="danger" data-delete-source="${esc(source.id)}" aria-label="删除 ${esc(source.name)}">删除</button></div>`).join("");
  const loginSources = '<section><h2>账号认证</h2><div id="sources">' +
    (sources || empty("尚未配置企业认证。")) + '</div></section>';
  const durations = [[28800, "8 小时"], [86400, "1 天"], [604800, "7 天"], [2592000, "30 天"]];
  let summary = '<h2>平台</h2>' + adminFields([["平台标识",data.platform_id],["访问地址",data.public_url]]) +
    `<form id="session-duration" class="form"><label>登录有效期<select name="session_seconds">
    ${durations.map(([seconds, label]) => `<option value="${seconds}">${esc(label)}</option>`).join("")}
    </select></label><small>从下次登录起生效。</small><button disabled>保存有效期</button></form>`;
  if (spaceEnabled()) summary += '<div class="admin-record-actions">' + adminViewLink("/app/team-spaces", "团队空间") + '</div>';
  content.insertAdjacentHTML("beforeend", adminSplit(loginSources, summary));
  content.querySelectorAll("[data-source]").forEach(b=>b.onclick=()=>navigate("/app/sources/"+b.dataset.source));
  content.querySelectorAll("[data-delete-source]").forEach(b=>b.onclick=()=>action(async()=>{const source=data.sources.find(s=>s.id===b.dataset.deleteSource);if(dirty)throw new Error("请先保存设置的修改，再删除认证来源。");if(!confirm(`确定删除认证来源“${source.name}”？删除后无法恢复此配置；已关联成员的来源不能删除。`))return;b.disabled=true;try{await api("/admin/auth-sources/"+encodeURIComponent(source.id),{method:"DELETE",body:{revision:source.revision}});await settingsPage();message("认证来源已删除。","success");}finally{b.disabled=false;}}));
  const entry=document.createElement("form");entry.className="toolbar";entry.innerHTML=`<label>客户端统一登录方式<select name="provider_id"><option value="">未指定（仅一个来源时自动使用）</option>${data.sources.map(source=>`<option value="${esc(source.id)}" ${source.id===data.login_provider?"selected":""} ${source.enabled&&source.verified?"":"disabled"}>${esc(source.name)}${source.enabled?"":"（未启用）"}</option>`).join("")}</select></label><button>保存登录入口</button>`;document.getElementById("sources").after(entry);
  const duration = document.getElementById("session-duration");
  const seconds = duration.elements.session_seconds;
  let deploymentOption;
  if (!durations.some(([value]) => value === data.session_seconds)) {
    deploymentOption = new Option(`当前部署配置（${data.session_seconds} 秒）`, data.session_seconds);
    seconds.add(deploymentOption, 0);
  }
  seconds.value = String(data.session_seconds);
  const provider = entry.elements.provider_id;
  const saveDuration = duration.querySelector("button");
  const saveEntry = entry.querySelector("button");
  const updateDirty = () => {
    const durationChanged = Number(seconds.value) !== data.session_seconds;
    const providerChanged = provider.value !== data.login_provider;
    saveDuration.disabled = seconds.disabled || !durationChanged;
    saveEntry.disabled = provider.disabled || !providerChanged;
    dirty = durationChanged || providerChanged;
  };
  duration.onchange = entry.onchange = updateDirty;
  updateDirty();
  duration.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const selected = Number(seconds.value);
      seconds.disabled = saveDuration.disabled = true;
      try {
        const saved = await api("/admin/settings/session-duration", {method:"PUT", body:{session_seconds:selected}});
        data.session_seconds = saved.session_seconds;
        deploymentOption?.remove();
        message("登录有效期已保存。", "success");
      } finally {
        seconds.disabled = false;
        if (duration.isConnected) updateDirty();
      }
    });
  };
  entry.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const selected = provider.value;
      provider.disabled = saveEntry.disabled = true;
      try {
        await api("/admin/login-entry", {method:"PUT", body:{provider_id:selected, revision:data.login_revision}});
        data.login_provider = selected;
        data.login_revision++;
        message("客户端登录入口已保存。","success");
      } finally {
        provider.disabled = false;
        if (entry.isConnected) updateDirty();
      }
    });
  };

}
async function editSource(source){
  const preset=await api("/admin/auth-preset");heading(source?"配置认证来源":"添加认证来源","平台账号密码可直接启用；外部认证需先测试登录。","/app/settings");
  content.insertAdjacentHTML("beforeend",`<form class="form" id="source-form"><div class="row"><label>名称<input required name="name" value="${esc(source?.name)}"></label><label>来源 ID<input required name="id" pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,127}" value="${esc(source?.id)}" ${source?"readonly":""}></label></div><label>认证方式<select name="mode">${["database","oauth2","oidc","ldap"].map(v=>`<option value="${v}" ${source?.mode===v||(!source&&v==="database")?"selected":""}>${authNames[v]}</option>`).join("")}</select></label><label>连接参数<textarea name="config" class="code">${esc(JSON.stringify(source?.config||{},null,2))}</textarea></label><p class="help" id="source-help">OAuth2 预设的端点和字段可替换。PKCE 不支持时需明确配置 disabled；不能在失败后自动降级。</p><label>应用密钥 / LDAP 查询密码<input type="password" name="secret" autocomplete="new-password" placeholder="${source?"留空保留现有凭据":"在中心加密保存"}"></label><div class="actions-row"><button class="primary">保存草稿</button><button type="button" id="test-source" ${source?"":"disabled"}>测试登录</button><button type="button" id="toggle-source" ${source?"":"disabled"}>${source?.enabled?"停用":"启用"}</button></div><div id="ldap-test-fields" ${source?.mode==="ldap"?"":"hidden"}><h3>测试目录账号</h3><label>账号<input name="test_username" autocomplete="off"></label><label>密码<input name="test_password" type="password" autocomplete="new-password"></label></div></form>`);
  const form=document.getElementById("source-form");watchForm(form);form.elements.mode.onchange=()=>{dirty=true;const mode=form.elements.mode.value;document.getElementById("ldap-test-fields").hidden=mode!=="ldap";if(!source)form.elements.config.value=JSON.stringify(mode==="database"?{}:mode==="oauth2"?preset.config:mode==="oidc"?{issuer:"https://identity.example.com",discovery_url:"https://identity.example.com/.well-known/openid-configuration",client_id:"",pkce:"S256"}:{host:"directory.example.com",tls:"ldaps",base_dn:"dc=example,dc=com",user_filter:"(uid={username})",identity_attribute:"entryUUID",bind_dn:""},null,2);};
  if(source?.mode==="database"){const link=document.createElement("a");link.className="button";link.dataset.route="";link.href=base+"/app/sources/"+source.id+"/accounts";link.textContent="管理员工账号";form.querySelector(".actions-row").before(link);}
  const originalModeChange=form.elements.mode.onchange;
  const basic=document.createElement("div");basic.className="form-fields";form.elements.config.closest("label").before(basic);
  const advanced=document.createElement("details"),summary=document.createElement("summary");summary.textContent="高级协议参数（JSON）";advanced.append(summary);
  const configLabel=form.elements.config.closest("label");configLabel.before(advanced);advanced.append(configLabel);
  const fields={database:[],oauth2:[["client_id","应用标识"],["authorize_url","授权地址"],["token_url","令牌地址"],["userinfo_url","用户资料地址"],["subject_token_path","令牌中的稳定用户字段"],["subject_userinfo_path","资料中的稳定用户字段"]],oidc:[["client_id","应用标识"],["issuer","身份来源 issuer"],["discovery_url","OIDC 发现地址"]],ldap:[["host","目录服务器"],["tls","连接方式（ldaps / starttls / plain 明文）"],["base_dn","搜索根目录"],["user_filter","用户过滤条件"],["identity_attribute","稳定身份属性"],["bind_dn","查询账号 DN（可选）"],["weknora_url","WeKnora 服务地址（可选）"]]};
  const drawBasic=()=>{const local=form.elements.mode.value==="database";advanced.hidden=local;document.getElementById("test-source").hidden=local;document.getElementById("toggle-source").hidden=local&&!source;form.querySelector("button.primary").textContent=local?(source?"保存配置":"保存并启用"):"保存草稿";form.elements.secret.closest("label").hidden=local;document.getElementById("source-help").textContent=local?"保存并启用后进入账号管理，创建员工账号即可登录。无需测试登录或配置外部认证服务。":"OAuth2 预设的端点和字段可替换。PKCE 不支持时需明确配置 disabled；失败时不会自动降级。";const values=JSON.parse(form.elements.config.value);basic.innerHTML=fields[form.elements.mode.value].map(([key,label])=>`<label>${esc(label)}<input data-config="${key}" value="${esc(values[key]||"")}"></label>`).join("");for(const [key] of fields[form.elements.mode.value])delete values[key];form.elements.config.value=JSON.stringify(values,null,2);};
  drawBasic();form.elements.mode.onchange=()=>{originalModeChange();form.elements.secret.value="";drawBasic();};form.elements.mode.disabled=!!source;
  const payload=enabled=>{const v=formData(form),mode=source?.mode||v.mode,config=JSON.parse(v.config);basic.querySelectorAll("[data-config]").forEach(input=>{if(input.value.trim())config[input.dataset.config]=input.value.trim();});return {id:v.id,name:v.name,mode,config,secrets:mode==="database"?{}:v.secret?{[mode==="ldap"?"bind_password":"client_secret"]:v.secret}:{},revision:source?.revision,enabled};};
  const reload=async text=>{const id=form.elements.id.value,data=await api("/admin/settings");source=data.sources.find(x=>x.id===id);dirty=false;history.replaceState({},"",base+"/app/sources/"+id);await editSource(source);message(text,"success");};
  form.onsubmit=e=>{e.preventDefault();action(async()=>{const local=form.elements.mode.value==="database",p=payload(local?(source?.enabled??true):false);await api("/admin/auth-sources/"+encodeURIComponent(p.id),{method:"PUT",body:p});await reload(local?"配置已保存，可进入账号管理创建员工账号。":"草稿已保存，请完成测试登录后启用。");});};
  document.getElementById("test-source").onclick=()=>action(async()=>{if(dirty)throw new Error("请先保存连接参数。");if(source.mode==="ldap"){await api("/auth/ldap",{method:"POST",body:{provider_id:source.id,username:form.elements.test_username.value,password:form.elements.test_password.value,test:true}});await reload("目录认证测试通过，可以启用。");}else{const result=await api("/auth/transactions",{method:"POST",body:{provider_id:source.id,mode:"web",test:true}});const opened=window.open(result.login_url,"_blank","noopener");message("请在浏览器完成测试登录，然后返回此页点击启用。若未打开，请允许此站点打开登录窗口。");}});
  document.getElementById("toggle-source").onclick=()=>action(async()=>{if(dirty)throw new Error("请先保存修改。");await api("/admin/auth-sources/"+source.id,{method:"PUT",body:payload(!source.enabled)});await reload(source.enabled?"认证来源已停用。":"认证来源已启用。");});
}
async function databaseAccountsPage(sourceId,accountId){
  const [data,settings]=await Promise.all([api("/admin/auth-sources/"+sourceId+"/accounts"),api("/admin/settings")]);
  const source=settings.sources.find(x=>x.id===sourceId),path="/app/sources/"+sourceId+"/accounts";
  if(!accountId){
    heading((source?.name||"平台账号密码")+" · 员工账号","管理员创建账号后即可分配模型；密码重设和停用会使旧登录失效。","/app/sources/"+sourceId);
    content.querySelector(".page-title").append(button("创建员工账号",()=>navigate(path+"/new"),{primary:true}));
    content.insertAdjacentHTML("beforeend",data.items.length?`<div class="table-wrap"><table><thead><tr><th>账号 / 姓名</th><th>状态</th><th>操作</th></tr></thead><tbody>${data.items.map(a=>`<tr><td>${esc(a.username)}<span class="secondary-line">${esc(a.name)}</span></td><td>${a.enabled?"启用":"停用"} · ${a.role==="admin"?"管理员":"成员"}</td><td><a data-route href="${base+path+"/"+a.id}">账号与密码</a> · <a data-route href="${base}/app/members/${a.id}">模型与权限</a></td></tr>`).join("")}</tbody></table></div>`:empty("还没有员工账号。创建账号后，员工即可通过已启用的来源登录。"));return;
  }
  const account=data.items.find(x=>x.id===accountId);
  if(accountId!=="new"&&!account)throw new Error("账号不存在，请返回列表。");
  heading(account?"管理员工账号":"创建员工账号","账号名称创建后保持不变；员工默认是普通成员，模型权限在成员页分配。",path);
  mountDatabaseAccountForm(content,sourceId,account,{cancel:path,saved:()=>navigate(path)});
}
function mountDatabaseAccountForm(target,sourceId,account,{sources=[],cancel,saved}){
  const otherAdmin=account?.role==="admin"&&!me.can_assign_admin;
  const sourceSelect=sources.length>1?`<label>认证来源<select name="source_id">${sources.map(source=>`<option value="${esc(source.id)}" ${source.id===sourceId?"selected":""}>${esc(source.name)}${source.enabled?"":"（已停用）"}</option>`).join("")}</select></label>`:"";
  target.insertAdjacentHTML("beforeend",`<form class="form" id="database-account-form">${sourceSelect}
    <label>成员姓名<input name="name" required maxlength="80" value="${esc(account?.name)}"></label>
    <label>账号<input name="username" required minlength="3" maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,63}" value="${esc(account?.username)}" ${account?"readonly":""}></label>
    <label>${account?"重设密码":"初始密码"}<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" ${account?"":"required"} placeholder="${account?"留空保留现有密码":"至少 12 个字符"}"></label>
    <label>确认密码<input name="confirmation" type="password" autocomplete="new-password" maxlength="256" ${account?"":"required"}></label>
    <label>账号状态<select name="enabled"><option value="true">启用</option><option value="false" ${account&&!account.enabled?"selected":""}>停用</option></select></label>
    <p class="help">${otherAdmin?"此账号是管理员，只能由超级管理员管理其密码和状态。":account?"重设密码或停用账号会使现有登录失效。":"请把账号和初始密码交给对应员工。"}</p>
    <div class="actions-row"><button class="primary" ${otherAdmin?"disabled":""}>${account?"保存账号":"创建账号"}</button>${memberLink("取消",cancel)}</div></form>`);
  const form=target.querySelector("#database-account-form");watchForm(form);
  form.onsubmit=event=>{event.preventDefault();action(async()=>{
    if(otherAdmin)return;
    const values=formData(form);
    if(values.password!==values.confirmation)throw new Error("两次输入的密码不一致，请核对。");
    const submit=form.querySelector("button.primary");submit.disabled=true;
    try{
      const result=await api("/admin/auth-sources/"+encodeURIComponent(values.source_id||sourceId)+"/accounts"+(account?"/"+encodeURIComponent(account.id):""),{
        method:account?"PUT":"POST",body:{username:values.username,name:values.name,password:values.password,enabled:values.enabled==="true",revision:account?.revision,member_revision:account?.member_revision}});
      dirty=false;saved(result);message(account?"账号已保存。":"员工账号已创建，可以为其分配模型。","success");
    }finally{submit.disabled=false;}
  });};
}
const releasePath = id => "/app/releases/" + encodeURIComponent(id);
const releaseState = item => item.recommended ? "当前推荐" : statusNames[item.state];

async function releases() {
  const params = new URLSearchParams(location.search);
  const deleted = params.get("deleted") === "true";
  const catalog = await api("/admin/client-releases" + (deleted ? "?deleted=true" : ""));
  const selected = catalog.items.find(item => item.id === params.get("selected")) || catalog.items[0];
  if (selected && !deleted) return renderReleaseDetail(selected, catalog);
  const pane = releaseLayout(catalog, selected, deleted);
  if (selected) {
    pane.insertAdjacentHTML("beforeend", releaseFields(selected));
    pane.append(releaseArchiveButton(selected, catalog, true));
  }
}

function releaseLayout(catalog, selected, deleted=false){
  heading(deleted ? "已删除的发布" : "客户端发布", "", deleted ? "/app/releases" : "");
  const title = content.querySelector(".page-title");
  if (!deleted) title.insertAdjacentHTML("beforeend", adminViewLink("/app/releases/new", "上传客户端包", true));
  const recommended = catalog.items.find(item => item.recommended);
  const overview = !deleted && recommended ?
    '<div class="admin-recommended"><small>当前推荐</small><strong class="admin-version">' + esc(recommended.app_version) + '</strong><p>Windows ' +
    esc(recommended.arch) + ' · ' + esc(date(recommended.published_at)) + '</p></div>' : "";
  const list = catalog.items.length ? '<div class="admin-list">' + adminColumns("版本", "状态", "时间") + catalog.items.map(item =>
    adminRow(deleted ? "/app/releases?deleted=true&selected=" + encodeURIComponent(item.id) : releasePath(item.id),
      item.id === selected?.id, item.app_version + " · " + item.id.slice(0,8), releaseState(item),
      item.published_at ? "发布 " + date(item.published_at) : "创建 " + date(item.created_at), item.state === "published" ? "ok" : item.state === "failed" ? "error" : "warn")
  ).join("") + '</div>' : empty(deleted ? "没有已删除的发布记录。" : "还没有客户端发布。");
  const controls = deleted ? "" : '<details id="release-options" class="section"><summary>其他操作</summary><div class="actions-row">' +
    adminViewLink("/downloads", "下载页") + adminViewLink("/app/releases?deleted=true", "显示已删除") + '</div></details>';
  if (selected) content.insertAdjacentHTML("beforeend", adminSplit(overview + list + controls, ""));
  else content.insertAdjacentHTML("beforeend", list + controls);
  const tools = content.querySelector("#release-options .actions-row");
  if (tools) tools.append(button("从 GitHub 导入最新版", async () => {
    const result = await api("/admin/client-releases/import-github", {method:"POST", body:{}});
    navigate(releasePath(result.id));
  }));
  return content.querySelector(".admin-detail");
}

function releaseFields(item) {
  const size = item.bytes ? (item.bytes / 1024 / 1024).toFixed(1) + " MiB" : "尚未生成";
  return '<div class="admin-detail-head"><h2>' + esc(item.app_version) + '</h2></div><div class="admin-detail-section">' +
    adminFields([["平台", "Windows " + item.arch], ["包大小", size], ["状态", releaseState(item)],
      ["创建时间", date(item.created_at)], ["记录标识", item.id.slice(0,8)]]) + '</div>';
}

function releaseArchiveButton(item, catalog, deleted=false) {
  return button(deleted ? "恢复" : "删除", async () => {
    if (!deleted && !confirm(`删除 ${item.app_version} 的发布记录？可以从已删除的发布中恢复。`)) return;
    await api("/admin/client-releases/" + encodeURIComponent(item.id) + "/" + (deleted ? "restore" : "delete"), {method:"POST",
      body:{operation_id:operationId(), catalog_revision:catalog.catalog_revision, revision:item.revision}});
    history.replaceState({}, "", base + "/app/releases" + (deleted ? "?deleted=true" : ""));
    await render();
    message(deleted ? "发布记录已恢复。" : "发布记录已删除。", "success");
  }, {danger:!deleted});
}
function newRelease(){heading("新建客户端发布","填写程序版本，下一步上传 Windows x64 工作台标准包和更新清单。","/app/releases");content.insertAdjacentHTML("beforeend",'<form class="form" id="release-form"><div class="row"><label>程序版本<input required name="app_version" pattern="[0-9]+\\.[0-9]+\\.[0-9]+" placeholder="例如 5.4.0"></label></div><label>更新说明<textarea name="notes" maxlength="20000"></textarea></label><button class="primary">创建发布记录</button></form>');const form=document.getElementById("release-form");watchForm(form);form.onsubmit=e=>{e.preventDefault();action(async()=>{const result=await api("/admin/client-releases",{method:"POST",body:formData(form)});dirty=false;navigate("/app/releases/"+result.id);});};}
async function releaseDetail(id, focus=false){
  const [r,catalog]=await Promise.all([api("/admin/client-releases/"+encodeURIComponent(id)),api("/admin/client-releases")]);
  renderReleaseDetail(r,catalog);
  if (focus) focusAdminDetail(content.querySelector(".admin-detail"));
}

function renderReleaseDetail(r,catalog) {
  const id = encodeURIComponent(r.id);
  const pane = releaseLayout(catalog, r);
  pane.insertAdjacentHTML("beforeend", releaseFields(r) + (r.notes ? '<p>' + esc(r.notes) + '</p>' : "") +
    (r.error ? '<div class="note danger">' + esc(r.error) + '</div>' : "") +
    '<div class="admin-record-actions" id="release-actions"></div>');
  if (r.sha256 || (r.connection && Object.keys(r.connection).length)) {
    pane.insertAdjacentHTML("beforeend", '<details class="section"><summary>文件与企业配置</summary><p class="code">' +
      esc(r.sha256) + '</p><pre>' + esc(JSON.stringify(r.connection, null, 2)) + '</pre></details>');
  }
  const actions=document.getElementById("release-actions");
  const mutate=async(action,extra={})=>{await api("/admin/client-releases/"+id+"/"+action,{method:"POST",body:{operation_id:operationId(),catalog_revision:catalog.catalog_revision,...extra}});await releaseDetail(id);message("发布目录已更新。","success");};
  if(["draft","failed"].includes(r.state)&&(r.state==="failed"||!["receive","import_pending"].includes(r.stage))){
    pane.insertAdjacentHTML("beforeend", '<form id="upload-form" class="form admin-detail-section"><label>标准客户端 ZIP（最大 ' + (catalog.max_archive_bytes / 1048576) + ' MiB）<input name="archive" type="file" accept=".zip" required></label><label>更新清单或打包检查报告<input name="report" type="file" accept=".json" required></label><progress id="upload-progress" value="0" max="100" hidden></progress><div class="actions-row"><button class="' +
      (r.source_sha256 ? "" : "primary") + '">上传文件</button><button type="button" id="cancel-upload" hidden>取消上传</button></div></form>');
    const form=document.getElementById("upload-form");watchForm(form);form.onsubmit=e=>{e.preventDefault();action(async()=>{const zip=form.elements.archive.files[0],report=form.elements.report.files[0];if(!zip||!report)throw new Error("请选择标准 ZIP 和更新清单或检查报告。");if(zip.size>catalog.max_archive_bytes)throw new Error("客户端 ZIP 超过上传上限（"+(catalog.max_archive_bytes/1048576)+" MiB）。");if(report.size>1024*1024)throw new Error("检查报告超过 1 MiB。");await api("/admin/client-releases/"+id+"/report",{method:"PUT",body:JSON.parse(await report.text())});const progress=document.getElementById("upload-progress"),cancel=document.getElementById("cancel-upload");progress.hidden=false;cancel.hidden=false;form.querySelector("button").disabled=true;try{await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open("PUT",base+"/api/v1/admin/client-releases/"+id+"/source");xhr.setRequestHeader("X-CSRF-Token",csrf());xhr.upload.onprogress=event=>{if(event.lengthComputable)progress.value=event.loaded/event.total*100;};xhr.onload=()=>{try{resolve(parseApiResponse(xhr.responseText,xhr.status));}catch(error){reject(error);}};xhr.onerror=()=>reject(new Error("上传连接中断，文件选择已保留，请重试。"));xhr.onabort=()=>reject(new Error("上传已取消，可重新上传。"));cancel.onclick=()=>xhr.abort();xhr.send(zip);});dirty=false;await releaseDetail(id);message("源文件已完整接收，可以开始校验与封装。","success");}finally{cancel.hidden=true;form.querySelector("button").disabled=false;}});};
    if(r.source_sha256)actions.append(button("校验并生成企业包",async()=>{await api("/admin/client-releases/"+id+"/prepare",{method:"POST"});await releaseDetail(id);},{primary:true}));
  }
  if(r.state==="processing"||(r.state!=="failed"&&["receive","import_pending"].includes(r.stage))){actions.append(button("取消处理",async()=>{await api("/admin/client-releases/"+id+"/cancel",{method:"POST"});await releaseDetail(id);}));const generation=routeGeneration;releasePoll=setTimeout(()=>{if(generation===routeGeneration)action(()=>releaseDetail(id));},1500);}
  if(["ready","published"].includes(r.state)){const link=document.createElement("a");link.className="button";link.href=base+"/api/v1/admin/client-releases/"+id+"/download";link.textContent="下载安装包";actions.append(link);const manifest=document.createElement("a");manifest.className="button";manifest.href=base+"/api/v1/admin/client-releases/"+id+"/manifest";manifest.textContent="下载校验清单";actions.append(manifest);}
  if(r.state==="ready"){
    actions.append(button("复制测试链接", async()=>{
      const result=await api("/admin/client-releases/"+id+"/test-link",{method:"POST"});
      pane.querySelector("#test-link")?.remove();
      const expiry="24 小时内有效，至 "+date(result.expires_at)+"。发布或删除后失效。";
      try {
        await navigator.clipboard.writeText(result.url);
        if(pane.isConnected)message("已复制测试链接，可粘贴到企业客户端「更新与关于」或浏览器。"+expiry,"success");
      } catch {
        if(!pane.isConnected)return;
        const field=document.createElement("input");
        field.id="test-link";field.readOnly=true;field.value=result.url;field.setAttribute("aria-label","测试下载链接");
        actions.after(field);field.focus();field.select();
        message("已选中测试链接，请按 Ctrl+C 复制。"+expiry);
      }
    }));
    actions.append(button("发布并设为推荐",()=>mutate("publish",{recommended:true}),{primary:true}));
  }
  if(r.state==="published"){
    if(!r.recommended)actions.append(button("设为推荐",()=>mutate("recommend"),{primary:true}));
    actions.append(button("撤下版本",async()=>{const alternatives=catalog.items.filter(x=>x.id!==id&&x.state==="published"&&x.arch===r.arch);const dialog=document.getElementById("detail");document.getElementById("detail-title").textContent="撤下客户端版本";document.getElementById("detail-body").innerHTML=`<form id="withdraw-form" class="form"><p>撤下后将拒绝此版本的新下载，已下载副本仍可使用。</p><label>撤下原因<textarea name="reason" required maxlength="1000"></textarea></label>${r.recommended?`<label>新的推荐版本<select name="replacement_id"><option value="">不推荐任何版本（下载页显示暂无版本）</option>${alternatives.map(x=>`<option value="${x.id}">${esc(x.app_version)} · ${esc(x.arch)}</option>`).join("")}</select></label>`:""}<button class="danger">确认撤下</button></form>`;dialog.showModal();document.getElementById("withdraw-form").onsubmit=event=>{event.preventDefault();const values=formData(event.target);action(async()=>{await mutate("withdraw",{reason:values.reason,replacement_id:values.replacement_id||""});dialog.close();});};},{danger:true}));
  }
  if (!["processing","published"].includes(r.state) && !["receive","import_pending"].includes(r.stage)) {
    actions.append(releaseArchiveButton(r,catalog));
  }
}
async function downloads(){
  const data=await api("/client-releases/recommended");const r=data.release;
  const notes = r?.notes?.trim();
  content.innerHTML=`<section class="download">
    <h1>${esc(platform.branding?.name || platform.platform_name)}</h1>
    ${r ? `<div class="form">
      <h2>Windows ${esc(r.arch)} · ${esc(r.app_version)}</h2>
      <dl><dt>发布时间</dt><dd>${date(r.published_at)}</dd><dt>文件大小</dt><dd>${(r.bytes/1024/1024).toFixed(1)} MiB</dd></dl>
      ${notes ? `<p>${esc(notes)}</p>` : ""}
      <a class="button primary" href="${base}/api/v1/client-releases/${r.id}/download">下载企业客户端</a>
      <p class="help">下载后完整解压，运行 deepseek-cowork.exe。</p>
    </div>` : empty("暂无可下载版本，请联系管理员发布企业客户端。")}
    <p class="section"><a href="${base}/app" data-route>返回企业平台</a></p>
  </section>`;
}
async function overview(){
  const [members,units,models,caps,releases,events,usage]=await Promise.all(["members","departments","models","capabilities","client-releases","chat-audit/events?limit=5","model-usage"].map(path=>api("/admin/"+path)));
  const employees=members.items.filter(m=>m.enabled&&m.provider_id!=="__platform_admin__");
  const recommended=releases.items.find(r=>r.recommended);
  heading("平台总览");
  const metrics=[["成员与部门",employees.length+" 人",units.items.length+" 个部门","members"],
    ["企业模型",models.items.filter(m=>m.enabled).length+" 个","已启用","models"],
    ["企业能力",caps.items.filter(c=>c.enabled).length+" 项","已发布并启用","capabilities"],
    ["推荐客户端",recommended?.app_version||"暂无","Windows x64","releases"]];
  const peak=Math.max(1,...usage.items.map(d=>d.requests));
  const chart=`<section class="usage"><h2>近七天后台转发的模型调用</h2><div class="bars">${usage.items.map(d=>`<div title="${esc(d.day)} · ${d.requests} 次"><strong>${d.requests}</strong><svg aria-hidden="true" viewBox="0 0 36 74"><rect x="1" y="${72-Math.max(2,Math.round(70*d.requests/peak))}" width="34" height="${Math.max(2,Math.round(70*d.requests/peak))}" rx="3"/></svg><small>${esc(d.day.slice(5))}</small></div>`).join("")}</div></section>`;
  const enabledModels=models.items.filter(model=>model.enabled);
  const coverage=`<section><h2>企业模型覆盖率</h2>${enabledModels.map(model=>{
    const count=model.available_to_all ? employees.length : employees.filter(m=>m.model_ids.includes(model.id)||m.inherited_model_ids.includes(model.id)).length;
    return `<div class="coverage"><a data-route href="${esc(base+modelSelection(model.id))}">${esc(model.name)}</a>
      <small>${count} / ${employees.length} 人</small><progress aria-label="${esc(model.name)}授权人数" max="${employees.length||1}" value="${count}"></progress></div>`;
  }).join("")||empty("暂无已启用的模型。")}</section>`;
  const tasks=[...models.items.filter(m=>!m.tested).map(m=>[m.name,"测试模型","/app/models/"+m.id]),
    ...caps.items.filter(c=>!c.version||c.draft_pending).map(c=>[c.name,"检查草稿",capabilityPath+c.kind+"/"+c.id]),
    ...releases.items.filter(r=>r.state==="ready").map(r=>[r.app_version,"发布客户端","/app/releases/"+r.id])];
  content.insertAdjacentHTML("beforeend",`<section class="metrics">${metrics.map(([label,value,sub,path])=>`<a data-route href="${base}/app/${path}"><small>${label}</small><strong>${esc(value)}</strong><small>${sub}</small></a>`).join("")}</section>
    <div class="overview-grid">${chart}${coverage}<section><h2>待处理</h2>${tasks.map(([name,label,path])=>`<div class="activity"><strong>${esc(name)}</strong>${adminViewLink(path,label)}</div>`).join("")||empty("当前没有待处理事项。")}</section>
    <section><h2>最近平台操作</h2>${events.items.map(e=>`<div class="activity"><span>${esc(e.member_name||"系统")}<small>${esc(e.action)}</small></span><small>${esc(date(e.created_at))}</small></div>`).join("")||empty("暂无操作记录。")}${adminViewLink("/app/audit/events","查看审计")}</section></div>`);
}
async function render(){
  routeGeneration++;clearTimeout(releasePoll);clearTimeout(spacePoll);message("");updateChrome();
  const route=location.pathname.slice(base.length);
  if(route==="/downloads")return downloads();
  if(!me)return login();
  if(route==="/app/administrator"){history.replaceState({},"",base+"/app/overview");updateChrome();return overview();}
  if(route.startsWith("/app/team-spaces") && spaceEnabled())return teamSpaceRoute(route);
  if(/^\/app\/members\/[^/]+\/spaces$/.test(route)){const id=route.split("/")[3],data=await api("/admin/members");const member=data.items.find(m=>m.id===id);if(!member)throw new Error("成员不存在。");return spaceOwnerRecovery(member);}
  if(route==="/app/settings/branding")return brandSettings();
  if(route==="/app/releases/new")return newRelease();
  if(route.startsWith("/app/releases/"))return releaseDetail(decodeURIComponent(route.split("/").pop()), true);
  if(route==="/app/capabilities"||route.startsWith("/app/capabilities/"))return capabilityRoute(route);
  if(route.startsWith("/app/models/")){
    const [, , , modelId, panel] = route.split("/");
    const id = decodeURIComponent(modelId);
    if (panel === "grants") return models(id, true);
    if (id === "new") return editModel(null);
    if (id === "authorization") return modelAuthorization();
    const data = await api("/admin/models");
    const item = data.items.find(model => model.id === id);
    if (!item) throw new Error("模型不存在，请返回列表。");
    return editModel(item, data.items.find(m=>m.available_to_all && m.id!==item.id));
  }
  if(/^\/app\/sources\/[^/]+\/accounts(?:\/[^/]+)?$/.test(route)){const parts=route.split("/");return databaseAccountsPage(parts[3],parts[5]);}
  if(route.startsWith("/app/sources/")){const id=route.split("/").pop(),data=await api("/admin/settings");const item=data.sources.find(m=>m.id===id);if(id!=="new"&&!item)throw new Error("认证来源不存在，请返回设置。");return editSource(item||null);}
  if(route==="/app/members/departments/new")return createDepartment();
  if(route.startsWith("/app/members/")){const parts=route.split("/");return members(decodeURIComponent(parts[3]),parts[4]);}
  const page=route.split("/")[2]||"overview";
  await ({overview,members,models,"data-security":securityPage,audit:chatAuditPage,settings:settingsPage,releases}[page]||members)();
}
(async()=>{
  try {
    platform = await api("/platform-info");
    try {
      const session = await api("/me");
      if (session.member.role === "admin") me = session;
    } catch(error) { if (error.status !== 401) throw error; }
    await render();
  } catch(error) {
    message(error.message,"error");
    content.innerHTML=empty("页面未完成加载。请检查连接后重试。");
    content.append(button("重试",()=>location.reload()));
  }
})();

import{d as F}from"./preview-chunk-DQL2JDUD.js";import{a as L}from"./preview-chunk-C2WOVUUG.js";import"./preview-chunk-QCVK2LNP.js";import{f as o,j as h,o as M,s as D,x as A}from"./preview-chunk-EU6DMMPX.js";import{g as U}from"./preview-chunk-BAKEQBET.js";import{a as N,b as x,c as q,d as O,e as B}from"./preview-chunk-RDBO73CE.js";import"./preview-chunk-D2MM23UD.js";import"./preview-chunk-JFTQD4AD.js";import"./preview-chunk-DQ5TQDKP.js";import{a as T,b as _}from"./preview-chunk-YOHYX3K3.js";import"./preview-chunk-EF6V57KT.js";function K(e,n,t){let{manifest:i}=n,r=e.querySelector("[data-office-add-in-status]");r||(r=e.ownerDocument.createElement("div"),r.dataset.officeAddInStatus="",r.setAttribute("role","status"),r.style.cssText="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)",e.append(r)),r.textContent="";let s=r;e.ownerDocument.defaultView?.requestAnimationFrame(()=>{s.textContent=t("{name} installed.").replace("{name}",i.name)});let c=e.querySelector("office-ui-ribbon, pptx-ui-ribbon-tabs"),p=`${O}${i.id}.`,a=[...c?.shadowRoot?.querySelectorAll('[role="tab"]')??[]].find(({dataset:f})=>f.tab?.startsWith(p));return a?(a.click(),a.focus(),!0):!1}var H=/^WA\d{1,16}$/i;function W(e){let n=e.trim();if(H.test(n))return n.toUpperCase();if(n.length>2048||!/^https:\/\//i.test(n)||/[\\\s]/.test(n))return;let t;try{t=new URL(n)}catch{return}if(t.username||t.password||t.port||n.split("/")[2]?.includes("@"))return;let i=t.pathname.split("/").filter(Boolean).at(-1)??"",r=(()=>{switch(t.hostname){case"appsource.microsoft.com":case"marketplace.microsoft.com":return/\/(?:product|marketplace\/apps)\/office\//i.test(t.pathname)?[i]:[];case"store.office.com":return/\/app\.aspx$/i.test(t.pathname)?t.searchParams.getAll("assetid"):[];case"go.microsoft.com":return/^\/fwlink\/?$/i.test(t.pathname)?t.searchParams.getAll("templateid"):[];default:return[]}})(),[s]=r;if(r.length===1&&s&&H.test(s))return s.toUpperCase()}var G={word:"Word",excel:"Excel",powerpoint:"PowerPoint"};function P(e,n){let{manifest:t}=e,{permissions:i,origins:r}=q(e,void 0,n),s=t.icons.slice(0,8),c=t.tabs.flatMap(({groups:a})=>a.flatMap(({commands:f})=>f.filter(u=>u.kind==="inactive"&&u.issue.kind==="unsupported"&&u.issue.feature==="built-in ribbon tab"))),p=`unplaced-${t.id}`;return o`<dl>
			<dt>${n("Declared publisher")}</dt><dd>${t.publisher}</dd>
			<dt>${n("Supported hosts")}</dt
			><dd>${t.hosts.map(a=>G[a]).join(", ")}</dd>
			<dt>${n("Requirements")}</dt>
			<dd
				>${[...new Set(t.requirements.map(({name:a,minVersion:f,maxVersion:u})=>`${a} ${f}${u?` - ${u}`:""}`))].join(", ")||n("None")}</dd
			>
			<dt>${n("Icons")}</dt>
			<dd
				>${s.length?s.map(a=>a.kind==="package"&&a.preview?o`<img
											src=${a.preview}
											width="32"
											height="32"
											alt=${n("Icon preview")}
										/>`:o`<span class="icon-placeholder">
											${A("addIns","tile-icon")}
											${a.kind==="remote"?new URL(a.url).hostname:n("Icon preview unavailable")}
										</span>`):n("None")}</dd
			>
			<dt>${n("Origins this add-in may load")}</dt><dd>${r||n("None")}</dd>
		</dl>
		${c.length?o` <p id=${p}
							>${n("This editor cannot add commands to built-in ribbon tabs.")}</p
						>
						<ul
							>${c.map(a=>o`
									<li
										><button type="button" disabled aria-describedby=${p}
											>${a.label}</button
										></li
									>
								`)}</ul
						>`:h}
		<p>${n("This add-in requests:")}</p>
		<ul
			>${i.map(a=>o`<li>${a}</li>`)}</ul
		>`}function X(e,n,t,i){let{manifest:r}=e,{description:s,update:c}=q(e,n,t),p=n?.digest===e.digest;return o`<section aria-labelledby="consent-title" class="consent">
		<h3 id="consent-title" tabindex="-1">${t("Review add-in permissions")}</h3>
		<p class="tile-name">${r.name} (${r.version})</p><p>${s}</p>
		${c?o`<p>${c}</p>`:h} ${P(e,t)}
		<p
			>${t(i.persistent?"Save this add-in in host preferences.":"Install for this editor session.")}</p
		>
		<p>${i.reason??t("This add-in runs only when opened.")}</p>
		${x(r,t).map(a=>o`<p>${a}</p>`)}
		${p?o`<p>${t("This add-in is already installed.")}</p>`:h}
	</section>`}function J(e,n,t,i){let r=t(n?"Update":"Install"),s=n?.digest===e.digest;return o`<button type="button" slot="footer" ?disabled=${i.busy} @click=${i.cancel}
			>${t("Cancel")}</button
		><button
			type="button"
			slot="footer"
			class="primary"
			aria-label=${`${r} ${e.manifest.name}`}
			?disabled=${s||i.busy}
			@click=${i.confirm}
			>${r}</button
		>`}var Q="https://marketplace.microsoft.com/en-us/marketplace/apps?product=office",E="upload-unavailable";function Y(e){try{let n=new URL(e);if(n.protocol==="https:"&&!n.username&&!n.password)return n.href}catch{}}function k(e,n,t,i){return o`<li class="tile"
		>${i?o`<img class="tile-icon" src=${i} alt="" />`:A("addIns","tile-icon")}<div
			class="tile-body"
		>
			<p class="tile-name">${e}</p>
			<div class="tile-actions">${n}</div>${t}
		</div></li
	>`}function Z({session:e,pivot:n,query:t,busy:i,open:r,change:s,read:c}){let{installed:p,tabs:a,catalog:f,storefront:u,t:b,locale:S,product:j,launcher:C}=e,R=t.trim().toLocaleLowerCase(S),w=m=>m.toLocaleLowerCase(S).includes(R),g=(m,d,l,v)=>o`<button
			type="button"
			aria-label=${`${b(m)} ${d}`}
			?disabled=${i||!!v}
			aria-describedby=${v??h}
			@click=${l}
			>${b(m)}</button
		>`,V=new Set(a.map(({id:m})=>m)),$=[];switch(n){case"My Add-ins":$=a.filter(({label:d})=>w(d)).map(({id:d,label:l,open:v})=>{let y=f.find(I=>I.id===d)?.remove;return k(l,[g("Open",l,()=>r(v)),y?g("Remove",l,()=>s(y)):h])});for(let d of p.values()){let{manifest:l}=d;if(!w(l.name))continue;let{reason:v}=C.pane(d),y=`pane-unavailable-${l.id}`;$.push(k(`${l.name} (${l.version})`,[g("Open",l.name,()=>r(()=>{C.open(d,void 0,e.restoreFocus)}),v?y:void 0),g("Remove",l.name,()=>s(()=>e.remove(l.id)))],o`${v?o`<p id=${y}>${v}</p>`:h}
							${x(l,b).map(I=>o`<p>${I}</p>`)}
							<details class="tile-details"
								><summary>${b("Add-in details")}</summary>
								${P(d,b)}
							</details>`,N(l)))}break;case"Admin Managed":$=f.filter(({id:d,label:l})=>!V.has(d)&&w(l)).map(({label:d,install:l})=>k(d,g("Install",d,()=>s(l))));break;case"Store":if(u==="off")break;if(u.kind==="catalog"){$=u.entries.filter(({label:d})=>w(d)).map(d=>k(d.label,g("Install",d.label,()=>c(l=>d.read(l)),j==="visio"?E:void 0)));break}let m=Y(u.url??Q);if(m)return o`<p
						>${b("Browse add-ins for Microsoft Office. This editor runs add-ins supplied by its host.")}</p
					>
					<a href=${m} target="_blank" rel="noopener noreferrer"
						>${u.label??b("Browse Microsoft Marketplace")}</a
					>`;break}return $.length?o`<ul class="tiles"
				>${$}</ul
			>`:o`<p class="empty"
				>${b(R?"No matching add-ins.":"No add-ins are available in this editor.")}</p
			>`}var z=["My Add-ins","Admin Managed","Store"];function ee(e){let{session:n}=e,{t,storefront:i,product:r}=n,s=i==="off"?z.slice(0,2):z,c=r==="visio",p=t("Local add-in installation is unavailable in Visio."),a=t("Search add-ins");return o`<div
			class="pivots"
			role="tablist"
			aria-label=${t("Office Add-ins")}
			@keydown=${f=>e.key(f,s)}
		>
			${s.map((f,u)=>o`<button
						type="button"
						role="tab"
						id=${`pivot-${u}`}
						aria-selected=${String(e.pivot===f)}
						aria-controls="list"
						tabindex=${e.pivot===f?0:-1}
						@click=${()=>e.select(f)}
						>${t(f)}</button
					>`)}
		</div>
		<div id="list" role="tabpanel" aria-labelledby=${`pivot-${s.indexOf(e.pivot)}`}>
			<div class="tools">
				<input
					type="search"
					aria-label=${a}
					placeholder=${a}
					maxlength="120"
					.value=${e.query}
					@input=${e.search}
				/>
				<button
					id="upload"
					class="link"
					type="button"
					?disabled=${c||e.busy}
					aria-describedby=${c?E:e.error?"add-in-error":h}
					@click=${e.pick}
					>${t("Upload My Add-in")}</button
				>
				<input
					hidden
					type="file"
					accept=".xml,.json,.zip"
					aria-label=${t("Choose a local add-in file")}
					?disabled=${c||e.busy}
					@change=${e.upload}
				/>
			</div>
			${e.alert}
			${c?o`<p class="empty" id=${E}>${p}</p>`:h}
			${e.marketplace}
			${Z({session:n,pivot:e.pivot,query:e.query,busy:e.busy,open:e.open,change:e.change,read:e.read})}
		</div>`}function te(e,n,t){if(!e.resolver||e.product==="visio")return h;let{t:i}=e;return o`<form class="tools" @submit=${t}>
		<label for="marketplace-link">${i("Add from Marketplace link")}</label>
		<input id="marketplace-link" type="text" maxlength="2048" ?disabled=${n} />
		<button type="submit" ?disabled=${n}>${i("Review add-in")}</button>
	</form>`}var ne=`:host {
	display: contents;
}
office-ui-dialog {
	z-index: 1201;
}
office-ui-dialog::part(box) {
	width: min(760px, calc(100vw - 32px));
	min-width: 0;
	max-width: none;
	height: min(540px, calc(100dvh - 32px));
	box-shadow: var(--office-shadow-lg);
}
office-ui-dialog::part(body) {
	flex: 1;
	min-height: 0;
	overflow-wrap: anywhere;
}
.pivots,
.tools,
.tile-actions {
	display: flex;
	gap: var(--office-space-3);
	align-items: center;
	flex-wrap: wrap;
}
.pivots {
	border-bottom: var(--office-border-width) solid var(--office-border);
	margin-bottom: var(--office-space-4);
}
button,
input[type='search'] {
	box-sizing: border-box;
	min-height: var(--office-target-size);
	border: var(--office-border-width) solid var(--office-control-border);
	border-radius: var(--office-radius);
	padding: var(--office-space-1) var(--office-space-3);
	color: var(--office-foreground);
	background: var(--office-background);
	font: inherit;
}
button {
	cursor: pointer;
}
button:disabled {
	color: var(--office-muted-foreground);
	cursor: default;
}
button:enabled:hover {
	background: var(--office-surface);
}
button:focus-visible,
input:focus-visible,
a:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.pivots button {
	border: 0;
	border-bottom: var(--office-border-width-thick) solid transparent;
	border-radius: 0;
	text-transform: uppercase;
}
.pivots button[aria-selected='true'] {
	border-color: var(--office-accent);
	font-weight: var(--office-font-weight-bold);
}
@media (forced-colors: active) {
	.pivots button[aria-selected='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
input[type='search'] {
	flex: 1 1 14rem;
	min-width: 0;
	background: var(--office-field-background);
	color: var(--office-field-foreground);
}
a,
a:visited,
button.link:enabled {
	color: var(--office-accent-ink);
}
button.link {
	border-color: transparent;
	text-decoration: underline;
	text-underline-offset: 0.15em;
}
.tiles {
	list-style: none;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr));
	gap: var(--office-space-3);
	padding: 0;
	margin: var(--office-space-4) 0;
}
.tile {
	display: flex;
	align-items: flex-start;
	gap: var(--office-space-3);
	padding: var(--office-space-4);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
}
.icon-placeholder {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
}
.tile-icon {
	object-fit: contain;
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: var(--office-accent-ink);
	stroke-width: var(--office-icon-stroke);
}
.tile-name,
dt {
	font-weight: var(--office-font-weight-bold);
}
.tile-name {
	margin: 0;
}
.tile-actions,
.tile-details {
	margin-top: var(--office-space-3);
}
.tile-details summary {
	cursor: pointer;
}
.tile-details[open] > :not(summary) {
	margin-inline-start: var(--office-space-4);
}
.empty,
.status {
	color: var(--office-muted-foreground);
}
.error {
	color: var(--office-danger);
}
.error:empty,
.status:empty {
	margin: 0;
}
h3 {
	font-size: var(--office-font-size-lg);
	margin: 0 0 var(--office-space-4);
}
h3:focus {
	outline: none;
}
dd {
	margin: var(--office-space-1) 0 var(--office-space-3);
}
button.primary:enabled {
	background: var(--office-accent);
	border-color: var(--office-accent);
	color: var(--office-accent-foreground);
}
button.primary:enabled:hover {
	filter: brightness(0.92);
}
[slot='footer'] {
	min-width: var(--office-dialog-button-min-width);
}
@media (forced-colors: active) {
	.pivots button[aria-selected='true'] {
		border-bottom-color: Highlight;
	}
}
`,ie=class extends D{static styles=M(ne);#t;#o="My Add-ins";#d="";#r="";#i="";#n;#e;#s;#a=new AbortController;show(e,n){this.#t=B(e,n),this.#t.syncTabs(),e.host.addEventListener(_,()=>this.requestUpdate(),{signal:this.#a.signal});for(let i of e.scopes)i.addEventListener(T,()=>this.requestUpdate(),{signal:this.#a.signal});this.#o=e.mode==="getAddIns"&&this.#t.storefront!=="off"?"Store":"My Add-ins",this.requestUpdate(),this.shell?.show(),this.renderRoot.querySelector('input[type="search"]')?.focus();let t=F(e.host);this.#t.restore&&this.restore(this.#t,t?()=>t:this.#t.restore)}async restore(e,n){let t=this.#e=new AbortController;this.requestUpdate();try{await n(t.signal),t.signal.aborted||e.syncTabs()}catch{this.#i=e.t("Could not load saved add-ins.")}finally{this.#e=void 0,t.signal.aborted||this.requestUpdate()}}get shell(){return this.renderRoot.querySelector("office-ui-dialog")}disconnectedCallback(){super.disconnectedCallback(),this.#e?.abort(),this.#a.abort()}close(){this.remove(),this.#s?this.#s():this.#t?.restoreFocus()}pivot(e){this.#o=e,this.#r="",this.#i="",this.requestUpdate()}pivotKey(e,n){let t=n.indexOf(this.#o),i=e.key==="Home"?n[0]:e.key==="End"?n.at(-1):e.key==="ArrowRight"?n[(t+1)%n.length]:e.key==="ArrowLeft"?n[(t+n.length-1)%n.length]:void 0;i&&(e.preventDefault(),this.pivot(i),this.renderRoot.querySelector('[aria-selected="true"]')?.focus())}upload=e=>{let n=e.currentTarget;if(!(n instanceof HTMLInputElement))return;let t=n.files?.[0];n.value="",t&&this.read(()=>t)};resolve=e=>{e.preventDefault();let n=this.#t;if(!n?.resolver||this.#e)return;let t=this.renderRoot.querySelector("#marketplace-link"),i=W(t?.value??"");if(!i){this.showError(n.t("Enter a Microsoft Marketplace link or asset ID.")),t?.focus();return}let r=n.resolver;this.read(s=>r(i,s),"#marketplace-link")};async read(e,n="#upload"){let t=this.#t;if(!t||t.product==="visio"||this.#e)return;let i=this.#e=new AbortController;this.#i="",this.#r=t.t("Loading add-ins\u2026"),this.requestUpdate();let r;try{if(r=await import("./preview-add-in-manifest-file-BGPSO4WY-2J7DRMFS.js"),i.signal.aborted||!this.shell?.open)return;let s=await e(i.signal);if(i.signal.aborted||!this.shell?.open)return;let{addIn:c,bytes:p}=await r.readAddInInput(s,{...t.manifestOptions(),host:t.product});if(i.signal.aborted||!this.shell?.open)return;this.#n={addIn:c,bytes:p,previous:t.installed.get(c.manifest.id)},this.#r="",this.#i=""}catch(s){this.#r="",this.showError(t.t(r?.addInError(s)??"Could not update the add-in."))}finally{if(this.#e=void 0,this.shell?.open){this.requestUpdate();let s=this.#n?"#consent-title":n;this.renderRoot.querySelector(s)?.focus()}}}confirm(){let e=this.#n,n=this.#t;!e||!n||this.change(async()=>{await n.install(e),this.#s=()=>{K(n.host,e.addIn,n.t)||n.restoreFocus()}})}cancel(){this.#n=void 0,this.#r="",this.#i="",this.requestUpdate(),this.renderRoot.querySelector('input[type="search"]')?.focus()}async change(e){if(!this.#e){this.#e=new AbortController,this.#r="",this.#i="",this.requestUpdate();try{await e(),this.shell?.close()}catch{this.showError(this.#t?.t("Could not update the add-in.")??"")}finally{this.#e=void 0,this.shell?.open&&this.requestUpdate()}}}showError(e){this.#i=e,this.requestUpdate(),this.updateComplete.then(()=>this.renderRoot.querySelector('[role="alert"]')?.scrollIntoView?.({block:"nearest"}))}renderError(){return o`<p id="add-in-error" class="error" role="alert">${this.#i}</p>`}render(){let e=this.#t;if(!e)return h;let{t:n}=e;return o`<office-ui-dialog
			.heading=${n("Office Add-ins")}
			.closeLabel=${n("Close dialog")}
			@office-dialog-closed=${t=>{t.target===t.currentTarget&&this.close()}}
		>
			${this.#n?o`${this.renderError()}${X(this.#n.addIn,this.#n.previous,n,{persistent:!!e.restore,reason:e.launcher.pane(this.#n.addIn).reason})}`:ee({session:e,pivot:this.#o,query:this.#d,busy:!!this.#e,error:this.#i,alert:this.renderError(),marketplace:this.#o==="My Add-ins"?te(e,!!this.#e,this.resolve):h,select:t=>this.pivot(t),key:(t,i)=>this.pivotKey(t,i),search:t=>{t.currentTarget instanceof HTMLInputElement&&(this.#d=t.currentTarget.value,this.requestUpdate())},pick:()=>this.renderRoot.querySelector('input[type="file"]')?.click(),upload:this.upload,open:t=>{this.#s=t,this.shell?.close()},change:t=>{this.change(t)},read:t=>{this.read(t)}})}
			<p class="status" role="status">${this.#r}</p>
			${this.#n?J(this.#n.addIn,this.#n.previous,n,{cancel:()=>this.cancel(),confirm:()=>this.confirm(),busy:!!this.#e}):o`<button type="button" slot="footer" @click=${()=>this.shell?.close()}
							>${n("Close")}</button
						>`}
		</office-ui-dialog>`}},re=U("office-ui-add-ins-dialog",()=>ie,[L]);function ue(e,n){let{host:t}=e,i=t.ownerDocument.defaultView?.customElements;re(i);let r=t.ownerDocument.createElement("office-ui-add-ins-dialog");!("show"in r)||typeof r.show!="function"||(t.append(r),r.show(e,n))}export{ie as OfficeUiAddInsDialog,re as defineAddInsDialog,ue as mountAddInsDialog};

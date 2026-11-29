import{a as k}from"./preview-chunk-JA5AFG46.js";import{f as b,j as g,o as y,s as x}from"./preview-chunk-EU6DMMPX.js";import{g as w}from"./preview-chunk-BAKEQBET.js";import{a as l}from"./preview-chunk-YOHYX3K3.js";import"./preview-chunk-EF6V57KT.js";var R="ooxml-office-add-in:1",z=32768,S=1e4,$={word:"Word",excel:"Excel",powerpoint:"PowerPoint"},M=new Set(["Document.Read.User","Document.ReadAll.User","Document.ReadWrite.User"]),_=new Set(["Document.Write.User","Document.ReadWrite.User"]);function U(e){if(!e||typeof e!="object"||!("id"in e)||typeof e.id!="number"||!Number.isSafeInteger(e.id)||e.id<1||!("method"in e)||typeof e.method!="string"||e.method.length>64)return;let t=e.id,i=e.method;if(i==="setSelectedDataAsync")return!("value"in e)||typeof e.value!="string"||e.value.length>z?void 0:{id:t,method:i,value:e.value};if(!("value"in e))return{id:t,method:i}}function P(e,t,i){switch(e.method){case"getSelectedDataAsync":{if(!t.some(r=>M.has(r)))return{error:"This add-in has no permission to read the selection."};let n=i?.readText();return n!==void 0&&n.length<=z?{value:n}:{error:"Text selection is unavailable or exceeds the size limit."}}case"setSelectedDataAsync":return t.some(n=>_.has(n))?e.value!==void 0&&i?.writeText(e.value)?{value:null}:{error:"The current selection cannot be edited as text."}:{error:"This add-in has no permission to change the selection."};default:return{error:"This Office.js operation is unsupported."}}}function q(e,t){let i=e.data;return!!t&&e.source===t&&e.origin==="null"&&e.ports.length===1&&!!i&&typeof i=="object"&&"protocol"in i&&i.protocol===R&&"kind"in i&&i.kind==="connect"}var T=320,D=180,E=640,A=16,L=class{constructor(e,t){this.host=e,this.update=t}host;update;value=T;min=D;max=E;#e;layout(){let e=this.host.parentElement?.clientWidth;e&&(this.max=Math.min(E,e-Math.min(T,Math.floor(e/2))),this.min=Math.min(D,this.max)),this.resize(this.value)}resize(e){this.value=Math.min(this.max,Math.max(this.min,Math.round(e))),this.host.style.setProperty("--add-in-pane-width",`${this.value}px`),this.update()}direction(){return this.host.ownerDocument.defaultView?.getComputedStyle(this.host).direction==="rtl"?1:-1}key=e=>{let t=this.direction(),i=e.key==="Home"?this.min:e.key==="End"?this.max:e.key==="ArrowLeft"?this.value-A*t:e.key==="ArrowRight"?this.value+A*t:void 0;i!==void 0&&(e.preventDefault(),e.stopPropagation(),this.resize(i))};press=e=>{e.button!==0||!(e.currentTarget instanceof HTMLElement)||(e.currentTarget.focus(),e.currentTarget.setPointerCapture(e.pointerId),this.#e={width:this.value,start:e.clientX,direction:this.direction()})};move=e=>{let t=this.#e;t&&this.resize(t.width+(e.clientX-t.start)*t.direction)};release=()=>{this.#e=void 0}},O=`:host {
	display: flex;
	order: 2;
	flex: 0 0 var(--add-in-pane-width, 320px);
	min-inline-size: 0;
	min-block-size: 0;
	box-sizing: border-box;
}
.resize {
	flex: 0 0 8px;
	border-inline-end: 1px solid var(--office-border);
	cursor: col-resize;
	touch-action: none;
	background: var(--office-background);
}
.resize:hover,
.resize:focus-visible {
	background: var(--office-accent);
}
.resize:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
office-ui-task-pane {
	flex: 1;
}
office-ui-task-pane::part(body) {
	display: flex;
	flex-direction: column;
	padding: 0;
}
[role='status'] {
	padding-inline: var(--office-space-3);
}
iframe {
	flex: 1;
	width: 100%;
	min-height: 0;
	border: 0;
}
`,W=class extends x{static styles=y(O);#e;#o;#t="";#n=new L(this,()=>this.requestUpdate());#r;#i;show(e){this.#e=e;let t=this.ownerDocument.defaultView;if(!t)return;let i=this.parentElement;i&&t.ResizeObserver&&(this.#r=new t.ResizeObserver(()=>this.#n.layout()),this.#r.observe(i)),this.#n.layout();let n=this.ownerDocument.createElement("iframe");n.title=e.name,n.setAttribute("sandbox","allow-scripts"),n.setAttribute("allow","camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'"),n.referrerPolicy="no-referrer",n.setAttribute("credentialless",""),n.hidden=!0;let r,h=!1,u=0,f=0,d=()=>t.removeEventListener("message",p),m=t.setTimeout(()=>{d(),n.remove(),this.#t=e.t("The add-in did not connect to this editor."),this.requestUpdate()},S),p=o=>{if(!e.active()||!q(o,n.contentWindow)||(r=o.ports[0],!r))return;d(),t.clearTimeout(m);let a=r;a.onmessage=I=>{let s=U(I.data);if(!s||s.id<=f||!this.isConnected)return;f=s.id;let c;try{c=e.active()?++u<=256?P(s,e.permissions,e.selection):{error:"This task pane reached its request limit. Reopen it to continue."}:{error:"This add-in no longer has permission to run."}}catch{c={error:"The editor could not handle this selection request."}}a.postMessage({id:s.id,...c}),u>256&&a.close()},a.postMessage({kind:"ready",host:$[e.product],hasSelection:!!e.selection}),n.hidden=!1,this.#t="",this.requestUpdate()},v=()=>{e.active()||(this.remove(),e.restoreFocus())};for(let o of e.scopes)o.addEventListener(l,v);this.#i=()=>{d();for(let o of e.scopes)o.removeEventListener(l,v);t.clearTimeout(m),r?.close(),n.remove()},n.addEventListener("load",()=>{h&&(this.#i?.(),this.#i=void 0,this.#t=e.t("The add-in navigated away and was disconnected."),this.requestUpdate()),h=!0}),t.addEventListener("message",p),this.#t=e.t("Loading add-ins\u2026"),n.src=e.url.href,this.#o=n,this.requestUpdate()}connectedCallback(){super.connectedCallback(),this.#e&&!this.#i&&this.remove()}disconnectedCallback(){this.#r?.disconnect(),this.#i?.(),this.#i=void 0,super.disconnectedCallback()}render(){let e=this.#e;if(!e)return g;let t=()=>{this.remove(),e.restoreFocus()},i=this.#n;return b`<div
				class="resize"
				role="separator"
				tabindex="0"
				aria-label=${e.t("Resize add-in pane")}
				aria-controls="add-in-content"
				aria-orientation="vertical"
				aria-valuemin=${i.min}
				aria-valuemax=${i.max}
				aria-valuenow=${i.value}
				@keydown=${i.key}
				@pointerdown=${i.press}
				@pointermove=${i.move}
				@lostpointercapture=${i.release}
			></div
			><office-ui-task-pane
				id="add-in-content"
				.label=${e.name}
				.closeLabel=${e.t("Close")}
				@office-pane-close=${t}
			>
				<p role="status" ?hidden=${!this.#t}>${this.#t}</p>
				${this.#o}
			</office-ui-task-pane>`}},C=w("office-ui-add-in-pane",()=>W,[k]);function F(e,t){C(e.ownerDocument.defaultView?.customElements),e.querySelector("office-ui-add-in-pane")?.remove();let i=e.querySelector('[data-office-add-in-dock], [data-pptx-chrome="body"]')??e,n=e.ownerDocument.createElement("office-ui-add-in-pane");!("show"in n)||typeof n.show!="function"||(n.dataset.addInId=t.id,i.append(n),n.show(t),n.shadowRoot?.querySelector("office-ui-task-pane")?.focusHeading())}export{F as openAddInPane};

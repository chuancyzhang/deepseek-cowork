import{a as h}from"./preview-chunk-IJ72N7GX.js";import{a as D}from"./preview-chunk-C2WOVUUG.js";import{f as x,i as T,k,o as E,s as P,x as C}from"./preview-chunk-EU6DMMPX.js";import{g as w}from"./preview-chunk-BAKEQBET.js";var B={ATTRIBUTE:1,CHILD:2,PROPERTY:3,BOOLEAN_ATTRIBUTE:4,EVENT:5,ELEMENT:6},M=e=>(...t)=>({_$litDirective$:e,values:t}),y=class{constructor(t){}get _$AU(){return this._$AM._$AU}_$AT(t,o,s){this._$Ct=t,this._$AM=o,this._$Ci=s}_$AS(t,o){return this.update(t,o)}update(t,o){return this.render(...o)}};var{I:j}=k,R=e=>e;var G=e=>e.strings===void 0,z=()=>document.createComment(""),b=(e,t,o)=>{let s=e._$AA.parentNode,n=t===void 0?e._$AB:t._$AA;if(o===void 0){let c=s.insertBefore(z(),n),r=s.insertBefore(z(),n);o=new j(c,r,e,e.options)}else{let c=o._$AB.nextSibling,r=o._$AM,f=r!==e;if(f){let i;o._$AQ?.(e),o._$AM=e,o._$AP!==void 0&&(i=e._$AU)!==r._$AU&&o._$AP(i)}if(c!==n||f){let i=o._$AA;for(;i!==c;){let v=R(i).nextSibling;R(s).insertBefore(i,n),i=v}}}return o},g=(e,t,o=e)=>(e._$AI(t,o),e),U={},H=(e,t=U)=>e._$AH=t,L=e=>e._$AH,$=e=>{e._$AR(),e._$AA.remove()};var I=(e,t,o)=>{let s=new Map;for(let n=t;n<=o;n++)s.set(e[n],n);return s},V=M(class extends y{constructor(e){if(super(e),e.type!==B.CHILD)throw Error("repeat() can only be used in text expressions")}dt(e,t,o){let s;o===void 0?o=t:t!==void 0&&(s=t);let n=[],c=[],r=0;for(let f of e)n[r]=s?s(f,r):r,c[r]=o(f,r),r++;return{values:c,keys:n}}render(e,t,o){return this.dt(e,t,o).values}update(e,[t,o,s]){let n=L(e),{values:c,keys:r}=this.dt(t,o,s);if(!Array.isArray(n))return this.ut=r,c;let f=this.ut??=[],i=[],v,m,a=0,d=n.length-1,l=0,u=c.length-1;for(;a<=d&&l<=u;)if(n[a]===null)a++;else if(n[d]===null)d--;else if(f[a]===r[l])i[l]=g(n[a],c[l]),a++,l++;else if(f[d]===r[u])i[u]=g(n[d],c[u]),d--,u--;else if(f[a]===r[u])i[u]=g(n[a],c[u]),b(e,i[u+1],n[a]),a++,u--;else if(f[d]===r[l])i[l]=g(n[d],c[l]),b(e,n[a],n[d]),d--,l++;else if(v===void 0&&(v=I(r,l,u),m=I(f,a,d)),v.has(f[a]))if(v.has(f[d])){let p=m.get(r[l]),_=p!==void 0?n[p]:null;if(_===null){let A=b(e,n[a]);g(A,c[l]),i[l]=A}else i[l]=g(_,c[l]),b(e,n[a],_),n[p]=null;l++}else $(n[d]),d--;else $(n[a]),a++;for(;l<=u;){let p=b(e,i[u+1]);g(p,c[l]),i[l++]=p}for(;a<=d;){let p=n[a++];p!==null&&$(p)}return this.ut=r,H(e,i),T}});var q=`:host {
	display: block;
	flex: 1 1 auto;
	min-width: 0;
}
:host([hidden]) {
	display: none !important;
}
svg {
	flex: none;
	width: var(--office-icon-size);
	height: var(--office-icon-size);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.footer {
	box-sizing: border-box;
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--office-space-2);
}
button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1-5);
	min-width: var(--office-control-height);
	min-height: var(--office-control-height-lg);
	padding: var(--office-space-1-5) var(--office-space-3-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: 500 var(--office-font-size)/1.2 var(--office-font);
	cursor: pointer;
	touch-action: manipulation;
}
button:hover:not(:disabled) {
	background: var(--office-selected);
}
button.primary {
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
button.primary:hover:not(:disabled) {
	opacity: 0.9;
	background: var(--office-accent);
}
button.warning {
	border-color: var(--office-warning);
	background: var(--office-warning);
	color: var(--office-warning-foreground);
}
button.warning:hover:not(:disabled) {
	opacity: 0.9;
	background: var(--office-warning);
}
button.danger {
	border-color: var(--office-danger);
	background: var(--office-danger);
	color: var(--office-danger-foreground);
}
button.danger:hover:not(:disabled) {
	opacity: 0.9;
	background: var(--office-danger);
}
button.start {
	margin-right: auto;
}
button.busy::before {
	content: '';
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
	border: var(--office-border-width-thick) solid currentColor;
	border-right-color: transparent;
	border-radius: 50%;
	animation: office-footer-spin var(--office-duration-spin) linear infinite;
}
@keyframes office-footer-spin {
	to {
		transform: rotate(360deg);
	}
}
@media (prefers-reduced-motion: reduce) {
	button.busy::before {
		animation: none;
	}
}
button:disabled {
	cursor: not-allowed;
	opacity: 0.55;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (pointer: coarse), (max-width: 767px) {
	button {
		min-width: var(--office-target-size-touch);
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	button,
	button.primary,
	button.warning,
	button.danger {
		border-color: ButtonText;
		background: ButtonFace;
		color: ButtonText;
	}
	button:hover:not(:disabled) {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	button.primary {
		border-width: var(--office-border-width-thick);
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,S=class extends P{static requestEvent="office-dialog-footer-request";static testIdPrefix="office-dialog-footer";static styles=E(q);model={actions:[]};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}focusAction(e){this.renderRoot.querySelector(`button[data-action="${e}"]`)?.focus()}classes(e){return[e.variant==="secondary"?"":e.variant??"",e.align==="start"?"start":"",e.busy?"busy":""].filter(Boolean).join(" ")}render(){let{requestEvent:e}=this.constructor;return x`
			<div class="footer" part="footer">
				${V(this.model.actions,t=>t.id,t=>x`<button
							type="button"
							class=${this.classes(t)}
							data-action=${t.id}
							data-testid=${h(t.testId)}
							title=${h(t.title)}
							aria-busy=${h(t.busy?"true":void 0)}
							?disabled=${t.disabled===!0||t.busy===!0}
							@click=${()=>this.fire(e,{id:t.id})}
							>${t.icon?C(t.icon,"icon"):""}${t.label}</button
						>`)}
			</div>
		`}},O=w("office-ui-dialog-footer",()=>S);function se(e,t,o){let s=e?.(t);return s&&s!==t?s:o}function ce(e,t,o,s){let n=e.ownerDocument,c=n.defaultView?.customElements;D(c),O(c);let r=n.createElement("office-ui-dialog"),f=n.createElement("office-ui-dialog-footer");return f.slot="footer",r.style.setProperty("z-index","1201"),r.style.setProperty("--office-dialog-width","min(780px, calc(100vw - 32px))"),r.style.setProperty("--office-dialog-max-width","calc(100vw - 32px)"),r.append(t,f),r.addEventListener("office-dialog-close",i=>{i.defaultPrevented||queueMicrotask(s)}),f.addEventListener("office-dialog-footer-request",i=>{i.detail.id==="insert"?o():r.close()}),e.append(r),{dialog:r,footer:f,sync(i,v,m,a,d){r.heading=i,r.closeLabel=v,f.state={actions:[{id:"cancel",label:m},{id:"insert",label:a,variant:"primary",disabled:!d}]}}}}export{B as a,M as b,y as c,G as d,H as e,V as f,O as g,se as h,ce as i};

import{f as o,o as s,p as c,r,s as a}from"./preview-chunk-EU6DMMPX.js";import{g as n,i as t}from"./preview-chunk-BAKEQBET.js";var d=class extends a{static formAssociated=!0;static properties={checked:c,disabled:c,value:r};internals;defaultChecked=!1;constructor(){super(),this.checked=!1,this.disabled=!1,this.value="on";try{this.internals=this.attachInternals()}catch{this.internals=void 0}this.addEventListener("click",e=>{t(this.disabled)?e.preventDefault():this.toggle()}),this.addEventListener("keydown",e=>{!(e.key===" "||this.semantics==="switch"&&e.key==="Enter")||t(this.disabled)||(e.preventDefault(),this.toggle())})}connectedCallback(){this.defaultChecked=t(this.checked),super.connectedCallback()}formResetCallback(){this.checked=this.defaultChecked}formDisabledCallback(e){this.disabled=e}toggle(){this.checked=!t(this.checked),this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))}willUpdate(){let e=t(this.checked),i=t(this.disabled);this.setAttribute("role",this.semantics),this.setAttribute("aria-checked",String(e)),this.setAttribute("aria-disabled",String(i)),this.setAttribute("tabindex",i?"-1":"0"),this.internals?.setFormValue?.(e&&!i?this.value:null)}renderCheck(){return o`<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m3 8 3.2 3.2L13 4.5"></path>
		</svg>`}},h=`:host {
	display: inline-grid;
	box-sizing: border-box;
	width: var(--office-checkbox-size);
	height: var(--office-checkbox-size);
	flex: none;
	place-items: center;
	border: var(--office-border-width) solid var(--office-checkbox-border);
	border-radius: var(--office-checkbox-radius);
	background: var(--office-checkbox-background);
	color: var(--office-checkbox-accent-foreground);
	cursor: pointer;
	vertical-align: middle;
}
:host([checked]) {
	border-color: var(--office-checkbox-accent);
	background: var(--office-checkbox-accent);
}
:host(:focus-visible) {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
svg {
	display: none;
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
:host([checked]) svg {
	display: block;
}

@media (pointer: coarse), (max-width: 767px) {
	:host {
		width: var(--office-checkbox-size-touch);
		height: var(--office-checkbox-size-touch);
	}
	svg {
		width: var(--office-icon-size-md);
		height: var(--office-icon-size-md);
	}
}
@media (forced-colors: active) {
	:host {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
		forced-color-adjust: auto;
	}
	:host([checked]) {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,l=class extends d{static styles=s(h);semantics="checkbox";render(){return this.renderCheck()}},k=n("office-ui-checkbox",()=>l);export{d as a,k as b};

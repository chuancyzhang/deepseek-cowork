import{b as $,c as z,e as E}from"./preview-chunk-PH2CX6UY.js";import{a as l}from"./preview-chunk-IJ72N7GX.js";import{f as c,j as w,m as y,o as x,p as f,s as k}from"./preview-chunk-EU6DMMPX.js";import{g,i as a}from"./preview-chunk-BAKEQBET.js";var S=$(class extends z{constructor(){super(...arguments),this.key=w}render(e,t){return this.key=e,t}update(e,[t,i]){return t!==this.key&&(E(e),this.key=t),i}});var D=["value","disabled","label","selected","hidden","data-display-label","data-description","style"];function L(e){return e.map(t=>{let i=t.parentElement,n=i?.localName==="optgroup"?i:null;return{value:t.value,label:t.label||t.textContent?.trim()||"",disabled:t.disabled||!!n?.disabled,hidden:!!t.hidden||!!n?.hidden,group:n?.label??"",...t.dataset.displayLabel?{displayLabel:t.dataset.displayLabel}:{},...t.dataset.description?{description:t.dataset.description}:{},...t.style.fontFamily?{fontFamily:t.style.fontFamily}:{}}})}function d(e,t,i){let n=e.ownerDocument.defaultView?.getComputedStyle(e).getPropertyValue(t).trim(),r=n?.endsWith("px")?parseFloat(n):NaN;return Number.isFinite(r)?r:i}function F(e,t,i){let n=e.ownerDocument.defaultView,r=t.getBoundingClientRect(),o=d(i,"--office-space-2",8),s=d(i,"--office-space-1",4),p=Math.max(0,n.innerWidth-o*2),h=Math.max(0,n.innerHeight-r.bottom-s-o),v=Math.max(0,r.top-s-o);e.style.minWidth=`${Math.min(r.width,p)}px`,e.style.maxWidth=`${p}px`;let b=i.getAttribute("data-font-picker")==="family"?d(i,"--office-font-picker-max-height",320):d(i,"--office-select-max-height",240);e.style.maxHeight=`${b}px`;let C=e.getBoundingClientRect().height,m=h<C&&v>h;e.style.maxHeight=`${Math.min(b,m?v:h)}px`;let{height:T,width:A}=e.getBoundingClientRect();e.style.top=`${Math.max(o,m?r.top-s-T:r.bottom+s)}px`,e.style.left=`${Math.max(o,Math.min(r.left,n.innerWidth-A-o))}px`}function u(e,t,i){for(let n=0;n<e.length;n++)if(t=(t+i+e.length)%e.length,!e[t].disabled&&!e[t].hidden)return t;return t}var P=8;function q(e,t,i){let n=s=>!e[s]?.disabled&&!e[s]?.hidden,r=e.length-1,o=Math.max(0,Math.min(r,Math.max(t,0)+i*P));for(let s=o;s>=0&&s<=r;s-=i)if(n(s))return s;return t}var I=`/*
 * \`variant="ribbon-font"\` and \`variant="ribbon-icon"\` are the compact ribbon combo and icon
 * picker; \`data-font-picker="family"\` widens and lengthens the popup. Moved from pptx-viewer
 * (\`select-styles.ts\`, \`select-ribbon-styles.ts\`) and expressed in tokens.
 */
:host {
	display: inline-block;
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	vertical-align: middle;
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
button {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-field-height);
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2-5);
	padding: var(--office-space-1) var(--office-space-1-5);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-select-background);
	color: inherit;
	font: inherit;
	font-size: inherit;
	text-align: start;
	cursor: pointer;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
button:disabled {
	cursor: not-allowed;
}
.value {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.chevron svg {
	display: none;
}
.chevron {
	flex: none;
	width: var(--office-chevron-size);
	height: var(--office-chevron-size);
	margin: 0 var(--office-space-0) var(--office-space-0) 0;
	border-right: calc(var(--office-border-width) * 1.5) solid currentColor;
	border-bottom: calc(var(--office-border-width) * 1.5) solid currentColor;
	transform: rotate(45deg);
}
:host([open]) .chevron {
	margin: var(--office-space-0) var(--office-space-0) 0 0;
	transform: rotate(225deg);
}

.menu {
	box-sizing: border-box;
	position: fixed;
	margin: 0;
	padding: var(--office-space-1);
	min-width: var(--office-select-menu-min-width);
	max-height: min(var(--office-select-max-height), 50vh);
	overflow: auto;
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--office-shadow);
	font: inherit;
	font-size: inherit;
}
.menu:not(:popover-open):not([data-fallback-open]) {
	display: none;
}
.option {
	display: block;
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1-5) var(--office-space-2);
	border-radius: var(--office-radius-sm);
	cursor: pointer;
	white-space: nowrap;
}
.group {
	padding: var(--office-space-1-5) var(--office-space-2) var(--office-space-0);
	color: var(--office-muted-foreground);
	font-size: 0.9em;
	font-weight: var(--office-font-weight-bold);
}
.option:not([aria-disabled='true']):hover,
.option[data-active]:not([aria-selected='true']) {
	background: var(--office-select-option-active);
}
.option[aria-selected='true'] {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.option[aria-selected='true']:hover {
	filter: brightness(1.08);
}
.option[aria-disabled='true'] {
	opacity: 0.45;
	cursor: not-allowed;
}
.description {
	flex: none;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
}

/* Ribbon variants */
:host([variant^='ribbon-'][disabled]) {
	opacity: 0.4;
}
:host([variant^='ribbon-']) button {
	height: var(--office-ribbon-combo-height);
	min-height: var(--office-ribbon-combo-height);
	padding: var(--office-space-1) var(--office-space-2);
	gap: var(--office-space-1);
	border: var(--office-border-width) solid
		color-mix(in oklab, var(--office-border) 60%, transparent);
	border-radius: var(--office-radius-sm);
	font-size: var(--office-font-size-sm);
	background: color-mix(in oklab, var(--office-background) 60%, transparent);
	color: var(--office-foreground);
}
:host([variant^='ribbon-']) .value {
	flex: 1;
	min-width: 0;
}
:host([variant^='ribbon-']) .chevron {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	margin: 0;
	border: 0;
	transform: none;
}
:host([variant^='ribbon-']) .chevron svg {
	display: block;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
}
:host([variant='ribbon-font']) .chevron {
	color: var(--office-muted-foreground);
}
:host([variant='ribbon-font'][data-font-picker='size']) button {
	padding-inline: var(--office-space-1-5);
}
:host([variant='ribbon-icon']) button {
	width: var(--office-ribbon-icon-select-width);
	gap: var(--office-space-1-5);
	padding: var(--office-space-1-5) var(--office-space-2-5);
	border: 0;
	background: var(--office-surface);
	justify-content: center;
}
:host([variant='ribbon-icon']) :is(.value, .chevron) {
	display: none;
}
::slotted(svg[slot='icon']) {
	display: block;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
}
:host([variant^='ribbon-']) button:hover:not(:disabled) {
	background: var(--office-selected);
}
:host([variant^='ribbon-']) .menu {
	width: var(--office-select-ribbon-menu-width);
	padding: var(--office-space-1) 0;
	border-radius: var(--office-radius-lg);
	font-size: var(--office-font-size-sm);
}
:host([data-font-picker='family']) .menu {
	width: var(--office-font-picker-width);
}
:host([variant^='ribbon-']) .option {
	display: flex;
	justify-content: space-between;
	gap: var(--office-space-3);
	padding: var(--office-space-1-5) var(--office-space-3);
	border-radius: 0;
}
:host([variant^='ribbon-']) .option[aria-selected='true'] {
	background: transparent;
	color: var(--office-foreground);
}
:host([variant^='ribbon-']) .option:hover,
:host([variant^='ribbon-']) .option[data-active] {
	background: var(--office-surface);
	filter: none;
}
:host([variant^='ribbon-']) .group {
	padding: var(--office-space-2) var(--office-space-3) var(--office-space-1);
	text-transform: uppercase;
	letter-spacing: 0.02em;
	font-size: var(--office-font-size-2xs);
}

@media (pointer: coarse), (max-width: 767px) {
	button,
	:host([variant^='ribbon-']) button {
		min-height: var(--office-target-size-touch);
	}
	:host([variant^='ribbon-']) button {
		height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	button,
	.menu {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.option[aria-selected='true'],
	.option[data-active],
	.option:not([aria-disabled='true']):hover,
	:host([variant^='ribbon-']) .option[aria-selected='true'],
	:host([variant^='ribbon-']) .option[data-active],
	:host([variant^='ribbon-']) .option:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,M=0,V=class extends k{static formAssociated=!0;static shadowRootOptions={...y.shadowRootOptions,delegatesFocus:!0};static styles=x(I);static properties={value:{type:String,reflect:!0,noAccessor:!0},disabled:f,open:f,active:{state:!0},choices:{state:!0},opened:{state:!0}};static watched=["aria-label","aria-description","variant","data-font-picker","commit-on-reselect"];internals;observer;menuId=`office-ui-select-options-${++M}`;requested=null;data=[];refreshFrame=0;search="";searchTimer=0;defaultValue="";constructor(){super(),this.disabled=!1,this.open=!1,this.active=-1,this.choices=[],this.opened=!1;try{this.internals=this.attachInternals()}catch{this.internals=void 0}let e=this.ownerDocument.defaultView?.MutationObserver;this.observer=e?new e(()=>{let t=this.ownerDocument.defaultView;this.refreshFrame||!t||(this.refreshFrame=t.requestAnimationFrame(()=>{this.refreshFrame=0,this.refresh()}))}):void 0}get options(){let e=[...this.querySelectorAll("option")];return e.length?e:this.data}set options(e){this.data=[...e],this.refresh()}get value(){let e=this.requested,t=this.choices.length?this.choices:this.collect();return e!==null&&this.getAttribute("variant")==="ribbon-font"||e!==null&&(!t.length||t.some(i=>i.value===e))?e:[...this.querySelectorAll("option")].find(i=>i.selected)?.value??t.find(i=>!i.disabled&&!i.hidden)?.value??t[0]?.value??e??""}set value(e){this.requested=String(e??""),this.requestUpdate("value",void 0)}get selectedIndex(){return this.options.findIndex(e=>e.value===this.value)}set selectedIndex(e){this.value=this.options[e]?.value??""}get menu(){return this.renderRoot.querySelector(".menu")}get trigger(){return this.renderRoot.querySelector("button")}focus(e){this.trigger?.focus(e)}formResetCallback(){this.value=this.defaultValue}formDisabledCallback(e){this.disabled=e}connectedCallback(){this.defaultValue=this.getAttribute("value")??"",this.observer?.observe(this,{childList:!0,subtree:!0,attributes:!0,characterData:!0,attributeFilter:D}),this.choices=this.collect(),super.connectedCallback()}disconnectedCallback(){super.disconnectedCallback(),this.open=!1,this.closePopup();let e=this.ownerDocument.defaultView;e?.clearTimeout(this.searchTimer),this.searchTimer=0,this.search="",this.observer?.disconnect(),this.refreshFrame&&e?.cancelAnimationFrame(this.refreshFrame),this.refreshFrame=0}collect(){let e=[...this.querySelectorAll("option")];return e.length?L(e):this.data.map(t=>({value:t.value,label:t.label,disabled:t.disabled===!0,hidden:!1,group:""}))}refresh(){this.choices=this.collect(),this.requestUpdate()}isUsable(e){return!!e&&!e.disabled&&!e.hidden}show(){if(this.choices=this.collect(),a(this.disabled)||this.open||!this.choices.some(t=>this.isUsable(t)))return;let e=this.choices.findIndex(t=>t.value===this.value&&this.isUsable(t));this.active=e>=0?e:this.choices.findIndex(t=>this.isUsable(t)),this.opened=!0,this.open=!0}close(){this.open=!1}openPopup(){let e=this.menu;if(!e)return;typeof e.showPopover=="function"&&e.showPopover(),this.position();let t=this.ownerDocument.defaultView;this.ownerDocument.addEventListener("pointerdown",this.onOutside,!0),t?.addEventListener("resize",this.position),t?.addEventListener("scroll",this.position,!0)}closePopup(){let e=this.ownerDocument.defaultView;e?.clearTimeout(this.searchTimer),this.search="";try{this.menu?.matches(":popover-open")&&this.menu.hidePopover()}catch{}this.ownerDocument.removeEventListener("pointerdown",this.onOutside,!0),e?.removeEventListener("resize",this.position),e?.removeEventListener("scroll",this.position,!0)}onOutside=e=>{e.composedPath().includes(this)||this.close()};position=()=>{let{menu:e,trigger:t}=this;this.open&&e&&t&&F(e,t,this)};move(e){this.open||this.show(),this.open&&(this.active=u(this.choices,this.active,e))}commit(e){let t=this.choices[e];if(!t||!this.isUsable(t))return;let i=this.value!==t.value;this.value=t.value,this.close(),this.trigger?.focus(),(i||this.hasAttribute("commit-on-reselect"))&&(this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})))}onKeyDown(e){if(a(this.disabled))return;let t=()=>{e.preventDefault(),e.stopPropagation()};e.key==="ArrowDown"||e.key==="ArrowUp"?(t(),this.move(e.key==="ArrowDown"?1:-1)):e.key==="Home"||e.key==="End"?(t(),this.show(),this.active=e.key==="Home"?u(this.choices,-1,1):u(this.choices,0,-1)):e.key==="PageUp"||e.key==="PageDown"?(t(),this.show(),this.active=q(this.choices,this.active,e.key==="PageDown"?1:-1)):e.key==="Enter"||e.key===" "?(t(),this.open?this.commit(this.active):this.show()):e.key==="Escape"&&this.open?(t(),this.close(),this.trigger?.focus()):e.key==="Tab"?this.close():e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&(e.stopPropagation(),this.typeAhead(e.key))}typeAhead(e){let t=this.ownerDocument.defaultView;this.search+=e.toLocaleLowerCase(),t?.clearTimeout(this.searchTimer),this.searchTimer=t?.setTimeout(()=>{this.search=""},700)??0,this.show();let i=this.choices.findIndex(n=>this.isUsable(n)&&n.label.toLocaleLowerCase().startsWith(this.search));i>=0&&(this.active=i)}willUpdate(){this.choices=this.collect(),this.requested===null&&this.choices.length&&(this.requested=this.value,this.requestUpdate("value",void 0)),this.internals?.setFormValue?.(a(this.disabled)?null:this.value),a(this.disabled)&&this.open&&(this.open=!1)}updated(e){e.has("open")&&(this.open?this.openPopup():e.get("open")!==void 0&&this.closePopup()),this.open&&(this.position(),this.menu?.querySelector("[data-active]")?.scrollIntoView?.({block:"nearest"}))}optionTemplates(){let e="";return this.choices.map((t,i)=>{if(t.hidden)return"";let n=t.group&&t.group!==e?c`<div class="group" role="presentation">${t.group}</div>`:"";e=t.group;let r=t.displayLabel??t.label,o=t.description?c`<span class="description">${t.description}</span>`:"";return c`${n}<div
					class="option"
					role="option"
					id="${this.menuId}-${i}"
					data-index=${i}
					?data-active=${this.open&&i===this.active}
					aria-selected=${String(t.value===this.value)}
					aria-disabled=${String(t.disabled)}
					style=${l(t.fontFamily?`font-family:${t.fontFamily}`:void 0)}
					>${r}${o}</div
				>`})}render(){let e=this.value,t=this.choices.find(o=>o.value===e),i=this.getAttribute("aria-label"),n=a(this.open),r=typeof HTMLElement.prototype.showPopover=="function";return c`
			<button
				part="trigger"
				type="button"
				role="combobox"
				aria-haspopup="listbox"
				aria-expanded=${String(n)}
				aria-controls=${this.menuId}
				aria-label=${l(i??void 0)}
				aria-description=${l(this.getAttribute("aria-description")??void 0)}
				aria-activedescendant=${l(n&&this.active>=0?`${this.menuId}-${this.active}`:void 0)}
				?disabled=${a(this.disabled)}
				@click=${()=>this.open?this.close():this.show()}
				@keydown=${this.onKeyDown}
			>
				<slot name="icon"></slot>
				<span class="value" part="value">${t?.displayLabel??t?.label??e}</span>
				<span class="chevron" part="indicator" aria-hidden="true">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="m6 9 6 6 6-6"></path>
					</svg>
				</span>
			</button>
			<div
				class="menu"
				id=${this.menuId}
				role="listbox"
				popover="manual"
				part="popup"
				?data-fallback-open=${n&&!r}
				@pointerdown=${o=>{o.target.closest("[data-index]")&&o.preventDefault()}}
				@click=${o=>{let s=o.target.closest("[data-index]");s&&this.commit(Number(s.dataset.index))}}
			>
				${this.querySelector('[slot="custom"]')?c`<slot name="custom"></slot>`:""}
				${this.opened?S(e,this.optionTemplates()):""}
			</div>
		`}},J=g("office-ui-select",()=>V);export{J as a};

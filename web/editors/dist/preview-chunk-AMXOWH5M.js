import{a as c}from"./preview-chunk-IJ72N7GX.js";import{f as d,j as v,m as w,o as u,p as f,q as y,s as p,x as l}from"./preview-chunk-EU6DMMPX.js";import{g as h,i as r}from"./preview-chunk-BAKEQBET.js";var z=`:host {
	display: inline-flex;
	vertical-align: middle;
}
button {
	box-sizing: border-box;
	position: relative;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1-5);
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
	white-space: nowrap;
}
:host([variant='stacked']) button {
	flex-direction: column;
	padding: var(--office-space-1) var(--office-space-2);
}
button:hover:not(:disabled) {
	background: var(--office-surface);
}
button:active:not(:disabled) {
	background: var(--office-selected);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
button[aria-pressed='true'],
button[aria-expanded='true'] {
	border-color: var(--office-accent);
	background: var(--office-surface);
}
:host([active]) button {
	background: var(--office-command-active);
	color: var(--office-accent-ink);
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
img.glyph,
svg {
	width: var(--office-icon-size-ml);
	height: var(--office-icon-size-ml);
	flex: none;
	color: var(--office-command-icon-color);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
img.glyph {
	object-fit: contain;
}
svg.glyph:not([data-painted]) {
	display: none;
}
.label[hidden],
.caret[hidden],
.badge[hidden] {
	display: none;
}
/* Office trails a menu chevron after the last line of the label. */
.caret {
	display: inline-block;
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	margin-inline-start: var(--office-space-0);
	vertical-align: middle;
	color: var(--office-muted-foreground);
}
.badge {
	position: absolute;
	top: 0;
	inset-inline-end: 0;
	padding: 0 var(--office-space-0);
	border-radius: var(--office-radius-full);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-3xs);
}

/* Large ribbon command: a big glyph above a two-line label. */
:host([size='large']) button {
	flex-direction: column;
	justify-content: flex-start;
	gap: var(--office-space-0);
	min-width: var(--office-command-large-min-width);
	max-width: var(--office-command-large-max-width);
	height: var(--office-command-large-height);
	padding: var(--office-space-0) var(--office-space-1);
	border: 0;
	white-space: normal;
	text-align: center;
	line-height: var(--office-line-height-tight);
}
:host([size='large']) .glyph {
	width: var(--office-command-large-icon);
	height: var(--office-command-large-icon);
}

/* Small ribbon command: icon and label in one row. */
:host([size='small']) button {
	justify-content: flex-start;
	min-width: 0;
	height: var(--office-control-height);
	min-height: var(--office-control-height);
	padding: 0 var(--office-space-1-5);
	border: 0;
	text-align: start;
}
:host([size='small']) .glyph {
	width: var(--office-command-small-icon);
	height: var(--office-command-small-icon);
}

/* Tall, label-less tool tiles (pens, erasers). */
:host([icon-only][tall]) button {
	min-width: var(--office-command-tall-min-width);
	height: var(--office-command-tall-height);
	padding: var(--office-space-1);
}
:host([icon-only][tall]) svg.glyph {
	width: var(--office-command-tall-icon);
	height: var(--office-command-tall-icon);
}
:host([icon-only][tall][active]) button {
	box-shadow: inset 0 0 0 var(--office-border-width) var(--office-accent);
}

@media (pointer: coarse), (max-width: 767px) {
	:host([size='small']) button {
		min-height: var(--office-target-size-touch);
	}
	:host([icon-only]) button {
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	button {
		border-color: ButtonText;
		color: ButtonText;
		background: ButtonFace;
	}
	img.glyph,
	svg {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
		border-color: GrayText;
	}
	button[aria-pressed='true'],
	button[aria-expanded='true'],
	:host([active]) button,
	:host([icon-only][tall][active]) button {
		/* No text backplate: it would paint Canvas behind the HighlightText label. */
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
		box-shadow: none;
	}
	button[aria-pressed='true'] svg,
	button[aria-expanded='true'] svg,
	:host([active]) button img.glyph,
	svg {
		forced-color-adjust: none;
		color: HighlightText;
	}
}
`,A=n=>n===void 0?void 0:String(n),C=class extends p{static requestEvent="office-command";static idAttribute="command";static detailKey="command";static shadowRootOptions={...w.shadowRootOptions,delegatesFocus:!0};static styles=u(z);static properties={disabled:f,pressed:y};static watched=["label","icon","icon-image","command","badge","caret","keyshortcuts","size","variant","active","tall","icon-only","expanded","title","aria-description"];constructor(){super(),this.disabled=!1}iconName(){return this.getAttribute("icon")}tooltip(n,e){return this.getAttribute("title")??(e?n:"")}showsCaret(){let n=this.getAttribute("caret");return n!==null&&n!=="false"}onKeydown(n){(n.key===" "||n.key==="Enter")&&!n.ctrlKey&&!n.metaKey&&!n.altKey&&n.stopPropagation()}onClick(){let{requestEvent:n,idAttribute:e,detailKey:t}=this.constructor,i=this.getAttribute(e);!r(this.disabled)&&i&&this.fire(n,{[t]:i})}render(){let n=this.getAttribute("label")??"",e=this.getAttribute("icon-image"),t=e&&e.length<=2*1024*1024&&/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(e)?e:void 0,i=this.hasAttribute("icon-only"),a=this.getAttribute("badge")??"",o=this.getAttribute("expanded"),s=this.tooltip(n,i);return d`<button
			part="button"
			type="button"
			?disabled=${r(this.disabled)}
			title=${s||v}
			aria-label=${c(i&&n?n:void 0)}
			aria-description=${this.getAttribute("aria-description")??v}
			aria-keyshortcuts=${c(this.getAttribute("keyshortcuts")||void 0)}
			aria-pressed=${c(A(this.pressed))}
			aria-expanded=${c(o===null?void 0:String(o!=="false"))}
			@click=${this.onClick}
			@keydown=${this.onKeydown}
			>${t?d`<img class="glyph" src=${t} alt="" />`:l(this.iconName())}<span
				class="label"
				?hidden=${i}
				>${n}${l("chevronDown","caret",!this.showsCaret())}</span
			><span class="badge" aria-hidden="true" ?hidden=${!a}>${a}</span></button
		>`}},K=h("office-ui-button",()=>C),S=`:host {
	display: inline-flex;
	flex: none;
	align-self: stretch;
}
.group {
	position: relative;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	min-height: var(--office-ribbon-group-height);
	padding: var(--office-ribbon-group-padding);
}
/* Office draws a hairline between groups; a product may stop it short of the top and bottom. */
.group::after {
	content: '';
	position: absolute;
	top: var(--office-ribbon-separator-inset);
	bottom: var(--office-ribbon-separator-inset);
	inset-inline-end: 0;
	width: var(--office-border-width);
	background: var(--office-ribbon-separator);
}
:host(:last-child) .group::after {
	content: none;
}
.row {
	display: flex;
	align-items: flex-start;
	gap: var(--office-space-1);
	flex: 1;
}
/* One-line groups centre their commands on the whole group box. */
:host([data-compact-row]) .row {
	align-items: center;
}
/* Several small drop-down galleries stack in columns of three. A grid, not a wrapping flex column:
   Safari and Firefox size a column-wrap flex container as one column wide, so the later columns
   spilled over the next group there. */
:host([data-stack]) .row {
	display: grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, max-content);
	grid-auto-columns: max-content;
	align-content: start;
	justify-content: start;
	max-height: var(--office-ribbon-stack-max-height);
	gap: var(--office-space-0);
}
/* An inline gallery with several small drop-downs beside it: three rows, the gallery spans them. */
:host([data-stack-beside]) .row {
	display: grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, auto);
	align-items: center;
	gap: var(--office-space-0) var(--office-space-1);
}
:host([data-stack-beside]) ::slotted([data-stack-span]) {
	grid-row: 1 / span 3;
}
::slotted(*) {
	flex-shrink: 0;
}
.foot {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--office-ribbon-caption-padding);
}
.caption {
	color: var(--office-muted-foreground);
	font-size: var(--office-ribbon-caption-size);
	line-height: var(--office-ribbon-caption-line-height);
	text-align: center;
	white-space: nowrap;
}
.launcher {
	position: absolute;
	inset-inline-end: var(--office-launcher-inset-end);
	bottom: var(--office-launcher-inset-bottom);
	display: inline-grid;
	place-items: center;
	width: var(--office-launcher-width);
	height: var(--office-launcher-height);
	padding: 0;
	border: 0;
	border-radius: var(--office-radius-xs);
	background: transparent;
	color: var(--office-muted-foreground);
	cursor: pointer;
}
.launcher:hover:not(:disabled) {
	background: var(--office-surface);
	color: var(--office-foreground);
}
.launcher:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
.launcher:disabled {
	opacity: 0.45;
	cursor: not-allowed;
}
.launcher[hidden] {
	display: none;
}
.launcher svg {
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}

/* Collapsed (narrow window): the group is one button; its commands open in a popup. */
.face {
	display: none;
}
:host([data-collapsed]) .face {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: flex-start;
	gap: var(--office-space-0);
	min-width: var(--office-collapsed-group-min-width);
	min-height: var(--office-command-large-height);
	padding: var(--office-space-0) var(--office-space-1-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
}
.face > span {
	min-inline-size: min-content;
	max-inline-size: var(--office-collapsed-group-label-max);
	line-height: 1.15;
	white-space: normal;
	text-wrap: balance;
	overflow-wrap: normal;
	word-break: keep-all;
}
:host([data-collapsed]) .face:hover,
:host([data-open]) .face {
	background: var(--office-selected);
}
.face:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.face svg {
	flex: none;
	width: var(--office-command-large-icon);
	height: var(--office-command-large-icon);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
	color: var(--office-command-icon-color);
}
.face svg.chev {
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	color: currentColor;
}
:host([data-collapsed]) .foot,
:host([data-collapsed]) .row {
	display: none;
}
:host([data-collapsed][data-open]) .row {
	display: flex;
	flex-wrap: wrap;
	position: fixed;
	top: var(--office-ribbon-collapse-y);
	left: var(--office-ribbon-collapse-x);
	z-index: var(--office-z-popover);
	box-sizing: border-box;
	max-width: calc(100vw - 2 * var(--office-space-2));
	padding: var(--office-space-2);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	box-shadow: var(--office-shadow);
}

@media (forced-colors: active) {
	.group::after {
		background: CanvasText;
	}
	.caption,
	.launcher {
		color: CanvasText;
	}
	:host([data-collapsed][data-open]) .row {
		border-color: CanvasText;
	}
}
`;function M(n,e,t){let i=n.ownerDocument.defaultView?.getComputedStyle(n).getPropertyValue(e).trim(),a=i?.endsWith("px")?parseFloat(i):NaN;return Number.isFinite(a)?a:t}var O=class extends p{static launcherEvent="office-command";static collapseEvent="office-ribbon-collapse-toggle";static styles=u(S);static watched=["label","launcher","launcher-label","launcher-disabled","icon","data-open"];observer;launcherDetail(){let n=this.getAttribute("launcher");return n?{command:n}:null}iconName(){return this.getAttribute("icon")??"grid"}connectedCallback(){super.connectedCallback(),this.observe()}disconnectedCallback(){super.disconnectedCallback(),this.observer?.disconnect()}observe(){if(this.observer?.disconnect(),!this.isConnected)return;let n=this.ownerDocument.defaultView?.ResizeObserver;n&&(this.observer??=new n(()=>this.measure()));let e=this.renderRoot.querySelector("slot");for(let t of e?.assignedElements()??[])this.observer?.observe(t);this.measure()}measure(){let n=[...this.children],e=n.filter(o=>{let s=o.matches('[mode="dropdown"]')?o:o.querySelector('[mode="dropdown"]');return s!==null&&!s.hasAttribute("data-command-large")});this.toggleAttribute("data-stack",e.length>1&&e.length===n.length);let t=n.filter(o=>o.matches('[mode="inline"]')||o.querySelector('[mode="inline"]')!==null),i=t.length>0&&e.length>1&&e.length+t.length===n.length;this.toggleAttribute("data-stack-beside",i);for(let o of n)o.toggleAttribute("data-stack-span",i&&t.includes(o));let a=Math.max(0,...n.map(o=>o.getBoundingClientRect().height));a>0&&this.toggleAttribute("data-compact-row",a<=M(this,"--office-ribbon-compact-row-max",36))}onLauncher(){if(this.hasAttribute("launcher-disabled"))return;let n=this.launcherDetail();n&&this.fire(this.constructor.launcherEvent,n)}onFace(){this.fire(this.constructor.collapseEvent,void 0)}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.getAttribute("label")??"")}render(){let n=this.getAttribute("label")??"",e=this.getAttribute("launcher-label")??`${n} options`;return d`
			<div class="group">
				<button
					class="face"
					type="button"
					aria-haspopup="true"
					aria-label=${n}
					aria-expanded=${String(this.hasAttribute("data-open"))}
					title=${n}
					@click=${this.onFace}
					>${l(this.iconName(),"face-icon")}<span>${n}</span>${l("chevronDown","chev")}</button
				>
				<div class="row">
					<slot @slotchange=${this.observe}></slot>
				</div>
				<div class="foot">
					<span class="caption">${n}</span>
					<button
						class="launcher"
						type="button"
						aria-label=${e}
						title=${e}
						?hidden=${!this.hasAttribute("launcher")}
						?disabled=${this.hasAttribute("launcher-disabled")}
						@click=${this.onLauncher}
						>${l("launcher","launcher-icon")}</button
					>
				</div>
			</div>
		`}},P=h("office-ui-ribbon-group",()=>O),T=`:host {
	display: block;
}
:host([hidden]) {
	display: none;
}
button {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	width: 100%;
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2-5) 0 var(--office-space-2);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: var(--office-font-size-sm);
	text-align: start;
	cursor: pointer;
}
button:hover:not(:disabled),
button:focus-visible {
	background: var(--office-surface);
	outline: none;
}
button:disabled {
	cursor: not-allowed;
}
button:disabled:not([aria-describedby]),
button:disabled[aria-describedby] #label,
button:disabled[aria-describedby] .check,
button:disabled[aria-describedby] svg {
	opacity: 0.5;
}
#description {
	display: block;
	max-inline-size: 32ch;
	padding-block-end: var(--office-space-1);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
	white-space: normal;
}
.check {
	width: var(--office-icon-size);
	text-align: center;
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	visibility: hidden;
}

@media (forced-colors: active) {
	button:focus-visible {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,k=class extends p{static shadowRootOptions={...w.shadowRootOptions,delegatesFocus:!0};static styles=u(T);static properties={label:{type:String},icon:{type:String},command:{type:String},description:{type:String},checked:{type:String},disabled:f};static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.description=null,this.checked=null,this.disabled=!1}attributeChangedCallback(n,e,t){super.attributeChangedCallback(n,e,t),n==="title"&&this.requestUpdate()}focus(n){this.renderRoot.querySelector("button")?.focus(n)}onClick(){!r(this.disabled)&&this.command&&this.fire("office-command",{command:this.command})}render(){let n=this.checked!==null,e=n&&this.checked!=="false";return d`
			<button
				type="button"
				tabindex="-1"
				role=${n?"menuitemcheckbox":"menuitem"}
				aria-checked=${c(n?String(e):void 0)}
				aria-labelledby=${c(this.description?"label":void 0)}
				aria-describedby=${c(this.description?"description":void 0)}
				title=${this.getAttribute("title")??""}
				?disabled=${r(this.disabled)}
				@click=${this.onClick}
			>
				<span class="check" aria-hidden="true">${e?"\u2713":""}</span>${l(this.icon)}<span>
					<span id="label">${this.label}</span>${this.description?d`<span id="description">${this.description}</span>`:""}
				</span>
			</button>
		`}},L=h("office-ui-menu-item",()=>k),D=`:host {
	display: inline-flex;
	vertical-align: middle;
}
:host([submenu]) {
	display: flex;
}
:host([submenu]) .wrap {
	width: 100%;
}
:host([submenu]) .main {
	flex: 1;
	justify-content: flex-start;
	padding-left: var(--office-space-6);
}
.wrap {
	display: inline-flex;
	align-items: stretch;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
}
:host([variant='stacked']) .wrap {
	flex-direction: column;
}
button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1);
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-1-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
	white-space: nowrap;
}
:host([variant='stacked']) .main {
	flex-direction: column;
	padding: var(--office-space-1) var(--office-space-1-5) 0;
}
/* WCAG 2.5.8: the stacked caret is a minimum-size target. Its face keeps the icon height, as in Office;
   the rest is a clear border that hangs below the control, so nothing moves. */
:host([variant='stacked']) .caret {
	/* The WCAG minimum target is the control height. */
	--_hang: calc(var(--office-control-height) - var(--office-icon-size-md));
	min-height: calc(var(--office-icon-size-md) + var(--_hang));
	margin-bottom: calc(-1 * var(--_hang));
	padding: 0 var(--office-space-1-5) var(--office-space-0);
	border-bottom: var(--_hang) solid transparent;
	background-clip: padding-box;
}
:host([variant='stacked']) .caret:is(:hover, [aria-expanded='true']) {
	background-clip: padding-box;
}
:host([variant='stacked']:not([command])) .main {
	padding-bottom: 0;
}
.wrap:hover:not(.disabled) {
	border-color: var(--office-border);
}
button:hover:not(:disabled) {
	background: var(--office-surface);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
button[aria-expanded='true'] {
	background: var(--office-surface);
}
.caret svg {
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
svg {
	width: var(--office-icon-size-ml);
	height: var(--office-icon-size-ml);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	display: none;
}
.panel {
	position: fixed;
	inset: auto;
	margin: 0;
	min-width: var(--office-menu-min-width);
	padding: var(--office-space-1);
	box-sizing: border-box;
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
}
.panel[hidden] {
	display: none;
}

@media (forced-colors: active) {
	button {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
	}
	.panel {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
}
`;function x(n){for(let e=n.parentElement;e;e=e.parentElement)if(e instanceof $)return e}var $=class g extends p{static styles=u(D);static properties={label:{type:String},icon:{type:String},command:{type:String,reflect:!0},keyshortcuts:{type:String},disabled:f,mainDisabled:{attribute:"main-disabled",...f},submenu:f,iconOnly:{attribute:"icon-only",...f},open:{state:!0}};outside;static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.keyshortcuts=null,this.disabled=!1,this.mainDisabled=!1,this.submenu=!1,this.iconOnly=!1,this.open=!1,this.addEventListener("office-command",e=>{e.target!==this&&this.hide(!0)})}attributeChangedCallback(e,t,i){super.attributeChangedCallback(e,t,i),e==="title"&&this.requestUpdate()}disconnectedCallback(){super.disconnectedCallback(),this.hide(!1)}get panel(){return this.renderRoot.querySelector(".panel")}get split(){return this.command!==null}get nativePopover(){return typeof(this.panel??HTMLElement.prototype).showPopover=="function"}items(){return[...this.querySelectorAll("*")].filter(e=>(e instanceof k||e instanceof g&&r(e.submenu)||e.hasAttribute("data-menu-item"))&&!r(e.disabled)&&!e.hidden&&x(e)===this)}focus(e){this.renderRoot.querySelector(this.split&&r(this.mainDisabled)?".caret":".main")?.focus(e)}toggle(){if(r(this.submenu)){this.show(0);return}this.open?this.hide(!0):this.show(0)}show(e){if(r(this.disabled))return;if(this.open){this.items()[e]?.focus();return}let t=x(this);for(let s of t?.items()??[])s!==this&&s instanceof g&&s.hide(!1);let i=this.panel,a=this.renderRoot.querySelector(".wrap");if(!i||!a)return;let o=a.getBoundingClientRect();i.style.left=`${Math.round(o.left)}px`,i.style.top=`${Math.round(o.bottom+2)}px`,i.hasAttribute("popover")?i.showPopover?.():(this.outside=s=>{s.composedPath().includes(this)||this.hide(!1)},this.ownerDocument.addEventListener("pointerdown",this.outside,!0)),this.open=!0,this.place(i,o),this.items()[e]?.focus()}place(e,t){let i=this.ownerDocument.defaultView,a=e.offsetWidth,o=e.offsetHeight;if(!i||!a)return;let s=i.innerWidth-a-4;if(r(this.submenu)){e.style.left=`${Math.round(Math.max(4,Math.min(t.right+2+a>i.innerWidth?t.left-a-2:t.right+2,Math.max(4,s))))}px`,e.style.top=`${Math.round(Math.max(4,Math.min(t.top,i.innerHeight-o-4)))}px`;return}let b=t.left>s?Math.max(4,t.right-a):t.left,m=t.bottom+2+o>i.innerHeight&&t.top-o-2>0?t.top-o-2:t.bottom+2;e.style.left=`${Math.round(Math.min(b,Math.max(4,s)))}px`,e.style.top=`${Math.round(m)}px`}hide(e){if(!this.open)return;let t=this.panel;if(t?.hasAttribute("popover"))try{t.hidePopover?.()}catch{}this.closed(),e&&this.renderRoot.querySelector(this.split?".caret":".main")?.focus()}closed(){for(let e of this.items())e instanceof g&&e.hide(!1);this.outside&&this.ownerDocument.removeEventListener("pointerdown",this.outside,!0),this.outside=void 0,this.open=!1}onMain(){r(this.disabled)||this.split&&r(this.mainDisabled)||(this.command?this.fire("office-command",{command:this.command}):this.toggle())}onTriggerKey(e){(e.key==="ArrowDown"||r(this.submenu)&&e.key==="ArrowRight")&&!r(this.disabled)&&(e.preventDefault(),e.stopPropagation(),this.show(0))}onMenuKey(e){let t=this.items(),i=t.findIndex(o=>o===e.target||o.contains(e.target)),a=o=>{e.preventDefault(),e.stopPropagation(),t[(o+t.length)%t.length]?.focus()};e.key==="ArrowDown"?a(i+1):e.key==="ArrowUp"?a(i-1):e.key==="Home"?a(0):e.key==="End"?a(t.length-1):e.key==="Escape"||r(this.submenu)&&e.key==="ArrowLeft"?(e.preventDefault(),e.stopPropagation(),this.hide(!0)):e.key==="Tab"&&this.hide(!1)}willUpdate(){r(this.disabled)&&this.hide(!1)}render(){let{label:e,split:t,open:i}=this,a=r(this.iconOnly),o=r(this.disabled),s=this.getAttribute("title")??e,b=this.nativePopover;return d`
			<div class="wrap ${o?"disabled":""}">
				<button
					class="main"
					part="button"
					type="button"
					title=${s}
					aria-label=${c(a?e:void 0)}
					aria-keyshortcuts=${c(this.keyshortcuts||void 0)}
					aria-haspopup=${c(t?void 0:"menu")}
					role=${c(r(this.submenu)?"menuitem":void 0)}
					tabindex=${r(this.submenu)?-1:0}
					aria-expanded=${c(t?void 0:String(i))}
					?disabled=${o||t&&r(this.mainDisabled)}
					@click=${this.onMain}
					@keydown=${this.onTriggerKey}
					@pointerenter=${()=>r(this.submenu)&&this.show(-1)}
					>${l(this.icon)}<span class="text" ?hidden=${a}>${e}</span></button
				>
				<!-- Without a split command the caret is decoration on one control, not a second button. -->
				<button
					class="caret"
					part="caret"
					type="button"
					title=${t?`${e} options`:s}
					aria-label=${c(t?`${e} options`:void 0)}
					aria-hidden=${c(t?void 0:"true")}
					aria-haspopup="menu"
					aria-expanded=${String(i)}
					tabindex=${t?0:-1}
					?disabled=${o}
					@click=${()=>!o&&this.toggle()}
					@keydown=${this.onTriggerKey}
					>${l(r(this.submenu)?"chevronRight":"chevronDown","chevron")}</button
				>
			</div>
			<div
				class="panel"
				role="menu"
				popover=${c(b?"auto":void 0)}
				?hidden=${!b&&!i}
				@toggle=${m=>m.newState==="closed"&&this.closed()}
				@keydown=${this.onMenuKey}
			>
				<slot></slot>
			</div>
		`}},N=h("office-ui-menu-button",()=>$),R=`:host {
	display: inline-flex;
	flex-direction: column;
	align-items: flex-start;
	justify-content: flex-start;
	gap: var(--office-space-px);
	align-self: stretch;
}
:host([orientation='horizontal']) {
	flex-direction: row;
	align-items: center;
	gap: var(--office-space-0);
	align-self: auto;
}
::slotted(*) {
	flex-shrink: 0;
}
`,E=class extends p{static styles=u(R);render(){return d`<slot></slot>`}},U=h("office-ui-ribbon-stack",()=>E);var J="office-ribbon-add-in";function Q(n,e=[]){let t=new Set(e),i=[];for(let a of n??[])!a||typeof a.id!="string"||!a.id||t.has(a.id)||(t.add(a.id),i.push(a));return i}function j(n){let e=t=>t.flatMap(i=>[i,...e(i.items??[])]);return e(n.groups.flatMap(t=>t.commands))}function X(n,e){if(e===void 0)return;let t=j(n).find(i=>i.id===e);return t&&!t.disabled?t:void 0}export{K as a,P as b,L as c,N as d,U as e,J as f,Q as g,X as h};

import{f as i,o,s as t,x as r}from"./preview-chunk-EU6DMMPX.js";import{g as n}from"./preview-chunk-BAKEQBET.js";var a=`:host {
	display: flex;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
	background: var(--office-background);
	color: var(--office-foreground);
	font-family: var(--office-font);
	font-size: var(--office-font-size-sm);
}
:host([hidden]) {
	display: none;
}
.header {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	padding: var(--office-space-2-5) var(--office-space-2) var(--office-space-2) var(--office-space-3);
}
.title {
	flex: 1;
	min-width: 0;
	margin: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--office-font-size-lg);
	font-weight: var(--office-font-weight-bold);
}
.close {
	display: inline-grid;
	place-items: center;
	flex: none;
	width: var(--office-target-size);
	height: var(--office-target-size);
	padding: 0;
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	cursor: pointer;
}
.close:hover {
	background: var(--office-surface);
}
.close:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
.icon {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.body {
	flex: 1;
	min-height: 0;
	overflow: auto;
	padding: 0 var(--office-space-3) var(--office-space-3);
}
@media (forced-colors: active) {
	.close:focus-visible {
		outline-color: Highlight;
	}
}
`,s=class extends t{static closeEvent="office-pane-close";static styles=o(a);static properties={label:{type:String},closeLabel:{type:String,attribute:"close-label"}};constructor(){super(),this.label="",this.closeLabel=""}focusHeading(){this.renderRoot.querySelector(".title")?.focus()}willUpdate(){this.setAttribute("role","complementary"),this.setAttribute("aria-label",this.label)}render(){let e=this.closeLabel||`Close ${this.label}`;return i`<div class="header" part="header"
				><h2 class="title" tabindex="-1">${this.label}</h2
				><button
					type="button"
					class="close"
					title=${e}
					aria-label=${e}
					@click=${()=>this.fire(this.constructor.closeEvent,{})}
					>${r("close","icon")}</button
				></div
			><div class="body" part="body"><slot></slot></div>`}},d=n("office-ui-task-pane",()=>s);export{d as a};

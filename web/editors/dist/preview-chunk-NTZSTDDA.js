import{B as h}from"./preview-chunk-OWFDGXWG.js";import{f as n,j as c,o as l,s as d}from"./preview-chunk-EU6DMMPX.js";import{g as f}from"./preview-chunk-BAKEQBET.js";var g=new Set(["script","foreignobject","iframe","object","embed"]);function v(e,i){let r=e.defaultView?.DOMParser??globalThis.DOMParser;if(typeof r!="function")return null;let a=new r().parseFromString(i,"image/svg+xml"),o=a.documentElement;if(o.localName!=="svg"||a.getElementsByTagName("parsererror").length>0)return null;for(let t of Array.from(o.querySelectorAll("*"))){if(g.has(t.localName.toLowerCase())){t.remove();continue}for(let s of Array.from(t.attributes))(/^on/iu.test(s.name)||/^\s*javascript:/iu.test(s.value))&&t.removeAttribute(s.name)}for(let t of Array.from(o.attributes))(/^on/iu.test(t.name)||/^\s*javascript:/iu.test(t.value))&&o.removeAttribute(t.name);return e.importNode(o,!0)}var y=`:host {
	display: grid;
	grid-template-columns: minmax(
			calc(var(--office-space-6) * 5),
			calc(var(--office-space-4) * 10)
		) minmax(0, 1fr) minmax(calc(var(--office-space-4) * 10), calc(var(--office-space-5) * 11));
	gap: var(--office-space-3);
	min-height: calc(var(--office-space-5) * 14);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
	color: var(--office-foreground);
}
[hidden] {
	display: none !important;
}
.categories {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	padding-right: var(--office-space-2);
	border-right: var(--office-border-width) solid var(--office-border);
}
.category {
	min-height: var(--office-control-height-md);
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;
}
.category:hover {
	background: var(--office-surface);
}
.category[aria-pressed='true'] {
	background: var(--office-selected);
	border-color: var(--office-accent);
}
.layouts {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	align-content: start;
	gap: var(--office-space-2);
	max-height: calc(var(--office-space-6) * 15);
	overflow-y: auto;
	padding: var(--office-space-1);
}
.layout {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--office-space-1);
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.layout:hover {
	background: var(--office-surface);
}
.layout[aria-selected='true'] {
	border-color: var(--office-accent);
	background: var(--office-selected);
}
.tile {
	display: flex;
	align-items: center;
	justify-content: center;
	width: calc(var(--office-space-4) * 4);
	height: calc(var(--office-space-5) * 2);
	overflow: hidden;
	pointer-events: none;
}
.tile > * {
	max-width: 100%;
	max-height: 100%;
}
.name {
	font-size: var(--office-font-size-2xs);
	line-height: 1.2;
	text-align: center;
}
.details {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
	min-width: 0;
}
.preview {
	display: flex;
	align-items: center;
	justify-content: center;
	aspect-ratio: 200 / 125;
	overflow: hidden;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
}
.preview > * {
	max-width: 100%;
	max-height: 100%;
}
.title {
	margin: 0;
	font-size: var(--office-font-size);
	font-weight: 600;
}
.description {
	margin: 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
.items {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
}
.items > span {
	font-size: var(--office-font-size-sm);
	color: var(--office-muted-foreground);
}
textarea {
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
	resize: vertical;
}
button:focus-visible,
textarea:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: 0;
}
@media (max-width: 40em) {
	:host {
		grid-template-columns: minmax(0, 1fr);
	}
	.categories {
		flex-direction: row;
		flex-wrap: wrap;
		padding-right: 0;
		border-right: 0;
	}
}
@media (forced-colors: active) {
	.category[aria-pressed='true'],
	.layout[aria-selected='true'] {
		border-color: Highlight;
		outline: var(--office-focus-width) solid Highlight;
	}
}
`,u={categories:"SmartArt categories",layouts:"SmartArt layouts",items:"Items (one per line)"},b={width:64,height:40},w={width:200,height:125},p=3,x=(e,i)=>e.length===i.length&&e.every((r,a)=>r===i[a]),k=class extends d{static styles=l(y);static properties={itemsEditor:{type:Boolean,attribute:"items-editor"},accent:{type:String}};categoryList=[];layoutList=[];text=u;draw;shown="";choice={layout:"",items:[]};previews=new Map;constructor(){super(),this.itemsEditor=!1,this.accent=null}get categories(){return this.categoryList}set categories(e){this.categoryList=e,e.some(i=>i.id===this.shown)||this.showCategory(e[0]?.id),this.requestUpdate("categories")}get layouts(){return this.layoutList}set layouts(e){this.layoutList=e,this.previews.clear(),e.some(i=>i.id===this.choice.layout)||this.showCategory(this.shown),this.requestUpdate("layouts")}get labels(){return this.text}set labels(e){this.text={...u,...e},this.requestUpdate("labels")}get drawPreview(){return this.draw}set drawPreview(e){this.draw=e,this.previews.clear(),this.requestUpdate("drawPreview")}get category(){return this.shown}set category(e){this.showCategory(e),this.requestUpdate("category")}get value(){let e=this.choice.items.map(i=>i.trim()).filter(Boolean);return{layout:this.choice.layout,items:e}}set value(e){this.choice={layout:e.layout,items:[...e.items]};let i=this.layoutList.find(r=>r.id===e.layout);i&&(this.shown=i.category),this.requestUpdate("value")}showCategory(e){if(this.shown=e??"",this.layoutList.find(a=>a.id===this.choice.layout)?.category===this.shown)return;let r=this.layoutList.find(a=>a.category===this.shown);this.choice={layout:r?.id??"",items:[...r?.defaultItems??[]]}}pick(e){let i=this.layoutList.find(a=>a.id===this.choice.layout),r=i&&!x(this.choice.items,i.defaultItems??[]);this.choice={layout:e.id,items:r?this.choice.items:[...e.defaultItems??[]]},this.requestUpdate("value"),this.fire("office-smartart-change",this.value)}chooseCategory(e){let i=this.choice.layout;this.showCategory(e),this.requestUpdate("category"),this.choice.layout!==i&&this.fire("office-smartart-change",this.value)}visible(){return this.layoutList.filter(e=>e.category===this.shown)}onTileKey(e,i){let r=this.visible(),a={ArrowRight:1,ArrowLeft:-1,ArrowDown:p,ArrowUp:-p},o;if(e.key in a)o=Math.min(r.length-1,Math.max(0,i+a[e.key]));else if(e.key==="Home")o=0;else if(e.key==="End")o=r.length-1;else if(e.key==="Enter"){e.preventDefault(),this.fire("office-smartart-activate",this.value);return}let t=o===void 0?void 0:r[o];t&&(e.preventDefault(),this.pick(t),[...this.renderRoot.querySelectorAll("[data-layout]")].find(s=>s.dataset.layout===t.id)?.focus())}preview(e,i){let r=`${i?"t":"p"}:${e.id}`;if(this.previews.has(r))return this.previews.get(r)??null;let a=i?b:w,o;try{o=this.draw?.(e,a,i)}catch{o=void 0}let t=o??h(e.family??e.category,this.accent??void 0,a),s=typeof t=="string"?v(this.ownerDocument,t):t;return this.previews.set(r,s),s}render(){let e=this.text,i=this.visible(),r=this.layoutList.find(t=>t.id===this.choice.layout),a=this.categoryList.find(t=>t.id===this.shown),o=i.some(t=>t.id===this.choice.layout)?this.choice.layout:i[0]?.id;return n`<nav class="categories" aria-label=${e.categories}
				>${this.categoryList.map(t=>n`<button
							type="button"
							class="category"
							data-category=${t.id}
							aria-pressed=${t.id===this.shown?"true":"false"}
							@click=${()=>this.chooseCategory(t.id)}
							>${t.label}</button
						>`)}</nav
			><div class="layouts" role="listbox" aria-label=${e.layouts}
				>${i.map((t,s)=>n`<button
							type="button"
							class="layout"
							role="option"
							data-layout=${t.id}
							title=${t.label}
							aria-selected=${t.id===this.choice.layout?"true":"false"}
							tabindex=${t.id===o?"0":"-1"}
							@click=${()=>this.pick(t)}
							@dblclick=${()=>{this.pick(t),this.fire("office-smartart-activate",this.value)}}
							@keydown=${m=>this.onTileKey(m,s)}
							><span class="tile" aria-hidden="true">${this.preview(t,!0)??c}</span
							><span class="name">${t.label}</span></button
						>`)}</div
			><div class="details" aria-live="polite"
				>${r?n`<div class="preview" aria-hidden="true"
									>${this.preview(r,!1)??c}</div
								><h3 class="title">${r.label}</h3
								>${a?.description?n`<p class="description">${a.description}</p>`:c}`:c}${this.itemsEditor?n`<label class="items"
								><span>${e.items}</span
								><textarea
									data-key="items"
									rows="5"
									aria-label=${e.items}
									.value=${this.choice.items.join(`
`)}
									@input=${t=>{let s=t.target.value;this.choice={...this.choice,items:s.split(`
`)},this.fire("office-smartart-change",this.value)}}
								></textarea>
							</label>`:c}</div
			>`}},S=f("office-ui-smartart-picker",()=>k);export{v as a,S as b};

import{ba as N,ga as P,ha as O,ia as W,na as T,oa as I}from"./preview-chunk-7YK6MFSF.js";import"./preview-chunk-ST3NLODB.js";import"./preview-chunk-OWFDGXWG.js";import"./preview-chunk-AECDAQCW.js";import{b as q}from"./preview-chunk-EQVHTGOM.js";import"./preview-chunk-U2RVSPDR.js";import"./preview-chunk-CR3IRERK.js";import"./preview-chunk-U2XI3V3V.js";import{h as L}from"./preview-chunk-PH2CX6UY.js";import{a as B}from"./preview-chunk-W2XOUQ5U.js";import"./preview-chunk-IJ72N7GX.js";import"./preview-chunk-C2WOVUUG.js";import"./preview-chunk-QCVK2LNP.js";import{f,j as R}from"./preview-chunk-EU6DMMPX.js";import"./preview-chunk-BAKEQBET.js";import"./preview-chunk-JFTQD4AD.js";import"./preview-chunk-DQ5TQDKP.js";import"./preview-chunk-H35CNJRY.js";import"./preview-chunk-O5VOBORR.js";import"./preview-chunk-BCNFCFZZ.js";import"./preview-chunk-LVL34AU3.js";import"./preview-chunk-VCJ7WI46.js";import"./preview-chunk-DW5KZPJS.js";import"./preview-chunk-KOZNFANU.js";import"./preview-chunk-Q75IIRCB.js";import"./preview-chunk-SM7OC3DZ.js";import{a as M,b as G,c as w}from"./preview-chunk-F5QOGE66.js";import"./preview-chunk-YXANNGOF.js";import"./preview-chunk-PM7PEVZR.js";import"./preview-chunk-UKZYABZI.js";import"./preview-chunk-XCSEZWFL.js";import"./preview-chunk-GMPHPP7J.js";import"./preview-chunk-UG5XTST6.js";import"./preview-chunk-CTVTA7RR.js";import"./preview-chunk-JX6PMCVB.js";import"./preview-chunk-7U7TZDKK.js";import"./preview-chunk-SI3BWBEK.js";import"./preview-chunk-MWRDFFRH.js";import"./preview-chunk-TSS73DB2.js";import"./preview-chunk-5UGVFGJT.js";import"./preview-chunk-J7OTS4YK.js";import"./preview-chunk-UGVZTI3H.js";import"./preview-chunk-SJOB5V2H.js";import"./preview-chunk-NTMXCSLE.js";import"./preview-chunk-7T3MATRA.js";import"./preview-chunk-QS3MZM4E.js";import"./preview-chunk-Z256SH7O.js";import"./preview-chunk-MNBCOU72.js";import"./preview-chunk-KR5AQFFM.js";import"./preview-chunk-OVPG3SGY.js";import"./preview-chunk-EF6V57KT.js";function E(r,o,d){return{element:r&&o?{type:"shape",id:r.id,x:o.x,y:o.y,width:o.width,height:o.height,shapeType:o.shapeType??"rect",text:r.text,textStyle:{color:r.style?.fontColor??o.fontColor},textSegments:o.textSegments?.length?o.textSegments:[{text:r.text,style:{color:r.style?.fontColor??o.fontColor}}],shapeStyle:{fillColor:r.style?.fillColor??o.fillColor,strokeColor:r.style?.lineColor??o.strokeColor,strokeWidth:o.strokeWidth,fillOpacity:o.fillOpacity}}:null,...d&&{themeColorMap:d}}}function z(r){return{id:"cropToShape",labelKey:"pptx.mediaRibbon.changeShape",label:"Change Shape",sections:O(r),disabled:r===void 0}}function U(r,o,d){let s=I(r,o,d);if(s?.kind!=="element")return;let e=s.patch;if(r==="wordArtStyles")return{style:{fontColor:e.textStyle?.color},drawing:{fontColor:e.textStyle?.color,textSegments:e.textSegments?.map(i=>({...i,style:{...i.style,runPropertiesXml:void 0}})),text3d:e.textStyle?.text3d}};let p=e.shapeStyle;if(!p)return;let m=p.fillMode==="none"?void 0:p.fillColor,x=p.strokeColor==="transparent"?"none":p.strokeColor,h=e.textSegments?.find(i=>!i.isParagraphBreak)?.style.color;return{style:{fillColor:m,lineColor:x==="none"?void 0:x,...h&&{fontColor:h}},drawing:{fillColor:m,fillNone:p.fillMode==="none",fillOpacity:p.fillOpacity,fillGradientStops:p.fillGradientStops,fillGradientType:p.fillGradientType,fillGradientAngle:p.fillGradientAngle,fillPatternPreset:void 0,fillBlipEmbedId:void 0,fillImageUrl:void 0,pictureFill:void 0,strokeColor:x,strokeWidth:p.strokeWidth===void 0?void 0:p.strokeWidth*.75,...h&&{fontColor:h,textSegments:e.textSegments}}}}function _(r,o,d){let{text:s,patch:e,command:p,number:m,toggle:x,color:h}=o,i=d.smartArtData,S=r.nodeIds.flatMap(t=>i?.nodes.find(l=>l.id===t)??[]),F=i?.drawingShapes??[],D=S.map(t=>F[M(F,i?.nodes??[],t.id)]),A=S[0],C=D[0],c=S.length?void 0:s("pptx.mediaRibbon.node","Select a SmartArt node on the slide."),a=S.length&&D.every(Boolean)?void 0:s("pptx.mediaRibbon.nodeGeometryUnavailable","The selected node has no editable drawing shape."),$=t=>{if(!i||a)return;let l=i.drawingShapes;for(let{id:n}of S)l=G(l,i.nodes,n,t);e({smartArtData:{...i,drawingShapes:l,drawingDirty:!0}})},u=t=>{if(!i||!S.length)return;let l=S.reduce((n,{id:y})=>w(n,y,t),i);e({smartArtData:l})},b=(t,l,n,y)=>{let v=c??a;return f`<pptx-ui-ribbon-gallery
			data-ribbon-control=${`${r.group}.${t}`}
			mode=${n}
			.descriptor=${{...l,disabled:l.disabled||!!v,disabledReason:v}}
			.translateLabel=${r.state.translate}
			.disabled=${!o.available}
			@gallery-pick=${({detail:k})=>{o.available&&!v&&y(k.itemId)}}
		></pptx-ui-ribbon-gallery>`},g=t=>b("gallery",T(t,E(A,C,i?.pictureScheme)),"inline",l=>{if(!i||a)return;let n=i;for(let[y,v]of S.entries()){let k=U(t,l,E(v,D[y],i.pictureScheme));k&&(n=w(n,v.id,k.style),n={...n,drawingShapes:G(n.drawingShapes,n.nodes,v.id,j=>({...j,...k.drawing}))})}n!==i&&e({smartArtData:n})});switch(r.group){case"smartArtFormat.shapes":{let t=l=>$(n=>{let y=Math.max(1,Math.min(9600,n.width*l)),v=Math.max(1,Math.min(9600,n.height*l));return{...n,width:y,height:v,x:n.x+(n.width-y)/2,y:n.y+(n.height-v)/2}});return f`${b("shape",z(C?C.shapeType??"rect":void 0),"dropdown",l=>{let n=N(l);n?.action.kind!=="shape"&&n?.action.kind!=="actionButton"||$(y=>({...y,shapeType:l,shapeAdjustments:void 0,customGeometryRawData:void 0,customGeometryPaths:void 0,pathData:void 0}))})}
			${p("larger",s("pptx.mediaRibbon.larger","Larger"),()=>t(1.15),a)}
			${p("smaller",s("pptx.mediaRibbon.smaller","Smaller"),()=>t(1/1.15),a)}`}case"smartArtFormat.shapeStyles":return f`${g("shapeStyles")}
			${h("fill",s("pptx.drawing.shapeFill","Shape Fill"),A?.style?.fillColor??C?.fillColor??"#4472c4",t=>u({fillColor:t}),c)}
			${h("border",s("pptx.drawing.shapeOutline","Shape Outline"),A?.style?.lineColor??C?.strokeColor??"#000000",t=>u({lineColor:t}),c)}`;case"smartArtFormat.wordArtStyles":return f`${g("wordArtStyles")}
			${h("color",s("pptx.text.fontColor","Font Color"),A?.style?.fontColor??C?.fontColor??"#000000",t=>u({fontColor:t}),c)}
			${x("bold",s("pptx.ribbon.bold","Bold"),S.length>0&&S.every(t=>t.style?.bold===!0),t=>u({bold:t}),c)}
			${x("italic",s("pptx.ribbon.italic","Italic"),S.length>0&&S.every(t=>t.style?.italic===!0),t=>u({italic:t}),c)}`;case"smartArtFormat.size":return f`${m("width",s("pptx.arrange.width","Width"),C?.width??0,1,9600,"any",t=>$(l=>({...l,width:t})),a)}
			${m("height",s("pptx.arrange.height","Height"),C?.height??0,1,9600,"any",t=>$(l=>({...l,height:t})),a)}`;default:return R}}function H(r,o,d){let s={element:d,selectedSmartArtNodeId:r.nodeIds.at(-1)??null};return W.map(([e,p])=>{let m=T(p,s);return f`<pptx-ui-ribbon-gallery
			data-ribbon-control=${`${r.group}.${e}`}
			mode="dropdown"
			.descriptor=${m}
			.translateLabel=${r.state.translate}
			.disabled=${!o.available}
			@gallery-pick=${()=>{let x=I(p,"run",s);x?.kind==="element"&&o.patch(x.patch)}}
		></pptx-ui-ribbon-gallery>`})}function K(r){let{group:o,state:d}=r,s=d.element,e=!!(d.editable&&s&&B(s,"select")),p=(c,a)=>L(d.translate,c,a),m=p("pptx.mediaRibbon.unavailable","Select an editable object."),x=c=>{e&&s&&d.patch(s.id,c)},h=c=>`${o}.${c}`,i=c=>c??(e?R:m);return{text:p,unavailable:m,patch:x,command:(c,a,$,u)=>f`<pptx-ui-ribbon-command
			data-ribbon-control=${h(c)}
			label=${a}
			title=${u??(e?a:m)}
			aria-description=${i(u)}
			?disabled=${!e||!!u}
			compact
			@command-request=${()=>{e&&!u&&$()}}
		></pptx-ui-ribbon-command>`,number:(c,a,$,u,b,g,t,l)=>f`<label
			class="contextual-number"
			data-ribbon-control=${h(c)}
			title=${l??(e?a:m)}
			aria-description=${i(l)}
			>${a}
			<input
				aria-label=${a}
				aria-description=${i(l)}
				type="number"
				min=${u}
				max=${b}
				step=${g}
				.value=${String(Number.isFinite($)?Number($.toFixed(3)):0)}
				?disabled=${!e||!!l}
				@change=${n=>{let y=n.currentTarget;e&&!l&&y.validity.valid&&Number.isFinite(y.valueAsNumber)&&t(y.valueAsNumber)}}
			/>
		</label>`,toggle:(c,a,$,u,b)=>f`<pptx-ui-ribbon-toggle
			data-ribbon-control=${h(c)}
			label=${a}
			title=${b??(e?a:m)}
			aria-description=${i(b)}
			.checked=${$}
			?disabled=${!e||!!b}
			@toggle-request=${({detail:g})=>{e&&!b&&u(g.checked)}}
		></pptx-ui-ribbon-toggle>`,select:(c,a,$,u,b,g)=>f`<label
			data-ribbon-control=${h(c)}
			title=${g??(e?a:m)}
			aria-description=${i(g)}
			>${a}
			<pptx-ui-select
				aria-label=${a}
				aria-description=${i(g)}
				.value=${$}
				.disabled=${!e||!!g}
				@change=${t=>{e&&!g&&b(t.currentTarget.value)}}
			>
				${u.map(([t,l])=>f`<option value=${t}>${l}</option>`)}
			</pptx-ui-select></label
		>`,color:(c,a,$,u,b)=>f`<label
			class="contextual-color"
			data-ribbon-control=${h(c)}
			title=${b??(e?a:m)}
			aria-description=${i(b)}
			><input
				type="color"
				aria-label=${a}
				aria-description=${i(b)}
				.value=${/^#[0-9a-f]{6}$/iu.test($)?$:"#000000"}
				?disabled=${!e||!!b}
				@change=${g=>{e&&!b&&u(g.currentTarget.value)}}
			/>${a}
		</label>`,available:e}}function tt(r){let o=r.state.element,d=K(r);if(r.group==="shapeFormat.arrange"&&o){let{text:e,command:p,patch:m,unavailable:x}=d,h=B(o,"rotate")?void 0:x,i=r.state.selectionPane;return f`<div class="contextual-fields">
			${p("rotateRight",e("pptx.pictureFormat.rotateRight","Rotate Right 90\xB0"),()=>m(P(o,!0)),h)}
			${p("rotateLeft",e("pptx.pictureFormat.rotateLeft","Rotate Left 90\xB0"),()=>m(P(o,!1)),h)}
			${i?p("selectionPane",e("pptx.selectionPane.title","Selection Pane"),i):R}
		</div>`}let s=o?.type==="media"?q(r,d,o):o?.type==="smartArt"?r.group==="smartArtDesign.createGraphic"?H(r,d,o):_(r,d,o):R;return f`<div class="contextual-fields">${s}</div>`}export{tt as renderContextualControls};

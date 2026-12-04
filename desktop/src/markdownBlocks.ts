import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm);
const target = 4096;
export type TextBlock = {offset:number; text:string};

/** Fast path for one ordinary, unindented fenced block, including its unfinished stream. */
export function plainFence(text:string) {
  if(text.length<8192)return;
  const opening=/^(`{3,}|~{3,})([\w+-]*)[ \t]*\r?\n/.exec(text);
  if(!opening)return;
  const body=text.slice(opening[0].length);
  const marker=opening[1];
  const closing=new RegExp('^ {0,3}'+marker[0]+'{'+marker.length+',}[ \\t]*\\r?$','m').exec(body);
  if(closing && body.slice(closing.index+closing[0].length).trim())return;
  const source=(closing ? body.slice(0,closing.index) : body).replace(/\r\n?/g,'\n').replace(/\n?$/,'\n');
  return {source,markdown:opening[0]+'snippet\n'+(closing?marker:'')};
}

type SyntaxNode = {type:string; children?:readonly SyntaxNode[]};
function hasDefinition(node:SyntaxNode):boolean {
  return node.type==='definition' || node.type==='footnoteDefinition' || Boolean(node.children?.some(hasDefinition));
}

/** Split only between top-level syntax nodes. A growing list/fence/table keeps its opening block. */
export class MarkdownBlocks {
  private prefix:TextBlock[]=[];
  private previous='';
  private checked=0;
  private sharedDefinitions=false;

  read(text:string, streaming=false):TextBlock[] {
    if(!text.startsWith(this.previous) || (this.sharedDefinitions && !streaming)) {
      this.prefix=[];this.checked=0;this.sharedDefinitions=false;
    }
    this.previous=text;
    if(this.sharedDefinitions)return [{offset:0,text}];
    const last=this.prefix.at(-1);
    let start=last ? last.offset+last.text.length : 0;
    const tail=text.slice(start);
    const split=tail.length>target*2 && text.length-this.checked>=target;
    // While streaming, inspect syntax at the same cadence as splitting. The final
    // pass also resolves a definition completed by the last few characters.
    if(split || (!streaming && last)) {
      this.checked=text.length;
      const base=start;
      if(plainFence(tail))return [...this.prefix,{offset:start,text:tail}];
      const plain=/^[\p{L}\p{N}\p{Z}\r\n，。！？、；：]+$/u.test(tail) && !/\n[ \t]/.test(tail);
      const tree=plain ? undefined : parser.parse(tail);
      if(tree && tail.includes(']:') && hasDefinition(tree)) {
        this.sharedDefinitions=true;
        return [{offset:0,text}];
      }
      const cut=(offset:number,force=false)=>{
        const end=base+offset;
        if(end>start && (force || end-start>=target)) {
          this.prefix.push({offset:start,text:text.slice(start,end)});
          start=end;
        }
      };
      if(tree) {
        let afterLongCode=false;
        for(const node of tree.children) {
          const position=node.position!;
          const longCode=node.type==='code' && position.end.offset!-position.start.offset!>=8192;
          cut(position.start.offset!,longCode || afterLongCode);
          afterLongCode=longCode;
        }
      } else {
        for(const match of tail.matchAll(/\n\n+(?=\S)/g))cut(match.index+match[0].length);
      }
    }
    return [...this.prefix,{offset:start,text:text.slice(start)}];
  }
}

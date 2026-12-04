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

/** Split only between top-level syntax nodes. A growing list/fence/table keeps its opening block. */
export class MarkdownBlocks {
  private prefix:TextBlock[]=[];
  private previous='';
  private checked=0;
  private sharedDefinitions=false;

  read(text:string):TextBlock[] {
    const appended=text.startsWith(this.previous);
    if(!appended) {this.prefix=[];this.checked=0;this.sharedDefinitions=false;}
    // Definitions anywhere in a document can resolve earlier inline references or footnotes.
    if(!this.sharedDefinitions) this.sharedDefinitions=/\]:/.test(text.slice(appended?Math.max(0,this.previous.length-2):0));
    this.previous=text;
    if(this.sharedDefinitions)return [{offset:0,text}];
    const last=this.prefix.at(-1);
    let start=last ? last.offset+last.text.length : 0;
    if(text.length-start>target*2 && text.length-this.checked>=target) {
      this.checked=text.length;
      const tail=text.slice(start),base=start;
      // Plain paragraphs are common in long transcripts and have no nested syntax.
      if(plainFence(tail)!==undefined)return [...this.prefix,{offset:start,text:tail}];
      const offsets: Iterable<number> = /^[\p{L}\p{N}\p{Z}\r\n，。！？、；：]+$/u.test(tail) && !/\n[ \t]/.test(tail)
        ? Array.from(tail.matchAll(/\n\n+(?=\S)/g),m=>m.index+m[0].length)
        : parser.parse(tail).children.map(node=>node.position!.start.offset!);
      for(const offset of offsets) if(base+offset-start>=target) {
        this.prefix.push({offset:start,text:text.slice(start,base+offset)});
        start=base+offset;
      }
    }
    return [...this.prefix,{offset:start,text:text.slice(start)}];
  }
}

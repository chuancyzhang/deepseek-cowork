export type Grid = {name:string;columns:string[];rows:string[][]};
export type View = {title:string;kind:'list'|'cards'|'summary';field:string;why:string;cost:string};
export type Filter = {column:string;op:'has'|'eq'|'gt'|'lt';value:string};
export type Board = {title:string;goal?:string;options:View[];columns:string[];file?:string;sample?:string[][];filter?:Filter;at:number};
export type Study = Omit<Grid,'name'> & {goal:string;options:View[];rules:string[];questions:string[];advice:string[]};
export function availableRows(grid:Grid,filter?:Filter){
  if(!filter?.value)return grid.rows;
  const index=grid.columns.indexOf(filter.column);
  if(index<0)return [];
  const query=filter.value.trim().toLowerCase();
  return grid.rows.filter(row=>{
    const cell=row[index].trim().toLowerCase();
    if(filter.op==='has')return cell.includes(query);
    if(filter.op==='eq')return cell===query;
    if(!cell||!Number.isFinite(Number(cell))||!Number.isFinite(Number(query)))return false;
    return filter.op==='gt'?Number(cell)>Number(query):Number(cell)<Number(query);
  });
}

export function boardIssues(views:View[],filter?:Filter){
  const issues:string[]=[];
  if(views.some((v,i)=>views.slice(0,i).some(o=>o.kind===v.kind&&o.field===v.field)))
    issues.push('有两个视图采用相同的方式和字段。保留一个就能看到相同内容。');
  if(filter?.value&&['gt','lt'].includes(filter.op)&&!Number.isFinite(Number(filter.value)))
    issues.push('大于或小于需要填写数字。');
  return issues;
}

export function boardChanges(grid:Grid,old:Filter|undefined,next:Filter|undefined){
  const before=new Set(availableRows(grid,old)), after=new Set(availableRows(grid,next));
  return grid.rows.filter(row=>before.has(row)!==after.has(row)).map(row=>({
    row,change:before.has(row)?'不再显示':'新增显示',
  }));
}

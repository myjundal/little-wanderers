import {createHash} from 'node:crypto';
import {validDate} from '@/lib/ceo/dates';
/** Bounded RFC4180-style parser. Values are text only; formulas are never evaluated. */
export function parseCsv(text:string){
 if(text.length>2000000)throw new Error('Statement exceeds import limit.');
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=ch;continue;}
  if(ch==='"'){if(cell||closed)throw new Error('Invalid quoted CSV field.');quoted=true;continue;}
  if(ch===','||ch==='\n'||ch==='\r'){
   row.push(cell);cell='';closed=false;
   if(ch!==','){if(ch==='\r'&&text[i+1]==='\n')i++;if(row.some(v=>v!==''))rows.push(row);row=[];if(rows.length>20000)throw new Error('Statement row limit exceeded.');}
  }else{if(closed)throw new Error('Unexpected CSV content after quote.');cell+=ch;}
 }
 if(quoted)throw new Error('Incomplete quoted CSV field.');row.push(cell);if(row.some(v=>v!==''))rows.push(row);
 if(!rows.length)return [];
 rows[0][0]=rows[0][0].replace(/^\uFEFF/,'');
 const headers=rows.shift()!;if(new Set(headers).size!==headers.length||headers.some(h=>!h.trim()))throw new Error('CSV headers must be unique and nonempty.');
 return rows.map(r=>{if(r.length!==headers.length)throw new Error('CSV row width mismatch.');return Object.fromEntries(headers.map((h,i)=>[h,r[i]]));});
}
export function decimalCents(input:string){
 const value=input.trim();if(!/^-?\d+(?:\.\d{1,2})?$/.test(value))throw new Error('Use exact decimal USD amounts, without currency symbols or thousands separators.');
 const negative=value.startsWith('-'),[whole,decimal='']=value.replace(/^-/,'').split('.');const result=BigInt(whole)*BigInt(100)+BigInt(decimal.padEnd(2,'0'));
 if(result>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Amount exceeds safe import limit.');return Number(negative?-result:result);
}
export function stageStatement(text:string,sourceRef:string,kind:'bank'|'credit_card',mapping:{date:string;amount:string;external_id:string|null;positive_is:'inflow'|'outflow'}){
 const rows=parseCsv(text),hash=createHash('sha256').update(text).digest('hex'),seen=new Set<string>();
 return {source_sha256:hash,kind,rows:rows.map((row,i)=>{
  const date=row[mapping.date];if(!validDate(date))throw new Error('Map a normalized ISO business date column; no locale/date guessing.');
  if(!(mapping.amount in row))throw new Error('Amount column unavailable.');
  const cents=decimalCents(row[mapping.amount])*(mapping.positive_is==='inflow'?1:-1),external=mapping.external_id?row[mapping.external_id]:null;
  if(mapping.external_id&&!external)throw new Error('Mapped transaction identity is missing.');
  if(external&&seen.has(external))throw new Error('Duplicate provider transaction identity.');if(external)seen.add(external);
  return {row_id:`${hash.slice(0,16)}:${i+1}`,source_ref:sourceRef,date,signed_cents:cents,external_id:external,classification:null,issues:['CLASSIFICATION_AND_MATCH_REQUIRED',...(!external?['CROSS_FILE_IDENTITY_UNAVAILABLE']:[])]};
 })};
}

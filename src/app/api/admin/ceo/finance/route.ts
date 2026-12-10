import {z} from 'zod';
import {requireRevenueContext} from '@/lib/revenue-access';
import {dateKey,lastClosedPeriod,validDate} from '@/lib/ceo/dates';
import {financialReport} from '@/lib/ceo/finance/report';
import {loadFinanceRevision,saveFinanceRevision} from '@/lib/ceo/finance/store';
import {formatFinancial,reportFilename} from '@/lib/ceo/finance/export';
import {periodSchema} from '@/lib/ceo/validation';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'};
async function access(){const c=await requireRevenueContext();if(!c.ok)return c;if(process.env.CEO_COMMAND_CENTER_ENABLED!=='true')return {ok:false as const,response:Response.json({ok:false},{status:503,headers})};return c;}
const query=z.object({start:z.string().refine(validDate).optional(),end:z.string().refine(validDate).optional(),revision:z.coerce.number().int().positive().optional(),format:z.enum(['json','md','csv']).optional()}).strict();
export async function GET(req:Request){
 const context=await access();if(!context.ok)return context.response;
 try{const p=query.safeParse(Object.fromEntries(new URL(req.url).searchParams));if(!p.success)return Response.json({ok:false,error:'날짜 또는 형식을 확인하세요.'},{status:400,headers});
  const period=p.data.start&&p.data.end?{start:p.data.start,end:p.data.end}:lastClosedPeriod('monthly',new Date());
  if((!!p.data.start!==!!p.data.end)||!periodSchema.safeParse(period).success||period.end>=dateKey(new Date()))return Response.json({ok:false,error:'완료된 보고기간을 선택하세요.'},{status:400,headers});
  const snapshot=await loadFinanceRevision(context.admin,p.data.revision),report=financialReport(snapshot.dataset,period,new Date().toISOString());
  if(p.data.format)return new Response(formatFinancial(report,p.data.format),{headers:{...headers,'Content-Type':p.data.format==='json'?'application/json':p.data.format==='csv'?'text/csv; charset=utf-8':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="${reportFilename(report,p.data.format)}"`}});
  return Response.json({ok:true,report,revision:snapshot.revision,content_hash:snapshot.content_hash,import_enabled:process.env.CEO_COMMAND_CENTER_WRITES_ENABLED==='true'},{headers});
 }catch{return Response.json({ok:false,error:'비공개 재무자료를 불러올 수 없습니다. 저장소와 대사 상태를 확인하세요.'},{status:503,headers});}
}
export async function POST(req:Request){
 const context=await access();if(!context.ok)return context.response;
 if(process.env.CEO_COMMAND_CENTER_WRITES_ENABLED!=='true'||req.headers.get('origin')!==new URL(req.url).origin)return Response.json({ok:false,error:'재무 입력은 승인된 로컬·스테이징 환경에서만 허용됩니다.'},{status:403,headers});
 try{const raw=await req.text();if(raw.length>2000000)return Response.json({ok:false,error:'입력 용량을 초과했습니다.'},{status:413,headers});
  const input=z.object({parent_hash:z.string().regex(/^[a-f0-9]{64}$/).nullable(),dataset:z.unknown()}).strict().safeParse(JSON.parse(raw));
  if(!input.success)return Response.json({ok:false,error:'입력 형식을 확인하세요.'},{status:400,headers});
  const result=await saveFinanceRevision(context.admin,input.data.dataset,input.data.parent_hash);
  return Response.json({ok:true,...result},{headers});
 }catch{return Response.json({ok:false,error:'검증 실패 또는 버전 충돌입니다. 확정 분개는 취소 분개와 새 분개로 정정하세요.'},{status:409,headers});}
}

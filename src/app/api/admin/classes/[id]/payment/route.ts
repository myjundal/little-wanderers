import { requireStaffContext } from '@/lib/authz';
import { classCheckoutRequest, readClassCheckout, reconcileClassCheckout, validCheckoutId } from '@/lib/class-checkout';
import { readClassCounterRegistration, startClassCounterPos, reconcileClassCounterPos, resetClassCounterPos } from '@/lib/class-counter-pos';
import { isSameOriginRequest } from '@/lib/request-origin';
export const dynamic='force-dynamic';
export const maxDuration=60;
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
export async function POST(req:Request,{params}:{params:Promise<{id:string}>}) {
  const context=await requireStaffContext();if(!context.ok)return context.response;
  if(!isSameOriginRequest(req))return reply({ok:false,error:'Invalid request origin.'},403);
  try {
    const {id}=await params,body=await req.json();
    if(!validCheckoutId(id)||!validCheckoutId(body.registration_id)||!['start','status','reset'].includes(body.mode))return reply({ok:false,error:'Choose a valid class payment.'},400);
    const reg=await readClassCounterRegistration(context.admin,id,body.registration_id);
    if(['scheduled','attended'].includes(reg.status))return reply({ok:true,status:'paid'});
    if(body.mode==='start')return reply({ok:true,...await startClassCounterPos(context.admin,{classId:id,registrationId:reg.id,userId:context.user.id,role:context.role})});
    const attempt=await readClassCheckout(context.admin,reg.household_id);
    if(!attempt)return reply({ok:true,status:'unpaid'});
    const expected=classCheckoutRequest({person_id:reg.person_id,items:[{class_id:id}]});
    if(JSON.stringify(classCheckoutRequest(attempt.payload.request))!==JSON.stringify(expected))return reply({ok:false,error:'This family has another class checkout. Finish that payment first.'},409);
    const settled=body.mode==='reset'?await resetClassCounterPos(context.admin,attempt,context.user.id,body.confirm_no_payment===true)
      :attempt.payload.counter_pos?await reconcileClassCounterPos(context.admin,attempt):await reconcileClassCheckout(context.admin,attempt);
    return reply({ok:true,status:settled.status==='completed'?'paid':settled.status==='cancelled'?'unpaid':settled.status==='needs_review'?'review':'pending'});
  } catch(error){return reply({ok:false,error:error instanceof Error?error.message:'Unable to verify Square payment. Refresh before charging again.'},409);}
}

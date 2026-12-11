import {randomUUID} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import {dateKey,shiftDay} from '@/lib/ceo/dates';
import {PrivateDriveClient,DriveFailure} from '@/lib/ceo/drive-client';
import {driveSettings,commitPayloads} from '@/lib/ceo/delivery';

/** Real scheduled transport test, synthetic business inputs, separate selected Drive destination. */
export async function scheduledStagingTest(admin:SupabaseClient,client?:PrivateDriveClient){
 if(process.env.CEO_REPORT_STAGING_ENABLED!=='true')throw new DriveFailure('STAGING_NOT_ENABLED');
 const asOf=process.env.CEO_REPORT_STAGING_AS_OF,runId=process.env.CEO_REPORT_STAGING_RUN_ID;
 if(!asOf||!Number.isFinite(Date.parse(asOf))||!runId||!/^[A-Za-z0-9_-]{8,100}$/.test(runId))throw new DriveFailure('STAGING_IDENTITY_NOT_CONFIGURED');
 const key='staging:'+runId,token=randomUUID();
 const claim=await admin.rpc('ceo_claim_run',{p_key:key,p_token:token,p_force:false});
 if(claim.error)throw new DriveFailure('STAGING_LEASE_UNAVAILABLE');
 if(!claim.data)return {synthetic:true,claimed:false};
 try{
  client??=new PrivateDriveClient(driveSettings(process.env,true));
  const closed=shiftDay(dateKey(asOf),-1);
  const payload={schema_version:'lw-delivery-1.0.0',report_type:'SYNTHETIC_Scheduled_Transport_Test',cadence:'daily',reporting_period:{start:closed,end:closed},generation_timestamp:asOf,timezone:'America/New_York',report_classification:'synthetic',report_status:'test_only',synthetic:true,data_freshness:{fixture_as_of:asOf,actual_sources_used:false},source_systems:['synthetic fixture'],metric_definition_version:'synthetic-transport-1.0.0',reconciliation_status:'synthetic_only',approved_target_version:null,missing_data:['No actual business sources are used.'],known_limitations:['Tests scheduling, generation, transport, index, readback and durable run status; it does not validate actual financial completeness.'],metrics:[{id:'SYNTHETIC_COUNT',value:1,unit:'count'}]};
  await commitPayloads(client,[payload],async()=>{
   const row=await admin.from('ceo_report_runs').select('token,status,lease_until').eq('run_key',key).single();
   if(row.error||row.data?.token!==token||row.data.status!=='running'||Date.parse(row.data.lease_until)<=Date.now())throw new DriveFailure('STAGING_LEASE_EXPIRED');
  });
  const done=await admin.rpc('ceo_finish_delivery',{p_key:key,p_token:token});if(done.error||!done.data)throw new DriveFailure('STAGING_COMPLETION_FAILED');
  return {synthetic:true,claimed:true,verified:true};
 }catch{await admin.rpc('ceo_fail_run',{p_key:key,p_token:token});throw new DriveFailure('SCHEDULED_STAGING_FAILED',true);}
}

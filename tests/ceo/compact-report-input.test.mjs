import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {compactIndex,validatedReportInput} from '../../scripts/ceo/compact-report-input.mjs';
const key='Financial_Performance/daily',period={start:'2027-04-01',end:'2027-04-01'};
function fixture(){
 const report={report_type:'Financial_Performance',cadence:'daily',reporting_period:period,report_classification:'actual',synthetic:false,generation_timestamp:'2027-04-02T10:00:00Z',data_freshness:{sources:[{source:'bank',fetched_at:null,complete:false,stale:true}],date_coverage:{missing_dates:['2027-04-01']}},reconciliation_status:'partial_unreconciled',missing_data:['bank'],known_limitations:['not profit'],metric_definition_version:'v1',approved_target_version:null,metrics:[{id:'cash',value:null},{id:'observed',value:0}]};
 const bytes=Buffer.from(JSON.stringify(report)),entry={period,classification:'actual',synthetic:false,source_hash:'source-revision',files:[{format:'json',url:'https://drive.google.com/file/d/synthetic/view',sha256:createHash('sha256').update(bytes).digest('hex')}]};
 const index={report_type:'Report_Index',report_classification:'actual',synthetic:false,latest:{[key]:entry},history:[entry],missing_data:['unreconciled']};
 return {report,bytes,index};
}
test('compact current projection retains all current evidence and never mutates history',()=>{
 const {index}=fixture(),original=structuredClone(index),current=compactIndex(index);
 assert.deepEqual(index,original);assert.equal(current.history,undefined);assert.equal(current.history_entries,1);assert.deepEqual(current.latest,index.latest);assert.deepEqual(current.missing_data,index.missing_data);
});
test('checksum and exact period validation preserve missing cash, observed zero and stale-source flags',()=>{
 const {index,bytes,report}=fixture(),out=validatedReportInput(index,key,period,bytes);
 assert.deepEqual(out.report,report);assert.equal(out.report.metrics[0].value,null);assert.equal(out.report.metrics[1].value,0);
 assert.equal(out.validation.financial_close_verified,false);assert.equal(out.validation.freshness_requires_review,true);
 assert.throws(()=>validatedReportInput(index,key,{...period,end:'2027-04-02'},bytes),/PERIOD/);
 assert.throws(()=>validatedReportInput(index,key,period,Buffer.from(bytes.toString()+' ')),/CHECKSUM/);
});
test('synthetic, missing metadata and mislabelled report bodies are rejected even with a matching checksum',()=>{
 for(const change of [r=>{r.synthetic=true;},r=>{r.reporting_period={...period,start:'2027-03-31'};},r=>{delete r.reconciliation_status;},r=>{r.generation_timestamp='invalid';},r=>{r.report_type='Operational_Performance';}]){
  const {index,report}=fixture();change(report);const bytes=Buffer.from(JSON.stringify(report));index.latest[key].files[0].sha256=createHash('sha256').update(bytes).digest('hex');
  assert.throws(()=>validatedReportInput(index,key,period,bytes));
 }
});

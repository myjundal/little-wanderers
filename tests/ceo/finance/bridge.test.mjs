import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
import {sampleDataset,period,asOf} from './fixtures.mjs';
const {load}=loadSquareModules(),{financialReport}=load('src/lib/ceo/finance/report.ts'),{generateReport}=load('src/lib/ceo/reports.ts'),{emptyDataset}=load('src/lib/ceo/finance/store.ts');
const config={targets:{},approved:false,definitions_approved:false,schedules_enabled:false,location:'Synthetic'};
const args=()=>({cadence:'monthly',period,facts:[],config,now:asOf,financialLedger:financialReport(sampleDataset(),period,asOf),ledgerRevision:{revision:1,content_hash:'a'.repeat(64)}});
test('executive financial values use the canonical ledger even when conflicting legacy input is supplied',()=>{
 const r=generateReport({...args(),finance:{verified:true,earned_net_cents:999999}});assert.equal(r.metrics.find(m=>m.id==='FIN_NET_REV').value,11000);assert.equal(r.financial_ledger.revision,1);assert.equal(r.cash_forecast.length,13);assert.equal(new Set(r.metrics.map(m=>m.id)).size,r.metrics.length);
});
test('unavailable ledger does not fall back to a legacy estimate or make missing payroll zero',()=>{
 const r=generateReport({...args(),financialLedger:financialReport(emptyDataset(),period,asOf),finance:{verified:true,earned_net_cents:999999}});assert.equal(r.metrics.find(m=>m.id==='FIN_NET_REV').value,null);assert.equal(r.metrics.find(m=>m.id==='FIN_PAYROLL').value,null);
});
test('mismatched accounting periods and financial metric overrides fail closed',()=>{
 const a=args();a.financialLedger.period={start:'2099-03-01',end:'2099-03-31'};assert.throws(()=>generateReport(a),/period/);assert.throws(()=>generateReport({...args(),extra:[{id:'FIN_NET_REV',value:999999}]}),/overridden/);
});

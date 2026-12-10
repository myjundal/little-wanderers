import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
import {sampleDataset,period,asOf} from './fixtures.mjs';
const {load}=loadSquareModules(),{parseCsv,decimalCents,stageStatement}=load('src/lib/ceo/finance/import.ts'),{financialReport}=load('src/lib/ceo/finance/report.ts'),{aggregateExport,formatFinancial}=load('src/lib/ceo/finance/export.ts');
test('exact USD cents reject locale guesses, formulas and unsafe rounding',()=>{assert.equal(decimalCents('0.29'),29);assert.equal(decimalCents('-15.20'),-1520);for(const v of ['$1.00','1,000','0.001','=1+1','NaN','9007199254740991.00'])assert.throws(()=>decimalCents(v));});
test('CSV staging handles quotes/newlines without retaining merchant or customer text',()=>{
 const csv='date,id,amount,memo\r\n2099-04-01,tx1,-12.35,"customer@example.test, line\ncontinued"\r\n';
 assert.equal(parseCsv(csv).length,1);const staged=stageStatement(csv,'source','bank',{date:'date',amount:'amount',external_id:'id',positive_is:'inflow'});assert.equal(staged.rows[0].signed_cents,-1235);assert.equal(staged.rows[0].classification,null);assert.ok(!JSON.stringify(staged).includes('customer@example.test'));assert.throws(()=>parseCsv('a,a\n1,2'));assert.throws(()=>parseCsv('a\n"broken'));assert.throws(()=>stageStatement('date,id,amount\n2099-04-01,x,1\n2099-04-02,x,2','s','bank',{date:'date',amount:'amount',external_id:'id',positive_is:'inflow'}));
});
test('imports lacking stable source transaction identities remain unresolved across files',()=>{const r=stageStatement('date,amount\n2099-04-01,5.00','s','credit_card',{date:'date',amount:'amount',external_id:null,positive_is:'outflow'});assert.equal(r.rows[0].signed_cents,-500);assert.ok(r.rows[0].issues.includes('CROSS_FILE_IDENTITY_UNAVAILABLE'));});
test('export allowlist excludes raw documents, external references, emails and unexpected nested properties',()=>{
 const r=financialReport(sampleDataset(),period,asOf);r.raw={email:'customer@example.test'};r.profitability.email='customer@example.test';r.limitations.push('customer@example.test');
 const text=JSON.stringify(aggregateExport(r));assert.ok(!/customer@example.test|synthetic-doc|source_refs|account_ref/.test(text));assert.match(formatFinancial(r,'md'),/재무 성과/);assert.match(formatFinancial(r,'csv'),/metric_id/);assert.equal(parseCsv(formatFinancial(r,'csv')).find(row=>row.metric_id==='OPERATING_PROFIT').value,'-2200');
});
test('all display formats preserve missing data; no-data subtotals are not invented zeros',()=>{
 const {emptyDataset}=load('src/lib/ceo/finance/store.ts');const r=financialReport(emptyDataset(),period,asOf);assert.ok(r.lines.every(l=>l.value===null&&l.observed===null));assert.match(formatFinancial(r,'md'),/자료 없음/);assert.ok(JSON.parse(formatFinancial(r,'json')).metrics.every(m=>m.value===null));
});

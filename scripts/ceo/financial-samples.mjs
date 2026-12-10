// Offline, synthetic-only. Never loads an env file or provider credentials.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {loadSquareModules} from '../../tests/helpers/admission-pos-harness.mjs';
import {sampleDataset,period,asOf} from '../../tests/ceo/finance/fixtures.mjs';
const {load}=loadSquareModules(),{financialReport}=load('src/lib/ceo/finance/report.ts'),{formatFinancial,aggregateExport}=load('src/lib/ceo/finance/export.ts'),{emptyDataset}=load('src/lib/ceo/finance/store.ts');
const output=path.resolve(process.argv[2]??'.private/ceo/financial-first/samples');fs.mkdirSync(output,{recursive:true,mode:0o700});
const report=financialReport(sampleDataset(),period,asOf),missing=financialReport(emptyDataset(),period,asOf);
const files=[];
for(const format of ['json','md','csv']){
 const name=`SYNTHETIC_LW_Financial_${period.start}_${period.end}.${format}`;
 const bytes=format==='json'?JSON.stringify({synthetic:true,...aggregateExport(report)},null,2):format==='md'?'SYNTHETIC DEMONSTRATION — 실제 사업 실적이 아닙니다.\n\n'+formatFinancial(report,format):formatFinancial(report,format);
 fs.writeFileSync(path.join(output,name),bytes,{mode:0o600});files.push({name,format,sha256:createHash('sha256').update(bytes).digest('hex')});
}
fs.writeFileSync(path.join(output,'SYNTHETIC_Missing_Data.json'),JSON.stringify({synthetic:true,...aggregateExport(missing)},null,2),{mode:0o600});
fs.writeFileSync(path.join(output,'SYNTHETIC_Report_Index.json'),JSON.stringify({synthetic:true,schema_version:report.schema_version,period,files},null,2),{mode:0o600});
fs.writeFileSync(path.join(output,'SYNTHETIC_normalized_input.json'),JSON.stringify(sampleDataset(),null,2),{mode:0o600});
console.log(JSON.stringify({output,files,synthetic_only:true}));

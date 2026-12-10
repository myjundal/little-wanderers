// Offline demonstration only. Uses synthetic fixtures and the production report generator.
import fs from 'node:fs';
import path from 'node:path';
import { loadSquareModules } from '../../tests/helpers/admission-pos-harness.mjs';
import { empty,person,visit,revenue,revenueRow,config } from '../../tests/ceo/fixtures.mjs';
const output=path.resolve(process.argv[2]??'.private/ceo/samples');
fs.mkdirSync(output,{recursive:true,mode:0o700});
const {load}=loadSquareModules(),{generateReport}=load('src/lib/ceo/reports.ts'),{buildDailyFact}=load('src/lib/ceo/metrics.ts'),{cadences,days,lastClosedPeriod}=load('src/lib/ceo/dates.ts');
const now='2028-01-15T13:00:00Z',facts=[];
for(const date of [...days({start:'2027-01-01',end:'2027-12-31'}),...days({start:'2028-01-01',end:'2028-01-14'})]){
 const input=empty();input.people=[person('synthetic-child-'+date,'synthetic-household-'+date)];input.visits=[visit('synthetic-child-'+date,'synthetic-household-'+date,date)];
 facts.push(buildDailyFact(input,date,revenue([revenueRow('synthetic-child-'+date)]),now).fact);
}
const reports=cadences.map(cadence=>generateReport({cadence,period:lastClosedPeriod(cadence,new Date(now)),facts,config:config(),now}));
for(const report of reports)fs.writeFileSync(path.join(output,report.cadence+'.json'),JSON.stringify({...report,sample:'SYNTHETIC DEMONSTRATION — not business results'},null,2),{mode:0o600});
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
fs.writeFileSync(path.join(output,'index.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Synthetic executive report samples</title><style>body{font:16px Arial;background:#f3f6f1;color:#293f3d;margin:0;padding:30px}main{max-width:1100px;margin:auto}nav{display:flex;gap:14px;flex-wrap:wrap}a{color:#285945}section{background:white;border:1px solid #dce5dd;border-radius:15px;padding:24px;margin:22px 0}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;border-bottom:1px solid #eee;padding:12px}.scroll{overflow:auto}small{color:#64766c}b{color:#654820}</style><main><small>OFFLINE · SYNTHETIC DEMONSTRATION</small><h1>CEO Command Center report samples</h1><p>Five cadences from the shared deterministic report generator. No live schedules or business data.</p><nav>${reports.map(r=>`<a href="#${r.cadence}">${r.cadence}</a>`).join('')}</nav>${reports.map(r=>`<section id="${r.cadence}"><small>${r.completeness.toUpperCase()} · ${r.version}</small><h2>${r.cadence[0].toUpperCase()+r.cadence.slice(1)} review</h2><p>${r.period.start} – ${r.period.end} · ${r.coverage.available_days}/${r.coverage.expected_days} snapshots · As of ${r.as_of}</p><b>${r.exceptions.length} data exceptions; unavailable sources remain unavailable.</b><div class="scroll"><table><tr><th>Metric</th><th>Actual</th><th>Target</th><th>Prior</th><th>Quality</th></tr>${r.metrics.slice(0,8).map(m=>`<tr><td>${esc(m.label)}</td><td>${m.value??'Unavailable'}</td><td>${m.target??'Unapproved'}</td><td>${m.prior??'Unavailable'}</td><td>${m.quality}</td></tr>`).join('')}</table></div><details><summary>Decisions and actions</summary><ul>${[...r.decisions,...r.actions].map(s=>`<li>${esc(s)}</li>`).join('')}</ul></details><p><a href="${r.cadence}.json">Full synthetic JSON report</a></p></section>`).join('')}</main></html>`,{mode:0o600});
console.log(`Wrote five synthetic reports and an HTML review to ${output}`);

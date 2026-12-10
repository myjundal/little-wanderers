import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
import {sampleDataset} from './fixtures.mjs';
const {load}=loadSquareModules(),{digest,validateDataset}=load('src/lib/ceo/finance/ledger.ts');let db;
test.before(async()=>{db=new PGlite();await db.exec('create role anon;create role authenticated;create role service_role;');await db.exec(fs.readFileSync('db/migrations/20261210_ceo_financial_ledger.sql','utf8'));});
test.after(async()=>db.close());
const save=(data,parent=null)=>db.query('select ceo_save_finance_revision($1,$2,$3) revision',[parent,digest(validateDataset(data)),data]);
test('financial ledger is private; browser roles cannot query or import and backend cannot mutate revisions',async()=>{
 for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(db.query('select * from ceo_finance_revisions'),e=>e.code==='42501');await assert.rejects(db.query('select ceo_save_finance_revision(null,$1,$2)',['a'.repeat(64),{}]),e=>e.code==='42501');await db.exec('reset role');}
});
test('same data is idempotent; stale parent is rejected; old snapshots remain byte-equivalent',async()=>{
 const data=sampleDataset(),first=await save(data),again=await save(data);assert.equal(first.rows[0].revision,again.rows[0].revision);
 const changed=structuredClone(data);changed.assumptions.fixed_monthly_cents=60000;await assert.rejects(save(changed),/conflict/);await save(changed,digest(data));
 const old=await db.query('select dataset from ceo_finance_revisions where revision=$1',[first.rows[0].revision]);assert.equal(old.rows[0].dataset.assumptions.fixed_monthly_cents,50000);
 await assert.rejects(db.query('update ceo_finance_revisions set parent_hash=null'),/immutable/);await assert.rejects(db.query('delete from ceo_finance_revisions'),/immutable/);
});
test('verified journals and provenance cannot be changed or removed by a new revision',async()=>{
 const old=sampleDataset();old.assumptions.fixed_monthly_cents=60000;const changed=structuredClone(old);changed.journals=changed.journals.slice(1);await assert.rejects(save(changed,digest(old)),/Verified journals/);
 const docChanged=structuredClone(old);docChanged.documents[0].sha256='b'.repeat(64);await assert.rejects(save(docChanged,digest(old)),/documents are immutable/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
const {load}=loadSquareModules(),{profitabilityScenarios,scenarioStreams}=load('src/lib/ceo/finance/scenarios.ts');
const scenario=()=>({name:'base',month:'2099-05-01',products:scenarioStreams.map(stream=>({stream,units:stream==='party'?10:100,unit_earned_cents:1000,unit_cogs_cents:200,unit_other_variable_cents:100,capacity_units:200,seasonality_bps:10000})),admission_new_units:60,admission_repeat_units:40,membership_opening:100,membership_new:10,membership_exits:10,membership_closing:100,member_covered_visits:50,open_play_capacity:200,fixed_nonlabor_cents:10000,labor_hours:10,fully_loaded_hourly_cents:2000,minimum_safe_staffing_hours:10,depreciation_cents:1000,interest_expense_cents:500,entity_tax_cents:0,customer_cash_in_cents:20000,operating_cash_out_cents:18000,business_tax_cash_cents:0,debt_principal_cash_cents:3000,debt_interest_cash_cents:500,capex_cash_cents:0,opening_unrestricted_cash_cents:100000});
const model=()=>({schema_version:'scenario-1.0.0',currency:'USD',timezone:'America/New_York',approved:false,source_refs:['synthetic-assumptions'],variable_costs_exclude_general_labor:true,cash_outflows_exclude_debt_and_tax:true,target_month:'2099-05-01',baseline:null,scenarios:['base','downside','upside'].map(name=>({...scenario(),name}))});
test('product streams count once; accounting profit and cash after debt can have opposite signs',()=>{
 const r=profitabilityScenarios(model());assert.equal(r.scenarios[0].earned_cents,510000);assert.equal(r.scenarios[0].management_net_profit_cents,325500);assert.equal(r.scenarios[0].cash_after_debt_cents,-1500);assert.ok(r.proposed_targets.every(t=>t.status==='proposed'));assert.equal(r.assumptions_approved,false);
});
test('seasonal demand is limited by product capacity and member visits consume open-play capacity',()=>{
 const m=model();m.scenarios[0].products[0].seasonality_bps=30000;const r=profitabilityScenarios(m).scenarios[0];assert.equal(r.streams[0].served_units,200);assert.ok(r.issues.includes('ADMISSION_DEMAND_EXCEEDS_CAPACITY'));assert.equal(r.operating_profit_cents,null);
});
test('unknown costs, unsafe labor and incomplete membership evidence block recommendations',()=>{
 for(const change of [s=>{s.products[0].unit_cogs_cents=null;},s=>{s.labor_hours=9;},s=>{s.membership_new=null;}]){const m=model();change(m.scenarios[0]);assert.ok(profitabilityScenarios(m).proposed_targets.every(t=>t.value===null));}
});
test('lifecycle mismatches, duplicate streams and additive acquisition revenue are rejected',()=>{
 for(const change of [s=>{s.membership_closing=101;},s=>{s.products[1].stream='admission';},s=>{s.admission_new_units=101;}]){const m=model();change(m.scenarios[0]);assert.throws(()=>profitabilityScenarios(m));}
});
test('profit bridge isolates product contribution change without a second acquisition/repeat stream',()=>{
 const m=model();m.baseline=scenario();m.baseline.month='2099-04-01';m.baseline.products[0].units=50;m.baseline.admission_new_units=30;m.baseline.admission_repeat_units=20;
 const r=profitabilityScenarios(m);assert.equal(r.bridges[0].product_contribution_changes.find(p=>p.stream==='admission').change_cents,35000);assert.equal(r.bridges[0].operating_profit_change_cents,35000);
});

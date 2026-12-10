// Entirely synthetic records. Never copy production IDs, targets, names or totals here.
export const asOf = '2027-04-12T13:00:00Z';
export const sourceNames = ['checkins','people','staff_family_search_aliases','household_members','roles','user_roles','open_play_reservation_slots','open_play_reservations','party_bookings','staff_time_entries'];
export const sources = () => sourceNames.map(source=>({source,complete:true,rows:0,fetched_at:asOf}));
export const empty = () => ({visits:[],people:[],aliases:[],excludedHouseholds:[],bookings:[],slots:[],parties:[],shifts:[],accounts:[],sources:sources()});
export const visit = (id,hh,date='2027-04-01',patch={}) => ({id,person_id:id,household_id:hh,checked_in_at:date+'T14:00:00Z',source:'staff_manual',square_environment:'production',membership_applied:false,payment_status:'paid',price_cents:1200,square_order_id:'order-'+id,...patch});
export const person = (id,hh,patch={})=>({id,household_id:hh,role:'child',birthdate:'2024-01-01',...patch});
export const revenue = (rows=[])=>({date:'2027-04-01',complete:true,review_count:0,generated_at:asOf,rows,categories:[{category:'admission',net_cents:rows.reduce((s,r)=>s+r.net_cents,0)},{category:'cafe',net_cents:900}]});
export const revenueRow = (id,patch={})=>({id:'visit:'+id,category:'walk_in',net_cents:1200,redeemed_cents:0,issues:[],charges:[],attendance:'visited',...patch});
export const config = ()=>({targets:{},approved:false,schedules_enabled:false,definitions_approved:false,location:'Synthetic location'});
export const finance = ()=>({period:{start:'2027-04-01',end:'2027-04-30'},verified:true,finalized:true,source:'Synthetic finance fixture',earned_net_cents:100000,cogs_cents:10000,operating_expenses_cents:60000,financing_cost_cents:1000,operating_receipts_cents:100000,operating_payments_cents:70000,debt_service_cents:4000,opening_cash_cents:50000,ending_cash_cents:73000,capex_cents:2000,owner_transfers_cents:0,financing_inflows_cents:0,tax_payments_cents:1000,restricted_cash_cents:3000,essential_monthly_cents:60000,forecast:Array.from({length:13},()=>({inflows_cents:10000,outflows_cents:8000,downside_inflows_cents:5000,downside_outflows_cents:9000}))});

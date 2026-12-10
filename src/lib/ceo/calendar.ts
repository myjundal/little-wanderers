import {dateKey,shiftDay,periodFor,type Cadence,type Period} from '@/lib/ceo/dates';
import {toPartyDateTimeIso} from '@/lib/party-config';
export const REPORT_VERSION='report-2.0.0';
export const packageKinds=['daily_operational','daily_financial','weekly_business','monthly_business','quarterly_business','weekly_initiatives','monthly_expansion','annual_business','annual_planning'] as const;
export type PackageKind=typeof packageKinds[number];
export const packageCadence:Record<PackageKind,Cadence>={daily_operational:'daily',daily_financial:'daily',weekly_business:'weekly',monthly_business:'monthly',quarterly_business:'quarterly',weekly_initiatives:'weekly',monthly_expansion:'monthly',annual_business:'annual',annual_planning:'annual'};
export type DuePackage={kind:PackageKind;cadence:Cadence;period:Period;ready_at:string;due_at:string;late:boolean};
/** One UTC dispatcher, Eastern/DST delivery deadlines. Thirty-minute lead time is explicit; delayed runs catch up. */
export function duePackages(now:Date):DuePackage[]{
 if(!Number.isFinite(now.getTime()))throw Error('Valid dispatcher time required.');
 const today=dateKey(now),result:DuePackage[]=[];
 const at=(date:string,minutes:number)=>toPartyDateTimeIso(date,Math.floor(minutes/60),minutes%60);
 const ready=(date:string,minutes:number)=>Date.parse(at(date,minutes))-30*60000;
 const add=(kind:PackageKind,cadence:Cadence,delivery:string,minutes:number,period:Period)=>{if(period.end>=today)throw Error('Scheduled period must be completed.');result.push({kind,cadence,period,ready_at:new Date(ready(delivery,minutes)).toISOString(),due_at:at(delivery,minutes),late:now.getTime()>Date.parse(at(delivery,minutes))});};
 const dailyDelivery=now.getTime()>=ready(today,390)?today:shiftDay(today,-1),day=shiftDay(dailyDelivery,-1);
 add('daily_operational','daily',dailyDelivery,390,{start:day,end:day});add('daily_financial','daily',dailyDelivery,390,{start:day,end:day});
 const week=periodFor('weekly',today);let monday=week.start;if(now.getTime()<ready(monday,450))monday=shiftDay(monday,-7);
 add('weekly_business','weekly',monday,450,{start:shiftDay(monday,-7),end:shiftDay(monday,-1)});
 let friday=shiftDay(week.start,4);if(now.getTime()<ready(friday,480))friday=shiftDay(friday,-7);
 add('weekly_initiatives','weekly',friday,480,{start:shiftDay(friday,-7),end:shiftDay(friday,-1)});
 const month=periodFor('monthly',today);
 for(const [kind,dayOfMonth]of [['monthly_business',5],['monthly_expansion',15]] as const){let delivery=month.start.slice(0,8)+String(dayOfMonth).padStart(2,'0');if(now.getTime()<ready(delivery,480))delivery=periodFor('monthly',shiftDay(month.start,-1)).start.slice(0,8)+String(dayOfMonth).padStart(2,'0');add(kind,'monthly',delivery,480,periodFor('monthly',shiftDay(delivery.slice(0,8)+'01',-1)));}
 let quarter=periodFor('quarterly',today).start,quarterDelivery=quarter.slice(0,8)+'10';if(now.getTime()<ready(quarterDelivery,480)){quarter=periodFor('quarterly',shiftDay(quarter,-1)).start;quarterDelivery=quarter.slice(0,8)+'10';}
 const q=periodFor('quarterly',shiftDay(quarter,-1));if(q.start>='2027-01-01')add('quarterly_business','quarterly',quarterDelivery,480,q);
 let annualYear=Number(today.slice(0,4)),annualDelivery=`${annualYear}-01-15`;if(now.getTime()<ready(annualDelivery,480)){annualYear--;annualDelivery=`${annualYear}-01-15`;}
 if(annualYear>=2028)add('annual_business','annual',annualDelivery,480,{start:`${annualYear-1}-01-01`,end:`${annualYear-1}-12-31`});
 let planningYear=Number(today.slice(0,4)),planningDelivery=`${planningYear}-12-15`;if(now.getTime()<ready(planningDelivery,480)){planningYear--;planningDelivery=`${planningYear}-12-15`;}
 if(planningYear>=2027)add('annual_planning','annual',planningDelivery,480,{start:`${planningYear}-01-01`,end:`${planningYear}-12-14`});
 return result;
}

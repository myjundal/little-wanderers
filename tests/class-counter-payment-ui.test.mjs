import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

function harness({ ipad=true, saved=false }={}) {
  const hooks=[],effects=[],requests=[],navigations=[],storage=new Map(),callbacks=[];
  let cursor=0,tree;
  const memo=(read,deps)=>{const i=cursor++;if(!hooks[i]||deps.some((value,j)=>!Object.is(value,hooks[i].deps[j])))hooks[i]={value:read(),deps};return hooks[i].value;};
  const react={...React,useState(initial){const i=cursor++;if(!hooks[i])hooks[i]={value:initial};return [hooks[i].value,update=>{hooks[i].value=typeof update==='function'?update(hooks[i].value):update;}];},useRef:value=>memo(()=>({current:value}),[]),useEffect:(effect,deps)=>memo(()=>{effects.push(effect);},deps)};
  if(saved)storage.set('lw-class-pos-reg','pending');
  let paid=Boolean(saved);
  const Component=loadModule('src/components/classes/ClassCounterPayment.tsx',{react},{React:react,
    navigator:{userAgent:ipad?'iPad':'Desktop',platform:ipad?'iPad':'Linux',maxTouchPoints:ipad?5:0},
    sessionStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    document:{hidden:false},window:{location:{assign:url=>navigations.push(url)},setInterval(){return 1;},clearInterval(){},addEventListener(){},removeEventListener(){}},
    fetch:async(url,options)=>{const body=JSON.parse(options.body);requests.push({url,body});return Response.json({ok:true,status:paid?'paid':'pending',...(body.mode==='start'?{url:'square-commerce-v1://payment/create?data=test'}:{})});},
  }).default;
  const render=()=>{cursor=0;tree=Component({classId:'class',registrationId:'reg',onPaid:()=>callbacks.push('paid')});effects.splice(0).forEach(effect=>effect());};
  const all=predicate=>{const found=[];const visit=node=>{if(Array.isArray(node))return node.forEach(visit);if(!React.isValidElement(node))return;if(predicate(node))found.push(node);visit(node.props.children);};visit(tree);return found;};
  const flush=async()=>{for(let i=0;i<3;i++){await new Promise(resolve=>setImmediate(resolve));render();}};
  render();
  return {requests,navigations,callbacks,storage,flush,paid(){paid=true;},click(){return all(node=>node.type==='button')[0].props.onClick();},alerts(){return all(node=>node.props.role==='alert').map(node=>node.props.children);}};
}
test('counter payment on desktop explains the iPad requirement without creating a checkout',async()=>{
  const h=harness({ipad:false});h.click();await h.flush();
  assert.equal(h.requests.length,0);assert.equal(h.navigations.length,0);assert.match(h.alerts().join(' '),/Square iPad/);
});
test('iPad taps start one Square sale; only verified status refreshes Paid and clears restoration state',async()=>{
  const h=harness();h.click();h.click();await h.flush();
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].body.registration_id,'reg');assert.equal(h.requests[0].body.mode,'start');
  assert.equal(h.navigations.length,1);assert.match(h.navigations[0],/^square-commerce-v1:/);assert.equal(h.callbacks.length,0);
  assert.equal(h.storage.get('lw-class-pos-reg'),'pending');
  h.paid();h.click();await h.flush();
  assert.equal(h.requests[1].body.mode,'status');assert.deepEqual(h.callbacks,['paid']);assert.equal(h.storage.size,0);assert.equal(h.navigations.length,1);
});
test('reopening an interrupted class payment checks Square instead of starting another card charge',async()=>{
  const h=harness({saved:true});await h.flush();
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].body.mode,'status');assert.equal(h.navigations.length,0);assert.deepEqual(h.callbacks,['paid']);
});

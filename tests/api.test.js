import {test} from 'node:test';
import assert from 'node:assert/strict';
import handler,{validMessages,requestSystem} from '../api/jarvis.js';
const user={role:'user',content:'नमस्कार'};

function call(method='POST',body={},cookie='',origin='https://test.example'){
 const headers={'content-type':'application/json',host:'test.example',origin,cookie};
 let data,status;const out={setHeader(k,v){headers[k]=v;},end(v){data=JSON.parse(v);},set statusCode(v){status=v;}};
 return handler({method,body,headers},out).then(()=>({data,status,headers}));
}
test('selected voice language and time enter system prompt',()=>{assert.match(requestSystem('mr-IN',true,'Asia/Kolkata',false),/Marathi using Devanagari/);assert.match(requestSystem('hi-IN',true,'Asia/Kolkata',false),/Hindi using Devanagari/);assert.match(requestSystem('en-IN',false,'Asia/Kolkata',true),/naturally in English/);assert.match(requestSystem('mr-IN',true,'Invalid\/Zone',false),/Current time:/);});
test('message validation',()=>{assert(validMessages([user]));assert(!validMessages([]));assert(!validMessages([{role:'system',content:'bad'}]));assert(!validMessages([user,user]));assert(!validMessages([{role:'user',content:'a'.repeat(16001)}]));});
test('Vercel gate, fail-closed and provider handling',async()=>{
 delete process.env.JARVIS_AUTH_MODE;delete process.env.ANTHROPIC_API_KEY;delete process.env.VERCEL;
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,503);
 process.env.JARVIS_AUTH_MODE='vercel';
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,503);
 process.env.VERCEL='1';
 assert.equal((await call('POST',{action:'chat',messages:[user]},'','https://other.example')).status,403);
 assert.equal((await call('GET')).data.authenticated,true);
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,503);
 process.env.ANTHROPIC_API_KEY='fake-key-for-unit-tests';
 const original=globalThis.fetch;
 try{
 globalThis.fetch=async (url,options)=>{assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(options.headers['x-api-key'],'fake-key-for-unit-tests');const req=JSON.parse(options.body);assert.deepEqual(req.messages,[user]);assert.match(req.system,/Marathi using Devanagari/);assert.equal(req.tools,undefined);return new Response(JSON.stringify({content:[{type:'text',text:'नमस्कार!'}],model:'test-model'}),{status:200});};
 const result=await call('POST',{action:'chat',messages:[user]});
 assert.equal(result.status,200);assert.equal(result.data.text,'नमस्कार!');
 globalThis.fetch=async (url,options)=>{const req=JSON.parse(options.body);assert.equal(req.tools[0].name,'web_search');assert.equal(req.tools[0].max_uses,3);return new Response(JSON.stringify({content:[{type:'text',text:'शोध परिणाम',citations:[{type:'web_search_result_location',url:'https://example.com/',title:'Example'},{type:'web_search_result_location',url:'javascript:alert(1)'},{type:'web_search_result_location',url:'https://u:p@example.com/'}]}]}),{status:200});};
 const researched=await call('POST',{action:'chat',messages:[user],language:'mr-IN',voice:true,webSearch:true});
 assert.equal(researched.status,200);assert.deepEqual(researched.data.sources,[{url:'https://example.com/',title:'Example'}]);
 globalThis.fetch=async()=>new Response('{}',{status:429});
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,429);
 }finally{globalThis.fetch=original;delete process.env.ANTHROPIC_API_KEY;delete process.env.JARVIS_AUTH_MODE;delete process.env.VERCEL;}
});

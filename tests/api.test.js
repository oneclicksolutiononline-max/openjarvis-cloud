import {test} from 'node:test';
import assert from 'node:assert/strict';
import handler,{validMessages} from '../api/jarvis.js';
const user={role:'user',content:'नमस्कार'};

function call(method='POST',body={},cookie='',origin='https://test.example'){
 const headers={'content-type':'application/json',host:'test.example',origin,cookie};
 let data,status;const out={setHeader(k,v){headers[k]=v;},end(v){data=JSON.parse(v);},set statusCode(v){status=v;}};
 return handler({method,body,headers},out).then(()=>({data,status,headers}));
}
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
 globalThis.fetch=async (url,options)=>{assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(options.headers['x-api-key'],'fake-key-for-unit-tests');assert.deepEqual(JSON.parse(options.body).messages,[user]);return new Response(JSON.stringify({content:[{type:'text',text:'नमस्कार!'}],model:'test-model'}),{status:200});};
 const result=await call('POST',{action:'chat',messages:[user]});
 assert.equal(result.status,200);assert.equal(result.data.text,'नमस्कार!');
 globalThis.fetch=async()=>new Response('{}',{status:429});
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,429);
 }finally{globalThis.fetch=original;delete process.env.ANTHROPIC_API_KEY;delete process.env.JARVIS_AUTH_MODE;delete process.env.VERCEL;}
});

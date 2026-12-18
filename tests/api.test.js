import {test} from 'node:test';
import assert from 'node:assert/strict';
import handler,{validMessages} from '../api/jarvis.js';
const user={role:'user',content:'नमस्कार'};
const pw='test-example-unique-password-1234';
function call(method='POST',body={},cookie='',origin='https://test.example'){
 const headers={'content-type':'application/json',host:'test.example',origin,cookie};
 let data,status;const out={setHeader(k,v){headers[k]=v;},end(v){data=JSON.parse(v);},set statusCode(v){status=v;}};
 return handler({method,body,headers},out).then(()=>({data,status,headers}));
}
test('message validation',()=>{assert(validMessages([user]));assert(!validMessages([]));assert(!validMessages([{role:'system',content:'bad'}]));assert(!validMessages([user,user]));assert(!validMessages([{role:'user',content:'a'.repeat(16001)}]));});
test('auth, fail closed, provider handling',async()=>{
 delete process.env.JARVIS_PASSWORD;delete process.env.ANTHROPIC_API_KEY;
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,503);
 process.env.JARVIS_PASSWORD=pw;
 assert.equal((await call('POST',{action:'chat',messages:[user]})).status,401);
 assert.equal((await call('POST',{action:'login',password:pw},'','https://other.example')).status,403);
 assert.equal((await call('POST',{action:'login',password:'bad'})).status,401);
 const login=await call('POST',{action:'login',password:pw});
 assert.equal(login.status,200); const session=login.headers['Set-Cookie'].split(';')[0];
 assert.match(login.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);
 assert.equal((await call('GET',{},session)).data.authenticated,true);
 assert.equal((await call('GET',{},session+'broken')).data.authenticated,false);
 assert.equal((await call('POST',{action:'chat',messages:[user]},session)).status,503);
 process.env.ANTHROPIC_API_KEY='fake-key-for-unit-tests';
 const original=globalThis.fetch;
 try{
 globalThis.fetch=async (url,options)=>{assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(options.headers['x-api-key'],'fake-key-for-unit-tests');assert.deepEqual(JSON.parse(options.body).messages,[user]);return new Response(JSON.stringify({content:[{type:'text',text:'नमस्कार!'}],model:'test-model'}),{status:200});};
 const result=await call('POST',{action:'chat',messages:[user]},session);
 assert.equal(result.status,200);assert.equal(result.data.text,'नमस्कार!');
 globalThis.fetch=async()=>new Response('{}',{status:429});
 assert.equal((await call('POST',{action:'chat',messages:[user]},session)).status,429);
 assert.match((await call('POST',{action:'logout'},session)).headers['Set-Cookie'],/Max-Age=0/);
 }finally{globalThis.fetch=original;delete process.env.ANTHROPIC_API_KEY;delete process.env.JARVIS_PASSWORD;}
});

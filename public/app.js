'use strict';
const $ = id => document.getElementById(id);
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const storeKey = 'jarvis-chats-v1';
let chats = [], active = null, busy = false, recording = false, speaking = false, rec = null, voiceRun = false, voiceTimer = null;
let authenticated = false;
const prefs = {lang:'mr-IN',speak:true,conversation:false};
try { Object.assign(prefs, JSON.parse(localStorage.getItem('jarvis-prefs') || '{}')); } catch {}
$('language').value = ['mr-IN','hi-IN','en-IN'].includes(prefs.lang) ? prefs.lang : 'mr-IN';
$('speak').checked = prefs.speak !== false;
$('conversation').checked = prefs.conversation === true;
function savePrefs(){try{localStorage.setItem('jarvis-prefs',JSON.stringify({lang:$('language').value,speak:$('speak').checked,conversation:$('conversation').checked}));}catch{}}
['language','speak','conversation'].forEach(id=>$(id).addEventListener('change',savePrefs));
async function api(body) {
  const response = await fetch('/api/jarvis', body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'same-origin'} : {cache:'no-store',credentials:'same-origin'});
  const result = await response.json();
  if (!response.ok) {const error = new Error(result.error || 'Request failed'); error.status=response.status; throw error;}
  return result;
}
function setVoice(title,detail){$('voice-status').textContent=title;$('voice-detail').textContent=detail;}
function loadChats(){
  try{
    const saved=JSON.parse(localStorage.getItem(storeKey)||'[]');
    if(Array.isArray(saved)) chats=saved.filter(c=>typeof c.id==='string'&&Array.isArray(c.messages)&&c.messages.every(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string')).slice(0,30);
  }catch{chats=[];}
  active=chats[0]?.id||null; render();
}
function persist(){try{localStorage.setItem(storeKey,JSON.stringify(chats.slice(0,30)));}catch{$('chat-status').textContent='Could not save on this device. Browser storage may be full.';}}
function current(){return chats.find(c=>c.id===active);}
function render(){
  const history=$('history');history.replaceChildren();
  for(const c of chats){
    const b=document.createElement('button');b.className='history-item'+(c.id===active?' active':'');b.textContent=c.messages[0]?.content.replace(/\s+/g,' ').slice(0,44)||'New chat';
    b.addEventListener('click',()=>{if(busy)return;stopVoice();active=c.id;render();closeMenu();}); history.append(b);
  }
  const list=$('messages'),welcome=$('welcome');list.replaceChildren();list.append(welcome);
  const messages=current()?.messages || [];welcome.hidden=messages.length>0;
  for(const m of messages){
    const el=document.createElement('article');el.className='msg '+m.role;
    if(m.role==='assistant'){const label=document.createElement('span');label.className='msg-label';label.textContent='JARVIS';el.append(label);}
    el.append(document.createTextNode(m.content));list.append(el);
  }
  list.scrollTop=list.scrollHeight;
}
function closeMenu(){document.querySelector('.sidebar').classList.remove('open');$('menu').setAttribute('aria-expanded','false');}
$('menu').addEventListener('click',()=>{const opened=document.querySelector('.sidebar').classList.toggle('open');$('menu').setAttribute('aria-expanded',String(opened));});
function showApp(result) {
  authenticated=true;$('login').hidden=true;$('app').hidden=false;$('password').value='';
  $('model').textContent=result.model;$('connection').textContent=result.apiReady?'● Claude ready':'Setup required';$('connection').style.color=result.apiReady?'#96d8b6':'#f3c17e';
  loadChats();if(!SpeechRecognition){$('mic').disabled=true;setVoice('Voice unavailable','Use Chrome on Android or Windows, or type below.');}
}
function showLogin(message='Sign in to continue.'){
  authenticated=false;stopVoice();chats=[];active=null;render();$('app').hidden=true;$('login').hidden=false;$('login-status').textContent=message;
}
async function init(){try{const status=await api();if(status.authenticated) showApp(status);else{$('login-status').textContent=status.configured?'Enter your private passphrase.':'Owner setup required. Add JARVIS_PASSWORD in Vercel and redeploy.';$('login-button').disabled=!status.configured;}}
catch{$('login-status').textContent='Could not connect. Reload after checking deployment.';}}
$('login-form').addEventListener('submit',async e=>{
  e.preventDefault();$('login-button').disabled=true;$('login-status').textContent='Signing in…';
  try{showApp(await api({action:'login',password:$('password').value}));}catch(e){$('login-status').textContent=e.message;}finally{$('login-button').disabled=false;$('password').value='';}
});
$('logout').addEventListener('click', async()=>{if(busy)return;try{await api({action:'logout'});showLogin();}catch(e){$('chat-status').textContent=e.message;}});
$('new-chat').addEventListener('click',()=>{if(busy)return;stopVoice();active=null;render();closeMenu();$('input').value='';});
function messageContext(messages){
  let chosen=[],length=0;
  for(let i=messages.length-1;i>=0&&chosen.length<39;i--){let m=messages[i];if(length+m.content.length>56000)break;chosen.unshift({role:m.role,content:m.content});length+=m.content.length;}
  while(chosen[0]?.role==='assistant')chosen.shift();
  return chosen;
}
async function send(text, fromVoice=false){
  text=text.trim();if(!text||text.length>16000||busy||!authenticated)return;
  if(!fromVoice)stopVoice();
  busy=true;$('send').disabled=true;$('mic').disabled=true;$('input').value='';$('chat-status').textContent='Claude is thinking…';
  let c=current();if(!c){c={id:crypto.randomUUID(),messages:[]};chats.unshift(c);active=c.id;}
  c.messages.push({role:'user',content:text});render();
  let succeeded=false;
  try{
    const result=await api({action:'chat',messages:messageContext(c.messages)});
    c.messages.push({role:'assistant',content:result.text});persist();render();succeeded=true;
    $('chat-status').textContent='Chats saved on this device. Claude API usage is billed separately.';
    if($('speak').checked) speak(result.text,fromVoice);
  }catch(error){
    c.messages.pop();if(!c.messages.length){chats=chats.filter(item=>item.id!==c.id);active=null;}
    $('chat-status').textContent=error.message;$('input').value=text;render();voiceRun=false;
    if(error.status===401)showLogin('Session expired. Sign in again.');
  }finally{busy=false;$('send').disabled=false;$('mic').disabled=!SpeechRecognition;}
  if(succeeded&&fromVoice&&voiceRun&&$('conversation').checked&&!speaking) scheduleListen();
}
$('chat-form').addEventListener('submit',e=>{e.preventDefault();send($('input').value);});
$('input').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send($('input').value);}});
function stopVoice(){
  voiceRun=false;clearTimeout(voiceTimer);if(rec){rec.onend=null;try{rec.abort();}catch{}rec=null;}
  recording=false;speaking=false;$('mic').setAttribute('aria-pressed','false');$('mic').setAttribute('aria-label','Start voice input');
  if('speechSynthesis' in window) speechSynthesis.cancel();
  setVoice('Ready to listen','Tap the microphone and start speaking.');
}
function scheduleListen(){clearTimeout(voiceTimer);voiceTimer=setTimeout(()=>{if(voiceRun&&$('conversation').checked&&!busy&&!speaking&&!recording&&authenticated&&!document.hidden)listen();},500);}
function speak(text,fromVoice){
  if(!('speechSynthesis' in window)){if(fromVoice) voiceRun=false;return;}
  const lang=$('language').value;
  const utterance=new SpeechSynthesisUtterance(text.replace(/[`*_#]/g,'').slice(0,12000));utterance.lang=lang;utterance.rate=1;
  const voices=speechSynthesis.getVoices(),match=voices.find(v=>v.lang.toLowerCase()===lang.toLowerCase())||voices.find(v=>v.lang.startsWith(lang.split('-')[0]));
  if(match)utterance.voice=match;
  speaking=true;setVoice('Speaking','Tap the microphone to stop.');
  const end=()=>{speaking=false;setVoice('Ready to listen','Tap the microphone and start speaking.');if(fromVoice&&voiceRun&&$('conversation').checked)scheduleListen();};
  utterance.onend=end;utterance.onerror=()=>{voiceRun=false;speaking=false;setVoice('Voice playback unavailable','Read the reply, or try another system voice.');};
  speechSynthesis.speak(utterance);
}
function listen(){
  if(!SpeechRecognition||busy||recording||speaking||!authenticated)return;
  voiceRun=true; let finalText='',failed=false;
  const R=new SpeechRecognition();rec=R;R.lang=$('language').value;R.continuous=false;R.interimResults=true;
  R.onstart=()=>{recording=true;$('mic').setAttribute('aria-pressed','true');$('mic').setAttribute('aria-label','Stop voice input');setVoice('Listening…','Speak now.');};
  R.onresult=e=>{let interim='';for(let i=e.resultIndex;i<e.results.length;i++){const v=e.results[i][0].transcript;if(e.results[i].isFinal)finalText+=v+' ';else interim+=v;}$('input').value=(finalText+interim).trim();};
  R.onerror=e=>{failed=true;voiceRun=false;setVoice('Could not listen',e.error==='not-allowed'?'Allow microphone access in your browser.':'Speech recognition: '+e.error);};
  R.onend=()=>{rec=null;recording=false;$('mic').setAttribute('aria-pressed','false');$('mic').setAttribute('aria-label','Start voice input');if(finalText.trim()&&!failed){setVoice('Processing','Sending your voice command to Claude.');send(finalText,true);}else if(!failed){voiceRun=false;setVoice('Ready to listen','Tap to speak again.');}};
  try{R.start();}catch{rec=null;voiceRun=false;setVoice('Voice unavailable','Tap again or check browser support.');}
}
$('mic').addEventListener('click',()=>{if(recording||rec){try{rec.stop();}catch{};voiceRun=false;return;}if(speaking){stopVoice();return;}listen();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopVoice();});
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
init();

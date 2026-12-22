// Run the actual bundle scripts with a deterministic, in-process fake Codex bridge.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {JSDOM,VirtualConsole}=require('jsdom');
const {createCanvas}=require('@napi-rs/canvas');
const ui=path.resolve(__dirname,'../UI');
const source=fs.readFileSync(path.join(ui,'index.html'),'utf8');
const errors=[],packets=[],canvases=new WeakMap(),events=[];
const consoleProxy=new VirtualConsole();
consoleProxy.on('jsdomError', e=>{errors.push(e);console.error('UI ERROR:',e.stack)});
const dom=new JSDOM(source,{runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:consoleProxy,url:'file://'+ui+'/index.html'});
const w=dom.window,d=w.document,$=q=>d.querySelector(q),$$=q=>Array.from(d.querySelectorAll(q));
const style=d.createElement('style');
style.textContent=fs.readFileSync(path.join(ui,'style.css'),'utf8');
d.head.append(style);
w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
w.structuredClone=structuredClone;w.TextDecoder=TextDecoder;w.TextEncoder=TextEncoder;
w.HTMLElement.prototype.scrollIntoView=function(){};
w.HTMLCanvasElement.prototype.getContext=function(type){
  if(type!=='2d')return null;
  if(canvases.has(this))return canvases.get(this).getContext('2d');
  const panel=createCanvas(Math.max(1,this.width),Math.max(1,this.height));canvases.set(this,panel);
  const context=panel.getContext('2d'),draw=context.drawImage.bind(context);
  context.drawImage=(obj,...args)=>draw(canvases.get(obj)||obj,...args);
  return context;
};
const send=(type,options)=>w.agentWatchReceive({type,...options});
const rpc=packet=>send('rpc',{line:JSON.stringify(packet)});
const signal=(method,params)=>rpc({method,params});
const msg=(id,text)=>({type:'agentMessage',id,text});
const list=[
  {id:'a',name:'Test session',cwd:'/demo/office',gitInfo:{branch:'fix/search-branch'},updatedAt:100,status:{type:'idle'},model:'test-model'},
  {id:'b',name:'Other session',cwd:'/demo/second',updatedAt:80,status:{type:'idle'}}];
const sub={id:'child',agentNickname:'Mocha',parentThreadId:'a',preview:'Test the clocks',cwd:'/demo/office',updatedAt:95,status:{type:'idle'}};
const sampleReply='**Ready**\n\n<script>bad()</script>\n\n![no](https://example.org/no.png)\n\n[unsafe](javascript:bad())\n\n\x60\x60\x60js\nconst data=1;\n\x60\x60\x60';
const tool=(id,exitCode=0)=>({id,type:'commandExecution',command:'check '+id,exitCode,status:'completed'});
const data={a:[{id:'test',status:'completed',startedAt:10,completedAt:90,
  items:[tool('first'),tool('second'),tool('failed',1),msg('aa',sampleReply)]}],b:[],child:[{id:'check',status:'completed',items:[msg('bb','Clock ok')]}]};
const exampleSkill={name:'test-tools',description:'Check a project',path:'/demo/skills/test-tools/SKILL.md',enabled:true};
let slowFile,locked=true;
const stub=({id,method,params})=>{
  if(!method||method==='initialized')return;
  if(['thread/turns/list','thread/read'].includes(method)&&params.threadId==='empty'){
    queueMicrotask(()=>rpc({id,error:{message:'thread not loaded: empty'}}));return;
  }
  if(locked && method==='thread/resume' && params.threadId==='b'){
    queueMicrotask(()=>rpc({id,error:{code:-32600,message:'thread b already has an active writer'}}));
    return;
  }
  if(method==='fuzzyFileSearch'&&params.query==='old'){slowFile=id;return;}
  if(method==='thread/shellCommand'){
    queueMicrotask(()=>rpc({id,error:{message:'Shell command cancelled.'}}));return;
  }
  const result={
    initialize:{},'account/read':{requiresOpenaiAuth:true,account:{type:"chatgpt"}},'thread/list':{data:params?.sourceKinds?.includes('subAgentThreadSpawn')?[sub]:list,nextCursor:null},
    'account/rateLimits/read':{rateLimits:{limitId:'codex',primary:{usedPercent:22,windowDurationMins:300,resetsAt:Math.ceil(Date.now()/1000)+2500},secondary:{usedPercent:40,windowDurationMins:10080}}},
    'thread/turns/list':{data:data[params?.threadId]||[],nextCursor:null},
    'thread/resume':{thread:list.find(t=>t.id===params.threadId)},
    'thread/unsubscribe':{status:'unsubscribed'},
    'thread/fork':{thread:{id:'branch',cwd:'/demo/second',forkedFromId:'b',name:'Other session',status:{type:'idle'}}},
    'thread/start':{thread:{id:'new-thread',cwd:params.cwd,status:{type:'idle'}}},
    'thread/name/set':{},
    'fs/readDirectory':{entries:[{fileName:'src',isDirectory:true},{fileName:'README.md',isFile:true},{fileName:'demo.png',isFile:true}]},
    fuzzyFileSearch:{files:[{path:'src/a file.txt',match_type:'file'}]},
    'skills/list':{data:[{skills:[exampleSkill,{...exampleSkill,name:'disabled-skill',enabled:false}]}]},
    'plugin/installed':{marketplaces:[{plugins:[{name:'sample-plugin',id:'sample@market',installed:true,enabled:true}]}]},
    'app/installed':{apps:[{id:'notes',enabled:true,callable:true}]},
    'app/read':{apps:[{id:'notes',name:'Notes'}]},
    'watch/diff':{text:'Untracked files\nsrc/ui.js'},
    'model/list':{data:[{model:'new-model',displayName:'New Model',description:'For tests',defaultReasoningEffort:'low',
      serviceTiers:[{id:'priority',name:'Fast',description:'Increased usage'}],
      supportedReasoningEfforts:[{reasoningEffort:'low',description:'Low'},{reasoningEffort:'high',description:'High'}]}]},
    'thread/goal/get':{goal:null},
    'mcpServerStatus/list':{data:[{name:'demo-server',runtimeStatus:'connected',tools:{lookup:{}}}]},
    'turn/start':{turn:{id:'turn-2',status:'inProgress',items:[]}},'turn/steer':{},'turn/interrupt':{}
  }[method];
  if(!result)throw Error('Unhandled '+method);
  queueMicrotask(()=>rpc({id,result}));
};
w.webkit={messageHandlers:{agentWatch:{postMessage(packet){
  packets.push(packet);
  if(packet.type==='rpc'){events.push(packet.request);stub(packet.request);}
}}}};
for(const script of $$('script[src]'))w.eval(fs.readFileSync(path.join(ui,script.getAttribute('src')),'utf8'));
const wait=()=>new Promise(resolve=>setTimeout(resolve,65));
const run=async()=>{
  assert.equal(packets[0].type,'ready');
  send('config',{home:'/demo',layout:{}});
  send('connected',{shared:true});await wait();
  assert.match($('#connection').textContent,/Shared/);
  assert.equal($('#subject').textContent,'Test session');
  assert.ok($('#feed').textContent.includes('Ready'));
  assert.ok($('#feed strong'));
  assert.equal($('.session .project-mark').textContent,'OF');
  assert.equal($('.session .session-name').textContent,'Test session');
  $('#groupProjects').click();
  assert.equal($$('.project').length,2);
  $('.project').focus();$('.project').click();
  assert.equal($('.project').getAttribute('aria-expanded'),'false');
  assert.equal(d.activeElement,$('.project'));
  assert.equal($$('.session').length,1);
  const query=$('#query');
  query.value='search-branch';query.dispatchEvent(new w.Event('input'));
  assert.equal($('.session-name').textContent,'Test session');
  assert.equal($$('.session').length,1);
  query.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));
  assert.equal(d.activeElement,$('#draft'));
  $('#groupProjects').click();
  assert.equal($$('.project').length,0);
  assert.equal($$('.session').length,2);
  assert.equal($('#feed .work').open,false);
  assert.equal($('#feed .work summary').textContent,'Worked for 1m 20s');
  assert.equal($$('#feed .work .tool').length,2);
  assert.match($('#feed > .tool').textContent,/check failed/);
  send('key',{command:'find'});
  $('#findText').value='check second';$('#findText').dispatchEvent(new w.Event('input'));
  assert.equal($('#feed .work').open,true);
  $('#dismiss').click();
  $('.answer .copy').click();
  assert.ok(packets.some(p=>p.type==='copy'&&p.text===sampleReply));
  console.log('ok • recent and grouped sessions, branch filtering, focus, activity disclosure and copy');
  assert.equal($('#feed').querySelectorAll('script,img,iframe,[onclick],a[href]').length,0);
  assert.equal($$('.agent').length,2);
  assert.ok($('#limits').textContent.includes('78% left'));
  assert.ok($('#limits').textContent.includes('60% left'));
  assert.equal($('#room'),null);
  assert.equal($('.agent .elapsed').textContent,'1:20');
  assert.equal($$('.agent .run-track')[1].style.visibility,'hidden');
  assert.equal($('#inspector').querySelectorAll('script,img,iframe,[onclick],a[href]').length,0);
  const move=(node,key)=>node.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true}));
  const lead=$('.agent'),child=$$('.agent')[1];
  lead.focus();move(lead,'ArrowRight');
  assert.match($('#ruler output').textContent,/0:01 · 1 agent$/);
  move(lead,'Escape');assert.ok($('#ruler output').hidden);
  move(lead,'ArrowDown');assert.equal(d.activeElement,child);
  child.click();
  assert.ok($('#inspector').textContent.includes('Clock ok'));
  assert.equal(child.getAttribute('aria-pressed'),'true');
  const updateReply=async suffix=>{
    signal('item/completed',{threadId:'child',turnId:'check',item:msg('bb','Clock ok. '.repeat(35)+suffix)});
    await wait();
  };
  await updateReply('Initial');
  const summary=$('#inspector summary[data-key="Response"]');
  summary.click();summary.focus();
  await updateReply('Updated');
  assert.match($('#inspector').textContent,/Updated/);
  assert.equal(d.activeElement,$('#inspector details[open] summary'),'Reply-only updates retain summary focus');
  child.focus();
  signal('item/completed',{threadId:'child',turnId:'check',item:{id:'paths',type:'fileChange',
    changes:[{path:'one.js'},{path:'one.js'},{path:'<img onerror=bad()>'}]}});
  await wait();
  assert.equal(d.activeElement,child);
  const files=$('#inspector [data-key=files]');
  files.focus();files.click();
  assert.equal($$('.agent-log .event').length,2);
  assert.equal($('#inspector img'),null);
  assert.match($('.agent-log').textContent,/one.js/);
  signal('item/completed',{threadId:'child',turnId:'check',item:tool('more')});
  await wait();
  assert.equal(d.activeElement,$('#inspector [data-key=files]'));
  assert.equal(d.activeElement.getAttribute('aria-pressed'),'true');
  $('#inspector [data-key=activity]').click();
  assert.match($('.agent-log').textContent,/check more/);
  for(let i=0;i<5;i++)signal('thread/started',{thread:{...sub,id:'extra'+i,agentNickname:'Extra '+i}});
  await wait();
  assert.equal($$('.agent').length,7);
  assert.equal($('#inspector').dataset.agent,'child');
  move(child,'End');assert.equal(d.activeElement,$$('.agent').at(-1));
  d.activeElement.click();assert.equal($('#inspector').dataset.agent,'extra4');
  for(let i=0;i<5;i++)signal('thread/deleted',{threadId:'extra'+i});
  await wait();
  assert.equal($('#inspector').dataset.agent,'a');
  console.log('ok • timeline, focus, missing timestamps, file list, selection and more than four agents');
  const draft=$('#draft');
  const type=text=>{draft.value=text;draft.setSelectionRange(text.length,text.length);draft.dispatchEvent(new w.Event('input'));};
  const key=(key,extra={})=>draft.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
  const picked=()=>$('#choices [aria-selected=true] .choice-name')?.textContent;
  const chooseFile=()=>new Promise(resolve=>setTimeout(resolve,125));
  const switchTo=name=>$$('.session').find(s=>s.querySelector('.session-name').textContent===name).click();
  type('/');assert.equal($('#palette').hidden,false);assert.equal(picked(),'/status');
  // A tall shell can leave less space above the input than below it.
  $('#workspace').getBoundingClientRect=()=>({top:46,bottom:492});
  $('#compose').getBoundingClientRect=()=>({top:120,bottom:220});
  type('/');assert.ok($('#palette').classList.contains('below-prompt'));
  $('#compose').getBoundingClientRect=()=>({top:384,bottom:480});
  type('/');assert.ok(!$('#palette').classList.contains('below-prompt'));
  key('ArrowDown');assert.equal(picked(),'/model');
  key('ArrowUp');key('Escape');assert.equal($('#palette').hidden,true);assert.equal(draft.value,'/');
  type('/sta');key('Tab');assert.equal(draft.value,'/status ');key('Enter');await wait();
  assert.equal(draft.value,'');assert.match($('#toolResult').textContent,/Test session/);
  assert.match($('#toolResult').textContent,/78% left/);assert.match($('#toolResult').textContent,/60% left/);
  assert.equal(events.some(e=>e.method==='thread/resume'||e.method==='turn/start'),false);
  key('Escape');assert.equal($('#palette').hidden,true);
  type('/resume Test');key('Enter');assert.equal($('#query').value,'Test');
  $('#query').onkeydown({key:'Escape'});
  type('/find ready');key('Enter');assert.equal($('#finder').hidden,false);assert.equal($('#found').textContent,'1/1');
  $('#dismiss').click();
  type('/new Try it');key('Enter');assert.equal($('#subject').textContent,'Try it');
  type('/rename Research');key('Enter');assert.equal($('#subject').textContent,'Research');
  type('/clear');key('Enter');assert.equal($('#subject').textContent,'New session');
  switchTo('Test session');await wait();
  type('draft to keep');$('#promptCommands').click();$('#choices button').click();
  assert.equal(draft.value,'draft to keep');assert.equal($('#paletteTitle').textContent,'Session status');
  type('/unknown');key('Enter');assert.equal(draft.value,'/unknown');assert.match($('#toolResult').textContent,/Unknown command/);
  type('/usage');$('#send').click();await wait();assert.match($('#toolResult').textContent,/Weekly/);
  type('/copy');key('Enter');assert.equal(packets.filter(p=>p.type==='copy').at(-1).text,sampleReply);
  type('/diff');key('Enter');await wait();assert.match($('#toolResult').textContent,/src\/ui.js/);
  type('/mcp verbose');key('Enter');await wait();assert.match($('#toolResult').textContent,/lookup/);
  type('/goal');key('Enter');await wait();assert.match($('#toolResult').textContent,/No goal set/);
  type('/subagents');key('Enter');assert.equal(picked(),'Mocha');key('Enter');assert.match($('#inspector').textContent,/Clock ok/);
  type('/review');key('Enter');key('ArrowDown');key('Enter');assert.equal(draft.value,'/review ');
  type('regular');assert.ok(key('Enter',{shiftKey:true}));assert.ok(key('Enter',{isComposing:true}));
  type('/model');key('Enter');await wait();assert.equal(picked(),'New Model');
  key('Enter');key('ArrowDown');assert.equal(picked(),'high');key('Enter');
  assert.match($('#model').textContent,/new-model · high/);
  type('/fast');key('Enter');await wait();assert.equal(picked(),'Standard');
  key('ArrowDown');key('Enter');assert.match($('#model').textContent,/Fast/);
  type('/fast off');key('Enter');assert.doesNotMatch($('#model').textContent,/Fast/);
  type('/init');key('Enter');assert.match(draft.value,/AGENTS\.md/);
  assert.equal(events.some(r=>r.method==='turn/start'),false);
  type('/plan');key('Enter');assert.equal($('#mode').hidden,false);$('#mode').click();assert.equal($('#mode').hidden,true);
  type('/plan');key('Enter');assert.equal($('#mode').hidden,false);
  type('');$('#promptSkills').click();await wait();assert.equal(draft.value,'$');
  assert.deepEqual($$('.choice-name').map(n=>n.textContent),['$test-tools','$notes','$sample-plugin']);
  type('/apps');key('Enter');await wait();assert.equal(picked(),'$notes');key('Enter');assert.equal(draft.value,'$notes ');
  type('/skills');key('Enter');await wait();assert.equal($$('.choice-name').length,1);key('Tab');assert.equal(draft.value,'$test-tools ');
  assert.equal($$('.reference').length,1);assert.match($('#references').textContent,/skill/);
  $('#references button').click();assert.equal(draft.value,'');assert.ok($('#references').hidden);
  type('Check ');$('#promptFiles').click();await wait();
  $$('.choice').find(n=>n.textContent.includes('demo.png')).click();
  assert.equal(draft.value,'Check @demo.png ');assert.match($('#references').textContent,/image/);
  $('#references button').click();assert.equal(draft.value,'Check ');
  type('/plugins');key('Enter');await wait();assert.equal(picked(),'$sample-plugin');
  key('Enter');assert.match($('#references').textContent,/plugin/);
  type('/mention');key('Enter');await wait();assert.equal(picked(),'@src/');key('Tab');await chooseFile();
  assert.equal(draft.value,'@src/');assert.equal(picked(),'@"src/a file.txt"');key('Enter');assert.equal(draft.value,'@"src/a file.txt" ');
  type('See @old');await chooseFile();assert.ok(slowFile);type('See @new');await chooseFile();
  rpc({id:slowFile,result:{files:[{path:'stale'}]}});await wait();assert.equal(picked(),'@"src/a file.txt"');
  type('See @old');await chooseFile();switchTo('Other session');await wait();
  rpc({id:slowFile,result:{files:[{path:'stale'}]}});await wait();assert.equal($('#palette').hidden,true);
  switchTo('Test session');await wait();assert.equal(draft.value,'See @old');
  console.log('ok • command keys and clicks, local status, model and plan controls, cursor insertion and stale-result isolation');
  draft.value='Save my draft';draft.dispatchEvent(new w.Event('input'));
  switchTo('Other session');await wait();assert.equal(draft.value,'');
  assert.equal($$('.agent').length,1);
  type('Keep my unsent text $test');await wait();key('Enter');$('#send').click();await wait();
  assert.equal($('#writerNotice').hidden,false);assert.equal(draft.value,'Keep my unsent text $test-tools ');
  assert.ok($('#retry').classList.contains('primary'));
  assert.equal(w.getComputedStyle($('#retry')).color,w.getComputedStyle($('#send')).color,
    'Retry must keep the primary button foreground on the accent background');
  assert.equal($('#useShared').hidden,true);
  assert.ok(!$('#alert').textContent.includes('active writer'));
  assert.ok(!events.some(e=>e.method==='thread/fork'||e.method==='turn/start'));
  $('#fork').click();await wait();
  assert.equal($('#writerNotice').hidden,true);assert.equal(draft.value,'Keep my unsent text $test-tools ');
  assert.match($('#subject').textContent,/Branch/);
  assert.equal(events.filter(e=>e.method==='thread/fork').length,1);
  assert.ok(!events.some(e=>e.method==='turn/start'));
  $('#send').click();await wait();
  assert.equal(events.filter(e=>e.method==='turn/start'&&e.params.threadId==='branch').length,1);
  assert.equal(events.find(e=>e.method==='turn/start').params.input[1].path,exampleSkill.path);
  assert.ok(!events.some(e=>e.method==='turn/start'&&e.params.threadId==='b'));
  console.log('ok • conflict copy, explicit branch, draft preserved, no silent retry or send');
  switchTo('Test session');assert.equal(draft.value,'Save my draft');
  $('#send').click();await wait();
  assert.ok(events.some(p=>p.method==='thread/resume'&&p.params.threadId==='a'));
  assert.ok(events.some(p=>p.method==='turn/start'&&p.params.input[0].text==='Save my draft'));
  const settings=events.find(p=>p.method==='turn/start'&&p.params.threadId==='a').params.collaborationMode;
  assert.equal(settings.mode,'plan');assert.equal(settings.settings.reasoning_effort,'high');
  const fields={threadId:'a',turnId:'turn-2'};
  signal('item/completed',{...fields,item:{id:'u',type:'userMessage',content:[{type:'text',text:'Save my draft'}]}});
  signal('item/started',{...fields,item:msg('out','')});
  for(const delta of ['A stream',' of text'])signal('item/agentMessage/delta',{...fields,itemId:'out',delta});
  signal('thread/tokenUsage/updated',{...fields,tokenUsage:{last:{totalTokens:280},modelContextWindow:1000}});
  await wait();assert.match($('#feed').textContent,/A stream of text/);
  assert.equal($('#tokens').textContent,'Context ~28%');
  rpc({id:400,method:'item/commandExecution/requestApproval',params:{...fields,command:'echo test'}});
  await wait();assert.equal($('#request').hidden,false);
  assert.match($('#request').textContent,/echo test/);
  $('#request .primary').click();await wait();
  assert.ok(events.some(r=>r.id===400&&r.result.decision==='accept'));
  assert.equal($('#request').hidden,true);
  type('One more $no');await wait();key('Enter');type(draft.value+'$test');await wait();key('Enter');
  $('#send').click();await wait();
  assert.ok(events.some(r=>r.method==='turn/steer'&&r.params.expectedTurnId==='turn-2'));
  assert.deepEqual(Array.from(events.find(r=>r.method==='turn/steer').params.input.slice(1),i=>i.path),['app://notes',exampleSkill.path]);
  $('#interrupt').click();await wait();assert.ok(events.some(r=>r.method==='turn/interrupt'));
  signal('turn/completed',{threadId:'a',turn:{id:'turn-2',status:'interrupted',items:[]}});
  await wait();assert.match($('#feed').textContent,/interrupted/);
  type('!echo example');key('Enter');await wait();assert.equal(draft.value,'!echo example');
  assert.equal(events.filter(e=>e.method==='thread/shellCommand').length,1);
  assert.match($('#alert').textContent,/cancelled/);type('');
  type('/plan 🐈 Explore $test');await wait();key('Tab');key('Enter');await wait();
  const started=events.filter(e=>e.method==='turn/start').at(-1);
  assert.equal(started.params.collaborationMode.mode,'plan');
  assert.equal(started.params.input[0].text,'🐈 Explore $test-tools');
  assert.equal(started.params.input[1].path,exampleSkill.path);
  assert.equal(started.params.input[0].text_elements[0].byteRange.start,Buffer.byteLength('🐈 Explore '));
  console.log('ok • removable file, image and tool references, speed picker, explicit cancellation, inline plan skill spans');
  send('key',{command:'focus'});assert.ok(d.body.classList.contains('no-nav'));
  send('key',{command:'workspace'});assert.ok(!d.body.classList.contains('no-nav'));
  send('key',{command:'new'});send('project',{cwd:'/demo/new'});
  draft.value='Build';draft.oninput();$('#send').click();await wait();
  assert.equal($('#subject').textContent,'Build');
  assert.equal($('#location').textContent,'~/new');
  console.log('ok • UI, safe Markdown, drafts, history, agents, usage, approvals, streaming, follow-up, stop, new project');
  send('key',{command:'shell'});
  const pane=packets.find(p=>p.type==='spawn');
  assert.equal(pane.cwd,'/demo/new');
  send('bytes',{id:pane.id,data:Buffer.from('test 🐈\r\n').toString('base64')});
  send('key',{command:'splitRight'});send('key',{command:'splitBelow'});
  await wait();
  assert.equal($$('.pty').length,3);
  send('exit',{id:pane.id});await wait();
  assert.equal($$('.pty.ended').length,1);
  $$('.pty.ended button')[0].click();
  assert.equal($$('.pty').length,2);
  assert.equal($$('.split-resize').length,1);
  switchTo('Test session');assert.equal($('#console').hidden,true);
  switchTo('Build');assert.equal($('#console').hidden,false);
  send('offline',{error:'Connection interrupted.'});await wait();
  assert.ok($('#send').disabled);
  assert.equal($('#reconnect').hidden,false);
  send('connected',{shared:false});await wait();
  signal('thread/started',{thread:{id:'empty',name:'Unstored chat',cwd:'/demo/second',status:{type:'notLoaded'}}});
  await wait();switchTo('Unstored chat');await wait();
  assert.equal($('#alert').hidden,true);
  assert.match($('#feed').textContent,/saved (history|transcript)/i);
  assert.doesNotMatch($('#feed').textContent,/thread not loaded/);
  assert.match($('#feed').textContent,/Connect to shared Codex/);
  const prior=events.filter(e=>['turn/start','thread/fork','thread/start'].includes(e.method)).length;
  type('Unsent note');$('#newHere').click();await wait();
  assert.equal(draft.value,'Unsent note');
  assert.equal($('#cwd').textContent,'second');
  switchTo('Other session');await wait();
  type('Try the original');$('#send').click();await wait();
  assert.equal($('#useShared').hidden,false);
  assert.equal(draft.value,'Try the original');
  rpc({id:401,method:'item/commandExecution/requestApproval',params:{threadId:'a',command:'echo test'}});
  $('#useShared').click();await wait();
  assert.ok(!packets.some(p=>p.type==='tryShared'));
  signal('serverRequest/resolved',{threadId:'a',requestId:401});await wait();
  $('#useShared').click();await wait();
  assert.equal(packets.at(-1).type,'tryShared');
  assert.equal($('#send').disabled,true);
  send('sharedUnavailable');await wait();
  assert.match($('#connection').textContent,/Standalone/);
  assert.equal($('#send').disabled,false);
  assert.equal(draft.value,'Try the original');
  $('#useShared').click();locked=false;send('connected',{shared:true});await wait();
  assert.match($('#connection').textContent,/Shared/);
  assert.ok($('#alert').hidden && $('#writerNotice').hidden);
  assert.equal(events.filter(e=>['turn/start','thread/fork','thread/start'].includes(e.method)).length,prior);
  assert.equal(draft.value,'Try the original');
  $('#send').click();await wait();
  const original=events.filter(e=>e.method==='turn/start'&&e.params.threadId==='b');
  assert.equal(original.length,1);
  assert.equal(original[0].params.input[0].text,'Try the original');
  assert.equal($('#writerNotice').hidden,true);
  switchTo('Test session');await wait();
  assert.ok(!events.some(e=>e.method==='thread/unsubscribe'&&e.params.threadId==='b'));
  signal('turn/completed',{threadId:'b',turn:{id:'turn-2',status:'completed',items:[]}});
  await wait();
  assert.equal(events.filter(e=>e.method==='thread/unsubscribe'&&e.params.threadId==='b').length,1);
  console.log('ok • missing history, shared retry, no silent sends and idle release');
  assert.equal(errors.length,0);
  console.log('ok • xterm multi-pane initialization, output, exit, session isolation and disconnect');
};
run().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>w.close());

// Both agents in the real window scripts, with scripted Codex and Claude hosts.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {JSDOM,VirtualConsole}=require('jsdom');
const ui=path.resolve(__dirname,'../UI');
const wait=()=>new Promise(resolve=>setTimeout(resolve,70));

function open({codex=true,claude=true,layout={},signedOut=false,sessions}={}) {
  const errors=[],packets=[],console=new VirtualConsole();
  console.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(fs.readFileSync(path.join(ui,'index.html'),'utf8'),
    {runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:console,url:'file://'+ui+'/index.html'});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q),$$=q=>[...d.querySelectorAll(q)];
  w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
  w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
  w.TextDecoder=TextDecoder;w.TextEncoder=TextEncoder;
  w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLCanvasElement.prototype.getContext=()=>null;
  const state={elsewhere:false};
  const send=(type,values)=>w.agentWatchReceive({type,...values});
  const line=(key,frame)=>send('claude',{event:'line',key,line:JSON.stringify(frame)});
  const rows=[{type:'user',uuid:'p1',timestamp:'2026-12-20T01:00:00Z',message:{content:'Saved question'}},
    {type:'assistant',uuid:'r1',parentUuid:'p1',timestamp:'2026-12-20T01:00:05Z',
      message:{id:'m1',model:'claude-test',stop_reason:'end_turn',content:[{type:'text',text:'Saved answer'}]}}];
  const saved=sessions||[{id:'c1',title:'Claude chat',cwd:'/demo/app',updatedAt:300}];
  const native=packet=>{
    const answer=result=>queueMicrotask(()=>send('claude',{event:'reply',id:packet.id,result}));
    switch(packet.op){
      case 'check':answer({elsewhere:state.elsewhere});break;
      case 'list':answer({sessions:saved});break;
      case 'read':answer({rows});break;
      case 'start':answer({});break;
      case 'send': {
        const {type,id,subtype,value}=packet.frame;
        if(type!=='request')break;
        const response={initialize:{current_permission_mode:'default',
            account:signedOut?{tokenSource:'none',apiProvider:'firstParty'}:{subscriptionType:'Claude Max'},
            models:[{value:'default',displayName:'Default',description:'Best',resolvedModel:'claude-test'},{value:'opus',displayName:'Opus',description:'Big',resolvedModel:'claude-big',supportedEffortLevels:['low','high']}],
            commands:[{name:'security-review',description:'Check security'},{name:'init',description:'Set up'},{name:'__hidden'}]},
          get_usage:{rate_limits:signedOut?null:{five_hour:{utilization:10},seven_day:{utilization:20}}},
          set_permission_mode:{mode:value}}[subtype]||{};
        queueMicrotask(()=>line(packet.key,{type:'control_response',response:{request_id:id,subtype:'success',response}}));
      }
    }
  };
  const server=({id,method,params})=>{
    if(!method||method==='initialized')return;
    const result={initialize:{},'account/read':{account:{type:'chatgpt'}},
      'account/rateLimits/read':{rateLimits:{limitId:'codex',primary:{usedPercent:50,windowDurationMins:300}}},
      'thread/list':{data:params?.sourceKinds?.includes('subAgentThreadSpawn')?[]:[{id:'x1',name:'Codex chat',cwd:'/demo/app',updatedAt:200,status:{type:'idle'}}]},
      'thread/turns/list':{data:[]},'thread/unsubscribe':{},'watch/diff':{text:'Changed'}}[method];
    if(!result)throw Error('Unhandled '+method);
    queueMicrotask(()=>send('rpc',{line:JSON.stringify({id,result})}));
  };
  w.webkit={messageHandlers:{agentWatch:{postMessage(packet){
    packets.push(packet);
    if(packet.type==='rpc')server(packet.request);
    if(packet.type==='claude')native(packet);
  }}}};
  for(const script of $$('script[src]'))w.eval(fs.readFileSync(path.join(ui,script.getAttribute('src')),'utf8'));
  send('config',{home:'/demo',claude,layout});
  if(codex)send('connected',{shared:false});else send('offline',{error:'Codex could not be found.'});
  const draft=$('#draft');
  const type=text=>{draft.value=text;draft.setSelectionRange(text.length,text.length);draft.dispatchEvent(new w.Event('input'));};
  const key=name=>draft.dispatchEvent(new w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
  const frames=kind=>packets.filter(p=>p.op==='send'&&p.frame.type===kind).map(p=>p.frame);
  const pick=label=>$$('.choice').find(c=>c.querySelector('.choice-name').textContent===label).click();
  return {w,$,$$,packets,errors,send,line,type,key,frames,pick,draft,state};
}
const windows=[],start=options=>{const app=open(options);windows.push(app);return app;};

async function both() {
  const {$,$$,packets,line,type,key,frames,pick,draft,state,errors,send,w}=start();
  await wait();await wait();
  assert.deepEqual($$('.session-name').map(n=>n.textContent),['Claude chat','Codex chat']);
  assert.deepEqual($$('.agent-tag').map(n=>n.textContent),['Claude','Codex']);
  assert.equal($('#subject').textContent,'Claude chat','The newest session of either agent opens first');
  assert.match($('#feed').textContent,/Saved answer/);
  assert.equal($('#connection').textContent,'Claude');
  assert.equal($('#usageTitle').textContent,'Claude usage remaining');
  assert.match($('#limits').textContent,/90% left/);
  assert.equal($('.agent').textContent.includes('Claude'),true);
  assert.ok($('#agent').disabled);
  const open=name=>$$('.session').find(s=>s.querySelector('.session-name').textContent===name).click();
  open('Codex chat');await wait();
  assert.match($('#connection').textContent,/Codex/);assert.match($('#limits').textContent,/50% left/);
  $('#query').value='claude';$('#query').dispatchEvent(new w.Event('input'));
  assert.equal($$('.session').length,1);
  $('#query').value='';$('#query').dispatchEvent(new w.Event('input'));
  console.log('ok • both agents in one list, with their own history, connection and usage');

  send('key',{command:'new'});
  assert.equal($('#agent').textContent,'Codex');
  $('#agent').click();pick('Claude');
  assert.equal($('#agent').textContent,'Claude');
  assert.ok(packets.some(p=>p.type==='layout'&&p.value.claude===true));
  assert.match($('#model').textContent,/Claude default/);
  type('/');await wait();
  const names=$$('.choice-name').map(n=>n.textContent);
  assert.ok(names.includes('/security-review')&&names.includes('/init')&&names.includes('/plan'));
  assert.ok(!names.includes('/goal')&&!names.includes('/fast')&&!names.includes('/__hidden'));
  type('/goal win');key('Enter');await wait();
  assert.match($('#toolResult').textContent,/no command with this name/);assert.equal(draft.value,'/goal win');
  type('/model');key('Enter');await wait();pick('Opus');pick('high');
  assert.match($('#model').textContent,/opus · high/);
  type('!ls');key('Enter');assert.match($('#toolResult').textContent,/⌘J/);assert.equal(draft.value,'!ls');
  assert.equal(packets.filter(p=>p.request?.method==='thread/shellCommand').length,0);
  console.log('ok • agent picker, its commands and models, and no Codex-only actions');

  type('<img src=x onerror=bad()> Build it');key('Enter');await wait();
  const launch=packets.find(p=>p.op==='start'&&p.mode==='session');
  assert.equal(launch.model,'opus');assert.equal(launch.cwd,'/demo/app');
  const chat=launch.key,[message]=frames('user');
  assert.match(message.text,/Build it/);
  line(chat,{type:'user',isReplay:true,uuid:message.uuid,message:{content:message.text}});
  line(chat,{type:'stream_event',event:{type:'message_start',message:{id:'m9'}}});
  line(chat,{type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text'}}});
  line(chat,{type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Streaming **now**'}}});
  await wait();
  assert.equal($('#feed .answer strong').textContent,'now');
  assert.equal($('#feed').querySelectorAll('img').length,0);
  assert.ok(packets.some(p=>p.type==='running'&&p.count===1));
  line(chat,{type:'control_request',request_id:'ask',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',tool_use_id:'t1',
    input:{questions:[{question:'Which parts?',multiSelect:true,options:[{label:'UI'},{label:'API'},{label:'Docs'}]}]}}});
  await wait();
  const boxes=$$('#request input[type=checkbox]');
  assert.equal(boxes.length,3);boxes[0].click();boxes[2].click();
  $('#request .primary').click();await wait();
  assert.equal(frames('answer').at(-1).input.answers['Which parts?'],'UI, Docs');
  line(chat,{type:'control_request',request_id:'fetch',request:{subtype:'can_use_tool',tool_name:'WebFetch',tool_use_id:'t2',input:{url:'https://example.org/<b>'}}});
  await wait();
  assert.match($('#request').textContent,/Allow WebFetch\?/);assert.equal($('#request b'),null);
  $('#request .primary').click();
  assert.equal(frames('answer').at(-1).allow,true);
  line(chat,{type:'result',subtype:'success',terminal_reason:'completed'});await wait();
  assert.equal($('#busy').hidden,true);
  console.log('ok • send, stream, questions with several answers and tool approvals');

  open('Claude chat');await wait();
  state.elsewhere=true;
  type('Keep this');key('Enter');await wait();
  assert.equal($('#writerNotice').hidden,false);
  assert.match($('#writerNotice').textContent,/another Claude Code session/);
  assert.equal($('#useShared').hidden,true);assert.equal(draft.value,'Keep this');
  assert.equal(frames('user').length,1);
  send('offline',{error:'Codex stopped.'});await wait();
  assert.equal($('#alert').hidden,true,'A Codex problem does not cover a Claude chat');
  assert.equal($('#send').disabled,false);
  assert.equal(errors.length,0);
  console.log('ok • open-elsewhere notice, kept draft and independent connections');
}
async function single() {
  const only=start({codex:false});
  await wait();await wait();
  assert.equal(only.$('#subject').textContent,'Claude chat');
  only.send('key',{command:'new'});
  assert.equal(only.$('#agent').textContent,'Claude');
  const empty=start({codex:false,sessions:[]});
  await wait();await wait();
  assert.equal(empty.$('#agent').textContent,'Claude');
  const out=start({signedOut:true});
  await wait();await wait();
  assert.match(out.$('#alert').textContent,/claude auth login/);assert.ok(out.$('#send').disabled);
  const none=start({claude:false});
  await wait();await wait();
  assert.equal(none.$('#agent').hidden,true);assert.equal(none.$$('.agent-tag').length,0);
  assert.equal(none.$('#subject').textContent,'Codex chat');
  assert.ok(!none.packets.some(p=>p.type==='claude'));
  const remembered=start({layout:{claude:1}});
  await wait();await wait();
  remembered.$$('.session')[1].click();remembered.send('project',{cwd:'/demo/other'});
  assert.equal(remembered.$('#agent').textContent,'Claude');
  for(const app of windows)assert.equal(app.errors.length,0);
  console.log('ok • Claude only, Codex only, signed out and a remembered choice');
}
Promise.all([both(),single()]).catch(e=>{console.error(e.stack);process.exitCode=1;})
  .finally(()=>{for(const {w} of windows)w.close();});

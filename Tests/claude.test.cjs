// The Claude bridge against scripted native replies. No CLI is needed here.
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../UI/model.js');require('../UI/completions.js');require('../UI/claude.js');
const {Bridge,history,currentPath,typed,limits,signedIn}=WatchClaude;
const tick=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
const childId=call=>'chat:'+call;
const at=second=>new Date(1.8e12+second*1000).toISOString();
let clock=0;
const user=(uuid,parentUuid,content,extra)=>({type:'user',uuid,parentUuid,timestamp:at(++clock),message:{role:'user',content},...extra});
const reply=(uuid,parentUuid,id,content,stop_reason='end_turn')=>({type:'assistant',uuid,parentUuid,timestamp:at(++clock),
  message:{id,model:'claude-test',stop_reason,usage:{input_tokens:10},content:typeof content==='string'?[{type:'text',text:content}]:content}});

// Answers like the native host, with a process that accepts every request.
function setup({mode='default',elsewhere=()=>false,rows=[]}={}) {
  const packets=[];
  const bridge=new Bridge(packet=>{
    packets.push(packet);
    const answer=(result,error)=>queueMicrotask(()=>bridge.receive({event:'reply',id:packet.id,result,error}));
    if(packet.op==='check')answer({elsewhere:elsewhere()});
    if(packet.op==='start')answer({});
    if(packet.op==='read')answer({rows});
    if(packet.op==='send'&&packet.frame.type==='request'){
      const {id,subtype,value}=packet.frame;
      const response=subtype==='initialize'?{current_permission_mode:mode}:subtype==='set_permission_mode'?{mode:value}:{};
      queueMicrotask(()=>line(packet.key,{type:'control_response',response:{request_id:id,subtype:'success',response}}));
    }
  },()=>({}));
  const line=(key,frame)=>bridge.receive({event:'line',key,line:JSON.stringify(frame)});
  const client=bridge.connect(new Watch.Client(p=>p.type==='rpc'&&bridge.handle(p.request),()=>{},'claude'));
  client.connected=true;client.connecting=false;
  const t=client.upsert({id:'chat',cwd:'/demo',status:{type:'idle'}});
  const sent=type=>packets.filter(p=>p.op==='send'&&p.frame.type===type).map(p=>p.frame);
  const asked=subtype=>sent('request').filter(f=>f.subtype===subtype).map(f=>f.value);
  const finish=(extra={})=>line('chat',{type:'result',subtype:'success',terminal_reason:'completed',...extra});
  const exit=()=>bridge.receive({event:'exit',key:'chat'});
  return {packets,bridge,client,t,line,sent,asked,finish,exit};
}

test('history follows the current path after a rewind',()=>{
  const rows=[user('one',null,'First'),reply('a','one','m1','Answer one'),
    user('dropped','a','Abandoned'),reply('b','dropped','m2','Old answer'),
    user('two','a','Second'),reply('c','two','m3','Answer two')];
  const {turns}=history(rows,{childId,keep:currentPath(rows).keep});
  assert.deepEqual(turns.map(t=>t.id),['one','two']);
  // An earlier page has to continue from the parent the newer page needs.
  const page=currentPath(rows.slice(4));
  assert.equal(page.want,'a');
  assert.deepEqual(history(rows.slice(0,4),{childId,keep:currentPath(rows.slice(0,4),page.want).keep}).turns.map(t=>t.id),['one']);
});

test('stored commands, notes and compaction summaries are not shown as messages',()=>{
  assert.equal(typed('<command-message>x</command-message>\n<command-name>/review</command-name>\n<command-args>src</command-args>'),'/review src');
  assert.equal(typed('<bash-input>ls</bash-input>'),'!ls');
  for(const hidden of ['<local-command-stdout>x</local-command-stdout>','<task-notification>x</task-notification>','[Request interrupted by user]'])
    assert.equal(typed(hidden),'');
  assert.equal(typed('Fix <div> please'),'Fix <div> please');
  const rows=[user('model',null,'<command-name>/model</command-name>'),
    user('out','model','<local-command-stdout>Set</local-command-stdout>'),
    user('sum','out','Summary of everything',{isCompactSummary:true}),
    user('real','sum','Hello'),reply('a','real','m1','Hi')];
  assert.deepEqual(history(rows,{childId}).turns.map(t=>t.id),['real']);
});

test('an unfinished turn is running only while another process has it open',()=>{
  const rows=[user('one',null,'Go'),reply('a','one','m1',[{type:'tool_use',id:'x',name:'Bash',input:{command:'ls'}}],'tool_use')];
  assert.equal(history(rows,{childId}).turns[0].status,'interrupted');
  assert.equal(history(rows,{childId,live:true}).turns[0].status,'inProgress');
  const stopped=[...rows,user('s','a','[Request interrupted by user for tool use]')];
  assert.equal(history(stopped,{childId,live:true}).turns[0].status,'interrupted');
});

test('usage limits and sign-in states',()=>{
  const usage=limits({rate_limits:{five_hour:{utilization:25,resets_at:at(0)},seven_day:{utilization:40},
    model_scoped:[{display_name:'Opus',utilization:90}]}});
  assert.deepEqual(Watch.windows(usage.rateLimits).map(w=>[w.label,w.left]),[['5h',75],['Weekly',60]]);
  assert.equal(usage.rateLimitsByLimitId['claude-Opus'].primary.usedPercent,90);
  assert.deepEqual(Watch.windows(limits({rate_limits:null}).rateLimits),[]);
  assert.ok(!signedIn({tokenSource:'none',apiProvider:'firstParty'}));
  assert.ok(signedIn({subscriptionType:'Claude Max',apiProvider:'firstParty'}));
  assert.ok(signedIn({tokenSource:'none',apiKeySource:'ANTHROPIC_API_KEY'}));
  assert.ok(signedIn({apiProvider:'bedrock'}));
});

test('only chosen skill references become slash commands',()=>{
  const {bridge}=setup();
  const text='🐈 $demo costs $demo dollars';
  const input=WatchCompletions.inputs(text,[{start:3,end:8,label:'$demo',kind:'skill',item:{type:'skill',name:'demo',path:'claude:demo'}}]);
  assert.equal(bridge.prompt(input),'🐈 /demo costs $demo dollars');
});

test('a reported model is never pinned, and a picked one is sent once',async()=>{
  const {client,t,asked,finish}=setup();
  t.model='claude-test';t.mode='plan';
  await client.send(t,'Plan it',null,{mode:'plan'});
  assert.deepEqual(asked('set_model'),[]);
  assert.deepEqual(asked('set_permission_mode'),['plan']);
  finish();
  t.nextSettings={model:'opus',effort:'high'};
  await client.send(t,'Again');
  assert.deepEqual([asked('set_model'),asked('effort')],[['opus'],['high']]);
});

test('plan mode survives closing and reopening a chat',async()=>{
  const {client,t,asked,finish,exit,sent}=setup();
  await client.send(t,'Plan it',null,{mode:'plan'});
  finish();await client.releaseIdle(t);exit();
  await client.send(t,'Continue');
  assert.deepEqual(asked('set_permission_mode'),['plan','plan']);
  assert.equal(t.mode,'plan');
  assert.equal(sent('user').length,2);
});

test('a chat left mid-task stays open until its background work is reported',async context=>{
  const {client,t,line,finish,packets}=setup();
  const stops=()=>packets.filter(p=>p.op==='stop').length;
  await client.send(t,'Go');
  line('chat',{type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'job'}]});
  finish();await client.releaseIdle(t);
  assert.equal(stops(),0);
  context.mock.timers.enable({apis:['setTimeout']});
  line('chat',{type:'system',subtype:'background_tasks_changed',tasks:[]});
  line('chat',{type:'stream_event',event:{type:'message_start',message:{id:'report'}}});
  assert.equal(t.running,'auto-report');
  context.mock.timers.tick(5000);
  assert.equal(stops(),0);
  finish();
  assert.equal(stops(),1);
});

test('a chat opened elsewhere while idle here is not written to',async()=>{
  let other=false;
  const {client,t,sent,finish}=setup({elsewhere:()=>other});
  await client.send(t,'First');finish();
  other=true;
  await assert.rejects(client.send(t,'Second'),{code:'writerConflict'});
  assert.equal(sent('user').length,1);
  assert.ok(t.writerConflict&&!t.attached);
});

test('requests this app does not support are refused, and a crash ends the turn',async()=>{
  const {client,t,line,sent,exit}=setup();
  await client.send(t,'Go');
  line('chat',{type:'control_request',request_id:'hook',request:{subtype:'hook_callback'}});
  assert.deepEqual(sent('answer').at(-1),{type:'answer',id:'hook'});
  line('chat',{type:'control_request',request_id:'web',request:{subtype:'can_use_tool',tool_name:'WebFetch',tool_use_id:'w',input:{url:'https://example.org'}}});
  assert.equal(client.requests.get('web').method,'item/tool/requestApproval');
  assert.equal(client.state(t),'waiting');
  exit();await tick();
  assert.equal(client.requests.size,0);
  assert.equal(t.turns.at(-1).status,'failed');
  assert.equal(t.running,null);
});

test('skipped questions are declined with an explanation',async()=>{
  const {client,t,line,sent}=setup();
  await client.send(t,'Go');
  line('chat',{type:'control_request',request_id:'q',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',tool_use_id:'q',
    input:{questions:[{question:'Which?',options:[{label:'A'}]}]}}});
  client.reply('q',{answers:{}});
  assert.match(sent('answer').at(-1).message,/skipped/);
});

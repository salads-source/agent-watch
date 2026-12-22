const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../UI/model.js');
const {Client,contextPercent,mergeLimits,windows,countdown,now}=Watch;
const thread=(id='t1')=>({id,preview:'Test',cwd:'/project',status:{type:'idle'}});
const fresh=()=>{
  const sent=[];
  const client=new Client(x=>sent.push(x.request));
  const t=client.upsert(thread());
  client.connected=true;
  const signal=(method,p)=>client.receive({method,params:{threadId:t.id,turnId:'turn1',...p}});
  return {client,t,sent,signal};
};

test('context used is independent of each account limit remaining',()=>{
  assert.equal(contextPercent({modelContextWindow:1000,last:{totalTokens:315}}),32);
  assert.equal(contextPercent({last:{totalTokens:315}}),null);
  assert.equal(contextPercent({modelContextWindow:100,last:{totalTokens:200}}),100);
  const weekly={usedPercent:65,windowDurationMins:10080,resetsAt:152300};
  const limits={rateLimits:{limitId:'codex',primary:{usedPercent:12},secondary:weekly}};
  const merged=mergeLimits(limits,{limitId:'codex',primary:{usedPercent:40,windowDurationMins:300},secondary:null});
  assert.deepEqual(windows(merged.rateLimits).map(w=>[w.label,w.left]),[['5h',60],['Weekly',35]]);
  const next=mergeLimits(merged,{limitId:'another',primary:{usedPercent:101}});
  assert.equal(windows(next.rateLimitsByLimitId.another)[0].left,0);
  assert.equal(next.rateLimits.primary.usedPercent,40);
  assert.equal(countdown(7200,3600),'Resets in 1h 0m');
  assert.equal(countdown(7200,7200),'Awaiting update');
  assert.deepEqual(windows(undefined),[]);
});

test('interleaved notifications stay within their own session',()=>{
  const {client,t,signal}=fresh();
  const other=client.upsert(thread('t2'));
  for(const row of [t,other]){
    signal('turn/started',{threadId:row.id,turn:{id:'turn1',status:'inProgress',items:[]}});
    signal('item/agentMessage/delta',{threadId:row.id,itemId:'same',delta:row.id});
  }
  signal('item/completed',{item:{id:'internal',type:'reasoning',content:['excluded']}});
  signal('turn/completed',{turn:{id:'turn1',status:'completed',items:[]}});
  assert.equal(t.turns[0].items.length,1);
  assert.equal(t.turns[0].items[0].text,'t1');
  assert.equal(other.turns[0].items[0].text,'t2');
  assert.equal(client.state(t),'done');
  assert.equal(client.state(other),'working');
});

test('turn completion arriving before turn/start reply stays final',async()=>{
  const {client,t,sent,signal}=fresh();
  t.attached=true;
  const future=client.send(t,'A quick task');
  const turn={id:'turn1',items:[],status:'inProgress'};
  signal('turn/started',{turn});
  signal('turn/completed',{turn:{...turn,status:'completed'}});
  client.receive({id:sent[0].id,result:{turn}});
  await future;
  assert.equal(client.state(t),'done');
  assert.equal(t.running,null);
  assert.equal(t.sendingText,'');
});

test('can discover multiple child agents, follow up with an agent, and stop work',()=>{
  const {client,t,signal}=fresh();
  const event=(kind,ts)=>signal('item/completed',{item:{type:'subAgentActivity',id:kind+ts,kind,agentPath:'/root/art',agentThreadId:'child',startedAtMs:ts*1000}});
  event('started',10);
  const child=client.children(t.id)[0];
  assert.equal(client.state(child),'working');
  event('completed',15);assert.equal(client.state(child),'done');
  event('started',21);assert.equal(client.children(t.id).length,1);assert.equal(child.agentEnd,null);
  event('interrupted',23);assert.equal(client.state(child),'stopped');
  signal('item/completed',{item:{id:'spawn',type:'collabAgentToolCall',tool:'spawnAgent',
    prompt:'Check layout',receiverThreadIds:['b','c'],agentsStates:{b:{status:'running'},c:{status:'errored'}}}});
  assert.equal(client.children(t.id).length,3);
  assert.equal(client.threads.get('c').assignment,'Check layout');
  assert.equal(client.state(client.threads.get('c')),'failed');
  assert.equal(client.state(client.threads.get('b')),'working');
});

test('event-only metadata can flag other clients, but never runs a turn',async()=>{
  const {client,t,sent}=fresh();
  const sample={id:t.id,at:now()-10,modified:now(),state:'working',bytes:72};
  client.observe([sample]);
  assert.equal(client.state(t),'working');
  await assert.rejects(client.send(t,'not yet'),/another client/);
  assert.equal(sent.length,0);
  client.observe([{...sample,state:'done',bytes:99}]);
  assert.equal(client.state(t),'done');
  const stale=client.upsert(thread('stale'));
  client.observe([{...sample,id:stale.id,modified:now()-3601}]);
  assert.notEqual(client.state(stale),'working');
});

test('approval is never accepted implicitly or twice',()=>{
  const {client,t,sent}=fresh();
  client.receive({id:91,method:'item/fileChange/requestApproval',params:{threadId:t.id}});
  assert.equal(sent.length,0);assert.equal(client.state(t),'waiting');
  client.reply(91,{decision:'decline'});
  client.reply(91,{decision:'accept'});
  assert.deepEqual(sent,[{id:91,result:{decision:'decline'}}]);
  client.receive({id:92,method:'unsupported',params:{}});
  assert.equal(sent[1].error.code,-32601);
});

test('history pages merge in order and preserve current in-flight content',async()=>{
  const {client,t,sent}=fresh();
  function reply(id,nextCursor){
    client.receive({id:sent.at(-1).id,result:{nextCursor,data:[{id:'t'+id,startedAt:id,status:'completed',items:[]}]}});
  }
  const first=client.history(t);
  reply(3,'first');await first;
  const older=client.history(t,{older:true});assert.equal(sent.at(-1).params.cursor,'first');
  reply(1,null);await older;
  assert.deepEqual(t.turns.map(m=>m.id),['t1','t3']);
  const race=client.history(t);
  client.begin(t,{id:'t4',status:'inProgress',startedAt:4,items:[{type:'agentMessage',id:'out',text:'live'}]});
  reply(4,null);await race;
  assert.equal(t.turns.at(-1).items[0].text,'live');
});

test('disconnect rejects calls and clears permissions and attachment state',async()=>{
  const {client,t}=fresh();
  t.attached=true;
  const pending=client.rpc('thread/list');
  client.receive({method:'item/commandExecution/requestApproval',id:1,params:{threadId:t.id}});
  client.offline('Server stopped');
  await assert.rejects(pending,/Server stopped/);
  assert.equal(t.attached,false);
  assert.equal(client.requests.size,0);assert.equal(client.pending.size,0);
});

test('an active shared turn can be steered only by its expected turn ID',async()=>{
  const {client,t,sent}=fresh();
  client.shared=true;
  t.remote=true;
  t.status={type:'active',activeFlags:[]};
  t.turns.push({id:'visible-turn',status:'inProgress',items:[]});
  const future=client.send(t,'An explicit follow-up');
  assert.equal(sent[0].method,'thread/resume');
  client.receive({id:sent[0].id,result:{thread:{...thread(),status:{type:'active',activeFlags:[]}}}});
  await Promise.resolve();
  assert.equal(sent[1].method,'turn/steer');
  assert.equal(sent[1].params.expectedTurnId,'visible-turn');
  client.receive({id:sent[1].id,result:{}});
  await future;
});

test('a remote turn without a matching ID stays read-only',async()=>{
  const {client,t,sent}=fresh();
  client.shared=true;
  t.remote=true;
  t.status={type:'active',activeFlags:[]};
  await assert.rejects(client.send(t,'Hold this'),/another client/);
  assert.equal(sent.length,0);
});

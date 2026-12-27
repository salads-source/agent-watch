// Exercise the same client and JSON-RPC callbacks as the native bridge.
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../UI/model.js');
const thread={id:'chat',cwd:'/demo',status:{type:'idle'}};
const answer={id:'recent',status:'completed',items:[{id:'reply',type:'agentMessage',text:'Saved response'}]};
function setup() {
  const calls=[];
  const client=new Watch.Client(({request})=>calls.push(request));
  client.connected=true;
  client.connecting=false;
  const t=client.upsert(thread);
  t.draft='Keep me';
  function reply(result,error) {
    client.receive({id:calls.at(-1).id,result,error:error&&{message:error}});
  }
  return {client,t,calls,reply};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('an unloaded thread can fall back to saved turns without claiming the writer',async()=>{
  const {client,t,calls,reply}=setup();
  const read=client.history(t);
  reply(null,'thread not loaded: chat');
  await tick();
  assert.equal(calls.at(-1).method,'thread/read');
  assert.deepEqual(calls.at(-1).params,{threadId:t.id,includeTurns:true});
  reply({thread:{...thread,turns:[answer]}});
  await read;
  assert.equal(t.historyError,'');
  assert.equal(t.turns[0].items[0].text,'Saved response');
  assert.equal(t.draft,'Keep me');
  assert.ok(!t.attached);
  assert.deepEqual(calls.map(c=>c.method),['thread/turns/list','thread/read']);
});

test('only a complete history refresh clears the earlier-page cursor',async()=>{
  const {client,t,reply}=setup();
  const first=client.history(t);
  reply({data:[answer],nextCursor:'older'});
  await first;

  const refresh=client.history(t);
  reply({data:[answer],nextCursor:'newer-boundary'});
  await refresh;
  assert.equal(t.older,'older');

  const fallback=client.history(t);
  reply(null,'thread not loaded: chat');
  await tick();
  reply({thread:{...thread,turns:[{id:'first',status:'completed',items:[]},answer]}});
  await fallback;
  assert.equal(t.turns.length,2);
  assert.equal(t.older,null);
});

test('missing rollouts keep the draft and recover on a later read without creating a thread',async()=>{
  const {client,t,calls,reply}=setup();
  const read=client.history(t);
  reply(null,'thread not loaded: chat');
  await tick();
  reply(null,'thread not loaded: chat');
  await read;
  assert.equal(t.historyUnavailable,true);
  assert.equal(t.historyError,'');
  assert.equal(t.draft,'Keep me');
  const retry=client.history(t);
  reply({data:[answer],nextCursor:null});
  await retry;
  assert.equal(t.historyUnavailable,false);
  assert.equal(t.historyError,'');
  assert.equal(t.turns.length,1);
  assert.deepEqual(calls.map(c=>c.method),['thread/turns/list','thread/read','thread/turns/list']);
});

test('the fallback never replaces unrelated history or retries unrelated errors',async()=>{
  const {client,t,calls,reply}=setup();
  t.turns=[answer];t.older='cursor';
  const older=client.history(t,{older:true});
  reply(null,'thread not loaded: chat');
  await older;
  const refresh=client.history(t);
  reply(null,'Permission denied');
  await refresh;
  assert.equal(t.historyError,'Permission denied');
  assert.deepEqual(calls.map(c=>c.method),['thread/turns/list','thread/turns/list']);
  assert.equal(t.older,'cursor');
  assert.deepEqual(t.turns,[answer]);
});

test('cached messages survive a failed refresh and the UI never shows an internal ID',async()=>{
  const {client,t,reply}=setup();
  t.turns=[answer];
  const read=client.history(t);
  reply(null,'thread not loaded: private-thread-id');
  await tick();
  reply(null,'thread not loaded: private-thread-id');
  await read;
  assert.deepEqual(t.turns,[answer]);
  assert.match(t.historyError,/refresh/i);
  assert.doesNotMatch(t.historyError,/private-thread-id/);
  assert.ok(!t.historyUnavailable);
});

test('a mismatched read or resume never imports or sends to a different chat',async()=>{
  const {client,t,calls,reply}=setup();
  const wrong={thread:{...thread,id:'other',turns:[answer]}};
  const read=client.history(t);
  reply(null,'thread not loaded: chat');
  await tick();
  reply(wrong);
  await read;
  assert.deepEqual(t.turns,[]);
  const send=client.send(t,t.draft);
  reply(wrong);
  await assert.rejects(send,/selected chat/);
  assert.equal(calls.at(-1).method,'thread/resume');
  assert.equal(t.draft,'Keep me');
});

test('a live turn that starts during a fallback read wins over the old snapshot',async()=>{
  const {client,t,reply}=setup();
  t.older='older';
  const read=client.history(t);
  reply(null,'thread not loaded: chat');
  await tick();
  client.begin(t,{id:'live',status:'inProgress',items:[]});
  reply({thread:{...thread,turns:[answer]}});
  await read;
  assert.equal(t.running,'live');
  assert.equal(t.older,'older');
  assert.deepEqual(t.turns.map(turn=>turn.id),['live']);
});

for(const method of ['thread/closed','thread/status/changed']){
  test(method+' invalidates the idle attachment before the next send',async()=>{
    const {client,t,calls,reply}=setup();
    t.attached=true;
    client.receive({method,params:{threadId:t.id,status:{type:'notLoaded'}}});
    const send=client.send(t,'Same conversation');
    const first=calls[0].method;
    if(first==='thread/resume'){
      reply({thread});
      await tick();
    }
    reply({turn:{id:'new',status:'inProgress',items:[]}});
    await send;
    assert.deepEqual(calls.map(c=>c.method),['thread/resume','turn/start']);
    assert.ok(calls.every(c=>c.params.threadId===t.id));
  });
}

test('a stale attachment is cleared on rejection, with no implicit send or fork',async()=>{
  const {client,t,calls,reply}=setup();
  t.attached=true;
  const send=client.send(t,'Same conversation');
  reply(null,'thread not found: chat');
  await assert.rejects(send);
  assert.equal(t.attached,false);
  assert.equal(t.draft,'Keep me');
  assert.deepEqual(calls.map(c=>c.method),['turn/start']);
  const next=client.send(t,'Same conversation');
  reply(null,'thread chat already has an active writer');
  await assert.rejects(next,{code:'writerConflict'});
  assert.deepEqual(calls.map(c=>c.method),['turn/start','thread/resume']);
});

test('leaving a chat can release only an idle attachment, once',async()=>{
  const {client,t,calls,reply}=setup();
  t.attached=true;
  for(const prop of ['running','remote','sending','branching']){
    t[prop]=true;await client.releaseIdle(t);t[prop]=false;
  }
  client.requests.set(9,{params:{threadId:t.id}});
  await client.releaseIdle(t);
  client.requests.clear();
  assert.equal(calls.length,0);
  const release=client.releaseIdle(t);
  await client.releaseIdle(t);
  assert.deepEqual(calls.map(c=>c.method),['thread/unsubscribe']);
  assert.equal(calls[0].params.threadId,t.id);
  assert.equal(t.attached,false);
  reply({status:'unsubscribed'});
  await release;
  assert.equal(t.draft,'Keep me');
});

test('earlier pages stay in order when turns start in the same second',async()=>{
  const client=new Watch.Client(()=>{});
  client.connected=true;
  const turn=id=>({id,startedAt:5,status:'completed',items:[]});
  const t=client.upsert({id:'x',status:{type:'idle'}});
  const pages=[{data:[turn('d'),turn('c')],nextCursor:'1'},{data:[turn('b'),turn('a')],nextCursor:null}];
  client.rpc=async()=>pages.shift();
  await client.history(t);await client.history(t,{older:true});
  assert.deepEqual(t.turns.map(v=>v.id),['a','b','c','d']);
});

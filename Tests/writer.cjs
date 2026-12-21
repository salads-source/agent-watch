// Exercise a real CLI turn against an intentionally unavailable loopback provider.
// No credentials, external model, or user's normal session directory.
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const assert=require('node:assert/strict');
require('../UI/model.js');
require('../UI/completions.js');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'watch-offline-'));
fs.writeFileSync(path.join(home,'config.toml'),[
  'model_provider = "testonly"','model = "synthetic"','thread_unload_delay_secs = 1',
  '[model_providers.testonly]','name = "Offline test"',
  'base_url = "http://127.0.0.1:1/v1"','wire_api = "responses"',
  'request_max_retries = 0','stream_max_retries = 0'
].join('\n'));
const prompt='$offline-demo Synthetic task to check paginated history';
fs.mkdirSync(path.join(home,'skills/offline-demo'),{recursive:true});
fs.writeFileSync(path.join(home,'skills/offline-demo/SKILL.md'),'---\nname: offline-demo\ndescription: Local fixture\n---\n\nTesting.');
const servers=[];
async function connect(){
  const server=spawn('codex',['app-server','--stdio'],{env:{HOME:home,CODEX_HOME:home,PATH:process.env.PATH},cwd:home,stdio:['pipe','pipe','ignore']});
  const client=new Watch.Client(packet=>server.stdin.write(JSON.stringify(packet.request)+'\n'));
  createInterface({input:server.stdout}).on('line',line=>client.receive(JSON.parse(line)));
  const timeout=setTimeout(()=>server.kill(),10000);
  const stopped=once(server,'close').then(()=>{client.offline('Test finished');clearTimeout(timeout);});
  servers.push(async()=>{server.stdin.end();await stopped;});
  await client.initialize();
  assert.ok(client.connected,client.error);
  return client;
}
const wait=()=>new Promise(r=>setTimeout(r,40));
async function test(){
  const owner=await connect();
  // The daemon can announce a session before the first turn creates a rollout.
  const empty=await owner.rpc('thread/start',{cwd:home});
  const draft={local:true,cwd:home,nextSettings:{mode:'plan'}};
  const skills=await new WatchCompletions.Catalog(owner).skills(draft);
  const item=skills.find(s=>s.label==='$offline-demo');
  assert.ok(item);
  const input=WatchCompletions.inputs(prompt,[{...item,start:0,end:item.label.length}]);
  const source=await owner.send(draft,prompt,null,{input});
  assert.equal(source.mode,'plan');
  console.log('ok • installed CLI accepted a plan-mode turn with structured skill metadata');
  await new Promise(r=>setTimeout(r,260));
  if(source.running)await owner.interrupt(source).catch(e=>{if(!e.message.includes('no active turn'))throw e;});
  for(let i=0;i<50 && source.running;i++)await wait();
  assert.equal(source.running,null);
  const second=await connect();
  const placeholder=second.upsert(empty.thread);
  await second.history(placeholder);
  assert.equal(placeholder.historyUnavailable,true);
  assert.equal(placeholder.historyError,'');
  assert.ok(!placeholder.attached);
  const thread=second.threads.get(source.id);
  assert.ok(thread);
  await second.history(thread);
  assert.equal(Watch.userText(thread.turns[0].items[0]),prompt);
  console.log('Transcript readable; owner idle; trying to send.');
  const followUp = 'Follow-up after an idle turn';
  // Two clients using the same Codex server must be able to resume an idle
  // session without creating another writer or changing the conversation id.
  const shared=await owner.rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
  assert.equal(shared.thread.id,thread.id);
  // A separate process must offer a non-destructive recovery instead of sending.
  await assert.rejects(second.send(thread,followUp),e=>e.code==='writerConflict');
  assert.equal(thread.writerConflict,true);
  assert.equal(thread.attached,false);
  const branch=await second.branch(thread);
  assert.notEqual(branch.id,thread.id);
  assert.equal(branch.forkedFromId,thread.id);
  assert.equal(Watch.userText(branch.turns[0].items[0]),prompt);
  assert.equal(branch.running,undefined);
  assert.equal(branch.attached,true);
  await second.send(branch,followUp);
  await new Promise(r=>setTimeout(r,260));
  const copy=await second.rpc('thread/turns/list',{threadId:branch.id,itemsView:'full'});
  const original=await owner.rpc('thread/turns/list',{threadId:thread.id,itemsView:'full'});
  const inputs=p=>p.data.flatMap(t=>t.items.filter(i=>i.type==='userMessage').map(Watch.userText));
  assert.deepEqual(inputs(copy).sort(),[prompt,followUp].sort());
  assert.deepEqual(inputs(original),[prompt]);
  console.log('ok • shared resume, isolated writer conflict, history-preserving branch and original untouched');
  // Moving away from an idle session should eventually let another client
  // write to that same ID without shutting the owning server down.
  await owner.releaseIdle(source);
  for(let i=0;i<100;i++){
    const loaded=await owner.rpc('thread/loaded/list');
    if(!loaded.data.includes(source.id))break;
    await wait();
  }
  assert.ok(!(await owner.rpc('thread/loaded/list')).data.includes(source.id));
  await second.send(thread,'After original owner exits');
  assert.equal(thread.writerConflict,false);
  assert.equal(thread.id,source.id);
  assert.equal((await owner.rpc('thread/loaded/list')).data.includes(empty.thread.id),true);
  console.log('ok • unavailable placeholder and same-chat retry after idle release with both servers open');
}
test().catch(e=>{console.error(e.message.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g,'<thread>'));process.exitCode=1;})
  .finally(async()=>{await Promise.all(servers.map(close=>close()));fs.rmSync(home,{recursive:true,force:true});});

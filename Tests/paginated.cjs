// Exercise a real CLI turn against an intentionally unavailable loopback provider.
// No credentials, external model, or user's normal session directory.
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const assert=require('node:assert/strict');
require('../UI/model.js');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'watch-offline-'));
fs.writeFileSync(path.join(home,'config.toml'),[
  'model_provider = "testonly"','model = "synthetic"',
  '[model_providers.testonly]','name = "Offline test"',
  'base_url = "http://127.0.0.1:1/v1"','wire_api = "responses"',
  'request_max_retries = 0','stream_max_retries = 0'
].join('\n'));
const prompt='Synthetic task to check paginated history';
async function check(reopen) {
  const server=spawn('codex',['app-server','--stdio'],{env:{HOME:home,CODEX_HOME:home,PATH:process.env.PATH},cwd:home,stdio:['pipe','pipe','ignore']});
  const client=new Watch.Client(packet=>server.stdin.write(JSON.stringify(packet.request)+'\n'));
  createInterface({input:server.stdout}).on('line',line=>client.receive(JSON.parse(line)));
  const timer=setTimeout(()=>server.kill(),12000);
  const stopped=once(server,'close').then(()=>{client.offline('Test finished');clearTimeout(timer);});
  try{
    await client.initialize();
    assert.ok(client.connected,client.error);
    if(!reopen){
      const t=await client.send({local:true,cwd:home},prompt);
      assert.equal(t.historyMode,'paginated');
      await new Promise(resolve=>setTimeout(resolve,300));
      if(t.running) await client.interrupt(t).catch(e=>{if(!e.message.includes('no active turn'))throw e;});
    } else {
      const t=client.threads.get(reopen);
      assert.ok(t);
      await client.history(t);
      assert.equal(Watch.userText(t.turns[0].items[0]),prompt);
      const r=await client.rpc('thread/resume',{threadId:reopen,excludeTurns:true});
      assert.equal(r.thread.id,reopen);
      console.log('ok • paginated history after shutdown, resume and interruption');
    }
    return [...client.threads.keys()][0];
  } finally {server.stdin.end();await stopped;}
}
check().then(check).catch(e=>{console.error(e);process.exitCode=1;})
  .finally(()=>fs.rmSync(home,{recursive:true,force:true}));

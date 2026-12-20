// Protocol round-trip using a temporary, unauthenticated Codex home and synthetic
// rollout. Never sends a user prompt or touches real Codex history.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {createInterface}=require('node:readline');
require('../UI/model.js');
require('../UI/completions.js');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'watch-codex-'));
const id='019942d5-a23d-7533-a1da-b1b57cc11234';
const created='2026-09-10T01:02:03.000Z';
const ts=Date.parse(created)/1000;
const folder=path.join(home,'sessions/2026/09/10');
fs.mkdirSync(folder,{recursive:true});
const workspace=path.join(home,'office');
const skillFolder=path.join(home,'skills/office-test');
fs.mkdirSync(skillFolder,{recursive:true});
fs.mkdirSync(path.join(workspace,'src'),{recursive:true});
fs.writeFileSync(path.join(workspace,'src','a file.js'),'// synthetic test');
fs.writeFileSync(path.join(skillFolder,'SKILL.md'),'---\nname: office-test\ndescription: Local test skill\n---\n\nOnly a test.');
function fixture(threadId,parent) {
 const turn='019942d5-a23e-7533-a1da-b1b57cc11234';
 const source=parent?{subagent:{thread_spawn:{parent_thread_id:parent,agent_nickname:'Pip',agent_path:'/root/pip',depth:1,agent_role:null}}}:'vscode';
 const rows=[
  ['session_meta',{id:threadId,cwd:home,originator:'agent_watch',cli_version:'0.179.0',timestamp:created,source,history_mode:'legacy',model_provider:'openai',parent_thread_id:parent||null}],
  ['event_msg',{type:'task_started',turn_attribution:{turn_id:turn,turn_trigger:null,parent_turn_id:null,initiating_agent_path:null,root_turn_id:turn},turn_id:turn,root_turn_id:turn,started_at:ts,collaboration_mode_kind:'default',model_context_window:180000}],
  ['event_msg',{type:'user_message',message:'Sample office task',images:[],local_images:[],text_elements:[]}],
  ['response_item',{type:'message',role:'user',content:[{type:'input_text',text:'Sample office task'}]}],
  ['event_msg',{type:'agent_message',message:'Ready for review.'}],
  ['response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'Ready for review.'}]}],
  ['event_msg',{type:'task_complete',turn_id:turn,root_turn_id:turn,started_at:ts,completed_at:ts+1,duration_ms:1000,last_agent_message:'Ready for review.'}]
 ];
 rows.splice(2,0,['turn_context',{turn_id:turn,root_turn_id:turn,cwd:home,approval_policy:'on-request',sandbox_policy:{type:'read-only'},model:'test',summary:'auto'}]);
 const data=rows.map(([type,payload])=>JSON.stringify({timestamp:created,type,payload})).join('\n')+'\n';
 fs.writeFileSync(path.join(folder,'rollout-2026-09-10T01-02-03-'+threadId+'.jsonl'),data);
}
fixture(id);
fixture(id.replace('1234','5678'),id);
const server=spawn('codex',['app-server','--stdio'],{env:{HOME:home,CODEX_HOME:home,PATH:process.env.PATH},cwd:home,stdio:['pipe','pipe','ignore']});
const client=new Watch.Client(packet=>server.stdin.write(JSON.stringify(packet.request)+'\n'));
createInterface({input:server.stdout}).on('line',line=>client.receive(JSON.parse(line)));
const timer=setTimeout(()=>{server.kill();process.exitCode=1;},15000);
server.on('exit',()=>{clearTimeout(timer);client.offline('Test finished');fs.rmSync(home,{recursive:true,force:true})});
(async()=>{
  try {
    await client.initialize();
    assert.equal(client.connected,true,client.error);
    console.log('app-server initialized. History size',client.threads.size,client.listError);
    if(!client.threads.has(id)) {
      const resp=await client.rpc('thread/read',{threadId:id});
      client.upsert(resp.thread);
    }
    const t=client.threads.get(id);
    await client.history(t);
    console.log('history',t.historyMode, t.turns.map(t=>[t.status,t.items.map(i=>i.type)]),t.historyError);
    assert.ok(t.turns.length);
    assert.equal(t.turns.at(-1).status,'completed');
    assert.equal(t.turns.at(-1).items.at(-1).text,'Ready for review.');
    const res=await client.rpc('thread/resume',{threadId:id,excludeTurns:true});
    assert.equal(res.thread.id,id);
    assert.equal(client.children(id).length,1);
    console.log('Resumed existing thread. Child count',client.children(id).length);
    const fresh=await client.rpc('thread/start',{cwd:home});
    assert.ok(fresh.thread.id);
    console.log('New thread started without sending a prompt.');
    const catalog=new WatchCompletions.Catalog(client);
    const local={local:true,id:'draft',cwd:workspace};
    const entries=await catalog.files(local,'');
    assert.ok(entries.find(e=>e.name==='src/'&&e.directory));
    const found=await catalog.files(local,'file.js');
    assert.equal(found[0].label,'@"src/a file.js"');
    const skills=await catalog.skills(local);
    assert.ok(skills.find(s=>s.item.name==='office-test'&&s.item.path.endsWith('/office-test/SKILL.md')));
    assert.ok(Array.isArray(await catalog.apps(local)));
    assert.ok(Array.isArray(await catalog.plugins(local)));
    const models=await catalog.models();assert.ok(models.length);
    assert.ok(models[0].model);
    const threadId=fresh.thread.id;
    await client.rpc('thread/name/set',{threadId,name:'New session name'});
    const goal=await client.rpc('thread/goal/get',{threadId});
    assert.equal(goal.goal,null);
    const mcp=await client.rpc('mcpServerStatus/list',{threadId,limit:50});
    assert.ok(Array.isArray(mcp.data));
    console.log('ok • real file, skill, plugin, app, model and MCP lookups, goal inspection and session naming');
  } catch(e) { console.error(e.message);process.exitCode=1; }
  finally {server.stdin.end()}
})();

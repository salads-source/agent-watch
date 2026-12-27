// Drive the installed Claude Code through the app's own native host and UI
// bridge. The API is a local script and the home folder is temporary.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {createInterface}=require('node:readline');
const {randomUUID}=require('node:crypto');
const {start,latest}=require('./claude-api.cjs');
require('../UI/model.js');require('../UI/completions.js');require('../UI/claude.js');

const cli=[process.env.AGENT_WATCH_CLAUDE,path.join(os.homedir(),'.local/bin/claude'),
  ...(process.env.PATH||'').split(':').map(p=>p+'/claude')].find(p=>p&&fs.existsSync(p));
if(!cli){console.log('skipped • Claude Code is not installed');process.exit(0);}

const text=value=>({content:[{type:'text',text:value}]});
const tool=(id,name,input)=>({content:[{type:'text',text:'Working on it.'},{type:'tool_use',id:'toolu_'+id,name,input}]});
const seen=[];
function script(body) {
  const parts=latest(body),all=JSON.stringify(parts);
  const said=parts.filter(p=>p.type==='text').map(p=>p.text).join('\n').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,'').trim();
  seen.push(all);
  if(!body.tools?.length)return text('Helper reply');
  const result=parts.find(p=>p.type==='tool_result')?.tool_use_id?.slice(6);
  if(result==='planfile')return tool('plan','ExitPlanMode',{});
  if(result)return result==='slow'?{content:[{type:'text',text:'Finished waiting.'}]}:text('Done with '+result+'.');
  if(/<task-notification/.test(all))return text('The background agent reported back.');
  const asked=/CASE (\w+)/.exec(said)?.[1];
  switch(asked){
    case 'bash':return tool('bash','Bash',{command:'printf made > made.txt; echo visible; exit 3',description:'Make a file'});
    case 'refuse':return tool('refuse','Bash',{command:'touch refused.txt',description:'Never run'});
    case 'write':return tool('write','Write',{file_path:folder+'/notes.txt',content:'one\ntwo\n'});
    case 'edit':return tool('edit','Edit',{file_path:folder+'/notes.txt',old_string:'two',new_string:'three'});
    case 'ask':return tool('ask','AskUserQuestion',{questions:[
      {question:'Which color?',header:'Color',multiSelect:false,options:[{label:'Red',description:'Warm'},{label:'Blue',description:'Cool'}]},
      {question:'Which sizes?',header:'Size',multiSelect:true,options:[{label:'Small',description:'S'},{label:'Large',description:'L'}]}]});
    // Claude writes the plan to a file that the CLI names, then asks to leave.
    case 'plan':return tool('planfile','Write',{file_path:/[^\s"\\]*\/plans\/[\w-]+\.md/.exec(JSON.stringify(body))[0],content:'# Steps\n1. Go'});
    case 'agent':return tool('agent','Agent',{description:'Look around',prompt:'CASE child',subagent_type:'general-purpose',run_in_background:false});
    case 'background':return tool('background','Agent',{description:'Quiet work',prompt:'CASE child',subagent_type:'general-purpose',run_in_background:true});
    case 'child':return {content:[{type:'text',text:'Child answer.'}],delay:120};
    case 'long':return {content:[{type:'text',text:'word '.repeat(400)}],delay:60};
    case 'slow':return tool('slow','Bash',{command:'sleep 1',description:'Wait'});
    default:return text('Reply to: '+said.slice(0,60));
  }
}

const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agent-watch-claude-')));
const home=path.join(root,'home'),folder=path.join(home,'project');
fs.mkdirSync(path.join(folder,'.claude/skills/demo-skill'),{recursive:true});
fs.mkdirSync(path.join(folder,'src'));
fs.writeFileSync(path.join(folder,'src/a file.txt'),'MENTIONED CONTENT\n');
fs.writeFileSync(path.join(folder,'.claude/skills/demo-skill/SKILL.md'),'---\nname: demo-skill\ndescription: Demo skill\n---\nSKILL BODY\n');
fs.writeFileSync(path.join(folder,'.claude/settings.json'),JSON.stringify({hooks:{SessionStart:[{hooks:[
  {type:'command',command:'touch "'+home+'/hook-ran"'}]}]}}));

const wait=async(name,test,ms=8000)=>{
  const end=Date.now()+ms;
  for(;;){
    const value=test();
    if(value)return value;
    if(Date.now()>end)throw Error('Timed out: '+name);
    await new Promise(done=>setTimeout(done,15));
  }
};
const ok=text=>console.log('ok • '+text);

async function main() {
  const binary=path.resolve(__dirname,'../.build/claude-peer');
  const sources=['Native/Services.swift','Native/ControlChannel.swift','Native/Claude.swift','Tests/ClaudePeer.swift'];
  const at=file=>fs.statSync(path.resolve(__dirname,'..',file)).mtimeMs;
  if(!fs.existsSync(binary)||sources.some(f=>at(f)>fs.statSync(binary).mtimeMs)){
    fs.mkdirSync(path.dirname(binary)+'/ModuleCache',{recursive:true});
    execFileSync('clang',['-c','Native/Terminal.c','-o','.build/claude-terminal.o'],{cwd:path.resolve(__dirname,'..'),stdio:'inherit'});
    execFileSync('swiftc',['-swift-version','5','-module-cache-path','.build/ModuleCache','-import-objc-header','Native/Terminal.h',
      ...sources,'.build/claude-terminal.o','-o','.build/claude-peer'],{cwd:path.resolve(__dirname,'..'),stdio:'inherit'});
  }
  const api=await start(script);
  // Foundation finds the home folder through CFFIXED_USER_HOME, not HOME.
  const env={HOME:home,CFFIXED_USER_HOME:home,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,USER:process.env.USER,SHELL:'/bin/zsh',
    AGENT_WATCH_CLAUDE:cli,CLAUDE_CONFIG_DIR:path.join(home,'.claude'),ANTHROPIC_BASE_URL:'http://127.0.0.1:'+api.port,
    ANTHROPIC_API_KEY:'test-key',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'};
  const peer=spawn(binary,[],{env,cwd:home,stdio:['pipe','pipe','inherit']});
  let finished=false;
  const stopped=new Promise(done=>peer.on('exit',code=>{
    if(!finished){console.error('The native host stopped early ('+code+')');process.exit(1);}
    done();
  }));
  const packets=[],post=packet=>peer.stdin.write(JSON.stringify(packet)+'\n');
  const bridge=new WatchClaude.Bridge(post,()=>({text:'diff'}));
  const client=bridge.connect(new Watch.Client(packet=>packet.type==='rpc'&&bridge.handle(packet.request),()=>{},'claude'));
  createInterface({input:peer.stdout}).on('line',line=>{
    const packet=JSON.parse(line);packets.push(packet);
    if(process.env.TRACE)console.error(line.slice(0,600));
    if(packet.type==='claude')bridge.receive(packet);
  });
  const request=()=>[...client.requests.values()][0];
  const newest=t=>t.turns.at(-1);
  const items=(turn,type)=>turn.items.filter(i=>i.type===type);
  // Compare what the live stream produced with what the saved file says.
  const shape=t=>t.turns.map(turn=>({id:turn.id,status:turn.status,items:turn.items.map(i=>({id:i.id,type:i.type,status:i.status,
    text:i.text??(i.type==='userMessage'?Watch.userText(i):undefined),output:i.aggregatedOutput,code:i.exitCode,changes:i.changes,title:i.title}))}));
  try {
    await client.initialize();
    await wait('account',()=>client.plan&&!client.readingUsage);
    assert.ok(client.connected);
    assert.equal(client.needsLogin,false);
    const models=(await client.rpc('model/list')).data;
    assert.ok(models.some(m=>m.isDefault&&m.resolved)&&models.some(m=>m.supportedReasoningEfforts.length));
    const catalog=new WatchCompletions.Catalog(client),draft={id:'draft',local:true,provider:'claude',cwd:folder,turns:[]};
    assert.deepEqual((await catalog.files(draft,'')).map(f=>f.label),['@.claude/','@src/']);
    assert.ok((await catalog.files(draft,'a file')).some(f=>f.label==='@"src/a file.txt"'));
    assert.ok(!fs.existsSync(home+'/hook-ran'),'Browsing a folder must not run its hooks');
    ok('sign-in state, models and files, without running project hooks');

    let t=draft;
    const created=(old,next)=>{t=next;};
    await assert.rejects(client.send(draft,'CASE hello',created),/not started in this folder/);
    assert.equal(packets.filter(p=>p.type==='confirm').length,1);
    assert.ok(!fs.existsSync(home+'/hook-ran')&&client.threads.size===0);
    post({type:'trust',value:true});
    await client.send(draft,'CASE hello',created);
    const done=()=>wait('turn end',()=>!t.running&&!t.sending&&newest(t));
    const send=async(value,options)=>{await client.send(t,value,created,options);};
    await done();
    assert.equal(newest(t).status,'completed');
    assert.match(items(newest(t),'agentMessage')[0].text,/Reply to: CASE hello/);
    assert.equal(items(newest(t),'userMessage').length,1);
    assert.ok(Watch.contextPercent(t.usage)>=0&&t.model);
    ok('a refused folder keeps the draft, a trusted one starts and streams');

    await send('CASE bash');
    let ask=await wait('command approval',request);
    assert.equal(ask.method,'item/commandExecution/requestApproval');
    assert.equal(client.state(t),'waiting');
    client.reply(ask.id,{decision:'accept'});await done();
    assert.equal(fs.readFileSync(folder+'/made.txt','utf8'),'made');
    const command=items(newest(t),'commandExecution')[0];
    assert.equal(command.exitCode,3);assert.match(command.aggregatedOutput,/visible/);
    await send('CASE refuse');
    ask=await wait('second approval',request);
    client.reply(ask.id,{decision:'decline'});await done();
    assert.ok(!fs.existsSync(folder+'/refused.txt'));
    assert.equal(items(newest(t),'commandExecution')[0].status,'declined');
    await send('CASE write');
    ask=await wait('write approval',request);
    assert.equal(ask.method,'item/fileChange/requestApproval');
    assert.match(ask.params.changes[0].diff,/\+one/);
    client.reply(ask.id,{decision:'accept'});await done();
    await send('CASE edit');
    ask=await wait('edit approval',request);
    client.reply(ask.id,{decision:'accept'});await done();
    assert.equal(fs.readFileSync(folder+'/notes.txt','utf8'),'one\nthree\n');
    assert.match(items(newest(t),'fileChange')[0].changes[0].diff,/@@[\s\S]*-two[\s\S]*\+three/);
    ok('command and file approvals, refusals, exit codes and diffs');

    await send('CASE ask');
    ask=await wait('question',request);
    assert.equal(ask.method,'item/tool/requestUserInput');
    assert.deepEqual(ask.params.questions.map(q=>q.multiple),[false,true]);
    client.reply(ask.id,{answers:{0:{answers:['Blue']},1:{answers:['Small','Large']}}});await done();
    assert.ok(seen.some(s=>s.includes('Blue')&&/Small, ?Large/.test(s)));
    await send('CASE plan',{mode:'plan'});
    ask=await wait('plan approval',request);
    assert.equal(ask.method,'item/tool/requestApproval');
    assert.equal(t.mode,'plan');
    assert.match(items(newest(t),'plan')[0].text,/# Steps/);
    client.reply(ask.id,{decision:'accept'});await done();
    assert.equal(t.mode,'default');
    ok('questions with several answers, and plan approval');

    await send('CASE agent');await done();
    let [child]=client.children(t.id);
    assert.equal(child.agentNickname,'Look around');
    assert.equal(client.state(child),'done');
    assert.match(items(newest(child),'agentMessage')[0].text,/Child answer/);
    await send('CASE background');
    await wait('background agent',()=>client.children(t.id).length===2);
    await wait('autonomous report',()=>items(newest(t),'agentMessage').some(i=>/reported back/.test(i.text))&&!t.running);
    child=client.children(t.id).find(c=>c.agentNickname==='Quiet work');
    assert.equal(client.state(child),'done');
    ok('foreground and background subagents, and the report that follows');

    await send('CASE slow');
    await wait('running command',()=>items(newest(t),'commandExecution').length);
    const running=t.running;
    await client.send(t,'Also mention this');await done();
    assert.equal(newest(t).id,running,'A follow-up joins the running turn');
    assert.ok(newest(t).items.some(i=>i.type==='userMessage'&&Watch.userText(i)==='Also mention this'));
    await send('CASE long');
    await wait('streaming',()=>items(newest(t),'agentMessage')[0]?.text.length>20);
    await client.interrupt(t);await done();
    assert.equal(newest(t).status,'interrupted');
    ok('follow-ups and stop');

    const skill=(await catalog.skills(t)).find(s=>s.label==='$demo-skill');
    const mention='$demo-skill read @"src/a file.txt"';
    await send(mention,{input:WatchCompletions.inputs(mention,[{start:0,end:11,label:'$demo-skill',kind:'skill',item:skill.item}])});await done();
    assert.ok(seen.some(s=>s.includes('SKILL BODY')));
    await send('See @"src/a file.txt"');await done();
    assert.ok(seen.some(s=>s.includes('MENTIONED CONTENT')));
    t.nextSettings={effort:'low'};
    await send('CASE effort');await done();
    assert.equal(newest(t).status,'completed');
    await client.rpc('thread/name/set',{threadId:t.id,name:'Renamed chat'});
    await wait('rename',()=>t.name==='Renamed chat');
    ok('skills, file mentions, effort and renaming');

    const live=shape(t);
    await client.releaseIdle(t);
    await wait('process exit',()=>t.status.type==='notLoaded');
    const fresh=new Watch.Client(packet=>packet.type==='rpc'&&again.handle(packet.request),()=>{},'claude');
    const again=new WatchClaude.Bridge(post,()=>{});again.seq=1e6;again.connect(fresh);
    createInterface({input:peer.stdout}).on('line',line=>{const p=JSON.parse(line);if(p.type==='claude')again.receive(p);});
    fresh.connected=true;await fresh.list();
    const saved=fresh.threads.get(t.id);
    assert.equal(saved.name,'Renamed chat');assert.equal(saved.cwd,folder);
    await fresh.history(saved);
    while(saved.older)await fresh.history(saved,{older:true});
    assert.deepEqual(shape(saved),live);
    assert.deepEqual(fresh.children(t.id).map(c=>c.agentNickname).sort(),['Look around','Quiet work']);
    for(const kid of fresh.children(t.id)){
      await fresh.history(kid);
      assert.equal(kid.agentState,'done');
      assert.match(items(newest(kid),'agentMessage')[0].text,/Child answer/);
    }
    ok('saved history matches the live transcript, including subagents');

    await send('CASE again');await done();
    assert.equal(t.turns.length,live.length+1);
    const copy=await client.branch(t);
    assert.ok(copy.turns.length>=7&&copy.older);
    await client.send(copy,'CASE branch');
    await wait('branch turn',()=>!copy.running&&!copy.sending);
    assert.notEqual(copy.id,t.id);
    assert.equal(newest(copy).status,'completed');
    await client.releaseIdle(copy);
    await wait('branch exit',()=>copy.status.type==='notLoaded');
    await client.history(copy);
    while(copy.older)await client.history(copy,{older:true});
    assert.equal(copy.turns.length,t.turns.length+1,'A branch keeps its history without repeating turns');
    assert.ok(newest(copy).items.some(i=>/CASE branch/.test(Watch.userText(i)||'')));
    ok('reopening and branching');

    await client.releaseIdle(t);
    await wait('released',()=>t.status.type==='notLoaded');
    const other=spawn(cli,['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--resume',t.id],
      {env,cwd:folder,stdio:['pipe','ignore','ignore']});
    try {
      const registry=home+'/.claude/sessions/'+other.pid+'.json';
      await wait('second process',()=>fs.existsSync(registry)&&fs.readFileSync(registry,'utf8').includes(t.id));
      const count=seen.length;
      await assert.rejects(client.send(t,'CASE conflict'),{code:'writerConflict'});
      assert.ok(t.writerConflict&&seen.length===count);
    } finally {other.stdin.end();await new Promise(done=>other.on('exit',done));}
    await send('CASE retry');await done();
    assert.equal(newest(t).status,'completed');assert.equal(t.writerConflict,false);
    const gone=client.upsert({id:randomUUID(),cwd:folder,status:{type:'idle'}});
    await client.history(gone);assert.ok(gone.historyUnavailable);
    await assert.rejects(client.send(gone,'CASE gone'),/could not reopen/);
    ok('a chat open elsewhere is never written to, and missing chats are reported');

    await send('/compact',{operation:'compact'});await done();
    assert.ok(t.turns.some(turn=>items(turn,'contextCompaction').length));
    ok('compaction');
  } finally {
    finished=true;
    peer.stdin.end();
    await Promise.race([stopped,new Promise(done=>setTimeout(done,3000))]);
    peer.kill();api.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
// No single step should be able to hang the suite.
setTimeout(()=>{console.error('Timed out after 75 seconds');process.exit(1);},75000).unref();
main().then(()=>process.exit(0),error=>{console.error(error.stack);process.exit(1);});

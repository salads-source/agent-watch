const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../UI/model.js');
require('../UI/completions.js');
require('../UI/commands.js');
const {commands,tokenAt,parse,rank,edited,insert,inputs,Catalog}=WatchCompletions;
const token=(s)=>tokenAt(s,s.length);
const skill={label:'$design',kind:'skill',item:{type:'skill',name:'design',path:'/demo/skills/design/SKILL.md'}};

test('completion is cursor-aware and respects ordinary text',()=>{
  for(const s of ['hello/person','/Users/me','name@site','$$','cost $42','sums $2.5','\u0060$foo','@../secret','@/etc','\\$literal','run /status']) {
    assert.equal(token(s),null,s);
  }
  assert.equal(tokenAt('/st',1,3),null);
  assert.equal(token('/').sigil,'/');
  assert.equal(token('(@foo').query,'foo');
  assert.equal(token('run $demo:skill').query,'demo:skill');
  assert.equal(token('转到\n@目录/文件.md').query,'目录/文件.md');
  assert.equal(parse('/Users/me'),null);
  assert.equal(parse('//help'),null);
  assert.equal(parse('/nope').known,false);
  assert.deepEqual(parse('/plan   try it\nnow'),{name:'plan',args:'try it\nnow',known:true});
  assert.equal(rank(commands,'sta')[0].name,'status');
  const s='Try $dezz here',p=insert(s,[],tokenAt(s,7),skill);
  assert.equal(p.text,'Try $design here');assert.equal(p.caret,12);
});

test('references survive edits elsewhere, use UTF-8 offsets, and vanish on token edits',()=>{
  const text='🐦 $des';
  const p=insert(text,[],token(text),skill);
  assert.equal(p.text,'🐦 $design ');
  const q='你好 '+p.text+'here';
  const shifted=edited(p.text,'你好 '+p.text,p.refs);
  const refs=edited('你好 '+p.text,q,shifted);
  const result=inputs(q,refs);
  assert.equal(result.length,2);
  assert.deepEqual(result[1],skill.item);
  const {start,end}=result[0].text_elements[0].byteRange;
  assert.equal(Buffer.from(q).subarray(start,end).toString(),'$design');
  const change=q.replace('design','design-other');
  assert.equal(edited(q,change,refs).length,0);
  assert.equal(inputs(change,refs).length,1);
  assert.equal(Watch.userText({content:result}),q);
  const prefix='/plan ';
  assert.deepEqual(edited(prefix+p.text,p.text,p.refs.map(r=>({...r,start:r.start+prefix.length,end:r.end+prefix.length}))),p.refs);
  const two=insert(p.text+'$',p.refs,token(p.text+'$'),skill);
  assert.equal(inputs(two.text,two.refs).length,2);
  assert.equal(inputs(two.text,two.refs)[0].text_elements.length,2);
});

test('catalog scopes skills, excludes disabled entries, filters traversal and quotes filenames',async()=>{
  const calls=[];
  const catalog=new Catalog({async rpc(method,params){
    calls.push([method,params]);
    switch(method) {
      case 'fs/readDirectory':return {entries:[{fileName:'.git',isDirectory:true},{fileName:'My image.png',isFile:true},{fileName:'src',isDirectory:true}]};
      case 'fuzzyFileSearch':return {files:[{path:'../private'},{path:'/outside'},{path:'foo/../escape'},{path:'src/hello world.md',match_type:'file'}]};
      case 'skills/list':return {data:[{skills:[{...skill.item,enabled:true},{...skill.item,enabled:false}]}]};
      case 'app/installed':return {apps:[{id:'ok',enabled:true,callable:true},{id:'off',enabled:false,callable:true},{id:'blocked',enabled:true,callable:false}]};
      case 'app/read':return {apps:[{id:'ok',name:'Demo App'}]};
      case 'plugin/installed':return {marketplaces:[{plugins:[{name:'local',id:'local@test',installed:true,enabled:true},{name:'off',installed:true,enabled:false}]}]};
    }
  }});
  const t={id:'test',cwd:'/demo',attached:true};
  const root=await catalog.files(t,'');
  assert.deepEqual(root.map(e=>e.label),['@src/','@"My image.png"']);
  assert.deepEqual(root[1].item,{type:'localImage',path:'/demo/My image.png'});
  const fuzzy=await catalog.files(t,'hlw');
  assert.deepEqual(fuzzy.map(e=>e.label),['@"src/hello world.md"']);
  assert.deepEqual(calls[1][1].roots,['/demo']);
  assert.equal((await catalog.skills(t)).length,1);
  await catalog.skills(t);await catalog.skills({...t,cwd:'/other'});
  assert.deepEqual(calls.filter(c=>c[0]==='skills/list').map(c=>c[1].cwds),[['/demo'],['/other']]);
  const apps=await catalog.apps(t);
  assert.equal(apps.length,1);assert.equal(apps[0].label,'$demo-app');
  assert.deepEqual(apps[0].item,{type:'mention',name:'Demo App',path:'app://ok'});
  const plugins=await catalog.plugins(t);
  assert.equal(plugins.length,1);assert.equal(plugins[0].item.path,'plugin://local@test');
});

test('plan mode and settings are scoped to the next start, references reach starts and steering',async()=>{
  const requests=[];
  const client=new Watch.Client(p=>requests.push(p.request));
  client.connected=true;
  const t=client.upsert({id:'t',status:{type:'idle'}});
  t.attached=true;t.nextSettings={mode:'plan',model:'chosen',effort:'high'};
  const p=insert('$',[],token('$'),skill),input=inputs(p.text,p.refs);
  const task=client.send(t,p.text,null,{input});
  const first=requests[0];assert.equal(first.method,'turn/start');
  assert.deepEqual(first.params.input[1],skill.item);
  assert.deepEqual(first.params.collaborationMode,{mode:'plan',settings:{model:'chosen',reasoning_effort:'high',developer_instructions:null}});
  client.receive({id:first.id,result:{turn:{id:'turn',status:'inProgress',items:[]}}});await task;
  assert.equal(t.mode,'plan');assert.equal(t.nextSettings,undefined);
  const follow=client.send(t,p.text,null,{input});
  assert.equal(requests[1].method,'turn/steer');
  assert.deepEqual(requests[1].params.input,input);
  client.receive({id:requests[1].id,result:{}});await follow;
  await assert.rejects(client.send(t,'',null,{operation:'review'}),/finish/);
  assert.equal(requests.length,2);
});

test('review, compact, goal and shell use explicit protocol methods, never a model prompt',async()=>{
  const requests=[];
  const client=new Watch.Client(p=>{
    const {id,method}=p.request;
    requests.push(p.request);
    queueMicrotask(()=>client.receive({id,result:method==='review/start'?{turn:{id:'review-turn',status:'inProgress',items:[]}}:{}}));
  });
  client.connected=true;
  const t=client.upsert({id:'t',status:{type:'idle'}});t.attached=true;
  for(const operation of ['compact','goal','clearGoal','shell','review']){
    await client.send(t,operation==='shell'?'echo hello':'',null,{operation,goal:{objective:'Write tests'},target:{type:'uncommittedChanges'}});
  }
  assert.deepEqual(requests.map(r=>r.method),['thread/compact/start','thread/goal/set','thread/goal/clear','thread/shellCommand','review/start']);
  assert.equal(requests[1].params.origin,'user');assert.equal(requests[3].params.command,'echo hello');
  assert.equal(t.running,'review-turn');
});

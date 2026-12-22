const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../UI/model.js');
require('../UI/agents.js');

test('overlapping runs share one time origin and finished durations stay fixed',()=>{
  const rows=[{start:100,end:180},{start:120,end:140},{start:150,live:true}];
  const first=AgentPanel.scale(rows,180);
  assert.equal(first.total,80);
  assert.deepEqual(first.spans.map(s=>[s.offset,s.width]),[[0,1],[.25,.25],[.625,.375]]);
  const next=AgentPanel.scale(rows,200);
  assert.deepEqual(next.spans.map(s=>s.seconds),[80,20,50]);
  assert.equal(AgentPanel.duration(3723),'1:02:03');
});

test('missing or inconsistent timestamps never create activity',()=>{
  const rows=[{start:Infinity,end:60},{start:20},{start:100,live:true},{start:0,end:30},{start:13,end:12}];
  assert.deepEqual(AgentPanel.scale(rows,80),{spans:rows.map(()=>null),total:0});
  const instant=AgentPanel.scale([{start:7,end:7}],8);
  assert.equal(instant.total,0);
  assert.equal(instant.spans[0].seconds,0);
});

test('new status cannot extend a previous turn or use the age of the thread',()=>{
  const thread={createdAt:4,turns:[]};
  const span=state=>AgentPanel.scale([AgentPanel.run(thread,state)],80).spans[0];
  assert.equal(span('working'),null);
  thread.turns.push({startedAt:8,completedAt:12});
  assert.equal(span('done').seconds,4);
  assert.equal(span('working'),null);
  thread.agentStart=70;
  assert.equal(span('waiting').seconds,10);
  thread.agentEnd=78;
  assert.equal(span('stopped').seconds,8);
});

test('the inspector uses only the last turn, unique paths and visible messages',()=>{
  const turns=[{items:[{type:'agentMessage',text:'old'}]}, {items:[
    {type:'fileChange',changes:[{path:'app.js'},{path:'app.js'},{path:'tests/app.js'}]},
    {type:'agentMessage',text:'new'},
    {type:'agentMessage',text:'hidden',moderation:{display:{mode:'hide'}}}
  ]}];
  const result=Watch.activity({turns});
  assert.deepEqual(result.files,['app.js','tests/app.js']);
  assert.equal(result.msg,'new');
  assert.equal(result.tools.length,1);
});

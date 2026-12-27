'use strict';
// Only explicitly implemented commands can execute. No slash text is relayed
// to a shell, and commands such as /status never create or resume a thread.
(() => {
  const {title,contextPercent,windows,countdown,agentName}=Watch;
  const {commandsFor}=WatchCompletions;
  const option=(label,detail,value)=>({label,detail,kind:'option',value});
  function modelLabel(t) {
    const next=t.nextSettings||{};
    const tier='serviceTier' in next?next.serviceTier:t.serviceTier;
    return [next.model||t.model||agentName(t)+' default',next.effort||t.reasoningEffort,tier==='priority'?'Fast':''].filter(Boolean).join(' · ');
  }
  function usageRows(client) {
    const limits=client.limits;
    const entries={...limits?.rateLimitsByLimitId};
    if(limits?.rateLimits)entries[limits.rateLimits.limitId||client.provider] ||= limits.rateLimits;
    const rows=[];
    for(const [id,bucket] of Object.entries(entries))for(const meter of windows(bucket)) {
      const label=(Object.keys(entries).length>1?(bucket.limitName||id)+' · ':'')+meter.label;
      const at=meter.reset?' · '+new Date(meter.reset*1000).toLocaleString():'';
      rows.push([label,meter.left+'% left · '+countdown(meter.reset)+at]);
    }
    if(!rows.length)rows.push(['Usage','No rate limits reported by '+client.name+'.']);
    if(client.limitError||!client.connected)rows.push(['Refresh',client.usageAt?'Cached · '+new Date(client.usageAt*1000).toLocaleString():'Unavailable']);
    return rows;
  }
  function statusRows(t,client) {
    const percent=contextPercent(t.usage),next=t.nextSettings||{};
    const context=percent===null?'No token counts yet':
      (100-percent)+'% left · '+t.usage.last.totalTokens.toLocaleString()+' / '+t.usage.modelContextWindow.toLocaleString()+' used';
    const kids=client.children(t.id),active=kids.filter(k=>['working','waiting'].includes(client.state(k))).length;
    const rows=[
      ['Session',title(t)],['Agent',client.name],
      ['State',client.state(t)+(client.connected?client.provider==='claude'?'':client.shared?' · Shared':' · Standalone':' · Offline')],
      [t.nextSettings?'Next turn':'Model',modelLabel(t)],['Mode',next.mode||t.mode||'default'],
      ['Project',t.cwd||'None selected'],['Subagents',active+' active · '+kids.length+' total'],['Context',context]
    ];
    if(t.sandbox)rows.push(['Sandbox',t.sandbox]);
    if(t.approval)rows.push(['Approvals',t.approval]);
    if(client.plan)rows.push(['Account',client.plan]);
    if(!t.local)rows.push(['Thread',t.id]);
    return [...rows,...usageRows(client)];
  }
  function lastReply(t) {
    for(const turn of [...t.turns].reverse()){
      const answer=[...turn.items].reverse().find(i=>['agentMessage','plan','exitedReviewMode'].includes(i.type)&&(i.text||i.review));
      if(answer)return answer.text||answer.review;
    }
  }
  function modelPicker(ui,t,models,args,stage) {
    const [name,effort,extra]=args.split(/\s+/);
    if(extra)throw Error('Use /model followed by a model and optionally a reasoning effort.');
    if(!models.length)throw Error('No models are available to this account.');
    const choose=(m,requested)=>{
      const model=m.model||m.id;
      const options=m.supportedReasoningEfforts||[];
      const apply=effort=>stage({model,effort},'Next turn',model+' · '+(effort||'default reasoning'));
      if(requested){
        if(!options.some(o=>o.reasoningEffort===requested))throw Error('Choose an available effort for '+model+'.');
        return apply(requested);
      }
      if(!options.length)return apply(m.defaultReasoningEffort);
      const rows=options.map(o=>option(o.reasoningEffort,(o.reasoningEffort===m.defaultReasoningEffort?'Default · ':'')+o.description,o.reasoningEffort));
      ui.choices('Reasoning · '+model,rows,entry=>apply(entry.value));
      const preferred=t.nextSettings?.effort||t.reasoningEffort||m.defaultReasoningEffort;
      ui.highlight(Math.max(0,rows.findIndex(row=>row.value===preferred)));
    };
    if(name){
      const model=models.find(m=>m.model===name||m.id===name);
      if(!model)throw Error('Model unavailable. Use /model to see this account’s models.');
      choose(model,effort);
      return;
    }
    const active=t.nextSettings?.model||t.model;
    const rows=models.map(m=>option(m.displayName||m.model||m.id,(active&&[m.model,m.resolved].includes(active)?'Current · ':'')+m.description,m));
    ui.choices('Choose model',rows,entry=>choose(entry.value));
    ui.highlight(Math.max(0,models.findIndex(m=>active?[m.model,m.resolved].includes(active):m.isDefault)));
  }
  async function run(host,name,args='',keep=false) {
    const {ui,client,session,render,post,command,deliver}=host;
    const t=session(),field=ui.draft;
    if(!t)return;
    const original=t.draft||'',refs=t.refs||[];
    ui.close();
    let ticket=ui.revision;
    const here=()=>session()===t&&ticket===ui.revision;
    const clear=()=>{
      if(!keep&&session()===t&&t.draft===original){ui.set('');ticket=ui.revision;}
    };
    const show=(title,body)=>{
      if(!here())return;
      clear();ui.info(title,body);
    };
    const load=heading=>{
      if(!client.connected)throw Error('Reconnect to '+client.name+' and try again.');
      ticket=ui.pending(heading);
    };
    const prepare=prefix=>{
      if(keep&&original)throw Error('Keep your draft or start this command in an empty prompt.');
      ui.set(prefix);field.focus();
    };
    const stage=(changes,heading,text)=>{
      t.nextSettings={...t.nextSettings,...changes};
      if(t===session()){render();ui.info(heading,text);}
    };
    const send=(text,options={})=>{
      if(keep&&original)throw Error('Send or save the draft before running this command.');
      // Inline /plan arguments lose both the command prefix and trailing
      // whitespace. Rebase the selected spans against that exact substring.
      const offset=text?original.indexOf(text,name.length+1):-1;
      const rebased=offset<0?[]:refs.filter(r=>r.start>=offset&&r.end<=offset+text.length)
        .map(r=>({...r,start:r.start-offset,end:r.end-offset}));
      return deliver(text,{...options,refs:rebased});
    };
    const idle=()=>{
      if(t.sending||t.running||t.status?.type==='active'||t.remote)throw Error('Wait for this turn to finish first.');
    };
    try {
      if(client.provider==='claude'&&!commandsFor('claude').some(c=>c.name===name)) {
        load('Checking Claude commands');
        const match=(await ui.catalog.commands(t)).find(c=>c.name.toLowerCase()===name);
        if(!here())return;
        if(!match)throw Error('Claude has no command with this name. Type /help for commands, or // to send a literal slash.');
        idle();
        return await send('/'+match.name+(args?' '+args:''));
      }
      if(args&&!['agent','model','fast','plan','skills','apps','plugins','mention','new','clear','resume','agents','rename','review','goal','mcp','find'].includes(name)){
        throw Error('This command takes no arguments. Your draft is unchanged.');
      }
      switch(name) {
        case 'status': case 'usage': {
          const draw=()=>name==='status'?statusRows(t,client):usageRows(client);
          show(name==='status'?'Session status':'Usage remaining',draw());
          const revision=ui.revision;
          if(client.connected){
            await client.refreshUsage();
            if(t===session()&&revision===ui.revision)ui.info(name==='status'?'Session status':'Usage remaining',draw());
          }
          return;
        }
        case 'help':
          show('Prompt shortcuts',[
            ['↑ ↓ · Tab · ↵','Navigate, complete, select'],['Esc · ⇧↵','Dismiss · new line'],
            ['@','Search project files and folders'],['$','Skills, apps and plugins'],
            ['!command','Review a local shell command before running it'],
            ['//text','Send a literal slash at the start of a message'],
            ...commandsFor(client.provider).map(c=>[c.label,c.detail])]);return;
        case 'pwd':show('Working directory',t.cwd||'Choose a folder with ⌘O.');return;
        case 'skills': case 'apps': case 'plugins': case 'mention': {
          if(/\s/.test(args))throw Error('Enter a single search word, or select from the picker.');
          clear();ui.trigger(name==='mention'?'@':'$',name==='mention'?null:name,args);return;
        }
        case 'agent': {
          if(!t.local||t.sending)throw Error('This chat belongs to '+client.name+'. Start a new one with /new to choose another agent.');
          if(!host.hasClaude())throw Error('Claude Code was not found. Install it, then reopen Agent Watch.');
          const agents=[option('Codex','Start this chat with Codex','codex'),option('Claude','Start this chat with Claude Code','claude')];
          const pick=row=>{host.setAgent(t,row.value);ui.info('Agent',row.label+' will answer in this chat.');};
          if(args){
            const row=agents.find(a=>a.value===args.toLowerCase());
            if(!row)throw Error('Use /agent codex or /agent claude.');
            clear();pick(row);return;
          }
          clear();
          ui.choices('Choose an agent',agents,pick);
          ui.highlight(agents.findIndex(a=>a.value===client.provider));return;
        }
        case 'model': {
          load('Loading available models');
          const models=await ui.catalog.models();
          if(!here())return;
          if(!args)clear();
          modelPicker(ui,t,models,args,(...params)=>{clear();stage(...params);});return;
        }
        case 'fast': {
          if(args&&!['on','off'].includes(args))throw Error('Use /fast, /fast on or /fast off.');
          const apply=tier=>{
            clear();
            stage({serviceTier:tier?.id||null},'Next turn',tier?'Fast · '+tier.description:'Standard speed');
          };
          if(args==='off')return apply(null);
          load('Checking model speeds');
          const models=await ui.catalog.models();
          if(!here())return;
          const id=t.nextSettings?.model||t.model;
          const model=models.find(m=>id?m.model===id:m.isDefault);
          const fast=model?.serviceTiers?.find(tier=>tier.id==='priority'||tier.name==='Fast');
          if(!fast)throw Error('Fast mode is unavailable for this model.');
          if(args==='on')return apply(fast);
          clear();
          ui.choices('Processing speed',[
            option('Standard','Normal usage',null),option('Fast',fast.description||'Increased usage',fast)
          ],row=>apply(row.value));
          return;
        }
        case 'init':
          prepare('Inspect this project and create or update AGENTS.md with concise instructions for contributors. Include verified build, test and lint commands and relevant project conventions. Preserve useful existing instructions.');
          return;
        case 'plan': case 'default': {
          idle();
          const mode=name==='default'||args==='off'?'default':'plan';
          if(name==='plan'&&args&&args!=='off'&&args!=='on')return await send(args,{mode});
          clear();stage({mode},'Next turn',mode==='plan'?'Plan mode · Use /default to return to coding.':'Default mode · '+client.name+' can implement changes.');return;
        }
        case 'copy': {
          const text=lastReply(t);
          if(!text)throw Error('No reply to copy in this session.');
          post({type:'copy',text});show('Clipboard','Copied the last response.');return;
        }
        case 'new':case 'clear':
          clear();host.newSession(t.cwd,args);return;
        case 'cd':clear();command('choose');return;
        case 'resume':case 'agents':
          clear();host.search(args);return;
        case 'subagents': {
          const kids=client.children(t.id);
          clear();
          if(!kids.length){ui.info('Agents','No subagents in this conversation yet.');return;}
          const rows=kids.map((child,i)=>option(child.agentNickname||child.agentPath||'Agent '+(i+1),client.state(child),child));
          ui.choices('Inspect a subagent',rows,choice=>host.inspect(choice.value));return;
        }
        case 'fork': {
          if(t.local)throw Error('Send a message before branching this chat.');
          load('Creating a branch');
          const result=await client.branch(t);
          if(!here())return;
          clear();host.branch(t,result);return;
        }
        case 'rename': {
          if(!args){prepare('/rename ');return;}
          if(!t.local){
            load('Renaming chat');
            await client.rpc('thread/name/set',{threadId:t.id,name:args});
          }
          t.name=args;clear();render();return;
        }
        case 'compact':
          idle();if(t.local)throw Error('No messages to summarize yet.');
          return await send('',{operation:'compact'});
        case 'review':
          idle();
          if(args)return await send('',{operation:'review',target:{type:'custom',instructions:args}});
          if(keep&&original)throw Error('Send or save the draft before starting a review.');
          clear();
          ui.choices('Code review',[
            option('Uncommitted changes','Review the working tree','local'),
            option('Custom instructions','Describe your focus','custom')
          ],row=>{
            if(row.value==='custom')prepare('/review ');
            else deliver('',{operation:'review',target:{type:'uncommittedChanges'}});
          });return;
        case 'goal': {
          if(!args||args==='edit'){
            let goal=null;
            if(!t.local){
              load('Current goal');({goal}=await client.rpc('thread/goal/get',{threadId:t.id}));
              if(!here())return;
            }
            if(args==='edit')prepare('/goal '+(goal?.objective||''));
            else show('Session goal',goal?[['Goal',goal.objective],['State',goal.status],['Tokens',goal.tokensUsed?.toLocaleString()||'0']]:
              'No goal set. Type /goal followed by an objective.');
            return;
          }
          if(t.local&&['clear','pause','resume'].includes(args))throw Error('No goal set.');
          if(args==='clear')return await send('',{operation:'clearGoal'});
          const goal=args==='pause'?{status:'paused'}:args==='resume'?{status:'active'}:{objective:args};
          return await send('',{operation:'goal',goal});
        }
        case 'mcp': {
          if(args&&args!=='verbose')throw Error('Use /mcp or /mcp verbose to inspect servers and tools.');
          load('MCP servers');
          const rows=[];
          let cursor;
          do {
            const page=await client.rpc('mcpServerStatus/list',{limit:50,cursor,...(t.attached?{threadId:t.id}:{}),
              ...(client.provider==='claude'?{cwd:t.cwd}:{})});
            if(!here())return;
            for(const server of page.data){
              const names=Object.keys(server.tools||{});
              rows.push([server.name,(server.runtimeStatus||server.authStatus||'')+' · '+names.length+' tools'+
                (args==='verbose'?'\n'+names.join(', '):'')]);
            }
            cursor=page.nextCursor;
          }while(cursor);
          show('MCP servers',rows.length?rows:'No servers found.');return;
        }
        case 'diff': {
          if(!t.cwd)throw Error('Choose a project first.');
          load('Reading Git changes');
          const result=await client.rpc('watch/diff',{cwd:t.cwd});
          show('Git changes',result.text);return;
        }
        case 'find':clear();host.find(args);return;
        case 'shell':case 'refresh':clear();command(name);return;
        default: throw Error('Unknown command. Type /help for commands, or // to send a literal slash.');
      }
    }catch(e){
      if(here())ui.info('/'+name,e.message,true);
    }
  }
  globalThis.WatchCommands={modelLabel,statusRows,run};
})();

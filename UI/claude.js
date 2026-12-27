'use strict';
// Present Claude Code as the app-server protocol that Watch.Client speaks.
// Each conversation is a separate "claude -p" process streaming JSON lines.
// Saved conversations are transcript rows. Both become the same turn items,
// with matching IDs, so a history refresh lands on top of a live turn.
(() => {
  const {basename}=Watch;
  const hex=n=>n.toString(16).padStart(2,'0');
  function uuid() {
    const b=crypto.getRandomValues(new Uint8Array(16));
    b[6]=b[6]&15|64;b[8]=b[8]&63|128;
    const s=Array.from(b,hex).join('');
    return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
  }
  const ms=time=>Date.parse(time)||Date.now();
  const seconds=time=>Math.floor(ms(time)/1000);
  const blocks=message=>typeof message?.content==='string'?[{type:'text',text:message.content}]:message?.content||[];
  const plain=content=>typeof content==='string'?content:
    (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
  const interrupted=text=>/^\[Request interrupted by user/.test(text);

  // Slash commands, shell input and system notes are stored inside the user
  // role. Return what the person typed, or an empty string for the rest.
  function typed(text) {
    const command=/<command-name>\/?([^<]+)<\/command-name>/.exec(text);
    if(command){
      const args=/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
      return '/'+command[1].trim()+(args?' '+args:'');
    }
    const shell=/^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(text);
    if(shell)return '!'+shell[1];
    if(/^\s*<(local-command|bash-std|task-notification)/.test(text)||interrupted(text))return '';
    return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,'').trim();
  }
  function userItem(id,content) {
    const parts=typeof content==='string'?[{type:'text',text:content}]:content;
    const text=typed(plain(parts));
    const images=parts.filter(b=>b.type==='image').map(()=>({type:'image'}));
    if(!text&&!images.length)return null;
    return {type:'userMessage',id,content:[...(text?[{type:'text',text}]:[]),...images]};
  }

  const lines=(text,sign)=>String(text||'').replace(/\n$/,'').split('\n').map(l=>sign+l).join('\n');
  function changes(name,input) {
    const path=input.file_path||input.notebook_path||'';
    const edits=input.edits||[input];
    const diff=name==='Write'?lines(input.content,'+'):name==='NotebookEdit'?lines(input.new_source,'+'):
      edits.map(e=>[e.old_string&&lines(e.old_string,'-'),e.new_string&&lines(e.new_string,'+')].filter(Boolean).join('\n')).join('\n');
    return [{path,diff}];
  }
  const patch=hunks=>hunks.map(h=>`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}`).join('\n');
  function describe(name,input) {
    const more=(label,value)=>label+(value?' · '+value:'');
    switch(name) {
      case 'Read':return 'Read '+basename(input.file_path);
      case 'Grep':return more('Search files',input.pattern);
      case 'Glob':return more('Find files',input.pattern);
      case 'WebFetch':return more('Fetch',input.url);
      case 'Skill':return more('Skill',input.skill||input.command);
      case 'AskUserQuestion':return more('Ask',input.questions?.[0]?.question);
      case 'TodoWrite':case 'TaskCreate':case 'TaskUpdate':case 'TaskList':return 'Update tasks';
      case 'ToolSearch':return 'Load tools';
      case 'TaskOutput':case 'BashOutput':return 'Check background task';
      case 'TaskStop':case 'KillShell':return 'Stop background task';
      default:return name.replace(/([a-z])([A-Z])/g,(_,a,b)=>a+' '+b.toLowerCase());
    }
  }
  function toolItem({id,name,input={}},cwd,childId) {
    if(name==='Bash')return {type:'commandExecution',id,command:input.command,cwd};
    if(['Edit','MultiEdit','Write','NotebookEdit'].includes(name))return {type:'fileChange',id,changes:changes(name,input)};
    if(['Agent','Task'].includes(name))return {type:'collabAgentToolCall',id,tool:'spawnAgent',prompt:input.prompt,
      receiverThreadIds:[childId(id)],agentsStates:{[childId(id)]:{status:'running'}}};
    if(name==='SendMessage')return {type:'collabAgentToolCall',id,tool:'sendMessage'};
    if(name==='WebSearch')return {type:'webSearch',id,query:input.query};
    if(name==='ExitPlanMode'&&input.plan)return {type:'plan',id,text:input.plan};
    const mcp=/^mcp__(.+?)__(.+)$/.exec(name);
    if(mcp)return {type:'mcpToolCall',id,server:mcp[1],tool:mcp[2]};
    return {type:'dynamicToolCall',id,tool:name,title:describe(name,input),detail:input.file_path||input.url||input.path};
  }

  // Convert message rows into items. One instance follows one agent.
  class Items {
    constructor(cwd,childId) {
      this.cwd=cwd;this.childId=childId;
      this.tools=new Map();this.texts=new Map();
    }
    // Replies arrive one content block at a time under a shared message ID.
    textId(message,count=this.texts) {
      const n=count.get(message)||0;
      count.set(message,n+1);
      return message+':'+n;
    }
    assistant(message,time) {
      const items=[];
      for(const block of blocks(message)){
        if(block.type==='text'){
          const id=this.textId(message.id);
          if(block.text?.trim())items.push({type:'agentMessage',id,text:block.text});
        }else if(['tool_use','server_tool_use','mcp_tool_use'].includes(block.type)){
          const item={...toolItem(block,this.cwd,this.childId),status:'inProgress',startedAtMs:ms(time)};
          this.tools.set(block.id,item);
          items.push(item);
        }
      }
      return items;
    }
    results(message,result,time,declined) {
      return blocks(message).filter(b=>b.type==='tool_result').flatMap(block=>{
        const item=this.tools.get(block.tool_use_id);
        if(!item)return [];
        const text=plain(block.content),info=result&&typeof result==='object'?result:{};
        item.status=declined?'declined':block.is_error?'failed':'completed';
        item.completedAtMs=ms(time);
        item.durationMs=item.completedAtMs-item.startedAtMs;
        if(item.type==='commandExecution'){
          const code=/^(?:Error: )?Exit code (\d+)/.exec(text);
          item.exitCode=block.is_error?(code?Number(code[1]):undefined):info.backgroundTaskId?undefined:0;
          item.aggregatedOutput='stdout' in info?[info.stdout,info.stderr].filter(Boolean).join('\n'):text;
        }
        if(item.type==='fileChange'&&info.structuredPatch?.length)item.changes=[{...item.changes[0],diff:patch(info.structuredPatch)}];
        if(item.tool==='spawnAgent'){
          const [id]=item.receiverThreadIds;
          const running=info.status==='async_launched'||info.isAsync;
          item.agentsStates={[id]:running?{status:'running'}:{status:block.is_error?'errored':'completed',
            message:info.content?plain(info.content):block.is_error?text:undefined}};
        }
        if(block.is_error&&item.type==='dynamicToolCall')item.detail=text.replace(/<\/?tool_use_error>/g,'');
        return [item];
      });
    }
  }

  const tokens=usage=>usage?(usage.input_tokens||0)+(usage.cache_read_input_tokens||0)+
    (usage.cache_creation_input_tokens||0)+(usage.output_tokens||0):0;

  // Rewinding in the CLI leaves the abandoned prompts in the file. Follow the
  // parent links back from the newest row and keep turns that are on that path.
  function currentPath(rows,want) {
    const parents=new Map(rows.map(r=>[r.uuid,r.parentUuid||r.logicalParentUuid||null]));
    let at=want||rows.findLast(r=>['user','assistant'].includes(r.type))?.uuid;
    if(!parents.has(at))return {keep:()=>true,want:null};
    const seen=new Set();
    while(at&&parents.has(at)&&!seen.has(at)){seen.add(at);at=parents.get(at);}
    return {keep:id=>seen.has(id),want:at&&!seen.has(at)?at:null};
  }

  function history(rows,{cwd,childId,keep=()=>true,live=false}={}) {
    const turns=[],items=new Items(cwd,childId);
    let turn=null,skipping=false,model,used=0;
    const begin=(id,time)=>{
      turn={id,items:[],startedAt:seconds(time),last:time,status:'completed'};
      turns.push(turn);
    };
    for(const row of rows){
      if(row.queued){
        const item=userItem(row.uuidSource||row.uuid,row.queued);
        if(turn&&item&&!skipping)turn.items.push(item);
        continue;
      }
      if(row.type==='system'){
        if(row.subtype==='compact_boundary'&&turn&&!skipping)turn.items.push({type:'contextCompaction',id:row.uuid,status:'completed'});
        if(row.subtype==='turn_duration'&&turn)turn.finished=true;
        continue;
      }
      if(row.type==='user'){
        if(row.isMeta&&!row.origin||row.isCompactSummary)continue;
        const parts=blocks(row.message);
        if(parts.some(b=>b.type==='tool_result')){
          if(skipping||!turn)continue;
          items.results(row.message,row.result,row.timestamp,!!row.toolDenialKind);
          turn.last=row.timestamp;
          continue;
        }
        const text=plain(parts);
        if(interrupted(text)){if(turn&&!skipping){turn.status='interrupted';turn.last=row.timestamp;}continue;}
        if(/^\s*<(local-command|bash-std)/.test(text))continue;
        skipping=!keep(row.uuid);
        if(skipping)continue;
        // A finished background task wakes the lead without a typed prompt.
        if(row.origin&&row.origin!=='human'){turn=null;continue;}
        const item=userItem(row.uuid,parts);
        const before=turn;
        turn=null;
        if(!item)continue;
        begin(row.uuid,row.timestamp);
        // The CLI records /compact after the boundary that it produced.
        if(/^\/compact\b/.test(plain(item.content))&&before?.items.at(-1)?.type==='contextCompaction')turn.items.push(before.items.pop());
        turn.items.push(item);
        continue;
      }
      if(row.type!=='assistant'||skipping||!row.message)continue;
      if(!turn)begin('auto-'+row.message.id,row.timestamp);
      turn.last=row.timestamp;
      if(row.isApiErrorMessage){turn.status='failed';turn.error={message:plain(row.message.content)};continue;}
      turn.status='completed';delete turn.error;
      turn.finished=['end_turn','stop_sequence','max_tokens','refusal'].includes(row.message.stop_reason);
      if(row.message.model&&row.message.model!=='<synthetic>'){model=row.message.model;used=tokens(row.message.usage)||used;}
      turn.items.push(...items.assistant(row.message,row.timestamp));
    }
    // Local commands such as /model leave a prompt with nothing after it.
    const kept=turns.filter((t,i)=>t.items.length>1||!t.items.length||t.status!=='completed'||i===turns.length-1&&live||
      !/^[/!]/.test(plain(t.items[0]?.content)));
    kept.forEach((t,i)=>{
      const open=i===kept.length-1&&t.status==='completed'&&!t.finished;
      if(open)t.status=live?'inProgress':'interrupted';
      if(t.status!=='inProgress')t.completedAt=Math.max(t.startedAt,seconds(t.last));
      delete t.last;delete t.finished;
    });
    return {turns:kept,model,used};
  }

  const windowOf=(value,minutes)=>Number.isFinite(value?.utilization)?{usedPercent:value.utilization,
    windowDurationMins:minutes,resetsAt:Math.floor(Date.parse(value.resets_at)/1000)||null}:null;
  function limits(usage) {
    const plan=usage.rate_limits||{};
    const main={limitId:'claude',limitName:'Claude',primary:windowOf(plan.five_hour,300),secondary:windowOf(plan.seven_day,10080)};
    const all={claude:main};
    for(const scoped of plan.model_scoped||[]){
      const id='claude-'+scoped.display_name;
      all[id]={limitId:id,limitName:scoped.display_name,primary:windowOf(scoped,10080)};
    }
    return {rateLimits:main,rateLimitsByLimitId:all};
  }
  function signedIn(account) {
    return !!account&&(!!account.apiProvider&&account.apiProvider!=='firstParty'||!!account.email||!!account.apiKeySource||
      !!account.subscriptionType||!!account.tokenSource&&account.tokenSource!=='none');
  }

  class Bridge {
    constructor(post,local) {
      this.post=post;
      // Requests the native app answers itself, whichever agent asks.
      this.local=local;
      this.calls=new Map();this.controls=new Map();this.sessions=new Map();
      this.lookups=new Map();this.children=new Map();this.asks=new Map();
      this.windows=new Map();this.seq=0;
    }
    connect(client){this.client=client;return client;}
    emit(method,params){this.client.receive({method,params});}
    native(op,params={}) {
      const id=++this.seq;
      return new Promise((resolve,reject)=>{
        this.calls.set(id,{resolve,reject});
        this.post({type:'claude',op,id,...params});
      });
    }
    write(key,frame){this.post({type:'claude',op:'send',key,frame});}
    control(key,subtype,value) {
      const id='watch-'+(++this.seq);
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{
          this.controls.delete(id);reject(Error('Claude did not respond. Try again.'));
        },45000);
        this.controls.set(id,{key,resolve,reject,timer});
        this.write(key,{type:'request',id,subtype,value});
      });
    }

    // Requests and approval replies from Watch.Client.
    handle({id,method,params,result}) {
      if(!method){this.answer(id,result);return;}
      const run=this[method];
      if(id==null)return;
      Promise.resolve().then(()=>{
        if(!run)throw Error('This is not available in Claude chats.');
        return run.call(this,params||{});
      }).then(value=>this.client.receive({id,result:value??{}}),error=>this.client.receive({id,error:{message:error.message}}));
    }
    // Events from the native host.
    receive(packet) {
      if(packet.event==='reply'){
        const call=this.calls.get(packet.id);
        this.calls.delete(packet.id);
        if(packet.error)call?.reject(Error(packet.error));else call?.resolve(packet.result);
      }else if(packet.event==='exit')this.exit(packet.key,packet.error);
      else if(packet.event==='line'){
        let frame;
        try{frame=JSON.parse(packet.line);}catch{return;}
        this.frame(packet.key,frame);
      }
    }

    session(id,values={}) {
      let s=this.sessions.get(id);
      if(!s){
        s={id,tasks:new Set(),byTask:new Map(),runs:new Map(),active:new Map()};
        this.sessions.set(id,s);
      }
      return Object.assign(s,values);
    }
    childId=session=>call=>session+':'+call;

    async open(s,existing=false) {
      s.release=false;
      if(s.exiting)await s.exiting;
      s.ready ||= (async()=>{
        s.items=new Items(s.cwd,this.childId(s.id));s.streams=new Map();s.blocks=new Map();
        await this.native('start',{key:s.id,mode:'session',session:s.id,source:s.source,existing,
          cwd:s.cwd,model:s.model,effort:s.effort});
        s.live=true;
        const planning=s.mode==='plan';
        s.info=await this.control(s.id,'initialize');
        s.mode=s.info.current_permission_mode;
        s.base=s.mode==='plan'?'default':s.mode;
        // A new process forgets plan mode, but the chat still shows it.
        if(planning)await this.permission(s,'plan');
        this.settings(s);
      })();
      try{await s.ready;}catch(error){
        // Leave nothing half-started behind a draft that was not sent.
        if(s.live)this.close(s);else s.ready=null;
        throw error;
      }
    }
    close(s) {
      if(!s.live||s.exiting)return;
      s.release=false;
      s.exiting=new Promise(resolve=>s.exited=resolve);
      this.post({type:'claude',op:'stop',key:s.id});
    }
    settle(s){if(s.release&&!s.turn&&!s.tasks.size)this.close(s);}
    async permission(s,mode) {
      if(mode!==s.mode)s.mode=(await this.control(s.id,'set_permission_mode',mode)).mode||mode;
    }
    settings(s,values={}) {
      this.emit('thread/settings/updated',{threadId:s.id,threadSettings:{...values,approvalPolicy:s.mode,
        collaborationMode:{mode:s.mode==='plan'?'plan':'default'}}});
    }
    exit(key,error) {
      for(const [id,call] of this.controls)if(call.key===key){
        clearTimeout(call.timer);this.controls.delete(id);
        call.reject(Error(error||'Claude Code closed before it answered.'));
      }
      for(const [name,entry] of this.lookups)if(entry.key===key){entry.live=false;this.retire(name,entry);}
      const s=this.sessions.get(key);
      if(!s)return;
      const expected=!!s.exiting;
      for(const [id,ask] of this.asks)if(ask.key===key){
        this.asks.delete(id);this.emit('serverRequest/resolved',{threadId:ask.threadId,requestId:id});
      }
      for(const child of [...s.active.keys()])this.finishChild(s,child,'interrupted');
      if(s.turn)this.finish(s,expected?'interrupted':'failed',error||'Claude Code closed during this turn.');
      s.live=false;s.ready=null;s.turn=null;s.tasks.clear();
      s.exited?.();s.exiting=s.exited=null;
      this.emit('thread/closed',{threadId:s.id});
    }

    // A short-lived helper answers questions when no chat is running. It
    // saves nothing, and the native host starts it with hooks disabled.
    async helper(cwd='',mode='lookup',reuse=true) {
      const open=reuse&&mode==='lookup'&&[...this.sessions.values()].find(s=>s.live&&s.info&&!s.exiting&&(!cwd||s.cwd===cwd));
      if(open)return open.id;
      const name=mode+':'+cwd;
      let entry=this.lookups.get(name);
      if(!entry){
        const key=name+'#'+(++this.seq);
        entry={key};this.lookups.set(name,entry);
        entry.ready=(async()=>{
          await this.native('start',{key,mode,...(cwd?{cwd}:{})});
          entry.live=true;
          entry.info=await this.control(key,'initialize');
        })();
        entry.ready.catch(()=>this.retire(name,entry));
      }
      await entry.ready;
      clearTimeout(entry.timer);
      entry.timer=setTimeout(()=>this.retire(name,entry),30000);
      return entry.key;
    }
    // Forget the helper before it stops so no new question is sent to it.
    retire(name,entry) {
      clearTimeout(entry.timer);
      if(this.lookups.get(name)===entry)this.lookups.delete(name);
      if(entry.live)this.post({type:'claude',op:'stop',key:entry.key});
      entry.live=false;
    }
    async info(cwd,reuse) {
      const key=await this.helper(cwd,'lookup',reuse);
      return (this.sessions.get(key)||[...this.lookups.values()].find(entry=>entry.key===key)).info;
    }
    // With a chat open, a usage refresh does not need a new process.
    get running(){return [...this.sessions.values()].some(s=>s.live&&s.info&&!s.exiting);}

    begin(s,id,time) {
      s.turn={id,startedAt:seconds(time)};
      const turn={...s.turn,status:'inProgress',items:[]};
      this.emit('turn/started',{threadId:s.id,turn});
      return turn;
    }
    finish(s,status,message) {
      const turn={...s.turn,status,completedAt:Watch.now(),items:[],...(status==='failed'?{error:{message}}:{})};
      s.turn=null;
      this.emit('turn/completed',{threadId:s.id,turn});
      this.settle(s);
    }
    put(threadId,turnId,items) {
      for(const item of items)this.emit(item.status==='inProgress'?'item/started':'item/completed',{threadId,turnId,item:{...item}});
    }

    frame(key,f) {
      if(f.type==='control_response'){
        const {request_id:id,subtype,response,error}=f.response,call=this.controls.get(id);
        if(!call)return;
        clearTimeout(call.timer);this.controls.delete(id);
        if(subtype==='success')call.resolve(response||{});else call.reject(Error(error||'Claude rejected the request.'));
        return;
      }
      const s=this.sessions.get(key);
      if(f.type==='control_request'){
        if(s&&f.request.subtype==='can_use_tool')this.ask(s,f.request_id,f.request);
        else this.write(key,{type:'answer',id:f.request_id});
        return;
      }
      if(!s)return;
      if(f.type==='control_cancel_request'){
        const ask=this.asks.get(f.request_id);
        this.asks.delete(f.request_id);
        if(ask)this.emit('serverRequest/resolved',{threadId:ask.threadId,requestId:f.request_id});
        return;
      }
      if(f.type==='system'){this.system(s,f);return;}
      if(f.parent_tool_use_id){this.childFrame(s,f);return;}
      switch(f.type) {
        case 'stream_event':this.stream(s,f.event);break;
        case 'assistant':
          // The final result carries the same text for an API failure.
          if(f.error||f.message.model==='<synthetic>')break;
          if(!s.turn)this.begin(s,'auto-'+f.message.id,f.timestamp);
          s.used=tokens(f.message.usage)||s.used;
          this.put(s.id,s.turn.id,s.items.assistant(f.message,f.timestamp));
          break;
        case 'user':
          if(f.isReplay){
            const item=userItem(f.uuid,f.message.content);
            if(!item)break;
            // A follow-up can join the running turn or start the next one.
            if(!s.turn)this.begin(s,f.uuid,f.timestamp);
            this.put(s.id,s.turn.id,[item]);
          }else if(s.turn){
            const declined=f.tool_result_meta?.some(m=>m.permission_decision?.decision==='reject');
            const done=s.items.results(f.message,f.tool_use_result,f.timestamp,declined);
            for(const item of done){
              const child=item.tool==='spawnAgent'&&item.receiverThreadIds[0];
              if(child&&s.active.has(child)&&item.agentsStates[child].status!=='running')
                this.finishChild(s,child,item.status==='completed'?'completed':'failed');
            }
            this.put(s.id,s.turn.id,done);
          }
          break;
        case 'result':this.result(s,f);break;
      }
    }
    stream(s,event) {
      if(event.type==='message_start'){
        s.message=event.message.id;s.blocks.clear();
        if(!s.turn)this.begin(s,'auto-'+s.message);
      }else if(event.type==='content_block_start'&&event.content_block.type==='text'){
        s.blocks.set(event.index,s.items.textId(s.message,s.streams));
      }else if(event.type==='content_block_delta'&&event.delta.type==='text_delta'&&s.turn&&s.blocks.has(event.index)){
        this.emit('item/agentMessage/delta',{threadId:s.id,turnId:s.turn.id,itemId:s.blocks.get(event.index),delta:event.delta.text});
      }
    }
    result(s,f) {
      const models=f.modelUsage||{};
      const size=(models[s.resolved]||Object.values(models).find(u=>u.canonicalModel===s.resolved))?.contextWindow;
      if(size)this.windows.set(s.resolved,size);
      this.context(s.id,s.resolved,s.used);
      s.source=undefined;
      if(!s.turn)return;
      const stopped=/^aborted/.test(f.terminal_reason||'');
      this.finish(s,stopped?'interrupted':f.is_error?'failed':'completed',f.result||f.errors?.join('\n')||'Turn failed.');
      if(Watch.now()-this.client.usageAt>60)this.client.refreshUsage();
    }
    context(threadId,model,used) {
      const size=this.windows.get(model);
      if(size&&used)this.emit('thread/tokenUsage/updated',{threadId,tokenUsage:{last:{totalTokens:used},modelContextWindow:size}});
    }
    system(s,f) {
      switch(f.subtype) {
        case 'init':
          s.resolved=f.model;s.mode=f.permissionMode;
          this.settings(s,{model:f.model});break;
        case 'status':
          if(f.permissionMode&&f.permissionMode!==s.mode){s.mode=f.permissionMode;this.settings(s);}
          break;
        case 'compact_boundary':
          s.used=f.compact_metadata?.post_tokens||s.used;
          if(s.turn)this.put(s.id,s.turn.id,[{type:'contextCompaction',id:f.uuid,status:'completed'}]);
          break;
        case 'session_title_changed':
          this.emit('thread/name/updated',{threadId:s.id,threadName:f.title});break;
        case 'background_tasks_changed':
          s.tasks=new Set(f.tasks.filter(t=>!t.ambient).map(t=>t.task_id));
          // The lead normally wakes up to report on a finished task. Give
          // that turn time to start before closing a chat nobody has open.
          clearTimeout(s.idle);
          if(!s.tasks.size)s.idle=setTimeout(()=>this.settle(s),4000);
          break;
        case 'task_started':
          if(f.task_type!=='local_agent'||f.ambient)break;
          this.startChild(s,s.byTask.get(f.task_id)||this.childId(s.id)(f.tool_use_id),{agent:f.task_id,name:f.description,
            role:f.subagent_type,prompt:f.prompt,parent:s.byTask.get(f.parent_task_id)});
          break;
        case 'task_notification': {
          const child=s.byTask.get(f.task_id);
          if(child)this.finishChild(s,child,{completed:'completed',failed:'failed'}[f.status]||'interrupted',f.summary);
          break;
        }
      }
    }

    startChild(s,id,{agent,name,role,prompt,parent}={}) {
      if(agent)s.byTask.set(agent,id);
      const known=this.children.get(id)||{session:s.id,runs:0};
      this.children.set(id,Object.assign(known,agent?{agent}:{}));
      if(s.active.has(id))return s.active.get(id);
      this.emit('thread/started',{thread:{id,parentThreadId:parent||s.id,cwd:s.cwd,status:{type:'idle'},
        ...(known.runs?{}:{createdAt:Watch.now()}),
        ...(name?{agentNickname:name}:{}),...(role?{agentRole:role}:{}),...(prompt?{preview:prompt}:{})}});
      const run={id:id+'#'+(++known.runs),startedAt:Watch.now(),items:new Items(s.cwd,this.childId(s.id))};
      s.active.set(id,run);
      this.emit('turn/started',{threadId:id,turn:{id:run.id,startedAt:run.startedAt,status:'inProgress',items:[]}});
      return run;
    }
    finishChild(s,id,status,message='') {
      const run=s.active.get(id);
      if(!run)return;
      s.active.delete(id);
      this.emit('turn/completed',{threadId:id,turn:{id:run.id,startedAt:run.startedAt,completedAt:Watch.now(),status,items:[],
        ...(status==='failed'?{error:{message:message||'The agent failed.'}}:{})}});
    }
    childFrame(s,f) {
      if(!['assistant','user'].includes(f.type))return;
      const id=s.byTask.get(f.agent_id)||this.childId(s.id)(f.parent_tool_use_id);
      const run=s.active.get(id)||this.startChild(s,id,{agent:f.agent_id,name:f.task_description,role:f.subagent_type});
      if(f.type==='assistant'){
        if(!f.error)this.put(id,run.id,run.items.assistant(f.message,f.timestamp));
        return;
      }
      const prompt=!blocks(f.message).some(b=>b.type==='tool_result')&&userItem(f.uuid,f.message.content);
      this.put(id,run.id,prompt?[prompt]:run.items.results(f.message,f.tool_use_result,f.timestamp));
    }

    // Approvals and questions.
    ask(s,id,r) {
      const threadId=s.byTask.get(r.agent_id)||s.id;
      const turnId=threadId===s.id?s.turn?.id:s.active.get(threadId)?.id;
      const common={threadId,turnId,itemId:r.tool_use_id,cwd:s.cwd,
        reason:r.decision_reason?.replace(/\x1b\[[\d;]*m/g,'')};
      this.asks.set(id,{key:s.id,threadId,name:r.tool_name,input:r.input});
      const send=(method,params)=>this.client.receive({id,method,params:{...common,...params}});
      if(r.tool_name==='AskUserQuestion')send('item/tool/requestUserInput',{questions:r.input.questions.map((q,i)=>
        ({id:String(i),question:q.question,options:q.options,isOther:true,multiple:!!q.multiSelect}))});
      else if(r.tool_name==='Bash')send('item/commandExecution/requestApproval',{command:r.input.command});
      else if(['Edit','MultiEdit','Write','NotebookEdit'].includes(r.tool_name))
        send('item/fileChange/requestApproval',{changes:changes(r.tool_name,r.input)});
      else if(r.tool_name==='ExitPlanMode'){
        // Only the approval request is certain to carry the plan text.
        const item=s.items.tools.get(r.tool_use_id),shown=item&&turnId&&r.input.plan;
        if(shown)this.put(threadId,turnId,[Object.assign(item,{type:'plan',text:r.input.plan})]);
        send('item/tool/requestApproval',{title:'Start work on this plan?',detail:shown?'':r.input.plan||'',
          accept:'Approve plan',decline:'Keep planning'});
      }
      else send('item/tool/requestApproval',{title:'Allow '+(r.display_name||r.tool_name)+'?',detail:JSON.stringify(r.input,null,2)});
    }
    answer(id,result) {
      const ask=this.asks.get(id);
      if(!ask)return;
      this.asks.delete(id);
      const reply=values=>this.write(ask.key,{type:'answer',id,...values});
      if(ask.name==='AskUserQuestion'){
        const answers={};
        ask.input.questions.forEach((q,i)=>{const value=result?.answers?.[i]?.answers?.join(', ');if(value)answers[q.question]=value;});
        if(Object.keys(answers).length)reply({allow:true,input:{...ask.input,answers}});
        else reply({message:'The user skipped these questions. Use your best judgment or ask again later.'});
      }else if(result?.decision==='accept')reply({allow:true,input:ask.input});
      else reply({message:ask.name==='ExitPlanMode'?'The user wants to keep planning. Stay in plan mode and wait for feedback.':
        'The user declined this action.'});
    }

    async 'initialize'(){await this.native('check');}
    async 'account/read'() {
      // Signing in elsewhere does not update a process that is already open.
      const old=this.lookups.get('lookup:');
      if(old)this.retire('lookup:',old);
      const {account}=await this.info('',false);
      return {requiresOpenaiAuth:!signedIn(account),account:signedIn(account)?
        {type:account.subscriptionType||(account.apiKeySource?'API key':account.apiProvider)}:null};
    }
    async 'account/rateLimits/read'(){return limits(await this.control(await this.helper(),'get_usage'));}
    async 'model/list'() {
      const {models=[]}=await this.info();
      return {data:models.map(m=>({model:m.value,resolved:m.resolvedModel,displayName:m.displayName,description:m.description,
        isDefault:m.value==='default',supportedReasoningEfforts:(m.supportedEffortLevels||[]).map(level=>
          ({reasoningEffort:level,description:''}))})),nextCursor:null};
    }
    async 'skills/list'({cwds}) {
      const {commands=[]}=await this.info(cwds?.[0]);
      return {data:[{skills:commands.filter(c=>!c.name.startsWith('__')).map(c=>({name:c.name,path:'claude:'+c.name,
        description:c.description||'',hint:c.argumentHint||'',enabled:true}))}]};
    }
    'app/installed'(){return {apps:[]};}
    'plugin/installed'(){return {marketplaces:[]};}
    async 'mcpServerStatus/list'({threadId,cwd}) {
      const open=this.sessions.get(threadId);
      const key=open?.live&&open.info?open.id:await this.helper(cwd,'servers');
      let servers=[];
      // Servers connect in the background after the process starts.
      for(let i=0;i<16;i++){
        ({mcpServers:servers=[]}=await this.control(key,'mcp_status'));
        if(!servers.some(server=>server.status==='pending'))break;
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      return {data:servers.map(server=>({name:server.name,runtimeStatus:server.status,
        tools:Object.fromEntries((server.tools||[]).map(tool=>[tool.name,{}]))})),nextCursor:null};
    }
    async files(cwd,query){return (await this.control(await this.helper(cwd),'file_suggestions',query)).suggestions||[];}
    async 'fs/readDirectory'({path}) {
      return {entries:(await this.files(path,'')).map(f=>({fileName:f.path.replace(/\/$/,''),
        isDirectory:f.path.endsWith('/'),isFile:!f.path.endsWith('/')}))};
    }
    async 'fuzzyFileSearch'({roots,query}) {
      return {files:(await this.files(roots[0],query)).map(f=>({path:f.path,match_type:f.path.endsWith('/')?'directory':'file'}))};
    }
    'watch/diff'(params){return this.local('watch/diff',params);}

    async 'thread/list'({searchTerm,cursor,sourceKinds}) {
      // Subagents arrive with the conversation that started them.
      if(sourceKinds?.includes('subAgentThreadSpawn'))return {data:[],nextCursor:null};
      const {sessions,next}=await this.native('list',{query:searchTerm||'',offset:cursor||0});
      return {data:sessions.map(row=>this.thread(row)),nextCursor:next??null};
    }
    thread(row) {
      const s=this.sessions.get(row.id);
      const busy=s?.live?!!s.turn:['busy','waiting'].includes(row.status);
      return {id:row.id,cwd:row.cwd,updatedAt:Math.floor(row.updatedAt),createdAt:row.created?seconds(row.created):undefined,
        ...(row.title?{name:row.title}:{}),...(row.preview?{preview:typed(row.preview)||row.preview}:{}),
        ...(row.branch?{gitInfo:{branch:row.branch}}:{}),status:{type:busy?'active':'idle'}};
    }
    async 'thread/turns/list'({threadId,limit,cursor}) {
      const child=this.children.get(threadId),s=this.sessions.get(child?.session||threadId);
      if(child&&!child.agent)throw Error('thread not found: '+threadId);
      // A cursor is an offset in one file, so it names the file it came from.
      const [before,want,from]=String(cursor||'').split('|');
      const read=session=>this.native('read',{session,limit,...(child?{agent:child.agent}:{}),...(before?{before:Number(before)}:{})});
      // A new branch has no file of its own until its first message is sent.
      let file=from||child?.session||threadId;
      const page=await read(file).catch(error=>{
        if(!s?.source||child||from)throw error;
        return read(file=s.source);
      });
      const session=child?.session||threadId,busy=!s?.live&&['busy','waiting'].includes(page.status);
      if(!child)for(const agent of page.agents||[]){
        const id=this.childId(session)(agent.call),known=this.children.get(id)||{session,runs:0};
        this.children.set(id,Object.assign(known,{agent:agent.id}));
        if(s?.active.has(id))continue;
        this.emit('thread/started',{thread:{id,parentThreadId:session,cwd:this.client.threads.get(threadId)?.cwd,agentNickname:agent.name,
          agentRole:agent.role,createdAt:agent.created,updatedAt:Math.floor(agent.updated||0),status:{type:'idle'}}});
      }
      const path=currentPath(page.rows,want);
      const result=history(page.rows,{cwd:this.client.threads.get(threadId)?.cwd,childId:this.childId(session),keep:path.keep,
        live:busy});
      for(const row of page.rows)if(row.result?.agentId&&row.type==='user'){
        const call=blocks(row.message).find(b=>b.type==='tool_result')?.tool_use_id,id=this.childId(session)(call);
        if(!this.children.has(id))this.children.set(id,{session,runs:0,agent:row.result.agentId});
      }
      if(child&&!before){
        // Number runs from the newest, so saved and live copies share an ID.
        const count=result.turns.length;
        child.runs=Math.max(child.runs,count);
        result.turns.forEach((turn,i)=>turn.id=threadId+'#'+(child.runs-count+i+1));
      }else if(!child&&!before&&!s?.live){
        this.emit('thread/status/changed',{threadId,status:{type:busy?'active':'idle'}});
        if(result.model)this.emit('thread/settings/updated',{threadId,threadSettings:{model:result.model}});
        this.context(threadId,result.model,result.used);
      }
      return {data:result.turns.reverse(),nextCursor:page.cursor!=null?[page.cursor,path.want||'',file].join('|'):null};
    }
    'thread/read'({threadId}){throw Error('thread not found: '+threadId);}

    async 'thread/start'({cwd,model}) {
      const s=this.session(uuid(),{cwd,model});
      // Start now, so a refused folder or a broken install keeps the draft.
      try{await this.open(s);}catch(error){this.sessions.delete(s.id);throw error;}
      return {thread:{id:s.id,cwd,createdAt:Watch.now(),updatedAt:Watch.now(),status:{type:'idle'}},
        ...(model?{model}:{}),approvalPolicy:s.mode};
    }
    async 'thread/resume'({threadId}) {
      const s=this.session(threadId,{cwd:this.client.threads.get(threadId)?.cwd});
      await this.open(s,!s.source);
      return {thread:{id:threadId,status:{type:s.turn?'active':'idle'}},approvalPolicy:s.mode};
    }
    'thread/fork'({threadId}) {
      const from=this.client.threads.get(threadId);
      const s=this.session(uuid(),{cwd:from.cwd,source:this.sessions.get(threadId)?.source||threadId});
      return {thread:{id:s.id,cwd:from.cwd,forkedFromId:threadId,gitInfo:from.gitInfo,createdAt:Watch.now(),
        updatedAt:Watch.now(),status:{type:'idle'}},model:from.model};
    }
    'thread/unsubscribe'({threadId}) {
      const s=this.sessions.get(threadId);
      // Background agents and shells live inside this process, so keep it
      // open until they finish.
      if(s?.live){s.release=true;this.settle(s);}
      return {status:'unsubscribed'};
    }
    async 'thread/name/set'({threadId,name}) {
      const s=this.session(threadId,{cwd:this.client.threads.get(threadId)?.cwd}),idle=!s.live;
      if(s.source&&idle)throw Error('Send a message in this branch before renaming it.');
      try{await this.open(s,idle);}catch(error){
        throw /active writer/.test(error.message)?Error('This chat is open in another Claude Code session. Close it there, then rename it.'):error;
      }
      await this.control(s.id,'rename_session',name);
      if(idle)this['thread/unsubscribe']({threadId});
    }
    // A terminal can open the same conversation while it is idle here.
    async claim(s) {
      await this.open(s,!s.source);
      const {elsewhere}=await this.native('check',{session:s.id});
      if(!elsewhere)return;
      this.close(s);
      throw Error('thread '+s.id+' already has an active writer');
    }
    prompt(input) {
      const [{text,text_elements:spans=[]},...items]=input;
      const names=new Set(items.filter(i=>i.type==='skill').map(i=>'$'+i.name));
      const bytes=new TextEncoder().encode(text),decode=part=>new TextDecoder().decode(part);
      // Claude Code calls skills as /name. Only rewrite chosen references.
      let out='',at=0;
      for(const {byteRange:{start,end},placeholder} of spans){
        out+=decode(bytes.slice(at,start))+(names.has(placeholder)?'/'+placeholder.slice(1):decode(bytes.slice(start,end)));
        at=end;
      }
      return out+decode(bytes.slice(at));
    }
    submit(s,text) {
      const id=uuid();
      this.write(s.id,{type:'user',uuid:id,text});
      return id;
    }
    async 'turn/start'({threadId,input,model,effort,collaborationMode}) {
      const s=this.session(threadId);
      await this.claim(s);
      // The mode settings repeat the last reported model. Switch only when the
      // person picked one, so a default such as a 1M context variant survives.
      const picked=this.client.threads.get(threadId)?.nextSettings;
      model ||= picked?.model;effort ||= picked?.effort;
      if(model&&model!==s.model){await this.control(s.id,'set_model',model);s.model=model;}
      if(effort&&effort!==s.effort){await this.control(s.id,'effort',effort);s.effort=effort;}
      const mode=collaborationMode?.mode;
      await this.permission(s,mode==='plan'?'plan':mode&&s.mode==='plan'?s.base:s.mode);
      const id=this.submit(s,this.prompt(input));
      // A finished background agent may have started a turn in the meantime.
      return {turn:s.turn?{...s.turn,status:'inProgress',items:[]}:this.begin(s,id)};
    }
    'turn/steer'({threadId,input,expectedTurnId}) {
      const s=this.sessions.get(threadId);
      if(s?.turn?.id!==expectedTurnId)throw Error('The previous turn ended. Send again to start a new turn.');
      this.submit(s,this.prompt(input));
    }
    async 'turn/interrupt'({threadId}) {
      const s=this.sessions.get(threadId);
      if(!s?.turn)throw Error('There is no active turn.');
      await this.control(threadId,'interrupt');
    }
    async 'thread/compact/start'({threadId}) {
      const s=this.session(threadId);
      await this.claim(s);
      this.begin(s,this.submit(s,'/compact'));
    }
  }
  globalThis.WatchClaude={Bridge,history,currentPath,typed,limits,signedIn};
})();

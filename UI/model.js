/* Session state for the Codex app-server v2 protocol. Pure data, independent of WebKit.
   Claude chats use the same model through the bridge in claude.js. */
'use strict';
(() => {
  const now = () => Math.floor(Date.now() / 1000);
  const compact = value => String(value || '').replace(/\s+/g, ' ').trim();
  const last = seq => seq[seq.length - 1];
  const names = {codex:'Codex',claude:'Claude'};
  const agentName = t => names[t?.provider] || names.codex;
  const basename = path => String(path || '').split('/').filter(Boolean).pop() || path || 'No project';
  function title(t) {
    const base=compact(t.name) || compact(t.preview).slice(0, 120) || t.branchTitle || 'New session';
    return t.forkedFromId && !t.parentThreadId ? 'Branch · '+base : base;
  }
  function userText(item) {
    const content=item.content || [];
    const text=content.filter(p=>p.type==='text').map(p=>p.text).join('\n');
    // Explicit skill and app inputs accompany the visible markers in the text.
    return content.filter(p=>!text||(!['skill','mention'].includes(p.type)&&
      !(p.type==='localImage'&&text.includes(basename(p.path))))).map(part => part.type === 'text' ? part.text :
      part.name || part.path || '[' + part.type + ']').join('\n');
  }
  function itemDescription(item) {
    switch (item.type) {
      case 'commandExecution': return item.command || 'Shell command';
      case 'fileChange': return 'Edit ' + (item.changes || []).map(c => basename(c.path)).join(', ');
      case 'mcpToolCall': return [item.server, item.tool].filter(Boolean).join(' / ');
      case 'dynamicToolCall': return item.title || [item.namespace, item.tool].filter(Boolean).join(' / ');
      case 'collabAgentToolCall': return ({
        spawnAgent:'Spawn agent', wait:'Wait for agents', sendInput:'Send instructions',
        followupTask:'Assign follow-up', listAgents:'Check agents', interruptAgent:'Interrupt agent',
        closeAgent:'Close agent', sendMessage:'Message agent', resumeAgent:'Resume agent'
      })[item.tool] || 'Coordinate agents';
      case 'subAgentActivity': return [basename(item.agentPath || 'Agent'), item.kind].join(' · ');
      case 'webSearch': return 'Search · ' + (item.query || item.action?.query || 'web');
      case 'contextCompaction': return 'Compact conversation';
      case 'enteredReviewMode': return 'Review · '+item.review;
      case 'exitedReviewMode': return 'Review results';
      case 'imageView': return 'View ' + basename(item.path);
      case 'imageGeneration': return 'Generate image';
      default: return '';
    }
  }
  function mergeLimits(snapshot, next) {
    const current = snapshot || {};
    const key = next.limitId || current.rateLimits?.limitId || 'codex';
    const main = current.rateLimits?.limitId || 'codex';
    const byId = {...current.rateLimitsByLimitId};
    const previous = byId[key] || (key === main ? current.rateLimits : null);
    const patch = Object.fromEntries(Object.entries(next).filter(([,v]) => v != null));
    byId[key] = {...previous, ...patch};
    return {...current, rateLimitsByLimitId:byId, rateLimits:key === main ? byId[key] : current.rateLimits || byId[key]};
  }
  function windows(bucket) {
    return ['primary','secondary'].flatMap((key,i) => {
      const win = bucket?.[key];
      if (!Number.isFinite(win?.usedPercent)) return [];
      const min = win.windowDurationMins;
      const label = !min ? (i ? 'Secondary' : 'Primary') :
        min === 10080 ? 'Weekly' : min === 1440 ? 'Daily' :
        min % 1440 === 0 ? min/1440 + ' days' : min % 60 === 0 ? min/60 + 'h' : min + 'm';
      return [{label, left: Math.max(0, Math.min(100, 100 - win.usedPercent)), reset: win.resetsAt}];
    });
  }
  function contextPercent(usage) {
    const size = usage?.modelContextWindow;
    const used = usage?.last?.totalTokens;
    return size > 0 && Number.isFinite(used) ? Math.max(0,Math.min(100,Math.round(100*used/size))) : null;
  }
  function countdown(end, at = now()) {
    if (!end) return 'Reset time unavailable';
    const n = end - at;
    if (n <= 0) return 'Awaiting update';
    if (n < 60) return 'Resets in <1m';
    let m = Math.ceil(n / 60), h = Math.floor(m / 60), d = Math.floor(h/24);
    return 'Resets in ' + (d ? d+'d '+h%24+'h' : h ? h+'h '+m%60+'m' : m+'m');
  }
  function activity(t) {
    const turn = last(t?.turns || []);
    const items = turn?.items || [];
    const tools = items.filter(item => itemDescription(item));
    const msg = [...items].reverse().find(i => i.type === 'agentMessage' && !i.moderation?.display?.mode?.match(/hide|block/));
    const files = new Set(tools.flatMap(item => item.type === 'fileChange' ? item.changes.map(c=>c.path) : []));
    return {tools, msg:msg?.text || '', files:[...files]};
  }
  const agentState = {pendingInit:'working',running:'working',interrupted:'stopped',completed:'done',errored:'failed',shutdown:'stopped',notFound:'unknown'};
  const terminalState = {completed:'done',interrupted:'stopped',failed:'failed'};
  const unloaded = error => /\bthread not (?:loaded|found)\b/i.test(error.message);
  const noHistory = error => unloaded(error) || /no rollout found for thread|missing source rollout/i.test(error.message);
  // Keep only supported public items. Hidden reasoning and raw tool payloads never enter the transcript.
  function publicItem(item) {
    if (!item?.id || !['userMessage','agentMessage','plan'].includes(item.type) && !itemDescription(item)) return null;
    if (item.type === 'agentMessage' && ['hide','block'].includes(item.moderation?.display?.mode))
      return {type:'agentMessage',id:item.id,text:'[Message unavailable]'};
    if (['mcpToolCall','dynamicToolCall'].includes(item.type)) {
      const {arguments:args,result,contentItems,...info} = item;
      return info;
    }
    return item;
  }
  function cleanTurn(turn) {
    return {...turn,items:(turn.items || []).map(publicItem).filter(Boolean)};
  }
  function addItem(turn,item) {
    const ix = turn.items.findIndex(i => i.id === item.id);
    if (ix < 0) turn.items.push(item);
    else turn.items[ix] = {...turn.items[ix],...item};
  }
  function mergeTurns(t, entries, older = false) {
    const loaded = new Map(t.turns.map(turn => [turn.id,turn]));
    const fresh = entries.filter(turn => turn.id !== t.running || !loaded.has(turn.id)).map(turn => [turn.id,cleanTurn(turn)]);
    // Start times are whole seconds. Put an earlier page first, so turns that
    // began in the same second stay in order. A repeated ID takes the new copy.
    const byId = new Map([...(older ? fresh : []),...loaded,...fresh]);
    t.turns = [...byId.values()].sort((a,b) => (a.startedAt || 0) - (b.startedAt || 0));
  }
  class Client {
    constructor(post, change = () => {}, provider = 'codex') {
      this.provider = provider;
      this.name = names[provider];
      this.post = post;
      this.change = change;
      this.seq = 0;
      this.pending = new Map();
      this.threads = new Map();
      this.requests = new Map();
      this.connected = false;
      this.connecting = true;
      this.cursor = null;
      this.error = '';
      this.limits = null;
      this.limitError = '';
      this.polling = false;
      this.usageAt = 0;
    }
    rpc(method, params = {}) {
      const id = ++this.seq;
      return new Promise((resolve,reject) => {
        this.pending.set(id,{method,resolve,reject});
        // A native confirmation sheet may legitimately stay open for minutes.
        // The Claude bridge settles every request itself, including a first
        // send that is waiting for the folder trust prompt.
        if(method!=='thread/shellCommand'&&this.provider!=='claude')this.dispatched(id);
        this.post({type:'rpc',request:{id,method,params}});
      });
    }
    dispatched(id) {
      const task=this.pending.get(id);
      if(!task||task.timer)return;
      task.timer=setTimeout(()=>{
        this.pending.delete(id);
        task.reject(new Error(task.method+' timed out. Check the session before retrying.'));
      },45000);
    }
    async initialize(shared=false) {
      this.shared=shared;
      this.error = '';
      this.connecting = true;
      try {
        await this.rpc('initialize',{clientInfo:{name:'agent_watch',title:'Agent Watch',version:'1.1.0'},
          capabilities:{experimentalApi:true,requestAttestation:false}});
        this.post({type:'rpc',request:{method:'initialized',params:{}}});
        this.connected = true;
        this.connecting = false;
        this.change('ready');
        this.refreshAccount();
        this.refreshUsage();
        await this.list();
      } catch(e) { this.offline(e.message); }
    }
    offline(message) {
      this.connected = this.connecting = false;
      this.error = message;
      this.requests.clear();
      for (const {reject,timer} of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(message));
      }
      this.pending.clear();
      for (const t of this.threads.values()) {
        if(t.writerConflict){
          t.writerConflict=false;
          t.error='';
          t.branchError='';
        }
        t.attached = false;
        t.running = null;
        t.status = {type:'notLoaded'};
        t.remote = false;
        if (t.agentState === 'working') t.agentState = 'unknown';
      }
      this.change('offline');
    }
    receive(packet) {
      const {id,method,params:p = {}} = packet;
      if (!method) {
        const task = this.pending.get(id);
        if (!task) return;
        clearTimeout(task.timer);
        this.pending.delete(id);
        if (packet.error) task.reject(new Error(packet.error.message || this.name+' request failed.'));
        else task.resolve(packet.result);
        return;
      }
      if (id != null) {
        if (['item/commandExecution/requestApproval','item/fileChange/requestApproval',
             'item/tool/requestUserInput','item/tool/requestApproval','item/permissions/requestApproval','mcpServer/elicitation/request'].includes(method)) {
          this.requests.set(id,packet);
          this.change('request',p.threadId);
        } else {
          this.post({type:'rpc',request:{id,error:{code:-32601,message:'Request unsupported by Agent Watch'}}});
        }
        return;
      }
      if (method === 'serverRequest/resolved') {
        this.requests.delete(p.requestId);
        this.change('request',p.threadId);
        return;
      }
      if (method === 'account/rateLimits/updated') {
        this.limits = mergeLimits(this.limits, p.rateLimits);
        this.limitError = '';
        this.usageAt = now();
        this.change('usage');
        return;
      }
      if (method === 'account/updated') {
        this.change('catalog');
        this.limits = null;
        this.refreshAccount();
        this.refreshUsage();
        return;
      }
      if (method === 'skills/changed' || method === 'app/list/updated') {
        this.change('catalog');
        return;
      }
      if (method === 'thread/started') {
        this.upsert(p.thread);
        this.change('list',p.thread.id);
        return;
      }
      const t = this.threads.get(p.threadId);
      if (!t) return;
      switch (method) {
        case 'thread/archived': case 'thread/deleted':
          this.threads.delete(t.id); break;
        case 'thread/name/updated': t.name = p.threadName; break;
        case 'thread/settings/updated': this.settings(t,p.threadSettings);break;
        case 'thread/goal/updated': t.goal=p.goal;break;
        case 'thread/goal/cleared': t.goal=null;break;
        case 'thread/closed':
        case 'thread/status/changed':
          t.status = method==='thread/closed' ? {type:'notLoaded'} : p.status;
          if(t.status.type==='notLoaded'){
            t.attached=false;
            t.running=null;
            t.remote=false;
            if(t.agentState==='working')t.agentState='unknown';
          }
          break;
        case 'thread/tokenUsage/updated': t.usage = p.tokenUsage; break;
        case 'turn/started':
          this.begin(t,p.turn);
          break;
        case 'turn/completed': {
          const turn = this.turn(t,p.turn.id);
          for (const item of cleanTurn(p.turn).items) addItem(turn,item);
          Object.assign(turn,p.turn,{items:turn.items});
          for (const [id,req] of this.requests) if (req.params.turnId === turn.id && req.params.threadId === t.id) this.requests.delete(id);
          if (!t.running || t.running === turn.id) {
            t.running = null;
            t.remote = false;
            t.status = {type:'idle'};
            t.agentState = terminalState[turn.status] || 'done';
            t.agentEnd = turn.completedAt || now();
          }
          t.updatedAt = now();
          t.sendingText = '';
          t.localEnd = now();
          break;
        }
        case 'item/started': case 'item/completed': {
          const item = publicItem(p.item);
          if (!item) return;
          if (p.startedAtMs) item.startedAtMs = p.startedAtMs;
          if (p.completedAtMs) item.completedAtMs = p.completedAtMs;
          addItem(this.turn(t,p.turnId),item);
          this.trackAgents(t,item);
          if (item.type === 'userMessage') {
            t.preview ||= userText(item);
            t.sendingText = '';
          }
          break;
        }
        case 'item/agentMessage/delta': case 'item/plan/delta': case 'item/commandExecution/outputDelta': {
          const turn = this.turn(t,p.turnId);
          const command = method.includes('commandExecution');
          let item = turn.items.find(i => i.id === p.itemId);
          if (!item) {
            item = {type:command?'commandExecution':method.includes('/plan/')?'plan':'agentMessage',id:p.itemId};
            turn.items.push(item);
          }
          if (command) item.aggregatedOutput = ((item.aggregatedOutput || '') + p.delta).slice(-80000);
          else item.text = (item.text || '') + p.delta;
          this.change('stream',t.id);
          return;
        }
        case 'error':
          if (!p.willRetry) t.error = p.error?.message || 'Turn failed.';
          break;
        default: return;
      }
      this.change('thread',t.id);
    }
    reply(id, result) {
      if (!this.requests.has(id)) return;
      this.post({type:'rpc',request:{id,result}});
      this.requests.delete(id);
      this.change('request');
    }
    upsert(values) {
      const {turns,...meta} = values;
      const t = this.threads.get(values.id) || {id:values.id,turns:[],draft:'',older:null};
      const spawn = meta.source?.subagent?.thread_spawn;
      if (spawn) {
        meta.parentThreadId ||= spawn.parent_thread_id;
        meta.agentPath ||= spawn.agent_path;
        meta.agentNickname ||= spawn.agent_nickname;
      }
      if (t.running && meta.status?.type === 'notLoaded') delete meta.status;
      if (meta.status?.type === 'notLoaded') t.attached=false;
      if (!meta.preview && t.preview) delete meta.preview;
      Object.assign(t,meta,{provider:this.provider});
      this.threads.set(t.id,t);
      return t;
    }
    turn(t,id) {
      let turn = t.turns.find(v => v.id === id);
      if (!turn) {
        turn = {id,startedAt:now(),items:[],status:'inProgress'};
        t.turns.push(turn);
      }
      return turn;
    }
    begin(t,turn) {
      t.historyUnavailable=false;
      t.historyError='';
      // A fast turn can finish before the original turn/start response arrives.
      const existing = this.turn(t,turn.id);
      if (terminalState[existing.status]) return;
      for (const item of cleanTurn(turn).items) addItem(existing,item);
      Object.assign(existing,turn,{items:existing.items});
      t.running = turn.id;
      t.remote = false;
      t.observed = null;
      t.localEnd = 0;
      t.updatedAt = now();
      t.status = {type:'active'};
      t.agentState = 'working';
      t.agentStart = turn.startedAt || now();
      t.agentEnd = null;
      t.error = '';
    }
    trackAgents(parent,item,history = false) {
      if (!['collabAgentToolCall','subAgentActivity'].includes(item.type)) return;
      const ids = new Set([...(item.receiverThreadIds || []),...Object.keys(item.agentsStates || {})]);
      if (item.agentThreadId) ids.add(item.agentThreadId);
      for (const id of ids) {
        if (!id || id === parent.id) continue;
        const known = this.threads.get(id);
        if (known && !known.parentThreadId) continue;
        if (known?.parentThreadId && known.parentThreadId !== parent.id) continue;
        const t = known || this.upsert({id,parentThreadId:parent.id,cwd:parent.cwd});
        if (item.agentPath) t.agentPath = item.agentPath;
        const timestamp = Math.floor((item.startedAtMs || item.completedAtMs || 0)/1000);
        if (history && (t.running || t.syncedAt || (t.agentStart && timestamp && timestamp < t.agentStart))) continue;
        const state = item.agentsStates?.[id];
        if (item.prompt && ['spawnAgent','followupTask','sendInput'].includes(item.tool)) t.assignment = item.prompt;
        if (item.kind === 'started' || ['spawnAgent','followupTask','resumeAgent'].includes(item.tool)) {
          t.agentStart = timestamp || (history ? undefined : now());
          t.agentState = history ? 'unknown' : 'working';
          t.agentEnd = null;
        }
        if (state?.status) t.agentState = agentState[state.status] || 'unknown';
        if (state?.message) t.result = state.message;
        if (item.kind === 'completed') t.agentState = 'done';
        if (item.kind === 'interrupted') t.agentState = 'stopped';
        if (['stopped','done','failed'].includes(t.agentState)) t.agentEnd = timestamp || (history ? undefined : now());
      }
    }
    state(t) {
      if (!t) return 'idle';
      if ([...this.requests.values()].some(r=>r.params.threadId===t.id) ||
          t.status?.activeFlags?.some(f => f === 'waitingOnApproval' || f === 'waitingOnUserInput')) return 'waiting';
      if (t.status?.type === 'systemError') return 'failed';
      if (t.running || t.status?.type === 'active' || t.remote || t.sending) return 'working';
      return t.agentState || terminalState[last(t.turns)?.status] || 'idle';
    }
    children(parentId) {
      return [...this.threads.values()].filter(t => t.parentThreadId === parentId)
        .sort((a,b) => (a.createdAt || a.agentStart || 0) - (b.createdAt || b.agentStart || 0));
    }
    async refreshAccount() {
      try {
        const {account,requiresOpenaiAuth} = await this.rpc('account/read',{refreshToken:false});
        this.plan=account?.planType||account?.type;
        this.needsLogin = !!requiresOpenaiAuth && !account;
        this.change('account');
      } catch { this.needsLogin=false; }
    }
    observe(samples) {
      let changed=false;
      for (const sample of samples) {
        const t=this.threads.get(sample.id);
        if (!t || t.sending || t.running) continue;
        const before=t.observed;
        const fresh=now()-sample.modified<1800;
        if (before?.bytes===sample.bytes && before?.modified===sample.modified && (!t.remote || fresh)) continue;
        // Large output can push the last start outside the bounded file tail.
        if (!sample.state && before?.state==='working' && sample.bytes>before.bytes) {
          sample.state='working';
          sample.at=before.at;
        }
        t.observed=sample;
        if (sample.context && !t.localEnd) t.usage=sample.context;
        if (sample.state && (!t.localEnd || sample.at>t.localEnd+1)) {
          // A crashed client can leave a start with no matching end. Do not
          // indefinitely lock a session on the basis of a stale local file.
          t.remote=sample.state==='working' && fresh;
          if (t.remote) t.agentStart=Math.floor(sample.at);
          else if(sample.state==='working' && t.agentState==='working')t.agentState='unknown';
          else if (sample.state!=='working') {
            if (before && before.state==='working') t.agentState=sample.state;
            t.agentEnd=sample.at;
          }
          if (t.remote || before?.state==='working' || before?.bytes && before.bytes!==sample.bytes)t.changedOnDisk=true;
        }
        changed=true;
      }
      if(changed)this.change('observation');
    }
    async refreshUsage() {
      if (!this.connected || this.readingUsage) return;
      this.readingUsage = true;
      try {
        this.limits = await this.rpc('account/rateLimits/read',{excludeResetCreditDetails:true});
        this.usageAt = now();
        this.limitError = '';
      } catch(e) { this.limitError = e.message; }
      finally { this.readingUsage = false; this.change('usage'); }
    }
    async search(query) {
      if (!this.connected || !query) return;
      const response=await this.rpc('thread/list',{searchTerm:query,limit:60,sortKey:'updated_at',sourceKinds:['cli','vscode','appServer']});
      for (const row of response.data) this.upsert(row);
      this.change('search');
    }
    async list(older = false) {
      if (!this.connected || this.polling) return;
      this.polling = true;
      try {
        const resp = await this.rpc('thread/list',{limit:60,sortKey:'updated_at',
          sourceKinds:['cli','vscode','appServer'],cursor:older?this.cursor:null});
        for (const t of resp.data) this.upsert(t);
        if (older || !this.paged) this.cursor = resp.nextCursor;
        if (older) this.paged = true;
        this.listError = '';
        this.listed = true;
        this.change('list');
        const sub = await this.rpc('thread/list',{limit:100,sortKey:'updated_at',sourceKinds:['subAgentThreadSpawn']});
        for (const t of sub.data) if (t.parentThreadId || t.source?.subagent?.thread_spawn) this.upsert(t);
        this.change('agents');
      } catch(e) { this.listError = e.message; this.listed = true; this.change('list'); }
      finally { this.polling = false; }
    }
    // True once this agent's sessions are known, or known to be unavailable.
    get settled() { return this.connected ? !!this.listed : !this.connecting; }
    async releaseIdle(t) {
      // Unsubscribe only this connection. Codex controls the grace period
      // and keeps the thread loaded if another subscriber still needs it.
      if(!this.connected || !t?.attached || t.sending || t.branching || t.running ||
         t.remote || t.status?.type==='active' || t.ephemeral ||
         [...this.requests.values()].some(r=>r.params.threadId===t.id))return;
      // A quick return to the chat must resume even while the reply is in flight.
      t.attached=false;
      t.changedOnDisk=true;
      try { await this.rpc('thread/unsubscribe',{threadId:t.id}); }
      catch { /* A future resume is safe even if unsubscribe was unavailable. */ }
    }
    async readPage(t,older) {
      try {
        return await this.rpc('thread/turns/list',{threadId:t.id,limit:t.parentThreadId ? 1 : 8,
          sortDirection:'desc',itemsView:'full',cursor:older?t.older:null});
      } catch(error) {
        if(older || !unloaded(error) || t.running || !this.connected)throw error;
        // Reading history must never claim the writer just by selecting a chat.
        // A full read returns chronological turns, unlike the descending page.
        const {thread}=await this.rpc('thread/read',{threadId:t.id,includeTurns:true});
        if(thread?.id!==t.id || !Array.isArray(thread.turns))throw error;
        return {data:thread.turns.slice().reverse(),nextCursor:null,completeHistory:true};
      }
    }
    async history(t,{older = false, quiet = false} = {}) {
      if (!t || t.loading || !this.connected || t.local) return;
      t.loading = true;
      if (!quiet) this.change('loading',t.id);
      try {
        const page = await this.readPage(t,older);
        if (!older && t.running) return;
        const chronological = page.data.slice().reverse();
        mergeTurns(t,chronological,older);
        // Refreshing the newest page preserves the oldest loaded boundary.
        // A complete read supersedes that boundary, even after an earlier sync.
        if (page.completeHistory || older || !t.syncedAt) t.older = page.nextCursor;
        for (const turn of chronological) for (const item of turn.items || []) this.trackAgents(t,item,true);
        const latest = last(t.turns);
        if (!older && latest && !t.running) {
          const liveFile=t.observed?.state==='working' && now()-t.observed.modified<1800 &&
            t.observed.at >= (latest.startedAt || 0) && !t.localEnd;
          t.remote = latest.status === 'inProgress' || !!liveFile;
          t.agentState = terminalState[latest.status] || (t.remote ? 'working' : 'idle');
          if (t.parentThreadId) {
            const assignment = latest.items.find(i=>i.type==='userMessage');
            if (assignment && !t.assignment) t.assignment = userText(assignment);
          }
        }
        t.syncedAt = now();
        t.changedOnDisk=false;
        t.historyError = '';
        t.historyUnavailable=false;
      } catch(e) {
        if (!older && t.running)return;
        if (!quiet || !t.turns.length) {
          const missing=noHistory(e);
          t.historyUnavailable=!older && !t.turns.length && missing;
          t.historyError=!missing ? e.message : t.historyUnavailable ? '' :
            this.name+' could not refresh this chat. Showing the messages already loaded.';
        }
      } finally { t.loading = false; this.change('history',t.id); }
    }
    targetTurn(t) {
      if (t.running) return t.running;
      // Only steer a turn explicitly identified by the shared daemon. File
      // timestamps alone cannot identify a safe recipient for a follow-up.
      const latest=last(t.turns || []);
      if (this.shared && t.status?.type==='active' && latest?.status==='inProgress') return latest.id;
      return null;
    }
    settings(t,settings={}) {
      t.model=settings.model||t.model;
      if('reasoningEffort' in settings||'effort' in settings)t.reasoningEffort=settings.reasoningEffort??settings.effort??null;
      if(settings.collaborationMode?.mode)t.mode=settings.collaborationMode.mode;
      if(settings.sandbox || settings.sandboxPolicy)t.sandbox=(settings.sandbox||settings.sandboxPolicy).type;
      if(settings.approvalPolicy)t.approval=typeof settings.approvalPolicy==='string'?settings.approvalPolicy:'granular';
      if('serviceTier' in settings)t.serviceTier=settings.serviceTier;
    }
    async branch(source) {
      if (!this.connected || source.local || source.sending || source.branching) {
        throw new Error('This conversation is not available for branching.');
      }
      source.branching=true;
      this.change('thread',source.id);
      try {
        // Fork only on an explicit user action. No turn/start or implicit retry.
        const result=await this.rpc('thread/fork',{threadId:source.id,excludeTurns:true});
        if (!result.thread?.id || result.thread.id===source.id) throw new Error(this.name+' did not create a separate thread.');
        const copy=this.upsert(result.thread);
        copy.attached=true;
        this.settings(copy,result);
        copy.nextSettings=source.nextSettings&&{...source.nextSettings};
        copy.preview ||= source.preview;
        copy.branchTitle=title(source);
        await this.history(copy);
        return copy;
      } finally {
        source.branching=false;
        this.change('thread',source.id);
      }
    }
    async send(t,text,onCreated,options={}) {
      const {operation,input=[{type:'text',text,text_elements:[]}]}=options;
      if (!this.connected || t.sending || (!text.trim()&&!operation)) return;
      const originalTurn=this.targetTurn(t);
      if (originalTurn && (operation || options.mode)) throw new Error('Wait for this turn to finish before using that command.');
      if ((t.remote || t.status?.type==='active') && !originalTurn) throw new Error('This session is running in another client. Wait for it to finish before sending.');
      t.sending = true;
      t.writerConflict = false;
      t.branchError = '';
      t.error = '';
      this.change('thread',t.id);
      try {
        if (t.local) {
          const result = await this.rpc('thread/start',{cwd:t.cwd,...(t.nextSettings?.model?{model:t.nextSettings.model}:{})});
          const old = t;
          old.sending = false;
          t = this.upsert(result.thread);
          t.preview ||= text;
          this.settings(t,result);
          t.nextSettings=old.nextSettings;
          t.attached = true;
          t.sending = true;
          onCreated?.(old,t);
          if(old.name){
            await this.rpc('thread/name/set',{threadId:t.id,name:old.name});
            t.name=old.name;
          }
        } else if (!t.attached) {
          const result = await this.rpc('thread/resume',{threadId:t.id,excludeTurns:true});
          if(result.thread?.id!==t.id)throw new Error(this.name+' did not reopen the selected chat.');
          t.writerConflict=false;
          this.upsert(result.thread);
          this.settings(t,result);
          t.attached = true;
        }
        if(!this.targetTurn(t) && t.status?.type==='active') throw new Error('This session has become active. Refresh before sending.');
        if (originalTurn !== this.targetTurn(t)) throw new Error('The previous turn ended. Send again to start a new turn.');
        if (operation) {
          const threadId=t.id;
          switch(operation) {
            case 'compact': await this.rpc('thread/compact/start',{threadId});break;
            case 'review': {
              const result=await this.rpc('review/start',{threadId,target:options.target,delivery:'inline'});
              this.begin(t,result.turn);
              break;
            }
            case 'shell': await this.rpc('thread/shellCommand',{threadId,command:text});break;
            case 'goal': {
              const result=await this.rpc('thread/goal/set',{threadId,origin:'user',...options.goal});
              t.goal=result.goal;break;
            }
            case 'clearGoal': await this.rpc('thread/goal/clear',{threadId,origin:'user'});t.goal=null;break;
            default: throw new Error('Unknown session command.');
          }
          return t;
        }
        t.sendingText = text;
        this.change('thread',t.id);
        if (originalTurn) {
          await this.rpc('turn/steer',{threadId:t.id,expectedTurnId:originalTurn,input});
        } else {
          const staged=t.nextSettings;
          const {model,effort,mode,...extra}=staged||{};
          const request={threadId:t.id,input,...extra};
          const requestedMode=options.mode || mode || (model && t.mode==='plan'?'plan':null);
          if(requestedMode){
            if(!model&&!t.model&&this.provider==='codex')throw Error('Choose a model with /model before switching modes.');
            request.collaborationMode={mode:requestedMode,settings:{
              model:model||t.model,reasoning_effort:effort??t.reasoningEffort??null,developer_instructions:null}};
          } else {
            if(model)request.model=model;
            if(effort)request.effort=effort;
          }
          const {turn} = await this.rpc('turn/start',request);
          if(staged===t.nextSettings)t.nextSettings=undefined;
          if(model)t.model=model;
          if(effort)t.reasoningEffort=effort;
          if('serviceTier' in extra)t.serviceTier=extra.serviceTier;
          if(requestedMode)t.mode=requestedMode;
          this.begin(t,turn);
        }
      } catch(e) {
        // Never replay a failed send. A later explicit retry must reattach.
        t.sendingText='';
        if(/already has an active writer/i.test(e.message)){
          t.attached=false;
          t.writerConflict=true;
          e=Object.assign(new Error('Another '+this.name+' process owns this chat. Your message was not sent.'),{code:'writerConflict'});
        }else if(noHistory(e)){
          t.attached=false;
          if(!t.turns.length)t.historyUnavailable=true;
          e=new Error(this.name+' could not reopen this chat. Your draft is still here.');
        }
        t.error=e.message;
        throw e;
      }
      finally { t.sending = false; this.change('thread',t.id); }
      return t;
    }
    async interrupt(t) {
      if (t?.running) return this.rpc('turn/interrupt',{threadId:t.id,turnId:t.running});
    }
  }
  globalThis.Watch = {Client,agentName,title,compact,basename,activity,itemDescription,userText,now,last,windows,contextPercent,countdown,mergeLimits};
})();

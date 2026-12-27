'use strict';
// One shared time axis for the latest known run of each agent. Timestamps
// are in seconds. Missing history must not look like time spent working.
globalThis.AgentPanel = class AgentPanel {
  static states={working:'Working',idle:'Idle',done:'Done',stopped:'Stopped',
    failed:'Failed',waiting:'Needs input',unknown:'Last seen'};

  static nameOf(t,index){
    return index===0?Watch.agentName(t):Watch.compact(t.agentNickname||
      Watch.basename(t.agentPath||t.agentRole||'Agent '+index));
  }
  static duration(seconds){
    const s=Math.floor(seconds),pair=n=>String(n).padStart(2,'0');
    return (s>=3600?Math.floor(s/3600)+':'+pair(Math.floor(s/60)%60):Math.floor(s/60))+':'+pair(s%60);
  }
  static run(t,state){
    const turn=Watch.last(t.turns);
    const live=state==='working'||state==='waiting';
    // During a follow-up the status can change before the new turn arrives.
    // Neither the previous turn nor thread creation is a valid start time.
    const start=Math.max(turn?.startedAt||0,t.agentStart||0);
    if(live&&turn?.completedAt>=start)return {live,start:null,end:null};
    const end=turn?.completedAt>=start?turn.completedAt:t.agentEnd;
    return {live,start,end};
  }
  static scale(rows,now){
    const spans=rows.map(({start,end,live})=>{
      const stop=live?now:end;
      return start>0&&Number.isFinite(start)&&Number.isFinite(stop)&&stop>=start
        ? {start,stop,seconds:stop-start}:null;
    });
    const timed=spans.filter(Boolean);
    if(!timed.length)return {spans,total:0};
    const first=Math.min(...timed.map(s=>s.start));
    const total=Math.max(...timed.map(s=>s.stop))-first;
    for(const s of timed){
      s.offset=(s.start-first)/(total||1);
      s.width=s.seconds/(total||1);
      s.limit=(s.stop-first)/(total||1);
    }
    return {spans,total};
  }

  constructor(panel,clientFor,icon,inspect){
    this.el=WatchUI.el;
    this.clientFor=clientFor;
    this.icon=icon;
    this.inspect=inspect;
    this.list=panel.querySelector('#agents');
    this.body=panel.querySelector('#inspector');
    this.ruler=panel.querySelector('#ruler');
    this.count=document.querySelector('#headCount');
    this.rows=[];
    for(let i=0;i<5;i++){
      const label=this.el('span');
      label.setAttribute('aria-hidden','true');
      this.ruler.append(label);
    }
    this.probe=this.el('output');
    this.probe.hidden=true;
    this.ruler.append(this.probe);
    const timeline=this.list.parentElement;
    timeline.onpointermove=e=>{
      if(this.ruler.hidden)return;
      if(!e.target.closest('#ruler,.run-track')){
        if(this.position!=null)this.seek(null);
        return;
      }
      const bounds=this.ruler.getBoundingClientRect();
      if(!bounds.width)return;
      this.seek(Math.min(1,Math.max(0,(e.clientX-bounds.left)/bounds.width)));
    };
    timeline.onpointerleave=()=>this.seek(null);
    timeline.onfocusout=e=>{if(!timeline.contains(e.relatedTarget))this.seek(null);};
    this.list.onkeydown=e=>{
      const i=this.rows.findIndex(row=>row.button===e.target);
      if(i<0||e.altKey||e.ctrlKey||e.metaKey)return;
      if(e.key==='Escape'){this.seek(null);return;}
      if(['ArrowRight','ArrowLeft'].includes(e.key)&&!this.ruler.hidden){
        e.preventDefault();
        const step=e.key==='ArrowRight'?1:-1;
        const pos=this.position??(step===1?0:1);
        this.seek(Math.min(1,Math.max(0,pos+step/Math.min(this.total,100))));
        return;
      }
      const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:this.rows.length-1}[e.key];
      if(next==null)return;
      e.preventDefault();
      this.rows[next]?.button.focus();
    };
  }
  reveal(){
    this.list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  }
  render(parent,id){
    const client=this.client=this.clientFor(parent);
    const previouslyUntimed=this.ruler.hidden;
    const team=[parent,...client.children(parent.id)];
    const current=team.find(t=>t.id===id)||parent;
    const previous=new Map(this.rows.map(row=>[row.t,row]));
    this.rows=team.map((t,i)=>{
      const row=previous.get(t)||this.createRow(t);
      const state=client.state(t);
      Object.assign(row,AgentPanel.run(t,state));
      row.name=AgentPanel.nameOf(t,i);
      row.tone=i%6;
      row.button.dataset.tone=row.tone;
      row.button.setAttribute('aria-pressed',t===current);
      row.button.className='agent '+state;
      row.button.title=[row.name,t.agentRole,t.agentPath].filter(Boolean).join(' · ');
      row.label.textContent=row.name;
      row.lead.hidden=i!==0;
      if(state!==row.state){
        row.state=state;
        row.status.replaceChildren(this.icon(state==='unknown'?'idle':state),AgentPanel.states[state]);
      }
      // Reuse buttons across polls so keyboard focus and scroll survive.
      if(this.list.children[i]!==row.button)this.list.insertBefore(row.button,this.list.children[i]||null);
      return row;
    });
    while(this.list.children.length>team.length)this.list.lastChild.remove();
    const working=this.rows.filter(r=>r.live).length;
    this.count.textContent=working?working+' active':team.length>1?team.length+' total':'';
    this.tick(true);
    if(previouslyUntimed&&!this.ruler.hidden&&this.list.contains(document.activeElement)){
      document.activeElement.scrollIntoView({block:'nearest'});
    }
    this.details(this.rows.find(r=>r.t===current));
    if(this.parent!==parent){
      this.list.parentElement.scrollTop=0;
      this.seek(null);
      this.parent=parent;
    }
  }
  createRow(t){
    const {el}=this;
    const button=el('button','agent'),label=el('span','row-title'),lead=el('span','lead','Lead');
    const line=el('span','line'),status=el('span','status'),duration=el('span','elapsed');
    const track=el('span','run-track'),bar=el('span','run-bar');
    button.onclick=()=>this.inspect(t);
    button.setAttribute('aria-controls','inspector');
    button.setAttribute('aria-describedby','agentKeys');
    line.append(label,lead,el('span','grow'),status,duration);
    track.setAttribute('aria-hidden','true');
    track.append(bar);
    button.append(line,track);
    return {t,button,label,lead,status,duration,track,bar};
  }
  tick(force=false){
    if(!force&&!this.rows.some(row=>row.live))return;
    const {spans,total}=AgentPanel.scale(this.rows,Watch.now());
    this.total=total;
    this.spans=spans;
    this.ruler.hidden=!total;
    this.ruler.classList.toggle('compact',total<4||total>=3600);
    if(total)this.ruler.querySelectorAll('span').forEach((label,i)=>{
      label.textContent=AgentPanel.duration(Math.round(total*i/4));
    });
    this.rows.forEach(({duration,track,bar},i)=>{
      const s=spans[i];
      duration.textContent=s?AgentPanel.duration(s.seconds):'';
      duration.hidden=!s;
      // Reserve a lane while delayed history loads so a focused row cannot
      // move below the scrollport as other agents acquire their timestamps.
      track.hidden=!total;
      track.style.visibility=s?'':'hidden';
      if(s&&total){
        bar.style.left='min('+s.offset*100+'%, calc(100% - 2px))';
        bar.style.width=s.width*100+'%';
      }
    });
    if(this.position!=null)this.seek(total?this.position:null);
  }

  // The cursor moves on one scale across all rows, including scrolled runs.
  seek(position){
    this.position=position;
    this.probe.hidden=position==null;
    this.list.classList.toggle('comparing',position!=null);
    if(position==null)return;
    let count=0;
    const seconds=Math.round(position*this.total);
    const percent=position*100+'%';
    this.list.style.setProperty('--cursor',percent);
    this.spans.forEach((span,i)=>{
      const here=span&&span.offset<=seconds/this.total&&seconds/this.total<=span.limit;
      if(here)count++;
      this.rows[i].track.classList.toggle('overlap',!!here);
    });
    this.probe.style.left='clamp(64px,'+percent+',100% - 64px)';
    this.probe.textContent=AgentPanel.duration(seconds)+' · '+count+(count===1?' agent':' agents');
  }

  details(row){
    const {el,body}=this,{t,name,tone}=row;
    const {tools,msg,files}=Watch.activity(t);
    const turn=Watch.last(t.turns);
    const request=turn?.items.find(i=>i.type==='userMessage');
    const task=t.sendingText||(request&&Watch.userText(request))||t.assignment||t.preview;
    const response=msg||(!row.live&&t.result);
    const actions=tools.map(item=>({
      label:Watch.itemDescription(item),type:item.type,duration:item.durationMs,
      failed:item.status==='failed'||!!item.exitCode
    }));
    const error=t.historyError||(t.historyUnavailable?'No saved activity for this agent.':'');
    const role=t.parentThreadId?t.agentRole||t.agentPath||'Subagent':'Lead agent';
    // Leave the inspector alone when other agents are streaming.
    const key=JSON.stringify([t.id,name,tone,role,row.live,task,response,actions,files,error]);
    if(key===this.key)return;
    this.key=key;
    const same=body.dataset.agent===t.id;
    if(!same||!files.length)this.filesSelected=false;
    const open=new Set(same?Array.from(body.querySelectorAll('details[open]'),d=>d.dataset.key):[]);
    const focus=same&&body.contains(document.activeElement)?document.activeElement.dataset.key:null;
    const scroll=same?body.scrollTop:0;
    body.dataset.agent=t.id;
    body.dataset.tone=tone;
    const header=el('div','line identity');
    const title=el('h2','',name);
    title.prepend(el('i','agent-key'));
    header.append(title,el('span','ellipsis',role));
    header.lastChild.title=role;
    body.replaceChildren(header);
    if(t.local){
      body.append(el('p','note','Send a prompt to see live activity. When '+Watch.agentName(t)+' delegates work, each subagent appears on the same timeline.'));
      return;
    }
    const block=(label,text,markdown=false)=>{
      const section=el('div','agent-text');
      section.append(el('h3','',label));
      const content=markdown?WatchUI.markdown(text,this.client.post):el('p','',text);
      if(text.length>300||text.split('\n').length>5){
        const details=el('details');
        // Keep the same disclosure when “Latest message” becomes “Response”.
        const key=markdown?'Response':label;
        details.dataset.key=key;
        const preview=Watch.compact(markdown?content.firstChild?.textContent:text);
        const summary=el('summary');
        const excerpt=el('span','',preview.slice(0,160)+(preview.length>160?'…':''));
        summary.append(excerpt,el('span','more','Show more'),el('span','less','Show less'));
        summary.dataset.key=key;
        details.append(summary,content);
        details.open=open.has(key);
        section.append(details);
      }else section.append(content);
      body.append(section);
    };
    if(task)block('Task',task);
    if(response)block(row.live?'Latest message':'Response',response,true);
    if(error)body.append(el('p','note',error));
    if(actions.length)this.breakdown(actions,files);
    else if(!task&&!response&&!error)body.append(el('p','note','No activity recorded yet.'));
    body.scrollTop=scroll;
    if(focus)Array.from(body.querySelectorAll('summary,button')).find(e=>e.dataset.key===focus)?.focus({preventScroll:true});
  }

  breakdown(actions,files){
    const {el,body}=this;
    const tabs=el('div','line breakdown'),log=el('div','agent-log');
    const activity=el('button','','Activity'),changes=el('button','','Files');
    const show=changed=>{
      this.filesSelected=changed;
      activity.setAttribute('aria-pressed',!changed);
      changes.setAttribute('aria-pressed',changed);
      log.replaceChildren();
      if(changed){
        for(const path of files){
          const line=el('div','event');
          line.append(this.icon('changes'),el('span','',path));
          log.append(line);
        }
      }else{
        for(const action of actions.slice().reverse()){
          const line=el('div','event');
          const type={commandExecution:'terminal',fileChange:'changes',webSearch:'globe',
            collabAgentToolCall:'agents',subAgentActivity:'agents'}[action.type]||'clock';
          line.append(this.icon(type),el('span','',action.label));
          if(action.failed)line.append(el('span','failed','Failed'));
          else if(Number.isFinite(action.duration))line.append(el('span','tiny',action.duration<1000?Math.round(action.duration)+'ms':(action.duration/1000).toFixed(1)+'s'));
          log.append(line);
        }
      }
    };
    activity.dataset.key='activity';changes.dataset.key='files';
    activity.append(el('span','',actions.length));
    changes.append(el('span','',files.length));
    changes.disabled=!files.length;
    activity.onclick=()=>show(false);
    changes.onclick=()=>show(true);
    tabs.append(activity,changes);
    body.append(tabs,log);
    show(this.filesSelected);
  }
};

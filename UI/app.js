'use strict';
(() => {
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const {el,Transcript}=WatchUI;
const {Client,now,activity,title,compact,basename,countdown,windows,contextPercent,last}=Watch;
const paths={
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  write:'M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M9 15l1-4 9-9 3 3-9 9z',
  attach:'M20 11 11 20a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
  group:'M3 5h6l2 2h10v12H3zM7 11h10m-10 4h6',
  left:'M3 4h18v16H3zM9 4v16m-4-12h2m-2 4h2',
  right:'M3 4h18v16H3zM15 4v16m2-12h2m-2 4h2',
  terminal:'M3 4h18v16H3zM6 9l3 3-3 3m6 0h5',
  refresh:'M4 12a8 8 0 1 0 2-5L3 10m0-6v6h6',
  plus:'M5 12h14M12 5v14',search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5',
  folder:'M2 5h8l3 3h9v11H2z',office:'M3 4h18v13H3zM12 17v4m-4 0h8',
  send:'M12 19V5m-6 6 6-6 6 6',prompt:'M4 5l7 7-7 7m8 0h9',
  split:'M3 4h18v16H3zM12 4v16',below:'M3 4h18v16H3zM3 12h18',
  expand:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',down:'M6 9l6 6 6-6',up:'M6 15l6-6 6 6',
  next:'M9 6l6 6-6 6',prev:'M15 6l-6 6 6 6',close:'M6 6l12 12m0-12L6 18',
  pause:'M9 5v14m6-14v14',play:'M6 4l13 8-13 8z',
  branch:'M6 3v13m0 0a3 3 0 1 0 .1 0M18 9a3 3 0 1 1 .1 0M6 16c0-5 12 0 12-7'
};
function icon(key) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const shape=document.createElementNS(svg.namespaceURI,'path');
  for(const [name,val] of Object.entries({d:paths[key],fill:'none',stroke:'currentColor','stroke-width':'1.65','stroke-linecap':'round','stroke-linejoin':'round'}))shape.setAttribute(name,val);
  svg.append(shape);return svg;
}
for(const target of $$('[data-icon]')){
  target.append(icon(target.dataset.icon));
  if(target.title)target.setAttribute('aria-label',target.title);
}
const post=event=>window.webkit.messageHandlers.agentWatch.postMessage(event);
let home='',seq=0,selected,agentId,page=0,layout={nav:268,office:0,shell:43,font:14,paused:false};
let historySearch=false,findIndex=-1,findNodes=[],requestId=null,refreshFrame=0,lastUI=0,allDirty=true;
let autoOpen=true,autoScroll=true,searchTimer,agentSignature='',lastQuotaReset=0,tryingShared=false;
const closedProjects=new Set(),local=new Map();
const client=new Client(post,onChange);
const office=createOffice($('#room'));
const feed=$('#feed'),draft=$('#draft');
const portrait=i=>{ const c=el('canvas','face');c.setAttribute('aria-hidden','true');office.portrait(c,i);return c; };
const transcript=new Transcript(feed,post,icon);
const btn=(label,action,css='')=>{const b=el('button',css,label);b.onclick=action;return b;};
const shell=new Shells($('#terminals'),post,layout.font,(visible,max)=>{
  $('#console').hidden=!visible;$('#shellResize').hidden=!visible;
  $('main').classList.toggle('max-shell',visible&&max);
  $('#top [data-action=shell]').setAttribute('aria-pressed',visible);
  if(!visible)draft.focus();
},(title,message)=>new Promise(resolve=>{
  const dialog=$('#confirm');
  dialog.querySelector('h2').textContent=title;
  dialog.querySelector('p').textContent=message;
  dialog.onclose=()=>resolve(dialog.returnValue==='close');
  $('#accept').onclick=()=>dialog.close('close');
  $('#cancel').onclick=()=>dialog.close('cancel');
  dialog.returnValue='';dialog.showModal();
}));
function shortPath(path){return path===home?'~':path?.startsWith(home+'/')?'~'+path.slice(home.length):path||'Choose a project';}
function age(t) {
  if(!t)return '';
  const s=Math.max(0,now()-t);
  return s<60?'now':s<3600?Math.floor(s/60)+'m':s<86400?Math.floor(s/3600)+'h':Math.floor(s/86400)+'d';
}
function elapsed(t) {
  const data=activity(t),state=client.state(t);
  if(!data.start || !data.end&&!['working','waiting'].includes(state))return '';
  const seconds=Math.max(0,(data.end||now())-data.start);
  return seconds>=3600?Math.floor(seconds/3600)+'h '+Math.floor(seconds/60)%60+'m':Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}
function roots() {
  return [...local.values(),...client.threads.values()].filter(t=>!t.parentThreadId)
    .sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
}
function session(id){return local.get(id)||client.threads.get(id);}
function parentOf(t) {
  const seen=new Set();
  while(t?.parentThreadId && !seen.has(t.id)){
    seen.add(t.id);
    const parent=session(t.parentThreadId);if(!parent)break;
    t=parent;
  }
  return t;
}
function newSession(folder='',name='') {
  autoOpen=false;
  const t={id:'draft-'+(++seq),local:true,cwd:folder,name,createdAt:now(),updatedAt:now(),turns:[],draft:''};
  if(selected?.local&&!selected.draft&&!shell.groups.has(selected.id)&&!selected.sending) local.delete(selected.id);
  local.set(t.id,t);
  selectSession(t);
}
function choose() { autoOpen=false;post({type:'project'}); }
function selectSession(t) {
  if(!t)return;
  composer.close();composer.filter=null;
  clearFind();
  if(selected && selected!==t && selected.local&&!selected.draft&&!selected.sending&&!shell.groups.has(selected.id))local.delete(selected.id);
  if(selected) selected.scrollBottom=feed.scrollHeight-feed.scrollTop-feed.clientHeight;
  if(selected!==t)client.releaseIdle(selected);
  selected=t;agentId=t.id;page=0;autoScroll=true;agentSignature='';
  clearTimeout(searchTimer);
  closedProjects.delete(t.cwd);
  $('#query').value='';
  draft.value=t.draft||'';
  resizeDraft();
  shell.select(t.id,t.cwd||home);
  if(!t.local&&!t.running&&(t.changedOnDisk || !t.syncedAt || now()-t.syncedAt>5))client.history(t);
  checkLocal();
  updateChildren();
  render(true);
  if(t.scrollBottom>80)feed.scrollTop=feed.scrollHeight-feed.clientHeight-t.scrollBottom;
  if(!shell.group?.visible)draft.focus();
}
// A stable monogram lets a project keep its identity in both list views.
function projectMark(cwd) {
  const name=basename(cwd);
  const parts=name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const label=parts.length>1?Array.from(parts[0])[0]+Array.from(parts[1])[0]:Array.from(name).slice(0,2).join('');
  const mark=el('span','project-mark',cwd?label.toUpperCase():'–');
  let hash=0;
  for(const letter of name)hash=(hash*31+letter.charCodeAt(0))>>>0;
  mark.dataset.tone=hash%5;
  mark.setAttribute('aria-hidden','true');
  return mark;
}
function sessionRow(t,waiting) {
  const state=waiting?'waiting':client.state(t);
  const row=btn('',()=>{autoOpen=false;selectSession(t)},'session '+state);
  row.dataset.session=t.id;
  row.title=[title(t),shortPath(t.cwd),t.gitInfo?.branch].filter(Boolean).join(' · ');
  row.setAttribute('aria-pressed',t===selected);
  const head=el('span','line meta');
  if(!layout.groupProjects)head.append(projectMark(t.cwd),el('span','ellipsis',basename(t.cwd)));
  const signal=el('span','line signal');
  if(['working','waiting','failed'].includes(state)){
    signal.append(el('i','dot'),state==='waiting'?'Needs input':stateName[state]);
  }else signal.append(age(t.updatedAt));
  if(head.childNodes.length) {
    head.append(signal);
    row.append(head);
  }
  const label=el('span','line');
  label.append(el('span','session-name',title(t)));
  if(layout.groupProjects)label.append(signal);
  row.append(label);
  if(t.gitInfo?.branch){
    const branch=el('span','line meta');
    branch.append(icon('branch'),el('span','ellipsis',t.gitInfo.branch));
    row.append(branch);
  }
  return row;
}
$('#groupProjects').onclick=()=>{
  layout.groupProjects=!layout.groupProjects;
  post({type:'layout',value:layout});
  renderList();
  $('#threadList [aria-pressed=true]')?.scrollIntoView({block:'nearest'});
};
function renderList() {
  const box=$('#threadList'),q=$('#query').value.trim().toLowerCase();
  const matches=roots().filter(t=>!q||[title(t),t.cwd,t.preview,t.gitInfo?.branch].join(' ').toLowerCase().includes(q));
  const pending=new Set([...client.requests.values()].map(r=>parentOf(session(r.params.threadId))?.id));
  $('#groupProjects').setAttribute('aria-pressed',!!layout.groupProjects);
  $('#listTitle').textContent=q?'Search results':layout.groupProjects?'Projects':'Recent sessions';
  const result=document.createDocumentFragment();
  const groups=new Map();
  for (const t of matches) {
    const key=layout.groupProjects?t.cwd:null;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(t);
  }
  for(const [cwd,items] of groups){
    if(layout.groupProjects){
      const folded=closedProjects.has(cwd)&&!q;
      const header=btn('',()=>{
        if(folded)closedProjects.delete(cwd);else closedProjects.add(cwd);
        renderList();
      },'project');
      header.dataset.project=cwd||'';
      header.title=shortPath(cwd);
      header.setAttribute('aria-expanded',!folded);
      header.append(projectMark(cwd),el('span','ellipsis grow',basename(cwd)),icon(folded?'next':'down'));
      result.append(header);
      if(folded)continue;
    }
    for(const t of items)result.append(sessionRow(t,pending.has(t.id)));
  }
  if(!matches.length)result.append(el('div','empty-note',q?'No loaded sessions match.':client.connecting?'Connecting to Codex…':'Choose a project to start a session.'));
  if(client.listError)result.append(el('div','empty-note',client.listError));
  if(client.cursor)result.append(btn('Load older sessions',()=>client.list(true),'tiny'));
  const scroll=box.scrollTop,focus=document.activeElement;
  const key=focus?.dataset.session?'session':'project';
  const id=box.contains(focus)?focus.dataset[key]:undefined;
  box.replaceChildren(result);box.scrollTop=scroll;
  if(id!==undefined)[...box.children].find(row=>row.dataset[key]===id)?.focus({preventScroll:true});
}
function renderUsage() {
  const snap=client.limits;
  const buckets={...snap?.rateLimitsByLimitId};
  if(snap?.rateLimits)buckets[snap.rateLimits.limitId||'codex'] ||= snap.rateLimits;
  const select=$('#buckets');
  const keys=Object.keys(buckets).filter(key=>windows(buckets[key]).length);
  const value=keys.includes(select.value)?select.value:keys.includes('codex')?'codex':keys[0];
  if([...select.options].map(o=>o.value).join(',')!==keys.join(',')){
    select.replaceChildren(...keys.map(k=>new Option(buckets[k].limitName||k,k)));
  }
  select.hidden=keys.length<2;
  if(value)select.value=value;
  const target=$('#limits'),meters=windows(buckets[value]);
  const stale=client.limitError||!client.connected;
  target.replaceChildren();
  $('#usageRefresh').disabled=client.readingUsage||!client.connected;
  if(!meters.length){
    const note=el('div','note',client.limitError?'Usage unavailable. Sign in with Codex or try again.':client.connected?'Waiting for usage data…':'Connect Codex to see usage.');
    note.title=client.limitError||'';
    target.append(note);
  }
  if(snap?.ordinaryUsageAllowed===false)target.append(el('p','warn','Included usage unavailable'));
  for (const meter of meters){
    const row=el('div','meter'+(meter.left<20?' low':''));
    const top=el('div','line',meter.label);
    top.append(el('b','',meter.left+'% left'));
    const track=el('div','track'),fill=el('div');
    fill.style.width=meter.left+'%';track.append(fill);
    const reset=el('div','tiny',countdown(meter.reset));
    if(meter.reset){
      const d=new Date(meter.reset*1000);
      const time=d.toLocaleString(undefined,{weekday:'short',hour:'numeric',minute:'2-digit'});
      reset.title=d.toLocaleString();
      reset.append(el('div','tiny muted',time));
    }
    row.append(top,track,reset);target.append(row);
  }
  if(meters.length && stale)target.append(el('p','note','Last updated '+age(client.usageAt)));
  $('#quota').textContent=meters.length?(stale?'Cached · ':'')+meters[0].left+'% left · '+countdown(meters[0].reset):'';
}
function onChange(kind,id) {
  // If the user left mid-turn, wait for completion before unsubscribing.
  if(kind==='thread' && id!==selected?.id)client.releaseIdle(client.threads.get(id));
  if(kind==='catalog'||kind==='offline'||kind==='ready')composer.catalog.clear();
  if(kind==='offline')composer.close();
  if(selected?.draft||shell.group?.visible)autoOpen=false;
  if(kind==='list'&&autoOpen){
    const recent=roots().find(t=>!t.local);
    if(recent){autoOpen=false;selectSession(recent);}
    else if(client.connected&&!client.listError)newSession();
  }
  if(kind!=='stream'&&selected){
    const kids=client.children(selected.id);
    const live=kids.filter(t=>['working','waiting'].includes(client.state(t)));
    const signature=live.map(t=>t.id).join(',');
    if(signature && signature!==agentSignature){
      const next=live.find(t=>client.state(t)==='waiting')||live.find(t=>!agentSignature.split(',').includes(t.id));
      if(next){
        const nextPage=Math.floor(kids.indexOf(next)/3);
        if(nextPage!==page){page=nextPage;agentId=next.id;}
      }
    }
    agentSignature=signature;
  }
  if (kind==='agents'||kind==='history'&&id===selected?.id)updateChildren();
  if (kind==='request') {
    const req=[...client.requests.values()][0];
    if(req && parentOf(session(req.params.threadId))?.id===selected?.id && $('main').classList.contains('max-shell'))shell.maximize();
  }
  if(kind!=='stream')allDirty=true;
  if (!refreshFrame) refreshFrame=requestAnimationFrame(()=>{
    refreshFrame=0;render(allDirty);allDirty=false;
  });
}
function checkLocal(){
  if(!client.connected||!selected)return;
  const kids=client.children(selected.id);
  const order=[selected,...kids.slice(page*3,page*3+3),...roots().slice(0,20),...kids.slice(-12)];
  const rows=[...new Set(order)].filter(t=>t.path&&!t.running&&!t.sending).map(t=>({id:t.id,path:t.path}));
  if(rows.length)post({type:'activity',rows});
}
function updateChildren(){
  if(!selected || selected.local || !client.connected)return;
  const kids=client.children(selected.id);
  for(const t of kids.slice(page*3,page*3+3)){
    const interval=['working','waiting'].includes(client.state(t))?4:45;
    if(!t.running&&!t.loading&&(t.changedOnDisk||!t.syncedAt||now()-t.syncedAt>=interval))client.history(t,{quiet:true});
  }
}
const stateName={working:'Working',idle:'Idle',done:'Done',stopped:'Stopped',failed:'Failed',waiting:'Needs input',unknown:'Last seen'};
const agentName=(t,slot)=>slot===0?'Codex':compact(t.agentNickname||basename(t.agentPath||t.agentRole||'Agent '+slot));
const agentText=t=>t.assignment||t.preview||'';
const seats=[];
for(const [i,desk] of office.desks.entries()){
  const b=btn('',()=>{if(seats[i])inspect(seats[i])},'desk');
  b.style.left=desk.x/288*100+'%';b.style.top=(desk.y+4)/208*100+'%';b.style.setProperty('--desk',desk.col);
  b.hidden=true;$('#scene').append(b);
}
function inspect(t){agentId=t.id;renderOffice();$('#inspector').scrollIntoView({block:'nearest'});}
function renderOffice() {
  if(!selected)return;
  const kids=client.children(selected.id);
  const pages=Math.max(1,Math.ceil(kids.length/3));
  page=Math.min(page,pages-1);
  $('#pages').hidden=pages<=1;
  $('#page').textContent=(page+1)+' / '+pages;
  $('#backPage').disabled=page===0;
  $('#nextPage').disabled=page===pages-1;
  seats.length=0;
  seats.push(selected,...kids.slice(page*3,page*3+3));
  if(!seats.some(t=>t.id===agentId))agentId=selected.id;
  const busy=[selected,...kids].filter(t=>['working','waiting'].includes(client.state(t))).length;
  $('#headCount').textContent=busy?busy+' active':kids.length?kids.length+' subagent'+(kids.length===1?'':'s'):'Solo';
  const rows=document.createDocumentFragment();
  const specs=[];
  for(const [i,desk] of $$('.desk').entries()){
    const t=seats[i];
    desk.hidden=!t;
    if(!t)continue;
    const current=agentId===t.id;
    const state=client.state(t),info=activity(t);
    const name=agentName(t,i),task=i===0?'Lead agent':compact(t.agentRole||t.agentPath||agentText(t))||'Subagent';
    specs.push({id:t.id,state,recent:info.start && now()-info.start<8});
    desk.title=name+' · '+stateName[state]+' · '+task.slice(0,180);
    desk.setAttribute('aria-label',desk.title);
    desk.setAttribute('aria-pressed',current);
    const label=el('span','nameplate');
    label.append(el('i','dot '+state),el('span','ellipsis',name));
    desk.replaceChildren(label);
    const row=btn('',()=>inspect(t),'agent '+state);
    row.setAttribute('aria-pressed',current);
    const captions=el('span','grow');
    captions.append(el('span','row-title',name),el('span','summary ellipsis',compact(state==='working'&&info.latest||task).slice(0,120)));
    const indicator=el('span','status');
    indicator.append(el('i','dot'),stateName[state]);
    const stamp=el('span','tiny',elapsed(t));
    stamp.dataset.timeId=t.id;
    row.append(portrait(i),captions,indicator,stamp);
    rows.append(row);
  }
  office.update(specs);
  const focused=$('#agents').contains(document.activeElement);
  $('#agents').replaceChildren(rows);
  if(focused)$('#agents [aria-pressed=true]')?.focus({preventScroll:true});
  const t=seats.find(t=>t.id===agentId);
  const body=$('#inspector'),info=activity(t);
  const expanded=body.dataset.agent===t.id && body.querySelector('details')?.open;
  body.dataset.agent=t.id;
  body.replaceChildren();
  if(t.local){
    body.append(el('h3','','Your office'),el('p','','The other desks fill when Codex starts subagents. Ask it to split a task between agents to see them work.'));
    return;
  }
  const heading=el('div','line');
  heading.append(el('h3','','Selected agent'),el('span','grow'),el('span','tiny',info.tools.length+' actions · '+info.files+' files'));
  body.append(heading);
  const summary=agentText(t);
  body.append(el('p','',compact(summary).slice(0,340)||'No task description recorded.'));
  if(info.latest)body.append(el('h3','','Latest activity'),el('p','note',compact(info.latest).slice(0,250)));
  if(info.tools.length||t.result||info.msg||summary.length>340){
    const details=el('details');details.open=expanded;
    details.append(el('summary','','View task and recent activity'));
    const lines=info.tools.slice(-8).map(m=>'› '+Watch.itemDescription(m));
    details.append(el('pre','',[summary,...lines,t.result||info.msg].filter(Boolean).join('\n\n')));
    body.append(details);
  }
  if(t.historyError)body.append(el('p','note',t.historyError));
}
function changePage(delta){page+=delta;agentId=selected?.id;updateChildren();renderOffice();}
$('#nextPage').onclick=()=>changePage(1);
$('#backPage').onclick=()=>changePage(-1);

function pendingHere() {
  const requests=[...client.requests.values()];
  const belongs=r=>parentOf(session(r.params.threadId))?.id===selected?.id;
  return requests.find(belongs)||requests.find(r=>!session(r.params.threadId));
}
function renderRequest(){
  const box=$('#request'),req=pendingHere();
  const count=client.requests.size;
  $('#attention').hidden=count===0;
  $('#attention').textContent=count+' need'+(count===1?'s':'')+' input';
  box.hidden=!req;
  if(!req){requestId=null;box.replaceChildren();return;}
  if(requestId===req.id)return;
  requestId=req.id;
  const {method,id,params:p}=req;
  const owner=session(p.threadId);
  const who=owner?.parentThreadId?agentName(owner,1):title(owner||{});
  const buttons=el('div','line');
  const reply=result=>client.reply(id,result);
  box.replaceChildren(el('strong','',who+' · Input required'));
  if(!owner)box.append(el('p','','Thread '+(p.threadId||'unknown')));
  if(p.reason)box.append(el('p','',p.reason));
  if(method==='item/tool/requestUserInput'){
    const answers=Object.create(null);
    const answerBtn=btn('Submit',()=>{
      const entries=Object.create(null);
      for(const [key,read] of Object.entries(answers)){
        const value=read().trim();
        if(!value)return;
        entries[key]={answers:[value]};
      }
      reply({answers:entries});
    },'primary');
    for(const q of p.questions){
      box.append(el('p','',q.question));
      const field=el('input');field.type=q.isSecret?'password':'text';
      field.placeholder='Type your answer';field.autocomplete='off';
      field.setAttribute('aria-label',q.question);
      const options=el('select');
      if(q.options?.length){
        options.append(new Option('Select an answer',''));
        for(const o of q.options)options.append(new Option([o.label,o.description].filter(Boolean).join(' — '),o.label));
        options.setAttribute('aria-label',q.question);
        box.append(options);
      }
      if(q.isOther||!q.options?.length)box.append(field);
      answers[q.id]=()=>field.value||options.value;
    }
    buttons.append(btn('Skip',()=>reply({answers:{}})),answerBtn);
  } else if(method==='mcpServer/elicitation/request'){
    box.append(el('p','','This connector needs a form or external sign-in. Continue in a supported Codex client.'),el('pre','',p.message||p.serverName));
    buttons.append(btn('Decline',()=>reply({action:'decline',content:null,_meta:null})));
  } else if(method==='item/permissions/requestApproval'){
    box.append(el('p','','Additional permissions requested'),el('pre','',[p.cwd,JSON.stringify(p.permissions,null,2)].join('\n')));
    buttons.append(btn('Decline',()=>reply({permissions:{},scope:'turn'})),
      btn('Allow for this turn',()=>reply({permissions:p.permissions,scope:'turn'}),'primary'));
  } else {
    const item=owner?.turns.find(t=>t.id===p.turnId)?.items.find(i=>i.id===p.itemId);
    const file=method==='item/fileChange/requestApproval';
    const action=file?item?.changes?.map(c=>c.path+'\n'+c.diff).join('\n'):p.command||item?.command;
    box.append(el('p','',file?'Allow file changes?':'Allow command execution?'));
    box.append(el('pre','',[p.cwd||owner?.cwd,p.grantRoot,action,
      p.networkApprovalContext&&JSON.stringify(p.networkApprovalContext)].filter(Boolean).join('\n')));
    buttons.append(btn('Decline',()=>reply({decision:'decline'})));
    if(action || p.networkApprovalContext)buttons.append(btn('Allow once',()=>reply({decision:'accept'}),'primary'));
    else box.append(el('p','','Details missing. This request can only be declined.'));
  }
  box.append(buttons);
}
$('#attention').onclick=()=>{
  const req=[...client.requests.values()][0];
  if(!req)return;
  const thread=parentOf(session(req.params.threadId));
  if(thread)selectSession(thread);
  if($('main').classList.contains('max-shell'))shell.maximize();
  renderRequest();$('#request').scrollTop=0;
};
function welcome(){
  const root=el('div','center'),body=el('div','welcome');
  body.append(portrait(0));
  if(selected.loading||client.connecting)body.append(el('p','','Loading session…'));
  else if(selected.historyUnavailable){
    const source=selected;
    const create=btn('New chat here',()=>{
      if(source!==selected)return;
      newSession(source.cwd);
      selected.nextSettings=source.nextSettings&&{...source.nextSettings};
      composer.set(source.draft||'',source.refs||[]);
      draft.focus();
    });
    create.id='newHere';
    body.append(el('h1','','Chat unavailable'),
      el('p','','Codex could not find a saved transcript. If this chat was just opened elsewhere, try loading it again after the first message. A new chat keeps your draft and project.'),
      btn('Retry loading',()=>client.history(source),'primary'),create);
    if(!client.shared && !source.writerConflict)body.append(btn('Connect to shared Codex',tryShared));
  }
  else if(selected.historyError)body.append(el('p','',selected.historyError),btn('Retry',()=>client.history(selected)));
  else if(selected.sending||selected.running)body.append(el('p','','Starting turn…'));
  else {
    body.append(el('h1','',selected.cwd?'Ready in '+basename(selected.cwd):'Start a session'),
      el('p','',selected.cwd?'Type a prompt below or open a shell in this project.':'Choose a working folder or pick a previous conversation from Sessions.'));
    if(!selected.cwd)body.append(btn('Choose project  ⌘O',choose,'primary'));
    else body.append(btn('Open shell  ⌘J',()=>command('shell')));
  }
  root.append(body);return root;
}
function canSend(t){
  const elsewhere=(t.remote||t.status?.type==='active')&&!client.targetTurn(t);
  return client.connected&&!t.branching&&!t.sending&&!(t.loading&&!t.syncedAt)&&!elsewhere&&!client.needsLogin;
}
function updateComposer(){
  if(!selected)return;
  const steering=client.targetTurn(selected);
  const busyElsewhere=(selected.remote||selected.status?.type==='active')&&!steering;
  const slash=WatchCompletions.parse(draft.value);
  $('#send').disabled=(!canSend(selected)&&!slash)||!draft.value.trim();
  $('#retry').disabled=$('#send').disabled;
  $('#send').title=slash?'Run command':shellText(draft.value)?'Review shell command':steering?'Send follow-up':'Send';
  $('#send').setAttribute('aria-label',$('#send').title);
  const hint=draft.clientWidth<330?'Ask Codex anything…':'Ask anything, @ files, $ skills, / commands';
  draft.placeholder=busyElsewhere?'Session active elsewhere…':!selected.cwd?'Choose a project to send a prompt…':steering?'Send a follow-up…':hint;
}
function render(full=true) {
  if(!selected)return;
  const t=selected;
  if(full){
    const connected=$('#connection');
    connected.className='tiny '+(client.connected?'online':client.connecting?'':'offline');
    connected.replaceChildren(el('i','dot'),client.connected?(client.shared?'Codex · Shared':'Codex · Standalone'):client.connecting?'Connecting':'Offline');
    connected.title=client.shared?'Using the existing local Codex server':'Using a separate Codex server. Chats open in other clients may require a branch.';
    $('#reconnect').hidden=client.connected||client.connecting;
    renderList();renderUsage();renderRequest();
    const active=[...client.threads.values()].filter(t=>t.running).length;
    if(lastUI!==active){lastUI=active;post({type:'running',count:active});}
    $('#total').textContent=active?active+' running':client.children(t.id).length+' subagents';
    $('#subject').textContent=title(t);
    $('#subject').title=title(t);
    $('#projectMark').replaceChildren(projectMark(t.cwd));
    $('#cwd').textContent=basename(t.cwd||'Project');
    $('#cwd').title=shortPath(t.cwd);
    $('#location').replaceChildren(icon('folder'),el('span','ellipsis',shortPath(t.cwd)));
    $('#location').title=t.cwd||'';
    $('#branch').replaceChildren();
    if(t.gitInfo?.branch)$('#branch').append(icon('branch'),el('span','ellipsis',t.gitInfo.branch));
    const percent=contextPercent(t.usage);
    $('#tokens').textContent=percent===null?'':'Context ~'+percent+'%';
    $('#tokens').title='Estimate from the last reported token count and model context window.';
    $('#model').replaceChildren(el('span','ellipsis',WatchCommands.modelLabel(t)),icon('down'));
    $('#mode').hidden=(t.nextSettings?.mode||t.mode)!=='plan';
    $('#writerNotice').hidden=!t.writerConflict;
    $('#writerHelp').textContent=client.shared
      ? 'Your draft is safe. Close this chat in the other client, then retry once it releases the chat. Branching is optional.'
      : 'Your draft is safe. Try shared Codex or close this chat in the other client, then retry. Branching is optional.';
    $('#useShared').hidden=!!client.shared;
    $('#useShared').disabled=!client.connected;
    $('#fork').disabled=!client.connected||t.branching||t.sending;
    $('#fork').textContent=t.branching?'Creating branch…':'Continue in a branch';
    const alert=client.error||(t.writerConflict?t.branchError:t.error)||(t.turns.length&&t.historyError)||(client.needsLogin?'Sign in with “codex login” in the shell (⌘J), then refresh with ⌘R.':'');
    $('#alert').hidden=!alert;
    $('#alert').textContent=alert||'';
    const busy=$('#busy');
    busy.hidden=!t.running&&!t.sending&&!t.remote;
    $('#busy span').textContent=t.remote?(client.targetTurn(t)?'Working · shared turn':'Running in another client'):t.sending?'Sending…':client.state(t)==='waiting'?'Waiting for input':'Working…';
    $('#interrupt').hidden=!t.running;
    updateComposer();
    renderOffice();
  }
  transcript.render(t,target=>client.history(target,{older:true}),welcome,client.connecting?'connecting':client.shared?'shared':'standalone');
  if(autoScroll){feed.scrollTop=feed.scrollHeight;autoScroll=false;}
  $('#jump').hidden=feed.scrollHeight-feed.clientHeight-feed.scrollTop<100;
}
function resizeDraft(){
  draft.style.height='auto';
  draft.style.height=Math.min(160,draft.scrollHeight)+'px';
  updateComposer();
  composer.references();
  composer.layout();
}
function moveToBranch(source,copy) {
  copy.draft=source.draft;copy.refs=source.refs;
  if(selected===source){
    source.draft='';source.refs=[];
    selectSession(copy);
    draft.focus();
  }
}
const composer=new WatchComposer({client,session:()=>selected,resize:resizeDraft,submit,post,
  run:(...args)=>WatchCommands.run(commandHost,...args)});
const commandHost={
  ui:composer,client,session:()=>selected,post,render,command,deliver,newSession,branch:moveToBranch,
  search(query){
    command('search');$('#query').value=query;$('#query').oninput();
  },
  find(query){
    command('find');$('#findText').value=query;$('#findText').oninput();
  },
  inspect(child){
    const kids=client.children(selected.id);
    layout.rightHidden=false;page=Math.max(0,Math.floor(kids.indexOf(child)/3));
    applyLayout();updateChildren();inspect(child);
  }
};
function shellText(text){
  return /^!(?![!\[])/.test(text)?text.slice(1).trim():'';
}
function submit() {
  const text=draft.value;
  if(!selected||!text.trim()||$('#send').disabled)return;
  const slash=WatchCompletions.parse(text);
  if(slash)return composer.run(slash.name,slash.args);
  if(text==='/'){composer.suggest();return;}
  if(text.trim()==='!'){composer.info('Shell command','Type ! followed by a command to review it before running.');return;}
  if(shellText(text))return deliver(shellText(text),{operation:'shell'});
  const prompt=text.startsWith('//')?text.slice(1):text;
  return deliver(prompt,{refs:WatchCompletions.edited(text,prompt,selected.refs)});
}
async function deliver(text,options={}) {
  const original=selected,raw=draft.value||(options.operation==='review'?'/review':''),refs=original.refs||[];
  if(!canSend(original)){composer.info('Session busy','Wait for this session to become available or reconnect to Codex.',true);return;}
  if(!original.cwd){choose();return;}
  if(!text.trim()&&!options.operation)return;
  const input=WatchCompletions.inputs(text,options.refs);
  let target=original;
  composer.set('');autoScroll=true;
  try{
    await client.send(original,text,(old,t)=>{
      t.draft=old.draft;t.refs=old.refs;target=t;
      local.delete(old.id);
      shell.migrate(old.id,t.id);
      if(selected===old){selected=t;agentId=t.id;page=0;}
    },{...options,input});
    if(selected===target&&!draft.value&&composer.panel.hidden){
      if(options.operation==='goal')composer.info('Goal · '+(target.goal?.status||'saved'),target.goal?.objective||'Updated');
      if(options.operation==='clearGoal')composer.info('Goal','Goal cleared.');
      if(options.operation==='compact')composer.info('Compaction','Codex accepted the request to summarize this conversation.');
    }
  }catch(e){
    target.error=e.message;
    const prefix=raw+(raw&&target.draft?'\n':'');
    target.draft=prefix+(target.draft||'');
    target.refs=[...refs,...(target.refs||[]).map(r=>({...r,start:r.start+prefix.length,end:r.end+prefix.length}))];
    if(selected===target)composer.set(target.draft,target.refs);
  }
  render();
}
$('#send').onclick=submit;
$('#retry').onclick=submit;
function tryShared(){
  if(!client.connected || client.shared || !(selected?.writerConflict || selected?.historyUnavailable))return;
  // Switching servers releases every attachment on this connection.
  if(client.requests.size || client.pending.size ||
     [...client.threads.values()].some(t=>t.running || t.sending || t.branching || t.status?.type==='active')){
    composer.info('Codex is busy','Wait for pending requests and active turns to finish before switching servers.',true);
    return;
  }
  selected.branchError='';
  composer.close();
  tryingShared=true;
  client.connected=false;
  client.connecting=true;
  render();
  post({type:'tryShared'});
}
$('#useShared').onclick=tryShared;
$('#fork').onclick=async()=>{
  const source=selected;
  if(!source?.writerConflict||source.branching||source.sending)return;
  source.branchError='';
  try {
    const copy=await client.branch(source);
    // Bring unsent text across, even if the user edited while the fork loaded.
    // Keep the original draft if the user navigated away in the meantime.
    moveToBranch(source,copy);
  } catch(e) { source.branchError='Could not branch. '+e.message; }
  render();
};
$('#interrupt').onclick=async()=>{
  const t=selected;
  try{await client.interrupt(t);}catch(e){
    if(e.message.includes('no active turn')){
      t.running=null;t.status={type:'idle'};client.history(t);
    }else t.error=e.message;
    render();
  }
};
$('#reconnect').onclick=()=>{client.connecting=true;client.error='';render();post({type:'reconnect'});};
$('#usageRefresh').onclick=()=>client.refreshUsage();
$('#buckets').onchange=renderUsage;
$('#query').oninput=()=>{
  renderList();
  clearTimeout(searchTimer);
  const query=$('#query').value.trim();
  if(query.length>1) searchTimer=setTimeout(()=>client.search(query).catch(()=>{}),300);
};
$('#query').onkeydown=e=>{
  if(e.key==='Enter')$('#threadList .session')?.click();
  if(e.key==='Escape'){$('#query').value='';renderList();draft.focus();}
};
feed.onscroll=()=>$('#jump').hidden=feed.scrollHeight-feed.clientHeight-feed.scrollTop<100;
$('#jump').onclick=()=>feed.scrollTop=feed.scrollHeight;

function clearFind(){
  for(const node of findNodes)node.classList.remove('marked');
  findNodes=[];findIndex=-1;$('#finder').hidden=true;
  $('#findText').value='';$('#found').textContent='';
}
function search(reverse,reset){
  const query=$('#findText').value.toLowerCase();
  if(!historySearch){
    $('#found').textContent=shell.find($('#findText').value,reverse)?'Match':'—';
    return;
  }
  if(reset){
    for(const node of findNodes)node.classList.remove('marked');
    findNodes=query?[...feed.children].filter(n=>n.textContent.toLowerCase().includes(query)):[];
    findIndex=-1;
  }
  if(!findNodes.length){$('#found').textContent='0';return;}
  findNodes[findIndex]?.classList.remove('marked');
  findIndex=(findIndex+(reverse?-1:1)+findNodes.length)%findNodes.length;
  const node=findNodes[findIndex];node.classList.add('marked');
  if(node.classList.contains('work'))node.open=true;
  node.scrollIntoView({block:'center'});
  $('#found').textContent=(findIndex+1)+'/'+findNodes.length;
}
$('#findText').oninput=()=>search(false,true);
$('#findText').onkeydown=e=>{
  if(e.key==='Escape')$('#dismiss').click();
  if(e.key==='Enter')search(e.shiftKey,false);
};
$('#next').onclick=()=>search(false,false);
$('#prev').onclick=()=>search(true,false);
$('#dismiss').onclick=()=>{clearFind();if(historySearch)draft.focus();else shell.focus();};

const clamp=(value,min,max)=>Math.min(Math.max(value,min),max);
function applyLayout(save=true) {
  const width=innerWidth;
  const nav=clamp(layout.nav,180,Math.min(390,width*.27));
  const navShown=!layout.leftHidden&&!layout.expanded;
  const officeShown=!layout.rightHidden||layout.expanded;
  const max=width-(navShown?nav:0)-Math.min(374,width*.416)-2;
  const right=clamp(layout.expanded?width*.58:layout.office||width*.315,Math.min(290,max),max);
  const s=document.documentElement.style;
  s.setProperty('--nav',nav+'px');s.setProperty('--office',right+'px');
  s.setProperty('--shell',clamp(layout.shell,20,72)+'%');
  s.setProperty('--font',layout.font+'px');
  document.body.classList.toggle('no-nav',!navShown);
  document.body.classList.toggle('no-office',!officeShown);
  $('#top [data-action=sessions]').setAttribute('aria-pressed',navShown);
  $('#top [data-action=office]').setAttribute('aria-pressed',officeShown);
  $('#motion').replaceChildren(icon(layout.paused?'play':'pause'));
  $('#motion').title=layout.paused?'Resume office animation':'Pause office animation';
  $('#motion').setAttribute('aria-label',$('#motion').title);
  if(shell.font!==layout.font)shell.setFont(layout.font);
  if(save)post({type:'layout',value:layout});
  resizeDraft();
}
$('#motion').onclick=()=>{layout.paused=!layout.paused;applyLayout();};
for (const id of ['navResize','shellResize','officeResize']){
  const h=$('#'+id);
  h.onpointerdown=e=>{
    const rect=$('main').getBoundingClientRect();
    h.setPointerCapture(e.pointerId);h.classList.add('moving');
    h.onpointermove=event=>{
      if(id==='navResize')layout.nav=clamp(event.clientX,180,390);
      else if(id==='officeResize'){layout.expanded=false;layout.office=innerWidth-event.clientX;}
      else layout.shell=clamp((rect.bottom-event.clientY)/rect.height*100,20,72);
      applyLayout(false);
    };
    h.onlostpointercapture=()=>{h.onpointermove=null;h.classList.remove('moving');applyLayout();};
  };
}
function command(action) {
  if($('#confirm').open)return;
  composer.close();
  switch(action){
    case 'choose':choose();return;
    case 'new':newSession(selected?.cwd);return;
    case 'search':
      layout.leftHidden=false;layout.expanded=false;applyLayout();$('#query').focus();$('#query').select();return;
    case 'refresh':
      composer.catalog.clear();
      if(!client.connected&&!client.connecting){$('#reconnect').click();return;}
      client.list();client.refreshAccount();client.refreshUsage();
      if(!selected?.running)client.history(selected);
      return;
    case 'find':
      historySearch=!shell.group?.visible||!document.activeElement.closest('.pty');
      $('#finder').hidden=false;$('#findText').focus();$('#findText').select();return;
    case 'shell': clearFind();shell.toggle();return;
    case 'splitRight':case 'splitBelow':shell.split(action==='splitRight'?'right':'below');return;
    case 'closeShell':if(shell.group?.visible)shell.close();return;
    case 'maximize':shell.maximize();return;
    case 'sessions': layout.leftHidden=!layout.leftHidden&&!layout.expanded;layout.expanded=false;break;
    case 'office': layout.rightHidden=!layout.rightHidden||layout.expanded;layout.expanded=false;break;
    case 'focus':layout.leftHidden=layout.rightHidden=true;layout.expanded=false;break;
    case 'workspace':layout.leftHidden=layout.rightHidden=layout.expanded=false;break;
    case 'expand':layout.expanded=!layout.expanded;layout.rightHidden=false;break;
    case 'larger':case 'smaller':case 'resetFont':
      layout.font=action==='resetFont'?14:clamp(layout.font+(action==='larger'?1:-1),11,23);break;
    default:return;
  }
  applyLayout();
}
for(const b of $$('[data-action]'))b.onclick=()=>command(b.dataset.action);
$('#total').onclick=()=>{layout.rightHidden=false;applyLayout();};
window.addEventListener('resize',()=>applyLayout(false));
window.agentWatchReceive=packet=>{
  switch(packet.type){
    case 'config':
      home=packet.home;layout={...layout,...packet.layout};
      applyLayout(false);
      if(!selected){
        newSession();
        autoOpen=true;
      }
      break;
    case 'connected': {
      const previous=selected;
      if(tryingShared){
        tryingShared=false;
        client.offline('');
      }
      client.initialize(!!packet.shared).then(()=>{
        if(client.connected && previous===selected && selected && !selected.running)client.history(selected,{quiet:true});
      });
      break;
    }
    case 'sharedUnavailable':
      if(tryingShared){
        tryingShared=false;
        client.connected=true;
        client.connecting=false;
        composer.info('Shared Codex unavailable','Your standalone connection is still open. Start the shared Codex server before trying again.',true);
        render();
      }
      break;
    case 'dispatched':client.dispatched(packet.id);break;
    case 'offline':tryingShared=false;client.offline(packet.error);break;
    case 'rpc':client.receive(JSON.parse(packet.line));break;
    case 'activity':client.observe(packet.samples);break;
    case 'bytes':case 'exit':shell.receive(packet);break;
    case 'key':command(packet.command);break;
    case 'project': {
      const old=selected;
      if(old?.local&&!old.cwd&&!shell.groups.has(old.id)) {
        old.cwd=packet.cwd;
        selectSession(old);
      }else newSession(packet.cwd);
      break;
    }
  }
};
let lastRefresh=0;
setInterval(()=>{
  if(document.hidden)return;
  if(!layout.paused&&!layout.rightHidden&&!matchMedia('(prefers-reduced-motion: reduce)').matches)office.draw();
},125);
setInterval(()=>{
  if(document.hidden)return;
  for(const stamp of $$('[data-time-id]')){
    const t=session(stamp.dataset.timeId);
    if(t)stamp.textContent=elapsed(t);
  }
},1000);
setInterval(()=>{
  if(!client.connected||document.hidden)return;
  checkLocal();
  updateChildren();
  if(selected?.remote&&!selected.running&&(!selected.path||selected.changedOnDisk))client.history(selected,{quiet:true});
  const resets=windows(client.limits?.rateLimits).map(w=>w.reset).filter(n=>n && n<=now()&&n>lastQuotaReset);
  if(resets.length && !client.readingUsage){
    lastQuotaReset=Math.max(...resets);
    client.refreshUsage();
  }
  if(now()-lastRefresh>=20){
    lastRefresh=now();
    client.list();
    if(selected&&!selected.running&&!selected.local&&!selected.remote&&selected.updatedAt>=selected.syncedAt)
      client.history(selected,{quiet:true});
    renderUsage();
  }
},4000);
setInterval(()=>{
  if(client.connected&&!document.hidden)client.refreshUsage();
},120000);
post({type:'ready'});
})();

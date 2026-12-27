'use strict';
// Prompt parsing and Codex data sources. Keep editor offsets in UTF-16 until
// constructing the byte ranges expected by the app server.
(() => {
  const commands = [
    ['status', 'Session, model, context and rate limits'],
    ['model', 'Choose a model and reasoning effort'],
    ['fast', 'Select standard or fast processing for this chat'],
    ['plan', 'Switch to plan mode or send a planning prompt'],
    ['default', 'Return to normal coding mode'],
    ['skills', 'Insert a skill from this project or your account'],
    ['mention', 'Find a project file or folder'],
    ['agent', 'Choose Codex or Claude for a new chat'],
    ['apps', 'Insert a connected app'],
    ['plugins', 'Insert an enabled plugin'],
    ['usage', 'Check remaining usage and reset times'],
    ['new', 'Start a new chat in this project'],
    ['resume', 'Find a saved chat'],
    ['fork', 'Branch from this conversation'],
    ['rename', 'Give this session a name'],
    ['agents', 'Browse sessions and active agents'],
    ['subagents', 'Inspect a subagent’s activity'],
    ['review', 'Review changes or provide review instructions'],
    ['diff', 'Inspect local Git changes'],
    ['init', 'Prepare a prompt to create or update project instructions'],
    ['compact', 'Summarize this conversation to free up context'],
    ['goal', 'View, set, pause, resume or clear the thread goal'],
    ['copy', 'Copy the last assistant message'],
    ['mcp', 'List connected MCP servers and tools'],
    ['pwd', 'Show the working directory'],
    ['cd', 'Choose a project for a new session'],
    ['shell', 'Toggle the integrated terminal'],
    ['find', 'Search this conversation'],
    ['clear', 'Start fresh and keep the previous chat'],
    ['refresh', 'Reload sessions, skills and usage'],
    ['help', 'Show commands and keyboard shortcuts']
  ].map(([name,detail])=>({name,label:'/'+name,detail,kind:'command'}));
  // These rely on Codex features. In a Claude chat the same name falls
  // through to Claude Code's own command, if it has one.
  const codexOnly=new Set(['fast','apps','plugins','goal','review','init']);
  const commandsFor=provider=>provider==='claude'?commands.filter(c=>!codexOnly.has(c.name)):commands;
  // An initial slash is special only for a single command word. Absolute
  // paths, URLs, escaped //text and slashes later in a sentence are ordinary.
  function parse(text) {
    const match=/^\/([a-z][a-z0-9_:-]*)(?:\s+([\s\S]*))?$/i.exec(text);
    if(!match)return null;
    const name=match[1].toLowerCase(),args=(match[2]||'').trim();
    return {name,args,known:commands.some(c=>c.name===name)};
  }
  function tokenAt(text,start,end=start) {
    if(start!==end||start<1||start>text.length||text.startsWith('!'))return null;
    const before=text.slice(0,start),after=text.slice(start);
    if(/^\/[a-z0-9_:-]*$/i.test(before)&&!/^([\w-]*[/\\.])/.test(after)){
      const suffix=/^[a-z0-9_:-]*/i.exec(after)[0];
      // Returning to a command with arguments should never discard them.
      if(!after.slice(suffix.length).trim())return {sigil:'/',query:before.slice(1),start:0,end:start+suffix.length};
    }
    const match=/(?:^|[\s([{'"])([$@])([^\s"'$@]*)$/.exec(before);
    if(!match)return null;
    const [,sigil,query]=match;
    if(sigil==='$' && (!/^[\p{L}\p{N}_:.-]*$/u.test(query)||/^\d/.test(query)))return null;
    if(sigil==='@' && (/^[\/~]/.test(query)||query.split('/').includes('..')))return null;
    const suffix=(sigil==='$'?/^[\p{L}\p{N}_:-]*/u:/^[^\s"'$@,;:)\]}]*/).exec(after)[0];
    return {sigil,query,start:start-query.length-1,end:start+suffix.length};
  }
  const boundary=(text,i)=>!text[i]||/[\s.,;:!?'"()\[\]{}]/.test(text[i]);
  function valid(text,ref){
    return text.slice(ref.start,ref.end)===ref.label && boundary(text,ref.start-1) && boundary(text,ref.end)
      && !(ref.kind!=='file'&&/^[.:][\p{L}\p{N}_-]/u.test(text.slice(ref.end)));
  }
  function edited(before,after,refs=[]) {
    if(!refs.length||before===after)return refs;
    let a=0,b=0;
    while(a<before.length&&a<after.length&&before[a]===after[a])a++;
    while(b<before.length-a&&b<after.length-a&&before[before.length-b-1]===after[after.length-b-1])b++;
    const delta=after.length-before.length;
    return refs.flatMap(ref=>{
      if(ref.end<=a)return [ref];
      if(ref.start>=before.length-b)return [{...ref,start:ref.start+delta,end:ref.end+delta}];
      return [];
    }).filter(ref=>valid(after,ref));
  }
  function insert(text,refs,token,entry,extend=false) {
    const {start,end}=token;
    const label=entry.label;
    const tail=text.slice(end);
    const sep=extend||/^[\s.,;:!?)\]}]/.test(tail)?'':' ';
    const value=text.slice(0,start)+label+sep+tail;
    const updated=edited(text,value,refs).filter(ref=>ref.end<=start||ref.start>=start+label.length);
    if(!extend&&entry.kind!=='command')updated.push({start,end:start+label.length,label,kind:entry.kind,item:entry.item});
    return {text:value,refs:updated,caret:start+label.length+sep.length+(!extend&&tail.startsWith(' ')?1:0)};
  }
  function inputs(text,refs=[]) {
    const encoder=new TextEncoder(),parts=[],seen=new Set(),spans=[];
    let last=0,bytes=0;
    for(const ref of [...refs].sort((a,b)=>a.start-b.start)){
      if(ref.start<last||!valid(text,ref))continue;
      bytes+=encoder.encode(text.slice(last,ref.start)).length;
      const end=bytes+encoder.encode(ref.label).length;
      spans.push({byteRange:{start:bytes,end},placeholder:ref.label});
      bytes=end;last=ref.end;
      if(ref.item&&!seen.has(ref.item.path)){parts.push(ref.item);seen.add(ref.item.path);}
    }
    return [{type:'text',text,text_elements:spans},...parts];
  }
  function rank(entries,query) {
    const needle=query.trim().toLowerCase();
    if(!needle)return entries;
    return entries.map(entry=>{
      const label=entry.label.slice(1).toLowerCase();
      const score=label===needle?0:label.startsWith(needle)?1:label.includes(needle)?2:
        (entry.name||'').toLowerCase().includes(needle)?3:4;
      return {entry,score};
    }).filter(v=>v.score<4).sort((a,b)=>a.score-b.score).map(v=>v.entry);
  }
  function fileEntry(path,directory,cwd) {
    if(!path||path.startsWith('/')||/[\x00-\x1f]/.test(path)||path.split('/').some(v=>['..','.git'].includes(v)))return null;
    const name=path+(directory&&!path.endsWith('/')?'/':'');
    const image=!directory&&/\.(png|jpe?g|webp|gif)$/i.test(name);
    return {kind:'file',label:'@'+(/[\s"\\]/.test(name)?JSON.stringify(name):name),name,directory,
      detail:directory?'Folder':image?'Attach image':'File',
      item:image?{type:'localImage',path:cwd.replace(/\/$/,'')+'/'+name}:undefined};
  }
  const slug=name=>name.trim().toLowerCase().replace(/[^\p{L}\p{N}_.:-]+/gu,'-').replace(/^-+|-+$/g,'');
  class Catalog {
    constructor(client){
      this.client=client;
      this.cache=new Map();
      this.cancel='watch-'+Math.random().toString(36).slice(2);
    }
    clear(){this.cache.clear();}
    cached(key,load) {
      const hit=this.cache.get(key);
      if(hit&&Date.now()-hit.time<45000)return hit.promise;
      if(this.cache.size>=32)this.cache.delete(this.cache.keys().next().value);
      const task={time:Date.now(),promise:load()};
      this.cache.set(key,task);
      task.promise.catch(()=>{if(this.cache.get(key)===task)this.cache.delete(key);});
      return task.promise;
    }
    async files(t,query) {
      const cwd=t.cwd;
      if(!cwd)throw Error('Choose a project first with ⌘O.');
      if(!query){
        const {entries}=await this.cached('root:'+cwd,()=>this.client.rpc('fs/readDirectory',{path:cwd}));
        return entries.filter(e=>e.isDirectory||e.isFile).filter(e=>!['.git','.DS_Store','node_modules','.build'].includes(e.fileName))
          .sort((a,b)=>Number(!!b.isDirectory)-Number(!!a.isDirectory)||a.fileName.localeCompare(b.fileName))
          .map(e=>fileEntry(e.fileName,e.isDirectory,cwd)).filter(Boolean);
      }
      const {files}=await this.client.rpc('fuzzyFileSearch',{roots:[cwd],query:query.replace(/^\.\//,''),cancellationToken:this.cancel});
      return files.map(f=>fileEntry(f.path,(f.match_type||f.matchType)==='directory',cwd)).filter(Boolean);
    }
    skills(t) {
      const cwd=t.cwd;
      return this.cached('skills:'+cwd,async()=>{
        const {data}=await this.client.rpc('skills/list',{cwds:cwd?[cwd]:[]});
        return data.flatMap(d=>d.skills).filter(s=>s.enabled!==false&&s.name&&s.path)
          .map(s=>({kind:'skill',name:s.interface?.displayName||s.name,label:'$'+s.name,
            detail:s.interface?.shortDescription||s.shortDescription||s.description||s.scope,
            item:{type:'skill',name:s.name,path:s.path}}));
      });
    }
    async commands(t) {
      return (await this.skills(t)).map(s=>({name:s.item.name,label:'/'+s.item.name,detail:s.detail,kind:'command'}));
    }
    apps(t) {
      return this.cached('apps:'+t.id,async()=>{
        const params=t.attached?{threadId:t.id}:{};
        const {apps}=await this.client.rpc('app/installed',params);
        const enabled=apps.filter(a=>a.enabled&&a.callable&&a.id);
        if(!enabled.length)return [];
        let metadata=[];
        try{
          const details=await this.client.rpc('app/read',{...params,appIds:enabled.map(a=>a.id),includeTools:false});
          metadata=details.apps||[];
        }catch{/* The runtime name is sufficient for installed apps. */}
        return enabled.map(a=>{
          const info=metadata.find(i=>i.id===a.id),name=info?.name||a.runtimeName||a.id;
          return {kind:'app',name,label:'$'+slug(name),detail:info?.description||name,item:{type:'mention',name,path:'app://'+a.id}};
        });
      });
    }
    plugins(t) {
      return this.cached('plugins:'+t.cwd,async()=>{
        const {marketplaces}=await this.client.rpc('plugin/installed',{cwds:t.cwd?[t.cwd]:[]});
        return marketplaces.flatMap(m=>m.plugins).filter(p=>p.installed&&p.enabled&&p.name&&p.id)
          .map(p=>({kind:'plugin',name:p.interface?.displayName||p.name,label:'$'+p.name,
            detail:p.interface?.shortDescription||p.interface?.displayName||p.id,
            item:{type:'mention',name:p.name,path:'plugin://'+p.id}}));
      });
    }
    async models() {
      const data=[];
      let cursor;
      do {
        const page=await this.client.rpc('model/list',{limit:100,cursor,includeHidden:false});
        data.push(...page.data.filter(m=>!m.hidden));cursor=page.nextCursor;
      }while(cursor);
      return data;
    }
  }
  globalThis.WatchCompletions={commands,commandsFor,parse,tokenAt,edited,insert,inputs,rank,Catalog};
})();

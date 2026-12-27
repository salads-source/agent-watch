'use strict';
(() => {
  const {el}=WatchUI;
  const {commandsFor,tokenAt,rank,edited,insert,Catalog}=WatchCompletions;
  const $=selector=>document.querySelector(selector);
  class Composer {
    constructor({clientFor,session,resize,submit,run,post}) {
      Object.assign(this,{clientFor,session,resize,submit,run,post});
      this.catalogs=new Map();
      this.panel=$('#palette');this.draft=$('#draft');this.list=$('#choices');
      this.result=$('#toolResult');this.revision=0;this.entries=[];
      const field=this.draft;
      field.oninput=event=>{
        const t=session();
        if(!t)return;
        t.refs=edited(t.draft||'',field.value,t.refs);
        t.draft=field.value;resize();
        if(!event?.isComposing)this.suggest();
      };
      field.oncompositionstart=()=>this.close();
      field.oncompositionend=()=>this.suggest();
      field.onkeydown=event=>this.key(event);
      field.onkeyup=event=>{
        if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)&&!event.isComposing)this.suggest();
      };
      field.onclick=()=>this.suggest();
      $('#closePalette').onclick=()=>{this.close();field.focus();};
      $('#promptFiles').onclick=()=>this.trigger('@');
      $('#promptSkills').onclick=()=>this.trigger('$');
      $('#promptCommands').onclick=()=>{
        if(!field.value)this.trigger('/');
        else this.choices('Commands',commandsFor(this.client.provider),entry=>this.run(entry.name,'',true));
      };
      $('#agent').onclick=()=>this.run('agent','',true);
      $('#model').onclick=()=>this.run('model','',true);
      $('#mode').onclick=()=>this.run('default','',true);
      document.addEventListener('pointerdown',event=>{
        if(!event.target.closest('#compose'))this.close();
      });
      document.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&!this.panel.hidden&&!event.isComposing&&!event.defaultPrevented){
          event.preventDefault();this.close();field.focus();
        }
      });
    }
    // Skills, models and files come from the agent that owns the open chat.
    get client(){return this.clientFor(this.session());}
    get catalog() {
      const client=this.client;
      if(!this.catalogs.has(client))this.catalogs.set(client,new Catalog(client));
      return this.catalogs.get(client);
    }
    refresh(client){this.catalogs.get(client)?.clear();}
    close() {
      this.revision++;clearTimeout(this.timer);
      this.panel.hidden=true;
      this.entries=[];this.action=null;this.index=0;this.loading=false;
      this.draft.removeAttribute('aria-activedescendant');
    }
    layout() {
      if(this.panel.hidden)return;
      const anchor=$('#compose').getBoundingClientRect();
      const area=$('#workspace').getBoundingClientRect();
      const above=anchor.top-area.top-8,below=area.bottom-anchor.bottom-8;
      const down=above<190&&below>above;
      const space=down?below:above;
      this.panel.classList.toggle('below-prompt',down);
      this.panel.style.setProperty('--room',Math.max(112,space)+'px');
      this.panel.classList.toggle('compact-palette',space<176);
    }
    references() {
      const row=$('#references'),t=this.session();
      const refs=[...(t?.refs||[])].sort((a,b)=>a.start-b.start);
      const shell=/^!(?![!\[])/.test(this.draft.value);
      row.hidden=!shell&&!refs.length;
      if(row.hidden){row.replaceChildren();return;}
      if(shell){
        row.replaceChildren(el('span','warn',this.client.provider==='claude'?
          'Shell · Claude chats use the terminal below. Press ⌘J':'Shell · Runs outside the sandbox after confirmation'));
        return;
      }
      const children=document.createDocumentFragment();
      for(const ref of refs){
        const kind=ref.item?.type==='localImage'?'image':ref.kind;
        const chip=el('button','reference');
        chip.type='button';
        chip.append(el('span','ref-kind',kind),el('span','ellipsis',ref.label),el('span','','×'));
        chip.title='Remove '+kind+' · '+(ref.item?.path||ref.label);
        chip.setAttribute('aria-label','Remove '+kind+' '+ref.label);
        chip.onclick=()=>{
          if(t!==this.session()||!t.refs.includes(ref))return;
          const end=ref.end+(t.draft[ref.end]===' '?1:0);
          const value=t.draft.slice(0,ref.start)+t.draft.slice(end);
          const remaining=t.refs.filter(other=>other!==ref).map(other=>other.end<=ref.start?other:
            {...other,start:other.start-end+ref.start,end:other.end-end+ref.start});
          this.set(value,remaining,ref.start);this.draft.focus();
        };
        children.append(chip);
      }
      row.replaceChildren(children);
    }
    show(title) {
      this.panel.hidden=false;this.layout();
      $('#paletteTitle').textContent=title;
      $('#paletteCount').textContent='';
      $('#copyResult').hidden=true;
      $('#paletteHint').hidden=false;
      this.list.hidden=true;this.result.hidden=true;
      this.draft.removeAttribute('aria-activedescendant');
    }
    // A new keystroke, dismissal or thread change invalidates older replies.
    pending(title) {
      this.close();this.loading=true;this.show(title);
      $('#paletteHint').textContent='Loading…';
      return this.revision;
    }
    info(title,content,problem=false) {
      this.close();this.show(title);
      this.result.hidden=false;this.result.replaceChildren();
      const rows=Array.isArray(content);
      if(rows){
        for(const [key,value] of content){
          const row=el('div','result-row');
          row.append(el('span','',key),el('span','',value));this.result.append(row);
        }
      }else this.result.append(el('pre',problem?'warn':'',content));
      this.result.scrollTop=0;
      $('#paletteHint').hidden=true;
      const copy=$('#copyResult');copy.hidden=problem;copy.textContent='Copy';
      copy.onclick=()=>{
        const text=rows?content.map(pair=>pair.join('  ')).join('\n'):content;
        this.post({type:'copy',text});copy.textContent='Copied';
      };
    }
    set(text,refs=[],caret=text.length) {
      const t=this.session();
      this.close();this.filter=null;
      t.draft=text;t.refs=refs;
      this.draft.value=text;this.draft.setSelectionRange(caret,caret);
      this.resize();
    }
    trigger(sigil,scope=null,query='') {
      const {selectionStart:start,selectionEnd:end,value}=this.draft;
      const prefix=start&&!/\s/.test(value[start-1])?' ':'';
      const suffix=end<value.length&&!/\s/.test(value[end])?' ':'';
      const token=prefix+sigil+query;
      const newText=value.slice(0,start)+token+suffix+value.slice(end);
      this.set(newText,edited(value,newText,this.session().refs),start+token.length);
      this.filter=scope&&{kind:scope,at:start+prefix.length};
      this.draft.focus();this.suggest();
    }
    key(event) {
      if(event.isComposing||event.keyCode===229||event.defaultPrevented)return;
      const key=event.key;
      if(event.shiftKey||event.ctrlKey||event.altKey||event.metaKey)return;
      if(this.loading&&key==='Tab'){event.preventDefault();return;}
      if(!this.panel.hidden&&key==='Escape'){event.preventDefault();this.close();return;}
      if(this.entries.length) {
        if(['ArrowUp','ArrowDown'].includes(key)){
          event.preventDefault();this.highlight(this.index+(key==='ArrowDown'?1:-1));return;
        }
        if(key==='Enter'||key==='Tab'){
          event.preventDefault();
          if(!event.repeat)this.pick(this.index,key==='Tab');
          return;
        }
      }
      if(key==='Enter'){
        event.preventDefault();
        if(!event.repeat&&!this.loading)this.submit();
      }
    }
    highlight(index) {
      if(!this.entries.length)return;
      this.list.children[this.index]?.setAttribute('aria-selected','false');
      this.index=(index+this.entries.length)%this.entries.length;
      const selected=this.list.children[this.index];
      selected.setAttribute('aria-selected','true');
      $('#paletteCount').textContent=(this.index+1)+' / '+this.entries.length;
      this.draft.setAttribute('aria-activedescendant',selected.id);
      selected.scrollIntoView({block:'nearest'});
    }
    pick(index,tab=false){
      const entry=this.entries[index],action=this.action;
      if(!entry||!action)return;
      this.close();this.draft.focus();
      action(entry,tab);
    }
    choices(title,entries,action,hint='↑ ↓  navigate     ↵  select     esc  dismiss',empty='No matches') {
      this.close();this.show(title);
      this.draft.focus();
      if(!entries.length){$('#paletteHint').textContent=empty;return;}
      this.entries=entries;this.action=action;
      this.list.hidden=false;
      const rows=document.createDocumentFragment();
      for(const [i,entry] of entries.entries()){
        const row=el('button','choice '+entry.kind);
        row.type='button';row.id='choice-'+i;row.tabIndex=-1;
        row.setAttribute('role','option');row.setAttribute('aria-selected','false');
        const detail=Watch.compact(entry.detail);
        row.title=[entry.label,detail,entry.item?.path].filter(Boolean).join('\n');
        row.append(el('span','choice-name ellipsis',entry.label),el('span','choice-detail ellipsis',detail));
        if(['skill','app','plugin'].includes(entry.kind))row.append(el('span','choice-badge '+entry.kind,entry.kind));
        row.onmousedown=e=>e.preventDefault();
        row.onclick=()=>this.pick(i);
        rows.append(row);
      }
      this.list.replaceChildren(rows);this.list.scrollTop=0;
      $('#paletteHint').textContent=hint;
      this.highlight(0);
    }
    suggest() {
      const t=this.session(),field=this.draft;
      this.close();
      const token=tokenAt(field.value,field.selectionStart,field.selectionEnd);
      if(!t||!token){this.filter=null;return;}
      if(t.refs?.some(r=>r.start===token.start&&field.selectionStart<=r.end))return;
      const {sigil,query}=token;
      if(sigil!=='$'||this.filter?.at!==token.start)this.filter=null;
      const scope=this.filter?.kind;
      const take=(entry,tab)=>{
        if(entry.kind==='command'&&!tab){this.run(entry.name,'',false);return;}
        const drill=tab&&entry.directory&&!/\s/.test(entry.name);
        const edit=insert(field.value,t.refs,token,entry,drill);
        this.set(edit.text,edit.refs,edit.caret);
        if(drill)this.suggest();
      };
      if(sigil==='/'){
        const own=commandsFor(this.client.provider);
        const list=more=>this.choices('Commands',rank([...own,...more],query),take,
          '↑ ↓  navigate     ⇥  complete     ↵  run     esc  dismiss','Unknown command. Try /help or start with // for literal text.');
        list([]);
        if(this.client.provider!=='claude'||!this.client.connected)return;
        // Claude Code reports its own commands and skills. Add them when they
        // arrive, unless the person has typed or moved on since.
        const opened=this.revision;
        this.catalog.commands(t).then(more=>{
          if(opened!==this.revision||t!==this.session())return;
          const at=this.index;
          list(more.filter(c=>!own.some(o=>o.name===c.name)));
          this.highlight(at);
        },()=>{});
        return;
      }
      if(!this.client.connected)return;
      const title=sigil==='@'?'Project files':({skills:'Skills',apps:'Apps',plugins:'Plugins'})[scope]||'Skills, apps & plugins';
      let revision=this.pending(title);
      const valid=()=>revision===this.revision&&t===this.session();
      const hint='↑ ↓  navigate     ⇥ / ↵  insert     esc  dismiss';
      if(sigil==='@'){
        this.timer=setTimeout(async()=>{
          try {
            const files=await this.catalog.files(t,query);
            if(valid())this.choices(title,files.slice(0,100),take,hint,query?'No matching paths in this project.':'Type a filename to search this project.');
          }catch(e){if(valid())this.info('File search',e.message,true);}
        },query?80:0);
        return;
      }
      // Don't gate local skill completion on a slower connector request.
      const groups=scope?[scope]:['skills','apps','plugins'];
      const results=new Map(),errors=[];
      const show=()=>{
        if(!valid())return;
        const matches=rank(groups.flatMap(g=>results.get(g)||[]),query);
        const finished=results.size===groups.length;
        if(!matches.length&&!finished)return;
        const current=this.entries[this.index]?.item?.path;
        this.choices(title,matches,take,hint,errors.length?errors[0]:'No matches. Press Esc to keep typing.');
        revision=this.revision;
        if(current){
          const index=matches.findIndex(entry=>entry.item?.path===current);
          if(index>=0)this.highlight(index);
        }
      };
      for(const group of groups){
        this.catalog[group](t).then(rows=>results.set(group,rows),e=>{errors.push(e.message);results.set(group,[]);})
          .then(show);
      }
    }
  }
  globalThis.WatchComposer=Composer;
})();

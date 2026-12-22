'use strict';
// Each session keeps its own PTYs when the user switches away. Only visible
// terminals get resized, so a hidden xterm never collapses to 1 column.
globalThis.Shells = class {
  constructor(container, post, font, changed, confirm) {
    this.container = container;
    this.post = post;
    this.font = font;
    this.changed = changed;
    this.confirm = confirm;
    this.groups = new Map();
    this.panes = new Map();
    this.next = 0;
    this.resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        const pane = this.panes.get(entry.target.dataset.shell);
        if (pane) this.fit(pane);
      }
    });
  }
  migrate(oldKey, newKey) {
    if (oldKey === newKey) return;
    const group = this.groups.get(oldKey);
    if (group) { this.groups.set(newKey,group); this.groups.delete(oldKey); }
    if (this.key === oldKey) this.key = newKey;
  }
  select(key, cwd) {
    this.key = key;
    this.cwd = cwd;
    this.sync();
  }
  sync() {
    this.group = this.groups.get(this.key);
    for (const group of this.groups.values()) group.node.hidden = group !== this.group || !group.visible;
    this.container.hidden = !this.group?.visible;
    this.changed(Boolean(this.group?.visible),this.group?.max || false);
    if (this.group?.visible) requestAnimationFrame(() => this.focus());
  }
  focus() {
    const current = this.group?.current;
    if (!this.group?.visible || !current) return;
    this.fit(current);
    current.term.focus();
  }
  setFont(size) {
    this.font=size;
    for (const pane of this.panes.values()) {
      pane.term.options.fontSize=size;
      requestAnimationFrame(()=>this.fit(pane));
    }
  }
  toggle() {
    if (!this.group) return this.split('right');
    this.group.visible=!this.group.visible;
    this.sync();
  }
  maximize() {
    if (!this.group) return;
    this.group.max=!this.group.max;
    this.sync();
  }
  fit(pane) {
    const host=pane.host, term=pane.term;
    if (host.clientWidth<40 || host.clientHeight<20 || !term.element) return;
    const screen=term.element.querySelector('.xterm-screen');
    if (!screen?.offsetWidth || !screen.offsetHeight) return;
    const cellW=screen.offsetWidth/term.cols,cellH=screen.offsetHeight/term.rows;
    const cols=Math.max(10,Math.floor((host.clientWidth-14)/cellW));
    const rows=Math.max(2,Math.floor(host.clientHeight/cellH));
    if (term.cols!==cols || term.rows!==rows) term.resize(cols,rows);
  }
  split(direction) {
    if (!this.group) {
      const node=document.createElement('div');
      node.className='shell-group';
      this.container.append(node);
      this.group={node,visible:true,current:null};
      this.groups.set(this.key,this.group);
    }
    const group=this.group;
    group.visible=true;
    this.sync();
    if (group.node.querySelectorAll('.pty').length>=4) return this.focus();
    const prev=group.current;
    const id=crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const node=document.createElement('div');
    node.className='pty';
    node.innerHTML='<div class="pty-top"><span class="dot"></span><b></b><span class="folder-name"></span><button type="button" aria-label="Close shell" title="Close shell">×</button></div><div class="pty-screen"></div>';
    const host=node.lastElementChild;
    host.dataset.shell=id;
    node.querySelector('b').textContent='zsh '+(++this.next);
    node.querySelector('.folder-name').textContent=Watch.basename(this.cwd);
    node.querySelector('.folder-name').title=this.cwd;
    if (prev) {
      const wrapper=document.createElement('div');
      wrapper.className='split '+direction;
      // Transfer an existing split's proportion when nesting another pane.
      wrapper.style.flex=prev.node.style.flex;
      prev.node.style.flex='';
      prev.node.replaceWith(wrapper);
      const handle=document.createElement('div');
      handle.className='resize split-resize';
      handle.setAttribute('role','separator');
      handle.setAttribute('aria-label','Resize shell panes');
      handle.onpointerdown=e=>{
        if(e.button!==0)return;
        handle.setPointerCapture(e.pointerId);
        handle.classList.add('moving');
        handle.onpointermove=event=>{
          const bounds=wrapper.getBoundingClientRect();
          const raw=direction==='below'?(event.clientY-bounds.top)/bounds.height:(event.clientX-bounds.left)/bounds.width;
          const percent=Math.max(15,Math.min(85,100*raw));
          wrapper.firstElementChild.style.flex=percent+' 1 0%';
          wrapper.lastElementChild.style.flex=(100-percent)+' 1 0%';
        };
        handle.onlostpointercapture=()=>{handle.onpointermove=null;handle.classList.remove('moving');};
      };
      wrapper.append(prev.node,handle,node);
    } else group.node.append(node);
    const term=new Terminal({
      allowProposedApi:false,cursorBlink:true,scrollback:8000,fontSize:this.font,lineHeight:1.14,
      fontFamily:'Menlo, monospace',cursorStyle:'block',macOptionIsMeta:true,
      theme:{background:'#0a0a0a',foreground:'#e5e5e5',cursor:'#f5f5f5',selectionBackground:'#284777',
        black:'#404040',red:'#ff8f93',green:'#91dfb3',yellow:'#f7cf8d',blue:'#88bcff',magenta:'#cca8ff',cyan:'#8cddd9'}
    });
    const search=new SearchAddon.SearchAddon();
    term.loadAddon(search);
    const pane={id,term,node,host,search,group,ended:false};
    this.panes.set(id,pane);
    const focus=()=>{
      group.current=pane;
      for (const p of group.node.querySelectorAll('.pty')) p.classList.toggle('focused',p===node);
    };
    node.addEventListener('pointerdown',focus);
    node.querySelector('button').onclick=()=>this.close(pane);
    term.open(host);
    term.textarea?.addEventListener('focus',focus);
    focus();
    this.fit(pane);
    term.onData(text=>{if (!pane.ended) this.post({type:'input',id,text});});
    term.onResize(({cols,rows})=>{if(!pane.ended)this.post({type:'resize',id,cols,rows});});
    term.attachCustomKeyEventHandler(e=>{
      if(e.metaKey && e.key==='c' && term.hasSelection()) {
        if(e.type==='keydown') this.post({type:'copy',text:term.getSelection()});
        return false;
      }
      return !e.metaKey;
    });
    this.post({type:'spawn',id,cwd:this.cwd,cols:term.cols,rows:term.rows});
    this.resize.observe(host);
    term.focus();
  }
  async close(pane=this.group?.current) {
    if (!pane) return;
    if (!pane.ended && !await this.confirm('Close this shell?', 'Any command still running in this pane may be interrupted.')) return;
    const group=pane.group;
    if (!pane.ended) this.post({type:'close',id:pane.id});
    this.panes.delete(pane.id);
    this.resize.unobserve(pane.host);
    pane.term.dispose();
    const parent=pane.node.parentElement;
    pane.node.remove();
    if (parent!==group.node) {
      const survivor=parent.querySelector(':scope > .pty, :scope > .split');
      survivor.style.flex=parent.style.flex;
      parent.replaceWith(survivor);
    }
    const next=group.node.querySelector('.pty-screen');
    if (!next) {
      group.node.remove();
      for (const [key,value] of this.groups) if(value===group) this.groups.delete(key);
    } else {
      for(const pane of group.node.querySelectorAll('.pty'))pane.classList.remove('focused');
      group.current=this.panes.get(next.dataset.shell);
      group.current.node.classList.add('focused');
    }
    this.sync();
  }
  find(query,backwards) {
    const pane=this.group?.current;
    if (!pane || !query) return false;
    return backwards ? pane.search.findPrevious(query) : pane.search.findNext(query);
  }
  receive(event) {
    const pane=this.panes.get(event.id);
    if (!pane) return;
    if(event.type==='bytes') {
      const bytes=Uint8Array.from(atob(event.data),c=>c.charCodeAt(0));
      pane.term.write(bytes);
    } else {
      pane.ended=true;
      pane.node.classList.add('ended');
      pane.term.options.disableStdin=true;
      pane.term.writeln('\r\n['+(event.error || 'Shell exited')+']');
      pane.node.querySelector('b').textContent='Exited';
    }
  }
};

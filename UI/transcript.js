'use strict';
// Build a DOM from a small set of Markdown tokens. No raw HTML, remote images,
// session-controlled class names or executable links are inserted into WebKit.
(() => {
  function el(tag,css,text) {
    const element=document.createElement(tag);
    if(css) element.className=css;
    if(text!=null) element.textContent=text;
    return element;
  }
  function highlight(text,language) {
    const code=el('code');
    if(!language || text.length>18000) { code.textContent=text;return code; }
    const pattern=/(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:export|import|return|def|func|function|class|const|let|var|for|from|if|else|in|while|case|switch|break|async|await|throw|try|catch|self|true|false|null|None|True|False|enum|struct|type|public|private|static|new|void)\b|\b\d+(?:\.\d+)?\b)/g;
    let n=0;
    for (const match of text.matchAll(pattern)) {
      code.append(text.slice(n,match.index));
      const value=match[0];
      const kind=/^(#|\/\/)/.test(value)?'muted':/^["']/.test(value)?'ok':/^\d/.test(value)?'warn':'accent';
      code.append(el('span',kind,value));
      n=match.index+value.length;
    }
    code.append(text.slice(n));
    return code;
  }
  function markdown(text,post) {
    const root=el('div','markdown');
    function add(target,tokens,depth=0) {
      if(depth>30) return;
      for(const t of tokens || []) {
        const nested=(parent,list=t.tokens)=>add(parent,list,depth+1);
        let node;
        switch(t.type) {
          case 'space': continue;
          case 'code':
            node=el('pre');node.append(highlight(t.text,t.lang));break;
          case 'codespan': node=el('code','',t.text);break;
          case 'br':case 'hr': node=el(t.type);break;
          case 'list':
            node=el(t.ordered?'ol':'ul');
            if(t.ordered && t.start)node.start=t.start;
            for(const row of t.items){
              const li=el('li');
              if(row.task)li.append(row.checked?'☑ ':'☐ ');
              nested(li,row.tokens);node.append(li);
            } break;
          case 'table':
            node=el('table');
            for(const [i,row] of [t.header,...t.rows].entries()){
              const tr=el('tr');
              for(const field of row){
                const td=el(i===0?'th':'td');nested(td,field.tokens);tr.append(td);
              }
              node.append(tr);
            } break;
          case 'link': {
            node=el('span');
            if(/^https?:\/\//i.test(t.href)){
              node=el('a');node.tabIndex=0;node.role='link';node.title=t.href;
              node.onclick=()=>post({type:'link',url:t.href});
              node.onkeydown=e=>{if(e.key==='Enter')node.click()};
            }
            nested(node);break;
          }
          case 'image': node=el('span','tiny','[Image · '+(t.text||'attachment')+']');break;
          case 'heading':case 'paragraph':case 'em':case 'strong':case 'del':case 'blockquote':
            node=el(t.type==='heading'?'h'+Math.min(4,t.depth):t.type==='paragraph'?'p':t.type);
            nested(node);break;
          default:
            if(t.tokens)nested(target);
            else target.append(t.text ?? t.raw ?? '');
            continue;
        }
        target.append(node);
      }
    }
    try { add(root,marked.lexer(text||'')); }
    catch { root.textContent=text; }
    return root;
  }

  function details(item) {
    if(item.type==='commandExecution')return [item.cwd,item.command,item.aggregatedOutput?.slice(-50000),
      item.exitCode!=null?'Exit '+item.exitCode:null].filter(Boolean).join('\n');
    if(item.type==='fileChange')return item.changes.map(c=>c.path+'\n'+(c.diff||'')).join('\n');
    if(item.type==='collabAgentToolCall')return [item.prompt,...Object.values(item.agentsStates||{}).map(a=>a.message)].filter(Boolean).join('\n');
    return item.detail || item.agentPath || item.query || item.path || item.status || Watch.itemDescription(item);
  }

  const actionTypes=new Set(['commandExecution','webSearch','mcpToolCall','dynamicToolCall','collabAgentToolCall']);
  function successfulAction(item) {
    return item?.status==='completed' && actionTypes.has(item.type) &&
      !item.exitCode && !item.error && item.success!==false;
  }
  function fingerprint(item) {
    return [item.id,item.text,item.status,item.aggregatedOutput?.length,
      item.completedAtMs,item.kind,item.exitCode,Watch.itemDescription(item)];
  }
  function activityLabel(turn,count,total) {
    const seconds=Math.round(turn.completedAt-turn.startedAt);
    if(count!==total || !turn.startedAt || !(seconds>0))return count+' actions';
    return 'Worked for '+(seconds>=60?Math.floor(seconds/60)+'m ':'')+(seconds%60)+'s';
  }

  // Reconcile by turn/item ID so expanded tool output, text selection and scroll
  // position survive unrelated updates in the agent panel and other sessions.
  class Transcript {
    constructor(feed,post,icon) {
      this.feed=feed;this.post=post;this.icon=icon;
      this.nodes=new Map();this.count=200;
    }
    item(item) {
      if(item.type==='userMessage')return el('div','user',Watch.userText(item));
      if(item.type==='exitedReviewMode')return this.item({...item,type:'agentMessage',text:item.review||'Review finished.'});
      if(item.type==='agentMessage'||item.type==='plan') {
        const block=el('div','answer'),copy=el('button','copy');
        copy.title='Copy response';
        copy.setAttribute('aria-label',copy.title);
        copy.append(this.icon('copy'));
        copy.onclick=()=>{
          this.post({type:'copy',text:item.text||''});
          copy.textContent='Copied';
          setTimeout(()=>copy.replaceChildren(this.icon('copy')),1600);
        };
        if(item.type==='plan')block.append(el('h3','','Plan'));
        block.append(markdown(item.text,this.post),copy);
        return block;
      }
      const block=el('details','tool'),summary=el('summary');
      const status={inProgress:'working',failed:'failed',declined:'failed',completed:'done'}[item.status]||'';
      const line=el('span','ellipsis grow',Watch.compact(Watch.itemDescription(item)));
      line.title=line.textContent;
      summary.append(line,el('span',status,status==='working'?'…':status==='done'?'✓':status));
      block.append(summary);
      block.ontoggle=()=>{if(block.open&&!block.querySelector('pre'))block.append(el('pre','',details(item)))};
      return block;
    }
    work(items,label) {
      const group=el('details','work');
      group.append(el('summary','',label));
      for(const item of items)group.append(this.item(item));
      return group;
    }
    render(t,older,welcome,connection) {
      const feed=this.feed;
      const changed=this.id!==t.id;
      const distance=feed.scrollHeight-feed.scrollTop-feed.clientHeight;
      const height=feed.scrollHeight;
      const top=feed.scrollTop;
      if(changed){this.id=t.id;this.nodes.clear();feed.replaceChildren();this.count=200;}
      const rows=[];
      for(const turn of t.turns) {
        // Keep live output and errors visible. Only fold consecutive, successful
        // actions in a finished turn, leaving replies and plans in reading order.
        const items=turn.items;
        const total=turn.status==='completed'?items.filter(successfulAction).length:0;
        for(let i=0;i<items.length;i++){
          const item=items[i],key=turn.id+'/'+item.id;
          if(total>1&&successfulAction(item)&&successfulAction(items[i+1])){
            const start=i;
            while(successfulAction(items[i+1]))i++;
            const group=items.slice(start,i+1);
            const label=activityLabel(turn,group.length,total);
            rows.push([key+'/work',JSON.stringify([label,group.map(fingerprint)]),()=>this.work(group,label)]);
          }else rows.push([key,JSON.stringify(fingerprint(item)),()=>this.item(item)]);
        }
        if(turn.error || ['interrupted','failed'].includes(turn.status)){
          const text=turn.error?.message || (turn.status==='failed'?'Turn failed.':'Turn interrupted.');
          rows.push([turn.id+'/error',text,()=>el('p','warn',text)]);
        }
      }
      if(t.sendingText)rows.push(['sending',t.sendingText,()=>el('div','user',t.sendingText)]);
      const visible=rows.slice(-this.count);
      if(rows.length>visible.length||t.older){
        visible.unshift(['more',[t.loading,this.count,rows.length,t.older].join(':'),()=>{
          const b=el('button','tiny',t.loading?'Loading…':'↑ Earlier messages');
          b.disabled=!!t.loading;
          const needsPage=rows.length<=this.count;
          b.onclick=async()=>{
            this.prepend=t.id;
            this.count+=200;
            if(needsPage)await older(t);
            else this.render(t,older,welcome,connection);
          };
          return b;
        }]);
      }
      if(!rows.length)visible.push(['welcome',[connection,t.loading,t.cwd,t.historyError,t.historyUnavailable,t.writerConflict,t.sending,t.running].join('/'),welcome]);
      const next=new Map();
      let position=0;
      for(const [key,version,make] of visible) {
        const before=this.nodes.get(key);
        const node=before?.version===version ? before.node : make();
        if(before && before.node!==node){
          if(before.node.open)node.open=true;
          before.node.replaceWith(node);
        }
        const at=feed.children[position++] || null;
        if(node!==at)feed.insertBefore(node,at);
        next.set(key,{version,node});
      }
      for(const [key,{node}] of this.nodes)if(!next.has(key))node.remove();
      this.nodes=next;
      if(this.prepend===t.id&&!t.loading){
        feed.scrollTop=top+feed.scrollHeight-height;this.prepend=null;
      }else if(changed||distance<65)feed.scrollTop=feed.scrollHeight;
    }
  }
  globalThis.WatchUI={el,markdown,Transcript};
})();

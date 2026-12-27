// A scripted Messages API on this Mac, so the Claude tests never use an
// account, a network connection or any quota.
const http=require('node:http');
const usage={input_tokens:100,cache_creation_input_tokens:0,cache_read_input_tokens:1000,output_tokens:20};

// Everything the CLI added since the last reply.
exports.latest=body=>{
  const at=body.messages.findLastIndex(m=>m.role==='assistant');
  return body.messages.slice(at+1).flatMap(m=>typeof m.content==='string'?[{type:'text',text:m.content}]:m.content);
};
exports.start=script=>new Promise(resolve=>{
  let count=0;
  const server=http.createServer((req,res)=>{
    const chunks=[];
    req.on('data',chunk=>chunks.push(chunk)).on('end',async()=>{
      if(!/\/v1\/messages(\?|$)/.test(req.url)){
        res.writeHead(404,{'content-type':'application/json'});
        res.end('{"type":"error","error":{"type":"not_found_error","message":"Not found"}}');return;
      }
      const body=JSON.parse(Buffer.concat(chunks));
      const {content,delay=0}=script(body);
      const stop_reason=content.some(b=>b.type==='tool_use')?'tool_use':'end_turn';
      const message={id:'msg_test'+(++count),type:'message',role:'assistant',model:body.model,stop_sequence:null,usage};
      if(!body.stream){
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify({...message,content,stop_reason}));return;
      }
      res.writeHead(200,{'content-type':'text/event-stream'});
      const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
      event('message_start',{message:{...message,content:[],stop_reason:null}});
      for(const [index,block] of content.entries()){
        if(block.type==='text'){
          event('content_block_start',{index,content_block:{type:'text',text:''}});
          for(const text of block.text.match(/.{1,12}/gs)||[]){
            event('content_block_delta',{index,delta:{type:'text_delta',text}});
            if(delay)await new Promise(done=>setTimeout(done,delay));
          }
        }else{
          event('content_block_start',{index,content_block:{type:'tool_use',id:block.id,name:block.name,input:{}}});
          event('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify(block.input)}});
        }
        event('content_block_stop',{index});
      }
      event('message_delta',{delta:{stop_reason,stop_sequence:null},usage:{output_tokens:20}});
      event('message_stop',{});
      res.end();
    });
  }).listen(0,'127.0.0.1',()=>resolve({port:server.address().port,
    close(){server.closeAllConnections();server.close();}}));
});

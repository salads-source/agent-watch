'use strict';
// Original pixel art, drawn on a 288 × 208 grid. One desk per real participant.
globalThis.createOffice = function(canvas) {
const agents = [
 {col:'#8fe3c8',x:80,y:89}, {col:'#ffb172',x:208,y:89},
 {col:'#c4a2ff',x:80,y:154}, {col:'#95caff',x:208,y:154}
]
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const bg=document.createElement('canvas')
bg.width=288;bg.height=208
let seats=[]
let c=bg.getContext('2d'),seed=235
function rand(n){seed=(seed*16807)%2147483647;return seed%n}
function r(x,y,w,h,k){c.fillStyle=k;c.fillRect(Math.round(x),Math.round(y),w,h)}
function at(x,y,draw){c.save();c.translate(Math.round(x),Math.round(y));draw();c.restore()}
function mirror(){c.scale(-1,1)}
const ink='#231c35',deep='#30253f',plum='#4a354d',peach='#ffc17c',mint='#8fefcc'
function glow(x,y,rad,col){
 const g=c.createRadialGradient(x,y,0,x,y,rad);g.addColorStop(0,col);g.addColorStop(1,'transparent')
 r(x-rad,y-rad,rad*2,rad*2,g)
}
function box(x,y,w,h,k){r(x+2,y,w-4,h,k);r(x,y+2,w,h-4,k);r(x+1,y+1,w-2,h-2,k)}
function star(x,y,k){r(x,y-1,1,3,k);r(x-1,y,3,1,k)}
function plant(x,y,s=1){
 at(x,y,()=>{
 c.scale(s,s);box(-7,-2,15,4,'#281c386e')
 r(-5,-9,10,8,ink);r(-4,-7,8,5,'#cd705f');r(-4,-7,3,5,'#f99c6e')
 r(-6,-10,12,4,ink);r(-5,-9,10,2,'#f6ac6d');r(0,-17,1,7,'#365759')
 for(let i=0;i<7;i++){
  let dir=i%2?1:-1, px=i===6?0:dir*(3+rand(3)),py=-11-i*2
  r(Math.min(px,0),py+1,Math.abs(px)+1,2,'#326167')
  box(px-3,py-3,7,6,'#284457');r(px-2,py-3,5,4,i%2?'#499780':'#4fafa1')
  r(px-1,py-3,3,1,'#81e4a4');r(px+dir*3,py-4,1,3,'#64b897')
 }
 })
}
function books(x,y,w,h){
 let i=x
 while(i<x+w-3){
  const height=h-rand(4), size=3+rand(3),col=['#da7967','#ae88af','#6b7fa9','#cf9a68','#659b94'][rand(5)]
  r(i,y-height,size,height,ink);r(i,y-height,size-1,height,col);r(i,y-height+2,size-1,1,'#ffd8b167');i+=size
 }
}
function roomArt(){
 r(0,0,288,208,deep)
 // wallpaper and trim
 r(0,3,288,77,'#60415d')
 for(let x=0;x<288;x+=9){r(x,3,1,74,'#553951');r(x+1,3,1,74,'#6a475f')}
 r(0,0,288,5,ink);r(0,5,288,3,'#3c2941');r(0,8,288,1,'#92546a')
 r(0,70,288,12,'#45293d');r(0,71,288,2,'#a85e63')
 // sunset panorama
 r(58,6,172,66,ink);r(60,8,168,61,'#986078');r(62,9,164,59,deep)
 const sky=['#403772','#55478d','#68529e','#815da3','#a269ac','#c375a2','#ea899e','#faa290','#ffb481','#ffd696']
 sky.forEach((k,i)=>r(64,11+i*5,160,6,k))
 for(let i=0;i<48;i++)r(64+rand(160),12+rand(25),1,1,'#fceac7aa')
 for(const [x,y] of [[82,21],[160,16],[200,26],[106,28],[138,20]])star(x,y,'#fff2b3')
 glow(169,25,20,'#ffaa9a88')
 for(let j=-6;j<=6;j++){const w=Math.round(Math.sqrt(40-j*j));r(169-w,25+j,2*w+1,1,'#fff1c4')}
 for(let i=0;i<16;i++){
  const x=64+rand(140),y=27+rand(15);r(x,y,7+rand(13),1,'#ffbcad7d');r(x+2,y-1,6,1,'#f991a76b')
 }
 for(let layer=0;layer<3;layer++){
  for(let x=64;x<224;){
   const w=Math.min(5+rand(11),224-x),y=30+layer*9+rand(15),k=['#935c94','#544373','#362e57'][layer]
   r(x,y,w,65-y,k);r(x,y,w,1,'#feb29766')
   if(rand(2)){r(x+2,y-2,Math.max(w-5,1),2,k);r(x+3,y-5,1,4,k);r(x+3,y-6,1,1,'#ffb564')}
   for(let i=x+1;i<x+w-1;i+=3)for(let j=y+2;j<64;j+=4)if(!rand(3))r(i,j,1+rand(2),2,['#ffd390','#e891a6','#8782cc'][rand(3)])
   x+=w
  }
 }
 for(let x=65;x<222;x+=39){
   for(let j=0;j<33;j++){r(x+21-Math.floor(j/2),12+j,4,1,'#feeafa14');r(x+27-Math.floor(j/2),12+j,1,1,'#feeafa20')}
 }
 for(let x of [63,102,142,182,222]){r(x,10,3,57,ink);r(x+3,10,1,56,'#9d6680')}
 r(62,37,163,2,deep);r(62,39,163,1,'#ffccbb80')
 r(57,65,174,5,ink);r(56,64,176,3,'#a26160');r(56,64,176,1,'#ffba78')
 // wooden floor
 for(let y=78;y<208;y+=9){
  for(let x=-(rand(42));x<288;){
   const w=36+rand(27)
   r(x,y,w,9,'#493048');r(x+1,y,w-1,8,['#815063','#78485f','#74465b','#884e5e','#744059'][rand(5)])
   r(x+1,y,w-1,1,'#ab65708c')
   for(let j=0;j<3;j++)r(x+rand(w-8),y+2+rand(5),rand(7)+1,1,'#43234442')
   x+=w
  }
 }
 r(0,78,288,5,'#281b3680')
 // tall shelf
 r(4,21,47,66,ink);r(6,23,43,62,'#88495a');r(8,24,39,58,'#402b41')
 for(let y of [41,60,80]){r(8,y,40,3,'#6e3d49');r(8,y,40,1,'#cd7e5c');r(8,y+3,40,2,'#342037')}
 books(9,41,35,14);books(30,60,17,13);books(10,80,20,13)
 for(let i=0;i<3;i++){r(11+i,57-i*3,15,3,['#c4666d','#d69b61','#859a98'][i]);r(13+i,57-i*3,12,1,'#efcca0')}
 r(32,70,13,10,'#bd755c');r(33,72,11,8,'#9d5661');r(36,73,5,2,'#fdc58c')
 r(2,20,51,3,'#ae6858');r(2,20,51,1,'#fdac72')
 for(let x of [5,14,35,45]){
  const len=8+rand(22);r(x,15,1,len,'#264753')
  for(let i=0;i<len;i+=4){r(x-(i%8?2:0),15+i,3,4,'#327365');r(x-(i%8?2:0),15+i,2,2,'#69b183')}
 }
 // art board
 r(239,27,40,32,ink);r(241,29,36,28,'#b16b58');r(243,31,32,24,'#935356')
 for(const [x,y,col] of [[245,34,'#efbf9a'],[262,37,'#eb9ea0'],[253,43,'#ffe9b2']]){
  r(x,y,10,9,col);r(x+4,y,2,2,deep);r(x+2,y+3,5,1,'#59476888');r(x+2,y+5,4,1,'#59476888')
 }
 r(235,65,48,4,ink);r(236,64,46,2,'#f2986c');books(242,64,15,12)
 // rug with patterned border
 box(37,90,215,105,'#33203668')
 box(35,87,215,104,'#492a48');box(37,89,211,100,'#a65a68');box(38,90,209,98,'#573451')
 box(40,92,205,94,'#82506a');box(41,93,203,92,'#543652')
 for(let y=97;y<185;y+=8)for(let x=45;x<244;x+=8)r(x,y,2,1,'#76446577')
 for(let i=0;i<2;i++){
  at(i?288:0,0,()=>{
   if(i)mirror()
   for(let y=94;y<188;y+=4)r(33,y,2,1,'#d69683')
   r(0,0,3,208,'#302139');r(3,0,1,208,'#79435a')
  })
 }
 // ceiling lamps
 for(let x of [36,251]){
  r(x,0,1,15,ink);r(x-3,13,7,3,ink)
  for(let j=0;j<6;j++)r(x-4-j,15+j,9+j*2,1,'#352844')
  r(x-9,21,19,2,'#ff995b');r(x-5,21,11,3,'#fff0a1')
  glow(x,24,23,'#ffad4e8a')
 }
 // diamond inlay
 at(144,136,()=>{
  for(let i=-18;i<=18;i++){
   const w=18-Math.abs(i)
   r(-w,i,2*w+1,1,'#633f5d')
   r(-w,i,1,1,'#a15c70');r(w,i,1,1,'#a15c70')
  }
  for(let y=-9;y<=9;y++){let w=Math.floor((9-Math.abs(y))**2/10);r(-w,y,w*2+1,1,'#bd757b')}
  star(5,-7,'#d68d8b');star(-6,6,'#c2808d')
 })
 // leads to hallway, low shelf & coffee
 r(109,77,68,6,'#2817358a');r(111,70,64,10,ink);r(113,72,60,7,'#814554')
 r(109,68,68,4,'#a05a59');r(109,68,68,1,'#f2a673')
 for(let x of [122,142,162])r(x,74,5,1,peach)
 books(116,68,23,10);plant(163,69)
 plant(264,98,2);plant(21,126,1);plant(18,193,2)
 // low radio at right
 box(253,170,30,5,'#34203b77');r(254,139,27,32,ink);r(256,141,23,27,'#a95850')
 for(let y of [143,152,161]){r(257,y,21,6,'#7d4152');r(265,y+2,5,1,'#ec9061')}
 r(253,137,29,4,'#cf7863');r(253,137,29,1,peach)
 r(256,122,23,15,ink);r(257,123,21,12,'#ce765f');r(259,125,8,8,'#50334c')
 for(let i=0;i<4;i++)r(259,125+i*2,8,1,deep)
 r(269,125,7,3,deep);r(270,126,4,1,mint);r(269,130,2,2,peach);r(274,130,2,2,peach)
 // light in sky and reflected pools
 glow(142,65,88,'#fe96732b')
 for(const a of agents){
  at(a.x,a.y,()=>{
   box(-37,6,74,23,'#21163083');box(-19,-9,38,33,'#2e2038')
   r(-15,-10,30,1,'#9a6374');r(-16,-8,32,23,'#674265')
   r(-13,-6,26,20,'#463155')
  })
 }
}
roomArt()
function person(id,phase,work,walking=false){
 const col=agents[id].col,blink=phase%52<2,bob=walking?phase%2:work?Math.floor(phase/5)%2:0
 if(walking){r(-6,9,4,5+phase%2*2,ink);r(2,9,4,7-phase%2*2,ink)}
 box(-9,1,18,11,ink);box(-8,2,16,9,col);r(-4,4,8,7,'#46295644');r(-1,6,2,3,'#f9e3bc')
 at(0,bob,()=>{
  if(id===1){
    for(let side of [-1,1])at(side*7,-8,()=>{
      if(side<0)mirror()
      for(let i=0;i<7;i++){r(-i,-7+i,2+i,1,ink);if(i>1)r(1-i,-7+i,i,1,'#f58346')}
      r(-1,-3,1,2,'#ffd5ae')
    })
  }
  if(id===3){
   r(0,-13,1,5,ink);r(-1,-14,3,3,ink);r(0,-13,1,1,work?mint:peach)
   r(-11,-5,22,5,ink);r(-10,-4,20,3,'#5da3d5')
  }
  if(id===2){box(-12,-7,24,8,ink);box(-11,-6,22,6,'#9b75c8');r(-11,-5,2,2,'#ecb3e9');r(9,-5,2,2,'#ecb3e9')}
  box(-9,-10,18,15,ink);box(-8,-9,16,13,['#523448','#e27943','#9e6ad3','#c4e3f9'][id])
  box(-7,-5,14,8,['#ffce9f','#ffcb8d','#ffdcbd','#23263e'][id])
  if(id===0){
    r(-7,-7,6,4,'#523448');r(-4,-6,2,4,'#523448');r(2,-6,4,2,'#523448')
    r(-5,-11,6,2,ink);r(-6,-9,6,1,'#a45f54')
    r(-10,-5,3,6,ink);r(7,-5,3,6,ink);r(-9,-4,2,4,mint);r(7,-4,2,4,mint)
    r(-7,-10,14,1,mint)
  }else if(id===2){
    r(-6,-6,13,2,'#9e6ad3');r(1,-6,3,3,'#9e6ad3');r(-4,-8,6,1,'#daa1f2')
    star(-6,-5,peach)
  }else if(id===1){
    box(-4,0,8,4,'#ffe1b1');r(-1,0,2,1,ink);r(-2,-7,4,2,'#ffe3a8')
  }else{r(-5,-8,9,1,'#fbfcff');r(-2,1,4,1,'#76aadd')}
  for(let x of [-4,2]){
    r(x,-2,2,blink?1:3,id===3?mint:ink)
    if(id!==3)r(x<0?-6:4,1,2,1,'#f29177')
  }
 })
 if(work&&!walking){r(-9,7+phase%2,4,3,col);r(5,7+(1-phase%2),4,3,col)}
}
function workstation(a,i,t,state,elapsed){
 const {x,y,col}=a,phase=t+13*i,busy=state==='working',done=state==='done'
 const walking=busy&&i>0&&elapsed>=0&&elapsed<1.8&&!reduced.matches
 if(walking){
  const f=elapsed/1.8,px=f<.42?144:144+(x-144)*(f-.42)/.58,py=201+(y-201)*Math.min(1,f/.42)
  at(px,py,()=>{box(-9,12,19,6,'#20173688');person(i,phase,false,true)})
 }
 at(x,y,()=>{
  if(state!=='pending'&&!walking)person(i,phase,busy)
  for(let dx of [-30,25]){r(dx,12,5,13,ink);r(dx+1,14,2,9,'#94515b')}
  r(-33,9,66,8,ink);r(-32,10,64,5,'#9b5057')
  r(-34,8,68,5,ink);r(-33,8,66,4,'#bd6a5a');r(-33,8,66,1,'#f6a86d');r(-33,12,66,1,'#e69568')
  // lamps and mugs
  at(i%2===0?-26:26,8,()=>{
   if(i%2)mirror()
   r(-4,-2,8,2,deep);r(-1,-12,2,10,deep);r(0,-13,6,2,deep);r(4,-13,2,3,deep)
   r(1,-11,8,3,ink);r(0,-9,10,3,'#ab5656');r(1,-7,8,1,peach);r(3,-6,5,1,'#ffe9a1')
   glow(5,-4,13,'#f694525c')
  })
  at(i%2?-23:23,8,()=>{r(-3,-5,7,5,ink);r(4,-4,2,3,col);r(-2,-4,5,4,col);r(-2,-4,5,1,'#fff7ce');if(busy)r(phase%12<6?0:1,-7-phase%4,1,2,'#fff1ca90')})
  // monitor
  r(-9,11,18,2,deep);r(-3,9,6,4,ink);box(-11,3,22,10,ink);r(-10,4,20,7,'#3d354f')
  r(-9,4,18,1,state==='pending'?'#574f64':col);r(-2,7,4,2,state==='pending'?ink:col)
  if(busy){glow(0,3,12,col+'36');r(-8+phase%14,11,2,1,mint)}
  if(state==='waiting'||state==='failed'){
   const dy=phase%14<7?-1:0
   at(12,dy-14,()=>{
    box(0,0,11,12,ink);box(1,1,9,10,state==='failed'?'#ff8791':'#ffdc8a')
    r(5,2,1,5,ink);r(5,8,1,1,ink);r(1,10,2,3,ink)
   })
  }
  if(done){r(12,-11,9,8,ink);r(13,-10,7,6,mint);r(14,-8,1,1,deep);r(15,-7,2,1,deep);r(17,-8,1,1,deep);r(18,-9,1,1,deep)}
 })
}
function paintRoom(t,clock){
 c=canvas.getContext('2d');c.drawImage(bg,0,0)
 for(let i=0;i<6;i++)r(69+i*25,51+(i*7)%13,2,1,(t+i*4)%27<14?'#ffc178':'#826583')
 star(133,23,t%22<10?'#ffecca':'#9685bb')
 // Sleeping calico
 at(144,180,()=>{
  box(-13,-1,26,6,'#2a183477')
  const y=t%32<16?-6:-5
  box(-9,y,18,9,ink);box(-8,y+1,16,7,'#ffbf7e');r(2,y+1,4,4,'#c16852')
  r(-10,-7,3,4,ink);r(-4,-7,3,4,ink);box(-11,-5,11,8,ink);box(-10,-4,9,6,'#ffdb9d')
  r(-9,-2,2,1,ink);r(-5,-2,2,1,ink);r(8,-1,5,2,'#ffb470');r(12,t%24<12?-3:-2,2,3,'#fad1a4')
  if(t%35<22){let h=-12-Math.floor(t%35/6);r(0,h,3,1,'#ffe3ad');r(1,h+1,1,1,'#ffe3ad');r(0,h+2,3,1,'#ffe3ad')}
 })
 agents.forEach((a,i)=>workstation(a,i,t,seats[i]?.state || 'pending',clock-(seats[i]?.arrival || 0)))
}

function portrait(el,index) {
  el.width=el.height=28
  c=el.getContext('2d')
  box(0,0,28,28,agents[index].col+'1e')
  at(14,17,()=>person(index,5,false))
}
function draw() {
  const clock=performance.now()/1000
  paintRoom(reduced.matches?5:Math.floor(clock*8),clock)
}
return { desks:agents, portrait, draw, update(next) {
  seats=next.map((a,i)=>{
    if(!a)return null
    const before=seats[i]
    const arrived=before?.id===a.id && before?.state===a.state
    const animate=a.state==='working' && a.recent
    return {...a,arrival:arrived?before.arrival:animate?performance.now()/1000:-10}
  })
  draw()
}}
}

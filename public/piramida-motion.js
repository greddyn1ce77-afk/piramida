/* PIRΛMIDΛ. Transparent, dependency-free 240 × 144 logical stage. */
(function(root){
'use strict';
const games=[
 ['plinko','Plinko','Куля крізь штифти'],['rocket','Ракета','Забери до вибуху'],['shared-rocket','Спільна ракета','Один політ на всіх'],['up-down','Вгору/Вниз','Ціна з плечем'],['mines','Mines','Обходь міни'],['dice','Dice','Більше чи менше'],['hi-lo','Hi-Lo','Вище чи нижче'],['roulette','Рулетка','Європейська'],['keno','Keno','Збери числа'],['wheel','Колесо','Крути й вигравай'],['tower','Tower','Піднімайся вгору'],['baccarat','Баккара','Гравець, Банкір чи Нічия'],['slots','Слоти','5 барабанів']];
const TAU=Math.PI*2,G='#e7c992',D='#756044',F='#181510',clamp=x=>Math.max(0,Math.min(1,x)),ease=x=>{x=clamp(x);return x*x*(3-2*x)},at=(t,a,b)=>clamp((t-a)/(b-a)),mix=(a,b,u)=>a+(b-a)*u;
function draw(c,id,time){
 const t=((time%6)+6)%6;
 c.save();c.lineJoin='round';c.lineCap='round';
 function group(x,y,angle,fn,sx=1,sy=1){c.save();c.translate(x,y);c.rotate(angle);c.scale(sx,sy);fn();c.restore()}
 function alpha(a,fn){c.save();c.globalAlpha*=clamp(a);fn();c.restore()}
 function line(p,color=G,w=2,fill){c.beginPath();p.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));if(fill){c.closePath();c.fillStyle=fill;c.fill()}if(w){c.strokeStyle=color;c.lineWidth=w;c.stroke()}}
 function dot(x,y,r,color){if(r<=0)return;c.beginPath();c.arc(x,y,r,0,TAU);c.fillStyle=color;c.fill()}
 function rim(x,y,r,color,w){c.beginPath();c.arc(x,y,r,0,TAU);c.strokeStyle=color;c.lineWidth=w;c.stroke()}
 function box(x,y,w,h,r,fill,stroke){c.beginPath();c.roundRect(x,y,w,h,r);if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.lineWidth=1.6;c.strokeStyle=stroke;c.stroke()}}
 function ink(y,h){let g=c.createLinearGradient(0,y,0,y+h);g.addColorStop(0,'#fff0c1');g.addColorStop(.5,'#dfba78');g.addColorStop(1,'#986832');return g}
 function ball(x,y,r){let g=c.createRadialGradient(x-r*.33,y-r*.4,.1,x,y,r);g.addColorStop(0,'#fff2c9');g.addColorStop(.55,'#e4be7c');g.addColorStop(1,'#916438');dot(x,y,r,g)}
 function label(x,y,s,size,col=G){c.fillStyle=col;c.font='600 '+size+'px Arial, sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText(s,x,y)}
 function shine(x,y,p){if(p<=0||p>=1)return;alpha((1-p)*.8,()=>rim(x,y,4+10*p,G,1))}
 function windowed(fn){alpha(ease(t/.18)*(1-ease((t-5.52)/.48)),fn)}
 function card(x,y,rank,suit,ang=0,sx=1){group(x,y,ang,()=>{box(-20,-28,40,56,5,F,G);if(rank){label(-10,-16,rank,12);label(0,6,suit,23,'♥♦'.includes(suit)?'#d76758':G)}else{line([[-12,14],[0,-13],[12,14]],D,1.3);line([[-5,14],[3,-3],[10,14]],D,1)}},Math.max(.018,sx),1)}
 if(id==='plinko'){
  const xs=[111,117,129,117,105,117,129,141],ys=[7,27,42,57,72,87,102,125],times=[.35,1.03,1.48,1.96,2.44,2.96,3.50,4.05];
  for(let i=0;i<6;i++)for(let j=0;j<=i;j++){let x=117+(j-i/2)*24,y=32+15*i;dot(x,y,2.1,D);if(x===xs[i+1])shine(x,y,(t-times[i+1])/.4)}
  for(let i=0;i<7;i++)box(73+i*12,130,9,2,1,i===5&&t>4.05&&t<5.4?G:D);
  let i=times.findIndex((v,j)=>j>0&&t<v)-1;if(i<0)i=t<times[0]?0:6;
  let u=at(t,times[i],times[i+1]);alpha(ease(at(t,.1,.38))*(1-ease(at(t,4.85,5.45))),()=>ball(mix(xs[i],xs[i+1],u),i?mix(ys[i],ys[i+1],u)-42*u*(1-u):mix(ys[0],ys[1],u*u),4.3));
 }else if(id==='rocket'||id==='shared-rocket'){
  const shared=id==='shared-rocket',start=shared?1.7:1.04;
  const pos=s=>{let u=at(s,start,4.95)**1.65;return [36+160*u,117-27*u-78*u*u,u]};
  if(shared)for(let j=0;j<3;j++){let u=ease(at(t,.12+j*.1,1.48));alpha((1-u)*ease(t/.18),()=>ball(mix(17+j*31,36,u),mix(56+(j%2)*14,117,u),3.7))}
  windowed(()=>{let [x,y,u]=pos(t);
   for(let j=1;j<=16;j++){let p=pos(t-j*.046);alpha(.6*(1-j/17)*Math.min(u*6,1),()=>dot(p[0],p[1],1.5-j*.05,G))}
   group(x,y,Math.atan2(-27-156*u,160),()=>{let fire=(5+13*ease(at(t,start-.65,start+.2)))*(1+.12*Math.sin(22*t));line([[-7,-2],[-8-fire,0],[-7,2]],G,0,'#b17f43');line([[-7,-1],[-9-fire*.55,0],[-7,1]],G,0,'#fff0b8');line([[-9,-2],[-12,-8],[0,-4],[-1,4],[-12,8],[-9,2]],G,0,'#ae854e');line([[-9,-3],[-4,-5],[4,-5],[14,0],[4,5],[-4,5],[-9,3]],G,.7,ink(-5,10));dot(3,0,2.5,'#413622');dot(3,-.6,1.1,'#f3d9a1')})});
 }else if(id==='up-down'){
  const pts=[[28,117],[58,96],[75,103],[102,69],[124,83],[151,49],[166,57],[199,29]];
  alpha(.35,()=>line(pts,D,1));let s=at(t,.22,4.9)*7,i=Math.min(6,Math.floor(s)),u=ease(s-i),tip=[mix(pts[i][0],pts[i+1][0],u),mix(pts[i][1],pts[i+1][1],u)];
  windowed(()=>{line([...pts.slice(0,i+1),tip],G,2.8);ball(...tip,3.4);shine(...tip,(t-4.9)/.55)});
 }else if(id==='mines'||id==='keno'){
  const mines=id==='mines',cols=mines?3:4,seq=mines?[3,1,5]:[1,6,0,3],sz=mines?27:25;
  for(let i=0;i<cols*2;i++){let x=120+(i%cols-(cols-1)/2)*(sz+5),y=66+Math.floor(i/cols)*(sz+5),idx=seq.indexOf(i),u=idx<0?0:at(t,.55+.85*idx,1.08+.85*idx),rev=t>5?1-ease(at(t,5,5.85)):1,flip=ease(u)*rev;
   group(x,y,0,()=>{box(-sz/2,-sz/2,sz,sz,5,flip>.5?ink(-13,26):F,flip>.5?G:D);if(flip>.5){if(mines)line([[-6,-2],[-3,-6],[3,-6],[6,-2],[0,6]],G,0,'#634824');else label(0,1,[7,12,16,24,31,42,49,60][i],12,'#423221')}},mines?Math.max(.03,Math.abs(Math.cos(Math.PI*flip))):1,1);
   if(idx>=0)shine(x,y,(t-1-.85*idx)/.42)}
 }else if(id==='dice'){
  const patterns=[[],[[0,0]],[[-1,-1],[1,1]],[[-1,-1],[0,0],[1,1]],[[-1,-1],[-1,1],[1,-1],[1,1]],[[-1,-1],[-1,1],[0,0],[1,-1],[1,1]],[[-1,-1],[-1,0],[-1,1],[1,-1],[1,0],[1,1]]];
  [0,1].forEach(j=>{let u=at(t,.45+j*.28,2.65+j*.28),v=1-(1-u)**2,hop=Math.abs(Math.sin(u*Math.PI*2.7))*(1-u)*33;
   let cx=j?150:84,cy=j?82:104;alpha(.25,()=>dot(cx,cy+13,11-hop*.1,'#000'));group(cx,cy-hop,-.2+j*.45+TAU*v,()=>{let s=j?42:34;box(-s/2,-s/2,s,s,7,F,G);let face=u<1?1+((Math.floor(v*12)+(j?4:1))%6):(j?5:2);patterns[face].forEach(([x,y])=>ball(x*s*.24,y*s*.24,s*.062))},1,1-.16*Math.sin(v*Math.PI*4)**2)});
 }else if(id==='hi-lo'){
  card(91,83,'7','♦',-.17);let phase=ease(at(t,1.0,1.8))*(1-ease(at(t,4.6,5.4))),away=Math.abs(Math.cos(Math.PI*phase));
  card(144,78-5*Math.sin(Math.PI*phase),phase>.5?'K':'',phase>.5?'♠':'',.12,away);
 }else if(id==='roulette'||id==='wheel'){
  let wheel=id==='wheel',cx=126,cy=79,r=43,N=wheel?10:28,u=at(t,.25,4.85),v=1-(1-u)**3,angle=TAU*2*v;
  group(cx,cy,angle,()=>{for(let i=0;i<N;i++){const a=i*TAU/N;c.beginPath();c.moveTo(0,0);c.arc(0,0,r,a,a+TAU/N);c.closePath();c.fillStyle=i%2?'#30271d':'#1c1916';c.fill();line([[Math.cos(a)*(wheel?5:31),Math.sin(a)*(wheel?5:31)],[Math.cos(a)*r,Math.sin(a)*r]],D,1)}rim(0,0,r,G,2);if(!wheel)rim(0,0,31,D,1);ball(0,0,5)});
  if(wheel){group(cx,cy-r-8,-.34*Math.sin(angle*N)*((1-u)**.55),()=>line([[-5,-1],[5,-1],[0,9]],G,0,G))}
  else{let a=-3*TAU*v-.5,rr=39-5*ease(at(t,3.6,4.8));ball(cx+rr*Math.cos(a),cy+rr*Math.sin(a),3.7)}
 }else if(id==='tower'){
  for(let j=0;j<3;j++)box(73+j*32,112,29,14,3,F,D);
  for(let k=0;k<4;k++){let start=.26+k*.73,u=at(t,start,start+.55),base=102-k*19,drop=(1-u*u)*22,bounce=u===1?Math.max(0,1-(t-start-.55)/.3)*Math.abs(Math.sin((t-start-.55)*13))*3:0;
   alpha(ease(u*4)*(1-ease(at(t,4.85,5.7))),()=>box(84+k*10,base-drop-bounce,33,15,3,ink(base-drop-2,18),G))}
 }else if(id==='baccarat'){
  [0,1].forEach(j=>{let u=ease(at(t,.24+j*.65,1.12+j*.65)),a=(j?.13:-.13)*u;alpha(u*(1-ease(at(t,5,5.75))),()=>card(mix(177,95+53*j,u),mix(30,83,u),j?'K':'9',j?'♥':'♠',a))});
 }else if(id==='slots'){
  const symbols=['7','♦','♠','♥','7','♣'];
  for(let j=0;j<5;j++){let x=41+j*32,u=at(t,.28,2.3+j*.38),v=1-(1-u)**3,offset=v*6*32;
   box(x,59,28,47,5,F,D);c.save();c.beginPath();c.rect(x+2,61,24,43);c.clip();
   for(let k=-1;k<=7;k++){let s=symbols[(k+j+12)%6];label(x+14,84+k*32-offset,s,18,'♦♥'.includes(s)?'#ce745f':G)}c.restore();shine(x+14,82,(t-2.3-j*.38)/.3)}
 }
 c.restore();
}
function mount(canvas,id,options={}){
 if(!games.some(g=>g[0]===id))throw Error('Unknown PIRAMIDA game: '+id);
 const c=canvas.getContext('2d'), media=matchMedia('(prefers-reduced-motion: reduce)');
 const offset=options.offset??games.findIndex(g=>g[0]===id)*.37;
 let elapsed=offset,previous=null,frame=0,visible=false,disposed=false;
 function paint(t){const width=Math.max(1,canvas.clientWidth),height=Math.max(1,canvas.clientHeight),dpr=Math.min(devicePixelRatio||1,2),w=Math.round(width*dpr),h=Math.round(height*dpr);
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
 c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,w,h);let s=Math.min(w/240,h/144);c.setTransform(s,0,0,s,(w-240*s)/2,(h-144*s)/2);draw(c,id,t)}
 function tick(now){if(disposed)return;if(previous!==null)elapsed+=Math.min(.1,(now-previous)/1000);previous=now;paint(elapsed);frame=requestAnimationFrame(tick)}
 function sync(){cancelAnimationFrame(frame);previous=null;if(disposed)return;if(media.matches){paint(3.9);return}if(visible&&!document.hidden)frame=requestAnimationFrame(tick)}
 const io=new IntersectionObserver(es=>{visible=es[0].isIntersecting;sync()});io.observe(canvas);
 const ro=new ResizeObserver(()=>paint(media.matches?3.9:elapsed));ro.observe(canvas);
 media.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);paint(media.matches?3.9:elapsed);
 return ()=>{disposed=true;cancelAnimationFrame(frame);io.disconnect();ro.disconnect();media.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync)};
}
root.PiramidaMotion={games,draw,mount};
})(globalThis);

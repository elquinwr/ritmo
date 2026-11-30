/* Ritmo diario v3 — Orba virtual con modo Aprender (reto diario tipo Simon) y modo Tocar (comportamiento de fábrica).
   Codec SysEx del Orba basado en holofermes/orba-protocol (MIT). No afiliado a Artiphon. */
(()=>{
'use strict';
const APP_VER='4.9';
// sin zoom por pellizco ni doble toque (también en iOS)
['gesturestart','gesturechange','gestureend'].forEach(t=>document.addEventListener(t,e=>e.preventDefault(),{passive:false}));
document.addEventListener('touchmove',e=>{if(e.touches&&e.touches.length>1&&!e.target.closest('#orba'))e.preventDefault()},{passive:false});
let _lt=0;document.addEventListener('touchend',e=>{const n=Date.now();if(n-_lt<300&&!e.target.closest('#sheet,#orba'))e.preventDefault();_lt=n},{passive:false});
const $=s=>document.querySelector(s);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const mod=(a,n)=>((a%n)+n)%n;
const dkey=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const today=dkey(new Date());
function seedOf(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0}
function rng(a){return()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}

/* ============ Estado persistente ============ */
const SK='ritmo-diario:v2';
const DEF={snd:'drum',lat:0,mem:false,slow:false,any:false,midiSnd:false,map:null,mode:'learn',run:'daily',
  bpm:100,key:0,minor:false,scaleB:'dia',scaleL:'pen',quant:true,met:true,tilt:false,orbaPlays:true,touchVel:true,lh:1,bg:'blanco',gap:true,pre:{0:null,1:null,2:null,3:null}};
let S={level:1,unlocked:1,prog:{},solved:{},done:{},daily:{},prac:{},set:{...DEF}};
try{const s=localStorage.getItem(SK);if(s){const o=JSON.parse(s);S=Object.assign(S,o);S.set=Object.assign({...DEF},o.set||{})}
 else{const v1=localStorage.getItem('ritmo-diario:v1');if(v1){const o=JSON.parse(v1);if(o&&o.done)S.done=o.done}}}catch(e){}
const save=()=>{try{localStorage.setItem(SK,JSON.stringify(S))}catch(e){}};
if(!S.daily[today]){S.daily[today]={level:S.level};save()}
if(!S.set.v48){S.set.lh=1;S.set.gap=true;S.set.bg=S.set.bg||'blanco';S.set.v48=1;save()} // v4.8: Equilibrada por defecto (sin petardeo)

/* ============ Motor de audio ============ */
const AE={ctx:null,bus:{},drums:null};
const DRUM=['kick','snare','hhc','hho','tomL','tomH','shaker','crash'];
const CHOKE={2:1,4:1,8:1};
const DGAIN={kick:1,snare:1,hhc:1.5,hho:1.35,tomL:1.5,tomH:1.35,shaker:1.2,crash:1.1,clap:1.1};
function ac(){
  if(!AE.ctx){
    const C=window.AudioContext||window.webkitAudioContext,LH=['interactive',.03,'playback'][S.set.lh|0]||'interactive';
    let c;try{c=AE.ctx=new C({latencyHint:LH})}catch(e){c=AE.ctx=new C()}
    // Cadena de salida con margen: mezcla → compresor suave → limitador rápido → recorte suave (nunca pasa de 1, sin chasquidos de saturación)
    const comp=c.createDynamicsCompressor();comp.threshold.value=-16;comp.ratio.value=2.5;comp.knee.value=12;comp.attack.value=.006;comp.release.value=.2;
    const lim=c.createDynamicsCompressor();lim.threshold.value=-4;lim.knee.value=0;lim.ratio.value=20;lim.attack.value=.001;lim.release.value=.08;
    const sc=c.createWaveShaper(),N=2048,cv=new Float32Array(N);for(let i=0;i<N;i++){const x=i/(N-1)*2-1,a=Math.abs(x);cv[i]=a<.8?x:Math.sign(x)*(.8+.2*Math.tanh((a-.8)/.2))}sc.curve=cv;sc.oversample='2x';
    const master=c.createGain();master.gain.value=.62;master.connect(comp).connect(lim).connect(sc).connect(c.destination);AE.out=sc;
    const rev=c.createConvolver();rev.buffer=impulse(c,1.6,3.2);const ret=c.createGain();ret.gain.value=.32;rev.connect(ret).connect(master);
    const mk=(name,g,send)=>{const b=c.createGain();b.gain.value=g;b.connect(master);const s=c.createGain();s.gain.value=send;b.connect(s).connect(rev);AE.bus[name]=b};
    mk('drum',.85,.08);mk('bass',.75,.03);mk('chord',.6,.28);mk('lead',.65,.22);mk('click',.6,0);
    AE.noise=noiseBuf(c,1);
    renderDrums(c.sampleRate).then(d=>AE.drums=d).catch(()=>{});
  }
  if(AE.ctx.state==='suspended')AE.ctx.resume();
  return AE.ctx;
}
function noiseBuf(c,sec){const b=c.createBuffer(1,Math.ceil(c.sampleRate*sec),c.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1;return b}
function impulse(c,sec,decay){const n=Math.ceil(c.sampleRate*sec),b=c.createBuffer(2,n,c.sampleRate);
  for(let ch=0;ch<2;ch++){const d=b.getChannelData(ch);for(let i=0;i<n;i++){const x=i/n;d[i]=(Math.random()*2-1)*Math.pow(1-x,decay)*(i<c.sampleRate*.012?i/(c.sampleRate*.012):1)}}return b}

/* --- Batería pre-renderizada (OfflineAudioContext) --- */
async function renderDrums(sr){
  const R=async(dur,level,fn)=>{const oc=new OfflineAudioContext(1,Math.ceil(sr*dur),sr);const out=oc.createGain();out.connect(oc.destination);fn(oc,out);
    const b=await oc.startRendering(),d=b.getChannelData(0);let p=0;for(let i=0;i<d.length;i++)p=Math.max(p,Math.abs(d[i]));if(p>0){const k=level/p;for(let i=0;i<d.length;i++)d[i]*=k}return b};
  const env=(oc,node,a,peak,dec,t0=0)=>{const g=oc.createGain();g.gain.setValueAtTime(0,t0);g.gain.linearRampToValueAtTime(peak,t0+a);g.gain.exponentialRampToValueAtTime(.0005,t0+a+dec);node.connect(g);return g};
  const nz=(oc,t0=0,dur=2)=>{const s=oc.createBufferSource();s.buffer=noiseBuf(oc,dur);s.start(t0);return s};
  const filt=(oc,node,type,f,q)=>{const b=oc.createBiquadFilter();b.type=type;b.frequency.value=f;if(q!=null)b.Q.value=q;node.connect(b);return b};
  const sine=(oc,f0,f1,t1,type='sine')=>{const o=oc.createOscillator();o.type=type;o.frequency.setValueAtTime(f0,0);if(f1)o.frequency.exponentialRampToValueAtTime(f1,t1);o.start(0);return o};
  const shaper=(oc,node,amt)=>{const w=oc.createWaveShaper(),n=1024,cv=new Float32Array(n);for(let i=0;i<n;i++){const x=i/(n-1)*2-1;cv[i]=Math.tanh(amt*x)/Math.tanh(amt)}w.curve=cv;node.connect(w);return w};
  const metal=(oc,mult)=>{const g=oc.createGain();[263,400,421,474,587,845].forEach(f=>{const o=oc.createOscillator();o.type='square';o.frequency.value=f*mult;o.connect(g);o.start(0)});g.gain.value=.15;return g};
  const kits={
    kick:R(.6,1,(oc,out)=>{const o=oc.createOscillator();o.frequency.setValueAtTime(180,0);o.frequency.exponentialRampToValueAtTime(55,.07);o.frequency.exponentialRampToValueAtTime(42,.45);o.start(0);
      const b=env(oc,o,.002,1,.48);shaper(oc,b,2.4).connect(out);
      env(oc,filt(oc,nz(oc),'highpass',2200),.0005,.35,.012).connect(out)}),
    snare:R(.45,.95,(oc,out)=>{env(oc,sine(oc,230,175,.1,'triangle'),.001,.7,.13).connect(out);env(oc,sine(oc,340,300,.08),.001,.35,.07).connect(out);
      const n=filt(oc,filt(oc,nz(oc),'highpass',1400),'peaking',5200,.9);env(oc,n,.001,.85,.24).connect(out)}),
    hhc:R(.22,1,(oc,out)=>{const m=filt(oc,filt(oc,metal(oc,.8),'bandpass',8200,.8),'highpass',5200);env(oc,m,.0008,1,.07).connect(out);
      env(oc,filt(oc,nz(oc),'bandpass',7000,.9),.0008,.6,.05).connect(out)}),
    hho:R(1,.92,(oc,out)=>{const m=filt(oc,filt(oc,metal(oc,.8),'bandpass',7800,.7),'highpass',4800);env(oc,m,.001,1,.6).connect(out);
      env(oc,filt(oc,nz(oc),'bandpass',6500,.8),.001,.55,.5).connect(out)}),
    tomL:R(.7,1,(oc,out)=>{env(oc,sine(oc,230,125,.18),.002,1,.5).connect(out);env(oc,sine(oc,460,250,.18,'triangle'),.002,.45,.22).connect(out);
      env(oc,filt(oc,nz(oc),'bandpass',2600,1),.0005,.55,.03).connect(out);env(oc,filt(oc,nz(oc),'lowpass',900),.002,.25,.18).connect(out)}),
    tomH:R(.6,1,(oc,out)=>{env(oc,sine(oc,330,190,.15),.002,1,.4).connect(out);env(oc,sine(oc,660,380,.15,'triangle'),.002,.4,.18).connect(out);
      env(oc,filt(oc,nz(oc),'bandpass',3200,1),.0005,.5,.025).connect(out)}),
    shaker:R(.22,.75,(oc,out)=>{const n=filt(oc,filt(oc,nz(oc),'bandpass',6800,1.3),'highpass',3500);const g=oc.createGain();n.connect(g);g.connect(out);
      g.gain.setValueAtTime(0,0);g.gain.linearRampToValueAtTime(1,.018);g.gain.exponentialRampToValueAtTime(.25,.05);g.gain.linearRampToValueAtTime(.5,.07);g.gain.exponentialRampToValueAtTime(.0005,.18)}),
    crash:R(2.4,.8,(oc,out)=>{const m=filt(oc,metal(oc,1.37),'highpass',5200);env(oc,m,.002,.8,2.0).connect(out);env(oc,filt(oc,nz(oc,0,2.4),'highpass',4200),.002,1,1.7).connect(out)}),
    clap:R(.5,.75,(oc,out)=>{const n=filt(oc,filt(oc,nz(oc),'bandpass',1150,1.1),'highpass',600);const g=oc.createGain();n.connect(g);g.connect(out);
      g.gain.setValueAtTime(0,0);[0,.012,.024].forEach(t=>{g.gain.setValueAtTime(1,t);g.gain.exponentialRampToValueAtTime(.08,t+.01)});
      g.gain.setValueAtTime(.8,.034);g.gain.exponentialRampToValueAtTime(.0005,.32)}),
    shake:R(.12,.35,(oc,out)=>{env(oc,filt(oc,nz(oc),'bandpass',9000,1.5),.01,1,.07).connect(out)})
  };
  const out={};for(const k in kits)out[k]=await kits[k];return out;
}
function playDrum(id,t,vel){const c=AE.ctx;if(!AE.drums||!AE.drums[id])return null;
  const s=c.createBufferSource();s.buffer=AE.drums[id];const g=c.createGain();g.gain.value=(DGAIN[id]||1)*(.45+.55*(vel==null?.85:vel));
  s.connect(g).connect(AE.bus.drum);s.start(Math.max(t,c.currentTime));return{s,g}}
function choke(v,t){if(!v)return;try{v.g.gain.setTargetAtTime(0,t,.025);v.s.stop(t+.25)}catch(e){}}

/* --- Sintes melódicos (sustractivo para el bajo, PM/FM para acordes y lead) --- */
const mtof=m=>440*Math.pow(2,(m-69)/12);
let BRIGHT_TILT=0;
function holdAt(p,t){if(p.cancelAndHoldAtTime)p.cancelAndHoldAtTime(t);else{const v=p.value;p.cancelScheduledValues(t);p.setValueAtTime(v,t)}}
function voiceBase(c,t,peak,a,d,s){const amp=c.createGain();amp.gain.setValueAtTime(0,t);amp.gain.linearRampToValueAtTime(peak,t+a);amp.gain.setTargetAtTime(peak*s,t+a,d/3);return amp}
function bassNote(m,t,vel){
  const c=AE.ctx,f=mtof(m),o1=c.createOscillator(),o2=c.createOscillator(),g2=c.createGain(),fl=c.createBiquadFilter();
  o1.type='sawtooth';o1.frequency.value=f;o2.type='square';o2.frequency.value=f/2;g2.gain.value=.55;
  fl.type='lowpass';fl.Q.value=7;const base=170+BRIGHT_TILT*500;
  fl.frequency.setValueAtTime(base+1800*vel,t);fl.frequency.setTargetAtTime(base*1.6,t+.005,.09);
  const amp=voiceBase(c,t,.42*(.5+vel*.5),.004,.5,.75);
  o1.connect(fl);o2.connect(g2).connect(fl);fl.connect(amp).connect(AE.bus.bass);o1.start(t);o2.start(t);
  return mkVoice([o1,o2],amp,fl,base*1.6,.09,[o1,o2])}
function fmNote(bus,m,t,vel,P){
  const c=AE.ctx,f=mtof(m),car=c.createOscillator(),md=c.createOscillator(),mg=c.createGain(),fl=c.createBiquadFilter();
  car.type=P.wave||'sine';car.frequency.value=f;md.frequency.value=f*P.ratio;
  mg.gain.setValueAtTime(P.index*f*(.6+vel*.6),t);mg.gain.exponentialRampToValueAtTime(Math.max(.5,P.idxEnd*f),t+P.idxT);
  md.connect(mg).connect(car.frequency);
  fl.type='lowpass';fl.Q.value=.7;const fc=P.cut*(1+BRIGHT_TILT*1.5);fl.frequency.value=fc;
  const amp=voiceBase(c,t,P.peak*(.45+vel*.55),P.a,P.d,P.s);
  car.connect(fl).connect(amp).connect(bus);car.start(t);md.start(t);
  let extra=[];
  if(P.tine){const tn=c.createOscillator(),tg=c.createGain();tn.frequency.value=f*P.tine;tg.gain.setValueAtTime(P.peak*.12*vel,t);tg.gain.exponentialRampToValueAtTime(.0001,t+.25);tn.connect(tg).connect(bus);tn.start(t);tn.stop(t+.3)}
  return mkVoice([car,md],amp,fl,fc,P.r,[car,md].concat(extra))}
function mkVoice(oscs,amp,fl,fc,r,stopList){
  return{fc,released:false,
    release(t){if(this.released)return;this.released=true;holdAt(amp.gain,t);amp.gain.setTargetAtTime(0,t,r/3);stopList.forEach(o=>{try{o.stop(t+r*3+.06)}catch(e){}})},
    bend(cents){const t=AE.ctx.currentTime;oscs.forEach(o=>o.detune.setTargetAtTime(cents,t,.02))},
    bright(x){fl.frequency.setTargetAtTime(fc*(1+x*3),AE.ctx.currentTime,.03)}}}
const EP={ratio:1,index:1.6,idxEnd:.12,idxT:1.4,a:.003,d:2.6,s:.18,r:.5,peak:.13,cut:5200,tine:7};
const LEAD={ratio:2,index:1.1,idxEnd:.35,idxT:.5,a:.012,d:.6,s:.6,r:.35,peak:.2,cut:2600,wave:'sine'};
function click(t,strong){const c=AE.ctx;t=Math.max(t,c.currentTime);
  const o=c.createOscillator(),g=c.createGain();o.frequency.value=strong?1760:1320;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(strong?.5:.32,t+.001);g.gain.exponentialRampToValueAtTime(.0005,t+.035);
  o.connect(g).connect(AE.bus.click);o.start(t);o.stop(t+.05);
  const n=c.createBufferSource(),bp=c.createBiquadFilter(),ng=c.createGain();n.buffer=AE.noise;bp.type='bandpass';bp.frequency.value=strong?4200:3400;bp.Q.value=2;
  ng.gain.setValueAtTime(.25,t);ng.gain.exponentialRampToValueAtTime(.0005,t+.012);n.connect(bp).connect(ng).connect(AE.bus.click);n.start(t);n.stop(t+.02)}

/* ============ Orba en SVG ============ */
const NS='http://www.w3.org/2000/svg',R_HUB=150,R_PAD=452,R_BODY=486;
const el=(n,a,p)=>{const e=document.createElementNS(NS,n);for(const k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e};
const P2=(r,deg)=>{const a=(deg-90)*Math.PI/180;return[+(r*Math.cos(a)).toFixed(2),+(r*Math.sin(a)).toFixed(2)]};
function sector(r0,r1,a0,a1){const p1=P2(r1,a0),p2=P2(r1,a1),p3=P2(r0,a1),p4=P2(r0,a0);
  return`M${p1}A${r1} ${r1} 0 0 1 ${p2}L${p3}A${r0} ${r0} 0 0 0 ${p4}Z`}
const ICONS={
  1:'<ellipse cx="0" cy="-8" rx="15" ry="6"/><path d="M-15 -8V8c0 4 7 7 15 7s15-3 15-7V-8"/><path d="M6 -14L18 -30"/>',
  2:'<path d="M-24 4h30l10-8h10v14h-10l-10-6h-30z"/><circle cx="20" cy="-6" r="1.6"/><circle cx="20" cy="8" r="1.6"/>',
  3:'<rect x="-16" y="-16" width="32" height="32" rx="2"/><path d="M-5 -16v18M6 -16v18M-16 2h32"/>',
  4:'<path d="M-18 -4h22l12-8v24l-12-8h-22z"/><path d="M-8 -4v-8M0 -4v-8"/>',
  5:'<path d="M-18 -10l14 10-14 10z" class="fill"/><path d="M4 -10v20M12 -10v20"/>',
  6:'<circle cx="0" cy="0" r="12" class="fill"/>',
  7:'<path d="M-12 14l7-28h10l7 28z"/><path d="M0 8L12 -12"/>',
  8:'<path d="M-4 12V-14l12 5"/><ellipse cx="-10" cy="12" rx="7" ry="5" class="fill"/>'
};
const ICOL={5:'#3ee07f',6:'#ff4b3e'};
const padEl={},ledEl={};let ringEl,aBtn,rimEl,svg,aGlyph,cLab;
function buildOrba(){
  // Capa fija (se dibuja una sola vez como imagen): sombra, aro, cuerpo, nervios y centro. Así encender un LED no obliga a recalcular la sombra.
  const st=el('svg',{xmlns:NS,viewBox:'-600 -600 1200 1200',width:1200,height:1200});
  st.innerHTML=`<defs>
   <radialGradient id="gBody" cx="38%" cy="30%" r="80%"><stop offset="0" stop-color="#2a2a2f"/><stop offset=".55" stop-color="#161619"/><stop offset="1" stop-color="#0b0b0d"/></radialGradient>
   <linearGradient id="gRim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a3a40"/><stop offset=".5" stop-color="#151518"/><stop offset="1" stop-color="#060607"/></linearGradient>
   <radialGradient id="gHub" cx="45%" cy="35%" r="75%"><stop offset="0" stop-color="#1d1d21"/><stop offset="1" stop-color="#0a0a0c"/></radialGradient>
   <filter id="fSh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#000" flood-opacity=".55"/></filter>
  </defs>`;
  el('circle',{r:500,fill:'url(#gRim)',filter:'url(#fSh)'},st);
  el('circle',{r:R_BODY,fill:'url(#gBody)'},st);
  for(let k=0;k<8;k++){const a=k*45,p0=P2(R_HUB+8,a),p1=P2(R_PAD-6,a),c1=P2(R_PAD-6,a-7.4),c2=P2(R_PAD-6,a+7.4);
    const d=`M${p0}L${p1}M${c1}A${R_PAD-6} ${R_PAD-6} 0 0 1 ${c2}`;
    el('path',{d,stroke:'#050506','stroke-width':16,'stroke-linecap':'round',fill:'none'},st);
    el('path',{d,stroke:'#2e2e34','stroke-width':3,'stroke-linecap':'round',fill:'none',transform:'translate(-2,-3)'},st);
    const h=P2(R_HUB+14,a);el('circle',{cx:h[0],cy:h[1],r:6,fill:'#040405'},st)}
  el('circle',{r:R_HUB,fill:'url(#gHub)',stroke:'#000','stroke-width':6},st);
  el('circle',{r:112,fill:'#0c0c0e',stroke:'#1f1f23','stroke-width':4},st);
  const img=new Image();img.alt='';img.className='orbaimg';img.draggable=false;
  img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(st));
  // Capa viva (sin filtros): brillos de pads, números, LEDs y botón A
  svg=el('svg',{viewBox:'-520 -520 1040 1040','aria-label':'Orba'});
  svg.innerHTML=`<defs>
   <radialGradient id="gLit" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset="1" stop-color="#fff" stop-opacity=".03"/></radialGradient>
   ${Object.entries({g:'#3ee07f',r:'#ff4b3e',o:'#ff9d2e',w:'#f4f4f6'}).map(([k,c])=>`<radialGradient id="gL${k}"><stop offset="0" stop-color="${c}" stop-opacity=".75"/><stop offset=".35" stop-color="${c}" stop-opacity=".3"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`).join('')}
  </defs>`;
  rimEl=el('circle',{r:494,fill:'none',stroke:'#fff','stroke-width':12,opacity:0},svg);
  for(let k=1;k<=8;k++)padEl[k]=el('path',{d:sector(R_HUB,R_PAD,(k-1)*45,k*45),fill:'url(#gLit)',opacity:0},svg);
  for(let k=1;k<=8;k++){
    const a=k*45-7,pn=P2(392,a),pi=P2(316,a-2),rot=a;
    const t=el('text',{x:0,y:0,transform:`translate(${pn}) rotate(${rot})`,'text-anchor':'middle','dominant-baseline':'central',
      fill:'#f2f2f4','font-size':58,'font-weight':600,'font-family':'Inter,system-ui,sans-serif','pointer-events':'none'},svg);t.textContent=k;
    const ic=el('g',{transform:`translate(${pi}) rotate(${rot-90})`,fill:'none',stroke:ICOL[k]||'#e8e8ec','stroke-width':4,'stroke-linejoin':'round','stroke-linecap':'round','pointer-events':'none'},svg);
    ic.innerHTML=ICONS[k].replace(/class="fill"/g,`fill="${ICOL[k]||'#e8e8ec'}"`);
    const pl=P2(440,(k-1)*45+22.5);
    ledGlow[k]=el('circle',{cx:pl[0],cy:pl[1],r:30,fill:'url(#gLg)',opacity:0,'pointer-events':'none'},svg);
    ledEl[k]=el('circle',{cx:pl[0],cy:pl[1],r:8,fill:'#0d3a20'},svg);
  }
  aBtn=el('g',{class:'abtn'},svg);
  ringEl=el('circle',{r:100,fill:'none',stroke:'#ececf0','stroke-width':6,opacity:.9},aBtn);
  aGlyph=el('path',{d:'M-34 44L0 -48L34 44M-20 8H20',stroke:'#ececf0','stroke-width':10,'stroke-linecap':'round','stroke-linejoin':'round',fill:'none'},aBtn);
  cLab=el('text',{x:0,y:4,'text-anchor':'middle','dominant-baseline':'central','font-size':112,'font-weight':600,'font-family':'Inter,system-ui,sans-serif',fill:'#fff',opacity:0,'pointer-events':'none'},aBtn);
  const box=$('#orba');box.appendChild(img);box.appendChild(svg);
}
/* LEDs: estado base + destellos */
const ledBase={},ledTimers={},ledGlow={};
const LC={g:'#3ee07f',r:'#ff4b3e',o:'#ff9d2e',w:'#f4f4f6',off:'#0d3a20'};
function paintLed(k,col){const e=ledEl[k];if(!e)return;e.setAttribute('fill',col?LC[col]:LC.off);const g=ledGlow[k];if(col){g.setAttribute('fill','url(#gL'+col+')');g.setAttribute('opacity',1)}else g.setAttribute('opacity',0)}
function setLed(k,col){ledBase[k]=col;if(!ledTimers[k])paintLed(k,col)}
function flashLed(k,col,ms){clearTimeout(ledTimers[k]);paintLed(k,col);ledTimers[k]=setTimeout(()=>{ledTimers[k]=0;paintLed(k,ledBase[k])},ms||140)}
function padGlow(k,on){if(padEl[k])padEl[k].setAttribute('opacity',on?1:0)}
function flashPad(k,ms,col){padGlow(k,1);flashLed(k,col||'g',ms||140);setTimeout(()=>{if(!heldPads[k])padGlow(k,0)},ms||140)}
function center(t,col){if(t==null){cLab.setAttribute('opacity',0);aGlyph.setAttribute('opacity',1);return}cLab.textContent=t;cLab.setAttribute('fill',col||'#fff');cLab.setAttribute('font-size',String(t).length>2?60:112);cLab.setAttribute('opacity',1);aGlyph.setAttribute('opacity',0)}
function ring(col,op){ringEl.setAttribute('stroke',col);ringEl.setAttribute('opacity',op)}
function ringPulse(strong,col){ring(col||'#ffffff',1);ringEl.setAttribute('stroke-width',strong?12:9);setTimeout(()=>{ring('#ececf0',.9);ringEl.setAttribute('stroke-width',6)},90)}

/* ============ Entrada (puntero, teclado) ============ */
const ptrs=new Map(),heldPads={};
function polar(e){const r=svg.getBoundingClientRect(),x=(e.clientX-r.left)/r.width*1040-520,y=(e.clientY-r.top)/r.height*1040-520;
  let ang=Math.atan2(x,-y)*180/Math.PI;if(ang<0)ang+=360;return{r:Math.hypot(x,y),ang}}
function bindInput(){
  ['touchstart','touchmove','touchend'].forEach(ev=>svg.addEventListener(ev,e=>{if(e.cancelable)e.preventDefault()},{passive:false}));
  svg.addEventListener('pointerdown',e=>{e.preventDefault();ac();const{r,ang}=polar(e);
    if(r<=R_HUB-10){ptrs.set(e.pointerId,{type:'a'});svg.setPointerCapture(e.pointerId);aDown();return}
    if(r>R_PAD+4){if(r<=520)bump();return}
    if(r<R_HUB)return;
    const k=Math.floor(ang/45)+1;const p={type:'pad',k,ang0:ang,last:ang,acc:0,r,r0:r,t:performance.now()};ptrs.set(e.pointerId,p);svg.setPointerCapture(e.pointerId);
    p.s0=csize(e);p.pr0=e.pressure;p.press=0;padDown(k,p,performance.now(),velFrom(e))});
  svg.addEventListener('pointermove',e=>{const p=ptrs.get(e.pointerId);if(!p||p.type!=='pad')return;const{r,ang}=polar(e);
    if(r>=R_HUB&&r<=R_PAD+4){const k=Math.floor(ang/45)+1;
      if(k!==p.k&&!(mode==='play'&&(PL.aHeld||PL.fn))){padUp(p.k,p);Object.assign(p,{k,ang0:ang,last:ang,acc:0,r,r0:r,t:performance.now(),h:null,ev:null});padDown(k,p,performance.now(),.8);return}}
    p.press=pressFrom(e,p);learnSize(csize(e));let d=ang-p.last;if(d>180)d-=360;if(d<-180)d+=360;p.last=ang;p.acc+=d;p.r=r;padMove(p,d)});
  const up=e=>{const p=ptrs.get(e.pointerId);if(!p)return;ptrs.delete(e.pointerId);if(p.type==='a')aUp();else padUp(p.k,p)};
  svg.addEventListener('pointerup',up);svg.addEventListener('pointercancel',up);
  const keyPtr={};
  document.addEventListener('keydown',e=>{if(e.repeat||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)||sheetOpen)return;
    if(e.key==='a'||e.key==='A'){ac();aDown();return}
    const k=+e.key;if(k>=1&&k<=8){ac();const p={type:'pad',k,ang0:0,last:0,acc:0,r:300,t:performance.now()};keyPtr[k]=p;padDown(k,p,performance.now(),.8)}});
  document.addEventListener('keyup',e=>{if(e.key==='a'||e.key==='A'){aUp();return}const k=+e.key;if(keyPtr[k]){padUp(k,keyPtr[k]);delete keyPtr[k]}});
  document.addEventListener('contextmenu',e=>e.preventDefault());
}
// Pads "capacitivos": velocidad por la huella del dedo al tocar y Press (aftertouch) si aprietas más
const TR_={min:1e9,max:0,n:0};try{Object.assign(TR_,JSON.parse(localStorage.getItem('ritmo-touch')||'{}'))}catch(e){}
function csize(e){const w=Math.max(e.width||0,e.height||0);return w>1.5?w:0}
function learnSize(sz){if(!sz)return;TR_.min=Math.min(TR_.min,sz);TR_.max=Math.max(TR_.max,sz);if(++TR_.n%10===0)try{localStorage.setItem('ritmo-touch',JSON.stringify(TR_))}catch(e){}}
function velFrom(e){if(!S.set.touchVel)return .85;const sz=csize(e);
  if(sz){learnSize(sz);const span=TR_.max-TR_.min;if(TR_.n>=6&&span>=4)return clamp(.3+.7*(sz-TR_.min)/span,.3,1)}
  return e.pressure>0&&e.pressure!==.5&&e.pressure<1?clamp(e.pressure*1.2,.3,1):.85}
function pressFrom(e,p){if(!S.set.touchVel)return 0;const sz=csize(e);
  if(sz&&p.s0){const span=Math.max(6,TR_.max-TR_.min);return clamp((sz-p.s0)/(span*.6),0,1)}
  if(e.pressure>0&&e.pressure!==.5&&p.pr0!=null)return clamp((e.pressure-p.pr0)*2.5,0,1);return 0}
function radiate(r){return clamp((r-R_HUB)/(R_PAD-R_HUB),0,1)}

let mode=S.set.mode;
function aDown(){aBtn.setAttribute('transform','scale(.96)');if(mode==='learn'){L_toggle();return}play_aDown()}
function aUp(){aBtn.removeAttribute('transform');if(mode==='play')play_aUp()}
function padDown(k,p,t,vel){heldPads[k]=(heldPads[k]||0)+1;padGlow(k,1);
  if(mode==='learn'){learnPress(k,t,'touch',vel);return}
  play_padDown(k,p,vel)}
function padMove(p,d){if(mode==='play')play_padMove(p,d)}
function padUp(k,p){heldPads[k]=Math.max(0,(heldPads[k]||1)-1);if(!heldPads[k])padGlow(k,0);if(mode==='play')play_padUp(k,p)}
function bump(){if(mode!=='play')return;rimEl.setAttribute('opacity',.22);setTimeout(()=>rimEl.setAttribute('opacity',0),120);
  emit('bump');if(PL.part===0){drumHit(9,AE.ctx.currentTime,.9);recordEvent({part:0,pad:9,notes:null,vel:.9})}}

/* ============ Modo TOCAR (comportamiento de fábrica) ============ */
const PARTS=['Drum','Bass','Chord','Lead'],PBUS=['drum','bass','chord','lead'];
const PL={part:0,oct:[0,0,0,0],aHeld:false,aUsed:false,rec:false,playing:false,loop:null,bassV:null,leadVs:[],fn:null,taps:[]};
const TR={run:false,aT:0,aB:0,schedB:0};
const SC={dia:[0,2,4,5,7,9,11,12],dmin:[0,2,3,5,7,8,10,12],pen:[0,2,4,7,9,12,14,16],pmin:[0,3,5,7,10,12,15,17],chr:[0,1,2,3,4,5,6,7]};
const scaleOf=n=>n==='chr'?SC.chr:n==='dia'?(S.set.minor?SC.dmin:SC.dia):(S.set.minor?SC.pmin:SC.pen);
function notesFor(part,k){const key=S.set.key,o=PL.oct[part]*12,pb=curPre(part),base=pb&&pb.base;
  if(part===1)return[(base||48)+key+o+scaleOf(S.set.scaleB)[k-1]];
  if(part===3)return[(base||60)+key+o+scaleOf(S.set.scaleL)[k-1]];
  const base7=S.set.minor?[0,2,3,5,7,8,10]:[0,2,4,5,7,9,11],sd=i=>12*Math.floor(i/7)+base7[i%7],d=k-1,b=(base||48)+key+o;
  return[b+sd(d),b+sd(d+2),b+sd(d+4),b+sd(d)+12]}
function partOn(part,k,t,vel,notes){
  if(part===0)return{part,k,v:drumHit(k,t,vel)};
  notes=notes||notesFor(part,k);const pr=curPre(part);
  if(part===1){if(PL.bassV)PL.bassV.release(t);PL.bassV=(pr&&sampleNote(AE.bus.bass,pr,notes[0],t,vel))||bassNote(notes[0],t,vel);return{part,k,vs:[PL.bassV]}}
  if(part===2)return{part,k,vs:notes.map(n=>(pr&&sampleNote(AE.bus.chord,pr,n,t,vel*.8))||fmNote(AE.bus.chord,n,t,vel,EP))};
  while(PL.leadVs.length>=4)PL.leadVs.shift().release(t);
  const v=(pr&&sampleNote(AE.bus.lead,pr,notes[0],t,vel))||fmNote(AE.bus.lead,notes[0],t,vel,LEAD);PL.leadVs.push(v);return{part,k,vs:[v]}}
function partOff(h,t,heldMs){if(!h)return;
  if(h.part===0){if(CHOKE[h.k]&&heldMs>220)choke(h.v,t);return}
  h.vs.forEach(v=>{v.release(t);const i=PL.leadVs.indexOf(v);if(i>=0)PL.leadVs.splice(i,1)})}
// transporte
const now=()=>AE.ctx.currentTime;
const beatAt=t=>TR.aB+(t-TR.aT)*S.set.bpm/60, timeAtB=b=>TR.aT+(b-TR.aB)*60/S.set.bpm;
function startT(){if(TR.run)return;TR.aT=now()+.06;TR.aB=0;TR.schedB=0;TR.run=true}
function stopT(){TR.run=false}
function setBpm(b){b=Math.round(clamp(b,40,240));if(TR.run){const t=now();TR.aB=beatAt(t);TR.aT=t}S.set.bpm=b;save();hud();$('#oBpm').value=b}
setInterval(()=>{if(!TR.run||!AE.ctx)return;const b0=TR.schedB,b1=beatAt(now()+.12);if(b1<=b0)return;
  const Lp=PL.loop;
  if(PL.rec&&S.set.met)for(let k=Math.ceil(b0);k<b1;k++){const down=mod(k-(Lp?Lp.startB:0),4)===0,t=timeAtB(k);click(t,down);at(t,()=>ringPulse(down,'#ff4b3e'))}
  if(Lp&&Lp.closed&&PL.playing)for(const ev of Lp.events){
    let n=Math.ceil((b0-Lp.startB-ev.t)/Lp.len-1e-9);let b=Lp.startB+n*Lp.len+ev.t;
    while(b<b1){if(b>=b0&&b>=Lp.startB)schedEv(ev,b);b+=Lp.len}}
  TR.schedB=b1},25);
function at(t,fn){setTimeout(fn,Math.max(0,(t-now())*1000))}
function schedEv(ev,b){const t=timeAtB(b),t2=timeAtB(b+ev.dur),h=partOn(ev.part,ev.pad,t,ev.vel,ev.notes);
  partOff(h,t2,ev.choke?999:0);if(ev.part===PL.part&&ev.pad<=8)at(t,()=>flashPad(ev.pad,Math.max(90,(t2-t)*1000)))}
function recordEvent(e){if(!PL.rec)return null;startT();const b=beatAt(now());
  if(!PL.loop)PL.loop={startB:Math.round(b),len:0,events:[],closed:false};
  const Lp=PL.loop;let t=b-Lp.startB;if(S.set.quant)t=Math.round(t*4)/4;if(t<0)t=0;
  if(Lp.closed)t=mod(t,Lp.len);
  const ev={part:e.part,pad:e.pad,notes:e.notes,vel:e.vel,t,dur:.25,choke:false,_b:b};Lp.events.push(ev);hud();emit('recEv',e.part);return ev}
function closeLoop(){const Lp=PL.loop,el=beatAt(now())-Lp.startB;let len=clamp(Math.round(el/4)*4,4,512);
  emit('loop');Lp.len=len;Lp.closed=true;Lp.events.forEach(e=>e.t=mod(e.t,len));PL.playing=true;TR.schedB=Math.min(TR.schedB,Lp.startB+len);
  status('Bucle cerrado: '+len/4+(len===4?' compás':' compases')+'. Sigue añadiendo capas.');leds();hud()}
function toggleRec(){
  if(!PL.rec){PL.rec=true;startT();status('Grabando. Empieza a tocar; pulsa A para cerrar el bucle.')}
  else{PL.rec=false;const Lp=PL.loop;
    if(Lp&&!Lp.closed){if(Lp.events.length)closeLoop();else PL.loop=null}
    if(!(PL.loop&&PL.playing))stopT();status(PL.loop?'Fuera de grabación. El bucle sigue sonando.':'Fuera de grabación.')}
  leds();hud();emit('rec',PL.rec)}
function playPause(restart){const Lp=PL.loop;if(!Lp||!Lp.closed){status('Aún no hay bucle. A + pad 6 para grabar.');return}
  if(PL.playing&&!restart){PL.playing=false;if(!PL.rec)stopT();status('Pausa.')}
  else{if(!TR.run){startT();Lp.startB=0}else Lp.startB=Math.ceil(beatAt(now())+.02);TR.schedB=Math.min(TR.schedB,Lp.startB);PL.playing=true;status(restart?'Desde el principio.':'Reproduciendo.')}
  leds();hud();emit('pp',PL.playing)}
function clearPart(){const Lp=PL.loop;if(!Lp)return;Lp.events=Lp.events.filter(e=>e.part!==PL.part);if(!Lp.events.length){PL.loop=null;if(!PL.rec)stopT()}status('Borrado el bucle de '+PARTS[PL.part]+'.');leds();hud()}
function clearAll(){PL.loop=null;PL.playing=false;if(!PL.rec)stopT();status('Todo borrado.');leds();hud()}
function setPart(p){PL.part=p;flashLed(p+1,'w',450);hud();status(PARTS[p]+(curPre(p)?' · '+curPre(p).name:''));emit('part',p)}
function leds(){for(let k=1;k<=8;k++)setLed(k,null);if(mode!=='play')return;if(PL.rec)setLed(6,'r');if(PL.loop&&PL.loop.closed&&PL.playing)setLed(5,'g')}
function play_aDown(){PL.aHeld=true;PL.aUsed=false;ring('#3ee07f',1)}
function play_aUp(){PL.aHeld=false;ring('#ececf0',.9);
  if(PL.fn)endFn(true);
  if(PL.aUsed)return;
  const Lp=PL.loop;if(PL.rec&&Lp&&!Lp.closed&&Lp.events.length){closeLoop();return}
  setPart((PL.part+1)%4)}
function play_padDown(k,p,vel){
  if(PL.aHeld){PL.aUsed=true;startFn(k,p);return}
  const notes=PL.part===0?null:notesFor(PL.part,k);
  p.h=partOn(PL.part,k,now(),vel,notes);flashLed(k,'g',120);
  if(PL.part!==0){const br=radiate(p.r);p.h.vs.forEach(v=>v.bright(br))}
  emit('pad',{k,part:PL.part});p.ev=recordEvent({part:PL.part,pad:k,notes,vel})}
function play_padMove(p,d){
  if(PL.fn&&PL.fn.p===p){fnMove(d);return}
  if(Math.abs(p.acc)>10)emit('vib');if(p.r-p.r0>110)emit('rad');
  if(!p.h||p.h.part===0)return;
  const br=Math.max(radiate(p.r),p.press||0);p.h.vs.forEach(v=>v&&v.bright(br));if(p.press>.5)emit('press');
  if(p.h.part===1||p.h.part===3){const c=clamp((p.last-p.ang0+(p.acc-(p.last-p.ang0)))*10,-200,200);p.h.vs.forEach(v=>v.bend(c))}}
function play_padUp(k,p){
  if(PL.fn&&PL.fn.p===p){endFn(false);return}
  const held=performance.now()-p.t;partOff(p.h,now(),held);
  if(p.ev){const b=beatAt(now());p.ev.dur=Math.max(.1,b-p.ev._b);p.ev.choke=CHOKE[k]&&held>220}}
/* funciones A + pad */
function startFn(k,p){
  if(k<=4){setPart(k-1);return}
  const f=PL.fn={k,p,t:performance.now(),acc:0,timers:[]};
  if(k===5)f.timers.push(setTimeout(()=>{f.done=true;playPause(true)},1000));
  if(k===6){for(let i=0;i<8;i++){f.timers.push(setTimeout(()=>flashLed(i+1,'o',4000),600+i*200));f.timers.push(setTimeout(()=>flashLed(i+1,'r',4000),2200+i*200))}
    f.timers.push(setTimeout(()=>{f.stage='o'},2200));f.timers.push(setTimeout(()=>{f.stage='r';f.done=true;resetFlash();clearAll()},3800))}
  if(k===7){const n=performance.now();PL.taps=PL.taps.filter(x=>n-x<2500);PL.taps.push(n);
    if(PL.taps.length>=2){const iv=[];for(let i=1;i<PL.taps.length;i++)iv.push(PL.taps[i]-PL.taps[i-1]);setBpm(60000/(iv.reduce((a,b)=>a+b,0)/iv.length));status('Tempo '+S.set.bpm+' bpm')}}
  if(k===8&&PL.rec)f.timers.push(setTimeout(()=>{if(Math.abs(f.acc)<6){f.done=true;S.set.met=!S.set.met;save();syncSet();status('Metrónomo '+(S.set.met?'encendido':'apagado'))}},2000))}
function fnMove(d){const f=PL.fn;f.acc+=d;
  if(f.k===7&&Math.abs(f.acc)>=3){const s=Math.trunc(f.acc/3);f.acc-=s*3;PL.taps=[];setBpm(S.set.bpm+s);status('Tempo '+S.set.bpm+' bpm')}
  if(f.k===8&&Math.abs(f.acc)>=40){const s=Math.sign(f.acc);f.acc=0;const p=PL.part;PL.oct[p]=clamp(PL.oct[p]+s,-2,2);status(PARTS[p]+': octava '+(PL.oct[p]>0?'+':'')+PL.oct[p]);hud()}}
function resetFlash(){for(let k=1;k<=8;k++){clearTimeout(ledTimers[k]);ledTimers[k]=0;paintLed(k,ledBase[k])}}
function endFn(fromA){const f=PL.fn;if(!f)return;PL.fn=null;f.timers.forEach(clearTimeout);const el=performance.now()-f.t;
  if(f.k===5&&!f.done)playPause(false);
  if(f.k===6){resetFlash();if(f.done)return;if(el<600)toggleRec();else if(f.stage==='o')clearPart();else status('Borrado cancelado.')}}
/* gestos del móvil */
let tilt0=null;
window.addEventListener('deviceorientation',e=>{if(!S.set.tilt||e.beta==null)return;if(!tilt0)tilt0=[e.beta,e.gamma];
  BRIGHT_TILT=clamp((Math.abs(e.beta-tilt0[0])+Math.abs(e.gamma-tilt0[1]))/50,0,1)});
let lastShake=0,lastMag=0;
window.addEventListener('devicemotion',e=>{const a=e.accelerationIncludingGravity;if(!a||mode!=='play'||PL.part!==0||!heldPads[8]||!AE.ctx)return;
  const m=Math.hypot(a.x||0,a.y||0,a.z||0),d=Math.abs(m-lastMag);lastMag=m;const n=performance.now();
  if(d>6&&n-lastShake>85){lastShake=n;playDrum('shake',now(),clamp(d/20,.3,1))}});

/* ============ Modo APRENDER ============ */
const CELLS={ta:{b:1,on:[0]},sh:{b:1,on:[]},titi:{b:1,on:[0,.5]},off:{b:1,on:[.5]},sync:{b:2,on:[0,.5,1.5]},dot:{b:2,on:[0,1.5]},
  tika:{b:1,on:[0,.25,.5,.75]},titika:{b:1,on:[0,.5,.75]},tikati:{b:1,on:[0,.25,.5]},offs:{b:1,on:[.5,.75]},gallop:{b:1,on:[0,.75]}};
const LEVELS=[
 {name:'Pulso',desc:'Negras: un golpe por tiempo, junto al metrónomo.',sub:2,bars:1,cells:{ta:6,sh:1},focus:null,pads:2,bpm:72},
 {name:'Silencios',desc:'Negras y silencios: callar también es tocar.',sub:2,bars:1,cells:{ta:3,sh:2},focus:'sh',pads:3,bpm:74},
 {name:'Corcheas',desc:'Dos corcheas por tiempo (ti‑ti) con negras.',sub:2,bars:1,cells:{ta:3,titi:3,sh:1},focus:'titi',pads:3,bpm:76},
 {name:'Más pads',desc:'Las mismas figuras en 4 pads: coordinación.',sub:2,bars:1,cells:{ta:3,titi:3,sh:1},focus:'titi',pads:4,bpm:80},
 {name:'Contratiempo',desc:'Golpes en la “y”, justo después del pulso.',sub:2,bars:1,cells:{ta:2,titi:2,off:3,sh:1},focus:'off',pads:4,bpm:78},
 {name:'Síncopa',desc:'Corchea‑negra‑corchea y negra con puntillo.',sub:2,bars:1,cells:{ta:2,titi:2,off:1,sync:3,dot:2},focus:'sync',pads:5,bpm:80},
 {name:'Dos compases',desc:'Frases de 8 tiempos: más memoria.',sub:2,bars:2,cells:{ta:2,titi:3,off:2,sync:2,dot:1,sh:1},focus:null,pads:6,bpm:84},
 {name:'Semicorcheas',desc:'Cuatro golpes por tiempo (ti‑ka‑ti‑ka), más despacio.',sub:4,bars:1,cells:{ta:3,titi:3,tika:3,sh:1},focus:'tika',pads:4,bpm:64},
 {name:'Combinaciones',desc:'Corchea + dos semicorcheas, y al revés.',sub:4,bars:1,cells:{ta:1,titi:2,tika:1,titika:3,tikati:3},focus:'titika',pads:6,bpm:68},
 {name:'Galope',desc:'Corchea con puntillo y semicorchea.',sub:4,bars:1,cells:{ta:1,titi:2,titika:2,tikati:2,gallop:3,sh:1},focus:'gallop',pads:6,bpm:70},
 {name:'Contra rápido',desc:'Semicorcheas a contratiempo con los 8 pads.',sub:4,bars:1,cells:{titi:2,titika:2,tikati:2,gallop:1,offs:3,off:2},focus:'offs',pads:8,bpm:72},
 {name:'Maestro',desc:'Todo junto en frases de dos compases.',sub:4,bars:2,cells:{ta:1,titi:2,tika:1,titika:2,tikati:2,gallop:2,offs:2,off:1,sync:2,sh:1},focus:null,pads:8,bpm:78}];
const NEED=3;
function generate(L,seed){
  const r=rng(seed),ids=Object.keys(L.cells),tot=L.bars*4;
  const pick=list=>{let s=0;list.forEach(id=>s+=L.cells[id]);let x=r()*s;for(const id of list){x-=L.cells[id];if(x<=0)return id}return list[list.length-1]};
  for(let att=0;att<80;att++){
    const seq=[];let b=0;
    while(b<tot){const barEnd=(Math.floor(b/4)+1)*4;const fits=ids.filter(id=>CELLS[id].b<=barEnd-b&&!(b===0&&CELLS[id].on[0]!==0));const id=pick(fits);seq.push({id,beat:b});b+=CELLS[id].b}
    if(seq.filter(s=>s.id==='sh').length>L.bars)continue;
    if(L.focus&&!seq.some(s=>s.id===L.focus))continue;
    if(L.sub===4&&!seq.some(s=>CELLS[s.id].on.some(o=>o%.5)))continue;
    const steps=[];seq.forEach(s=>CELLS[s.id].on.forEach(o=>steps.push(Math.round((s.beat+o)*L.sub))));
    let ok=true;for(let k=0;k<L.bars;k++)if(steps.filter(x=>Math.floor(x/(4*L.sub))===k).length<3)ok=false;if(!ok)continue;
    if(L.cells.ta>4&&seq.every(s=>s.id==='ta')&&r()<.5)continue;
    let prev=1+Math.floor(r()*L.pads),run=0;
    const hits=steps.sort((a,b)=>a-b).map(step=>{let p=prev;if(L.pads>1&&(r()>.55||run>=3)){do{p=1+Math.floor(r()*L.pads)}while(p===prev)}run=p===prev?run+1:0;prev=p;return{step,pad:p}});
    return{hits,sub:L.sub,bars:L.bars,bpm:L.bpm}}
  return{hits:[0,1,2,3].map(i=>({step:i*L.sub,pad:1})),sub:L.sub,bars:1,bpm:L.bpm}}
function makeRounds(p,full){const tot=p.bars*4;if(full)return[tot];
  const seg=p.sub===4?Math.max(1,tot/4):Math.max(2,tot/4),out=[];let last=0;
  for(let b=seg;b<=tot;b+=seg){const c=p.hits.filter(h=>h.step<b*p.sub).length;if(c>last){out.push(b);last=c}}
  if(!out.length||out[out.length-1]!==tot){if(out.length&&p.hits.filter(h=>h.step<out[out.length-1]*p.sub).length===p.hits.length)out[out.length-1]=tot;else out.push(tot)}
  return out}
let cur=null;
function buildCur(){const run=S.set.run,lvl=run==='daily'?S.daily[today].level:S.level,idx=run==='daily'?0:(S.prac[lvl]||0)+1;
  const key=run==='daily'?'d|'+today+'|'+lvl:'p|'+lvl+'|'+idx,L=LEVELS[lvl-1],pat=generate(L,seedOf(key));
  cur={run,lvl,idx,key,L,pat,rounds:makeRounds(pat,!!S.solved[key]),ri:0,tries:0,rtries:0}}
const bpmL=()=>cur.pat.bpm*(S.set.slow?.8:1);
function streak(){let c=0;const x=new Date();if(!S.done[dkey(x)])x.setDate(x.getDate()-1);while(S.done[dkey(x)]){c++;x.setDate(x.getDate()-1)}return c}
let cells=[];
function renderStrip(reveal){const p=cur.pat,tot=p.bars*4*p.sub,box=$('#strip'),W=cur.rounds[cur.ri]*p.sub,mem=S.set.mem&&!reveal;box.innerHTML='';cells=[];
  for(let r0=0;r0<tot;r0+=8){const row=document.createElement('div');row.className='sr';
    for(let s=r0;s<r0+8&&s<tot;s++){const i=s%(4*p.sub),h=p.hits.find(x=>x.step===s),c=document.createElement('div'),beat=i%p.sub===0;
      c.className='sc'+(beat?' b':'')+(h&&!mem?' h':' e')+(s>=W?' f':'');c.textContent=h&&!mem?h.pad:(beat?String(i/p.sub+1):'');row.appendChild(c);cells.push(c)}
    box.appendChild(row)}}
function stripRows(){return cur?Math.ceil(cur.pat.bars*4*cur.pat.sub/8):1}
function layout(){const st=$('#stage'),bl=$('#below'),w=Math.min(520,window.innerWidth-16);
  const cs=Math.max(26,Math.min(40,Math.floor((w-7*6)/8)));document.documentElement.style.setProperty('--cs',cs+'px');
  bl.style.height=(6+stripRows()*(cs+6)+44+17+30+4*8)+'px';
  const ow=st.clientWidth,oh=st.clientHeight,sz=Math.max(200,Math.min(ow-8,oh-8,560));$('#orba').style.width=$('#orba').style.height=sz+'px'}
function renderRounds(){const r=$('#rounds');r.innerHTML='';if(cur.rounds.length<2)return;cur.rounds.forEach((_,i)=>{const d=document.createElement('i');if(i<cur.ri)d.className='ok';else if(i===cur.ri)d.className='now';r.appendChild(d)})}
const msgCls=c=>{$('#msg').className=c||''},msg=(t,c)=>{$('#msg').textContent=t;msgCls(c)},sub=t=>{$('#sub').textContent=t||''};
function learnRefresh(){renderRounds();renderStrip(false);sub('');layout();center(null);msgCls('');
  if(cur.run==='daily')msg(S.done[today]?'Reto de hoy superado. Repite o pasa a práctica.':'Pulsa A para empezar el reto de hoy.');
  else msg(S.solved[cur.key]?'Superado. «Otro ritmo» para seguir.':'Pulsa A para empezar.');
  $('#listenBtn').textContent=cur.run==='practice'&&S.solved[cur.key]?'Otro ritmo':'Escuchar entero';hud()}
let timers=[],busy=false,rec=null,cal=null;
function clearT(){timers.forEach(clearTimeout);timers=[]}
function tline(){const c=ac(),lead=.15,lat=(c.outputLatency||c.baseLatency||0);return{a:c.currentTime+lead,p:performance.now()+(lead+lat)*1000}}
function atL(T,ms,fn){timers.push(setTimeout(fn,Math.max(0,T.p+ms-performance.now())))}
const A_=(T,ms)=>T.a+ms/1000;
function lockL(v){busy=v;$('#listenBtn').disabled=v}
function stopL(){clearT();rec=null;cells.forEach(c=>c.classList.remove('n','resp'));lockL(false);center(null);msg('Parado. Pulsa A para seguir.')}
function cursor(T,ms,i,resp){atL(T,ms,()=>{cells.forEach(c=>c.classList.remove('n','resp'));if(cells[i]){cells[i].classList.add('n');if(resp)cells[i].classList.add('resp')}})}
function callHit(T,ms,pad){
  if(orbaOut&&S.set.orbaPlays)orbaNote(pad,T.p+ms);else drumHit(pad,A_(T,ms),.85);
  atL(T,ms,()=>flashPad(pad,130,'w'))}
// Un compás contado: número grande en el centro del Orba, color según la fase
const COL={w:'#ffffff',o:'#ff9d2e',g:'#3ee07f'};
function bar(T,t0,beat,col,clicks){for(let i=0;i<4;i++){const t=t0+i*beat;if(clicks!==false)click(A_(T,t),i===0);atL(T,t,()=>{center(i+1,COL[col]);ringPulse(i===0,COL[col])})}}
function countIn(T,beat){bar(T,0,beat,'w');atL(T,0,()=>msg('Cuenta… 1, 2, 3, 4'))}
function listenAll(){
  if(busy)return;if(cur.run==='practice'&&S.solved[cur.key]){S.prac[cur.lvl]=cur.idx;save();buildCur();learnRefresh();return}
  ac();prepOrba();lockL(true);renderStrip(false);cells.forEach(c=>c.classList.remove('f'));sub('');
  const p=cur.pat,beat=60000/bpmL(),step=beat/p.sub,T=tline(),tot=p.bars*4,s0=4*beat;
  countIn(T,beat);for(let b=0;b<tot;b+=4)bar(T,s0+b*beat,beat,'w');
  atL(T,s0,()=>msg('Escucha el ritmo entero'));for(let i=0;i<tot*p.sub;i++)cursor(T,s0+i*step,i);
  p.hits.forEach(h=>callHit(T,s0+h.step*step,h.pad));
  atL(T,s0+tot*beat,()=>{lockL(false);center(null);renderStrip(false);msg('Pulsa A para tu ronda.')})}
function L_toggle(){if(cal)return;if(busy){stopL();return}runRound()}
function runRound(){emit('round');
  ac();prepOrba();lockL(true);renderRounds();renderStrip(false);sub('');
  const p=cur.pat,beat=60000/bpmL(),step=beat/p.sub,T=tline(),W=cur.rounds[cur.ri],blocks=Math.ceil(W/4),barMs=4*beat,callMs=blocks*barMs;
  const gap=S.set.gap?barMs:0,win=p.hits.filter(h=>h.step<W*p.sub),s0=barMs,R=s0+callMs+gap;
  // 1) cuenta  2) llamada  3) compás de cuenta (naranja)  4) tu turno (verde, entras en el 1)
  countIn(T,beat);
  for(let b=0;b<blocks;b++)bar(T,s0+b*barMs,beat,'w');
  if(gap)bar(T,s0+callMs,beat,'o');
  for(let b=0;b<blocks;b++)bar(T,R+b*barMs,beat,'g');
  atL(T,s0,()=>msg('Escucha…'));win.forEach(h=>callHit(T,s0+h.step*step,h.pad));
  for(let i=0;i<W*p.sub;i++){cursor(T,s0+i*step,i);cursor(T,R+i*step,i,true)}
  atL(T,s0+W*beat,()=>cells.forEach(c=>c.classList.remove('n','resp')));
  if(gap)atL(T,s0+callMs,()=>msg('Prepárate: entras en el próximo 1','wait'));else atL(T,R-beat,()=>msg('Prepárate…','wait'));
  const tol=Math.min(.45*step,130);
  atL(T,R-tol,()=>{rec={start:T.p+R,taps:[]}});atL(T,R,()=>msg('¡Ahora! Tu turno','go'));
  atL(T,R+W*beat,()=>cells.forEach(c=>c.classList.remove('n','resp')));
  atL(T,R+callMs-Math.min(beat*.5,tol),()=>{const taps=rec?rec.taps:[];rec=null;lockL(false);center(null);msgCls('');judge(win,W,step,tol,taps)})}
function learnPress(k,t,src,vel){
  emit('pad',{k});if(src==='touch'||S.set.midiSnd){if(AE.ctx)drumHit(k,AE.ctx.currentTime,vel||.85)}
  flashLed(k,'g',120);if(src!=='touch'){padGlow(k,1);setTimeout(()=>{if(!heldPads[k])padGlow(k,0)},120)}
  if(learnMap){learnMap=null;$('#midiInfo').textContent='Aprendizaje cancelado';return}
  if(cal){cal.taps.push(t);return}
  if(rec)rec.taps.push({t:t-S.set.lat-rec.start,pad:k})}
function posName(step){const p=cur.pat,per=4*p.sub,bar=Math.floor(step/per),i=step%per,bn=Math.floor(i/p.sub)+1,s=i%p.sub;
  const lab=p.sub===2?['','la “y” del ']:['','la 2ª semi del ','la “y” del ','la 4ª semi del '];return(p.bars>1?'compás '+(bar+1)+', ':'')+(s?lab[s]+bn:'el tiempo '+bn)}
function judge(hits,W,step,tol,taps){setTimeout(()=>emit('judged'),50);
  cur.tries++;cur.rtries++;const used=new Set(),errs=[],offs=[];renderStrip(true);
  hits.forEach(h=>{const e=h.step*step;let best=-1,bd=1e9;taps.forEach((t,j)=>{if(used.has(j))return;const d=Math.abs(t.t-e);if(d<bd){bd=d;best=j}});const c=cells[h.step];
    if(best>=0&&bd<=tol){used.add(best);const d=taps[best].t-e;
      if(!S.set.any&&taps[best].pad!==h.pad){errs.push({s:h.step,m:'En '+posName(h.step)+' iba el pad '+h.pad+', no el '+taps[best].pad});c.classList.add('bad')}
      else{offs.push(d);c.classList.add(Math.abs(d)>tol*.6?'nr':'ok')}}
    else if(best>=0&&bd<=tol*2.4){const d=taps[best].t-e;used.add(best);errs.push({s:h.step,m:'En '+posName(h.step)+' llegaste '+(d>0?'tarde':'pronto')+' ('+Math.round(Math.abs(d))+' ms)'});c.classList.add('bad')}
    else{errs.push({s:h.step,m:'Faltó el golpe en '+posName(h.step)});c.classList.add('bad')}});
  taps.forEach((t,j)=>{if(used.has(j))return;const s=Math.round(t.t/step);if(s>=0&&s<W*cur.pat.sub){errs.push({s,m:'Sobró un golpe en '+posName(s)});cells[s]&&cells[s].classList.add('x')}else errs.push({s:999,m:'Sobró un golpe al final'})});
  errs.sort((a,b)=>a.s-b.s);
  if(offs.length){const mean=offs.reduce((a,b)=>a+b,0)/offs.length,abs=offs.reduce((a,b)=>a+Math.abs(b),0)/offs.length;
    sub('±'+Math.round(abs)+' ms de media'+(Math.abs(mean)>12?' · tiendes a ir '+(mean>0?'tarde':'adelantado'):' · bien centrado'))}
  if(errs.length){
    msg(errs[0].m+(errs.length>1?' (+'+(errs.length-1)+')':'')+'. A para repetir.'+(cur.rtries>=3&&!S.set.slow?' Prueba el modo lento.':''));return}
  cur.rtries=0;
  if(cur.ri<cur.rounds.length-1){cur.ri++;renderRounds();msg('¡Bien! El ritmo crece…');timers.push(setTimeout(()=>{if(!busy&&mode==='learn')runRound()},1300));return}
  win()}
function win(){const first=!S.solved[cur.key],counts=!S.set.slow,perfect=cur.tries===cur.rounds.length;let extra='';
  if(first){S.solved[cur.key]=true;if(counts)S.prog[cur.lvl]=(S.prog[cur.lvl]||0)+1}
  if(cur.run==='daily'&&!S.done[today]){S.done[today]=true;extra=' Reto de hoy superado.'}
  if(cur.run==='practice')S.prac[cur.lvl]=cur.idx;
  if(first&&counts&&(S.prog[cur.lvl]||0)>=NEED&&S.unlocked===cur.lvl&&cur.lvl<LEVELS.length){S.unlocked++;S.level=S.unlocked;extra+=' Nivel '+S.unlocked+' desbloqueado.'}
  save();cur.rounds=[cur.pat.bars*4];cur.ri=0;cur.tries=0;renderRounds();hud();renderLevels();
  msg((perfect?'¡Perfecto!':'¡Conseguido!')+extra);
  $('#listenBtn').textContent=cur.run==='practice'?'Otro ritmo':'Escuchar entero';
  for(let i=0;i<8;i++)setTimeout(()=>flashLed(i+1,'g',220),i*45)}

/* ============ MIDI / Orba ============ */
const DRUM_NOTES=[36,38,42,49,43,45,51,70];
const ALT=[[36,38,42,37,43,45,39,46],[36,38,42,46,43,45,51,49]];
let midi=null,orbaOut=null,drumOut=null,sysex=false,learnMap=null;
const isOrba=p=>/orba/i.test((p.name||'')+(p.manufacturer||''));
// codec SysEx (orba-protocol, MIT)
function crc16(d){let c=0;for(const b of d){c^=b;for(let i=0;i<8;i++)c=(c&1)?((c>>>1)^0xa001):(c>>>1)}return c&0xffff}
function enc7(p){const bits=[];for(const b of p)for(let i=0;i<8;i++)bits.push((b>>>i)&1);const w=[];for(let i=0;i<bits.length;i+=7){let v=0;for(let j=0;j<7&&i+j<bits.length;j++)v|=bits[i+j]<<j;w.push(v)}return w}
let msgId=0x60;
function cmd(payload){const pk=[0x82,0x01,(msgId++)&0x7f,(payload.length>>>8)&255,payload.length&255,...payload],c=crc16(pk);pk.push((c>>>8)&255,c&255);return[0xf0,0x00,...enc7(pk),0xf7]}
function sendSys(payload){if(!orbaOut||!sysex)return;try{orbaOut.send(cmd(payload))}catch(e){}}
let lastPrep=0;
function prepOrba(){if(!orbaOut||!sysex)return;const n=performance.now();if(n-lastPrep<1500)return;lastPrep=n;
  sendSys([0x03,0x01,0x00,0x03,0x03]);const v=Math.round(bpmL()*100);sendSys([0x03,0x07,0x00,0x07,(v>>>8)&255,v&255])}
function orbaNote(pad,tPerf){const n=DRUM_NOTES[pad-1];try{
  if(drumOut){drumOut.send([0x90,n,100],tPerf);drumOut.send([0x80,n,0],tPerf+90)}else{orbaOut.send([0x99,n,100],tPerf);orbaOut.send([0x89,n,0],tPerf+90)}}catch(e){}}
function noteToPad(n,ch){
  if(S.set.map){const i=S.set.map.indexOf(n);return i>=0?i+1:0}
  let i=DRUM_NOTES.indexOf(n);if(i>=0)return i+1;for(const m of ALT){i=m.indexOf(n);if(i>=0)return i+1}return 0}
function onMidi(e){const[st,n,v]=e.data,ty=st&0xf0,ch=(st&15)+1;
  if(ty===0xc0){return}
  if(ty!==0x90||!v)return;let t=e.timeStamp;const pn=performance.now();if(!t||Math.abs(pn-t)>1000)t=pn;
  if(learnMap){if(learnMap.includes(n))return;learnMap.push(n);flashLed(learnMap.length,'w',300);
    if(learnMap.length<8)$('#midiInfo').textContent='Ahora el pad '+(learnMap.length+1);else{S.set.map=learnMap;learnMap=null;save();bindMidi()}return}
  if(mode==='learn'){if(n===39&&!S.set.map)return;const k=noteToPad(n,ch);if(k)learnPress(k,t,'midi');return}
  // modo tocar: el Orba suena solo; la app sigue la parte y enciende el pad
  const part=ch===10?0:ch===9?1:ch===16?2:ch===1?3:PL.part;if(part!==PL.part){PL.part=part;hud()}
  let k=0;if(part===0)k=noteToPad(n,ch);else for(let j=1;j<=8;j++){if(notesFor(part,j)[0]%12===n%12){k=j;break}}
  if(k){flashPad(k,140);if(S.set.midiSnd){const h=partOn(part,k,now(),v/127);setTimeout(()=>partOff(h,now(),0),250)}}}
function bindMidi(){let names=[];orbaOut=null;drumOut=null;
  midi.inputs.forEach(i=>{i.onmidimessage=onMidi;names.push(i.name)});
  const outs=[...midi.outputs.values()].filter(isOrba),usb=outs.filter(p=>/usb/i.test(p.name||''));const pool=usb.length?usb:outs;
  orbaOut=pool.find(p=>/lead/i.test(p.name||''))||pool[0]||null;drumOut=pool.find(p=>/drum/i.test(p.name||''))||null;
  $('#midiInfo').textContent=names.length?(orbaOut?'Orba conectado':'MIDI: '+names[0])+(S.set.map?' · mapa propio':''):'Sin dispositivos';
  $('#bLearn').disabled=!names.length;$('#bMidi').textContent=names.length?'Reconectar':'Conectar'}
async function connectMidi(){
  if(!navigator.requestMIDIAccess){$('#midiInfo').textContent='Este navegador no tiene Web MIDI (usa Chrome)';return}
  try{midi=await navigator.requestMIDIAccess({sysex:true});sysex=true}catch(e){try{midi=await navigator.requestMIDIAccess();sysex=false}catch(e2){$('#midiInfo').textContent='Permiso MIDI denegado';return}}
  midi.onstatechange=bindMidi;bindMidi()}

/* ============ Calibración ============ */
function calibrate(){if(busy||cal)return;closeSheet();setMode('learn');ac();lockL(true);const beat=600,T=tline();cal={taps:[]};
  msg('Calibrando: tras 4 clics, toca cualquier pad con los 8 siguientes');
  for(let i=0;i<12;i++){click(A_(T,i*beat),i%4===0);atL(T,i*beat,()=>ringPulse(i%4===0))}
  atL(T,12*beat+300,()=>{const exp=[];for(let i=4;i<12;i++)exp.push(T.p+i*beat);const d=[];
    cal.taps.forEach(t=>{let b=1e9;exp.forEach(e=>{const x=t-e;if(Math.abs(x)<Math.abs(b))b=x});if(Math.abs(b)<250)d.push(b)});cal=null;lockL(false);
    if(d.length<5){msg('Pocos toques ('+d.length+'). Prueba otra vez.');return}
    d.sort((a,b)=>a-b);S.set.lat=Math.round(d[Math.floor(d.length/2)]);save();syncSet();msg('Latencia guardada: '+S.set.lat+' ms')})}

/* ============ UI ============ */
function hud(){const h=$('#hud');
  if(mode==='learn'){const c=streak();h.innerHTML=`<b>Nivel ${cur.lvl}</b> · ${cur.L.name} · racha ${c}${S.done[today]?' ✓':''}`;return}
  const Lp=PL.loop;let s=`<b>${PARTS[PL.part]}</b>${PL.oct[PL.part]?' '+(PL.oct[PL.part]>0?'+':'')+PL.oct[PL.part]+' oct':''} · ${S.set.bpm} bpm`;
  if(PL.rec)s+=' · <b style="color:var(--red)">● grabando</b>';
  if(Lp&&Lp.closed)s+=' · '+(PL.playing?'▶ ':'❚❚ ')+Lp.len/4+' c.';h.innerHTML=s}
let stT=0;function status(t){if(mode!=='play')return;msg(t);clearTimeout(stT);stT=setTimeout(()=>{if(mode==='play')msg('')},2600)}
function setMode(m){if(m===mode&&cur)return applyMode();
  if(busy)stopL();clearT();if(m!=='play'){PL.rec=false;PL.playing=false;stopT()}
  mode=m;S.set.mode=m;save();applyMode()}
function applyMode(){$('#modeBtn').textContent=mode==='learn'?'Aprender':'Tocar';
  const learn=mode==='learn';['#rounds','#strip','#listenBtn'].forEach(s=>$(s).style.visibility=learn?'':'hidden');
  $('#setLearn').hidden=!learn;$('#setPlay').hidden=learn;
  document.querySelectorAll('#segMode button').forEach(b=>b.classList.toggle('on',b.dataset.v===mode));
  if(learn){buildCur();learnRefresh()}else{msg('');sub('A cambia de parte · A + 6 graba · ≡ Manual');hud();center(null);layout()}
  leds()}
function renderLevels(){const box=$('#lvls');box.innerHTML='';
  LEVELS.forEach((L,i)=>{const n=i+1,b=document.createElement('button');b.textContent=n;b.title=L.name;b.disabled=n>S.unlocked;
    if((S.prog[n]||0)>=NEED)b.classList.add('done');if(cur&&n===cur.lvl)b.classList.add('cur');
    b.onclick=()=>{if(busy)return;S.level=n;if(S.set.run==='daily'&&!S.done[today])S.daily[today].level=n;save();buildCur();learnRefresh();renderLevels()};box.appendChild(b)});
  if(cur){const pr=Math.min(NEED,S.prog[cur.lvl]||0);$('#lvdesc').textContent=`${cur.L.name}: ${cur.L.desc} ${pr}/${NEED} ritmos superados.`}
  document.querySelectorAll('#segRun button').forEach(b=>b.classList.toggle('on',b.dataset.v===S.set.run))}
let sheetOpen=false;
function openSheet(){sheetOpen=true;renderLevels();syncSet();$('#sheet').classList.add('on');$('#scrim').classList.add('on')}
function closeSheet(){sheetOpen=false;$('#sheet').classList.remove('on');$('#scrim').classList.remove('on')}
function syncSet(){const s=S.set;$('#oMem').checked=s.mem;$('#oSlow').checked=s.slow;$('#oAny').checked=s.any;$('#oMidiSnd').checked=s.midiSnd;$('#oOrbaPlays').checked=s.orbaPlays;
  $('#oBpm').value=s.bpm;$('#oKey').value=s.key;$('#oMinor').value=s.minor?1:0;$('#oScaleB').value=s.scaleB;$('#oScaleL').value=s.scaleL;
  $('#oTouch').checked=s.touchVel;$('#oGap').checked=s.gap;$('#oQuant').checked=s.quant;$('#oMet').checked=s.met;$('#oTilt').checked=s.tilt;$('#calInfo').textContent='Desfase de tus toques: '+s.lat+' ms';
  document.querySelectorAll('#segLat button').forEach(b=>b.classList.toggle('on',+b.dataset.v===(s.lh|0)));
  const c=AE.ctx;$('#latInfo').textContent=c?'Retraso de salida medido: '+Math.round(((c.baseLatency||0)+(c.outputLatency||0))*1000)+' ms':'Retraso de salida: se mide al tocar el primer sonido'}
function applyBg(){const v=S.set.bg||'blanco';document.documentElement.dataset.bg=v;const m=document.querySelector('meta[name=theme-color]');if(m)m.content=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelectorAll('#bgs button').forEach(b=>b.classList.toggle('on',b.dataset.v===v))}
function bindUI(){
  document.querySelectorAll('#bgs button').forEach(b=>b.onclick=()=>{S.set.bg=b.dataset.v;save();applyBg()});
  if(window.ResizeObserver)new ResizeObserver(()=>layout()).observe($('#stage'));window.addEventListener('resize',layout);
  $('#menuBtn').onclick=openSheet;$('#scrim').onclick=closeSheet;
  $('#modeBtn').onclick=()=>setMode(mode==='learn'?'play':'learn');
  $('#listenBtn').onclick=()=>listenAll();
  $('#tabSet').onclick=()=>{$('#tabSet').classList.add('on');$('#tabMan').classList.remove('on');$('#paneSet').hidden=false;$('#paneMan').hidden=true};
  $('#tabMan').onclick=()=>{$('#tabMan').classList.add('on');$('#tabSet').classList.remove('on');$('#paneSet').hidden=true;$('#paneMan').hidden=false};
  document.querySelectorAll('#segMode button').forEach(b=>b.onclick=()=>setMode(b.dataset.v));
  document.querySelectorAll('#segRun button').forEach(b=>b.onclick=()=>{if(busy)return;S.set.run=b.dataset.v;save();buildCur();learnRefresh();renderLevels()});
  const sw=(id,k,f)=>{$(id).onchange=e=>{S.set[k]=e.target.checked;save();f&&f()}};
  sw('#oMem','mem',()=>mode==='learn'&&renderStrip(false));sw('#oSlow','slow',hud);sw('#oAny','any');sw('#oMidiSnd','midiSnd');sw('#oOrbaPlays','orbaPlays');
  sw('#oTouch','touchVel');  sw('#oGap','gap');sw('#oQuant','quant');sw('#oMet','met');sw('#oTilt','tilt',()=>{tilt0=null;BRIGHT_TILT=0});
  $('#oBpm').onchange=e=>setBpm(+e.target.value||100);
  const ks=$('#oKey');['Do','Do♯','Re','Mi♭','Mi','Fa','Fa♯','Sol','La♭','La','Si♭','Si'].forEach((n,i)=>{const o=document.createElement('option');o.value=i;o.textContent=n;ks.appendChild(o)});
  ks.onchange=e=>{S.set.key=+e.target.value;save()};$('#oMinor').onchange=e=>{S.set.minor=e.target.value==='1';save()};
  $('#oScaleB').onchange=e=>{S.set.scaleB=e.target.value;save()};$('#oScaleL').onchange=e=>{S.set.scaleL=e.target.value;save()};
  $('#bMidi').onclick=connectMidi;
  $('#bLearn').onclick=()=>{learnMap=[];$('#midiInfo').textContent='Toca el pad 1 del Orba'};
  $('#bCal').onclick=calibrate;
  document.querySelectorAll('#segLat button').forEach(b=>b.onclick=()=>{const v=+b.dataset.v;if(v===(S.set.lh|0))return;S.set.lh=v;save();location.reload()});
  $('#bReset').onclick=()=>{if($('#bReset').dataset.c){localStorage.removeItem(SK);location.reload()}else{$('#bReset').dataset.c=1;$('#bReset').textContent='Pulsa otra vez para confirmar'}};
}

/* ============ Sonidos importados (presets .artipreset + WAV del usuario, solo en este dispositivo) ============ */
const PRE={map:{},ready:{}};AE.sbuf={};
let _db=null;
function DB(){if(_db)return _db;_db=new Promise((res,rej)=>{const r=indexedDB.open('ritmo-sonidos',1);
  r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('files');d.createObjectStore('presets',{keyPath:'id'})};
  r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});return _db}
const rq=r=>new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
async function st(name,mode){return(await DB()).transaction(name,mode).objectStore(name)}
async function dbKeys(){return rq((await st('files','readonly')).getAllKeys())}
async function dbGet(f){return rq((await st('files','readonly')).get(f))}
async function dbPut(f,data){return rq((await st('files','readwrite')).put(data,f))}
async function dbPresets(){return rq((await st('presets','readonly')).getAll())}
async function dbPutPreset(p){return rq((await st('presets','readwrite')).put(p))}
async function dbClear(){await rq((await st('files','readwrite')).clear());await rq((await st('presets','readwrite')).clear())}
function curPre(part){const id=S.set.pre&&S.set.pre[part];return id&&PRE.ready[id]?PRE.map[id]:null}
const env255=v=>(+v||0)/255;
function parsePreset(txt){
  const doc=new DOMParser().parseFromString(txt,'application/xml'),pe=doc.querySelector('PresetEntry');if(!pe)return null;
  const mEl=pe.getAttribute('mode')?pe:doc.querySelector('SynthPatch[mode],KitPatch[mode]')||pe;
  const part={Drums:0,Bass:1,Chords:2,Lead:3}[pe.getAttribute('mode')||mEl.getAttribute('mode')];if(part==null)return null;
  const ss=doc.querySelector('SampleSet');if(!ss)return null;const snds=[...ss.querySelectorAll('SampledSound')];if(!snds.length)return null;
  const by={};snds.forEach(x=>{by[+x.getAttribute('sampleIndex')]={f:(x.getAttribute('fileName')||'').toLowerCase(),pitch:+x.getAttribute('pitch'),ls:+x.getAttribute('loopStart')||0,le:+x.getAttribute('loopEnd')||0}});
  const thr=(ss.getAttribute('noteThresholds')||'').split(',').map(x=>parseInt(x)).filter(x=>!isNaN(x));
  const smap=((ss.getAttribute('sampleMap')||'').match(/\[[^\]]*\]/g)||[]).map(b=>parseInt(b.slice(1)));
  const zi=i=>by[isNaN(smap[i])?i:smap[i]];
  const zoneOf=n=>{let i=thr.findIndex(t=>n<=t);if(i<0)i=thr.length-1;return zi(i)};
  const te=doc.querySelector('TuningEntry'),tun=((te&&te.getAttribute('tuning'))||'').split(',').map(x=>parseInt(x)).filter(x=>!isNaN(x));
  const name=pe.getAttribute('name')||'Sin nombre',desc=pe.getAttribute('description')||'';
  if(part===0){
    const sd=[...doc.querySelectorAll('SampleDrumPatch')].map(d=>({midi:+d.getAttribute('midiNote'),note:+d.getAttribute('note'),lvl:+d.getAttribute('level')}));
    const z=m=>{const d=sd.find(x=>x.midi===m&&x.lvl>0);if(!d)return null;const q=zoneOf(d.note);return q&&q.f?{f:q.f,g:d.lvl/255}:null};
    const notes=tun.length===8?tun:[36,38,42,49,43,45,51,70],pads={};notes.forEach((n,i)=>{const q=z(n);if(q)pads[i+1]=q});
    if(!Object.keys(pads).length)return null;const bump=z(39);
    const files=[...new Set(Object.values(pads).concat(bump?[bump]:[]).map(q=>q.f))];
    return{id:'0|'+name,part,name,desc,pads,bump,files}}
  const zones=thr.map((t,i)=>{const q=zi(i);return q&&q.f?{thr:t,f:q.f,pitch:q.pitch>0?q.pitch:mtof(t),ls:q.ls,le:q.le}:null}).filter(Boolean);
  if(!zones.length)return null;
  const sp=doc.querySelector('SynthPatch'),g=k=>env255(sp&&sp.getAttribute(k));
  const env={a:g('ampEnvAttack')**2*2+.002,d:.05+g('ampEnvDecay')**2*4,s:sp&&+sp.getAttribute('ampEnvDecay')>0?g('ampEnvSustain'):1,r:.03+g('ampEnvRelease')**2*3};
  return{id:part+'|'+name,part,name,desc,zones,env,base:tun[0]||(part===1?48:part===2?48:60),files:[...new Set(zones.map(z=>z.f))]}}
function drumHit(k,t,vel){const pr=curPre(0);
  if(pr){const z=k===9?pr.bump:pr.pads[k];const b=z&&AE.sbuf[z.f];if(b){const c=AE.ctx,s=c.createBufferSource(),gn=c.createGain();s.buffer=b;
    gn.gain.value=Math.sqrt(z.g)*1.05*(.45+.55*(vel==null?.85:vel));s.connect(gn).connect(AE.bus.drum);s.start(Math.max(t,c.currentTime));return{s,g:gn}}}
  return playDrum(k===9?'clap':DRUM[k-1],t,vel)}
function sampleNote(bus,P,m,t,vel){
  const z=P.zones.find(q=>m<=q.thr)||P.zones[P.zones.length-1],b=z&&AE.sbuf[z.f];if(!b)return null;
  const c=AE.ctx,s=c.createBufferSource(),fl=c.createBiquadFilter();s.buffer=b;s.playbackRate.value=mtof(m)/z.pitch;
  if(z.le>z.ls&&z.le>0){s.loop=true;s.loopStart=z.ls/b.sampleRate;s.loopEnd=z.le/b.sampleRate}
  fl.type='lowpass';fl.Q.value=.5;const fc=4500*(1+BRIGHT_TILT);fl.frequency.value=fc;
  const E=P.env,amp=voiceBase(c,t,.62*(.45+.55*vel),E.a,E.d,E.s);s.connect(fl).connect(amp).connect(bus);s.start(t);
  return mkVoice([s],amp,fl,fc,E.r,[s])}
async function loadPre(id){const P=PRE.map[id];if(!P)return false;ac();
  for(const f of P.files)if(!AE.sbuf[f]){const ab=await dbGet(f);if(ab)try{AE.sbuf[f]=await AE.ctx.decodeAudioData(ab.slice(0))}catch(e){}}
  PRE.ready[id]=true;return true}
// lector de zip mínimo (DecompressionStream)
async function zipItems(file){const buf=new Uint8Array(await file.arrayBuffer()),dv=new DataView(buf.buffer);
  let e=buf.length-22;while(e>=0&&dv.getUint32(e,true)!==0x06054b50)e--;if(e<0)throw new Error('zip no válido');
  const n=dv.getUint16(e+10,true);let cd=dv.getUint32(e+16,true);const out=[],td=new TextDecoder();
  for(let i=0;i<n;i++){if(dv.getUint32(cd,true)!==0x02014b50)break;
    const meth=dv.getUint16(cd+10,true),cs=dv.getUint32(cd+20,true),nl=dv.getUint16(cd+28,true),xl=dv.getUint16(cd+30,true),cl=dv.getUint16(cd+32,true),lo=dv.getUint32(cd+42,true);
    const name=td.decode(buf.subarray(cd+46,cd+46+nl)).replace(/\\/g,'/');cd+=46+nl+xl+cl;if(name.endsWith('/'))continue;
    out.push({name:name.split('/').pop(),get:async()=>{const ln=dv.getUint16(lo+26,true),lx=dv.getUint16(lo+28,true),d=buf.subarray(lo+30+ln+lx,lo+30+ln+lx+cs);
      if(meth===0)return d.slice().buffer;
      return new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()}})}
  return out}
async function refreshMap(){const have=new Set(await dbKeys()),all=await dbPresets();PRE.map={};let wait=0;
  for(const P of all){if(P.files.every(f=>have.has(f)))PRE.map[P.id]=P;else wait++}return wait}
async function importItems(items){const info=$('#sndInfo');info.textContent='Leyendo…';
  const pres=[],wavs=new Map();
  for(const it of items){const n=it.name.toLowerCase();if(n.endsWith('.artipreset'))pres.push(it);else if(n.endsWith('.wav'))wavs.set(n,it)}
  const have=new Set(await dbKeys()),need=new Set(),before=Object.keys(PRE.map).length;
  for(const it of pres){try{const P=parsePreset(new TextDecoder().decode(await it.get()));if(!P)continue;await dbPutPreset(P);P.files.forEach(f=>{if(wavs.has(f)&&!have.has(f))need.add(f)})}catch(e){}}
  if(!pres.length)for(const f of wavs.keys())if(!have.has(f))need.add(f);
  let i=0;for(const f of need){i++;if(i%10===0)info.textContent='Guardando muestras '+i+'/'+need.size+'…';await dbPut(f,await wavs.get(f).get())}
  const wait=await refreshMap(),now=Object.keys(PRE.map).length;fillPreSelects();
  info.textContent=`${now} sonidos listos`+(now>before?` (+${now-before})`:'')+(wait?` · ${wait} presets esperan sus muestras`:'');
  const DEFP=[['0|Orba 2 Drum'],['1|Rubber Band Bass','1|Orba 2 Bass'],['2|Vocal Chords'],['3|Glass Clink']],act=[];
  for(let p=0;p<4;p++){if(S.set.pre[p])continue;const id=DEFP[p].find(x=>PRE.map[x])||Object.keys(PRE.map).find(x=>PRE.map[x].part===p);if(id){await choosePre(p,id);act.push(PRE.map[id].name)}}
  info.textContent=`${now} sonidos importados`+(act.length?' · activados: '+act.join(', '):'')+(wait?` · ${wait} presets esperan sus muestras`:'')}
function fillPreSelects(){for(let p=0;p<4;p++){const sel=$('#pre'+p);if(!sel)continue;sel.innerHTML='';
  const o=document.createElement('option');o.value='';o.textContent='Sintetizado (app)';sel.appendChild(o);
  Object.values(PRE.map).filter(P=>P.part===p).sort((a,b)=>a.name.localeCompare(b.name)).forEach(P=>{const q=document.createElement('option');q.value=P.id;q.textContent=P.name;sel.appendChild(q)});
  sel.value=S.set.pre[p]||''}
  const n=Object.keys(PRE.map).length;if($('#sndInfo').textContent==='')$('#sndInfo').textContent=n?n+' sonidos importados':'Solo sonidos sintetizados'}
async function choosePre(p,id){S.set.pre[p]=id||null;save();if(id){$('#sndInfo').textContent='Cargando '+PRE.map[id].name+'…';await loadPre(id);$('#sndInfo').textContent=PRE.map[id].name+' listo'}fillPreSelects();hud()}
async function initSounds(){try{await refreshMap();fillPreSelects();
  for(let p=0;p<4;p++){const id=S.set.pre[p];if(id&&PRE.map[id])loadPre(id);else S.set.pre[p]=null}}catch(e){$('#sndInfo').textContent='Este navegador no permite guardar sonidos'}}
function bindSounds(){
  for(let p=0;p<4;p++)$('#pre'+p).onchange=e=>choosePre(p,e.target.value);
  $('#bImpDir').onclick=()=>$('#fDir').click();$('#bImpZip').onclick=()=>$('#fZip').click();
  $('#fDir').onchange=async e=>{const fs=[...e.target.files];e.target.value='';await importItems(fs.map(f=>({name:f.name,get:()=>f.arrayBuffer()})))};
  $('#fZip').onchange=async e=>{const fs=[...e.target.files];e.target.value='';let items=[];
    for(const f of fs){if(/\.zip$/i.test(f.name)){try{items=items.concat(await zipItems(f))}catch(err){$('#sndInfo').textContent='No he podido abrir '+f.name}}else items.push({name:f.name,get:()=>f.arrayBuffer()})}
    await importItems(items)};
  $('#bImpDel').onclick=async()=>{if(!$('#bImpDel').dataset.c){$('#bImpDel').dataset.c=1;$('#bImpDel').textContent='Pulsa otra vez para confirmar';return}
    await dbClear();PRE.map={};PRE.ready={};AE.sbuf={};S.set.pre={0:null,1:null,2:null,3:null};save();$('#bImpDel').textContent='Borrar sonidos importados';delete $('#bImpDel').dataset.c;$('#sndInfo').textContent='';fillPreSelects()};
}

/* ============ Tutorial interactivo en pantalla ============ */
const ALLP=[1,2,3,4,5,6,7,8];
const TUT={
 play:[
  {t:'Tu Orba',x:'Ocho pads alrededor y el botón A en el centro. Toca cualquier pad.',hl:ALLP,wait:t=>t==='pad'},
  {t:'Drum',x:'Empiezas en Drum: cada pad es una percusión. Toca el 1 (bombo) y el 2 (caja).',hl:[1,2],wait:(t,d,s)=>{if(t==='pad')s[d.k]=1;return s[1]&&s[2]}},
  {t:'Bump',x:'Da un golpecito en el borde exterior del Orba: suena una palmada.',hl:'rim',wait:t=>t==='bump'},
  {t:'El botón A',x:'Pulsa A una vez y suéltalo: pasas a la parte siguiente, Bass.',hl:'a',wait:(t,d)=>t==='part'&&d===1},
  {t:'Bass',x:'Suena una nota cada vez, en Do mayor. Toca cuatro notas cualesquiera.',hl:ALLP,wait:(t,d,s)=>t==='pad'&&(s.n=(s.n||0)+1)>=4},
  {t:'Vibrato',x:'Mantén un pad pulsado y mueve el dedo de lado a lado.',hl:null,wait:t=>t==='vib'},
  {t:'Atajos con A',x:'Mantén A y, sin soltarlo, toca el pad 3: vas directo a Chord.',hl:['a',3],wait:(t,d)=>t==='part'&&d===2},
  {t:'Chord',x:'Cada pad es un acorde de 4 notas. Toca el 1, el 4 y el 5: la progresión más usada del pop.',hl:[1,4,5],wait:(t,d,s)=>{if(t==='pad')s[d.k]=1;return s[1]&&s[4]&&s[5]}},
  {t:'Lead',x:'Mantén A y toca el 4 para ir a Lead. Está en escala pentatónica: casi cualquier melodía suena bien.',hl:['a',4],wait:(t,d)=>t==='part'&&d===3},
  {t:'Radiate',x:'Toca un pad cerca del centro y desliza el dedo hacia fuera: el sonido se abre.',hl:null,wait:t=>t==='rad'},
  {t:'Grabar un bucle',x:'Vuelve a Drum con A + 1. Después mantén A y toca el 6 para grabar: oirás el metrónomo.',hl:['a',1,6],wait:(t,d)=>t==='rec'&&d===true},
  {t:'Toca y cierra',x:'Toca un ritmo sencillo. Al acabar el compás, pulsa A para cerrar el bucle.',hl:'a',wait:t=>t==='loop'},
  {t:'Añade capas',x:'Sigues grabando. Cambia a Bass con A + 2 y toca encima del bucle.',hl:['a',2],wait:(t,d)=>t==='recEv'&&d!==0},
  {t:'Salir de grabación',x:'A + 6 para salir. El bucle sigue sonando, ya sin metrónomo.',hl:['a',6],wait:(t,d)=>t==='rec'&&d===false},
  {t:'Pausa',x:'A + 5 pausa o reanuda el bucle. Pruébalo.',hl:['a',5],wait:t=>t==='pp'},
  {t:'Tempo y borrar',x:'A + 7 a golpes marca el tempo; si deslizas, lo subes o bajas. Para borrar mantén A + 6: si sueltas al acabar la vuelta naranja, se borra la parte; si esperas a la roja, se borra todo.',hl:['a',7,6]},
  {t:'¡Listo!',x:'Ya sabes usar el Orba. Tienes la referencia completa en ≡ → Manual.',hl:null}],
 learn:[
  {t:'Aprender ritmos',x:'Es un Simon de ritmo: la app toca y tú repites. Pulsa A para empezar.',hl:'a',wait:t=>t==='round'},
  {t:'Escucha y repite',x:'Tras 4 clics de cuenta, mira qué pads se encienden. Cuando aparezca «¡Tú!», repítelo en el compás siguiente.',hl:null,wait:t=>t==='judged'},
  {t:'La corrección',x:'Abajo ves cada paso: verde a tiempo, naranja justo, rojo fallo. Si fallas, pulsa A y repites la ronda. Si aciertas, el ritmo crece solo.',hl:null},
  {t:'Niveles y ayudas',x:'En ≡ eliges nivel, práctica libre, modo memoria (sin rejilla) o lento. Supera 3 ritmos para abrir el siguiente nivel.',hl:null},
  {t:'¡A practicar!',x:'Cada día hay un reto nuevo que mantiene tu racha.',hl:null}]};
let tut=null,hlG=null;
function emit(t,d){if(!tut||tut.adv)return;const s=tut.list[tut.i];if(s.wait&&s.wait(t,d,tut.st)){tut.adv=true;$('#tutW').textContent='✓ ¡Bien!';setTimeout(()=>{if(tut){tut.adv=false;tutGo(1)}},800)}}
function tutStart(kind){closeSheet();setMode(kind);
  if(kind==='play'){PL.rec=false;PL.loop=null;PL.playing=false;PL.part=0;PL.oct=[0,0,0,0];stopT();leds();hud()}
  tut={kind,list:TUT[kind],i:0,st:{},adv:false};$('#tut').hidden=false;$('#below').style.visibility='hidden';tutShow()}
function tutEnd(){if(tut){S.tut=S.tut||{};S.tut[tut.kind]=1;save()}tut=null;$('#tut').hidden=true;$('#below').style.visibility='';drawHl(null)}
function tutGo(d){const n=tut.i+d;if(n>=tut.list.length){tutEnd();return}tut.i=Math.max(0,n);tut.st={};tutShow()}
function tutShow(){const s=tut.list[tut.i],last=tut.i===tut.list.length-1;
  $('#tutN').textContent=(tut.i+1)+' / '+tut.list.length;$('#tutT').textContent=s.t;$('#tutX').textContent=s.x;
  $('#tutW').textContent=s.wait?'→ Hazlo en el Orba':'';$('#tutNext').textContent=last?'Terminar':s.wait?'Saltar paso':'Siguiente';
  $('#tutBack').style.visibility=tut.i?'visible':'hidden';$('#tutBar').style.width=((tut.i+1)/tut.list.length*100)+'%';drawHl(s.hl)}
function drawHl(h){if(!hlG){hlG=el('g',{'pointer-events':'none'},svg)}hlG.innerHTML='';if(!h)return;
  const list=Array.isArray(h)?h:[h];
  list.forEach(x=>{if(x==='a')el('circle',{r:122,class:'hl'},hlG);else if(x==='rim')el('circle',{r:494,class:'hl'},hlG);else el('path',{d:sector(R_HUB+6,R_PAD-4,(x-1)*45+1.5,x*45-1.5),class:'hl'},hlG)})}
function bindTut(){$('#tutNext').onclick=()=>tutGo(1);$('#tutBack').onclick=()=>tutGo(-1);$('#tutSkip').onclick=tutEnd;
  $('#bTutPlay').onclick=()=>tutStart('play');$('#bTutLearn').onclick=()=>tutStart('learn')}

/* ============ Inicio ============ */
document.querySelectorAll('.appver').forEach(e=>e.textContent='Ritmo diario v'+APP_VER);
applyBg();buildOrba();bindInput();bindUI();bindSounds();bindTut();syncSet();initSounds();
buildCur();applyMode();
// desbloquear audio en el primer gesto y pre-renderizar la batería
const unlock=()=>{ac();window.removeEventListener('pointerdown',unlock,true);window.removeEventListener('keydown',unlock,true)};
window.addEventListener('pointerdown',unlock,true);window.addEventListener('keydown',unlock,true);
if(!S.tut||!S.tut[mode])setTimeout(()=>{if(!tut)tutStart(mode)},700);
window.__rd={partOn,partOff,S,PL,TR,PRE,parsePreset,importItems,zipItems,get tut(){return tut},get cur(){return cur},LEVELS,generate,makeRounds,seedOf,beatAt:t=>beatAt(t),get AE(){return AE},closeLoop,toggleRec};
})();

// body_page.h - Pip's phone page, served from the rover's own access point.
// One self-contained page: no external files, fonts or CDNs (design.firmware.forbidden). Every number
// it shows or uses (speeds, distances, timeouts, the camera add-on's address) comes from the firmware's
// "hello" message, which reads them from the generated headers. Drive commands go out at PIP_DRIVE_HZ
// with a rising sequence number; the page stops sending (and sends STOP) as soon as it is hidden.
// Video comes straight from the camera add-on; with none fitted the page says "no camera" and Pip
// drives the same.
#pragma once

static const char PIP_PAGE_HTML[] = R"PIPPAGE(<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="color-scheme" content="dark"><title>Pip</title>
<style>
:root{--bg:#15110e;--pan:#221c17;--ink:#f7efe4;--dim:#a99c8d;--pip:#ff6b1a;--ok:#39d98a;--warn:#ffc43d;--bad:#ff3b3b;--line:#3b322b}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:4px solid var(--pip);background:linear-gradient(90deg,#2a1a0f,#15110e)}
.logo{font-weight:900;font-size:30px;letter-spacing:.5px;line-height:1}.logo i{color:var(--pip);font-style:normal}
.brand{font-size:12px;color:var(--dim)}
#conn{margin-left:auto;font-weight:800;font-size:14px;padding:5px 12px;border-radius:99px;background:var(--line)}
#conn.on{background:var(--ok);color:#03210f}
nav{display:flex;background:var(--pan)}
nav button{flex:1;padding:13px;font:inherit;font-weight:900;letter-spacing:1px;background:none;color:var(--dim);border:0;border-bottom:4px solid transparent}
nav button.sel{color:var(--ink);border-bottom-color:var(--pip)}
main{padding:12px 14px 104px;max-width:560px;margin:0 auto}
.video{position:relative;background:#000;border-radius:16px;overflow:hidden;aspect-ratio:4/3;border:3px solid var(--line)}
.video img{width:100%;height:100%;object-fit:contain;display:block}
.video img.rot{transform:rotate(180deg)}
.tag{position:absolute;left:8px;top:8px;background:#000a;padding:2px 9px;border-radius:9px;font-size:13px;font-weight:700}
#state{margin:12px 0 6px;padding:10px;border-radius:14px;background:var(--pan);text-align:center}
#state b{display:block;font-size:26px;font-weight:900;letter-spacing:1px}
#state span{font-size:14px;color:var(--dim)}
#state.bad{background:var(--bad)}#state.bad span,#state.warn span,#state.ok span{color:inherit;opacity:.85}
#state.warn{background:var(--warn);color:#271b00}#state.ok{background:var(--ok);color:#03210f}
.badges{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-bottom:8px}
.badge{font-size:13px;font-weight:900;padding:4px 10px;border-radius:99px;background:var(--line)}
.badge.red{background:var(--bad)}
.modes{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
button.big,.modes button{font:inherit;font-weight:900;font-size:17px;padding:14px 8px;border-radius:14px;border:3px solid var(--line);background:var(--pan);color:var(--ink)}
.modes button.sel{background:var(--pip);border-color:var(--pip);color:#1c0c02}
button:disabled{opacity:.4}
label.tog{display:flex;align-items:center;gap:10px;margin:10px 2px;font-weight:700}
label.tog input{width:24px;height:24px;accent-color:var(--pip)}
#pad{touch-action:none;user-select:none;-webkit-user-select:none;margin:12px auto;width:min(76vw,290px);aspect-ratio:1;border-radius:50%;background:radial-gradient(circle,#30271f 0,#1b1612 72%);border:4px solid var(--line);position:relative}
#pad.off{opacity:.35}
#pad:before,#pad:after{content:"";position:absolute;background:var(--line)}
#pad:before{left:50%;top:10%;bottom:10%;width:2px}#pad:after{top:50%;left:10%;right:10%;height:2px}
#knob{position:absolute;width:34%;height:34%;left:33%;top:33%;border-radius:50%;background:var(--pip);box-shadow:0 0 0 7px #ff6b1a33;z-index:1}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-top:8px}
.cell{background:var(--pan);border-radius:12px;padding:8px 4px;text-align:center;border:2px solid transparent}
.cell small{display:block;color:var(--dim);font-size:12px}.cell b{font-size:18px}
.cell.cliff{background:var(--bad);border-color:#fff3}.cell.cliff small{color:#fff}
.cell.stopz{background:var(--bad)}.cell.slowz{background:var(--warn);color:#271b00}
#faults{color:var(--warn);font-size:14px;margin-top:8px;min-height:1em}
#view{display:none;background:var(--warn);color:#271b00;font-weight:900;text-align:center;padding:8px;border-radius:12px;margin-bottom:8px}
#stop{position:fixed;left:14px;right:14px;bottom:14px;max-width:532px;margin:0 auto;padding:18px;font:inherit;font-size:24px;font-weight:900;letter-spacing:2px;border:0;border-radius:18px;background:var(--bad);color:#fff;box-shadow:0 6px 0 #861010}
.svc section{background:var(--pan);border-radius:14px;padding:12px;margin:10px 0}
.svc h3{margin:0 0 4px;font-size:16px;color:var(--pip)}
.svc p{margin:4px 0 8px;font-size:14px;color:var(--dim)}
.svc .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}
.svc input[type=text]{font:inherit;width:6.5em;padding:10px;border-radius:10px;border:2px solid var(--line);background:#0e0b09;color:var(--ink)}
.svc button.big{font-size:15px;padding:12px 12px}
.hold{background:#3a2a1d!important;border-color:var(--pip)!important}
.msg{font-size:14px;font-weight:700;margin-top:4px;min-height:1em}
.hid{display:none}
table{width:100%;border-collapse:collapse;font-size:14px}td{padding:3px 0}td:last-child{text-align:right;font-weight:700}
</style></head><body>
<header><div><div class="logo">P<i>i</i>p</div><div class="brand">DR-1 desk rover</div></div><div id="conn">offline</div></header>
<nav><button id="tabDrive" class="sel">DRIVE</button><button id="tabSvc">SERVICE</button></nav>
<main>
<div id="pDrive">
 <div id="view">VIEW ONLY: another phone is driving Pip</div>
 <div class="video"><img id="vid" alt=""><span class="tag" id="vtag">no camera</span></div>
 <div id="state"><b id="stWord">CONNECTING</b><span id="stWhy">join Pip's Wi-Fi, then open this page</span></div>
 <div class="badges" id="badges"></div>
 <div class="modes"><button id="mIdle" class="sel">IDLE</button><button id="mDrive">DRIVE</button><button id="mExplore">EXPLORE</button></div>
 <label class="tog"><input type="checkbox" id="slow"> Slow (explore speed)</label>
 <div id="pad" class="off"><div id="knob"></div></div>
 <div class="grid">
  <div class="cell" id="e0"><small>front-left</small><b>-</b></div>
  <div class="cell" id="e1"><small>front-right</small><b>-</b></div>
  <div class="cell" id="e2"><small>rear</small><b>-</b></div>
  <div class="cell" id="cTof"><small>distance</small><b id="tof">-</b></div>
  <div class="cell"><small>5 V rail</small><b id="rail">-</b></div>
  <div class="cell"><small>video</small><b id="fps">-</b></div>
 </div>
 <div id="faults"></div>
</div>
<div id="pSvc" class="svc hid">
 <section><h3>Rail calibration (Stage 4)</h3><p>Meter the 5 V row (20 V DC). Type the reading, then Save.</p>
  <div class="row"><input type="text" id="railIn" inputmode="decimal" placeholder="V"> V <button class="big" id="railGo">Save</button></div>
  <div class="row">Page now: <b id="railNow">-</b></div><div class="msg" id="railMsg"></div></section>
 <section><h3>Nudge (Stage 5)</h3><p>Hold to creep forward at the slowest speed. Edge sensors stay on.</p>
  <button class="big" id="hNudge">HOLD: creep forward</button></section>
 <section><h3>Speed calibration (Stage 7)</h3><p>On the floor, along your 1 m tape. Hold a button to drive straight, time 1 m, type the seconds.</p>
  <div class="row"><button class="big" id="hSlow">HOLD: explore speed</button><input type="text" id="tSlow" inputmode="decimal" placeholder="s"> s</div>
  <div class="row"><button class="big" id="hFull">HOLD: top speed</button><input type="text" id="tFull" inputmode="decimal" placeholder="s"> s</div>
  <div class="row"><button class="big" id="spdGo">Save speeds</button></div><div class="msg" id="spdMsg"></div></section>
 <section><h3>Wheels</h3><p>If DRIVE forward turns a wheel backwards, flip that wheel. If Pip turns the wrong way, swap.</p>
  <label class="tog"><input type="checkbox" id="invL"> Flip left wheel</label>
  <label class="tog"><input type="checkbox" id="invR"> Flip right wheel</label>
  <label class="tog"><input type="checkbox" id="swap"> Swap left and right</label>
  <button class="big" id="wheelGo">Save wheels</button><div class="msg" id="wheelMsg"></div></section>
 <section><h3>Beeper</h3><p>Find the loudest pitch, then Save.</p>
  <div class="row"><input type="text" id="bHz" inputmode="numeric"> Hz <button class="big" id="bTest">Test</button><button class="big" id="bGo">Save</button></div><div class="msg" id="bMsg"></div></section>
 <section><h3>Video (camera add-on)</h3><p>The camera add-on streams on its own. No camera fitted? The drive page says "no camera" and Pip works the same.</p>
  <table id="camT"></table>
  <label class="tog"><input type="checkbox" id="rot"> Turn the picture upside down (this phone only)</label></section>
 <section><h3>Bus</h3><table id="busT"></table>
  <label class="tog"><input type="checkbox" id="fast"> Fast bus (only after pip-bench passed its fast-bus test)</label>
  <button class="big" id="fastGo">Save (applies after restart)</button><div class="msg" id="fastMsg"></div></section>
 <section><h3>Pip</h3><table id="infoT"></table>
  <div class="row"><button class="big" id="clrRes">Clear reset counter</button><button class="big" id="reboot">Restart Pip</button></div><div class="msg" id="infoMsg"></div></section>
</div>
</main>
<button id="stop">STOP</button>
<script>
(()=>{"use strict";
const $=id=>document.getElementById(id);
let ws=null,seq=0,mode="stop",stick={x:0,y:0},hold=null,visible=!document.hidden,H={},T={},lastTel=0,exploreAt=0,sendTimer=null;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function send(o){if(ws&&ws.readyState===1)ws.send(JSON.stringify(o));}
function drive(over){
 if(!visible)return;
 let l=0,r=0,m=mode,slow=$("slow").checked,creep=false;
 if(over){m="manual";}
 else if(hold){m="manual";l=r=100;slow=hold==="slow";creep=hold==="nudge";}
 else if(mode==="manual"){let y=stick.y,x=stick.x;if(Math.abs(y)<0.12)y=0;l=Math.round(clamp(y+x,-1,1)*100);r=Math.round(clamp(y-x,-1,1)*100);}
 send({t:"drive",seq:++seq,l,r,mode:m,slow,creep});
}
function startSending(){if(sendTimer)clearInterval(sendTimer);sendTimer=setInterval(()=>drive(false),1000/(H.driveHz||20));}
function setMode(m){mode=m;hold=null;stick={x:0,y:0};knobHome();if(m==="explore")exploreAt=Date.now();modeUI();drive(false);}
function stopNow(hidden){mode="stop";hold=null;stick={x:0,y:0};knobHome();modeUI();send({t:"drive",seq:++seq,l:0,r:0,mode:"stop",slow:false,creep:false,hidden:!!hidden});}
function modeUI(){$("mIdle").className=mode==="stop"?"sel":"";$("mDrive").className=mode==="manual"?"sel":"";$("mExplore").className=mode==="explore"?"sel":"";$("pad").className=mode==="manual"?"":"off";}
$("mIdle").onclick=()=>setMode("stop");$("mDrive").onclick=()=>setMode("manual");$("mExplore").onclick=()=>setMode("explore");
$("stop").onclick=()=>stopNow(false);
// ---- drive pad ----
const pad=$("pad"),knob=$("knob");let pid=null;
function knobHome(){knob.style.left="33%";knob.style.top="33%";}
function setStick(e){const b=pad.getBoundingClientRect();let x=(e.clientX-b.left)/b.width*2-1,y=-((e.clientY-b.top)/b.height*2-1);const d=Math.hypot(x,y);if(d>1){x/=d;y/=d;}stick={x,y};knob.style.left=(33+x*33)+"%";knob.style.top=(33-y*33)+"%";}
pad.addEventListener("pointerdown",e=>{if(mode!=="manual")return;pid=e.pointerId;pad.setPointerCapture(pid);setStick(e);e.preventDefault();});
pad.addEventListener("pointermove",e=>{if(e.pointerId===pid)setStick(e);});
const rel=e=>{if(e.pointerId===pid){pid=null;stick={x:0,y:0};knobHome();}};
pad.addEventListener("pointerup",rel);pad.addEventListener("pointercancel",rel);
// ---- hold-to-run buttons (service page) ----
function holdBtn(id,kind){const b=$(id);
 const on=e=>{e.preventDefault();if(hold)return;drive(true);hold=kind;b.classList.add("hold");};
 const off=()=>{if(hold!==kind)return;hold=null;b.classList.remove("hold");stopNow(false);};
 b.addEventListener("pointerdown",on);b.addEventListener("pointerup",off);b.addEventListener("pointercancel",off);b.addEventListener("pointerleave",off);}
holdBtn("hNudge","nudge");holdBtn("hSlow","slow");holdBtn("hFull","full");
// ---- page hidden / closed = stop (design.safety.stopOn) ----
document.addEventListener("visibilitychange",()=>{visible=!document.hidden;if(!visible){stopNow(true);videoStop();}else{videoStart();}});
window.addEventListener("pagehide",()=>stopNow(true));
// ---- tabs ----
function tab(s){$("pDrive").className=s?"hid":"";$("pSvc").className=s?"svc":"svc hid";$("tabDrive").className=s?"":"sel";$("tabSvc").className=s?"sel":"";if(s&&mode!=="stop")stopNow(false);}
$("tabDrive").onclick=()=>tab(false);$("tabSvc").onclick=()=>tab(true);
// ---- video from the camera add-on: MJPEG read with fetch so the page can count frames ----
let vctl=null,frames=0,fpsT=performance.now(),urls=[],camLive=false,camFps=0,lastFrameAt=0;
function camState(live){camLive=live;$("vtag").textContent=live?"camera add-on":"no camera";camTable();}
function camTable(){const t=$("camT");if(t&&H.camIp)t.innerHTML=row("camera add-on",camLive?"streaming":"not found (none fitted, or off)")+row("address",H.camIp)+row("frame rate",camLive&&camFps>0?camFps.toFixed(1)+" fps":"-");}
function videoStop(){if(vctl){vctl.abort();vctl=null;}}
function showJpeg(j){const u=URL.createObjectURL(new Blob([j],{type:"image/jpeg"}));$("vid").src=u;urls.push(u);while(urls.length>3)URL.revokeObjectURL(urls.shift());frames++;lastFrameAt=performance.now();if(!camLive)camState(true);}
function find2(b,a1,a2,from){for(let i=from;i<b.length-1;i++)if(b[i]===a1&&b[i+1]===a2)return i;return -1;}
async function videoStart(){
 if(!H.stream||vctl||!visible)return;
 if(!(window.ReadableStream&&window.AbortController)){const v=$("vid");v.onload=()=>camState(true);v.onerror=()=>camState(false);v.src=H.stream;return;}
 const ctl=new AbortController();vctl=ctl;lastFrameAt=performance.now();
 try{const res=await fetch(H.stream,{signal:ctl.signal,mode:"cors",cache:"no-store"});
  if(!res.ok||!res.body)throw 0;
  const rd=res.body.getReader();let buf=new Uint8Array(0);
  for(;;){const {value,done}=await rd.read();if(done)break;const nb=new Uint8Array(buf.length+value.length);nb.set(buf);nb.set(value,buf.length);buf=nb;
   for(;;){const s=find2(buf,0xFF,0xD8,0);if(s<0){if(buf.length>300000)buf=new Uint8Array(0);break;}
    const e=find2(buf,0xFF,0xD9,s+2);if(e<0){if(s>0)buf=buf.slice(s);break;}
    showJpeg(buf.slice(s,e+2));buf=buf.slice(e+2);}}
 }catch(err){}
 if(vctl===ctl){vctl=null;camState(false);if(visible)setTimeout(videoStart,3000);}}
// no frame for 6 s (camera off, reset or out of range): drop the stream and look again
setInterval(()=>{const n=performance.now(),f=frames*1000/(n-fpsT);frames=0;fpsT=n;camFps=f;if(vctl&&n-lastFrameAt>6000)vctl.abort();
 $("fps").textContent=f>0?f.toFixed(1)+" fps":(camLive?"-":"no camera");camTable();},1000);
$("rot").checked=localStorage.getItem("pipRot")==="1";$("vid").className=$("rot").checked?"rot":"";
$("rot").onchange=()=>{localStorage.setItem("pipRot",$("rot").checked?"1":"0");$("vid").className=$("rot").checked?"rot":"";};
// ---- telemetry ----
function cell(id,cliff){const c=$(id);c.className="cell"+(cliff?" cliff":"");c.querySelector("b").textContent=cliff?"CLIFF":"floor";}
function onTel(m){T=m;lastTel=Date.now();
 const st=$("state");$("stWord").textContent=m.st;$("stWhy").textContent=m.why||"";
st.className=(m.f||m.st==="LIFTED"||m.st==="EDGE"||m.st==="STUCK")?"bad":(m.lock?"warn":(m.st==="DRIVING"||m.st==="EXPLORING"?"ok":""));
 let bd="";if(m.lock)bd+='<span class="badge red">MOTORS LOCKED</span>';if(m.btn)bd+='<span class="badge">PAT</span>';if(m.lift)bd+='<span class="badge red">LIFTED</span>';if(m.rearm&&!m.lock)bd+='<span class="badge">READY</span>';$("badges").innerHTML=bd;
 cell("e0",m.e[0]);cell("e1",m.e[1]);cell("e2",m.e[2]);
 const tc=$("cTof");tc.className="cell"+(m.zone==="STOP"?" stopz":(m.zone==="SLOW"?" slowz":""));
 $("tof").textContent=!m.tofOk?"no data":(m.tgt?m.tof+" mm"+(m.zone?" "+m.zone:""):"clear");
 $("rail").textContent=m.railOk?m.rail.toFixed(2)+" V":"-";$("railNow").textContent=m.railOk?m.rail.toFixed(2)+" V (raw "+m.raw.toFixed(2)+")":"-";
 $("faults").textContent=(m.flist&&m.flist.length)?"Faults: "+m.flist.join(", "):"";
 $("view").style.display=(m.view&&!m.drv)?"block":"none";
 if(mode==="explore"&&(m.xoff||(m.mode!=="explore"&&Date.now()-exploreAt>800))){mode="stop";modeUI();}
 const info=$("infoT");if(info&&H.fw)info.innerHTML=row("firmware",H.fw)+row("loop",m.hz+" Hz")+row("last command",m.age>9e6?"-":m.age+" ms")+row("resets",H.resets)+row("last reset",H.reset)+row("Wi-Fi devices",m.sta+" of "+H.maxSta+" (phone + camera)");}
function row(a,b){return "<tr><td>"+a+"</td><td>"+b+"</td></tr>";}
function onHello(m){H=m;startSending();
 $("invL").checked=!!m.invL;$("invR").checked=!!m.invR;$("swap").checked=!!m.swap;$("bHz").value=m.beepHz;$("fast").checked=!!m.i2cFast;
 $("busT").innerHTML=row("devices found",(m.dev||[]).join(" ")||"none")+row("OLED 0x3C",m.oled?"yes":"NO")+row("ToF 0x29",m.tof?"yes":"NO")+row("bus speed",m.i2cHz/1000+" kHz");
 camTable();if(!vctl)videoStart();}
function onAck(m){const box={rail:"railMsg",speed:"spdMsg",wheels:"wheelMsg",beep:"bMsg",i2c:"fastMsg",resets:"infoMsg",reboot:"infoMsg"}[m.what];if(box)$(box).textContent=(m.ok?"Saved. ":"Not saved: ")+(m.msg||"");if(m.ok&&m.what!=="reboot")send({t:"hello"});}
const num=id=>parseFloat(String($(id).value).replace(",","."));
$("railGo").onclick=()=>send({t:"cal",what:"rail",v:num("railIn")});
$("spdGo").onclick=()=>send({t:"cal",what:"speed",slowS:num("tSlow")||0,fullS:num("tFull")||0});
$("wheelGo").onclick=()=>send({t:"svc",what:"wheels",invL:$("invL").checked,invR:$("invR").checked,swap:$("swap").checked});
$("bTest").onclick=()=>send({t:"svc",what:"beepTest",hz:num("bHz")});
$("bGo").onclick=()=>send({t:"svc",what:"beep",hz:num("bHz")});
$("fastGo").onclick=()=>send({t:"svc",what:"i2c",on:$("fast").checked});
$("clrRes").onclick=()=>send({t:"svc",what:"resets"});
$("reboot").onclick=()=>{if(confirm("Restart Pip?"))send({t:"svc",what:"reboot"});};
// ---- socket ----
function connect(){
 try{ws=new WebSocket("ws://"+location.host+"/ws");}catch(e){setTimeout(connect,1000);return;}
 ws.onopen=()=>{$("conn").textContent="online";$("conn").className="on";send({t:"hello"});};
 ws.onclose=()=>{$("conn").textContent="offline";$("conn").className="";$("stWord").textContent="NO LINK";$("stWhy").textContent="Pip stops by itself. Reconnecting...";setTimeout(connect,1000);};
 ws.onmessage=e=>{let m;try{m=JSON.parse(e.data);}catch(_){return;}if(m.t==="tel")onTel(m);else if(m.t==="hello")onHello(m);else if(m.t==="ack")onAck(m);};}
setInterval(()=>{if(ws&&ws.readyState===1&&Date.now()-lastTel>1500){$("stWord").textContent="NO DATA";}},500);
connect();modeUI();
})();
</script></body></html>)PIPPAGE";

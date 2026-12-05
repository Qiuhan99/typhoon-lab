import * as THREE from './vendor/three.module.js';
import {OrbitControls} from './vendor/OrbitControls.js';

async function loadArchiveAsset(name) {
 const response = await fetch(new URL(name, import.meta.url));
 if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status})`);
 return response.json();
}

const $=s=>document.getElementById(s),R=6371.0088,COL={base:'#f4a261',corrected:'#35d9ed',observed:'#f1f5f9'},palette=['#c39be4','#e3c775','#88b7e6','#ee91ac','#b0c793'];let app;const stage=async(n,s)=>{$('progress').value=n;$('stage').textContent=s;await new Promise(requestAnimationFrame)};
class ObservationIntake {
 static hkoRoot='https://www.weather.gov.hk/wxinfo/currwx/';
 static stepMs=6*3600000;

 static xml(text,root){
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('XML declarations for external entities are unsupported.');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if(doc.documentElement.localName!==root||doc.querySelector('parsererror'))throw Error('This is not the expected HKO XML file.');
  return doc.documentElement;
 }
 static field(node,tag){
  return [...(node?.children??[])].find(child=>child.localName===tag)?.textContent.trim()??'';
 }
 static instant(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))
   throw Error('Each time must be ISO 8601 with a UTC offset.');
  if(new Date(value.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10)!==value.slice(0,10))
   throw Error('Invalid calendar date.');
  return new Date(value).toISOString();
 }
 static coordinate(value,positive,negative,limit){
  const match=value.match(/^(\d+(?:\.\d+)?)\s*([NSEW])$/i);
  if(!match||![positive,negative].includes(match[2].toUpperCase())||+match[1]>limit)throw Error('Invalid HKO position coordinate.');
  return +match[1]*(match[2].toUpperCase()===negative?-1:1);
 }
 static hkoTrack(text,id,now=Date.now()){
  if(!/^[0-9]{4}$/.test(id)||id==='0000')throw Error('Use the official hko_tctrack_####.xml filename.');
  const root=this.xml(text,'TropicalCycloneTrack');
  const report=[...root.children].find(node=>node.localName==='WeatherReport');
  const header=[...root.children].find(node=>node.localName==='BulletinHeader');
  if(!report||!header)throw Error('The HKO track is missing its bulletin or weather report.');
  const bulletinTime=this.instant(this.field(header,'BulletinTime'));
  const storm=this.field(report,'TropicalCycloneName');
  const records=new Map();
  // Process analysis after past positions so the latest analysis wins a duplicate valid time.
  for(const group of ['PastInformation','AnalysisInformation']){
   for(const section of [...report.children].filter(node=>node.localName===group)){
    for(const timeNode of section.getElementsByTagName('Time')){
     const time=this.instant(timeNode.textContent.trim());
     const node=timeNode.parentElement;
     const lat=this.coordinate(this.field(node,'Latitude'),'N','S',90),lon=this.coordinate(this.field(node,'Longitude'),'E','W',180);
     const classification=this.field(node,'Intensity');
     const wind=this.field(node,'MaximumWind').match(/^(\d+(?:\.\d+)?)\s*km\/h$/i);
     records.set(time,{...records.get(time),time,availableAt:bulletinTime,lat,lon,
      ...(classification?{classification}:{}),...(wind?{windKt:Math.round(+wind[1]/1.852*10)/10}:{})});
    }
   }
  }
  return this.validate({stormId:'HKO-'+id,storm,source:'Hong Kong Observatory',bulletinTime,
   sourceUrl:this.hkoRoot+'hko_tctrack_'+id+'.xml',observations:[...records.values()]},now);
 }
 static validate(payload,now=Date.now()){
  if(!payload||!Array.isArray(payload.observations)||payload.observations.length<1||payload.observations.length>1000)
   throw Error('Provide 1–1,000 timestamped observed positions.');
  if(typeof payload.stormId!=='string'||!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(payload.stormId)||
     typeof payload.storm!=='string'||!/^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(payload.storm))
   throw Error('Provide an English storm name and a stable storm ID.');
  const seen=new Set();
  const observations=payload.observations.map(row=>{
   const time=this.instant(row?.time),availableAt=this.instant(row?.availableAt);
   if(Date.parse(time)>Date.parse(availableAt)||Date.parse(availableAt)>now)
    throw Error('Position availability must be at or after its valid time and no later than now.');
   if(!Number.isFinite(row.lat)||!Number.isFinite(row.lon)||Math.abs(row.lat)>90||Math.abs(row.lon)>180)
    throw Error('Each position needs valid decimal latitude and longitude.');
   if(seen.has(time))throw Error('Duplicate position time in the input file.');
   seen.add(time);
   const output={time,availableAt,lat:row.lat,lon:row.lon};
   if(Number.isFinite(row.windKt)&&row.windKt>=0&&row.windKt<=300)output.windKt=row.windKt;
   if(Number.isFinite(row.pressureHpa)&&row.pressureHpa>=600&&row.pressureHpa<=1150)output.pressureHpa=row.pressureHpa;
   if(typeof row.classification==='string'&&/^[a-z][a-z -]{0,49}$/i.test(row.classification))output.classification=row.classification;
   return output;
  }).sort((a,b)=>a.time.localeCompare(b.time));
  return {...payload,observations};
 }
 static modelInput(payload){
  const observations=payload.observations.filter(row=>Date.parse(row.time)%this.stepMs===0);
  const latest=Date.parse(observations.at(-1)?.time);
  const ready=observations.length>=3&&[1,2].every(i=>latest-Date.parse(observations.at(-1-i).time)===i*this.stepMs);
  return {ready,payload:{...payload,observations}};
 }

 constructor(ui,token){
  this.ui=ui;
  this.token=token;
  $('observationsOpen').onclick=()=>{$('quickStart').close();$('observationsDialog').showModal()};
  $('quickObservations').onclick=$('observationsOpen').onclick;
  $('staticObservationsHint').hidden=!!token;
  $('runObservations').hidden=!token;
  $('localForecastModeControl').hidden=!token;
  $('observationExample').onclick=$('quickExample').onclick;
  $('observationFile').onchange=event=>this.loadFile(event.target);
  $('saveObservations').onclick=()=>this.save(this.input.payload.stormId+'-observations.json',
   JSON.stringify(this.input.payload,null,2),'application/json');
  $('runObservations').onclick=()=>this.run();
 }
 save(name,data,type){
  const url=URL.createObjectURL(new Blob([data],{type}));
  const link=document.createElement('a');
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 async task(message,action){
  if(this.busy)return;
  this.busy=true;
  $('observationsInputs').disabled=true;
  $('runObservations').disabled=true;
  $('observationsStatus').textContent=message;
  try{await action()}catch(error){$('observationsStatus').textContent=error.message}
  finally{
   this.busy=false;$('observationsInputs').disabled=false;
   $('runObservations').disabled=!this.input?.ready;
  }
 }
 loadFile(input){
  const file=input.files[0]; input.value='';
  if(!file||this.busy)return;
  this.clearPreview();
  return this.task('Reading the observation file…',async()=>{
   if(file.size>1_000_000)throw Error('Choose a file under 1 MB.');
   const text=await file.text();
   if(/\.xml$/i.test(file.name)){
    if(file.name.toLowerCase()==='tc_list.xml')
     throw Error('Open the storm’s TropicalCycloneURL in this list and import the downloaded track XML.');
    const id=file.name.match(/^hko_tctrack_([0-9]{4})(?:\s*\(\d+\))?\.xml$/i)?.[1];
    this.preview(ObservationIntake.hkoTrack(text,id));
   }else{
    this.preview(ObservationIntake.validate(JSON.parse(text)));
   }
  });
 }
 clearPreview(){
  this.input=null;
  $('observationsPreview').hidden=true;
  $('runObservations').disabled=true;
 }
 preview(payload){
  this.input=ObservationIntake.modelInput(payload);
  $('observationsPreview').hidden=false;
  const last=payload.observations.at(-1),onGrid=this.input.payload.observations;
  $('observationsSummary').textContent=payload.storm+' · '+payload.stormId+' · '+payload.observations.length+
   ' observed positions · latest '+last.time.replace('T',' ').replace('.000Z',' UTC')+
   (payload.source==='Hong Kong Observatory'&&payload.bulletinTime?' · HKO bulletin '+payload.bulletinTime.replace('T',' ').replace('.000Z',' UTC'):'')+
   (last.classification?' · '+last.classification:'')+(last.windKt!=null?' · '+last.windKt+' kt':'')+
   (last.pressureHpa!=null?' · '+last.pressureHpa+' hPa':'');
  $('saveObservations').disabled=onGrid.length===0;
  const table=$('observationRows');table.replaceChildren();
  for(const point of payload.observations.slice(-12).reverse()){
   const row=table.insertRow();
   for(const value of [point.time,point.lat,point.lon,Date.parse(point.time)%ObservationIntake.stepMs===0?'Yes':'No'])
    row.insertCell().textContent=value;
  }
  $('observationsStatus').textContent=this.input.ready?
   onGrid.length+' fixes on the UTC six-hour grid. Latest usable fix: '+onGrid.at(-1).time+'.':
   'Forecasting requires three consecutive fixes on the UTC six-hour grid, including the latest on-grid fix.';
  $('observationTiming').textContent=this.input.ready&&Date.parse(onGrid.at(-1).time)+ObservationIntake.stepMs<=Date.now()?
   'The first +6 h target has already passed. Check the valid times before interpreting this forecast.':'';
 }
 run(){
  if(!this.input?.ready||!this.token)return;
  return this.task('Running the two TabPFN stages on this computer…',async()=>{
   const response=await fetch('/forecast',{method:'POST',headers:{'Content-Type':'application/json','X-Typhoon-Token':this.token},
    body:JSON.stringify({...this.input.payload,forecastMode:$('localForecastMode').value})});
   const result=await response.json();
   if(!response.ok)throw Error(result.error||'Local forecast failed.');
   this.ui.loadForecastPackage(result);
   $('observationsStatus').textContent='Forecast ready. The track is open in the explorer.';
   $('observationsDialog').close();
  });
 }
}

// Derived views retain issued coordinates and never create interpolated forecasts.
class ForecastViews {
 static cycleCases(cases,storm) {
  const sameStorm=cases.filter(c=>c.storm===storm&&!c.replay);
  const refits=sameStorm.filter(c=>c.experiment===rollingExperiment);
  return (refits.length?refits:sameStorm.filter(c=>c.mode==='paper')).sort((a,b)=>a.issue.localeCompare(b.issue));
 }
 static rollingViews(cases) {
  const result=[...cases];
  const originals=cases.filter(c=>c.mode==='paper'&&!c.replay);
  for(const stormId of new Set(originals.map(c=>c.stormId))) for(const lead of [...new Set(originals.filter(c=>c.stormId===stormId).flatMap(c=>c.paths.flatMap(path=>path.points.map(p=>p.forecastLead))))].sort((a,b)=>a-b)) {
   const issues=originals.filter(c=>c.stormId===stormId).sort((a,b)=>a.issue.localeCompare(b.issue));
   if(result.some(c=>c.stormId===stormId&&c.experiment===issues[0].experiment&&c.replay&&c.rollingLead===lead))continue;
   const paths=issues[0].paths.map(path=>({...path,points:issues.flatMap(c=>c.paths.find(p=>p.id===path.id)?.points.filter(p=>p.forecastLead===lead)??[])}));
   if(paths.some(path=>!path.points.length))continue;
   const times=paths.flatMap(path=>path.points.map(p=>p.time)).sort(),origin=times[0];
   const replay={...issues[0],paths:paths.map(path=>({...path,points:path.points.map(p=>({...p,h:(Date.parse(p.time)-Date.parse(origin))/3600000}))})),
    issue:origin,validFrom:origin,validUntil:times.at(-1),replay:true,rollingLead:lead,forecastOrigin:null,showcase:false,paperFigure:false,pairedSummary:null};
   result.push(replay);
  }
  return result;
 }
 static paperCases(cases,storm){
  return cases.filter(c=>c.storm===storm&&c.mode==='paper'&&c.experiment==='paper_raw_coordinates'&&!c.replay);
 }
 static evaluationCases(cases,storm,strategy,issue){
  if(strategy==='refit')return this.cycleCases(cases,storm).filter(c=>c.experiment===rollingExperiment);
  const paper=this.paperCases(cases,storm);
  if(strategy!=='fixed')return paper;
  const fixed=paper.find(c=>c.issue===issue)||paper.find(c=>c.paperFigure)||paper.find(c=>c.showcase)||paper[0];
  return fixed?[fixed]:[];
 }
 static performance(cases,storm,strategy='archive',issue) {
  const originals=this.evaluationCases(cases,storm,strategy,issue);
  const pairs=new Map(),key=p=>[p.issuedAt,p.time,p.forecastLead].join('|');
  for(const c of originals){
   const a=c.paths.find(p=>p.id==='base'),b=c.paths.find(p=>p.id==='corrected');
   const byKey=new Map((b?.points??[]).filter(p=>p.truth).map(p=>[key(p),p]));
   for(const p of a?.points??[]){const q=byKey.get(key(p));
    if(!p.truth||!q||p.truth.some((v,i)=>v!==q.truth[i]))continue;
    const truth={lat:p.truth[0],lon:p.truth[1]};
    pairs.set(key(p),{lead:p.forecastLead,issue:p.issuedAt,time:p.time,base:GeoProjection.distance(p,truth),feedback:GeoProjection.distance(q,truth)});
   }
  }
  const rows=[...pairs.values()];
  const summarize=rr=>{
   const n=rr.length,base=n?rr.reduce((s,p)=>s+p.base,0)/n:null,feedback=n?rr.reduce((s,p)=>s+p.feedback,0)/n:null,times=rr.map(p=>p.time).sort();
   return {n,base,feedback,reduction:base>0?(1-feedback/base)*100:null,improved:rr.filter(p=>p.feedback<p.base).length,issues:new Set(rr.map(p=>p.issue)).size,validFrom:times[0],validUntil:times.at(-1)};
  };
  const summary={storm,...summarize(rows),leads:[...new Set(rows.map(p=>p.lead))].sort((a,b)=>a-b).map(lead=>({lead,...summarize(rows.filter(p=>p.lead===lead))}))};
  if(strategy!=='archive')summary.strategy=strategy;
  return summary;
 }
 static window(c,lead) {
  if(c.replay||lead==='all'||!Number.isFinite(+lead))return c;
  const paths=c.paths.map(path=>({...path,points:path.points.filter(p=>p.forecastLead<=+lead)}));
  const times=paths.flatMap(path=>path.points.map(p=>p.time)).sort();
  if(!times.length)return c;
  return {...c,paths,windowLead:+lead,archiveValidUntil:c.validUntil,validFrom:times[0],validUntil:times.at(-1),
   verifiedModelTimes:c.verifiedModelTimes?.filter(t=>t<=times.at(-1))};
 }
}
class GeoProjection{static v(lat,lon,r=1){let a=lat*Math.PI/180,b=lon*Math.PI/180;return new THREE.Vector3(Math.cos(a)*Math.cos(b),Math.sin(a),-Math.cos(a)*Math.sin(b)).multiplyScalar(r)}static distance(a,b){return Math.acos(THREE.MathUtils.clamp(this.v(a.lat,a.lon).dot(this.v(b.lat,b.lon)),-1,1))*R}static interpolate(a,b,t){let v=this.v(a.lat,a.lon).lerp(this.v(b.lat,b.lon),t).normalize();return {lat:Math.asin(v.y)*180/Math.PI,lon:Math.atan2(-v.z,v.x)*180/Math.PI}}static exp(lat,lon,e,n,r=1.004){let p=this.v(lat,lon),east=this.v(0,lon+90),north=new THREE.Vector3().crossVectors(p,east);let d=Math.hypot(e,n),v=p.multiplyScalar(Math.cos(d/R));if(d>0)v.addScaledVector(east,Math.sin(d/R)*e/d).addScaledVector(north,Math.sin(d/R)*n/d);return v.multiplyScalar(r)}static ellipse(p,q,rad){let a=Math.sqrt(q.sigma[0]),b=q.sigma[1]/a,c=Math.sqrt(Math.max(0,q.sigma[2]-b*b)),pts=[];for(let i=0;i<=128;i++){let t=i/128*Math.PI*2;pts.push(this.exp(p.lat,p.lon,rad*a*Math.cos(t)+(q.bias?.[0]||0),rad*(b*Math.cos(t)+c*Math.sin(t))+(q.bias?.[1]||0)))}return pts}}
function disposeGroup(g){g.traverse(o=>{o.geometry?.dispose();if(o.material){(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>{m.map?.dispose();m.dispose()})}});g.clear()}
class PerformanceManager{constructor(renderer){this.r=renderer;this.frames=0;this.total=0;this.fps=60;this.low=false;renderer.setPixelRatio(Math.min(devicePixelRatio,1.6))}update(dt){this.frames++;this.total+=dt;if(this.total>2){this.fps=this.frames/this.total;$('fps').textContent=`${Math.round(this.fps)} FPS · ${this.r.info.render.calls} draw calls`;if(this.fps<27&&!this.low){this.low=true;this.r.setPixelRatio(1)}this.frames=0;this.total=0}}}
class SceneManager{constructor(){this.scene=new THREE.Scene();this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});this.renderer.setClearColor('#050c18');this.renderer.setSize(innerWidth,innerHeight);this.renderer.outputColorSpace=THREE.SRGBColorSpace;document.body.prepend(this.renderer.domElement);this.camera=new THREE.PerspectiveCamera(38,innerWidth/innerHeight,.001,100);this.performance=new PerformanceManager(this.renderer);addEventListener('resize',()=>{this.camera.aspect=innerWidth/innerHeight;this.camera.updateProjectionMatrix();this.renderer.setSize(innerWidth,innerHeight)});this.clock=new THREE.Clock();this.stopped=false;document.addEventListener('visibilitychange',()=>{this.clock.getDelta()});}start(){let render=()=>{requestAnimationFrame(render);let dt=Math.min(this.clock.getDelta(),.05);if(document.hidden||app.ui?.performanceOpen)return;app.update(dt);this.renderer.render(this.scene,this.camera);this.performance.update(dt)};render()}destroy(){this.renderer.dispose()}}
class EarthRenderer{constructor(scene,coast){let canvas=document.createElement('canvas');canvas.width=8192;canvas.height=4096;let x=canvas.getContext('2d');x.fillStyle='#000';x.fillRect(0,0,8192,4096);x.fillStyle='#fff';for(let ring of coast.rings){x.beginPath();ring.forEach(([lon,lat],i)=>{let px=(lon+180)/360*8192,py=(90-lat)/180*4096;i?x.lineTo(px,py):x.moveTo(px,py)});x.closePath();x.fill()}this.tex=new THREE.CanvasTexture(canvas);this.mat=new THREE.ShaderMaterial({uniforms:{land:{value:this.tex},time:{value:0},sun:{value:new THREE.Vector3(-.5,.8,-.8).normalize()}},vertexShader:`varying vec3 N;varying vec3 P;void main(){N=normal;P=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,fragmentShader:`uniform sampler2D land;uniform float time;uniform vec3 sun;varying vec3 N;varying vec3 P;float hash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}float noise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}void main(){vec3 n=normalize(N);vec2 uv=vec2(atan(-n.z,n.x)/6.2831853+.5,asin(n.y)/3.14159265+.5);float m=texture2D(land,uv).r;float f=noise(n*48.)*.6+noise(n*120.)*.25+noise(n*280.)*.15;float light=max(dot(n,sun),0.);vec3 sea=mix(vec3(.012,.047,.085),vec3(.025,.12,.18),f);vec3 ground=mix(vec3(.09,.15,.145),vec3(.23,.29,.24),f);vec3 color=mix(sea,ground,m)*(.28+.85*light);vec3 view=normalize(cameraPosition-P);float spec=pow(max(dot(reflect(-sun,n+vec3(noise(n*160.+time*.025)*.002)),view),0.),70.);color+=vec3(.15,.25,.29)*spec*(1.-m);float coast=abs(m-texture2D(land,uv+vec2(.0007,0.)).r);color+=coast*vec3(.05,.12,.13);gl_FragColor=vec4(color,1.);}`});this.mesh=new THREE.Mesh(new THREE.SphereGeometry(1,128,96),this.mat);scene.add(this.mesh);let pts=[];for(let lat=-60;lat<=80;lat+=10)for(let lon=-180;lon<180;lon+=2)pts.push(GeoProjection.v(lat,lon,1.001),GeoProjection.v(lat,lon+2,1.001));for(let lon=-180;lon<180;lon+=10)for(let lat=-80;lat<80;lat+=2)pts.push(GeoProjection.v(lat,lon,1.001),GeoProjection.v(lat+2,lon,1.001));this.grid=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:'#87bac7',transparent:true,opacity:.075}));scene.add(this.grid)}update(t){this.mat.uniforms.time.value=t}destroy(){this.tex.dispose();this.mat.dispose()}}
class AtmosphereRenderer{constructor(scene){this.mesh=new THREE.Mesh(new THREE.SphereGeometry(1.022,96,64),new THREE.ShaderMaterial({side:THREE.BackSide,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,vertexShader:`varying vec3 n;varying vec3 v;void main(){vec4 p=modelViewMatrix*vec4(position,1.);n=normalize(normalMatrix*normal);v=normalize(-p.xyz);gl_Position=projectionMatrix*p;}`,fragmentShader:`varying vec3 n;varying vec3 v;void main(){float f=pow(max(0.,1.-abs(dot(n,v))),5.);gl_FragColor=vec4(.08,.43,.67,f*.52);}`}));scene.add(this.mesh)}destroy(){disposeGroup(this.mesh)}}
class WeatherEffects{constructor(scene){let a=[];let seed=17;const rand=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);for(let i=0;i<550;i++){let z=rand()*2-1,t=rand()*Math.PI*2,r=18;a.push(r*Math.sqrt(1-z*z)*Math.cos(t),r*z,r*Math.sqrt(1-z*z)*Math.sin(t))}let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(a,3));this.stars=new THREE.Points(g,new THREE.PointsMaterial({size:.018,color:'#abc1d9',transparent:true,opacity:.6,sizeAttenuation:true}));scene.add(this.stars)}update(){}destroy(){disposeGroup(this.stars)}}
class TyphoonSystem{constructor(scene){this.group=new THREE.Group();scene.add(this.group);const count=6500,positions=[],sizes=[],alpha=[];let seed=92;const rand=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);for(let i=0;i<count;i++){let arm=i%5,r=.014+Math.pow(rand(),.75)*.095,t=arm*Math.PI*2/5+Math.log(r/.014)*2.9+(rand()-.5)*.55;positions.push(Math.cos(t)*r,Math.sin(t)*r,.002+rand()*.004+(.11-r)*.035);sizes.push(.003+rand()*.006);alpha.push((1-r/.13)*(.3+rand()*.7))}let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('size',new THREE.Float32BufferAttribute(sizes,1));g.setAttribute('opacity',new THREE.Float32BufferAttribute(alpha,1));this.mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{time:{value:0},pixel:{value:innerHeight}},vertexShader:`attribute float size;attribute float opacity;uniform float time;uniform float pixel;varying float a;void main(){vec3 p=position;float t=time*.035*(1.+.012/max(length(p.xy),.01));mat2 rot=mat2(cos(t),-sin(t),sin(t),cos(t));p.xy=rot*p.xy;vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=clamp(size*pixel/-mv.z,2.,65.);a=opacity;}`,fragmentShader:`varying float a;void main(){vec2 p=gl_PointCoord*2.-1.;float d=dot(p,p);if(d>1.)discard;float f=exp(-d*4.)*.35*a;gl_FragColor=vec4(.82,.9,.94,f);}`});this.cloud=new THREE.Points(g,this.mat);this.group.add(this.cloud);this.cloud.material.opacity=.4;
let canopyG=new THREE.PlaneGeometry(.25,.25,80,80);let arr=canopyG.attributes.position;for(let i=0;i<arr.count;i++){let x=arr.getX(i),y=arr.getY(i),r=Math.hypot(x,y);arr.setZ(i,-r*r/2+.004+.006*Math.exp(-Math.pow((r-.018)/.009,2)))}canopyG.computeVertexNormals();
this.canopyMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,uniforms:{time:{value:0}},vertexShader:`varying vec2 v;void main(){v=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,fragmentShader:`varying vec2 v;uniform float time;float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}float fb(vec2 p){return .5*n(p)+.25*n(p*2.03)+.125*n(p*4.07)+.0625*n(p*8.1);}void main(){float r=length(v),a=atan(v.y,v.x)-time*.025;vec2 p=vec2(cos(a),sin(a))*r;float turb=fb(p*18.);float eye=smoothstep(.075,.13,r+.018*(turb-.5));float wall=exp(-pow((r-.15)/.055,2.));float spiral=.5+.5*sin(a*4.-log(max(r,.08))*10.+turb*6.+sin(a*3.+r*8.)*.5);float bands=pow(spiral,2.0)*(1.-smoothstep(.25,1.,r));float density=(wall*.9+bands*.75)*eye*(.5+.7*turb);float edge=1.-smoothstep(.75,1.,r);float light=.55+.45*fb(p*55.+vec2(1,2))+.13*wall*(.5+.5*cos(a-1.));gl_FragColor=vec4(vec3(.73,.84,.9)*light,density*edge*.78);}`});this.canopy=new THREE.Mesh(canopyG,this.canopyMat);this.group.add(this.canopy);this.marker=new THREE.Mesh(new THREE.RingGeometry(.0022,.0033,40),new THREE.MeshBasicMaterial({color:'#eafcff',side:THREE.DoubleSide,depthTest:false}));this.marker.position.z=.009;this.group.add(this.marker)}setPosition(p){this.group.position.copy(GeoProjection.v(p.lat,p.lon,1.003));this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),this.group.position.clone().normalize())}update(t){this.mat.uniforms.time.value=t;this.mat.uniforms.pixel.value=innerHeight;this.cloud.visible=$('clouds').checked;this.canopy.visible=$('clouds').checked;this.canopyMat.uniforms.time.value=t}destroy(){disposeGroup(this.group)}}
// Curves are display geometry only. Forecast knots and statistics remain unchanged.
class ForecastCurve extends THREE.Curve{
 constructor(points,smooth,radius){super();this.points=points;this.radius=radius;this.knots=points.map(p=>GeoProjection.v(p.lat,p.lon));this.spline=smooth&&points.length>2?new THREE.CatmullRomCurve3(this.knots,false,'centripetal'):null}
 getPoint(t,target=new THREE.Vector3()){const x=THREE.MathUtils.clamp(t,0,1)*(this.points.length-1),i=Math.min(Math.floor(x),this.points.length-2);if(this.spline)target.copy(this.spline.getPoint(t));else target.copy(this.knots[i]).lerp(this.knots[i+1],x-i);return target.normalize().multiplyScalar(this.radius)}
 getPointAt(t,target){return this.getPoint(t,target)}
}
class TrackRenderer{
 constructor(scene){this.group=new THREE.Group();this.currentGroup=new THREE.Group();this.guides=new THREE.Group();scene.add(this.group,this.currentGroup,this.guides);this.nodes=[];this.lines=[];this.currentKey=''}
 load(c,colors){disposeGroup(this.group);disposeGroup(this.currentGroup);disposeGroup(this.guides);this.nodes=[];this.lines=[];this.currentKey='';this.guideKey='';
 const size=c.windowLead?Math.max(.2,Math.min(1,c.windowLead/36)):1;
 const add=(points,id,color,context=false)=>{
  if(!points.length)return;const observed=id==='observed',extra=!['base','corrected','observed'].includes(id),radius=observed?1.012:1.009;
  const differences=points.slice(1).map((p,i)=>p.h-points[i].h).filter(x=>x>0),step=Math.min(...differences,Infinity),chunks=[];let chunk=[];
  for(let i=0;i<points.length;i++){
   const p=points[i],gap=i&&(observed||c.replay||c.mode==='paper'||c.experiment==='cv_sensitivity')&&p.h-points[i-1].h>step*1.5;
   if(gap){chunks.push(chunk);chunk=[]}chunk.push(p);
   if(context)continue;
   const node=new THREE.Mesh(new THREE.SphereGeometry(size*(observed?.00115:extra?.0012:.0016),10,8),new THREE.MeshBasicMaterial({color,transparent:true,opacity:extra?.65:1}));node.position.copy(GeoProjection.v(p.lat,p.lon,radius+.001));node.userData={p,id};node.renderOrder=observed?9:8;this.nodes.push(node);this.group.add(node);
  }chunks.push(chunk);
  if(c.replay&&!observed&&!$('connectRolling').checked)return;
  for(const ps of chunks){if(ps.length<2)continue;const smooth=$('smoothPaths').checked&&!c.replay&&!context,curve=new ForecastCurve(ps,smooth,radius),segments=(ps.length-1)*24,times=[];
   for(let j=0;j<=segments;j++){const x=j/24,i=Math.min(Math.floor(x),ps.length-2);times.push(ps[i].h+(ps[i+1].h-ps[i].h)*(x-i))}
   if(id==='base'){
    const geometry=new THREE.BufferGeometry().setFromPoints(curve.getPoints(segments));
    const line=new THREE.Line(geometry,new THREE.LineDashedMaterial({color,dashSize:.0034,gapSize:.0021,transparent:true,opacity:.95,depthWrite:false}));
    line.computeLineDistances();line.renderOrder=7;line.userData={id,times,context};this.lines.push(line);this.group.add(line);
    continue;
   }
   const geo=new THREE.TubeGeometry(curve,segments,size*(context?.00022:observed?.0008:extra?.0003:.00076),5,false),line=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color,transparent:true,opacity:context?.18:extra?.58:observed?1:.97,depthWrite:false}));line.renderOrder=context?3:observed?9:7;line.userData={id,times,context};this.lines.push(line);this.group.add(line);
   if(!observed){const ghost=new THREE.Mesh(geo.clone(),new THREE.MeshBasicMaterial({color,transparent:true,opacity:c.landCheck?.length?(extra?.43:.65):.14,depthWrite:false}));ghost.userData={id,ghost:true};ghost.renderOrder=5;this.lines.push(ghost);this.group.add(ghost)}
  }
 };
 const first=Date.parse(c.replay?c.validFrom:c.issue),last=Date.parse(c.validUntil),obs=c.observations.map(p=>({...p,h:(Date.parse(p.time)-Date.parse(c.issue))/3600000}));
 add(obs.filter(p=>Date.parse(p.time)>=first&&Date.parse(p.time)<=last),'observed',COL.observed);
 if($('fullContext').checked)add(obs,'observed',COL.observed,true);
 else if(c.storm==='CHAMPI'&&c.mode==='comparison'&&!c.replay)add(obs.filter(p=>p.h>=-48&&p.h<=0),'observed',COL.observed,true);
 for(const path of c.paths){add(path.points,path.id,colors[path.id]);
  if(!c.replay&&c.forecastOrigin&&path.points.length){const p=path.points[0],points=Array.from({length:25},(_,i)=>{const q=GeoProjection.interpolate(c.forecastOrigin,p,i/24);return GeoProjection.v(q.lat,q.lon,1.01)}),line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineDashedMaterial({color:colors[path.id],dashSize:.0018,gapSize:.0012,transparent:true,opacity:.6,depthWrite:false}));line.computeLineDistances();line.userData={id:path.id,origin:true};this.lines.push(line);this.group.add(line)}
 }
 if(!c.replay&&c.forecastOrigin){const v=GeoProjection.v(c.forecastOrigin.lat,c.forecastOrigin.lon,1.015),ring=new THREE.Mesh(new THREE.RingGeometry(.0025*size,.0033*size,40),new THREE.MeshBasicMaterial({color:'#e9f6ff',side:THREE.DoubleSide}));ring.position.copy(v);ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),v.clone().normalize());this.group.add(ring)}
 }
 update(h,visible){for(const line of this.lines){const {id,times,ghost,origin,context}=line.userData;line.visible=visible.has(id);if(!ghost&&!origin){const count=times.filter(t=>t<=h).length;line.geometry.setDrawRange(0,id==='observed'||context?Infinity:line.isLine?count:Math.max(0,count-1)*30)}}for(const node of this.nodes){node.visible=visible.has(node.userData.id);node.material.opacity=node.userData.id==='observed'||node.userData.p.h<=h?1:.28}}
 current(c,h,visible,links){const key=[c.stormId,c.experiment,c.issue,h,[...visible].join(),links].join('|');if(key===this.currentKey)return;this.currentKey=key;disposeGroup(this.currentGroup);
  const a=c.paths.find(p=>p.id==='base')?.points.find(p=>p.h===h),b=c.paths.find(p=>p.id==='corrected')?.points.find(p=>p.h===h),o=c.observations.find(o=>Date.parse(o.time)===Date.parse((b||a)?.time));
  for(const [id,p] of [['base',a],['corrected',b],['observed',o]]){if(!p||!visible.has(id))continue;const node=new THREE.Mesh(new THREE.SphereGeometry((c.windowLead?Math.max(.2,Math.min(1,c.windowLead/36)):1)*(id==='observed'?.0032:.0027),14,10),new THREE.MeshBasicMaterial({color:COL[id]}));node.position.copy(GeoProjection.v(p.lat,p.lon,1.016));node.renderOrder=12;this.currentGroup.add(node);
   if(links&&o&&id!=='observed'){const points=Array.from({length:25},(_,i)=>{const q=GeoProjection.interpolate(p,o,i/24);return GeoProjection.v(q.lat,q.lon,1.015)}),line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineDashedMaterial({color:COL[id],dashSize:.002,gapSize:.0013,transparent:true,opacity:.8,depthWrite:false}));line.computeLineDistances();line.renderOrder=11;this.currentGroup.add(line)}
  }
 }
 guide(c,h,visible,showCorrection){
  const key=[c.issue,c.windowLead??'all',h,visible.has('corrected'),visible.has('base'),showCorrection].join('|');
  if(key===this.guideKey)return;
  this.guideKey=key;disposeGroup(this.guides);
  const arrow=(from,to,color,limit)=>{
   const [r]=geographicOffset(from,to);
   if(r<1)return;
   const size=Math.min(limit,r*.40),bearing=geographicOffset(to,from)[1],tip=GeoProjection.v(to.lat,to.lon,1.017);
   const shaft=Array.from({length:13},(_,i)=>{
    const p=GeoProjection.interpolate(from,to,i/12);return GeoProjection.v(p.lat,p.lon,1.017);
   });
   const stem=new THREE.Line(new THREE.BufferGeometry().setFromPoints(shaft),
    new THREE.LineBasicMaterial({color,transparent:true,opacity:.92,depthWrite:false}));
   const fins=[forward(to,bearing-.55,size,1.017),tip,forward(to,bearing+.55,size,1.017)];
   const head=new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(fins),
    new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,depthWrite:false}));
   stem.renderOrder=head.renderOrder=13;this.guides.add(stem,head);
  };
  const a=issuedOrigin(c),b=issuedTrack(c,'corrected')[0];
  if(a&&b&&visible.has('corrected'))arrow(GeoProjection.interpolate(a,b,.34),GeoProjection.interpolate(a,b,.90),COL.corrected,27);
  const correction=showCorrection&&visible.has('base')&&visible.has('corrected')?correctionAt(c,h):null;
  if(correction)arrow(correction.base,correction.point,'#b9f3e7',42);
 }
 destroy(){disposeGroup(this.group);disposeGroup(this.currentGroup);disposeGroup(this.guides)}
}
const regionShapes=['apex','apex60','adaptive','narrow30','narrow','corridor'];
const isApex=shape=>shape==='apex'||shape==='apex60';
const halfDegrees=shape=>shape==='apex60'||shape==='narrow'?30:15;
const shapeLevels=shape=>probabilityModes.includes(shape)?probabilityLevels:!regionShapes.includes(shape)?[]:isApex(shape)?[.05,.10,.15,.20,.25,.30]:shape==='adaptive'?[.1,.2,.3,.4,.5,.6,.7,.8,.9]:[.3,.4,.5,.6,.7,.8,.9];
const percent=level=>Math.round(level*100)+'%';
function activeRegion(p,level,shape=$('regionShape').value){
 if(shape==='fan')return selectedDirectional(p)?.getCalibrated(level);
 if(probabilityModes.includes(shape))return selectedProfile(p)?.regions[Math.round(level*100)];
 const regions=shape==='archive'?p?.regions:regionShapes.includes(shape)?p?.[shape]:null;
 return regions?.find(q=>Math.abs(q.level-level)<.001);
}
const probabilityModes=['field','contours','fan'];
const probabilityLevels=[.1,.2,.3,.4,.5,.6,.7,.8,.9,.95];
const modelNames={base:'TabPFN Base',corrected:'TabPFN · R-ICL'};
const rollingExperiment='local_f0_rolling_r_icl_v1';
const displayBranch=name=>name.replace(/residual feedback|direct.feedback/gi,'R-ICL');
function geographicOffset(from,to){
 const rad=Math.PI/180,a=from.lat*rad,b=to.lat*rad,d=(to.lon-from.lon)*rad;
 const y=Math.sin(d)*Math.cos(b),x=Math.cos(a)*Math.sin(b)-Math.sin(a)*Math.cos(b)*Math.cos(d);
 const dot=Math.sin(a)*Math.sin(b)+Math.cos(a)*Math.cos(b)*Math.cos(d);
 return [R*Math.atan2(Math.hypot(x,y),dot),Math.atan2(y,x)];
}
function localBearing(points,index){
 const from=points[index],directions=[];
 if(index>0){const [r,az]=geographicOffset(from,points[index-1]);if(r>1e-5)directions.push(az+Math.PI)}
 if(index+1<points.length){const [r,az]=geographicOffset(from,points[index+1]);if(r>1e-5)directions.push(az)}
 if(!directions.length)return null;
 const x=directions.reduce((sum,a)=>sum+Math.cos(a),0),y=directions.reduce((sum,a)=>sum+Math.sin(a),0);
 return Math.hypot(x,y)>1e-7?Math.atan2(y,x):directions.at(-1);
}
function fieldCoordinates(point,bearing,truth){
 const [r,az]=geographicOffset(point,truth);
 return [r*Math.cos(az-bearing),r*Math.sin(az-bearing),r];
}
function fieldDensity(field,along,cross){
 const [[a,b],[c,d]]=field.inverse;
 let density=0;
 for(let i=0;i<field.centers.length;i++){
  const [cx,cy]=field.centers[i],x=along-cx,y=cross-cy;
  density+=field.weights[i]*Math.exp(-.5*((a*x+b*y)**2+(c*x+d*y)**2));
 }
 return field.normalizer*density;
}
// Motion-conditioned annular sectors. The disk is part of the score and every rendered boundary.
const FAN_LIMIT=Math.PI/2;
const fanModels=new WeakMap();
const fanCalibration=new WeakMap();
const wrapAngle=x=>Math.atan2(Math.sin(x),Math.cos(x));
const fromVector=v=>({lat:Math.asin(Math.max(-1,Math.min(1,v.y)))*180/Math.PI,lon:Math.atan2(-v.z,v.x)*180/Math.PI});
function tangentPosition(point,bearing,x,y,radius=1){
 const sin=Math.sin(bearing),cos=Math.cos(bearing);
 return GeoProjection.exp(point.lat,point.lon,x*sin+y*cos,x*cos-y*sin,radius);
}
function forward(point,bearing,distance,radius=1){
 return GeoProjection.exp(point.lat,point.lon,distance*Math.sin(bearing),distance*Math.cos(bearing),radius);
}
function forecastMotion(path,origin,index){
 const points=path.points.slice(0,index+1);
 if(origin)points.unshift({...origin,forecastLead:0});
 if(points.length<2)return null;
 const point=points.at(-1),previous=points.at(-2),earlier=points.at(-3);
 const [distance,azimuth]=geographicOffset(previous,point);
 const hours=point.forecastLead-previous.forecastLead;
 if(!(hours>0))return null;
 const earlierDirection=earlier?geographicOffset(earlier,previous)[1]:azimuth;
 return {motion:[distance/hours,azimuth,wrapAngle(azimuth-earlierDirection)],anchors:points.slice(0,-1)};
}
function chooseFanAnchor(point,anchors,radius){
 const desired=point.forecastLead-Math.max(12,Math.min(36,.45*point.forecastLead));
 const candidates=anchors.map(anchor=>({anchor,distance:geographicOffset(anchor,point)[0]}))
  .filter(({anchor,distance})=>anchor.forecastLead<point.forecastLead&&distance>1);
 const sufficient=candidates.filter(q=>q.distance>=Math.min(100,.35*radius));
 if(!sufficient.length)return candidates.reduce((best,q)=>!best||q.distance>best.distance?q:best,null)?.anchor;
 return sufficient.reduce((best,q)=>Math.abs(q.anchor.forecastLead-desired)<Math.abs(best.anchor.forecastLead-desired)?q:best).anchor;
}
function quantileSorted(values,p){
 const at=(values.length-1)*p,lo=Math.floor(at),hi=Math.ceil(at);
 return values[lo]+(values[hi]-values[lo])*(at-lo);
}
function motionDistance([speed,direction,turn],[otherSpeed,otherDirection,otherTurn]){
 const dv=Math.log((1+otherSpeed)/(1+speed))/.7;
 return dv*dv+(wrapAngle(otherDirection-direction)/.95)**2+(wrapAngle(otherTurn-turn)/.75)**2;
}
function weightedFanKDE(field,history,motion,tuning={}){
 const {bandwidth=1,motionMix=.75,motionWidth=1}=tuning;
 const relative=history.map(([, ,s,h,t])=>Math.exp(-.5*motionDistance(motion,[s,h,t])/motionWidth**2));
 const total=relative.reduce((a,b)=>a+b,0);
 const weights=relative.map(x=>total>0?motionMix*x/total+(1-motionMix)/history.length:1/history.length);
 const effectiveN=1/weights.reduce((sum,w)=>sum+w*w,0);
 const cdf=[];let sum=0;
 for(const w of weights){sum+=w;cdf.push(sum)}
 // Same deterministic sampler and seed for historical calibration queries and live queries.
 let state=3498085;
 const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state+.5)/4294967296};
 const inverse=field.inverse.map(row=>row.map(value=>value/bandwidth));
 const [[a],[c,d]]=inverse;
 const samples=[],counts=new Uint16Array(history.length);
 for(let i=0;i<2000;i++){
  const u=random();let lo=0,hi=cdf.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(u<cdf[mid])hi=mid;else lo=mid+1}
  counts[lo]++;
  const [x,y]=history[lo],r=Math.sqrt(-2*Math.log(random())),phi=2*Math.PI*random();
  const gx=r*Math.cos(phi)/a,gy=(r*Math.sin(phi)-c*gx)/d;
  samples.push([x+gx,y+gy]);
 }
 const centers=[],bootstrapWeights=[];
 counts.forEach((count,i)=>{if(count){centers.push(history[i].slice(0,2));bootstrapWeights.push(count/2000)}});
 return {samples,centers,weights:bootstrapWeights,inverse,normalizer:field.normalizer/bandwidth**2,effectiveN};
}
function fitDirectionalFan(point,bearing,motion,anchors,radius,field,fit,tuning){
 const anchor=chooseFanAnchor(point,anchors,radius);
 if(!anchor)return null;
 const [distance,track]=geographicOffset(anchor,point);
 const innerFloor=Math.max(2,Math.min(120,.18*distance));
 const kde=weightedFanKDE(field,fit,motion,tuning);
 const polarSamples=[];
 for(const [x,y] of kde.samples){
  if(Math.hypot(x,y)>radius)continue;
  const [r,az]=geographicOffset(anchor,fromVector(tangentPosition(point,bearing,x,y)));
  const theta=wrapAngle(az-track);
  if(r>=innerFloor&&Math.abs(theta)<=FAN_LIMIT)polarSamples.push([r,theta]);
 }
 if(polarSamples.length<8)return null;
 const angles=polarSamples.map(z=>z[1]).sort((a,b)=>a-b),ranges=polarSamples.map(z=>z[0]).sort((a,b)=>a-b);
 const axis=quantileSorted(angles,.5),center=quantileSorted(ranges,.5);
 const spread=(xs,mid,side,floor)=>Math.max(floor,Math.abs(quantileSorted(xs,side)-mid));
 const parameters={point,bearing,anchor,track,distance,radius,innerFloor,axis,center,kde,
  left:spread(angles,axis,.16,.015),right:spread(angles,axis,.84,.015),
  inward:spread(ranges,center,.16,3),outward:spread(ranges,center,.84,3)};
 const scores=polarSamples.map(([r,theta])=>fanRank(parameters,r,theta)).sort((a,b)=>a-b);
 return {...parameters,scores};
}
function fanRank(fan,r,angle){
 const dr=r-fan.center,da=angle-fan.axis;
 return Math.max(dr<0?-dr/fan.inward:dr/fan.outward,da<0?-da/fan.left:da/fan.right);
}
function directionalScore(fan,target){
 if(!fan||geographicOffset(fan.point,target)[0]>fan.radius+1e-8)return Infinity;
 const [r,az]=geographicOffset(fan.anchor,target),angle=wrapAngle(az-fan.track);
 return r>=fan.innerFloor-1e-8&&Math.abs(angle)<=FAN_LIMIT+1e-12?fanRank(fan,r,angle):Infinity;
}
function polarBounds(fan,q){
 const capAngle=fan.distance>fan.radius?Math.asin(Math.sin(fan.radius/R)/Math.sin(fan.distance/R)):FAN_LIMIT;
 return {near:Math.max(fan.innerFloor,fan.center-q*fan.inward),far:fan.center+q*fan.outward,
  left:Math.max(-capAngle,fan.axis-q*fan.left),right:Math.min(capAngle,fan.axis+q*fan.right)};
}
function boundedRay(fan,polar,theta){
 // Solve cos(target distance/R) = A cos(r/R) + B sin(r/R) for the cap intersection.
 const a=Math.cos(fan.distance/R),b=Math.sin(fan.distance/R)*Math.cos(theta),d=Math.hypot(a,b);
 const limit=Math.cos(fan.radius/R)/d;
 if(limit>1)return null;
 const center=Math.atan2(b,a),angle=Math.acos(Math.max(-1,limit));
 const low=Math.max(polar.near,(center-angle)*R),high=Math.min(polar.far,(center+angle)*R);
 return high>low?[low,high]:null;
}
function directionalRegion(fan,rank,level,kind,truth,polar=polarBounds(fan,rank)){
 const slices=[],steps=kind==='grid'?48:128,da=(polar.right-polar.left)/steps;
 let area=0,mass=0;
 for(let i=0;i<=steps;i++){
  const theta=polar.left+da*i;
  slices.push({theta,radii:boundedRay(fan,polar,theta)});
  if(i===steps)continue;
  const middle=theta+da/2,radii=boundedRay(fan,polar,middle);
  if(!radii)continue;
  const [lo,hi]=radii,dr=(hi-lo)/16;
  area+=2*R*R*Math.sin((hi+lo)/(2*R))*Math.sin((hi-lo)/(2*R))*da;
  for(let j=0;j<16;j++){
   const r=lo+dr*(j+.5);
   const target=fromVector(forward(fan.anchor,fan.track+middle,r));
   const [x,y,targetRadius]=fieldCoordinates(fan.point,fan.bearing,target);
   const t=targetRadius/R,areaRatio=t>1e-10?t/Math.sin(t):1;
   mass+=fieldDensity(fan.kde,x,y)*R*Math.sin(r/R)*areaRatio*dr*da;
  }
 }
 const visible=slices.filter(slice=>slice.radii);
 const angularRange=visible.length?[visible[0].theta,visible.at(-1).theta]:null;
 return {rank,level,kind,method:'Bounded directional fan',angularRange,slices,area,mass:Math.min(1,mass),
  covered:truth?directionalScore(fan,truth)<=rank+1e-10:null};
}
function maximumFanRank(fan){
 const far=fan.distance+fan.radius;
 return Math.max(...[fan.innerFloor,far].flatMap(r=>[-FAN_LIMIT,FAN_LIMIT].map(angle=>fanRank(fan,r,angle))));
}
function integratedRankLookup(fan,maxRank){
 const polar=polarBounds(fan,maxRank),cells=[],da=(polar.right-polar.left)/128;
 for(let i=0;i<128;i++){
  const angle=polar.left+(i+.5)*da,radii=boundedRay(fan,polar,angle);
  if(!radii)continue;
  const [near,far]=radii,dr=(far-near)/16;
  for(let j=0;j<16;j++){
   const r=near+(j+.5)*dr;
   const target=fromVector(forward(fan.anchor,fan.track+angle,r));
   const [x,y,distance]=fieldCoordinates(fan.point,fan.bearing,target);
   const t=distance/R,jacobian=t>1e-10?t/Math.sin(t):1;
   const mass=fieldDensity(fan.kde,x,y)*R*Math.sin(r/R)*jacobian*dr*da;
   cells.push([fanRank(fan,r,angle),mass]);
  }
 }
 cells.sort((a,b)=>a[0]-b[0]);
 let total=0;
 for(const cell of cells){total+=cell[1];cell[1]=total}
 return target=>{
  const i=cells.findIndex(cell=>cell[1]>=target);
  if(i<0)return maxRank;
  const [rank,mass]=cells[i],[previousRank,previousMass]=cells[i-1]??[0,0];
  return previousRank+(rank-previousRank)*(target-previousMass)/(mass-previousMass);
 };
}
const formatProbabilityMass=mass=>(mass*100).toFixed(1)+'%';
const formatFanArea=area=>Math.round(area).toLocaleString('en-US')+' km²';
function fanProbabilityBands(regions){
 let previous=null,mass=0,area=0;
 const bands=regions.map((region,index)=>{
  const cumulativeMass=Math.max(mass,region.mass),cumulativeArea=Math.max(area,region.area);
  const name=index===0?'Core':index===regions.length-1?'Outer band':'Middle band';
  const band={name,region,previous,mass:cumulativeMass-mass,area:cumulativeArea-area,cumulativeMass};
  previous=region;
  mass=cumulativeMass;
  area=cumulativeArea;
  return band;
 });
 return [...bands,{name:'Outside fan',region:null,mass:1-mass,area:4*Math.PI*R*R-area}];
}
function fanBandAt(fan,bands,point){
 const rank=directionalScore(fan,point);
 return bands.findIndex(band=>!band.region||rank<=band.region.rank+1e-10);
}
function fanLabelPoints(fan,band){
 const inner=band.previous&&polarBounds(fan,band.previous.rank),points=[];
 const bounds=band.region.angularRange;
 if(!bounds)return points;
 for(const {theta,radii} of band.region.slices.slice(1,-1)){
  if(!radii)continue;
  const [near,far]=radii;
  const excluded=inner&&theta>=inner.left&&theta<=inner.right&&boundedRay(fan,inner,theta);
  const intervals=excluded?[[near,excluded[0]],[excluded[1],far]]:[radii];
  for(const [lo,hi] of intervals)if(hi>lo){
   const r=(lo+hi)/2;
   const angularMargin=r*Math.min(theta-bounds[0],bounds[1]-theta);
   const clearance=Math.min((hi-lo)/2,angularMargin);
   points.push({point:forward(fan.anchor,fan.track+theta,r,1.007),clearance});
  }
 }
 return points.sort((a,b)=>b.clearance-a.clearance).map(q=>q.point);
}
const fanGrids=new WeakMap();
function fanPolarGrid(fan,region){
 if(fanGrids.has(region))return fanGrids.get(region);
 const bounds=polarBounds(fan,region.rank),cells=[];
 const dr=(bounds.far-bounds.near)/3,da=(bounds.right-bounds.left)/3;
 const ranges=['Near','Mid-range','Far'],angles=['Left','Center','Right'];
 for(const [row,range] of ranges.entries())for(const [column,angle] of angles.entries()){
  const polar={near:bounds.near+row*dr,far:bounds.near+(row+1)*dr,
   left:bounds.left+column*da,right:bounds.left+(column+1)*da};
  const cell=directionalRegion(fan,region.rank,region.level,'grid',null,polar);
  cells.push({name:range+' · '+angle,region:cell,mass:cell.mass,area:cell.area});
 }
 const grid={bounds,cells};
 fanGrids.set(region,grid);
 return grid;
}
function fanGridCellAt(fan,grid,point){
 const [r,az]=geographicOffset(fan.anchor,point),angle=wrapAngle(az-fan.track);
 const {near,far,left,right}=grid.bounds;
 const bin=(value,min,max)=>Math.max(0,Math.min(2,Math.floor(3*(value-min)/(max-min))));
 return 3*bin(r,near,far)+bin(angle,left,right);
}
function fanTexture(fan){
 const side=65,extent=fan.radius,values=new Float64Array(side*side);
 let peak=0;
 for(let j=0;j<side;j++)for(let i=0;i<side;i++){
  const a=extent*(i/(side-1)*2-1),b=extent*(j/(side-1)*2-1);
  const v=fieldDensity(fan.kde,a,b);
  values[j*side+i]=v;peak=Math.max(peak,v);
 }
 const bytes=new Uint8Array(values.length*4);
 values.forEach((v,i)=>{const n=Math.round(v/peak*65535);bytes[i*4]=n>>8;bytes[i*4+1]=n&255;bytes[i*4+3]=255});
 return {side,extent,peak,bytes,...fan.kde};
}
function fanCalScores(field,motionData,radius,lead,cutoff,tuning){
 const cached=fanCalibration.get(motionData)??new Map();
 fanCalibration.set(motionData,cached);
 const byRow=cached.get(radius)??new Map();
 cached.set(radius,byRow);
 const target={lat:0,lon:0,forecastLead:lead};
 return motionData.cal.filter(row=>row[0]<cutoff).map(row=>{
  if(byRow.has(row))return byRow.get(row);
  const [time,x,y,speed,direction,turn,history]=row;
  const outside=Math.hypot(x,y)>radius+1e-8;
  let score=Infinity;
  if(!outside){
   const anchors=history.map(([h,a,b])=>({...fromVector(tangentPosition(target,0,a,b)),forecastLead:h}));
   const fan=fitDirectionalFan(target,0,[speed,direction,turn],anchors,radius,field,motionData.fit,tuning);
   score=directionalScore(fan,fromVector(tangentPosition(target,0,x,y)));
  }
  const result={time,score,outside};
  byRow.set(row,result);
  return result;
 });
}
function getDirectionalProfile(point,name){
 const info=point?.probability,profile=info?.profiles[name];
 if(!profile||!info.motion||!info.geometry)return null;
 const store=fanModels.get(info)??new Map();
 fanModels.set(info,store);
 if(store.has(name))return store.get(name);
 const {field,bearing,motion}=info;
 const fan=fitPointFan(point,name);
 if(!fan){store.set(name,null);return null}
 const truth=point.truth?{lat:point.truth[0],lon:point.truth[1]}:null;
 const cutoff=Number.isFinite(info.calibrationCutoff)?info.calibrationCutoff:Date.parse(point.issuedAt),lead=point.forecastLead;
 const calibration=info.rollingHistory?
  info.rollingHistory.filter(row=>row.time<cutoff).map(({time,point:earlier,truth})=>{
   const previous=fitPointFan(earlier,name);
   return {time,score:directionalScore(previous,truth),outside:!previous||geographicOffset(earlier,truth)[0]>previous.radius};
  }):fanCalScores(field,motion,fan.radius,lead,cutoff,info.tuning);
 const finite=calibration.map(row=>row.score).filter(Number.isFinite).sort((a,b)=>a-b);
 const n=calibration.length,cohort=n>=32?{n,finite:finite.length,diskN:calibration.filter(row=>!row.outside).length,
  support:finite.length/(n+1),last:new Date(Math.max(...calibration.map(row=>row.time))).toISOString()}:null;
 const allRegions=new Map();
 const getRegion=(kind,level,q)=>{
  const cacheKey=[kind,level,q].join('|');
  if(!allRegions.has(cacheKey))allRegions.set(cacheKey,directionalRegion(fan,q,level,kind,truth));
  return allRegions.get(cacheKey);
 };
 const getCalibrated=level=>{
  const k=Math.ceil(level*(n+1));
  return cohort&&k>=1&&k<=finite.length?getRegion('conformal',level,finite[k-1]):null;
 };
 const maxRank=maximumFanRank(fan);
 const maximumRegion=()=>getRegion('model',null,maxRank);
 let layers=null;
 const modelRegions=()=>{
  if(layers)return layers;
  const maximum=maximumRegion(),supported=[.50,.70,.90].filter(target=>target<maximum.mass-.001);
  const includeMax=supported.length<3;
  const targets=[...supported];
  const first=supported[0]??maximum.mass,missing=3-supported.length-Number(includeMax);
  for(let i=1;i<=missing;i++)targets.push(first*i/(missing+1));
  const rankAt=integratedRankLookup(fan,maxRank);
  layers=targets.sort((a,b)=>a-b).map(target=>{
   let rank=rankAt(target),region=getRegion('model',target,rank);
   // Refine against the displayed region integral if the rank-grid estimate misses.
   if(Math.abs(region.mass-target)>.0015){
    let lo=0,hi=maxRank;
    for(let i=0;i<9;i++){
     if(region.mass<target)lo=rank;
     else hi=rank;
     rank=(lo+hi)/2;
     region=getRegion('model',target,rank);
     if(Math.abs(region.mass-target)<.001)break;
    }
   }
   return region;
  });
  if(includeMax)layers.push(maximum);
  return layers;
 };
 const result={...profile,radius:fan.radius,fan,cohort,getCalibrated,modelRegions,maximumRegion,truth,texture:null,
  calibrationN:n};
 store.set(name,result);
 return result;
}
const pointFans=new WeakMap();
function fitPointFan(point,name){
 const info=point.probability,profiles=pointFans.get(info)??new Map();
 if(profiles.has(name))return profiles.get(name);
 const {field,bearing,motion,geometry}=info;
 const radius=info.radii?.[name]??info.profiles[name].radius;
 const fan=fitDirectionalFan(point,bearing,geometry.motion,geometry.anchors,radius,field,motion.fit,info.tuning);
 profiles.set(name,fan);
 pointFans.set(info,profiles);
 return fan;
}

// Each lead is calibrated separately. The sweep is a cartographic union of
// those local sets, with interpolated shapes between the issued forecast nodes.
const coneModes={ellipse:'Elliptical Cone',corridorCone:'Conformal Track Corridor',circle:'Circular Cone',adaptiveCone:'Adaptive Cone'};
const coneLevels=[.5,.67,.8,.9,.95];
const isCone=mode=>Object.hasOwn(coneModes,mode);
const coneShapes=new WeakMap(),coneCache=new WeakMap();
const coneMeshCache=new Map();
const TAU=2*Math.PI;
const coneDirectionCount=48;
const coneScaleModels=new WeakMap(),coneHistoricalScores=new WeakMap();

function recentConeError(history,cutoff,lead){
 const byFix=new Map();
 for(const {time,valid,lead:h,error} of history){
  if(valid<cutoff-48*3600000||time>=cutoff||h>lead)continue;
  if(!byFix.has(valid)||byFix.get(valid).lead<h)byFix.set(valid,{lead:h,error});
 }
 const values=[...byFix.keys()].sort((a,b)=>a-b).slice(-6)
  .map(time=>{const {lead,error}=byFix.get(time);return error/Math.sqrt(lead/6)}).sort((a,b)=>a-b);
 return values.length>=3?quantileSorted(values,.5):null;
}

function conditionalConeAxes(info,motion,recent){
 const context=info.coneContext;
 if(!context)return [coneLocalShape(info,'legacyEllipse').along,coneLocalShape(info,'legacyEllipse').cross];
 let model=coneScaleModels.get(context);
 if(!model){
  const [mix,width,recency,power]=context.weights;
  const fit=info.motion.fit,known=context.fit.map(row=>row[1]).filter(x=>x!=null).sort((a,b)=>a-b);
  const center=known.length?quantileSorted(known,.5):null;
  const factor=value=>value==null||center==null?1:
   ((30+Math.max(known[0],Math.min(value,known.at(-1))))/(30+center))**power;
  const sorted=[0,1].map(axis=>fit.map((r,i)=>[Math.abs(r[axis])/factor(context.fit[i][1]),i]).sort((a,b)=>a[0]-b[0]));
  model={mix,width,recency,factor,sorted};
  coneScaleModels.set(context,model);
 }
 const {mix,width,recency,factor,sorted}=model,fit=info.motion.fit;
 if(!motion||(!mix&&!recency&&context.weights[3]===0)){
  const shape=coneLocalShape(info,'legacyEllipse');
  return [shape.along,shape.cross];
 }
 const log=fit.map(([, ,speed,heading,turn],i)=>{
  const available=context.fit[i][1];
  const delta=recent==null||available==null?0:Math.log((30+available)/(30+recent))/.55;
  return -.5*(motionDistance(motion,[speed,heading,turn])+recency*delta*delta)/width**2;
 });
 const max=Math.max(...log),weights=log.map(x=>Math.exp(x-max)),total=weights.reduce((a,b)=>a+b,0);
 const effective=total**2/weights.reduce((sum,w)=>sum+w*w,0),local=mix/(1+8/effective);
 return sorted.map(values=>{
  let cumulative=0,lastValue=values[0][0],lastMid=0;
  for(const [value,index] of values){
   const mass=local*weights[index]/total+(1-local)/values.length,mid=cumulative+mass/2;
   if(mid>=.5)return Math.max(5,factor(recent)*(lastValue+(value-lastValue)*(.5-lastMid)/(mid-lastMid)));
   cumulative+=mass;lastMid=mid;lastValue=value;
  }
  return Math.max(5,factor(recent)*lastValue);
 });
}

function ellipseConeShape(along,cross){
 return {along,cross,radial:angle=>1/Math.hypot(Math.cos(angle)/along,Math.sin(angle)/cross),
  max:Math.max(along,cross),crossWidth:2*cross};
}

function coneLocalShape(info,mode){
 if(mode==='circle')return {radial:()=>1,max:1,crossWidth:2};
 if(mode==='ellipse'||mode==='corridorCone')return ellipseConeShape(...conditionalConeAxes(info,info.geometry?.motion,info.coneRecent));
 const cache=coneShapes.get(info.field)??new Map();
 coneShapes.set(info.field,cache);
 if(cache.has(mode))return cache.get(mode);
 const fit=info.motion.fit;
 const typical=axis=>Math.max(5,quantileSorted(fit.map(row=>Math.abs(row[axis])).sort((a,b)=>a-b),.5));
 const along=typical(0),cross=typical(1);
 const ellipse=ellipseConeShape(along,cross);
 if(mode==='legacyEllipse'){cache.set(mode,ellipse);return ellipse}
 const field=info.field;
 // A radial envelope of a fitted KDE superlevel set retains directional
 // asymmetry and includes the issued forecast center by construction.
 const sample=field.samples.filter((_,i)=>i%10===0);
 const densities=sample.map(([x,y])=>fieldDensity(field,x,y)).sort((a,b)=>a-b);
 const threshold=quantileSorted(densities,.4);
 const radii=sample.map(([a,b])=>Math.hypot(a,b)).sort((a,b)=>a-b);
 const reach=Math.max(ellipse.max,quantileSorted(radii,.99)*1.2);
 const rays=Array.from({length:coneDirectionCount},(_,i)=>{
  const angle=TAU*i/coneDirectionCount;
  const x=Math.cos(angle),y=Math.sin(angle),floor=ellipse.radial(angle)*.24;
  const inside=radius=>fieldDensity(field,radius*x,radius*y)>=threshold;
  const step=reach/32;
  for(let j=32;j>=0;j--){
   const r=j*step;
   if(!inside(r))continue;
   let lo=r,hi=r+step;
   for(let k=0;k<8;k++){const mid=(lo+hi)/2;if(inside(mid))lo=mid;else hi=mid}
   return Math.max(floor,lo);
  }
  return floor;
 });
 const radial=angle=>{
  const index=((angle%TAU+TAU)%TAU)/TAU*coneDirectionCount;
  const i=Math.floor(index)%coneDirectionCount,f=index-Math.floor(index);
  return rays[i]*(1-f)+rays[(i+1)%coneDirectionCount]*f;
 };
 const shape={radial,max:Math.max(...rays),crossWidth:radial(Math.PI/2)+radial(-Math.PI/2)};
 cache.set(mode,shape);
 return shape;
}

function coneLocalRegion(point,mode,level,preset){
 const info=point?.probability;
 if(!info?.motion?.fit.length)return {reason:'no compatible residuals',n:0};
 const shape=coneLocalShape(info,mode);
 const radius=preset?info.profiles[preset]?.radius:null;
 const cutoff=info.calibrationCutoff??Date.parse(point.issuedAt);
 const corridor=mode==='corridorCone',conditional=mode==='ellipse'||corridor;
 const score=(a,b,s)=>corridor?Math.abs(b)/s.cross:Math.hypot(a,b)/s.radial(Math.atan2(b,a));
 const extent=s=>corridor?s.cross:s.max;
 const errors=info.rollingHistory?
  info.rollingHistory.filter(row=>row.time<cutoff).map(({point,truth})=>{
   const [a,b]=fieldCoordinates(point,point.probability.bearing,truth);
   const own=conditional?coneLocalShape(point.probability,mode):shape;
   return [score(a,b,own),extent(own)];
  }):historicalConeScores(info,mode,shape,score,extent).filter(row=>row.time<cutoff).map(row=>row.score);
 // Bounded mode admits only complete local shapes within the chosen radius.
 // Scores beyond that admissible family are treated as +Infinity.
 const finite=errors.filter(([s,scale])=>radius==null||s*scale<=radius).map(([s])=>s).sort((a,b)=>a-b);
 const n=errors.length,k=Math.ceil((n+1)*level),q=finite[k-1];
 if(q==null||radius!=null&&q*extent(shape)>radius)return {n,finite:finite.length,radius,
  reason:k>n?'too few earlier errors':'radius limit'};
 const radial=angle=>Math.max(.02,q*shape.radial(angle));
 const d=TAU/128;
 let area=0;
 for(let i=0;i<128;i++)area+=2*R*R*Math.sin(radial((i+.5)*d)/(2*R))**2*d;
 const error=point.truth?fieldCoordinates(point,info.bearing,{lat:point.truth[0],lon:point.truth[1]}):null;
 return {point,radial,area:corridor?null:area,n,finite:finite.length,q,bearing:info.bearing,max:Math.max(.02,q*extent(shape)),
  at:corridor?null:radial(0),ct:Math.max(.02,shape.crossWidth*q/2),corridor,
  width:Math.max(.04,shape.crossWidth*q),covered:error?score(error[0],error[1],shape)<=q+1e-10:null};
}

function historicalConeScores(info,mode,shape,score,extent){
 const cache=coneHistoricalScores.get(info.motion)??new Map();
 coneHistoricalScores.set(info.motion,cache);
 if(!cache.has(mode))cache.set(mode,info.motion.cal.map(([time,a,b,speed,heading,turn],i)=>{
  const context=info.coneContext?.cal[i];
  const own=mode==='ellipse'||mode==='corridorCone'?
   ellipseConeShape(...conditionalConeAxes(info,[speed,heading,turn],context?.[0]===time?context[1]:null)):shape;
  return {time,score:[score(a,b,own),extent(own)]};
 }));
 return cache.get(mode);
}

function forecastCone(c,path,mode,level,preset){
 const options=[path.id,mode,level,preset].join('|'),cache=coneCache.get(c)??new Map();
 coneCache.set(c,cache);
 if(cache.has(options))return cache.get(options);
 const issue=Date.parse(c.issue),points=path.points.filter(p=>p.forecastLead>0),ordered=points.length&&points.every((p,i)=>
  Date.parse(p.issuedAt)===issue&&p.forecastLead===(i+1)*6&&Date.parse(p.time)===issue+p.forecastLead*3600000);
 const result={points,regions:[],geometry:null};
 if(c.replay||!ordered)result.reason='A single issue with consecutive 6 h forecasts is required.';
 else{
  result.regions=points.map(p=>coneLocalRegion(p,mode,level,preset));
  const missing=new Map();
  result.regions.forEach((region,i)=>{
   if(region.reason)missing.set(region.reason,[...(missing.get(region.reason)??[]),'+'+points[i].forecastLead+' h']);
  });
  if(missing.size)result.reason='Unavailable · '+[...missing].map(([reason,leads])=>leads.join(', ')+' ('+reason+')').join('; ')+'.';
 }
 cache.set(options,result);
 return result;
}

function coneProjection(pts){
 const origin=pts.reduce((sum,p)=>sum.add(GeoProjection.v(p.lat,p.lon)),new THREE.Vector3()).normalize();
 const east=new THREE.Vector3(origin.z,0,-origin.x).normalize();
 if(!east.lengthSq())east.set(0,0,-1);
 const north=new THREE.Vector3().crossVectors(origin,east).normalize();
 return {
  toPlane(v){
   const scale=R*Math.sqrt(2/Math.max(.001,1+v.dot(origin)));
   return [v.dot(east)*scale,v.dot(north)*scale];
  },
  toGlobe(x,y,height){
   const d=(x*x+y*y)/(4*R*R),s=Math.sqrt(Math.max(0,1-d))/R;
   return origin.clone().multiplyScalar(1-2*d).addScaledVector(east,x*s).addScaledVector(north,y*s).normalize().multiplyScalar(height);
  }
 };
}
function monotoneConeInterpolation(values){
 const slopes=values.slice(1).map((value,i)=>value-values[i]);
 const tangents=values.map((_,i)=>{
  const left=slopes[i-1]??slopes[0],right=slopes[i]??slopes.at(-1);
  return left*right>0?2*left*right/(left+right):0;
 });
 return (i,t)=>{
  const square=t*t,cube=square*t;
  return (2*cube-3*square+1)*values[i]+(cube-2*square+t)*tangents[i]+
   (3*square-2*cube)*values[i+1]+(cube-square)*tangents[i+1];
 };
}

function interpolatedConeNodes(regions,origin){
 const first=regions[0],nodes=[...regions],samples=[];
 if(origin)nodes.unshift({...first,point:origin,bearing:geographicOffset(origin,first.point)[1],max:0,ct:0,radial:()=>0});
 const corridor=first.corridor,headings=[];
 for(const {bearing} of nodes)headings.push(headings.length?headings.at(-1)+wrapAngle(bearing-headings.at(-1)):bearing);
 const ctAt=corridor?monotoneConeInterpolation(nodes.map(node=>node.ct)):null;
 const bearingAt=corridor?monotoneConeInterpolation(headings):null;
 const curve=corridor&&nodes.length>1?new ForecastCurve(nodes.map(node=>node.point),true,1):null;
 // Interpolate the heading, scale and position; each original node is retained.
 for(let i=1;i<nodes.length;i++){
  const a=nodes[i-1],b=nodes[i],count=Math.max(8,Math.ceil(GeoProjection.distance(a.point,b.point)/14));
  for(let j=0;j<count;j++){
   const t=a.max===0?(j/count)**2:j/count;
   samples.push({point:t===0?a.point:curve?fromVector(curve.getPoint((i-1+t)/(nodes.length-1))):GeoProjection.interpolate(a.point,b.point,t),
    bearing:bearingAt?bearingAt(i-1,t):a.bearing+t*wrapAngle(b.bearing-a.bearing),
    max:(1-t)*a.max+t*b.max,ct:ctAt?ctAt(i-1,t):(1-t)*a.ct+t*b.ct,
    radial:angle=>(1-t)*a.radial(angle)+t*b.radial(angle)});
  }
 }
 return [...samples,nodes.at(-1)];
}

function coneSlices(nodes,projection){
 return nodes.filter(node=>node.max>=.02).map(({point,bearing,max,radial})=>{
  const [x,y]=projection.toPlane(GeoProjection.v(point.lat,point.lon));
  const axis=projection.toPlane(forward(point,bearing,1));
  const side=projection.toPlane(forward(point,bearing+Math.PI/2,1));
  const ax=axis[0]-x,ay=axis[1]-y,bx=side[0]-x,by=side[1]-y;
  const det=ax*by-ay*bx,extent=max*Math.max(Math.abs(ax)+Math.abs(bx),Math.abs(ay)+Math.abs(by));
  const a=by/det,b=-bx/det,c=-ay/det,d=ax/det;
  return {bounds:[x-extent,x+extent,y-extent,y+extent],gap(px,py){
   const dx=px-x,dy=py-y,along=a*dx+b*dy,cross=c*dx+d*dy;
   return Math.hypot(along,cross)-radial(Math.atan2(cross,along));
  }};
 });
}

function corridorPatches(nodes,projection){
 const edges=nodes.map(({point,bearing,ct})=>[-1,1].map(sign=>
  projection.toPlane(forward(point,bearing+sign*Math.PI/2,ct))));
 const patches=[];
 const append=(a,b,c)=>{
  const orient=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  if(Math.abs(orient)<1e-8)return;
  const vertices=orient>0?[a,b,c]:[a,c,b],x=vertices.map(p=>p[0]),y=vertices.map(p=>p[1]);
  const halfPlanes=vertices.map(([x,y],i)=>{
   const [u,v]=vertices[(i+1)%3],dx=u-x,dy=v-y,r=Math.hypot(dx,dy);
   return [dy/r,-dx/r,(dx*y-dy*x)/r];
  });
  patches.push({bounds:[Math.min(...x),Math.max(...x),Math.min(...y),Math.max(...y)],
   gap(x,y){return Math.max(...halfPlanes.map(([a,b,c])=>a*x+b*y+c))}});
 };
 for(let i=1;i<edges.length;i++){
  const [a,b]=edges[i-1],[c,d]=edges[i];
  append(a,b,c);append(c,b,d);
 }
 return patches;
}

function meshForecastCone(cone,origin){
 if(!cone?.regions.length||cone.reason)return null;
 coneMeshCache.delete(cone);
 coneMeshCache.set(cone,true);
 if(coneMeshCache.size>10){
  const oldest=coneMeshCache.keys().next().value;
  coneMeshCache.delete(oldest);oldest.geometry=null;
 }
 if(cone.geometry)return cone.geometry;
 const projection=coneProjection(origin?[origin,...cone.points]:cone.points);
 const nodes=interpolatedConeNodes(cone.regions,origin);
 const slices=cone.regions[0].corridor?corridorPatches(nodes,projection):coneSlices(nodes,projection);
 if(!slices.length)return null;
 const loX=Math.min(...slices.map(s=>s.bounds[0])),loY=Math.min(...slices.map(s=>s.bounds[2]));
 const hiX=Math.max(...slices.map(s=>s.bounds[1])),hiY=Math.max(...slices.map(s=>s.bounds[3]));
 const step=Math.max(1,Math.max(hiX-loX,hiY-loY)/230);
 const x0=loX-2*step,y0=loY-2*step;
 const cols=Math.ceil((hiX-x0)/step)+3,rows=Math.ceil((hiY-y0)/step)+3;
 const field=new Float32Array(cols*rows).fill(step*2);
 // Rasterize the minimum signed radius gap, the implicit form of a union.
 for(const s of slices){
  const [minX,maxX,minY,maxY]=s.bounds;
  for(let j=Math.floor((minY-y0)/step);j<=Math.ceil((maxY-y0)/step);j++){
   const y=y0+j*step;
   for(let i=Math.floor((minX-x0)/step);i<=Math.ceil((maxX-x0)/step);i++){
    const x=x0+i*step,k=j*cols+i;
    const gap=s.gap(x,y);
    if(gap<field[k])field[k]=gap;
   }
  }
 }
 const fill=[],outline=[],bounds=[];
 let area=0;
 const globe=(p,height)=>projection.toGlobe(p[0],p[1],height);
 const triangle=(a,b,c)=>{
  area+=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
  fill.push(...globe(a,1.0042).toArray(),...globe(b,1.0042).toArray(),...globe(c,1.0042).toArray());
 };
 const clip=vertices=>{
  const polygon=[],edge=[];
  for(let k=0;k<3;k++){
   const a=vertices[k],b=vertices[(k+1)%3];
   if(a[2]<=0)polygon.push(a);
   if((a[2]<=0)===(b[2]<=0))continue;
   const t=a[2]/(a[2]-b[2]),p=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
   edge.push(p);polygon.push(p);
  }
  for(let k=1;k<polygon.length-1;k++)triangle(polygon[0],polygon[k],polygon[k+1]);
  if(edge.length===2){
   const a=globe(edge[0],1.0048),b=globe(edge[1],1.0048);
   outline.push(...a.toArray(),...b.toArray());
   bounds.push(a.normalize());
  }
 };
 for(let j=0;j<rows-1;j++)for(let i=0;i<cols-1;i++){
  const k=j*cols+i,v=[field[k],field[k+1],field[k+cols+1],field[k+cols]];
  if(v.every(q=>q>0))continue;
  const x=x0+i*step,y=y0+j*step,a=[x,y,v[0]],b=[x+step,y,v[1]],c=[x+step,y+step,v[2]],d=[x,y+step,v[3]];
  clip([a,b,c]);clip([a,c,d]);
 }
 return cone.geometry={fill:new Float32Array(fill),outline:new Float32Array(outline),area,bounds:bounds.filter((_,i)=>i%8===0)};
}

function coneComparison(entries){
 const first=entries[0]?.points??[];
 const at=(entry,p)=>entry.points.findIndex(q=>q.forecastLead===p.forecastLead&&
  Date.parse(q.issuedAt)===Date.parse(p.issuedAt)&&Date.parse(q.time)===Date.parse(p.time));
 const common=first.map(p=>entries.map(entry=>at(entry,p))).filter(row=>row.every(i=>i>=0));
 const verified=common.filter(row=>row.every((i,j)=>entries[j].points[i].truth?.every((x,k)=>x===entries[0].points[row[0]].truth?.[k])));
 const calibrated=common.filter(row=>row.every((i,j)=>entries[j].regions[i]?.radial));
 const scored=calibrated.filter(row=>row.every((i,j)=>entries[j].regions[i].covered!=null&&
  entries[j].points[i].truth?.every((x,k)=>x===entries[0].points[row[0]].truth?.[k])));
 const mean=(rows,fn)=>rows.length?rows.reduce((sum,row)=>sum+fn(row),0)/rows.length:null;
 return entries.map((entry,j)=>({
  error:mean(verified,row=>{
   const p=entry.points[row[j]];
   return GeoProjection.distance(p,{lat:p.truth[0],lon:p.truth[1]});
  }),
  verified:verified.length,scored:scored.length,
  hits:scored.filter(row=>entry.regions[row[j]].covered).length,
  localArea:mean(calibrated.filter(row=>entry.regions[row[j]].area!=null),row=>entry.regions[row[j]].area),
  width:mean(calibrated,row=>entry.regions[row[j]].width),calibrated:calibrated.length,
  totalArea:entry.geometry?.area
 }));
}

const archivedStormConditions={"CHAMPI_2026":{"source":"UCAR ATCF B-deck","records":[{"time":"2026-10-14T12:00:00+00:00","lat":9.6,"lon":161.2,"windKt":30.0,"pressureHpa":1003.0,"classification":null},{"time":"2026-10-14T18:00:00+00:00","lat":10.4,"lon":160.5,"windKt":30.0,"pressureHpa":1004.0,"classification":null},{"time":"2026-10-15T00:00:00+00:00","lat":10.7,"lon":159.4,"windKt":30.0,"pressureHpa":1004.0,"classification":null},{"time":"2026-10-15T06:00:00+00:00","lat":10.9,"lon":158.4,"windKt":30.0,"pressureHpa":1002.0,"classification":null},{"time":"2026-10-15T12:00:00+00:00","lat":11.0,"lon":157.4,"windKt":35.0,"pressureHpa":1001.0,"classification":null},{"time":"2026-10-15T18:00:00+00:00","lat":11.5,"lon":156.5,"windKt":40.0,"pressureHpa":999.0,"classification":null},{"time":"2026-10-16T18:00:00+00:00","lat":11.9,"lon":150.2,"windKt":75.0,"pressureHpa":984.0,"classification":null},{"time":"2026-10-17T00:00:00+00:00","lat":12.4,"lon":148.6,"windKt":85.0,"pressureHpa":981.0,"classification":null},{"time":"2026-10-17T06:00:00+00:00","lat":12.5,"lon":147.3,"windKt":115.0,"pressureHpa":948.0,"classification":null},{"time":"2026-10-17T12:00:00+00:00","lat":12.6,"lon":146.1,"windKt":120.0,"pressureHpa":945.0,"classification":null},{"time":"2026-10-17T18:00:00+00:00","lat":13.1,"lon":144.8,"windKt":130.0,"pressureHpa":934.0,"classification":null},{"time":"2026-10-18T00:00:00+00:00","lat":13.1,"lon":143.4,"windKt":130.0,"pressureHpa":934.0,"classification":null},{"time":"2026-10-18T06:00:00+00:00","lat":13.1,"lon":142.3,"windKt":130.0,"pressureHpa":931.0,"classification":null},{"time":"2026-10-18T12:00:00+00:00","lat":13.5,"lon":141.4,"windKt":120.0,"pressureHpa":943.0,"classification":null},{"time":"2026-10-18T18:00:00+00:00","lat":13.8,"lon":140.2,"windKt":120.0,"pressureHpa":942.0,"classification":null},{"time":"2026-10-19T00:00:00+00:00","lat":14.0,"lon":139.2,"windKt":135.0,"pressureHpa":926.0,"classification":null},{"time":"2026-10-19T06:00:00+00:00","lat":14.3,"lon":138.4,"windKt":140.0,"pressureHpa":917.0,"classification":null},{"time":"2026-10-19T12:00:00+00:00","lat":14.8,"lon":137.6,"windKt":140.0,"pressureHpa":919.0,"classification":null},{"time":"2026-10-19T18:00:00+00:00","lat":15.4,"lon":136.7,"windKt":135.0,"pressureHpa":919.0,"classification":null},{"time":"2026-10-20T00:00:00+00:00","lat":15.9,"lon":135.6,"windKt":130.0,"pressureHpa":929.0,"classification":null},{"time":"2026-10-20T06:00:00+00:00","lat":16.5,"lon":134.4,"windKt":135.0,"pressureHpa":922.0,"classification":null},{"time":"2026-10-20T12:00:00+00:00","lat":17.0,"lon":133.0,"windKt":155.0,"pressureHpa":902.0,"classification":null},{"time":"2026-10-20T18:00:00+00:00","lat":17.4,"lon":131.5,"windKt":160.0,"pressureHpa":895.0,"classification":null},{"time":"2026-10-21T00:00:00+00:00","lat":18.1,"lon":130.1,"windKt":155.0,"pressureHpa":902.0,"classification":null},{"time":"2026-10-21T06:00:00+00:00","lat":18.7,"lon":128.9,"windKt":150.0,"pressureHpa":904.0,"classification":null},{"time":"2026-10-21T12:00:00+00:00","lat":19.3,"lon":127.9,"windKt":145.0,"pressureHpa":911.0,"classification":null},{"time":"2026-10-21T18:00:00+00:00","lat":19.9,"lon":126.9,"windKt":135.0,"pressureHpa":920.0,"classification":null},{"time":"2026-10-22T00:00:00+00:00","lat":20.3,"lon":126.0,"windKt":115.0,"pressureHpa":940.0,"classification":null},{"time":"2026-10-22T06:00:00+00:00","lat":20.9,"lon":125.4,"windKt":105.0,"pressureHpa":946.0,"classification":null},{"time":"2026-10-22T12:00:00+00:00","lat":21.2,"lon":124.9,"windKt":100.0,"pressureHpa":952.0,"classification":null},{"time":"2026-10-22T18:00:00+00:00","lat":21.9,"lon":124.3,"windKt":95.0,"pressureHpa":953.0,"classification":null},{"time":"2026-10-23T00:00:00+00:00","lat":22.7,"lon":123.8,"windKt":90.0,"pressureHpa":956.0,"classification":null},{"time":"2026-10-23T06:00:00+00:00","lat":23.7,"lon":123.4,"windKt":105.0,"pressureHpa":949.0,"classification":null},{"time":"2026-10-23T12:00:00+00:00","lat":25.0,"lon":122.7,"windKt":100.0,"pressureHpa":949.0,"classification":null},{"time":"2026-10-23T18:00:00+00:00","lat":24.6,"lon":122.3,"windKt":95.0,"pressureHpa":951.0,"classification":null},{"time":"2026-10-24T00:00:00+00:00","lat":24.8,"lon":123.3,"windKt":70.0,"pressureHpa":968.0,"classification":null},{"time":"2026-10-24T06:00:00+00:00","lat":26.8,"lon":123.3,"windKt":55.0,"pressureHpa":977.0,"classification":null},{"time":"2026-10-24T12:00:00+00:00","lat":27.8,"lon":123.3,"windKt":50.0,"pressureHpa":987.0,"classification":null},{"time":"2026-10-24T18:00:00+00:00","lat":28.3,"lon":123.8,"windKt":50.0,"pressureHpa":987.0,"classification":null},{"time":"2026-10-25T00:00:00+00:00","lat":29.0,"lon":124.7,"windKt":50.0,"pressureHpa":987.0,"classification":null},{"time":"2026-10-25T06:00:00+00:00","lat":30.1,"lon":125.5,"windKt":45.0,"pressureHpa":995.0,"classification":null},{"time":"2026-10-25T12:00:00+00:00","lat":30.7,"lon":126.3,"windKt":40.0,"pressureHpa":999.0,"classification":null},{"time":"2026-10-25T18:00:00+00:00","lat":31.2,"lon":127.4,"windKt":35.0,"pressureHpa":1002.0,"classification":null},{"time":"2026-10-26T00:00:00+00:00","lat":31.4,"lon":129.0,"windKt":35.0,"pressureHpa":1002.0,"classification":null}]},"2024233N15148":{"source":"NOAA IBTrACS \u00b7 WMO observations","records":[{"time":"2024-08-20T06:00:00+00:00","lat":14.8,"lon":147.7,"windKt":null,"pressureHpa":1008.0,"classification":"Tropical cyclone"},{"time":"2024-08-20T12:00:00+00:00","lat":15.2,"lon":146.3,"windKt":null,"pressureHpa":1010.0,"classification":"Tropical cyclone"},{"time":"2024-08-20T18:00:00+00:00","lat":15.5,"lon":145.2,"windKt":null,"pressureHpa":1008.0,"classification":null},{"time":"2024-08-21T00:00:00+00:00","lat":15.8,"lon":144.10000000000002,"windKt":null,"pressureHpa":1008.0,"classification":null},{"time":"2024-08-21T06:00:00+00:00","lat":16.4,"lon":143.39999999999998,"windKt":null,"pressureHpa":1008.0,"classification":"Tropical cyclone"},{"time":"2024-08-21T12:00:00+00:00","lat":16.7,"lon":142.7,"windKt":null,"pressureHpa":1006.0,"classification":"Tropical cyclone"},{"time":"2024-08-21T18:00:00+00:00","lat":16.7,"lon":142.10000000000002,"windKt":35.0,"pressureHpa":1002.0,"classification":"Tropical cyclone"},{"time":"2024-08-22T00:00:00+00:00","lat":16.8,"lon":141.5,"windKt":40.0,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-08-22T06:00:00+00:00","lat":16.8,"lon":141.3,"windKt":45.0,"pressureHpa":998.0,"classification":"Tropical cyclone"},{"time":"2024-08-22T12:00:00+00:00","lat":16.9,"lon":141.3,"windKt":55.0,"pressureHpa":990.0,"classification":"Tropical cyclone"},{"time":"2024-08-22T18:00:00+00:00","lat":17.1,"lon":141.2,"windKt":60.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-08-23T00:00:00+00:00","lat":17.5,"lon":141.3,"windKt":60.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-08-23T06:00:00+00:00","lat":17.9,"lon":141.3,"windKt":60.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-08-23T12:00:00+00:00","lat":18.2,"lon":141.2,"windKt":60.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-08-23T18:00:00+00:00","lat":18.8,"lon":141.3,"windKt":60.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-08-24T00:00:00+00:00","lat":20.0,"lon":141.3,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-24T06:00:00+00:00","lat":21.4,"lon":141.0,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-24T12:00:00+00:00","lat":22.5,"lon":140.7,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-24T18:00:00+00:00","lat":23.7,"lon":140.0,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-25T00:00:00+00:00","lat":24.7,"lon":139.0,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-25T06:00:00+00:00","lat":25.8,"lon":137.8,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-25T12:00:00+00:00","lat":26.4,"lon":136.5,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-25T18:00:00+00:00","lat":26.9,"lon":135.0,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-26T00:00:00+00:00","lat":27.2,"lon":133.8,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-26T06:00:00+00:00","lat":27.5,"lon":132.8,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-26T12:00:00+00:00","lat":27.7,"lon":131.89999999999998,"windKt":65.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-26T18:00:00+00:00","lat":28.0,"lon":131.2,"windKt":75.0,"pressureHpa":970.0,"classification":"Tropical cyclone"},{"time":"2024-08-27T00:00:00+00:00","lat":28.2,"lon":130.8,"windKt":85.0,"pressureHpa":950.0,"classification":"Tropical cyclone"},{"time":"2024-08-27T06:00:00+00:00","lat":28.5,"lon":130.39999999999998,"windKt":85.0,"pressureHpa":950.0,"classification":"Tropical cyclone"},{"time":"2024-08-27T12:00:00+00:00","lat":28.7,"lon":130.3,"windKt":90.0,"pressureHpa":940.0,"classification":"Tropical cyclone"},{"time":"2024-08-27T18:00:00+00:00","lat":29.0,"lon":130.10000000000002,"windKt":95.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-08-28T00:00:00+00:00","lat":29.3,"lon":130.10000000000002,"windKt":95.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-08-28T06:00:00+00:00","lat":30.0,"lon":130.0,"windKt":95.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-08-28T12:00:00+00:00","lat":30.6,"lon":130.10000000000002,"windKt":90.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-08-28T18:00:00+00:00","lat":31.3,"lon":130.0,"windKt":85.0,"pressureHpa":945.0,"classification":"Tropical cyclone"},{"time":"2024-08-29T00:00:00+00:00","lat":32.1,"lon":130.2,"windKt":75.0,"pressureHpa":960.0,"classification":"Tropical cyclone"},{"time":"2024-08-29T06:00:00+00:00","lat":32.8,"lon":130.3,"windKt":55.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-08-29T12:00:00+00:00","lat":33.0,"lon":130.60000000000002,"windKt":45.0,"pressureHpa":990.0,"classification":"Tropical cyclone"},{"time":"2024-08-29T18:00:00+00:00","lat":33.2,"lon":130.89999999999998,"windKt":40.0,"pressureHpa":992.0,"classification":"Tropical cyclone"},{"time":"2024-08-30T00:00:00+00:00","lat":33.5,"lon":131.60000000000002,"windKt":35.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-08-30T06:00:00+00:00","lat":33.8,"lon":132.39999999999998,"windKt":35.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-08-30T12:00:00+00:00","lat":34.0,"lon":133.39999999999998,"windKt":null,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-08-30T18:00:00+00:00","lat":33.8,"lon":134.2,"windKt":null,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-08-31T00:00:00+00:00","lat":33.4,"lon":135.3,"windKt":null,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-08-31T06:00:00+00:00","lat":33.3,"lon":136.3,"windKt":null,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-08-31T12:00:00+00:00","lat":33.0,"lon":137.10000000000002,"windKt":null,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-08-31T18:00:00+00:00","lat":33.1,"lon":137.10000000000002,"windKt":null,"pressureHpa":998.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T00:00:00+00:00","lat":33.2,"lon":136.89999999999998,"windKt":null,"pressureHpa":1002.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T06:00:00+00:00","lat":33.9,"lon":136.8,"windKt":null,"pressureHpa":1002.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T12:00:00+00:00","lat":34.9,"lon":136.39999999999998,"windKt":null,"pressureHpa":1006.0,"classification":null},{"time":"2024-09-01T18:00:00+00:00","lat":35.7,"lon":136.5,"windKt":null,"pressureHpa":null,"classification":"Disturbance"}]},"2024244N09137":{"source":"NOAA IBTrACS \u00b7 WMO observations","records":[{"time":"2024-08-30T12:00:00+00:00","lat":8.8,"lon":136.8,"windKt":null,"pressureHpa":null,"classification":"Disturbance"},{"time":"2024-08-30T18:00:00+00:00","lat":9.4,"lon":134.8,"windKt":null,"pressureHpa":null,"classification":"Disturbance"},{"time":"2024-08-31T00:00:00+00:00","lat":9.9,"lon":132.8,"windKt":null,"pressureHpa":null,"classification":"Disturbance"},{"time":"2024-08-31T06:00:00+00:00","lat":10.6,"lon":130.89999999999998,"windKt":null,"pressureHpa":null,"classification":"Disturbance"},{"time":"2024-08-31T12:00:00+00:00","lat":11.2,"lon":129.2,"windKt":null,"pressureHpa":1004.0,"classification":null},{"time":"2024-08-31T18:00:00+00:00","lat":11.8,"lon":127.69999999999999,"windKt":null,"pressureHpa":1004.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T00:00:00+00:00","lat":12.1,"lon":126.39999999999998,"windKt":null,"pressureHpa":1002.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T06:00:00+00:00","lat":13.0,"lon":125.30000000000001,"windKt":35.0,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T12:00:00+00:00","lat":13.8,"lon":124.39999999999998,"windKt":35.0,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-01T18:00:00+00:00","lat":14.5,"lon":123.19999999999999,"windKt":40.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-09-02T00:00:00+00:00","lat":15.2,"lon":122.80000000000001,"windKt":45.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-09-02T06:00:00+00:00","lat":16.2,"lon":122.19999999999999,"windKt":45.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-09-02T12:00:00+00:00","lat":17.3,"lon":121.69999999999999,"windKt":40.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-09-02T18:00:00+00:00","lat":18.0,"lon":120.89999999999998,"windKt":35.0,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-03T00:00:00+00:00","lat":18.3,"lon":119.69999999999999,"windKt":40.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-09-03T06:00:00+00:00","lat":18.5,"lon":119.10000000000002,"windKt":45.0,"pressureHpa":992.0,"classification":"Tropical cyclone"},{"time":"2024-09-03T12:00:00+00:00","lat":18.7,"lon":118.69999999999999,"windKt":50.0,"pressureHpa":990.0,"classification":"Tropical cyclone"},{"time":"2024-09-03T18:00:00+00:00","lat":18.9,"lon":118.30000000000001,"windKt":60.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-09-04T00:00:00+00:00","lat":19.0,"lon":117.69999999999999,"windKt":70.0,"pressureHpa":970.0,"classification":"Tropical cyclone"},{"time":"2024-09-04T06:00:00+00:00","lat":19.1,"lon":117.39999999999998,"windKt":80.0,"pressureHpa":955.0,"classification":"Tropical cyclone"},{"time":"2024-09-04T12:00:00+00:00","lat":19.2,"lon":117.0,"windKt":90.0,"pressureHpa":940.0,"classification":"Tropical cyclone"},{"time":"2024-09-04T18:00:00+00:00","lat":19.1,"lon":116.30000000000001,"windKt":100.0,"pressureHpa":925.0,"classification":"Tropical cyclone"},{"time":"2024-09-05T00:00:00+00:00","lat":19.0,"lon":115.80000000000001,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-05T06:00:00+00:00","lat":19.3,"lon":115.10000000000002,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-05T12:00:00+00:00","lat":19.3,"lon":114.19999999999999,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-05T18:00:00+00:00","lat":19.2,"lon":113.0,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-06T00:00:00+00:00","lat":19.2,"lon":112.19999999999999,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-06T06:00:00+00:00","lat":19.7,"lon":111.30000000000001,"windKt":105.0,"pressureHpa":915.0,"classification":"Tropical cyclone"},{"time":"2024-09-06T12:00:00+00:00","lat":20.0,"lon":110.19999999999999,"windKt":95.0,"pressureHpa":930.0,"classification":"Tropical cyclone"},{"time":"2024-09-06T18:00:00+00:00","lat":20.3,"lon":109.0,"windKt":85.0,"pressureHpa":945.0,"classification":"Tropical cyclone"},{"time":"2024-09-07T00:00:00+00:00","lat":20.5,"lon":108.10000000000002,"windKt":85.0,"pressureHpa":940.0,"classification":"Tropical cyclone"},{"time":"2024-09-07T06:00:00+00:00","lat":20.9,"lon":107.10000000000002,"windKt":90.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-09-07T12:00:00+00:00","lat":21.0,"lon":106.0,"windKt":55.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-09-07T18:00:00+00:00","lat":21.0,"lon":105.39999999999998,"windKt":40.0,"pressureHpa":992.0,"classification":"Tropical cyclone"},{"time":"2024-09-08T00:00:00+00:00","lat":21.1,"lon":104.80000000000001,"windKt":35.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-09-08T06:00:00+00:00","lat":21.4,"lon":104.39999999999998,"windKt":35.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-09-08T12:00:00+00:00","lat":21.6,"lon":104.0,"windKt":null,"pressureHpa":998.0,"classification":null},{"time":"2024-09-08T18:00:00+00:00","lat":22.1,"lon":103.5,"windKt":null,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-09T00:00:00+00:00","lat":22.4,"lon":103.0,"windKt":null,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-09T06:00:00+00:00","lat":22.0,"lon":101.39999999999998,"windKt":null,"pressureHpa":1000.0,"classification":"Tropical cyclone"},{"time":"2024-09-09T12:00:00+00:00","lat":21.7,"lon":100.69999999999999,"windKt":null,"pressureHpa":1000.0,"classification":"Tropical cyclone"}]},"2024298N13150":{"source":"NOAA IBTrACS \u00b7 WMO observations","records":[{"time":"2024-10-24T00:00:00+00:00","lat":12.7,"lon":149.8,"windKt":null,"pressureHpa":1002.0,"classification":"Tropical cyclone"},{"time":"2024-10-24T06:00:00+00:00","lat":13.1,"lon":148.3,"windKt":null,"pressureHpa":1000.0,"classification":null},{"time":"2024-10-24T12:00:00+00:00","lat":13.3,"lon":146.89999999999998,"windKt":null,"pressureHpa":1000.0,"classification":null},{"time":"2024-10-24T18:00:00+00:00","lat":13.5,"lon":145.89999999999998,"windKt":35.0,"pressureHpa":998.0,"classification":null},{"time":"2024-10-25T00:00:00+00:00","lat":14.0,"lon":145.0,"windKt":35.0,"pressureHpa":998.0,"classification":"Tropical cyclone"},{"time":"2024-10-25T06:00:00+00:00","lat":14.8,"lon":143.10000000000002,"windKt":35.0,"pressureHpa":998.0,"classification":"Tropical cyclone"},{"time":"2024-10-25T12:00:00+00:00","lat":15.3,"lon":141.2,"windKt":35.0,"pressureHpa":998.0,"classification":"Tropical cyclone"},{"time":"2024-10-25T18:00:00+00:00","lat":16.3,"lon":139.60000000000002,"windKt":35.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-10-26T00:00:00+00:00","lat":16.4,"lon":137.5,"windKt":35.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-10-26T06:00:00+00:00","lat":16.5,"lon":136.2,"windKt":35.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-10-26T12:00:00+00:00","lat":16.5,"lon":135.0,"windKt":35.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-10-26T18:00:00+00:00","lat":16.5,"lon":133.60000000000002,"windKt":40.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-10-27T00:00:00+00:00","lat":16.5,"lon":132.8,"windKt":40.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-10-27T06:00:00+00:00","lat":16.5,"lon":132.10000000000002,"windKt":45.0,"pressureHpa":990.0,"classification":"Tropical cyclone"},{"time":"2024-10-27T12:00:00+00:00","lat":16.4,"lon":131.3,"windKt":50.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-10-27T18:00:00+00:00","lat":16.6,"lon":130.39999999999998,"windKt":50.0,"pressureHpa":985.0,"classification":"Tropical cyclone"},{"time":"2024-10-28T00:00:00+00:00","lat":16.6,"lon":129.5,"windKt":55.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-10-28T06:00:00+00:00","lat":16.5,"lon":128.89999999999998,"windKt":60.0,"pressureHpa":975.0,"classification":"Tropical cyclone"},{"time":"2024-10-28T12:00:00+00:00","lat":16.7,"lon":128.39999999999998,"windKt":60.0,"pressureHpa":975.0,"classification":"Tropical cyclone"},{"time":"2024-10-28T18:00:00+00:00","lat":17.1,"lon":128.0,"windKt":65.0,"pressureHpa":970.0,"classification":"Tropical cyclone"},{"time":"2024-10-29T00:00:00+00:00","lat":17.5,"lon":127.30000000000001,"windKt":75.0,"pressureHpa":960.0,"classification":"Tropical cyclone"},{"time":"2024-10-29T06:00:00+00:00","lat":17.9,"lon":126.60000000000002,"windKt":80.0,"pressureHpa":950.0,"classification":"Tropical cyclone"},{"time":"2024-10-29T12:00:00+00:00","lat":18.5,"lon":126.0,"windKt":85.0,"pressureHpa":945.0,"classification":"Tropical cyclone"},{"time":"2024-10-29T18:00:00+00:00","lat":18.8,"lon":125.39999999999998,"windKt":90.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-10-30T00:00:00+00:00","lat":19.1,"lon":124.89999999999998,"windKt":100.0,"pressureHpa":925.0,"classification":"Tropical cyclone"},{"time":"2024-10-30T06:00:00+00:00","lat":19.8,"lon":124.30000000000001,"windKt":95.0,"pressureHpa":935.0,"classification":"Tropical cyclone"},{"time":"2024-10-30T12:00:00+00:00","lat":20.4,"lon":123.60000000000002,"windKt":90.0,"pressureHpa":940.0,"classification":"Tropical cyclone"},{"time":"2024-10-30T18:00:00+00:00","lat":21.0,"lon":122.80000000000001,"windKt":90.0,"pressureHpa":940.0,"classification":"Tropical cyclone"},{"time":"2024-10-31T00:00:00+00:00","lat":21.9,"lon":122.19999999999999,"windKt":85.0,"pressureHpa":950.0,"classification":"Tropical cyclone"},{"time":"2024-10-31T06:00:00+00:00","lat":23.1,"lon":121.30000000000001,"windKt":75.0,"pressureHpa":960.0,"classification":"Tropical cyclone"},{"time":"2024-10-31T12:00:00+00:00","lat":24.1,"lon":120.10000000000002,"windKt":55.0,"pressureHpa":980.0,"classification":"Tropical cyclone"},{"time":"2024-10-31T18:00:00+00:00","lat":25.0,"lon":120.0,"windKt":45.0,"pressureHpa":990.0,"classification":"Tropical cyclone"},{"time":"2024-11-01T00:00:00+00:00","lat":26.6,"lon":120.60000000000002,"windKt":40.0,"pressureHpa":994.0,"classification":"Tropical cyclone"},{"time":"2024-11-01T06:00:00+00:00","lat":28.3,"lon":121.60000000000002,"windKt":40.0,"pressureHpa":996.0,"classification":"Tropical cyclone"},{"time":"2024-11-01T12:00:00+00:00","lat":30.3,"lon":123.19999999999999,"windKt":null,"pressureHpa":998.0,"classification":null},{"time":"2024-11-01T18:00:00+00:00","lat":31.8,"lon":126.30000000000001,"windKt":null,"pressureHpa":1000.0,"classification":null},{"time":"2024-11-02T00:00:00+00:00","lat":32.7,"lon":130.39999999999998,"windKt":null,"pressureHpa":1004.0,"classification":"Extratropical"},{"time":"2024-11-02T06:00:00+00:00","lat":34.7,"lon":136.8,"windKt":null,"pressureHpa":null,"classification":"Extratropical"},{"time":"2024-11-02T12:00:00+00:00","lat":34.7,"lon":140.5,"windKt":null,"pressureHpa":null,"classification":"Extratropical"}]}};
const compass=['N','NE','E','SE','S','SW','W','NW'];
const fullCompass=['north','northeast','east','southeast','south','southwest','west','northwest'];
const intelligenceSamples=new WeakMap();
const utcLabel=value=>Number.isFinite(Date.parse(value))?
 new Date(value).toISOString().slice(0,16).replace('T',' ')+' UTC':'Unavailable';
const deg=bearing=>(Math.round(bearing*180/Math.PI)+360)%360;
const directionIndex=bearing=>Math.floor((bearing*180/Math.PI+382.5)/45)%8;
const coordinateText=p=>p?Math.abs(p.lat).toFixed(2)+'°'+(p.lat<0?'S':'N')+' · '+Math.abs(p.lon).toFixed(2)+'°'+(p.lon<0?'W':'E'):'Unavailable';
const oneDecimal=n=>n.toFixed(1);
const safeText=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function issuedObservations(c){
 const issue=Date.parse(c.cutoff??c.issue);
 return c.observations.filter(o=>{
  const valid=Date.parse(o.time),available=Date.parse(o.availableAt??o.time);
  return valid<=issue&&valid<=available&&available<=issue;
 }).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
}

function trackMotion(from,to,hours){
 if(!from||!to||!(hours>0))return null;
 const [distance,bearing]=geographicOffset(from,to);
 return {distance,bearing:distance<.05?null:bearing,speed:distance/hours,hours};
}

function currentStormStatus(c){
 if(c.replay)return null;
 const fixes=issuedObservations(c);
 const fix=fixes.at(-1),previous=fixes.at(-2);
 const archive=c.mode==='imported'?null:archivedStormConditions[c.stormId];
 const matched=fix&&archive?.records.find(record=>Date.parse(record.time)===Date.parse(fix.time)&&
  Math.abs(record.lat-fix.lat)<1e-5&&Math.abs(record.lon-fix.lon)<1e-5);
 const motion=previous?trackMotion(previous,fix,(Date.parse(fix.time)-Date.parse(previous.time))/3600000):null;
 return {fix,motion,wind:fix?.windKt??matched?.windKt,
  pressure:fix?.pressureHpa??matched?.pressureHpa,classification:fix?.classification??matched?.classification,
  source:matched?archive.source:c.observationSource?.agency??(typeof c.observationSource==='string'?c.observationSource:null),
  retrospective:Boolean(fix&&!fix.availableAt)||Boolean(c.retrospectiveReplay)};
}

function issuedTrack(c,id){
 return c.replay?[]:(c.paths.find(path=>path.id===id)?.points??[]).filter(point=>
  Date.parse(point.issuedAt)===Date.parse(c.issue)&&point.forecastLead>0&&
  Date.parse(point.time)===Date.parse(c.issue)+point.forecastLead*3600000);
}

function issuedOrigin(c,statusFix){
 const issue=Date.parse(c.issue),cutoff=Date.parse(c.cutoff??c.issue);
 return [c.forecastOrigin,statusFix].find(fix=>!c.replay&&fix&&Date.parse(fix.time)===issue&&
  Date.parse(fix.availableAt??fix.time)>=issue&&Date.parse(fix.availableAt??fix.time)<=cutoff);
}

function distributionSamples(point){
 const info=point?.probability;
 if(!info)return null;
 if(!intelligenceSamples.has(info)){
  const samples=info.geometry?.motion&&info.motion?.fit.length?
   weightedFanKDE(info.field,info.motion.fit,info.geometry.motion,info.tuning).samples:info.field.samples;
  intelligenceSamples.set(info,samples);
 }
 return intelligenceSamples.get(info);
}

function directionalOutlook(origin,point){
 const samples=distributionSamples(point),counts=Array(8).fill(0);
 if(!origin||!samples?.length)return null;
 let stationary=0;
 for(const [along,cross] of samples){
  const position=fromVector(tangentPosition(point,point.probability.bearing,along,cross));
  const [distance,bearing]=geographicOffset(origin,position);
  if(distance<.05)stationary++;else counts[directionIndex(bearing)]++;
 }
 return {counts,n:samples.length,stationary};
}

function correctionAt(c,h){
 const base=c.paths.find(path=>path.id==='base')?.points.find(p=>p.h===h);
 const pair=c.paths.find(path=>path.id==='corrected')?.points.find(p=>p.h===h&&
  Date.parse(p.issuedAt)===Date.parse(base?.issuedAt)&&Date.parse(p.time)===Date.parse(base?.time)&&p.forecastLead===base?.forecastLead);
 if(!pair)return null;
 const [distance,bearing]=geographicOffset(base,pair);
 return {base,point:pair,distance,bearing:distance<.05?null:bearing,lead:pair.forecastLead};
}

function correctionVerification(c,correction){
 if(!correction)return null;
 const {base,point}=correction;
 const fix=c.observations.find(o=>Date.parse(o.time)===Date.parse(point.time));
 if(!fix)return null;
 return {base:geographicOffset(base,fix)[0],corrected:geographicOffset(point,fix)[0]};
}

function motionText(motion){
 if(!motion)return 'Unavailable';
 return motion.bearing==null?'Little displacement':compass[directionIndex(motion.bearing)]+' · '+deg(motion.bearing)+'° · '+oneDecimal(motion.speed)+' km/h';
}

function refinementText(correction){
 if(!correction)return 'A paired Base and R-ICL forecast is unavailable at the selected lead.';
 if(correction.bearing==null)return 'Base and R-ICL coincide at this lead.';
 return 'At +'+correction.lead+' h, R-ICL shifts Base '+Math.round(correction.distance)+' km '+
  fullCompass[directionIndex(correction.bearing)]+' ('+deg(correction.bearing)+'°).';
}

function forecastNarrative(c,point,chartLead){
 const status=currentStormStatus(c);
 const origin=issuedOrigin(c,status?.fix);
 const track=issuedTrack(c,'corrected');
 const lead=h=>track.find(p=>p.forecastLead===h);
 const first=trackMotion(origin,lead(6),6),next=trackMotion(lead(6),lead(12),6);
 const outer=trackMotion(lead(12),lead(24),12);
 const displacement=h=>trackMotion(origin,lead(h),h);
 const short=first?first.bearing==null?'R-ICL projects little center displacement over the first six hours.':
  'Over the next six hours, R-ICL moves the centre '+fullCompass[directionIndex(first.bearing)]+' at '+oneDecimal(first.speed)+' km/h ('+deg(first.bearing)+'°).':
  'A six-hour R-ICL track forecast is unavailable for this view.';
 const outlook=[12,24].flatMap(h=>{
  const step=displacement(h);
  return step?[Math.round(step.distance)+' km '+(step.bearing==null?'from the origin':fullCompass[directionIndex(step.bearing)]+' of the origin')+' by +'+h+' h']:[];
 });
 const turn=first?.bearing!=null&&(outer??next)?.bearing!=null?wrapAngle((outer??next).bearing-first.bearing)*180/Math.PI:null;
 const later=outer??next,acceleration=first&&later?later.speed-first.speed:null;
 const tendency=turn==null?'Successive forecast segments are unavailable for a turn estimate.':
  (Math.abs(turn)<12?'The issued trajectory broadly maintains its initial heading.':
   'The heading turns '+Math.round(Math.abs(turn))+'° '+(turn>0?'clockwise':'counterclockwise')+' relative to the first six hours.')+
  (Math.abs(acceleration)<1.5?' Segment-average speed stays broadly steady.':
   ' Segment-average speed '+(acceleration>0?'rises':'falls')+' from '+oneDecimal(first.speed)+' to '+oneDecimal(later.speed)+' km/h.');
 const spread=[6,12,24].flatMap(h=>{
  const samples=distributionSamples(lead(h));
  return samples?.length?[[h,quantileSorted(samples.map(([a,b])=>Math.hypot(a,b)).sort((a,b)=>a-b),.5)]]:[];
 });
 const uncertainty=spread.length?'Median modelled displacement from the R-ICL forecast centre is '+spread.map(([h,r])=>
  Math.round(r)+' km at +'+h+' h').join(', ')+'.':'A compatible joint residual distribution is unavailable for this issue.';
 const correction=correctionAt(c,point?.h);
 return {status,short,outlook:outlook.length?'The projected centre is '+outlook.join(' and ')+'.':'A 12- or 24-hour outlook is unavailable in this window.',
  tendency,uncertainty,refinement:refinementText(correction),correction,chart:directionalOutlook(origin,lead(chartLead)),origin};
}

function forecastHighlights(c){
 const report=c.paperSummary;
 if(!report?.base?.n||report.base.n!==report.corrected.n)return null;
 const {base,corrected}=report;
 return {scope:report.scope,n:base.n,metric:report.method,error:100*(1-corrected.error/base.error),
  area:100*(1-corrected.area/base.area),baseCoverage:base.coverage,coverage:corrected.coverage};
}

function directionalChart(distribution){
 if(!distribution)return '<p class="muted">A joint direction distribution is unavailable at this lead.</p>';
 const {counts,n,stationary}=distribution,max=Math.max(...counts),top=counts.indexOf(max);
 const scale=80,point=(angle,r)=>[108+Math.sin(angle)*r,103-Math.cos(angle)*r].map(x=>x.toFixed(2)).join(' ');
 const wedges=counts.map((count,i)=>{
  if(!count)return '';
  const a=i*Math.PI/4,w=Math.PI/8-.045,r=scale*Math.sqrt(count/n);
  return '<path d="M 108 103 L '+point(a-w,r)+' A '+r+' '+r+' 0 0 1 '+point(a+w,r)+' Z" fill="'+(i===top?'#64e5ed':'#2297ae')+'" opacity="'+(i===top?'.92':'.65')+'"><title>'+compass[i]+' '+(100*count/n).toFixed(1)+'%</title></path>';
 }).join('');
 const text=counts.map((count,i)=>compass[i]+' '+(100*count/n).toFixed(1)+'%').join(', ');
 return '<svg viewBox="0 0 216 206" role="img" aria-label="'+text+'"><circle cx="108" cy="103" r="80" fill="#071c29" stroke="#31596c"/>'+
  '<circle cx="108" cy="103" r="56.57" fill="none" stroke="#31596c"/><circle cx="108" cy="103" r="40" fill="none" stroke="#31596c"/>'+
  '<path d="M108 23v160M28 103h160" stroke="#31596c"/>'+wedges+
  '<g fill="#bcdbeb" font-size="11" text-anchor="middle"><text x="108" y="15">N</text><text x="108" y="200">S</text>'+
  '<text x="15" y="107">W</text><text x="201" y="107">E</text></g><circle cx="108" cy="103" r="3" fill="#d5f9ff"/></svg>'+
  '<div><p class="direction-caption"><strong>'+compass[top]+' '+(100*max/n).toFixed(1)+'%</strong><br><span>'+n.toLocaleString('en-US')+' model draws</span></p>'+
  '<p class="mini muted">From the issue-time centre · rings at 25%, 50%, 100%.'+(stationary?' '+stationary+' draws have no bearing.':'')+'</p></div>';
}

class ScientificDashboard{
 constructor(ui){
  this.ui=ui;
  this.chartLead=24;
  $('directionLead').onchange=()=>{this.chartLead=+$('directionLead').value;this.update(app.current,app.currentForecast,true)};
  $('bulletinOpen').onclick=()=>{this.bulletin();$('bulletinDialog').showModal()};
  $('correctionLens').onchange=()=>app.changed(false);
  $('showFeatured').onclick=()=>this.ui.navigate('showcase');
  $('insightsLink').onclick=()=>this.ui.showPerformance();
 }
 update(c,point,force=false){
  const leadOptions=[6,12,24].filter(h=>issuedTrack(c,'corrected').some(p=>p.forecastLead===h));
  const select=$('directionLead'),lead=leadOptions.includes(this.chartLead)?this.chartLead:leadOptions.at(-1);
  const key=[c.stormId,c.experiment,c.issue,c.windowLead,point?.h,lead,$('correctionLens').checked].join('|');
  if(key===this.key&&!force)return;
  this.key=key;
  if(!this.last||this.lastCase!==c||this.lastLead!==lead){
   select.replaceChildren();leadOptions.forEach(h=>select.add(new Option('+'+h+' h',h)));
   select.value=lead??'';select.disabled=!lead;
   this.last=forecastNarrative(c,point,lead);
   $('directionChart').innerHTML=directionalChart(this.last.chart);
  }else{
   const pair=correctionAt(c,point?.h);
   this.last={...this.last,correction:pair,refinement:refinementText(pair)};
  }
  this.lastCase=c;this.lastLead=lead;
  const f=this.last,s=f.status;
  $('statusName').textContent=c.storm;
  $('caseKind').textContent=c.showcase?'Featured archive case':c.replay?'Across-issue diagnostic':'Archived forecast';
  $('statusCategory').textContent=s?.classification??'Classification unavailable';
  $('statusIssue').textContent=c.replay&&point?'Selected issue · '+utcLabel(point.issuedAt):c.replay?'Multiple forecast issues':'Issued '+utcLabel(c.issue);
  $('statusValid').textContent='Valid '+utcLabel(point?.time??f.origin?.time);
  $('statusFields').innerHTML=[
   ['Latest centre',coordinateText(s?.fix)],['Observed motion',motionText(s?.motion)],
   ['Max sustained wind',s?.wind!=null?s.wind+' kt':'Unavailable'],
   ['Min central pressure',s?.pressure!=null?s.pressure+' hPa':'Unavailable']
  ].map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+safeText(value)+'</dd></div>').join('');
  $('statusSource').textContent=s?.fix?'Fix '+utcLabel(s.fix.time)+(s.source?' · '+s.source:'')+
   (s.retrospective?' · best-track replay':''):'Issue-time observations unavailable.';
  $('primaryDiscussion').textContent=f.short;
  $('outlookDiscussion').textContent=f.outlook;
  $('turnDiscussion').textContent=f.tendency;
  $('correctionSummary').textContent=f.refinement;
  $('correctionLens').disabled=!f.correction;
  const verification=correctionVerification(c,f.correction);
  const gain=verification?verification.base-verification.corrected:null;
  $('correctionResult').textContent=gain==null?'Verification unavailable at this valid time.':Math.abs(gain)<.05?
   'Verified at this valid time · no material change in error.':'Verified at this valid time · '+oneDecimal(Math.abs(gain))+' km '+(gain>0?'closer':'farther')+'.';
  $('correctionDetail').hidden=!$('correctionLens').checked||!f.correction;
  $('showFeatured').hidden=c.showcase||!app.cases.some(item=>item.storm===c.storm&&item.showcase);
  $('featuredNote').textContent=c.showcase?'Selected retrospectively for lower error and smaller regions. Full Benchmark includes all issues.':'';
  const report=forecastHighlights(c);
  $('researchFigures').innerHTML=report?[
   [oneDecimal(Math.abs(report.error))+'%',report.error>=0?'lower mean error':'higher mean error'],
   [oneDecimal(Math.abs(report.area))+'%',report.area>=0?'smaller region area':'larger region area'],
   [(100*report.coverage).toFixed(1)+'%','R-ICL empirical coverage'],[report.n,'paired forecast positions']
  ].map(([value,label])=>'<div><strong>'+value+'</strong><span>'+label+'</span></div>').join(''):'<p class="muted">No published paired summary for this case.</p>';
  $('researchScope').textContent=report?report.scope+' · '+report.metric+' · Base coverage '+(100*report.baseCoverage).toFixed(1)+'%.':'';
 }
 bulletin(){
  const {status:s,short,outlook,tendency,refinement,uncertainty}=this.last;
  const c=app.current,track=issuedTrack(c,'corrected'),last=track.at(-1);
  const f=s?.fix,source=s?.source?' Source: '+s.source+'.':'';
  const conditions=f?['The issue-time centre record is '+coordinateText(f)+' at '+utcLabel(f.time)+'.',
   'Observed motion: '+motionText(s.motion)+'.','Maximum sustained wind: '+(s.wind!=null?s.wind+' kt':'unavailable')+'.',
   'Minimum central pressure: '+(s.pressure!=null?s.pressure+' hPa':'unavailable')+'.'].join(' ')+source+
   (s.retrospective?' Observation times serve as an availability proxy in this retrospective replay.':''):'Issue-time observation data are unavailable for this view.';
  const assessment=last?'This window contains '+track.length+' R-ICL centre positions through +'+last.forecastLead+' h.':
   'This view has no single-issue R-ICL track window.';
  const items=[['Current Conditions',conditions],['Track Outlook',short+' '+outlook],['Directional Tendency',tendency],
   ['Model Refinement',refinement],['Predictive Uncertainty',uncertainty+' Cone coverage applies at individual forecast times.'],
   ['Scientific Assessment',assessment+(c.showcase?' The issue was selected retrospectively.':'')+
    ' Research guidance for the cyclone centre.']];
  $('bulletinIssue').textContent=app.current.storm+' · '+(app.current.replay?'Across-issue diagnostic':'Issued '+utcLabel(app.current.issue));
  $('bulletinSections').innerHTML=items.map(([title,body])=>'<section><h3>'+title+'</h3><p>'+safeText(body)+'</p></section>').join('');
 }
}

function attachProbabilityFields(cases,library){
 const paperBearings=new Map(),key=(p,id)=>[p.stormId,id,p.issuedAt,p.forecastLead].join('|');
 for(const c of cases.filter(c=>c.mode==='paper'&&!c.replay))for(const path of c.paths){
  path.points.forEach((p,i)=>paperBearings.set(key(p,path.id),{bearing:localBearing(path.points,i),geometry:forecastMotion(path,c.forecastOrigin,i)}));
 }
 for(const c of cases){
  if(c.replay)continue;
  for(const path of c.paths)path.points.forEach((p,i)=>{
   // Strip derived metadata in imports, then derive it only for a compatible predictor.
   delete p.probability;
   const paper=c.experiment==='paper_raw_coordinates'||(c.experiment==='two_stage_0A_raw_coordinates_v1'&&p.matchedPaperRegions);
   const rolling=c.experiment===rollingExperiment&&c.modelVersion==='TabPFN v3.5';
   const local=(c.experiment==='local_f0_r_icl_v1'||rolling)&&c.modelVersion==='TabPFN v3.5';
   if((!paper&&!local)||!modelNames[path.id])return;
   const field=library?.groups?.[path.id+':'+p.forecastLead];
   const cutoff=Date.parse(p.issuedAt);
   if(!field||!(Date.parse(field.fitEnd)<cutoff))return;
   const canonical=paper?paperBearings.get(key(p,path.id)):null;
   const bearing=canonical?.bearing??localBearing(path.points,i);
   const geometry=canonical?.geometry??forecastMotion(path,c.forecastOrigin,i);
   const motion=library?.motion?.[path.id+':'+p.forecastLead];
   if(bearing==null)return;
   const truth=p.truth?{lat:p.truth[0],lon:p.truth[1]}:null;
   const verifying=truth?fieldCoordinates(p,bearing,truth):null;
   const verification=verifying?{r:verifying[2],density:fieldDensity(field,verifying[0],verifying[1])}:null;
   const profiles={};
   for(const [name,profile] of Object.entries(field.profiles)){
    const cohort=rolling?null:profile.cohorts.filter(row=>Date.parse(row.last)<cutoff).at(-1);
    const regions={};
    for(const [level,q] of Object.entries(cohort?.regions??{})){
     const covered=verification?verification.r<=profile.radius+1e-8&&verification.density>=q.threshold:null;
     regions[level]={...q,covered,level:+level/100,method:'Bounded HPD'};
    }
    profiles[name]={radius:profile.radius,diskMass:profile.diskMass,cohort,regions,verification};
   }
   // Keep the shared grid out of serialized forecast packages.
   const tuning=library.fanTuning?.parameters?.[path.id+':'+p.forecastLead];
   const radii=library.fanTuning?.radii?.[p.forecastLead];
   const coneContext=library.coneContext?.[path.id+':'+p.forecastLead];
   Object.defineProperty(p,'probability',{value:{field,bearing,profiles,geometry,motion,tuning,radii,coneContext,
    rollingHistory:rolling?[]:null,calibrationCutoff:rolling?Date.parse(c.cutoff):null},configurable:true});
  });
 }
 // Built-in fixed-lead archives retain their original issued tangent.
 for(const c of cases.filter(c=>c.replay&&c.mode==='paper'))for(const path of c.paths){
  const source=cases.filter(q=>q.storm===c.storm&&q.mode==='paper'&&!q.replay);
  const map=new Map(source.flatMap(q=>(q.paths.find(item=>item.id===path.id)?.points??[]).map(p=>[key(p,path.id),p])));
  for(const p of path.points){const original=map.get(key(p,path.id));if(original?.probability)Object.defineProperty(p,'probability',{value:original.probability,configurable:true})}
 }
 const history=new Map();
 const rollingCases=cases.filter(c=>c.experiment===rollingExperiment&&!c.replay).sort((a,b)=>Date.parse(a.issue)-Date.parse(b.issue));
 for(const c of rollingCases){
  const fixes=new Map(c.observations.map(o=>[Date.parse(o.time),o]));
  for(const path of c.paths)for(const p of path.points){
   const info=p.probability;
   if(!info?.rollingHistory||!info.geometry)continue;
   const id=[c.stormId,c.mode,c.retrospectiveReplay,path.id,p.forecastLead].join('|');
   const previous=history.get(id)??[];
   info.rollingHistory=previous.slice();
   const fix=fixes.get(Date.parse(p.time)),available=Date.parse(fix?.availableAt);
   const cutoff=info.calibrationCutoff,created=c.retrospectiveReplay?cutoff:Date.parse(c.generatedAt);
   if(available>=Date.parse(p.time)&&created<Date.parse(p.time)){
    previous.push({time:available,point:p,truth:fix});
    history.set(id,previous);
   }
  }
 }
 const earlier=new Map(),paperRecent=new Map();
 const singleIssues=cases.filter(c=>!c.replay&&(c.experiment==='paper_raw_coordinates'||c.experiment===rollingExperiment))
  .sort((a,b)=>Date.parse(a.issue)-Date.parse(b.issue));
 for(const c of singleIssues){
  const paper=c.experiment==='paper_raw_coordinates',cutoff=Date.parse(paper?c.issue:c.cutoff);
  const fixes=new Map(c.observations.map(o=>[Date.parse(o.time),o]));
  for(const path of c.paths){
   const stream=[c.stormId,c.experiment,c.mode,c.retrospectiveReplay,path.id].join('|'),rows=earlier.get(stream)??[];
   for(const p of path.points){
    const info=p.probability;
    if(!info)continue;
    info.coneRecent=recentConeError(rows,cutoff,p.forecastLead);
    if(paper)paperRecent.set(key(p,path.id),info.coneRecent);
    const valid=Date.parse(p.time),fix=fixes.get(valid),time=Date.parse(fix?.availableAt??(paper?fix?.time:null));
    const issued=paper||c.retrospectiveReplay?cutoff:Date.parse(c.generatedAt);
    if(time>=valid&&issued<valid)rows.push({time,valid,lead:p.forecastLead,error:geographicOffset(p,fix)[0]});
   }
   earlier.set(stream,rows);
  }
 }
 for(const c of cases.filter(c=>c.matchedPaperRegions&&!c.replay))for(const path of c.paths)for(const p of path.points){
  if(p.probability)p.probability.coneRecent=paperRecent.get(key(p,path.id))??null;
 }
}
function selectedProfile(p){return p?.probability?.profiles[$('maximumRadius').value||'adaptive']}
function selectedDirectional(p){return getDirectionalProfile(p,$('maximumRadius').value||'adaptive')}
function visibleFanLayers(profile,level){
 const requested=profile?.getCalibrated(level);
 if(!requested)return profile?.modelRegions()??[];
 const available=probabilityLevels.filter(q=>q<level).map(q=>profile.getCalibrated(q)).filter(Boolean);
 const layers=[...(available.length>2?[available[0],available[Math.floor(available.length/2)]]:available),requested];
 return layers.filter((region,index)=>region.rank!==layers[index+1]?.rank);
}
function activePlaybackPoint(c,h){
 const primary=c.paths.find(p=>p.id==='corrected')||c.paths[0];
 return primary?.points.filter(p=>p.h<=h+.001).at(-1);
}
class ConformalRegionRenderer{
 constructor(scene){
  this.group=new THREE.Group();scene.add(this.group);this.fields=[];this.labels=[];this.hovered=null;
 }
 clear(){
  for(const mesh of this.group.children){mesh.material?.uniforms?.grid?.value.dispose()}
  disposeGroup(this.group);
  $('fieldLabels').replaceChildren();this.fields=[];this.labels=[];this.cones=[];this.hovered=null;this.outsideLabel=null;
 }
 position(point,bearing,along,cross,radius=1.005){
  const sin=Math.sin(bearing),cos=Math.cos(bearing);
  return GeoProjection.exp(point.lat,point.lon,along*sin+cross*cos,along*cos-cross*sin,radius);
 }
 load(c,level,h,model,opacity){
  this.clear();
  $('tooltip').style.display='none';
  const mode=$('regionShape').value;
  if(!$('regions').checked)return;
  if(isCone(mode)){this.loadCones(c,mode,level,model);return}
  if(mode==='fan'){this.loadDirectional(c,level,h,model,opacity);return}
  for(const path of c.paths){
   if(!(model==='both'?path.id in modelNames:path.id===model)||!app.ui.visible.has(path.id))continue;
   const p=path.points.find(p=>p.h===h),profile=selectedProfile(p);
   if(!profile)continue;
   const {field,bearing}=p.probability,color=app.ui.colors[path.id];
   const layers=Object.values(profile.regions).filter(q=>q.level<=level);
   const shown=layers.length<=3?layers:[layers[Math.floor((layers.length-1)/3)],layers[Math.floor((layers.length-1)*2/3)],layers.at(-1)];
   const footprint={point:p,bearing,field,profile,id:path.id};
   this.fields.push(footprint);
   if(mode==='field')this.surface(footprint,color,opacity,field.peak);
   if(mode!=='samples'){
    const contours=path.id==='base'&&model==='both'?shown.slice(-1):shown;
    contours.forEach((q,i)=>this.contour(footprint,q,color,i===contours.length-1));
   }
   if($('showSamples').checked)this.samples(footprint,color,false);
  }
 }
 loadCones(c,mode,level,model){
  for(const path of c.paths){
   const id=path.id;
   if(!(id in modelNames)||model!=='both'&&id!==model||!app.ui.visible.has(id))continue;
   const data=forecastCone(c,path,mode,level,$('boundedCone').checked?$('maximumRadius').value:null);
   const geometry=meshForecastCone(data,c.forecastOrigin);
   this.cones.push({id,data,geometry});
  }
  const primary=this.cones.find(cone=>cone.id==='corrected'&&cone.geometry)||this.cones.find(cone=>cone.geometry);
  for(const {id,data,geometry} of this.cones){
   if(!geometry)continue;
   const color=app.ui.colors[id],secondary=id!==primary.id;
   const buffer=values=>new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(values,3));
   if(!secondary){
    const fill=new THREE.Mesh(buffer(geometry.fill),new THREE.MeshBasicMaterial({
     color,transparent:true,opacity:.22,side:THREE.DoubleSide,depthWrite:false
    }));
    fill.renderOrder=4;this.group.add(fill);
   }
   // One boundary mesh; an amber comparison boundary keeps the cyan fill legible.
   const style={color,transparent:true,opacity:secondary?.83:.97,depthWrite:false};
   const material=secondary?new THREE.LineDashedMaterial({...style,dashSize:.004,gapSize:.0028}):new THREE.LineBasicMaterial(style);
   const border=new THREE.LineSegments(buffer(geometry.outline),material);
   border.computeLineDistances();border.renderOrder=6;this.group.add(border);
   if(mode==='ellipse'&&$('localEllipses').checked)for(const region of data.regions){
    const points=Array.from({length:97},(_,i)=>{
     const a=i*TAU/96,r=region.radial(a);
     return this.position(region.point,region.bearing,r*Math.cos(a),r*Math.sin(a),1.0055);
    });
    const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
     new THREE.LineBasicMaterial({color,opacity:.57,transparent:true,depthWrite:false}));
    line.renderOrder=6;this.group.add(line);
   }
  }
  if(primary)for(const point of primary.data.points){
   if(point.forecastLead%12&&point!==primary.data.points.at(-1))continue;
   const label=document.createElement('div'),leader=document.createElement('div');
   label.className='field-label cone-lead';leader.className='map-leader cone-leader';
   label.textContent='+'+point.forecastLead+' h';$('fieldLabels').append(leader,label);
   this.labels.push({node:label,leader,points:[GeoProjection.v(point.lat,point.lon,1.017)],level,preferred:true});
  }
  if(this.cones.length){
   const key=document.createElement('div');key.className='fan-outside cone-key';key.setAttribute('role','status');
   key.textContent=primary?coneModes[mode]+' · '+percent(level)+(mode==='corridorCone'?' cross-track only':' pointwise · cyclone center')+
    (this.cones.filter(cone=>cone.geometry).length>1?' · Base dashed':primary.id==='base'?' · Base':' · R-ICL'):
    coneModes[mode]+' unavailable · see Uncertainty Explorer';
   $('fieldLabels').append(key);this.outsideLabel=key;
  }
 }
 surface({point,bearing,field,profile,id,bands,polarGrid},color,opacity,sharedPeak,geometry=null){
  const {side,extent}=field;
  const directional=Boolean(geometry);
  const pixels=field.bytes??new Uint8Array(side*side*4);
  if(!field.bytes){
   const raw=atob(field.grid);
   for(let i=0;i<side*side;i++){pixels[i*4]=raw.charCodeAt(i*2+1);pixels[i*4+1]=raw.charCodeAt(i*2);pixels[i*4+3]=255}
  }
  const grid=new THREE.DataTexture(pixels,side,side,THREE.RGBAFormat);
  grid.magFilter=grid.minFilter=THREE.LinearFilter;grid.needsUpdate=true;
  if(!geometry){
   geometry=new THREE.PlaneGeometry(2,2,36,36);
   const pos=geometry.attributes.position;
   for(let i=0;i<pos.count;i++){
    const a=pos.getX(i)*profile.radius,b=pos.getY(i)*profile.radius,v=this.position(point,bearing,a,b);
    pos.setXYZ(i,v.x,v.y,v.z);
   }
  }
  const fanUniforms={};
  if(bands){
   const fan=profile.fan;
   const anchor=GeoProjection.v(fan.anchor.lat,fan.anchor.lon);
   const axis=forward(fan.anchor,fan.track,100).addScaledVector(anchor,-Math.cos(100/R)).normalize();
   Object.assign(fanUniforms,{
    fanAnchor:{value:anchor},fanAxis:{value:axis},fanRight:{value:axis.clone().cross(anchor)},
    fanCenter:{value:new THREE.Vector2(fan.center,fan.axis)},
    fanSpreads:{value:new THREE.Vector4(fan.inward,fan.outward,fan.left,fan.right)},
    fanCuts:{value:new THREE.Vector2(bands.length>2?bands[0].region.rank:1e6,bands.length>3?bands[1].region.rank:1e6)},
    activeBand:{value:-1}
   });
   if(polarGrid){
    const {near,far,left,right}=polarGrid.bounds;
    fanUniforms.polarBounds={value:new THREE.Vector4(near,far,left,right)};
   }
  }
  const material=new THREE.ShaderMaterial({
   transparent:true,depthWrite:false,side:THREE.DoubleSide,
   defines:polarGrid?{DIRECTIONAL_BANDS:1,POLAR_GRID:1}:bands?{DIRECTIONAL_BANDS:1}:{},
   uniforms:{grid:{value:grid},tint:{value:new THREE.Color(color)},opacity:{value:opacity*(id==='base'?.38:1)},
    ratio:{value:profile.radius/extent},scale:{value:field.peak/sharedPeak},gridSide:{value:side},
    contrast:{value:directional?3.2:2.15},...fanUniforms},
   vertexShader:`
    varying vec2 coord;
    #ifdef DIRECTIONAL_BANDS
     varying vec3 direction;
    #endif
    void main(){
     coord=uv*2.-1.;
     #ifdef DIRECTIONAL_BANDS
      direction=position;
     #endif
     gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
   fragmentShader:`
    uniform sampler2D grid;uniform vec3 tint;uniform float opacity,ratio,scale,gridSide,contrast;varying vec2 coord;
    #ifdef DIRECTIONAL_BANDS
     varying vec3 direction;
     uniform vec3 fanAnchor,fanAxis,fanRight;
     uniform vec2 fanCenter,fanCuts;
     uniform vec4 fanSpreads;
     uniform float activeBand;
    #endif
    #ifdef POLAR_GRID
     uniform vec4 polarBounds;
    #endif
    void main(){
     float r=length(coord);if(r>1.)discard;
     vec2 uv=(coord*ratio*.5+.5)*(gridSide-1.)/gridSide+.5/gridSide;
     vec2 packed=texture2D(grid,uv).rg;float d=dot(packed,vec2(256./257.,1./257.));
     float intensity=clamp(d*scale,0.,1.);
     float boundary=1.-smoothstep(1.-max(fwidth(r),.006),1.,r);
     vec3 glow=mix(tint,vec3(.92,1.,1.),pow(intensity,3.)*.55);
     float alpha=opacity*pow(intensity,contrast);
     #ifdef DIRECTIONAL_BANDS
      vec3 unit=normalize(direction);
      float rKm=${R.toFixed(4)}*atan(length(cross(fanAnchor,unit)),dot(fanAnchor,unit));
      float angle=atan(dot(unit,fanRight),dot(unit,fanAxis));
      float dr=rKm-fanCenter.x,da=angle-fanCenter.y;
      float rank=max(dr<0.?-dr/fanSpreads.x:dr/fanSpreads.y,da<0.?-da/fanSpreads.z:da/fanSpreads.w);
      float band=(rank>fanCuts.x?1.:0.)+(rank>fanCuts.y?1.:0.);
      alpha=opacity*(pow(intensity,contrast)*(.98-.17*band)+(.10-.033*band));
      float segmentIndex=band;
      #ifdef POLAR_GRID
       float row=clamp(floor(3.*(rKm-polarBounds.x)/(polarBounds.y-polarBounds.x)),0.,2.);
       float column=clamp(floor(3.*(angle-polarBounds.z)/(polarBounds.w-polarBounds.z)),0.,2.);
       segmentIndex=3.*row+column;
       alpha=opacity*(pow(intensity,contrast)*.87+.06+.027*mod(row+column,2.));
      #endif
      if(abs(segmentIndex-activeBand)<.1){alpha=min(.95,alpha+.24);glow=mix(glow,vec3(.91,1.,1.),.24);}
     #endif
     gl_FragColor=vec4(glow,alpha*boundary);
     #include <colorspace_fragment>
    }`
  });
  const mesh=new THREE.Mesh(geometry,material);mesh.renderOrder=id==='base'?3:4;this.group.add(mesh);
  return material;
 }
 contour({point,bearing,id,profile},region,color,outer){
  let anchor=null;
  for(const line of region.lines){
   const vectors=line.map(([a,b])=>this.position(point,bearing,a,b,1.0065));
   const material=id==='base'?new THREE.LineDashedMaterial({color,transparent:true,opacity:.72,depthWrite:false,dashSize:.0021,gapSize:.0015}):
    new THREE.LineBasicMaterial({color:outer?color:'#aef3ff',transparent:true,opacity:outer?.97:.7,depthWrite:false});
   const outline=new THREE.Line(new THREE.BufferGeometry().setFromPoints(vectors),material);
   outline.computeLineDistances();outline.renderOrder=6;this.group.add(outline);
   if(!anchor||vectors.length>anchor.length)anchor=vectors;
  }
  if(anchor&&id==='corrected'){
   const node=document.createElement('div');node.className='field-label';node.textContent=percent(region.level);
   $('fieldLabels').append(node);this.labels.push({node,points:anchor,level:region.level,radius:profile.radius});
  }
 }
 loadDirectional(c,level,h,model,opacity){
  const entries=[];
  for(const path of c.paths){
   if(!(model==='both'?path.id in modelNames:path.id===model)||!app.ui.visible.has(path.id))continue;
   const point=path.points.find(p=>p.h===h),profile=selectedDirectional(point);
   if(!profile)continue;
   const chosen=visibleFanLayers(profile,level),region=chosen.at(-1);
   if(!region||region.area<=0)continue;
   const {fan}=profile;
   profile.texture??=fanTexture(fan);
   entries.push({point,bearing:fan.bearing,field:profile.texture,profile,id:path.id,region,chosen,bands:fanProbabilityBands(chosen)});
  }
  const sharedPeak=Math.max(...entries.map(e=>e.field.peak));
  for(const entry of entries){
   const {profile,id,region,chosen,bands}=entry,fan=profile.fan;
   const color=app.ui.colors[id],secondary=id==='base'&&entries.some(e=>e.id==='corrected');
   this.fields.push(entry);
   if(!secondary&&$('probabilityLabels').value==='grid')entry.polarGrid=fanPolarGrid(fan,region);
   const surface=this.fanMesh(entry);
   if(surface)entry.material=this.surface(entry,color,secondary?0:opacity*1.22,sharedPeak,surface);
   if(!secondary){
    this.fanAnchor(fan,region,color);
    this.fanMassLabels(entry);
   }
   const contours=entry.polarGrid?[region,...entry.polarGrid.cells.map(cell=>cell.region)]:
    secondary?chosen.slice(-1):chosen.toReversed();
   contours.forEach((q,i)=>this.fanOutline(entry,q,color,i===0));
   if($('showSamples').checked&&!secondary)this.samples(entry,color,false);
  }
 }
 fanMesh({point,bearing,profile,region}){
  const fan=profile.fan,positions=[],uvs=[];
  const vertex=(theta,r)=>{
   const geo=forward(fan.anchor,fan.track+theta,r,1.005);
   const [a,b]=fieldCoordinates(point,bearing,fromVector(geo.clone().normalize()));
   positions.push(geo.x,geo.y,geo.z);
   uvs.push(a/(2*profile.radius)+.5,b/(2*profile.radius)+.5);
  };
  const rows=12;
  for(let i=1;i<region.slices.length;i++){
   const a=region.slices[i-1],b=region.slices[i];
   if(!a.radii||!b.radii)continue;
   const r=(slice,j)=>slice.radii[0]+(slice.radii[1]-slice.radii[0])*j/rows;
   for(let j=0;j<rows;j++){
    vertex(a.theta,r(a,j));vertex(b.theta,r(b,j));vertex(b.theta,r(b,j+1));
    vertex(a.theta,r(a,j));vertex(b.theta,r(b,j+1));vertex(a.theta,r(a,j+1));
   }
  }
  if(!positions.length)return null;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  return geometry;
 }
 fanOutline({profile,id},region,color,outer){
  const fan=profile.fan,near=[],far=[];
  const rankColor=outer?color:id==='base'?'#ffd0a2':'#a6eefe';
  const dashed=id==='base';
  const add=(points,material)=>{
   if(points.length<2)return;
   const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),material);
   line.computeLineDistances();line.renderOrder=6;this.group.add(line);
  };
  const drawSegment=()=>{
   if(far.length<2){near.length=0;far.length=0;return}
   const outline=[...far,...near.toReversed(),far[0]];
   add(outline,dashed?new THREE.LineDashedMaterial({color:rankColor,transparent:true,opacity:outer?.9:.75,depthWrite:false,
    dashSize:.0018,gapSize:.0011}):new THREE.LineBasicMaterial({color:rankColor,transparent:true,opacity:outer?1:.84,depthWrite:false}));
   near.length=0;far.length=0;
  };
  for(const slice of region.slices){
   if(!slice.radii){drawSegment();continue}
   const az=fan.track+slice.theta;
   near.push(forward(fan.anchor,az,slice.radii[0],1.0065));
   far.push(forward(fan.anchor,az,slice.radii[1],1.0065));
  }
  drawSegment();
 }
 fanMassLabels({profile,id,bands,polarGrid}){
  const cumulative=$('probabilityLabels').value==='cumulative';
  const color=app.ui.colors[id];
  const partitions=polarGrid?.cells??bands.slice(0,-1);
  for(const [index,band] of partitions.entries()){
   if(band.area===0)continue;
   const node=document.createElement('div');
   node.className=polarGrid?'fan-mass-label polar-cell-label':'fan-mass-label';
   node.style.color=index===0?'#ecfcff':color;
   node.textContent=formatProbabilityMass(cumulative?band.cumulativeMass:band.mass);
   $('fieldLabels').append(node);
   this.labels.push({node,points:fanLabelPoints(profile.fan,band),level:band.region.level??.95,inside:true});
  }
  const band=bands.at(-1),node=document.createElement('div');
  node.className='fan-outside';
  node.textContent='Outside fan · '+formatProbabilityMass(band.mass);
  node.title=this.fanTooltip(id,band);
  $('fieldLabels').append(node);this.outsideLabel=node;
 }
 fanAnchor(fan,region,color){
  const at=GeoProjection.v(fan.anchor.lat,fan.anchor.lon,1.01);
  const ring=new THREE.Mesh(new THREE.RingGeometry(.0028,.0037,32),new THREE.MeshBasicMaterial({color:'#c7edf3',side:THREE.DoubleSide,depthWrite:false}));
  ring.position.copy(at);ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),at.clone().normalize());
  ring.renderOrder=10;this.group.add(ring);
  const node=document.createElement('div');node.className='field-label fan-anchor';node.textContent='Fan anchor · +'+fan.anchor.forecastLead+' h';
  $('fieldLabels').append(node);this.labels.push({node,points:[at],level:0,preferred:true});
  const valid=region.slices.filter(s=>s.radii);
  for(const end of [valid[0],valid.at(-1)]){
   if(!end)continue;
   const points=Array.from({length:13},(_,i)=>forward(fan.anchor,fan.track+end.theta,end.radii[0]*i/12,1.0063));
   const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineDashedMaterial({
    color,transparent:true,opacity:.42,dashSize:.0016,gapSize:.0012,depthWrite:false
   }));
   line.computeLineDistances();line.renderOrder=5;this.group.add(line);
  }
 }
 samples({point,bearing,field,profile,id,region},color,standalone){
  const points=[];
  for(const [i,[a,b]] of field.samples.entries()){
   if(!(standalone||i%3===0)||Math.hypot(a,b)>profile.radius)continue;
   const v=this.position(point,bearing,a,b,1.006);
   if(region&&directionalScore(profile.fan,fromVector(v.clone().normalize()))>region.rank)continue;
   points.push(v);
  }
  if(!points.length)return;
  const geometry=new THREE.BufferGeometry().setFromPoints(points);
  const material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,
   uniforms:{tint:{value:new THREE.Color(color)},opacity:{value:standalone?.54:id==='base'?.15:.29},size:{value:Math.min(devicePixelRatio,1.8)*(standalone?4:3)}},
   vertexShader:`uniform float size;void main(){gl_PointSize=size;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`uniform vec3 tint;uniform float opacity;void main(){float r=length(gl_PointCoord-.5)*2.;if(r>1.)discard;gl_FragColor=vec4(tint,opacity*(1.-smoothstep(.32,1.,r)));
   #include <colorspace_fragment>
   }`
  });
  const cloud=new THREE.Points(geometry,material);cloud.renderOrder=5;this.group.add(cloud);
 }
 hover(ray){
  const position=ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(),1.005),new THREE.Vector3());
  if(!position||!this.fields.length){this.clearHover();return ''}
  const target=fromVector(position.normalize());
  if(this.fields[0].bands){
   for(const entry of this.fields.toReversed()){
    const fan=entry.profile.fan;
    let index=fanBandAt(fan,entry.bands,target),band=entry.bands[index];
    if(!band.region)continue;
    if(entry.polarGrid){
     index=fanGridCellAt(fan,entry.polarGrid,target);
     band=entry.polarGrid.cells[index];
    }
    if(this.hovered?.entry!==entry||this.hovered.index!==index){
     this.clearHover();
     if(entry.material)entry.material.uniforms.activeBand.value=index;
     this.hovered={entry,index};
    }
    return this.fanTooltip(entry.id,band);
   }
   this.clearHover();
   return '';
  }
  return this.fields.flatMap(({point,bearing,field,profile,id})=>{
   const [a,b,r]=fieldCoordinates(point,bearing,target);
   if(r>profile.radius)return [];
   const cell=2*field.extent/(field.side-1);
   // Numerical integral of f over the hovered cell intersected with the active disk.
   const x=Math.round(a/cell)*cell,y=Math.round(b/cell)*cell;
   let mass=0;
   for(const dx of [-1/3,0,1/3])for(const dy of [-1/3,0,1/3]){
    const at=x+dx*cell,ct=y+dy*cell;
    if(Math.hypot(at,ct)>profile.radius)continue;
    mass+=fieldDensity(field,at,ct)*cell**2/9;
   }
   return [modelNames[id]+' · '+(100*mass).toFixed(3)+'% in ≈'+Math.round(cell)+' km cell'];
  }).join('\n');
 }
 fanTooltip(id,band){
  return modelNames[id]+' · '+band.name+'\nProbability Mass '+formatProbabilityMass(band.mass)+'\nArea '+formatFanArea(band.area);
 }
 clearHover(){
  const material=this.hovered?.entry.material;
  if(material)material.uniforms.activeBand.value=-1;
  this.hovered=null;
 }
 updateLabels(camera,occupied,bounds,overlap){
  if(this.outsideLabel){
   const node=this.outsideLabel,x=bounds.left+10,y=bounds.bottom-34;
   node.hidden=x+node.offsetWidth>bounds.right||y<bounds.top;
   node.style.left=x+'px';node.style.top=y+'px';
   if(!node.hidden)occupied.push({x,y,w:node.offsetWidth,h:node.offsetHeight});
  }
  for(const {node,leader,points,level,preferred,inside} of this.labels){
   // Pick a boundary location in a distinct screen direction for each level.
   const side=level<=.1?-.95:level<=.2?-.38:level<=.3?.22:level<=.5?.70:1.02;
   let best=null;
   const w=node.offsetWidth||node.textContent.length*7+16,h=node.offsetHeight||24;
   for(const [index,vector] of points.entries()){
    if(vector.dot(camera.position.clone().sub(vector))<=0)continue;
    const p=vector.clone().project(camera),score=inside?p.x+p.y*.20-index*.018:p.x+p.y*side+(preferred&&index===0?5:0);
    const x=(p.x+1)*innerWidth/2,y=(1-p.y)*innerHeight/2;
    if(p.z>=1||best&&score<=best.score)continue;
    const placements=leader?[12,26,44,65,87].flatMap(d=>[
     [x+d,y-h-d/2],[x-w-d,y-h-d/2],[x-w/2,y-h-d],
     [x-w-d,y+d/2],[x+d,y+d/2],[x-w/2,y+d]
    ]):inside?[[x-w/2,y-h/2]]:[[x+7,y-10],[x-w-7,y-10],[x+7,y-h-5],[x+7,y+8]];
    const candidate=placements.map(([x,y])=>({x,y,w,h,score}))
     .find(r=>r.x>=bounds.left&&r.x+w<=bounds.right&&r.y>=bounds.top&&r.y+h<=bounds.bottom&&!occupied.some(o=>overlap(r,o)));
    if(candidate)best={...candidate,anchorX:x,anchorY:y};
   }
   node.hidden=!best;
   if(best){occupied.push(best);node.style.left=best.x+'px';node.style.top=best.y+'px'}
   if(leader){
    leader.hidden=!best;
    if(best){
     const {x,y,anchorX,anchorY}=best,dx=Math.max(x,Math.min(x+w,anchorX))-anchorX,dy=Math.max(y,Math.min(y+h,anchorY))-anchorY;
     leader.style.left=anchorX+'px';leader.style.top=anchorY+'px';leader.style.width=Math.hypot(dx,dy)+'px';
     leader.style.transform='rotate('+Math.atan2(dy,dx)+'rad)';
    }
   }
  }
 }
}
class WindRadiusRenderer{constructor(scene){this.group=new THREE.Group();scene.add(this.group);this.key=''}load(p,data,enabled){let key=JSON.stringify([p,data,enabled]);if(key===this.key)return;this.key=key;disposeGroup(this.group);if(!enabled||!data)return;for(let [i,item] of Object.entries(data)){let radii=typeof item==='number'?[item,item,item,item]:item.quadrantsKm||[item.NE,item.SE,item.SW,item.NW];if(radii.some(r=>!Number.isFinite(r)||r<0))continue;let pts=[];for(let j=0;j<=128;j++){let t=j/128*Math.PI*2,r=radii[Math.min(3,Math.floor(j%128/32))];pts.push(GeoProjection.exp(p.lat,p.lon,r*Math.sin(t),r*Math.cos(t),1.006))}this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:({'7':'#deb96a','10':'#eb8c65','12':'#dd7197'})[i]||'#bda1d9',transparent:true,opacity:.65})))}}destroy(){disposeGroup(this.group)}}
class CameraController{constructor(manager){this.camera=manager.camera;this.controls=new OrbitControls(this.camera,manager.renderer.domElement);this.controls.enableDamping=true;this.controls.dampingFactor=.07;this.controls.minDistance=.06;this.controls.maxDistance=5;this.controls.zoomSpeed=.6;this.controls.addEventListener('start',()=>this.tween=null);this.camera.position.copy(GeoProjection.v(25,128,2));this.controls.target.copy(GeoProjection.v(25,128,.8));this.controls.update()}fit(c,visible){
 const start=Date.parse(c.replay?c.validFrom:c.issue),end=Date.parse(c.validUntil),points=c.paths.filter(p=>visible.has(p.id)).flatMap(p=>p.points).concat(c.observations.filter(o=>Date.parse(o.time)>=start&&Date.parse(o.time)<=end));
 if(!c.replay&&c.forecastOrigin)points.push(c.forecastOrigin);
 if(!points.length)return;const cones=$('regions').checked&&isCone($('regionShape').value)?app.region.cones:[];
 const vectors=points.map(p=>GeoProjection.v(p.lat,p.lon));
 for(const entry of cones)vectors.push(...(entry.geometry?.bounds??[]));
 const center=vectors.reduce((v,p)=>v.add(p),new THREE.Vector3()).normalize(),radius=Math.max(.04,...vectors.map(v=>v.distanceTo(center))),width=Math.max(.27,(innerWidth-680)/innerWidth),height=Math.max(.4,(innerHeight-410)/innerHeight),fov=this.camera.fov*Math.PI/180;
 const overlayRadius=$('regions').checked&&!isCone($('regionShape').value)?Math.max(0,...c.paths.filter(path=>visible.has(path.id)).map(path=>selectedProfile(path.points.at(-1))?.radius||0))/R:0;
 const distance=THREE.MathUtils.clamp((radius+overlayRadius*.23)/Math.tan(fov/2)/Math.min(width*this.camera.aspect,height)*1.1,.23,2.3),target=center.clone().multiplyScalar(.997),north=new THREE.Vector3(0,1,0).addScaledVector(center,-center.y).normalize();
 this.camera.up.copy(north);const position=center.clone().multiplyScalar(1+distance);
 this.tween={from:this.camera.position.clone(),to:position,old:this.controls.target.clone(),target,t:0};this.mode='fitted';
}
go(mode,p){let target=GeoProjection.v(p.lat,p.lon),north=GeoProjection.v(Math.min(85,p.lat+15),p.lon).sub(target).normalize();let config={overview:[3.9,0],regional:[2.05,.8],close:[1.22,.99],top:[1.58,.97]}[mode]||[1.8,.8];let pos=target.clone().multiplyScalar(config[0]);if(mode==='close')pos.addScaledVector(north,-.13);this.camera.up.copy(north);this.tween={from:this.camera.position.clone(),to:pos,old:this.controls.target.clone(),target:target.multiplyScalar(config[1]),t:0};this.mode=mode}update(dt){if(this.tween){let q=this.tween;q.t=Math.min(1,q.t+dt*.8);let f=q.t*q.t*(3-2*q.t);this.camera.position.lerpVectors(q.from,q.to,f);this.controls.target.lerpVectors(q.old,q.target,f);if(q.t===1)this.tween=null}if(this.camera.position.length()<1.035)this.camera.position.setLength(1.035);this.controls.update()}destroy(){this.controls.dispose()}}
class TimelineController{
 constructor(){this.h=0;this.play=false;this.max=72;$('play').onclick=()=>{if(this.h>=this.max)this.h=0;this.play=!this.play;this.render();app.changed()};$('resetTime').onclick=()=>{this.h=0;this.play=false;this.render();app.changed()};$('time').oninput=e=>{this.h=this.stops.reduce((a,b)=>Math.abs(b-+e.target.value)<Math.abs(a-+e.target.value)?b:a);this.play=false;this.render();app.changed()}}
 set(c){this.stops=[...new Set([0,...c.paths.flatMap(p=>p.points.map(p=>p.h))])].sort((a,b)=>a-b);this.max=this.stops.at(-1);this.h=!c.replay&&app?.ui?.view==='later'&&c.verifiedModelTimes?.length?(Date.parse(c.verifiedModelTimes.at(-1))-Date.parse(c.issue))/3600000:this.max;this.play=false;$('time').max=this.max;$('time').setAttribute('aria-label','Valid time in archived forecast');const ticks=this.stops.filter((h,i,a)=>a.length<=5||i%Math.ceil((a.length-1)/4)===0||i===a.length-1);$('ticks').innerHTML=ticks.map(h=>`<span style="position:absolute;left:${h/(this.max||1)*100}%;transform:translateX(${h===0?'0':h===this.max?'-100':'-50'}%)">${c.replay?new Date(Date.parse(c.issue)+h*3600000).toISOString().slice(5,16).replace('T',' '):'+'+Math.round(h)+' h'}</span>`).join('');this.render()}
 render(){const shown=this.stops.filter(h=>h<=this.h+.001).at(-1)??0;$('time').value=this.h;$('play').textContent=this.play?'Ⅱ':'▶';$('leadBadge').textContent=app?.current?.replay?`Rolling ${app.current.rollingLead} h forecasts`:shown===0?'Known origin · +0 h':`Forecast +${shown} h`;$('clock').textContent=new Date(Date.parse(app.current.issue)+shown*3600000).toISOString().slice(0,16).replace('T',' ')+' UTC';$('forecastClockScope').textContent=app.current.experiment===rollingExperiment?(app.current.retrospectiveReplay?'REPLAY CYCLE · UTC':'LOCAL FORECAST · UTC'):'ARCHIVED FORECAST · UTC'}
 update(dt){if(this.play){this.h=Math.min(this.max,this.h+dt*+$('speed').value);if(this.h>=this.max)this.play=false;this.render();app.changed(false)}}destroy(){}
}
class DataAdapter{static normalize(cases){if(!Array.isArray(cases)){let d=cases;if(d.paths){cases=[d];return this.normalize(cases)}cases=[{storm:d.storm.name,issue:d.storm.issueTime,branch:'Imported research data',observations:d.observations||[],paths:Object.entries(Object.groupBy?Object.groupBy(d.forecasts,p=>p.model):d.forecasts.reduce((a,p)=>((a[p.model]??=[]).push(p),a),{})).map(([id,ps])=>({id:id==='tabpfn_baseline'?'base':id==='residual_corrected'?'corrected':id,label:id,points:ps.map(p=>({...p,h:p.horizonHours,regions:p.conformalRegion?[{...p.conformalRegion}]:[]}))}))}]}for(let c of cases){c.mode??='paper';c.experiment??='imported';c.stormId??=c.storm;c.branch??='Imported local experiment';if(!c.storm||!Number.isFinite(Date.parse(c.issue)))throw Error('Invalid storm or issue time');for(let path of c.paths){path.points.sort((a,b)=>a.h-b.h);for(let p of path.points){p.time??=new Date(Date.parse(c.issue)+p.h*3600000).toISOString();p.issuedAt??=c.issue;p.forecastLead??=p.h;if(!Number.isFinite(p.lat)||Math.abs(p.lat)>90||!Number.isFinite(p.lon)||!Number.isFinite(p.h)||p.h<0)throw Error('Invalid coordinates or horizon');p.lon=((p.lon+180)%360+360)%360-180;for(let q of p.regions||[]){if(!Number.isFinite(q.level)||q.level<=0||q.level>=1)throw Error('Region level must be between 0 and 1');if(q.polygon){if(q.polygon.length<3||q.polygon.some(v=>v.length!==2||!v.every(Number.isFinite)||Math.abs(v[1])>90))throw Error('Invalid region polygon');continue;}if(q.semiMajorKm){let t=(90-(q.bearingDegrees||0))*Math.PI/180,a=q.semiMajorKm,b=q.semiMinorKm;q.sigma=[a*a*Math.cos(t)**2+b*b*Math.sin(t)**2,(a*a-b*b)*Math.cos(t)*Math.sin(t),a*a*Math.sin(t)**2+b*b*Math.cos(t)**2];q.hi=1;q.lo=0}if(!q.sigma||q.sigma[0]<=0||q.sigma[0]*q.sigma[2]-q.sigma[1]**2<=0)throw Error('Region covariance must be positive definite')}}}c.observations=(c.observations||[]).map(o=>({...o,time:o.time||o.valid_at_utc})).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));for(let path of c.paths)for(let p of path.points){if(!p.truth){let t=Date.parse(p.time||c.issue)+(!p.time?p.h*3600000:0),o=c.observations.find(o=>Date.parse(o.time)===t);if(o)p.truth=[o.lat,o.lon]}}c.validFrom??=c.paths.flatMap(p=>p.points.map(p=>p.time)).sort()[0];c.validUntil??=c.paths.flatMap(p=>p.points.map(p=>p.time)).sort().at(-1);c.observedFrom??=c.observations[0]?.time||'Unavailable';c.observedUntil??=c.observations.at(-1)?.time||'Unavailable';}return cases}}
class PerformanceCharts {
 static number(value,digits=2){return value==null?'N/A':value.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits})}
 static change(value){return value==null?'N/A':`${value<0?'−':'+'}${Math.abs(value).toFixed(2)}%`}
 static plot(rows,selected,changes=false,refit=false){
  const W=720,H=300,left=62,right=22,top=22,bottom=changes?54:64,width=W-left-right,height=H-top-bottom;
  const x=h=>left+(h-6)/66*width;
  let lo=0,hi;
  if(changes){lo=Math.min(0,...rows.map(r=>r.reduction))*1.18;hi=Math.max(0,...rows.map(r=>r.reduction))*1.18;if(hi-lo<1){lo=-1;hi=1}}
  else hi=Math.max(1,...rows.flatMap(r=>[r.base,r.feedback]))*1.14;
  const y=v=>top+(hi-v)/(hi-lo)*height;
  let out=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${changes?'Percentage error reduction':'Mean forecast error in kilometers'} by forecast lead"><text x="${left}" y="14" fill="#96b2c5" font-size="13">${changes?'Error reduction · %':'Position error · km'}</text>`;
  for(let i=0;i<=4;i++){const value=lo+(hi-lo)*i/4,yy=y(value);out+=`<line x1="${left}" x2="${W-right}" y1="${yy}" y2="${yy}" stroke="#8cbed51c"/><text x="${left-10}" y="${yy+4}" text-anchor="end" fill="#a9c3d3" font-size="13">${changes?value.toFixed(0):Math.round(value)}</text>`}
  if(changes)out+=`<line x1="${left}" x2="${W-right}" y1="${y(0)}" y2="${y(0)}" stroke="#c3d7e4" stroke-width="1.3"/>`;
  if(!changes)for(const [field,color] of [['base',COL.base],['feedback',COL.corrected]]){
   // Connect only adjacent stored leads, leaving gaps if a lead is absent.
   const chunks=[];let chunk=[];
   for(const row of rows){if(!refit&&chunk.length&&row.lead-chunk.at(-1).lead>6){chunks.push(chunk);chunk=[]}chunk.push(row)}chunks.push(chunk);
   for(const points of chunks)out+=`<polyline points="${points.map(r=>`${x(r.lead)},${y(r[field])}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3"/>`;
  }
  for(const row of rows){
   const xx=x(row.lead),active=row.lead===selected,color=row.reduction>=0?COL.corrected:'#efad8e';
   out+=`<g data-performance-lead="${row.lead}" role="button" tabindex="0" aria-label="Inspect ${row.lead} hour lead, ${row.n} paired forecasts, ${this.change(row.reduction)} error reduction"><title>+${row.lead} h · N=${row.n} · Base ${this.number(row.base)} km · R-ICL ${this.number(row.feedback)} km · ${this.change(row.reduction)}</title>`;
   if(changes){const yy=y(row.reduction),zero=y(0),barWidth=27;out+=`<rect x="${xx-barWidth/2}" y="${Math.min(yy,zero)}" width="${barWidth}" height="${Math.max(1,Math.abs(yy-zero))}" rx="3" fill="${color}" opacity="${active?1:.78}" stroke="${active?'#eaf4ff':'none'}" stroke-width="2"/>`}
   else{
    if(active)out+=`<line x1="${xx}" x2="${xx}" y1="${top}" y2="${H-bottom}" stroke="#afd8e3" stroke-dasharray="4 4" opacity=".5"/>`;
    for(const [field,color] of [['base',COL.base],['feedback',COL.corrected]])out+=`<circle cx="${xx}" cy="${y(row[field])}" r="${active?6:4.5}" fill="${color}" stroke="#071522" stroke-width="1.5"/>`;
   }
   out+=`<rect x="${xx-18}" y="${top}" width="36" height="${height}" fill="transparent"/><text x="${xx}" y="${H-bottom+22}" text-anchor="middle" fill="${active?'#eaf4ff':'#adc6d5'}" font-size="14">${row.lead}</text>`;
   if(!changes)out+=`<text x="${xx}" y="${H-bottom+40}" text-anchor="middle" fill="#8eaabc" font-size="12">N=${row.n}</text>`;
   out+='</g>';
  }
  return out+`<text x="${left+width/2}" y="${H-5}" text-anchor="middle" fill="#a9c3d3" font-size="13">Forecast lead · hours</text></svg>`;
 }
 static render(data,selected){
  const num=(v,d=2)=>this.number(v,d),change=v=>this.change(v);
  if(!data.n){$('performanceCards').textContent='No paired forecasts in this evaluation cohort.';for(const id of ['performanceErrors','performanceChanges','performanceRows','performanceDetail','performanceScope'])$(id).replaceChildren();return}
  const sign=data.reduction>=0?'good':'bad';
  $('performanceCards').innerHTML=`<div><span>Mean error · available leads</span><strong><i style="color:${COL.base}">${num(data.base)}</i> → <i style="color:${COL.corrected}">${num(data.feedback)}</i><small> km</small></strong></div><div><span>Overall error reduction</span><strong class="${sign}">${change(data.reduction)}</strong><small>Paired mean across available leads</small></div><div><span>Evaluation sample</span><strong>${data.n}<small> paired predictions</small></strong><small>${data.issues} original issue times · ${data.strategy==='refit'?'TabPFN rolling refits':'paper experiment'}</small></div>`;
  $('performanceErrors').innerHTML=this.plot(data.leads,selected,false,data.strategy==='refit');
  $('performanceChanges').innerHTML=this.plot(data.leads,selected,true);
  $('performanceRows').innerHTML=data.leads.map(row=>`<tr class="${row.lead===selected?'selected':''}"><th scope="row"><button type="button" data-performance-lead="${row.lead}" aria-pressed="${row.lead===selected}">+${row.lead} h</button></th><td>${row.n}</td><td>${num(row.base)}</td><td>${num(row.feedback)}</td><td class="${row.reduction>=0?'good':'bad'}">${change(row.reduction)}</td></tr>`).join('');
  const improved=data.leads.filter(row=>row.reduction>0).length;
  $('performanceScope').textContent=`Lower mean error at ${improved} of ${data.leads.length} archived leads. Each lead uses its own paired sample; N can decrease at longer leads. Targets from different issues may overlap. These are descriptive archived results, not independent trials or a guarantee for new storms.`;
  const row=data.leads.find(row=>row.lead===selected)||data.leads.at(-1),fmt=t=>t.slice(0,16).replace('T',' ')+' UTC';
  $('performanceDetail').innerHTML=`<div class="eyebrow">SELECTED FORECAST LEAD</div><h3>+${row.lead} h across ${row.issues} issues</h3><div class="performance-lead-gain ${row.reduction>=0?'good':'bad'}">${change(row.reduction)}</div><p>${row.reduction>=0?'Lower':'Higher'} paired mean error with R-ICL.</p><dl><div><dt>Base</dt><dd>${num(row.base)} km</dd></div><div><dt>R-ICL</dt><dd>${num(row.feedback)} km</dd></div><div><dt>Paired N</dt><dd>${row.n}</dd></div><div><dt>Improved positions</dt><dd>${row.improved} / ${row.n}</dd></div></dl><p class="muted">Valid ${fmt(row.validFrom)} – ${fmt(row.validUntil)}.</p><button type="button" data-inspect-lead="${row.lead}">Inspect +${row.lead} h on map</button><p class="muted">The diagnostic map shows one fixed-lead endpoint from each issue. Dots from different issues are separate forecasts.</p>`;
 }
 static fanPairs(cases){
  const byLead=new Map();
  for(const c of cases){
   const base=c.paths.find(path=>path.id==='base'),corrected=c.paths.find(path=>path.id==='corrected');
   const index=new Map((corrected?.points??[]).map(p=>[[p.issuedAt,p.time,p.forecastLead].join('|'),p]));
   for(const p of base?.points??[]){
    const q=index.get([p.issuedAt,p.time,p.forecastLead].join('|'));
    if(!p.truth||!q?.truth||p.truth.some((v,i)=>q.truth[i]!==v)||!p.probability||!q.probability)continue;
    const pairs=byLead.get(p.forecastLead)??[];
    pairs.push([p,q]);byLead.set(p.forecastLead,pairs);
   }
  }
  return byLead;
 }
 static fanSummary(pairs,presets,nominal=false){
  const available=pairs.flatMap(pair=>{
   const profiles=presets.map(preset=>pair.map(p=>getDirectionalProfile(p,preset)));
   return profiles.every(row=>row.every(Boolean))?[profiles]:[];
  });
  return presets.map((preset,i)=>{
   const rows=available.map(profiles=>profiles[i]);
   if(!rows.length)return null;
   const summarize=arm=>{
    const regions=rows.map(row=>row[arm].maximumRegion());
    const mean=property=>regions.reduce((sum,q)=>sum+Number(q[property]),0)/regions.length;
    const radialCoverage=100*rows.filter(row=>row[arm].verification.r<=row[arm].radius).length/rows.length;
    return {mass:100*mean('mass'),area:mean('area'),coverage:100*mean('covered'),radialCoverage};
   };
   const comparable=nominal?rows.map(row=>row.map(profile=>profile.getCalibrated(.5))).filter(row=>row.every(Boolean)):[];
   return {preset,radius:rows[0][0].radius,n:rows.length,base:summarize(0),corrected:summarize(1),calibratedN:comparable.length};
  }).filter(Boolean);
 }
 static fanPlot(rows,{xKey,yKey,xLabel,yLabel,unit,xFormat=Math.round}){
  if(!rows.length)return '<p class="muted">No common verified fans in this cohort.</p>';
  const W=540,H=230,left=60,right=22,top=25,bottom=43;
  const xValues=rows.flatMap(row=>['base','corrected'].map(id=>xKey==='area'?row[id].area:row[xKey]));
  const lo=Math.min(...xValues),hi=Math.max(...xValues),max=hi===lo?hi+1:hi;
  const x=v=>left+(v-lo)/(max-lo)*(W-left-right);
  const y=v=>top+(100-v)/100*(H-top-bottom);
  let out=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${yLabel} by ${xLabel}">`;
  for(const tick of [0,25,50,75,100])out+=`<text x="${left-8}" y="${y(tick)+4}" text-anchor="end" fill="#adc6d5" font-size="12">${tick}%</text><line x1="${left}" x2="${W-right}" y1="${y(tick)}" y2="${y(tick)}" stroke="#8cbed52d"/>`;
  const ticks=xKey==='area'?(lo===hi?[lo]:[lo,(lo+hi)/2,hi]):[...new Set(xValues)];
  for(const tick of ticks)out+=`<text x="${x(tick)}" y="${H-22}" text-anchor="middle" fill="#adc6d5" font-size="12">${xFormat(tick)}</text>`;
  for(const id of ['base','corrected']){
   const points=rows.map(row=>({x:x(xKey==='area'?row[id].area:row[xKey]),y:y(row[id][yKey]),value:row[id][yKey],n:row.n}));
   out+=`<polyline points="${points.map(p=>[p.x,p.y].join(',')).join(' ')}" fill="none" stroke="${COL[id]}" stroke-width="2"/>`;
   for(const p of points)out+=`<circle cx="${p.x}" cy="${p.y}" r="4" fill="${COL[id]}"><title>${modelNames[id]} · ${p.value.toFixed(1)}% · N=${p.n}</title></circle>`;
  }
  return out+`<text x="${left}" y="14" fill="#adc6d5" font-size="12">${yLabel}</text><text x="${(left+W-right)/2}" y="${H-4}" text-anchor="middle" fill="#adc6d5" font-size="12">${xLabel} · ${unit}</text></svg>`;
 }
}

class UIController{constructor(){
 this.desk='forecast';
 this.dashboard=new ScientificDashboard(this);
 $('uncertaintyPage').onclick=()=>{
  this.closeDeskPanels();this.setDesk('uncertainty');app.changed(false);app.frame();
 };
 $('methodologyOpen').onclick=()=>{
  this.closeDeskPanels();app.timeline.play=false;app.timeline.render();app.touring=false;this.setDesk('methodology');
 };
 for(const [id,panel] of [['mobileStatus','status'],['mobileDiscussion','discussion']])$(id).onclick=()=>{
  const active=document.body.dataset.mobilePanel===panel?'':panel;
  document.body.dataset.mobilePanel=active;
  $('mobileStatus').setAttribute('aria-pressed',String(active==='status'));
  $('mobileDiscussion').setAttribute('aria-pressed',String(active==='discussion'));
 };
 $('forecastWindow').onchange=()=>app.load(+$('issueSelect').value);
 $('forecastStrategy').onchange=()=>this.navigate($('forecastStrategy').value==='cycles'?'cycles':'path');
 $('cycleLead').onchange=()=>{this.cycleLead=+$('cycleLead').value;app.load(+$('issueSelect').value)};
 $('sameIssueComparison').onclick=()=>this.navigate(this.view==='models'?'path':'models',app.currentSource.issue);
 $('modelMode').onclick=()=>this.navigate('models');
 $('casePreset').onchange=()=>this.navigate($('casePreset').value);
 $('performanceBack').onclick=() =>this.showPerformance();$('performancePath').onclick=()=>{this.setDesk('forecast');this.navigate('path')};
 $('performanceStorm').onchange=()=>{$('stormSelect').value=$('performanceStorm').value;this.renderPerformance()};
 $('performanceStrategy').onchange=()=>this.renderPerformance();
 const performanceAction=e=>{const target=e.target.closest('[data-inspect-lead],[data-performance-lead]');if(!target)return;if(target.dataset.inspectLead)this.inspectPerformanceLead(+target.dataset.inspectLead);else{this.performanceLead=+target.dataset.performanceLead;this.renderPerformance()}};
 $('performancePanel').onclick=performanceAction;$('performancePanel').onkeydown=e=>{if(['Enter',' '].includes(e.key)&&e.target.matches('g[data-performance-lead]')){e.preventDefault();performanceAction(e)}};
 $('regionLevelRows').onclick=e=>{
  const button=e.target.closest('button[data-nominal]');
  if(!button)return;
  $('level').value=button.dataset.nominal;
  $('level').dispatchEvent(new Event('input'));
  $('regionLevelRows').querySelector('button[aria-pressed="true"]')?.focus({preventScroll:true});
 };
 $('regionShape').onchange=()=>this.changeUncertainty();
 $('regionModel').oninput=()=>{app.changed(false);if(isCone($('regionShape').value))app.frame()};
 $('returnToCone').onclick=()=>this.changeUncertainty(this.coneMode||'ellipse');
 $('boundedCone').oninput=()=>{app.changed(false);app.frame()};
 for(const id of ['maximumRadius','level'])$(id).oninput=()=>{
  if(id==='level')this.uncertaintyLevelsByView[isCone($('regionShape').value)?'cone':'local']=$('level').value;
  app.changed();
  if(isCone($('regionShape').value))app.frame();
 };
 for(const id of ['regions','probabilityLabels','showSamples','localEllipses','errorLinks'])$(id).oninput=()=>app.changed(false);
 $('focusField').onclick=()=>this.focusUncertainty();
 this.view='showcase';this.visible=new Set(['observed','base','corrected']);this.colors={...COL};this.labels=[];for(let [name,lat,lon] of [['TAIWAN',23.7,121],['PHILIPPINES',13,122],['JAPAN',36,137],['CHINA',29,112],['HONG KONG',22.3,114.2],['PHILIPPINE SEA',20,134]]){let el=document.createElement('div');el.className='geo-label';el.textContent=name;document.body.append(el);this.labels.push({el,v:GeoProjection.v(lat,lon,1.005)})}for(let b of document.querySelectorAll('[data-view]'))b.onclick=()=>{this.setView(b.dataset.view)};$('resetView').onclick=()=>app.frame();$('analysis').onclick=()=>this.showPerformance();$('explore').onclick=()=>{this.setDesk('forecast');this.navigate('path')};$('compare').onclick=()=>{for(let p of app.current.paths)this.visible.add(p.id);app.changed();$('metrics').classList.add('show')};$('closeMetrics').onclick=()=>$('metrics').classList.remove('show');$('windRadii').onchange=()=>app.changed();$('observed').onchange=e=>{e.target.checked?this.visible.add('observed'):this.visible.delete('observed');app.changed()};$('stormSelect').onchange=()=>this.navigate(this.view==='cycles'?'cycles':this.defaultView($('stormSelect').value));$('experimentMode').onchange=()=>this.navigate($('experimentMode').value==='paper'?'rolling':'models');for(const button of document.querySelectorAll('[data-case-view]'))button.onclick=()=>this.navigate(button.dataset.caseView);$('hideEvidence').onclick=()=>{$('evidencePlot').hidden=!$('evidencePlot').hidden;$('evidenceNote').hidden=$('evidencePlot').hidden;$('hideEvidence').textContent=$('evidencePlot').hidden?'Show chart':'Hide chart'};for(const id of ['smoothPaths','connectRolling','fullContext'])$(id).onchange=()=>{app.track.load(app.current,this.colors);app.changed();app.frame()};$('experimentSelect').onchange=()=>this.issues('experiment');$('rollingLead').onchange=()=>{this.performanceLead=+$('rollingLead').value;this.issues('lead')};$('prevCycle').onclick=()=>this.cycle(-1);$('nextCycle').onclick=()=>this.cycle(1);$('tour').onclick=()=>{
  const issues=$('issueSelect');
  if(!app.touring&&issues.selectedIndex===issues.options.length-1){
   issues.selectedIndex=0;app.load(+issues.value);
  }
  app.touring=!app.touring;app.tourElapsed=0;
  $('tour').textContent=app.touring?'Pause cycles':'Play all cycles';
 };$('introSkip').onclick=()=>{app.intro=false;$('introSkip').style.display='none';this.setView('regional')};$('singleIssue').onchange=()=>this.issues('inspect');$('issueSelect').onchange=()=>app.load(+$('issueSelect').value);$('file').onchange=()=>this.importFile($('file'));
 const localToken=document.querySelector('meta[name="local-forecast-token"]')?.content;
 $('quickOpen').onclick=()=>$('quickStart').showModal();
 $('quickExample').onclick=()=>{
  const c=app.cases.find(c=>c.paperFigure);
  const observations=c.observations.filter(o=>o.time<=c.issue).slice(-3).map(({time,lat,lon})=>({time,lat,lon,availableAt:time}));
  const example={storm:'CHAMPI',stormId:'CHAMPI_2026',notes:'Historical example. Availability timestamps are proxies.',observations};
  const a=document.createElement('a');const url=URL.createObjectURL(new Blob([JSON.stringify(example,null,2)],{type:'application/json'}));
  a.href=url;a.download='champi-observations-example.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 this.observationIntake=new ObservationIntake(this,localToken);
 $('import').onclick=()=>$('file').click();$('export').onclick=()=>{let a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(app.currentSource,null,2)],{type:'application/json'}));a.href=url;a.download='typhoon-lab-case.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};this.ray=new THREE.Raycaster();this.mouse=new THREE.Vector2();app.manager.renderer.domElement.addEventListener('pointermove',e=>this.hit(e,false));
 app.manager.renderer.domElement.addEventListener('pointerleave',()=>{
  app.region.clearHover();
  $('tooltip').style.display='none';
 });app.manager.renderer.domElement.addEventListener('click',e=>this.hit(e,true))}setView(mode){document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===mode));app.camera.go(mode,mode==='close'&&app.currentPosition?app.currentPosition:app.focus())}analysis(v){if(v)this.showPerformance();else this.navigate('path')}populate(storm){
 let select=$('stormSelect');select.replaceChildren();
 for(const name of new Set(app.cases.map(c=>c.storm)))select.add(new Option(name,name));
 if(storm)select.value=storm;
 else this.issues();
}
defaultView(storm){
 if(app.cases.some(c=>c.storm===storm&&c.mode==='imported'))return 'imported';
 return 'showcase';
}
async importFile(input){
 const file=input.files[0];if(!file)return;
 input.value='';
 const notice=$('notice');
 try{
  const data=JSON.parse(await file.text());
  if(data?.observations&&!data.paths&&!data.forecasts){
   this.observationIntake.preview(ObservationIntake.validate(data));
   $('observationsDialog').showModal();
   $('runObservations').disabled=!this.observationIntake.input.ready;
   return;
  }
  this.loadForecastPackage(data);
 }catch(error){notice.textContent=error.message}
}
loadForecastPackage(cases){
  const imported=DataAdapter.normalize(cases);
  attachProbabilityFields(imported,app.probabilityLibrary);
  if(!imported.length||imported.some(c=>!c.paths.length||c.paths.some(p=>!p.points.length)))throw Error('No forecast points in this package');
  // Keep imports separate even when they use the name of an archived cyclone.
  for(const c of imported){
   c.mode='imported';c.showcase=false;c.paperFigure=false;
   c.paperSummary=null;c.matchedPaperRegions=false;c.forecastOrigin??=c.observations.find(o=>o.time===c.issue);
   c.archiveName??=c.storm;c.storm=c.archiveName+' · imported';
  }
  const key=c=>[c.stormId,c.experiment,c.issue,c.rollingLead].join('|');
  const keys=new Set(imported.map(key));
  app.cases=app.cases.filter(c=>c.mode!=='imported'||!keys.has(key(c))).concat(imported);
  this.populate(imported.at(-1).storm);this.navigate(imported.at(-1).experiment===rollingExperiment?'cycles':'imported');
  $('notice').textContent='Forecast package loaded in this browser.';
}
setDesk(desk){
 if(this.desk!==desk){
  document.querySelector('.right').scrollTop=0;
  if(desk==='forecast')$('advancedSettings').open=false;
 }
 this.desk=desk;document.body.dataset.page=desk;
 $('methodologyPanel').hidden=desk!=='methodology';
 $('deskTitle').textContent=desk==='uncertainty'?'Uncertainty':desk==='models'?'Model comparison':'Forecast';
 const primary={forecast:'path',performance:'performance',models:'performance',uncertainty:'uncertainty',methodology:'methodology'}[desk];
 for(const button of document.querySelectorAll('[data-primary-view]')){
  const active=button.dataset.primaryView===primary||desk==='models'&&button.dataset.primaryView==='models';
  button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
 }
}
closeDeskPanels(){
 this.performanceOpen=false;
 document.body.classList.remove('performanceMode');$('performancePanel').hidden=true;
}
syncNavigation(c){
 this.setDesk(this.desk||'forecast');
 const cycles=this.view==='cycles';
 if(cycles||c.replay||this.view==='models'||this.view==='imported')$('advancedSettings').open=true;
 $('forecastStrategy').value=cycles?'cycles':'fixed';
 $('forecastStrategyControl').hidden=c.mode==='comparison'||c.replay;
 $('cycleLeadControl').hidden=!cycles;
 $('singleIssueControl').hidden=cycles;
 $('pathCaseControls').hidden=cycles||c.replay||c.mode!=='paper';
 const preset=$('casePreset');for(const option of preset.options)if(option.value==='reference')option.disabled=c.storm!=='CHAMPI';
 preset.value=c.paperFigure?'reference':c.showcase?'showcase':'issue';
 $('performanceBack').hidden=!c.replay;
 $('leadFocus').replaceChildren();
 if(!c.replay&&!cycles)for(const h of [24,48,72]){
  const point=(c.paths.find(p=>p.id==='corrected')||c.paths[0]).points.find(p=>p.forecastLead===h);
  if(!point)continue;const button=document.createElement('button');button.type='button';button.textContent=`+${h} h`;button.setAttribute('aria-label',`Inspect +${h} h forecast`);
  button.onclick=()=>this.inspectForecastNode(point);$('leadFocus').append(button);
 }
 const note=$('comparisonAlignment');note.hidden=this.view!=='models'||!this.comparisonRequest;
 if(!note.hidden){
  const date=t=>t.slice(0,16).replace('T',' ')+' UTC',same=c.issue===this.comparisonRequest;
  note.textContent=!same?`No matching comparison is archived for the selected path issue (${date(this.comparisonRequest)}). Showing the separate archive issued ${date(c.issue)}. Its forecasts are evaluated within their own experiment.`:c.experiment==='two_stage_0A_raw_coordinates_v1'?`Same issue as the selected path: ${date(c.issue)}. Base and R-ICL use the identical archived positions. The model table scores only common issue + valid time + lead.`:`Same issue date (${date(c.issue)}), separate ${c.experiment==='cv_sensitivity'?'CV benchmark':'archived experiment'}. Its Base and R-ICL forecasts differ from the paper experiment.`;
  note.classList.toggle('alignment-warning',!same||c.experiment!=='two_stage_0A_raw_coordinates_v1');
 }
 if(c.mode==='paper'&&!c.replay&&this.view!=='cycles')this.pathState={storm:c.storm,issue:c.issue,view:c.paperFigure?'reference':c.showcase?'showcase':'issue',window:$('forecastWindow').value,h:app.timeline.h};
}
showPerformance(){
 if(app.currentSource?.mode==='paper'&&!app.currentSource.replay)this.pathState={storm:app.currentSource.storm,issue:app.currentSource.issue,view:this.view,window:$('forecastWindow').value,h:app.timeline.h};
 this.setDesk('performance');
 this.performanceOpen=true;app.timeline.play=false;app.timeline.render();app.touring=false;
 document.body.classList.add('performanceMode');$('performancePanel').hidden=false;$('metrics').classList.remove('show');
 const select=$('performanceStorm'),storm=$('stormSelect').value;select.replaceChildren();
 for(const name of new Set(app.cases.filter(c=>c.mode==='paper').map(c=>c.storm)))select.add(new Option(name,name));
 if([...select.options].some(o=>o.value===storm))select.value=storm;
 this.renderPerformance();
 for(const button of document.querySelectorAll('[data-primary-view]')){const active=button.dataset.primaryView==='performance';button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active))}
}
renderPerformance(){
 const storm=$('performanceStorm').value,strategy=$('performanceStrategy').value||'archive';
 const issue=this.pathState?.storm===storm?this.pathState.issue:null;
 const data=ForecastViews.performance(app.cases,storm,strategy,issue);
 if(!data.leads.some(row=>row.lead===this.performanceLead))this.performanceLead=data.leads.at(-1)?.lead;
 $('performanceTitle').textContent=`${storm} · accuracy across forecast leads`;
 PerformanceCharts.render(data,this.performanceLead);
 if(app.probabilityLibrary)this.renderFanEvaluation(ForecastViews.evaluationCases(app.cases,storm,strategy,issue),this.performanceLead);
 $('performanceStormRows').innerHTML=[...new Set(app.cases.filter(c=>c.mode==='paper').map(c=>c.storm))].map(name=>{
  const q=ForecastViews.performance(app.cases,name);return `<tr><th scope="row">${q.storm}</th><td>${q.n}</td><td>${PerformanceCharts.number(q.base)}</td><td>${PerformanceCharts.number(q.feedback)}</td><td class="${q.reduction>=0?'good':'bad'}">${PerformanceCharts.change(q.reduction)}</td></tr>`;
 }).join('');
}
async renderFanEvaluation(cases,lead){
 const revision=this.fanEvaluationRevision=(this.fanEvaluationRevision??0)+1;
 const pairs=PerformanceCharts.fanPairs(cases),horizons=[];
 const ids=['coverageRadius','massHorizon','coverageArea'];
 for(const id of ids)$(id).textContent='Computing paired fan statistics…';
 $('fanEvaluationScope').textContent='';
 for(const [h,group] of [...pairs.entries()].sort((a,b)=>a[0]-b[0])){
  await new Promise(resolve=>setTimeout(resolve,0));
  if(revision!==this.fanEvaluationRevision||!this.performanceOpen)return;
  const [row]=PerformanceCharts.fanSummary(group,['reference']);
  if(row)horizons.push({...row,lead:h});
 }
 const radii=PerformanceCharts.fanSummary(pairs.get(lead)??[],['tight','reference','adaptive'],true)
  .filter((row,i,all)=>i===0||row.radius!==all[i-1].radius);
 $('coverageRadius').innerHTML=PerformanceCharts.fanPlot(radii,{xKey:'radius',yKey:'radialCoverage',xLabel:'Radius',yLabel:'Observed within radius',unit:'km'});
 $('massHorizon').innerHTML=PerformanceCharts.fanPlot(horizons,{xKey:'lead',yKey:'mass',xLabel:'Forecast lead',yLabel:'Maximum bounded model mass',unit:'h'});
 $('coverageArea').innerHTML=PerformanceCharts.fanPlot(radii,{xKey:'area',yKey:'coverage',xLabel:'Mean fan area',yLabel:'Observed coverage',unit:'thousand km²',xFormat:v=>Math.round(v/1000)});
 $('fanEvaluationScope').textContent=radii.length?`+${lead} h · N=${radii[0].n} common verified pairs per radius. Amber Base, cyan R-ICL. Radius coverage checks distance to the forecast. The area chart checks membership in the full admissible fan. Paired 50% conformal fans by radius: ${radii.map(row=>row.radius+' km '+row.calibratedN+'/'+row.n).join(' · ')}.`:'';
}
inspectPerformanceLead(lead){
 const strategy=$('performanceStrategy').value||'archive',storm=$('performanceStorm').value;
 const data=ForecastViews.performance(app.cases,storm,strategy,this.pathState?.issue);
 if(!data.leads.some(row=>row.lead===lead))return;
 $('stormSelect').value=$('performanceStorm').value;this.performanceLead=lead;
 if(strategy==='refit'){
  this.navigate('cycles');
  if([6,12,24].includes(lead)){this.cycleLead=lead;$('cycleLead').value=String(lead);app.load(+$('issueSelect').value)}
 }else if(strategy==='fixed'){
  this.navigate('path',this.pathState?.issue);
  const point=activePlaybackPoint(app.current,lead);
  if(point){app.timeline.h=point.h;app.timeline.render();app.changed(false)}
 }else this.navigate('rolling');
}
navigate(view,issue){
 const previous=app.currentSource,storm=$('stormSelect').value;let preserveH=null;
 if(view==='cycles'&&this.view!=='cycles')this.cycleLead=6;
 if(view==='path'){
  const paper=this.view!=='cycles'&&previous&&!previous.replay&&previous.storm===storm?app.cases.find(c=>c.storm===storm&&c.mode==='paper'&&!c.replay&&c.issue===previous.issue):null;
  const saved=this.pathState?.storm===storm?this.pathState:null;
  if(paper){issue=paper.issue;view=paper.paperFigure?'reference':paper.showcase?'showcase':'issue';preserveH=app.timeline.h}
  else if(saved){issue=saved.issue;view=['reference','showcase','issue'].includes(saved.view)?saved.view:'issue';$('forecastWindow').value=saved.window;preserveH=saved.h}
  else view=this.defaultView(storm);
 }
 if(view==='models'&&!issue&&previous&&!previous.replay&&previous.storm===storm&&previous.mode==='paper')issue=previous.issue;
 if(view==='models'){this.comparisonRequest=issue||null;if(issue&&previous?.issue===issue)preserveH=app.timeline.h}
 this.pendingIssue=issue;if(!issue)$('forecastWindow').value='all';
 this.closeDeskPanels();
 if(['models','rolling','short','later'].includes(view))this.setDesk('models');
 this.view=view;if(view==='reference')$('smoothPaths').checked=false;
 app.touring=false;$('singleIssue').checked=false;this.visible=new Set(['observed','base','corrected']);$('metrics').classList.remove('show');
 this.issues('view');
 if(preserveH!=null&&app.currentSource.issue===issue){app.timeline.h=Math.min(preserveH,app.timeline.max);app.timeline.render();app.changed(false)}
}
rollingCycles(){
 const cycles=ForecastViews.cycleCases(app.cases,$('stormSelect').value);
 const select=$('issueSelect');select.replaceChildren();
 if(!cycles.length){$('modeHelp').textContent='No independently issued cycles are available for this cyclone.';return}
 for(const c of cycles)select.add(new Option(c.issue.slice(0,16).replace('T',' ')+' UTC',app.cases.indexOf(c)));
 $('issueControls').hidden=false;$('rollingLead').hidden=true;$('rollingLabel').hidden=true;
 document.querySelector('.right').classList.add('inspect');
 $('tour').textContent='Play all cycles';
 $('experimentSelect').hidden=true;$('experimentLabel').hidden=true;
 $('cycleLead').value=String(this.cycleLead??=6);
 $('modeHelp').textContent=cycles[0].experiment===rollingExperiment?
  'Six-hour TabPFN refits. Both contexts advance using verified earlier forecasts. Each cycle has its own origin, lead and verifying time.':
  'Archive replay. Each stored issue starts a separate forecast. The archive may skip some six-hour cycles.';
 select.value=select.options[0].value;app.load(+select.value);
}
issues(reason='storm'){
 if(this.view==='cycles'){this.rollingCycles();return}
 const storm=$('stormSelect').value,view=this.view||'showcase',mode=view==='imported'?'imported':['models','later'].includes(view)?'comparison':'paper';$('experimentMode').value=mode==='imported'?'paper':mode;
 for(const button of document.querySelectorAll('[data-case-view]')){button.classList.toggle('active',button.dataset.caseView===view);button.hidden=button.dataset.caseView==='imported'&&mode!=='imported';button.disabled=mode==='imported'&&button.dataset.caseView!=='imported'||['reference','later'].includes(button.dataset.caseView)&&storm!=='CHAMPI'}
 let cc=app.cases.filter(c=>c.storm===storm&&c.mode===mode&&(view!=='later'||c.validUntil>'2026-10-26T00:00:00Z')),exp=$('experimentSelect').value,previous=$('issueSelect').value;
 const experiments=[...new Map(cc.map(c=>[c.experiment,displayBranch(c.branch)])).entries()];$('experimentSelect').replaceChildren();for(const [id,title] of experiments)$('experimentSelect').add(new Option(title,id));
 const preferred=mode==='paper'?'paper_raw_coordinates':storm==='CHAMPI'?(view==='later'?'direct_vector_feedback_v1':'two_stage_0A_raw_coordinates_v1'):'cv_sensitivity';
 $('experimentSelect').value=!['view','storm','mode'].includes(reason)&&experiments.some(([id])=>id===exp)?exp:experiments.some(([id])=>id===preferred)?preferred:experiments[0]?.[0]||'';
 exp=$('experimentSelect').value;cc=cc.filter(c=>c.experiment===exp);$('experimentSelect').hidden=mode==='paper';$('experimentLabel').hidden=mode==='paper';
 if(this.pendingIssue&&view==='rolling')$('singleIssue').checked=true;
 const single=view==='imported'||view==='reference'||view==='showcase'||view==='issue'||view==='later'||view==='models'||$('singleIssue').checked;
 const leads=[...new Set(cc.filter(c=>c.replay).map(c=>c.rollingLead))].sort((a,b)=>a-b);let lead=+$('rollingLead').value;
 if(['view','storm','experiment'].includes(reason)||!leads.includes(lead))lead=view==='short'?6:view==='rolling'&&leads.includes(this.performanceLead)?this.performanceLead:storm==='CHAMPI'&&mode==='paper'?72:24;
 $('rollingLead').replaceChildren();for(const h of leads)$('rollingLead').add(new Option(`Rolling ${h} h forecasts`,h));$('rollingLead').value=lead;$('rollingLead').hidden=single;$('rollingLabel').hidden=single;
 $('issueControls').hidden=!$('singleIssue').checked;document.querySelector('.right').classList.toggle('inspect',$('singleIssue').checked);
 let select=$('issueSelect');select.replaceChildren();for(const c of cc.filter(c=>mode==='imported'||(single?!c.replay:c.replay&&c.rollingLead===lead))){
  const q=c.pairedSummary,d=q?.n?q.base.error-q.corrected.error:null,label=single?`${c.issue.slice(0,16).replace('T',' ')} UTC${d==null?' · unverified':` · error ${d>=0?'−':'+'}${Math.abs(d).toFixed(1)} km`}`:`Rolling ${lead} h forecasts`;
  select.add(new Option(label,app.cases.indexOf(c)));
 }
 let chosen=this.pendingIssue?[...select.options].find(o=>app.cases[+o.value].issue===this.pendingIssue&&!app.cases[+o.value].replay):reason==='inspect'?[...select.options].find(o=>o.value===previous):null;this.pendingIssue=null;
 if(!chosen&&view==='reference')chosen=[...select.options].find(o=>app.cases[+o.value].paperFigure);
 if(!chosen&&view==='showcase')chosen=[...select.options].find(o=>app.cases[+o.value].showcase);
 if(!chosen&&view==='models'&&single){
  const verified=[...select.options].filter(o=>{const c=app.cases[+o.value];return c.verifiedModelTimes?.length||c.paths.every(path=>path.points.some(p=>p.truth))});
  if(storm==='CHAMPI'&&exp==='two_stage_0A_raw_coordinates_v1')chosen=verified.find(o=>app.cases[+o.value].issue==='2026-10-21T12:00:00Z');
  chosen=chosen||verified.at(-1);
 }
 if(!chosen&&view==='imported')chosen=[...select.options].sort((a,b)=>app.cases[+a.value].issue.localeCompare(app.cases[+b.value].issue)).at(-1);
 if(!chosen&&single&&mode==='comparison')chosen=[...select.options].at(-1);
 select.value=chosen?.value||select.options[0]?.value;
 $('modeHelp').textContent=view==='imported'?'Imported forecast runs. Region membership uses the observed position at the same valid time.':view==='reference'?'The exact chronological-middle issue used in the paper figure: 21 Oct, 12 UTC. Original nodes and straight connectors.':view==='showcase'?'One selected issued forecast. Use Forecast window to inspect shorter leads; the full 72 h case remains available.':view==='short'?'Short-range diagnostic across all available paper issues. Each forecast is issued independently for the selected lead.':view==='rolling'?'Fixed-lead map diagnostic from Across forecasts. Each dot comes from a different issue; use Back to performance charts to see all leads together.':view==='later'?'Later eight-model archive through 29 October. NOAA/CIRA Track History verifies +6 h. Later leads have no matched fixes.':view==='issue'?'One issued forecast from the paper archive. Inspect its full track or choose a shorter window.':'Compare archived models at common issue, valid time and lead. Independent experiments are labelled separately.';
 if(select.options.length){if(['models','later'].includes(view))for(const path of app.cases[+select.value].paths)this.visible.add(path.id);app.load(+select.value)}
}
forecastContext(c){
 const fmt=t=>t.slice(5,16).replace('T',' ')+' UTC',raw=app.currentSource;
 const setup=$('forecastSetup');setup.replaceChildren();
 const heading=document.createElement('strong');heading.textContent=c.replay?`Rolling +${c.rollingLead} h forecasts`:`Issued ${fmt(c.issue)}`;setup.append(heading);
 const line=text=>{const el=document.createElement('span');el.textContent=text;setup.append(el)};
 if(c.replay){
  const issues=[...new Set(c.paths.flatMap(path=>path.points.map(p=>p.issuedAt)))].sort();
  const gaps=[...new Set(issues.slice(1).map((t,i)=>(Date.parse(t)-Date.parse(issues[i]))/3600000))].sort((a,b)=>a-b);
  line(`${issues.length} archived issues · valid ${fmt(c.validFrom)} – ${fmt(c.validUntil)}`);
  line(`Lead is ${c.rollingLead} h; archived issues are ${gaps.join(' / ')||'unknown'} h apart. Dots are separate forecasts, not one trajectory.`);
  line('3 h forecasts are unavailable in this paper archive.');
 }else{
  const leads=(c.paths.find(p=>p.id==='base')||c.paths[0]).points.map(p=>p.forecastLead);
  const lo=Math.min(...leads),hi=Math.max(...leads);line(`Shown +${lo}${hi===lo?'':'–'+hi} h · valid through ${fmt(c.validUntil)}`);
  if(c.observationSource==='Hong Kong Observatory')line('Source: HKO analysed positions · bulletin '+fmt(c.observationBulletinTime));
  if(c.forecastOrigin)line(`Known origin: ${c.forecastOrigin.lat.toFixed(2)}° N, ${c.forecastOrigin.lon.toFixed(2)}° E`);
  if(c.experiment===rollingExperiment){
   line(`${c.rollingContextRows} mature same-storm rows added to each context.`);
   if(c.retrospectiveReplay)line('Replay uses observation valid time as the availability proxy.');
  }else if(c.windowLead)line(`Windowed view of an archived forecast through ${fmt(raw.validUntil)}. Statistics use shown leads.`);
 }
 const applicable=c.storm==='CHAMPI'&&c.mode!=='imported'&&this.view!=='cycles';$('caseDifference').hidden=!applicable;
 const same=$('sameIssueComparison');same.hidden=true;
 if(!applicable)return;
 const example=app.cases.find(q=>q.storm===c.storm&&q.showcase&&!q.replay),reference=app.cases.find(q=>q.storm===c.storm&&q.paperFigure);
 const box=$('caseDifferenceText');box.replaceChildren();
 const text=t=>{const p=document.createElement('p');p.textContent=t;box.append(p)};
 text('The paper figure and selected improvement example start from different known positions and dates:');
 const table=document.createElement('table');
 for(const [name,q] of [['Improvement example',example],['Paper figure',reference]]){
  if(!q)continue;
  const row=table.insertRow();const label=document.createElement('th');label.scope='row';label.textContent=name;row.append(label);
  const cell=row.insertCell();cell.textContent=`${fmt(q.issue)} → ${fmt(q.validUntil)} (+72 h)`;
 }
 box.append(table);
 text('Model comparison follows the selected issue when a matching archive exists. For the same issue, valid time and lead, the paper and raw-coordinate agency comparison use identical Base and R-ICL positions. CV and rolling-v2 are separate experiments; any change is labelled.');
 if(example&&reference){
  for(const [name,q] of [['23 Oct example',example],['21 Oct default',reference]]){
   const errors=['base','corrected'].map(id=>{const p=q.paths.find(path=>path.id===id)?.points.find(p=>p.forecastLead===72);return p?.truth?GeoProjection.distance(p,{lat:p.truth[0],lon:p.truth[1]}).toFixed(2):'N/A'});
   text(`${name}, +72 h error: ${errors[0]} → ${errors[1]} km. Valid ${fmt(q.validUntil)}.`);
  }
  text('R-ICL can reduce error while leaving a large miss. A shorter forecast lead is a different evaluation task; it does not establish better 72 h skill.');
 }
 const target=app.cases.find(q=>q.stormId===c.stormId&&q.issue===raw.issue&&!q.replay&&q.experiment===(this.view==='models'?'paper_raw_coordinates':'two_stage_0A_raw_coordinates_v1'));
 same.hidden=c.replay||!target;
 same.textContent=this.view==='models'?'View this issue in paper archive':'Compare this issue with agencies';
}
cycle(step){let opts=[...$('issueSelect').options],at=opts.findIndex(o=>o.selected),next=Math.max(0,Math.min(opts.length-1,at+step));$('issueSelect').selectedIndex=next;app.load(+$('issueSelect').value);if(next===opts.length-1){app.touring=false;$('tour').textContent='Play all cycles'}}load(c){
 
 this.syncNavigation(c);this.forecastContext(c);
 const fmt=t=>t?.slice(0,16).replace('T',' ');
 $('scope').textContent=c.mode==='imported'&&!c.replay?`Origin ${fmt(c.issue)} UTC${c.generatedAt?' · computed '+fmt(c.generatedAt)+' UTC':''} · through ${fmt(c.validUntil)} UTC.`:c.replay?`Rolling ${c.rollingLead} h · ${fmt(c.validFrom)} — ${fmt(c.validUntil)} UTC. Different issue times; dots are the actual archived predictions.`:`Issued ${fmt(c.issue)} UTC · archived forecasts through ${fmt(c.validUntil)} UTC. The common start is the known issue-time position; the first forecast is +${Math.min(...c.paths.flatMap(p=>p.points.map(p=>p.h)))} h.`;
 if(c.windowLead)$('scope').textContent+=` Shown through +${c.windowLead} h; map and metrics use this window.`;
 const selected=this.view==='showcase'&&c.showcase;
 $('caseNotesContent').innerHTML=c.replay?`<strong>Across-issue diagnostic · ${c.rollingLead} h lead</strong><br><small>Compare dots at the same valid time. Different issues are not one forecast path.</small>`:`<strong>${this.view==='reference'&&c.paperFigure?'Paper figure · same original issue':selected?'Selected improvement example':this.view==='later'?'Later forecast archive':this.view==='models'?(c.verifiedModelTimes?.length?'Verified model comparison':'Model comparison archive'):'Single issued forecast'}</strong><br>Issued ${fmt(c.issue)} UTC · ${Math.max(...c.paths.flatMap(p=>p.points.map(p=>p.forecastLead)))} h forecast${c.validUntil>c.observedUntil?' · <span class="bad">Observation unavailable after '+fmt(c.observedUntil)+' UTC</span>':''}<br><small>${this.view==='reference'&&c.paperFigure?'21 Oct 18 UTC — 24 Oct 12 UTC verification · selected by chronological order in the paper.':selected?'Selected using the complete 6–72 h case. The current window can improve or worsen; all leads remain available.':c.mode==='comparison'?`${c.verifiedModelTimes?.length??0} shared verifying time${c.verifiedModelTimes?.length===1?'':'s'} across archived models. Faint white: pre-issue track context.`:'Forecast dots are unchanged. Curves are display connectors only.'}</small>`;
 const turnCase=selected&&c.storm==='SHANSHAN'&&!c.windowLead;
 document.body.classList.toggle('turnCase',turnCase);
 if(turnCase){
  const note=document.createElement('small');note.className='turnNote';
  note.textContent='Near Japan, R-ICL reduces the northward overshoot. The observed track turns east sooner than either forecast.';
  $('caseNotesContent').append(note);
  const group=document.createElement('div');group.className='turnOptions';
  for(const [h,label] of [[48,'+48 h · Near the turn'],[72,'+72 h · Final position']]){
   const button=document.createElement('button');button.type='button';button.dataset.turnLead=h;button.textContent=label;
   button.onclick=()=>{app.timeline.h=h;app.timeline.play=false;app.timeline.render();app.changed(false)};
   group.append(button);
  }
  $('caseNotesContent').append(group);
 }
 if(c.landCheck?.length){
  const n=c.landCheck.length,m=c.landCheck.filter(x=>x.crossingSegments.some(([a,b])=>a>=12&&b>12));
  $('archiveLand').textContent=`${n-m.length} of ${n} archived forecast center lines stay over water on this map after +12 h. ${m.length?'Land intersections after +12 h: '+m.map(x=>x.model).join(', ')+'.':''}`;
  const button=document.createElement('button');button.className='archiveInfo';button.textContent='About the later tracks';
  button.onclick=()=>$('archiveDialog').showModal();$('caseNotesContent').append(document.createElement('br'),button);
  if(this.view==='later'&&!this.laterExplanationSeen){this.laterExplanationSeen=true;$('archiveDialog').showModal()}
 }
 $('detail').textContent='';
 $('stormName').textContent=c.storm;$('branch').textContent=displayBranch(c.branch);$('models').replaceChildren();$('others').replaceChildren();let count=0;for(let p of c.paths){if(!this.colors[p.id])this.colors[p.id]=palette[count++%palette.length];let label=document.createElement('label'),input=document.createElement('input'),sw=document.createElement('span'),text=document.createElement('span');input.type='checkbox';input.checked=this.visible.has(p.id);input.onchange=()=>{input.checked?this.visible.add(p.id):this.visible.delete(p.id);app.changed()};sw.className='swatch';sw.style.background=this.colors[p.id];text.textContent=this.label(p);label.append(input,sw,text);(['base','corrected'].includes(p.id)?$('models'):$('others')).append(label)}$('others').parentElement.open=c.paths.length>2&&c.paths.length<12;$('moreTitle').textContent=`Other forecasts (${c.paths.filter(p=>!['base','corrected'].includes(p.id)).length})`;
 this.loadUncertainty(c);
 $('windRadii').disabled=!c.paths.some(p=>p.points.some(p=>p.windRadii));
 $('windNote').textContent=$('windRadii').disabled?'not provided':'';
 this.metrics();this.evidence();document.querySelector('.right').scrollTop=0;document.querySelector('.left').scrollTop=0;
}
changeUncertainty(mode=$('regionShape').value){
 $('regionShape').value=mode;
 if(isCone(mode)){
  this.coneMode=mode;
  if(this.overviewModel){$('regionModel').value=this.overviewModel;this.overviewModel=null}
 }else this.localMode=mode;
 $('regions').checked=true;
 this.loadUncertainty(app.current);
 app.changed();
 if(isCone(mode))app.frame();
}
inspectForecastNode(point,id){
 app.timeline.h=point.h;app.timeline.play=false;app.timeline.render();
 if(this.desk==='forecast'&&$('correctionLens').checked){app.changed(false);return}
 this.setDesk('uncertainty');
 if(id&&$('regionModel').value!=='both'){
  if(isCone($('regionShape').value))this.overviewModel=$('regionModel').value;
  $('regionModel').value=id;
 }
 this.changeUncertainty(this.localMode||'field');
}
loadUncertainty(c){
 const available=c.paths.some(path=>path.points.some(p=>p.probability));
 const overview=isCone($('regionShape').value);
 this.uncertaintyLevelsByView??={cone:'0.67',local:'0.5'};
 const selected=this.uncertaintyLevelsByView[overview?'cone':'local'];
 $('level').replaceChildren();
 for(const level of overview?coneLevels:probabilityLevels)$('level').add(new Option(percent(level),level));
 $('level').value=selected;
 for(const id of ['regionModel','level','boundedCone','maximumRadius','probabilityLabels','showSamples','focusField'])$(id).disabled=!available;
 $('regionNote').textContent=available?'Map percentages are model probability masses integrated over the KDE. Probability Bands shows each ring separately. Cumulative Mass includes all inner rings. Polar Grid divides the fan by bearing and radial distance. Nominal conformal coverage comes from historical calibration.':'Compatible probability fields are available for the paper forecasts and the local F0 model.';
}
focusUncertainty(){
 if(isCone($('regionShape').value)){app.frame();return}
 const c=app.current,p=activePlaybackPoint(c,app.timeline.h);
 if(!p)return;
 const points=c.paths.filter(path=>this.visible.has(path.id)&&path.id in modelNames).flatMap(path=>path.points.filter(q=>q.h===p.h));
 if(!points.length)return;
 const targets=points.map(q=>({vector:GeoProjection.v(q.lat,q.lon),extent:(selectedProfile(q)?.radius??60)/R}));
 if($('regionShape').value==='fan')for(const q of points){
  const anchor=selectedDirectional(q)?.fan.anchor;
  if(anchor)targets.push({vector:GeoProjection.v(anchor.lat,anchor.lon),extent:0});
 }
 const center=targets.reduce((sum,q)=>sum.add(q.vector),new THREE.Vector3()).normalize();
 const extent=Math.max(...targets.map(q=>q.vector.distanceTo(center)+q.extent));
 const north=new THREE.Vector3(0,1,0).addScaledVector(center,-center.y).normalize();
 const camera=app.camera.camera,controls=app.camera.controls;
 const distance=THREE.MathUtils.clamp(extent/Math.tan(camera.fov*Math.PI/360)/.59,.19,1.6);
 const target=center.clone().multiplyScalar(.997);
 camera.up.copy(north);
 app.camera.tween={from:camera.position.clone(),to:center.clone().multiplyScalar(1+distance),old:controls.target.clone(),target,t:0};
}
uncertaintyReadout(c,h){
 const target=$('regionReadout');target.replaceChildren();
 const level=+$('level').value;
 const mode=$('regionShape').value;
 const overview=isCone(mode);
 $('probabilityLabelsControl').hidden=mode!=='fan';
 $('coneRadiusControl').hidden=!overview;
 $('maximumRadiusControl').hidden=overview&&!$('boundedCone').checked;
 $('sampleToggle').hidden=overview;
 $('localEllipseControl').hidden=mode!=='ellipse';
 $('returnToCone').hidden=overview;
 $('focusField').textContent=overview?'Focus cone':'Focus field';
 if(!$('regions').checked){target.textContent='Uncertainty hidden.';return}
 if(overview){this.coneReadout(c,target,level);return}
 const selected=$('regionModel').value;
 const paths=c.paths.filter(path=>selected==='both'?path.id in modelNames:path.id===selected);
 paths.sort((a,b)=>Number(b.id==='corrected')-Number(a.id==='corrected'));
 for(const path of paths){
  if(!this.visible.has(path.id))continue;
  const p=path.points.find(p=>p.h===h),directional=mode==='fan';
  const profile=directional?selectedDirectional(p):selectedProfile(p);
  if(!profile)continue;
  const box=document.createElement('article');box.className='field-result';
  const title=document.createElement('strong');title.textContent=modelNames[path.id]+' · +'+p.forecastLead+' h';
  title.style.color=COL[path.id];box.append(title);
  const calibrated=directional?profile.getCalibrated(level):profile.regions[Math.round(level*100)];
  const layers=directional?visibleFanLayers(profile,level):[];
  const region=directional?layers.at(-1):calibrated;
  const bands=directional&&region?fanProbabilityBands(layers):null;
  const stats=document.createElement('dl'),mass=formatProbabilityMass;
  const angle=x=>Math.round(x*180/Math.PI);
  const angularRange=region?.angularRange?Math.max(0,angle(profile.fan.axis-region.angularRange[0]))+'° left · '+
    Math.max(0,angle(region.angularRange[1]-profile.fan.axis))+'° right':'—';
  const row=(name,value)=>{
   const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=value;stats.append(dt,dd);
  };
  if(directional)row('Angular Range',angularRange);
  row('Region Area',region?formatFanArea(region.area):'Unavailable');
  row('Maximum Uncertainty Radius',profile.radius+' km');
  if(directional)row('Maximum Model Mass',mass(profile.maximumRegion().mass));
  if(!bands)row('Model Probability Mass',region?mass(region.mass):'Unavailable');
  const diagnostic=profile.cohort;
  row('Calibration Support',diagnostic?diagnostic.finite+'/'+diagnostic.n+' · '+mass(diagnostic.support):
   directional?profile.calibrationN+' earlier errors · minimum 32':'Insufficient earlier errors');
  if(directional&&diagnostic)row('Inside radius before fan bounds',diagnostic.diskN+'/'+diagnostic.n);
  row('Observed',!region?'Unavailable':region.covered==null?'Awaiting observation':
   bands?bands[fanBandAt(profile.fan,bands,profile.truth)].name:region.covered?'Inside':'Outside');
  const status=document.createElement('p');status.className=calibrated?'muted':'bad';
  status.textContent=calibrated?percent(level)+' nominal conformal coverage':
   percent(level)+' conformal coverage unavailable'+(directional&&region?
    (profile.maximumRegion().mass<.5?' · model fan reaches the bounded mass limit.':' · showing model probability fan.'):'.');
  box.append(status);
  if(bands)this.probabilityBreakdown(box,bands,path.id);
  box.append(stats);
  if(directional){
   const details=document.createElement('p');details.className='fan-model-note';
   const weighting=p.probability.tuning?.motionMix===0?'uniform paired residuals':'motion-weighted residuals';
   details.textContent='Anchor +'+profile.fan.anchor.forecastLead+' h · '+weighting+' · effective N ≈ '+Math.round(profile.fan.kde.effectiveN);
   if(p.probability.rollingHistory)details.textContent+=' · historical KDE prior';
   box.append(details);
  }else if(!calibrated){
   const shown=Object.keys(profile.regions).filter(q=>+q<=100*level).at(-1);
   if(shown){const detail=document.createElement('p');detail.className='muted';detail.textContent='Showing available contours up to '+shown+'%.';box.append(detail)}
  }
  target.append(box);
 }
 if(!target.children.length)target.textContent=h==null?'Select an issued forecast lead.':'Field unavailable for the selected model and lead.';
}
coneReadout(c,target,level){
 const corridor=$('regionShape').value==='corridorCone';
 $('regionNote').textContent=corridor?
  'The corridor uses calibrated cross-track intervals at each valid time. It shows lateral displacement from the issued track. Along-track position and speed errors are outside this coverage definition.':
  'Each six-hour region uses earlier errors. Ellipse scales adapt to forecast motion and available recent errors when supported by training. The cone covers the cyclone center at individual valid times. Wind and rain hazards may extend beyond it.';
 if(c.replay){target.textContent='A cone needs one forecast issue. Open Path forecast or a single rolling cycle.';return}
 const models=app.region.cones??[];
 if(!models.length){target.textContent='Select a visible forecast model.';return}
 const paired=coneComparison(models.map(entry=>entry.data));
 const context=document.createElement('p');context.className='mini muted';
 context.textContent=c.issue.slice(5,16).replace('T',' ')+' UTC · '+percent(level)+(corridor?' cross-track target. ':' pointwise target. ')+(models.length>1?
  'Comparison uses shared leads and verifying positions.':'Select a forecast dot for local uncertainty.');
 target.append(context);
 const km=x=>x==null?'—':Math.round(x).toLocaleString('en-US')+' km';
 const area=x=>x==null?'—':formatFanArea(x);
 for(const [i,{id,data}] of models.entries()){
  const q=paired[i],box=document.createElement('article');box.className='field-result';
  const title=document.createElement('strong');title.textContent=modelNames[id];title.style.color=app.ui.colors[id];box.append(title);
  if(data.reason){const note=document.createElement('p');note.className='bad';note.textContent=data.reason;box.append(note)}
  const stats=document.createElement('dl');
  for(const [name,value] of [
   ['Mean position error',km(q.error)+(q.verified?' · '+q.verified+' fixes':'')],
   [corridor?'Empirical cross-track coverage':'Empirical pointwise coverage',q.scored?Math.round(100*q.hits/q.scored)+'% · '+q.hits+'/'+q.scored:'—'],
   ...(corridor?[]:[['Mean local region area',area(q.localArea)]]),
   [corridor?'Total corridor area':'Total cone area',area(q.totalArea)],['Mean cross-track width',km(q.width)]
  ]){
   const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=value;stats.append(dt,dd);
  }
  box.append(stats);target.append(box);
 }
 const note=document.createElement('p');note.className='mini muted';
 note.textContent=corridor?'Coverage scores the cross-track component at matched valid times.':
  'Coverage is measured at matched valid times. Individual lead targets do not specify whole-track joint coverage.';
 target.append(note);
}
probabilityBreakdown(box,bands,model){
 const breakdown=document.createElement('section');breakdown.className='probability-breakdown';
 const heading=document.createElement('strong');heading.textContent='Probability Breakdown';
 const bar=document.createElement('div');bar.className='probability-stacked';bar.setAttribute('aria-hidden','true');
 const colors=model==='base'?['#ffe1aa','#f5ab67','#bf773d']:['#cbf7ff','#57d7ed','#2398b1'];
 for(const [i,band] of bands.entries()){
  const segment=document.createElement('span');
  segment.style.flexBasis=band.mass*100+'%';segment.style.background=band.region?colors[i]:'#436170';
  bar.append(segment);
 }
 const stats=document.createElement('dl');
 const rows=['Core','Middle band','Outer band','Outside fan'].map(name=>[name,bands.find(band=>band.name===name)?.mass]);
 rows.push(['Total inside fan',bands.at(-2).cumulativeMass]);
 for(const [i,[label,mass]] of rows.entries()){
  const name=document.createElement('dt'),value=document.createElement('dd');
  name.textContent=label;value.textContent=mass==null?'—':formatProbabilityMass(mass);
  if(i===rows.length-1)name.className=value.className='fan-total';
  stats.append(name,value);
 }
 breakdown.append(heading,bar,stats);box.append(breakdown);
}
label(path){
 if(modelNames[path.id]&&!/CV-F2|Direct-F2/i.test(path.label))return modelNames[path.id];
 return /ATCF.*CMC/i.test(path.label)?'CMC · agency forecast':/ATCF.*UKM/i.test(path.label)?'UKM · agency forecast':/ATCF.*NGX/i.test(path.label)?'NGX · agency forecast':path.label;
}
metrics(){
 const c=app.current,shape=$('regionShape').value,level=(shape==='fan'||isCone(shape))?0:+$('level').value,mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
 const paths=c.paths.filter(p=>this.visible.has(p.id));
 const key=p=>`${p.issuedAt}|${p.time}|${p.forecastLead}`;
 const maps=c.paths.map(path=>[path.id,new Map(path.points.filter(p=>p.truth).map(p=>[key(p),p]))]);
 const byId=new Map(maps),a=byId.get('base')||new Map(),b=byId.get('corrected')||new Map();
 const keys=[...a.keys()].filter(k=>b.has(k));
 const verifiedRegion=(p,nominal)=>{
  const q=activeRegion(p,nominal,shape);
  return Number.isFinite(q?.area)&&typeof q.covered==='boolean'?q:null;
 };
 const getq=p=>verifiedRegion(p,level);
 const levels=level?shapeLevels(shape):[];
 const support=levels.map(nominal=>{
  const regions=keys.map(k=>[verifiedRegion(a.get(k),nominal),verifiedRegion(b.get(k),nominal)]);
  return {nominal,base:regions.map(pair=>pair[0]).filter(Boolean),feedback:regions.map(pair=>pair[1]).filter(Boolean),
   shared:keys.filter((_,i)=>regions[i][0]&&regions[i][1]&&regions[i][0].method===regions[i][1].method)};
 });
 const selected=support.find(row=>Math.abs(row.nominal-level)<.001);
 const rk=selected?.shared??keys.filter(k=>getq(a.get(k))&&getq(b.get(k))&&getq(a.get(k)).method===getq(b.get(k)).method);
 const stats=map=>({
  error:mean(keys.map(k=>{const p=map.get(k);return GeoProjection.distance(p,{lat:p.truth[0],lon:p.truth[1]})})),
  area:mean(rk.map(k=>getq(map.get(k)).area)),
  hits:rk.filter(k=>getq(map.get(k)).covered).length
 });
 const sa=stats(a),sb=stats(b),num=(x,d=1)=>x==null?'N/A':x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}),date=t=>t.slice(0,16).replace('T',' ');
 const delta=sa.area>0?(sb.area/sa.area-1)*100:null,de=sb.error-sa.error;
 const box=(title,x,y,d=1)=>`<div><span>${title}</span><b>${num(x,d)} → ${num(y,d)}</b></div>`;
 const valid=keys.map(k=>a.get(k).time).sort();
 const coverage=rk.length?`<div><span>Empirical coverage · %</span><b>${num(100*sa.hits/rk.length,2)} → ${num(100*sb.hits/rk.length,2)}</b><small>${sa.hits}/${rk.length} → ${sb.hits}/${rk.length} shared targets</small></div>`:'';
 const regionScope=rk.length?`<div class="mini region-scope">Area and coverage summarize ${rk.length} shared forecasts in this view. The Uncertainty Explorer reports the displayed lead.</div>`:'';
 let html=`<div class="metriccaption">${this.view==='reference'&&c.paperFigure?'Paper figure · 21 Oct 12 UTC':this.view==='showcase'&&c.showcase?(c.windowLead?'Selected issue · shown window':'Selected complete forecast'):c.replay?'Across-issue diagnostic':'Current issued forecast'} · Base → R-ICL</div><div class="statgrid">${box('Mean error · km',sa.error,sb.error)}${!rk.length?'':box('Mean area · km²',sa.area,sb.area,0)}${coverage}${delta!=null&&Number(delta.toFixed(2))<0?`<div><span>Area change · R-ICL / Base</span><b class="good">${delta.toFixed(2)}%</b></div>`:''}</div>`;
 html+=`<div class="${de<=0?'good':'bad'}">${keys.length?`Error ${de<=0?'improves':'increases'} by ${num(Math.abs(de),2)} km`: 'No paired verifying observations'}</div><div class="mini muted">N=${keys.length} paired positions · ${c.replay?c.rollingLead+' h fixed lead':'stored forecast leads'}${level?`<br>Regions: N=${rk.length} · ${Math.round(level*100)}% nominal · ${rk.length?getq(a.get(rk[0])).method:'no paired regions at this level'}`:isCone(shape)?'<br>Forecast cone metrics are in Uncertainty Explorer.':shape==='fan'?'<br>Directional region metrics are shown for the current lead.':'<br>No matching calibrated regions for this view.'}<br>${valid.length?date(valid[0])+' — '+date(valid.at(-1))+' UTC':''}</div>`;
 html+=regionScope;
 if(c.matchedPaperRegions)html+='<div class="mini muted">Region statistics are for the matching paper Base and R-ICL forecasts. Agency tracks have no regions in this view.</div>';
 if(selected&&keys.length){
  const counts=`Base ${selected.base.length}/${keys.length} · R-ICL ${selected.feedback.length}/${keys.length} · Shared ${rk.length}/${keys.length}`;
  html+=`<div class="mini region-unavailable">Region availability: ${counts}.${rk.length?'':' Coverage and area require shared regions. Try a lower level or a wider shape.'}</div>`;
 }
 if(c.paperSummary){const q=c.paperSummary;html+=`<details class="paperbox"><summary>Paper summary · independent scope</summary><small>${q.scope} · N=${q.base.n}<br>Error: ${num(q.base.error,2)} → ${num(q.corrected.error,2)} km<br>${q.method}<br>Area: ${num(q.base.area,0)} → ${num(q.corrected.area,0)} km²<br>Coverage: ${num(q.base.coverage*100,2)}% → ${num(q.corrected.coverage*100,2)}%${q.circle90?`<br>Original circular 90% regions only:<br>${num(q.circle90.base,0)} → ${num(q.circle90.corrected,0)} km²<br>These circular areas are separate from the displayed ellipses.`:''}</small></details>`;}
 if(!c.replay&&keys.length){const gain=(1-sb.error/sa.error)*100;html=`<div class="gain ${gain<0?'bad':''}">${Math.abs(gain).toFixed(1)}%<span style="font-size:12px;letter-spacing:0"> ${gain<0?'higher':'lower'} mean error</span></div><div class="gain-label">${c.windowLead?'Shown window · through +'+c.windowLead+' h':'This issued forecast · all shown leads'}</div>`+html;if(this.view==='showcase'&&c.showcase)html+=`<details class="selection"><summary>How this example was selected</summary>${c.selectionRule}</details>`;}
 if(c.paperFigure&&!c.windowLead)html+=`<details class="paperbox"><summary>Compare original paper track · 2D</summary>${this.paperTrack?this.paperTrack(c):''}<small>Same 12 archived +6–72 h positions. The known +0 h origin is shown separately on the globe.</small></details>`;
 $('stormSummary').innerHTML=html;
 // Visibility changes affect only this explicitly labelled multi-model common sample.
 const active=paths.map(p=>byId.get(p.id)||new Map()),common=active.length?[...active[0].keys()].filter(k=>active.every(m=>m.has(k))):[];
 const regionCommon=common.filter(k=>{
  const first=getq(active[0].get(k));
  return first&&active.every(m=>getq(m.get(k))?.method===first.method);
 });
 $('metricRows').replaceChildren();for(const path of paths){const map=byId.get(path.id)||new Map(),err=mean(common.map(k=>{const p=map.get(k);return GeoProjection.distance(p,{lat:p.truth[0],lon:p.truth[1]})})),qs=regionCommon.map(k=>getq(map.get(k))),tr=document.createElement('tr');
 for(const value of [this.label?this.label(path):path.label,num(err),qs.length?num(mean(qs.map(q=>+q.covered))*100,2)+'%':'N/A',num(mean(qs.map(q=>q.area)),0)]){let td=document.createElement('td');td.textContent=value;tr.append(td)}tr.firstChild.style.color=this.colors[path.id];$('metricRows').append(tr)}
 $('metricNote').textContent=`N=${common.length} common verified predictions for visible models, matched by issue + valid time + lead. Region N=${regionCommon.length}.${common.length&&!regionCommon.length?' No regions of the same method are shared by all visible models at this level.':''}`;
 $('regionLevelsAnalysis').hidden=!support.length;
 $('regionLevelsNote').textContent=keys.length?'Available regions / paired positions. Coverage and mean area (km²) use each model’s available subset. Shared counts define the paired sidebar comparison. Horizon controls which lead is drawn. Each region verifies a single position.':'No paired positions with verifying observations in this view.';
 const cell=qs=>!qs.length?`0/${keys.length}<small>Unavailable</small>`:
  `${qs.length}/${keys.length}<small>${num(mean(qs.map(q=>+q.covered))*100,1)}% covered · ${num(mean(qs.map(q=>q.area)),0)} km²</small>`;
 $('regionLevelRows').innerHTML=keys.length?support.map(({nominal,base,feedback,shared})=>
  `<tr><th scope="row"><button type="button" data-nominal="${nominal}" aria-pressed="${nominal===selected?.nominal}">${percent(nominal)}</button></th><td>${cell(base)}</td><td>${cell(feedback)}</td><td>${shared.length}/${keys.length}</td></tr>`).join(''):'';
}
paperTrack(c){
 const a=c.paths.find(p=>p.id==='base').points,b=c.paths.find(p=>p.id==='corrected').points,truth=a.map(p=>({lat:p.truth[0],lon:p.truth[1]})),sets=[truth,a,b],all=sets.flat(),lonMin=Math.min(...all.map(p=>p.lon))-.3,lonMax=Math.max(...all.map(p=>p.lon))+.3,latMin=Math.min(...all.map(p=>p.lat))-.3,latMax=Math.max(...all.map(p=>p.lat))+.3,cos=Math.cos(truth.reduce((s,p)=>s+p.lat,0)/truth.length*Math.PI/180),scale=Math.min(175/((lonMax-lonMin)*cos),195/(latMax-latMin)),x=p=>32+(p.lon-lonMin)*cos*scale,y=p=>224-(p.lat-latMin)*scale;
 let svg='<svg viewBox="0 0 240 265" role="img" aria-label="Original CHAMPI paper figure, 21 October 12 UTC" style="width:100%;height:265px"><text x="8" y="14" fill="#c1d4df" font-size="10">21 Oct, 12 UTC · archived +6–72 h</text>';
 for(let lat=Math.ceil(latMin/2)*2;lat<=latMax;lat+=2)svg+=`<text x="5" y="${y({lat})+3}" fill="#9ab4c4" font-size="9">${lat}°N</text>`;
 for(let lon=Math.ceil(lonMin/2)*2;lon<=lonMax;lon+=2)svg+=`<text x="${x({lon})-8}" y="244" fill="#9ab4c4" font-size="9">${lon}°E</text>`;
 sets.forEach((ps,i)=>{const color=[COL.observed,COL.base,COL.corrected][i];svg+=`<polyline points="${ps.map(p=>x(p)+','+y(p)).join(' ')}" fill="none" stroke="${color}" stroke-width="1.6"/>`;for(const p of ps)svg+=`<circle cx="${x(p)}" cy="${y(p)}" r="2" fill="${color}"/>`;if(i)for(const p of ps.filter(p=>[24,48,72].includes(p.h))){const t={lat:p.truth[0],lon:p.truth[1]};svg+=`<line x1="${x(p)}" y1="${y(p)}" x2="${x(t)}" y2="${y(t)}" stroke="${color}" stroke-width=".7" stroke-dasharray="2 2"/>`}});
 return svg+'<text x="28" y="261" fill="#c1d4df" font-size="9">Observed · orange Base · cyan R-ICL</text></svg>';
}
evidence(){
 const c=app.current,a=c.paths.find(p=>p.id==='base'),b=c.paths.find(p=>p.id==='corrected');const pairs=(a?.points||[]).map(p=>[p,b?.points.find(q=>q.time===p.time)]).filter(([p,q])=>p.truth&&q?.truth);
 const out=$('evidencePlot');if(!pairs.length){out.innerHTML='<div class="mini muted" style="padding:16px 0">'+(c.mode==='imported'?'Awaiting observed positions at forecast valid times.':'No matching observations for this issued forecast. The later paths remain visible; verified error is unavailable.')+'</div>';$('evidenceNote').textContent='Forecast archive only · no synthetic observations or error estimates.';return}
 const errors=pairs.map(([p,q])=>[GeoProjection.distance(p,{lat:p.truth[0],lon:p.truth[1]}),GeoProjection.distance(q,{lat:q.truth[0],lon:q.truth[1]})]),max=Math.max(...errors.flat(),1),W=600,H=100,left=36,dx=(W-left-8)/pairs.length;
 let svg=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="All paired forecast errors"><text x="0" y="12" fill="#8faaba" font-size="9">${Math.round(max)} km</text><line x1="${left}" y1="77" x2="598" y2="77" stroke="#6b899133"/>`;
 errors.forEach(([x,y],i)=>{const px=left+i*dx+dx*.15;svg+=`<rect x="${px}" y="${77-x/max*60}" width="${Math.max(2,dx*.26)}" height="${x/max*60}" rx="1" fill="${COL.base}"/><rect x="${px+dx*.3}" y="${77-y/max*60}" width="${Math.max(2,dx*.26)}" height="${y/max*60}" rx="1" fill="${COL.corrected}"/>`;if(!c.replay||i%Math.max(1,Math.ceil(pairs.length/8))===0)svg+=`<text x="${px}" y="94" fill="#9bb5c5" font-size="9">${c.replay?pairs[i][0].time.slice(5,10):'+'+pairs[i][0].forecastLead}</text>`;});out.innerHTML=svg+'</svg>';
 const wins=errors.filter(([x,y])=>y<x).length;$('evidenceNote').textContent=`Orange = Base · cyan = R-ICL · ${wins}/${errors.length} positions improve. ${c.replay?'Every valid-time dot is scored separately.':pairs.length<(a?.points.length??0)?'Only leads with matching observations are scored.':c.windowLead?'Only shown leads included; original predictions unchanged.':'All archived leads included; chart values use original predictions.'}`;
}
hit(e,click){this.mouse.set(e.clientX/innerWidth*2-1,-e.clientY/innerHeight*2+1);this.ray.setFromCamera(this.mouse,app.manager.camera);let hit=this.ray.intersectObjects(app.track.nodes.filter(n=>n.visible)).find(h=>h.point.clone().normalize().dot(app.manager.camera.position.clone().sub(h.point))>0);if(!hit){
 const text=app.region.hover(this.ray.ray),tip=$('tooltip');tip.textContent=text;tip.style.display=text?'block':'none';
 tip.style.whiteSpace='pre-line';tip.style.left=Math.min(innerWidth-280,e.clientX+14)+'px';tip.style.top=Math.min(innerHeight-115,e.clientY+14)+'px';return
}app.region.clearHover();let {p,id}=hit.object.userData,text=`${id==='corrected'?'TabPFN · R-ICL':id==='base'?'TabPFN Base':id} · +${p.forecastLead??p.h??0} h\n${p.issuedAt?'Issued '+p.issuedAt+'\n':''}${p.lat.toFixed(3)}° N, ${p.lon.toFixed(3)}° E\n${p.time||p.valid_at_utc||''}`;let tip=$('tooltip');tip.textContent=text;tip.style.whiteSpace='pre-line';tip.style.display='block';tip.style.left=Math.min(innerWidth-270,e.clientX+14)+'px';tip.style.top=Math.min(innerHeight-110,e.clientY+14)+'px';if(click){if(id in modelNames)this.inspectForecastNode(p,id);$('detail').textContent=text;$('detail').style.whiteSpace='pre-line'}}update(){let camera=app.manager.camera;const c=app.current,point=app.currentPosition,base=c.paths.find(p=>p.id==='base')?.points.find(p=>p.time===point?.time),truth=c.observations.find(o=>o.time===point?.time),origin=c.replay?null:c.forecastOrigin;
 const regionModel=$('regionModel').value,arm=regionModel==='base'?'Base':'R-ICL';
 const activeId=regionModel==='base'?'base':'corrected';
 const entry=app.region.fields.find(f=>f.id===activeId)||(regionModel==='both'?app.region.fields[0]:null);
 const mode=$('regionShape').value;
 const cone=app.region.cones?.find(entry=>entry.id===activeId)?.data;
 const mapped=isCone(mode)?cone?.regions.find(q=>q.point?.h===point?.h):
  mode==='fan'?entry?.region:activeRegion(regionModel==='base'?base:app.currentForecast,+$('level').value);
 const membership=$('regions').checked&&truth&&this.visible.has(entry?.id??activeId)?mapped?.covered:null;
 const regionName=isCone(mode)?arm+' local region':mapped?.kind==='model'?'model fan':mapped?.kind==='conformal'?'conformal fan':arm+' region';
 const observedLabel=membership==null?'Observed · same valid time':entry?.bands?
  'Observed · '+(membership&&entry.polarGrid?
   entry.polarGrid.cells[fanGridCellAt(entry.profile.fan,entry.polarGrid,truth)].name:
   entry.bands[fanBandAt(entry.profile.fan,entry.bands,truth)].name):
  membership?'Observed · inside '+regionName:'Observed · outside '+regionName;
 const overview=isCone(mode)&&$('regions').checked;
 const values=[['observed',truth,overview?'Observed':observedLabel,COL.observed],
  ['corrected',overview?null:app.currentForecast,'R-ICL'+(truth?' · '+GeoProjection.distance(point,truth).toFixed(0)+' km':''),COL.corrected],
  ['base',overview?null:base,'Base'+(truth&&base?' · '+GeoProjection.distance(base,truth).toFixed(0)+' km':''),COL.base],
  ['origin',origin,overview?'Issue-time position':'Known origin · '+c.issue.slice(5,16).replace('T',' '),'#c3d1db']];
 const container=$('mapLabels'),nextKey=values.map(([id,p,t])=>`${id}|${p?.lat}|${p?.lon}|${t}|${this.visible.has(id)}`).join(';');
 if(this.markerKey!==nextKey){
  this.markerKey=nextKey;this.markerLabels=[];container.replaceChildren();
  for(const [id,p,text,color] of values){
   if(!p||id!=='origin'&&!this.visible.has(id))continue;
   const el=document.createElement('div'),line=document.createElement('div');el.className='map-label';el.textContent=text;el.style.color=color;
   line.className='map-leader';line.style.background=color;container.append(line,el);
   this.markerLabels.push({id,el,line,v:GeoProjection.v(p.lat,p.lon,1.018)});
  }
 }
 const left=document.querySelector('.left').getBoundingClientRect().right+6,right=document.querySelector('.right').getBoundingClientRect().left-6;
 const top=$('views').getBoundingClientRect().bottom+4,bottom=Math.min(document.querySelector('.timeline').getBoundingClientRect().top-4,$('evidence').getBoundingClientRect().height?$('evidence').getBoundingClientRect().top-4:innerHeight);
 const overlap=(a,b)=>a.x<b.x+b.w+4&&a.x+a.w+4>b.x&&a.y<b.y+b.h+4&&a.y+a.h+4>b.y;
 const labels=this.markerLabels.map(item=>{
  const {v}=item,pos=v.clone().project(camera);
  return {...item,x:(pos.x+1)*innerWidth/2,y:(1-pos.y)*innerHeight/2,front:v.dot(camera.position.clone().sub(v))>0&&pos.z<1};
 });
 const occupied=labels.filter(p=>p.front).map(p=>({x:p.x-3,y:p.y-3,w:6,h:6}));
 for(const {id,el,line,x,y,front} of labels){
  el.style.display=front?'block':'none';line.hidden=true;
  if(!front)continue;
  const w=el.offsetWidth,h=el.offsetHeight,d=10;
  const attempts=[[x+d,y-h-d],[x+d,y+d],[x-w-d,y-h-d],[x-w-d,y+d],[x-w/2,y-h-2*d],[x-w/2,y+2*d]];
  const box=attempts.map(([x,y])=>({x,y,w,h})).find(r=>r.x>=left&&r.x+w<=right&&r.y>=top&&r.y+h<=bottom&&!occupied.some(o=>overlap(r,o)));
  if(!box){el.style.display='none';continue}
  occupied.push(box);el.style.left=box.x+'px';el.style.top=box.y+'px';
  const ex=Math.max(box.x,Math.min(box.x+w,x)),ey=Math.max(box.y,Math.min(box.y+h,y));
  line.hidden=false;line.style.left=x+'px';line.style.top=y+'px';line.style.width=Math.hypot(ex-x,ey-y)+'px';line.style.transform=`rotate(${Math.atan2(ey-y,ex-x)}rad)`;
 }
 app.region.updateLabels(camera,occupied,{left,right,top,bottom},overlap);
 for(let {el,v} of this.labels){let front=v.dot(camera.position.clone().sub(v))>0,p=v.clone().project(camera);el.style.display=front&&p.z<1?'block':'none';el.style.left=((p.x+1)*innerWidth/2)+'px';el.style.top=((-p.y+1)*innerHeight/2)+'px'}}destroy(){this.labels.forEach(l=>l.el.remove())}}
class Application{async init(){await stage(0,'Loading forecast archive');const [cases,coast,probability]=await Promise.all([loadArchiveAsset('forecasts.json'),loadArchiveAsset('coastline.json'),loadArchiveAsset('probability-field-924bb7f11a80.json')]);this.probabilityLibrary=probability;this.cases=ForecastViews.rollingViews(DataAdapter.normalize(cases));this.cases.push(...DataAdapter.normalize(this.probabilityLibrary.rollingCycles??[]));attachProbabilityFields(this.cases,this.probabilityLibrary);await stage(1,'Building WebGL scene');this.manager=new SceneManager();await stage(2,'Generating ocean, land and atmosphere');this.earth=new EarthRenderer(this.manager.scene,coast);this.atmosphere=new AtmosphereRenderer(this.manager.scene);this.weather=new WeatherEffects(this.manager.scene);await stage(3,'Preparing storm and forecast geometry');this.storm=new TyphoonSystem(this.manager.scene);this.track=new TrackRenderer(this.manager.scene);this.region=new ConformalRegionRenderer(this.manager.scene);this.windRegion=new WindRadiusRenderer(this.manager.scene);this.camera=new CameraController(this.manager);this.timeline=new TimelineController();await stage(4,'Connecting scientific controls');this.ui=new UIController();this.ui.populate();await stage(5,'Compiling procedural materials');this.manager.renderer.compile(this.manager.scene,this.manager.camera);this.elapsed=0;this.intro=false;$('introSkip').style.display='none';this.frame();this.manager.start();await stage(6,'Ready');$('loading').style.display='none';window.typhoonLab={app:this,GeoProjection,DataAdapter};}focus(){let pts=this.current.paths.filter(p=>['base','corrected'].includes(p.id)).flatMap(p=>p.points);let vec=pts.reduce((s,p)=>s.add(GeoProjection.v(p.lat,p.lon)),new THREE.Vector3()).normalize();return{lat:Math.asin(vec.y)*180/Math.PI,lon:Math.atan2(-vec.z,vec.x)*180/Math.PI}}load(i){
 const initial=!this.currentSource;
 this.currentSource=this.cases[i];const raw=this.currentSource,picker=$('forecastWindow'),previous=initial&&(raw.paperFigure||raw.showcase)?'48':picker.value||'all';
 picker.replaceChildren();
 const max=Math.max(...raw.paths.flatMap(path=>path.points.map(p=>p.forecastLead)));
 picker.add(new Option(`Full archived forecast · ${max} h`,'all'));
 const leads=[...new Set((raw.paths.find(p=>p.id==='base')||raw.paths[0]).points.map(p=>p.forecastLead))].sort((a,b)=>a-b);
 if(!raw.replay){for(const h of leads.filter(h=>h<max).sort((a,b)=>Number(![24,48,72].includes(a))-Number(![24,48,72].includes(b))||a-b))picker.add(new Option(`Through +${h} h`,h));
  if(!leads.includes(3)){const option=new Option('3 h · no archived predictions','unavailable');option.disabled=true;picker.add(option)}
 }
 picker.value=[...picker.options].some(o=>o.value===previous&&!o.disabled)?previous:'all';
 if(this.ui.view==='cycles'&&leads.includes(this.ui.cycleLead))picker.value=this.ui.cycleLead===max?'all':String(this.ui.cycleLead);
 $('forecastWindowControls').hidden=!!raw.replay||this.ui.view==='cycles';
 $('otherWindows').hidden=$('forecastWindowControls').hidden;
 const presets=$('windowPresets');presets.replaceChildren();
 if(!raw.replay)for(const h of [24,48,72]){
  if(!leads.includes(h))continue;
  const value=h===max?'all':String(h),button=document.createElement('button');
  button.type='button';button.textContent=h+' h';button.setAttribute('aria-label','Show '+h+' h forecast window');
  button.setAttribute('aria-pressed',String(picker.value===value));
  button.onclick=()=>{picker.value=value;this.load(i)};
  presets.append(button);
 }
 if(!presets.children.length&&!$('otherWindows').hidden){$('otherWindows').open=true;$('advancedSettings').open=true;}
 this.current=ForecastViews.window(raw,picker.value);$('issueSelect').value=i;this.regionKey=null;this.readoutKey=null;this.timeline.set(this.current);this.ui.load(this.current);this.track.load(this.current,this.ui.colors);this.ui.dashboard?.update(this.current,activePlaybackPoint(this.current,this.timeline.h),true);this.changed();this.frame()}frame(){this.camera.fit(this.current,this.ui.visible)}changed(metrics=true){
 this.track.update($('regions').checked&&isCone($('regionShape').value)?this.timeline.max:this.timeline.h,this.ui.visible);
 const active=activePlaybackPoint(this.current,this.timeline.h),h=active?.h;
 const overview=isCone($('regionShape').value);
 const key=[this.current.issue,this.current.branch,overview?'overview':h,$('level').value,$('maximumRadius').value,$('boundedCone').checked,$('regionModel').value,
  $('regionShape').value,$('regions').checked,$('probabilityLabels').value,$('showSamples').checked,$('localEllipses').checked,...this.ui.visible].join('|');
 if(key!==this.regionKey){
  this.region.load(this.current,+$('level').value,h,$('regionModel').value,.62);
  this.regionKey=key;this.ui.uncertaintyReadout(this.current,h);
 }
 if(metrics)this.ui.metrics();
 const path=this.current.paths.find(p=>p.id==='corrected')||this.current.paths[0],ps=path.points;
 const selected=ps.filter(p=>p.h<=this.timeline.h+.001).at(-1),p=selected||(!this.current.replay?this.current.forecastOrigin:null)||ps[0];
 this.currentPosition=p;this.currentForecast=selected;
 this.ui.dashboard?.update(this.current,selected);
 this.track.guide(this.current,h,this.ui.visible,$('correctionLens').checked);
 const displayedRegion=overview?this.region.cones?.find(cone=>cone.geometry):this.region.fields?.[0];
 $('legendRegion').hidden=!$('regions').checked||!displayedRegion;
 $('legendRegionText').textContent=overview?
  percent(+$('level').value)+($('regionShape').value==='corridorCone'?' cross-track':' pointwise cone'):'Centre uncertainty';
 for(const button of $('caseNotesContent').querySelectorAll('[data-turn-lead]')){
  const active=p.h===+button.dataset.turnLead;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
 }this.storm.setPosition(p);this.storm.group.scale.setScalar(.48);this.windRegion.load(p,p.windRadii,$('windRadii').checked);
 this.track.current(this.current,p.h,this.ui.visible,$('errorLinks').checked);
 $('position').textContent=`${p.lat.toFixed(2)}° N · ${p.lon.toFixed(2)}° E`;
 $('currentTime').textContent=`${selected?'R-ICL · +'+p.forecastLead+' h':'Known issue-time position'} · ${p.time.slice(5,16).replace('T',' ')} UTC`;
 const aa=this.current.paths.find(q=>q.id==='base')?.points.find(q=>q.time===p.time),obs=this.current.observations.find(o=>Date.parse(o.time)===Date.parse(p.time));
 const coords=q=>`${q.lat.toFixed(2)}° N, ${q.lon.toFixed(2)}° E`;
 const ea=aa&&obs?GeoProjection.distance(aa,obs):null,eb=selected&&obs?GeoProjection.distance(selected,obs):null,m=Math.max(ea||0,eb||0,1),delta=ea!=null&&eb!=null?ea-eb:null;
 $('detail').innerHTML=`<div class="pointbox"><div class="metriccaption">Same valid time · current node</div><div class="mini muted">${p.time.slice(0,16).replace('T',' ')} UTC</div>${delta!=null?`<div class="nodePair" style="color:${COL.base}"><span>Base</span><b>${ea.toFixed(1)} km</b></div><i style="display:block;height:4px;background:${COL.base};width:${ea/m*100}%"></i><div class="nodePair" style="color:${COL.corrected}"><span>R-ICL</span><b>${eb.toFixed(1)} km</b></div><i style="display:block;height:4px;background:${COL.corrected};width:${eb/m*100}%"></i><div class="${delta>=0?'good':'bad'}" style="margin-top:6px">${delta>=0?'Closer by':'Farther by'} ${Math.abs(delta).toFixed(1)} km at this node</div>`:'<div class="muted">'+(obs?'Known origin · no forecast error at +0 h':'Observation unavailable · forecast only')+'</div>'}<details><summary>Coordinates</summary>Issued ${selected?.issuedAt?.slice(5,16).replace('T',' ')||this.current.issue.slice(5,16).replace('T',' ')} UTC<br>Observed: ${obs?coords(obs)+(obs.agency?' · '+obs.agency:''):'Observation unavailable'}<br><span style="color:${COL.base}">Base: ${aa?coords(aa):'Unavailable'}</span><br><span style="color:${COL.corrected}">R-ICL: ${selected?coords(selected):'Not yet issued for this lead'}</span></details></div>`;
 if($('follow').checked&&this.timeline.play){const key=[this.current.stormId,this.current.experiment,p.time].join('|');if(this.followKey!==key){this.followKey=key;this.camera.go('close',p)}}else this.followKey=null}update(dt){this.elapsed+=dt;if(this.intro&&this.elapsed>3.5){this.intro=false;$('introSkip').style.display='none';this.camera.go('regional',this.focus())}if(this.touring){this.tourElapsed=(this.tourElapsed||0)+dt;if(this.tourElapsed>5){this.tourElapsed=0;this.ui.cycle(1)}}this.timeline.update(dt);this.camera.update(dt);this.earth.update(this.elapsed);this.storm.update(this.elapsed);this.ui.update()}}
app=new Application();app.init().catch(e=>{$('stage').textContent='Unable to initialize: '+e.message;console.error(e)});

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
const coneStrategies={global:'Global calibration',local:'Storm-local calibration',localSplit:'Storm-local split (CMC protocol)',motion:'Motion-conditioned calibration',
 hybrid:'Local–global adaptive',existing:'Original motion and recent-error scales'};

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

function recentAxisFactors(history,cutoff,lead,library,model){
 const byFix=new Map();
 for(const row of history){
  if(row.valid<cutoff-48*3600000||row.time>=cutoff||row.lead>lead||!row.offset)continue;
  if(!byFix.has(row.valid)||byFix.get(row.valid).lead<row.lead)byFix.set(row.valid,row);
 }
 const rows=[...byFix.values()].sort((a,b)=>a.valid-b.valid).slice(-6);
 if(rows.length<3)return {n:rows.length,factors:null};
 const ratios=rows.map(row=>{
  const k=model+':'+row.lead,trained=coneLocalShape({field:library.groups[k],motion:library.motion[k]},'legacyEllipse');
  return [Math.abs(row.offset[0])/trained.along,Math.abs(row.offset[1])/trained.cross];
 });
 return {n:rows.length,factors:[0,1].map(i=>quantileSorted(ratios.map(r=>r[i]).sort((a,b)=>a-b),.5))};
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

function stormConeShape(info,strategy,motion,context=null,shrink=6){
 if(strategy==='global'||strategy==='local')return coneLocalShape(info,'legacyEllipse');
 const axes=conditionalConeAxes(info,motion,strategy==='existing'?context?.recent:null);
 if(strategy!=='hybrid'||!context?.factors)return ellipseConeShape(...axes);
 const blend=context.n/(context.n+shrink);
 return ellipseConeShape(...axes.map((axis,i)=>Math.max(5,axis*(1-blend+blend*context.factors[i]))));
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

function coneLocalRegion(point,mode,level,preset,strategy='existing',raw=false,shrink=6){
 const archived=point?.calibratedCone;
 if(archived){
  const radius=archived.radii[preset??'unbounded'],values=raw?archived.raw?.[mode]:archived.quantiles[mode]?.[preset??'unbounded'];
  const q=values?.[coneLevels.indexOf(level)],n=archived.n;
  const corridor=mode==='corridorCone',shape=mode==='circle'?{radial:()=>1,max:1,cross:1,crossWidth:2}:
   ellipseConeShape(...archived.axes);
  if(q==null||radius!=null&&q*(corridor?shape.cross:shape.max)>radius)
   return {n,radius,reason:!values?'no compatible KDE':Math.ceil((n+1)*level)>n?'too few earlier errors':'radius limit'};
  return {...scaledConeRegion(point,archived.bearing,shape,q,raw?0:n,null,radius,corridor),
   scale:archived.axes,distribution:archived.distribution,source:archived.source,fitN:archived.fitN,last:archived.last,raw};
 }
 const info=point?.probability;
 if(!info?.motion?.fit.length)return {reason:'no compatible residuals',n:0};
 const radius=preset?info.profiles[preset]?.radius:null;
 const cutoff=info.calibrationCutoff??Date.parse(point.issuedAt);
 const corridor=mode==='corridorCone',conditional=mode==='ellipse'||corridor;
 const shaped=strategy!=='existing'&&conditional&&Boolean(info.stormConeContext);
 const localN=info.stormConeContext?.local.length??0;
 const split=shaped&&strategy==='localSplit';
 const local=shaped&&(split||strategy==='local'||strategy==='hybrid'&&!raw&&localN>=6);
 const localRows=local?[...info.stormConeContext.local].sort((a,b)=>a.time-b.time):[];
 const fit=split?localRows.slice(0,4).map(r=>r.offset):info.motion.fit;
 if(split&&fit.length<4)return {reason:'too few earlier errors for a local scale fit',n:0,localN};
 const shape=split?ellipseConeShape(...[0,1].map(i=>Math.max(5,quantileSorted(fit.map(e=>Math.abs(e[i])).sort((a,b)=>a-b),.5)))):
  shaped?stormConeShape(info,local?'local':strategy,info.geometry?.motion,info.axisFactors,shrink):coneLocalShape(info,mode);
 const score=(a,b,s)=>corridor?Math.abs(b)/s.cross:Math.hypot(a,b)/s.radial(Math.atan2(b,a));
 const extent=s=>corridor?s.cross:s.max;
 const cohort=local?localRows.slice(split?4:0).map(r=>[r.time,...r.offset]):
  info.motion.cal.filter(([time])=>time<cutoff);
 const source=split?'Earlier same-storm residuals · first four for scales, remainder for calibration':
  local?'Mature same-storm residuals at the same lead':
  info.rollingHistory?'Mature rolling residuals':'Disjoint historical OOS calibration storms';
 const distribution=raw||info.rollingHistory?null:[.5,.9].map(level=>[1,2].map(i=>{
  const values=cohort.map(row=>Math.abs(row[i])).sort((a,b)=>a-b);
  return values.length?quantileSorted(values,level):null;
 }));
 if(raw){
  const scores=fit.map(([a,b])=>score(a,b,shape)).sort((a,b)=>a-b);
  const q=quantileSorted(scores,level);
  if(radius!=null&&q*extent(shape)>radius)return {reason:'radius limit',n:0,radius};
  return {...scaledConeRegion(point,info.bearing,shape,q,0,null,radius,corridor),
   raw:true,scale:[shape.along??1,shape.cross??1],source:'Fitting residual quantiles',fitN:scores.length};
 }
 const errors=local?cohort.map(([,a,b])=>[score(a,b,shape),extent(shape)]):info.rollingHistory?
  info.rollingHistory.filter(row=>row.time<cutoff).map(({point,truth})=>{
   const [a,b]=fieldCoordinates(point,point.probability.bearing,truth);
   const own=conditional?coneLocalShape(point.probability,mode):shape;
   return [score(a,b,own),extent(own)];
  }):historicalConeScores(info,mode,shape,score,extent,shaped?strategy:'existing',shrink).filter(row=>row.time<cutoff).map(row=>row.score);
 // Bounded mode admits only complete local shapes within the chosen radius.
 // Scores beyond that admissible family are treated as +Infinity.
 const finite=errors.filter(([s,scale])=>radius==null||s*scale<=radius).map(([s])=>s).sort((a,b)=>a-b);
 const n=errors.length,k=Math.ceil((n+1)*level),q=finite[k-1];
 const last=cohort.length?new Date(Math.max(...cohort.map(row=>row[0]))).toISOString():null;
 if(q==null||radius!=null&&q*extent(shape)>radius)return {n,finite:finite.length,radius,source,distribution,fitN:fit.length,last,
  scale:[shape.along??1,shape.cross??1],localN,
  reason:k>n?'too few earlier errors':'radius limit'};
 return {...scaledConeRegion(point,info.bearing,shape,q,n,finite.length,radius,corridor),
  source,distribution,scale:[shape.along??1,shape.cross??1],localN,fitN:fit.length,last};
}

function scaledConeRegion(point,bearing,shape,q,n,finite,radius,corridor){
 const radial=angle=>Math.max(.02,q*shape.radial(angle));
 const d=TAU/128;
 let area=0;
 for(let i=0;i<128;i++)area+=2*R*R*Math.sin(radial((i+.5)*d)/(2*R))**2*d;
 const error=point.truth?fieldCoordinates(point,bearing,{lat:point.truth[0],lon:point.truth[1]}):null;
 const score=error&&(corridor?Math.abs(error[1])/shape.cross:Math.hypot(...error.slice(0,2))/shape.radial(Math.atan2(error[1],error[0])));
 return {point,radial,area:corridor?null:area,n,finite,q,bearing,max:Math.max(.02,q*(corridor?shape.cross:shape.max)),
  at:corridor?null:radial(0),ct:Math.max(.02,shape.crossWidth*q/2),corridor,
  width:Math.max(.04,shape.crossWidth*q),covered:error?score<=q+1e-10:null};
}

function historicalConeScores(info,mode,shape,score,extent,strategy='existing',shrink=6){
 const cache=coneHistoricalScores.get(info.motion)??new Map();
 coneHistoricalScores.set(info.motion,cache);
 const key=[mode,strategy,shrink].join('|');
 if(!cache.has(key))cache.set(key,info.motion.cal.map(([time,a,b,speed,heading,turn],i)=>{
  const context=info.coneContext?.cal[i];
  const prior=info.stormConeContext?.historical[i];
  const axisFactors=prior?.[0]===time?{n:prior[1],factors:prior[2]}:null;
  const own=mode==='ellipse'||mode==='corridorCone'?
   stormConeShape(info,strategy,[speed,heading,turn],strategy==='existing'?
    {recent:context?.[0]===time?context[1]:null}:axisFactors,shrink):shape;
  return {time,score:[score(a,b,own),extent(own)]};
 }));
 return cache.get(key);
}

function forecastCone(c,path,mode,level,preset,strategy='existing',raw=false){
 const options=[path.id,mode,level,preset,strategy,raw].join('|'),cache=coneCache.get(c)??new Map();
 coneCache.set(c,cache);
 if(cache.has(options))return cache.get(options);
 const issue=Date.parse(c.issue),points=path.points.filter(p=>p.forecastLead>0),ordered=points.length&&points.every((p,i)=>
  Date.parse(p.issuedAt)===issue&&p.forecastLead%6===0&&(!i||p.forecastLead>points[i-1].forecastLead)&&
  Date.parse(p.time)===issue+p.forecastLead*3600000);
 const result={points,regions:[],geometry:null};
 if(c.replay||!ordered)result.reason='A single issue on the 6 h forecast grid is required.';
 else{
  result.regions=points.map(p=>coneLocalRegion(p,mode,level,preset,strategy,raw,paperShowcase.adaptiveValidation?.shrink??6));
  const missing=new Map();
  result.regions.forEach((region,i)=>{
   if(region.reason)missing.set(region.reason,[...(missing.get(region.reason)??[]),'+'+points[i].forecastLead+' h']);
  });
  const present=points.filter((_,i)=>result.regions[i].radial);
  result.partial=present.length>0&&(missing.size>0||present.length!==points.at(-1).forecastLead/6);
  if(missing.size||result.partial)result.reason=(present.length?'Partial forecast cone · '+present.length+'/'+points.at(-1).forecastLead/6+' grid leads':'Cone unavailable')+
   (missing.size?' · '+[...missing].map(([reason,leads])=>leads.join(', ')+' ('+reason+')').join('; '):'')+'.';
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
 const available=cone?.regions.filter(r=>r.radial)??[];
 if(!available.length)return null;
 coneMeshCache.delete(cone);
 coneMeshCache.set(cone,true);
 if(coneMeshCache.size>10){
  const oldest=coneMeshCache.keys().next().value;
  coneMeshCache.delete(oldest);oldest.geometry=null;
 }
 if(cone.geometry)return cone.geometry;
 const groups=[];
 for(const region of available){
  if(groups.at(-1)?.at(-1).point.forecastLead+6===region.point.forecastLead)groups.at(-1).push(region);
  else groups.push([region]);
 }
 const projection=coneProjection([...available.map(r=>r.point),...(origin?[origin]:[])]);
 const slices=groups.flatMap(group=>{
  const nodes=interpolatedConeNodes(group,group[0].point.forecastLead===6?origin:null);
  return group[0].corridor?corridorPatches(nodes,projection):coneSlices(nodes,projection);
 });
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
const paperShowcase={"issue":"2026-10-21T12:00:00Z","additions":[{"id":"ATCF:CMC/TECHNUM:03","label":"ATCF CMC","protocol":"ATCF TECHNUM 03","points":[{"h":6,"forecastLead":6,"lat":20.0,"lon":126.9,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-21T18:00:00Z"},{"h":12,"forecastLead":12,"lat":20.3,"lon":126.0,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T00:00:00Z"},{"h":18,"forecastLead":18,"lat":20.7,"lon":125.5,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T06:00:00Z"},{"h":24,"forecastLead":24,"lat":21.2,"lon":124.9,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T12:00:00Z"},{"h":30,"forecastLead":30,"lat":22.0,"lon":124.3,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T18:00:00Z"},{"h":36,"forecastLead":36,"lat":22.9,"lon":123.6,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T00:00:00Z"},{"h":42,"forecastLead":42,"lat":24.0,"lon":123.0,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T06:00:00Z"},{"h":48,"forecastLead":48,"lat":24.9,"lon":122.3,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T12:00:00Z"},{"h":54,"forecastLead":54,"lat":25.0,"lon":122.1,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T18:00:00Z"},{"h":60,"forecastLead":60,"lat":25.9,"lon":122.7,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T00:00:00Z"},{"h":66,"forecastLead":66,"lat":27.4,"lon":123.0,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T06:00:00Z"},{"h":72,"forecastLead":72,"lat":28.5,"lon":123.5,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T12:00:00Z"}]},{"id":"ATCF:UKM/TECHNUM:03","label":"ATCF UKM","protocol":"ATCF TECHNUM 03","points":[{"h":6,"forecastLead":6,"lat":20.0,"lon":126.8,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-21T18:00:00Z"},{"h":12,"forecastLead":12,"lat":20.3,"lon":125.8,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T00:00:00Z"},{"h":18,"forecastLead":18,"lat":20.8,"lon":125.0,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T06:00:00Z"},{"h":24,"forecastLead":24,"lat":21.1,"lon":124.4,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T12:00:00Z"},{"h":30,"forecastLead":30,"lat":21.9,"lon":123.8,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T18:00:00Z"},{"h":36,"forecastLead":36,"lat":22.7,"lon":122.9,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T00:00:00Z"},{"h":42,"forecastLead":42,"lat":23.4,"lon":122.1,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T06:00:00Z"},{"h":48,"forecastLead":48,"lat":23.4,"lon":121.7,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T12:00:00Z"},{"h":54,"forecastLead":54,"lat":24.3,"lon":121.8,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T18:00:00Z"},{"h":60,"forecastLead":60,"lat":23.3,"lon":121.5,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T00:00:00Z"},{"h":66,"forecastLead":66,"lat":25.8,"lon":120.8,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T06:00:00Z"},{"h":72,"forecastLead":72,"lat":26.4,"lon":121.0,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T12:00:00Z"}]},{"id":"Chronos-Bolt-small","label":"Chronos-Bolt-small","protocol":"champi_tsfm_operations_v1","replay":true,"points":[{"h":6,"forecastLead":6,"lat":19.87508755878045,"lon":126.91164447488842,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-21T18:00:00Z"},{"h":12,"forecastLead":12,"lat":20.483537738391867,"lon":125.86918743199402,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T00:00:00Z"},{"h":18,"forecastLead":18,"lat":21.093117763273888,"lon":124.87295727947611,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T06:00:00Z"},{"h":24,"forecastLead":24,"lat":21.696195511480415,"lon":123.91315245971441,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T12:00:00Z"},{"h":30,"forecastLead":30,"lat":22.31064623913189,"lon":123.03582089926795,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T18:00:00Z"},{"h":36,"forecastLead":36,"lat":22.916824879283304,"lon":122.14244891561162,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T00:00:00Z"},{"h":42,"forecastLead":42,"lat":23.50441323291942,"lon":121.20312363913257,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T06:00:00Z"},{"h":48,"forecastLead":48,"lat":24.088333633602065,"lon":120.25167439409029,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T12:00:00Z"},{"h":54,"forecastLead":54,"lat":24.67554025458504,"lon":119.34161864675076,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T18:00:00Z"},{"h":60,"forecastLead":60,"lat":25.251192298551036,"lon":118.38154302849944,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T00:00:00Z"},{"h":66,"forecastLead":66,"lat":25.83362456153851,"lon":117.44960613230342,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T06:00:00Z"},{"h":72,"forecastLead":72,"lat":26.420028749032635,"lon":116.54102202902777,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T12:00:00Z"}]},{"id":"Chronos-2","label":"Chronos-2","protocol":"champi_tsfm_operations_v1","replay":true,"points":[{"h":6,"forecastLead":6,"lat":19.906897591724167,"lon":126.91527726493382,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-21T18:00:00Z"},{"h":12,"forecastLead":12,"lat":20.50264262345001,"lon":125.94545480936176,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T00:00:00Z"},{"h":18,"forecastLead":18,"lat":21.102971172663384,"lon":124.96990854510153,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T06:00:00Z"},{"h":24,"forecastLead":24,"lat":21.705594823191596,"lon":124.04857118641041,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T12:00:00Z"},{"h":30,"forecastLead":30,"lat":22.29264982613659,"lon":123.12513205654238,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T18:00:00Z"},{"h":36,"forecastLead":36,"lat":22.88980545335024,"lon":122.22876800649459,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T00:00:00Z"},{"h":42,"forecastLead":42,"lat":23.479696657751084,"lon":121.32745033176877,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T06:00:00Z"},{"h":48,"forecastLead":48,"lat":24.074384248631787,"lon":120.4390050863285,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T12:00:00Z"},{"h":54,"forecastLead":54,"lat":24.645897349094437,"lon":119.47711240499069,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T18:00:00Z"},{"h":60,"forecastLead":60,"lat":25.21222055733224,"lon":118.52258706116652,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T00:00:00Z"},{"h":66,"forecastLead":66,"lat":25.784288743281067,"lon":117.56769346982833,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T06:00:00Z"},{"h":72,"forecastLead":72,"lat":26.335329557971757,"lon":116.58063880791258,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T12:00:00Z"}]},{"id":"Moirai-1.1-R-small","label":"Moirai-1.1-R-small","protocol":"champi_tsfm_operations_v1","replay":true,"points":[{"h":6,"forecastLead":6,"lat":19.89407621014816,"lon":127.00602585182713,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-21T18:00:00Z"},{"h":12,"forecastLead":12,"lat":20.50066900647126,"lon":126.14277201322852,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T00:00:00Z"},{"h":18,"forecastLead":18,"lat":21.119619630939876,"lon":125.0705997819042,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T06:00:00Z"},{"h":24,"forecastLead":24,"lat":21.701557995426842,"lon":124.09111754700211,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T12:00:00Z"},{"h":30,"forecastLead":30,"lat":22.286560551654322,"lon":123.03053304496092,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-22T18:00:00Z"},{"h":36,"forecastLead":36,"lat":22.91896766170935,"lon":122.10363511523582,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T00:00:00Z"},{"h":42,"forecastLead":42,"lat":23.46357366771394,"lon":121.10867108982484,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T06:00:00Z"},{"h":48,"forecastLead":48,"lat":24.03044785391234,"lon":120.06672942803914,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T12:00:00Z"},{"h":54,"forecastLead":54,"lat":24.576869734746662,"lon":118.85950991603295,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-23T18:00:00Z"},{"h":60,"forecastLead":60,"lat":25.032299183083122,"lon":117.9552593562729,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T00:00:00Z"},{"h":66,"forecastLead":66,"lat":25.666025916129232,"lon":116.9836614059065,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T06:00:00Z"},{"h":72,"forecastLead":72,"lat":26.13144870685485,"lon":115.83415550819888,"issuedAt":"2026-10-21T12:00:00Z","time":"2026-10-24T12:00:00Z"}]}],"cones":{"paper_raw_coordinates|2026-10-21T12:00:00Z|ATCF:CMC/TECHNUM:03":{"source":"Earlier CHAMPI ATCF cycles \u00b7 same aid and TECHNUM 03","nodes":{"6":{"lat":20.0,"lon":126.9,"bearing":-1.2269172367288568,"n":9,"fitN":4,"fitEnd":"2026-10-16T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[61.41693586595839,10.338949345397129],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":75},"raw":{"ellipse":[1.6771503,1.9717339,3.2251656,4.1893439,4.6714331],"circle":[71.6122136,79.5684708,89.3725554,96.914159,100.6849608],"corridorCone":[1.0,1.0941427,2.6569671,3.8591398,4.4602261]},"distribution":[[23.175,26.277],[44.147,53.052]],"quantiles":{"ellipse":{"unbounded":[2.5694072,3.8834828,5.1460006,5.1568841,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[39.2828834,56.6297221,62.0635505,62.1366705,null],"tight":[null,null,null,null,null],"reference":[39.2828834,null,null,null,null],"adaptive":[39.2828834,56.6297221,62.0635505,62.1366705,null]},"corridorCone":{"unbounded":[2.541549,3.8036641,5.1301171,5.136017,null],"tight":[2.541549,null,null,null,null],"reference":[2.541549,3.8036641,null,null,null],"adaptive":[2.541549,3.8036641,5.1301171,5.136017,null]}}},"12":{"lat":20.3,"lon":126.0,"bearing":-1.047369256932307,"n":7,"fitN":4,"fitEnd":"2026-10-17T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[108.68518943594809,53.6259279232038],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":120},"raw":{"ellipse":[1.4254897,1.6548454,1.7402645,1.8059715,1.838825],"circle":[121.7931115,132.3604585,140.349715,146.4952969,149.5680878],"corridorCone":[1.0,1.2881568,1.3410558,1.3817474,1.4020931]},"distribution":[[31.08,31.38],[61.262,55.003]],"quantiles":{"ellipse":{"unbounded":[0.7534835,1.1087388,1.1462839,null,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[0.7534835,null,null,null,null]},"circle":{"unbounded":[48.6156661,65.9122657,84.2335954,null,null],"tight":[48.6156661,null,null,null,null],"reference":[48.6156661,65.9122657,null,null,null],"adaptive":[48.6156661,65.9122657,84.2335954,null,null]},"corridorCone":{"unbounded":[0.5851705,0.9709988,1.1077019,null,null],"tight":[0.5851705,0.9709988,1.1077019,null,null],"reference":[0.5851705,0.9709988,1.1077019,null,null],"adaptive":[0.5851705,0.9709988,1.1077019,null,null]}}},"18":{"lat":20.7,"lon":125.5,"bearing":-0.8529197555707366,"n":8,"fitN":4,"fitEnd":"2026-10-17T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[135.0635022857607,74.85942767338128],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":162},"raw":{"ellipse":[1.5637649,1.6119493,1.6276089,1.6396547,1.6456776],"circle":[158.2810331,165.3516361,178.7833451,189.1154289,194.2814709],"corridorCone":[1.0,1.2257862,1.2689865,1.3022176,1.3188331]},"distribution":[[47.905,45.947],[88.161,86.155]],"quantiles":{"ellipse":{"unbounded":[0.922926,1.1166425,1.3661471,null,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[0.922926,1.1166425,null,null,null]},"circle":{"unbounded":[85.7832597,100.904243,118.018176,null,null],"tight":[85.7832597,null,null,null,null],"reference":[85.7832597,100.904243,null,null,null],"adaptive":[85.7832597,100.904243,118.018176,null,null]},"corridorCone":{"unbounded":[0.6510467,1.1034098,1.2616836,null,null],"tight":[0.6510467,1.1034098,null,null,null],"reference":[0.6510467,1.1034098,1.2616836,null,null],"adaptive":[0.6510467,1.1034098,1.2616836,null,null]}}},"24":{"lat":21.2,"lon":124.9,"bearing":-0.7255657489916655,"n":6,"fitN":4,"fitEnd":"2026-10-18T00:00:00Z","last":"2026-10-21T00:00:00Z","axes":[157.47593725933564,94.94976866771628],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":194},"raw":{"ellipse":[1.4451239,1.4660593,1.4987675,1.5239276,1.5365077],"circle":[190.7857839,195.9976171,205.2588491,212.3828737,215.944886],"corridorCone":[1.0,1.0301143,1.1199358,1.1890293,1.223576]},"distribution":[[55.983,43.062],[94.568,79.853]],"quantiles":{"ellipse":{"unbounded":[0.8422388,0.842383,0.9361658,null,null],"tight":[null,null,null,null,null],"reference":[0.8422388,0.842383,0.9361658,null,null],"adaptive":[0.8422388,0.842383,0.9361658,null,null]},"circle":{"unbounded":[80.7633347,102.3497195,125.9085604,null,null],"tight":[80.7633347,102.3497195,null,null,null],"reference":[80.7633347,102.3497195,125.9085604,null,null],"adaptive":[80.7633347,102.3497195,125.9085604,null,null]},"corridorCone":{"unbounded":[0.5746061,0.8374311,0.844574,null,null],"tight":[0.5746061,0.8374311,0.844574,null,null],"reference":[0.5746061,0.8374311,0.844574,null,null],"adaptive":[0.5746061,0.8374311,0.844574,null,null]}}},"30":{"lat":22.0,"lon":124.3,"bearing":-0.6159003094630059,"n":7,"fitN":4,"fitEnd":"2026-10-17T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[225.11781715143553,101.10645871239032],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":243},"raw":{"ellipse":[1.2954817,1.3303475,1.5245872,1.6740023,1.7487099],"circle":[238.2772044,247.1012612,278.9444562,303.4392216,315.6866043],"corridorCone":[1.0,1.0584223,1.1250271,1.1762616,1.2018788]},"distribution":[[63.353,45.781],[104.499,125.871]],"quantiles":{"ellipse":{"unbounded":[0.627662,1.1223747,1.5265914,null,null],"tight":[null,null,null,null,null],"reference":[0.627662,null,null,null,null],"adaptive":[0.627662,null,null,null,null]},"circle":{"unbounded":[113.2547274,126.8131061,170.8332993,null,null],"tight":[113.2547274,126.8131061,null,null,null],"reference":[113.2547274,126.8131061,170.8332993,null,null],"adaptive":[113.2547274,126.8131061,170.8332993,null,null]},"corridorCone":{"unbounded":[0.4528004,1.0865204,1.4825567,null,null],"tight":[0.4528004,1.0865204,null,null,null],"reference":[0.4528004,1.0865204,1.4825567,null,null],"adaptive":[0.4528004,1.0865204,1.4825567,null,null]}}},"36":{"lat":22.9,"lon":123.6,"bearing":-0.5437471286467561,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[181.96024286134895,139.74495552991561],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":237},"raw":{"ellipse":[1.3801995,1.5120944,1.7458908,1.9257342,2.0156559],"circle":[225.3549236,246.0303725,290.2899146,324.3357162,341.3586171],"corridorCone":[1.0,1.056554,1.0982788,1.1303747,1.1464227]},"distribution":[[42.777,42.404],[117.283,98.769]],"quantiles":{"ellipse":{"unbounded":[0.6240229,0.8087672,0.8087672,null,null],"tight":[0.6240229,0.8087672,0.8087672,null,null],"reference":[0.6240229,0.8087672,0.8087672,null,null],"adaptive":[0.6240229,0.8087672,0.8087672,null,null]},"circle":{"unbounded":[107.9006839,129.4595445,129.4595445,null,null],"tight":[107.9006839,129.4595445,129.4595445,null,null],"reference":[107.9006839,129.4595445,129.4595445,null,null],"adaptive":[107.9006839,129.4595445,129.4595445,null,null]},"corridorCone":{"unbounded":[0.3034371,0.8023742,0.8023742,null,null],"tight":[0.3034371,0.8023742,0.8023742,null,null],"reference":[0.3034371,0.8023742,0.8023742,null,null],"adaptive":[0.3034371,0.8023742,0.8023742,null,null]}}},"42":{"lat":24.0,"lon":123.0,"bearing":-0.5398204442402937,"n":6,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[252.66082144260906,257.0987882246465],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":373},"raw":{"ellipse":[1.3539423,1.5376383,1.5794001,1.6115245,1.6275867],"circle":[344.7690096,392.4533453,403.0061693,411.1237263,415.1825047],"corridorCone":[1.0,1.16806,1.1837767,1.1958664,1.2019112]},"distribution":[[57.131,51.379],[106.181,145.95]],"quantiles":{"ellipse":{"unbounded":[0.4237389,0.461145,0.7567111,null,null],"tight":[0.4237389,0.461145,null,null,null],"reference":[0.4237389,0.461145,0.7567111,null,null],"adaptive":[0.4237389,0.461145,0.7567111,null,null]},"circle":{"unbounded":[108.9271853,116.7454717,194.1788966,null,null],"tight":[108.9271853,116.7454717,null,null,null],"reference":[108.9271853,116.7454717,194.1788966,null,null],"adaptive":[108.9271853,116.7454717,194.1788966,null,null]},"corridorCone":{"unbounded":[0.2449571,0.4219654,0.713393,null,null],"tight":[0.2449571,0.4219654,0.713393,null,null],"reference":[0.2449571,0.4219654,0.713393,null,null],"adaptive":[0.2449571,0.4219654,0.713393,null,null]}}},"48":{"lat":24.9,"lon":122.3,"bearing":-0.8423634148828821,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[299.3422853582891,228.40016329017772],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":419},"raw":{"ellipse":[1.4333416,1.6585459,1.7104342,1.7503482,1.7703053],"circle":[382.9531424,442.9864258,451.2688645,457.6399712,460.8255245],"corridorCone":[1.0,1.1584095,1.2479271,1.3167869,1.3512168]},"distribution":[[55.124,49.383],[79.836,171.792]],"quantiles":{"ellipse":{"unbounded":[0.3061386,0.9099549,0.9099549,null,null],"tight":[0.3061386,null,null,null,null],"reference":[0.3061386,0.9099549,0.9099549,null,null],"adaptive":[0.3061386,0.9099549,0.9099549,null,null]},"circle":{"unbounded":[91.3120101,207.8685615,207.8685615,null,null],"tight":[91.3120101,207.8685615,207.8685615,null,null],"reference":[91.3120101,207.8685615,207.8685615,null,null],"adaptive":[91.3120101,207.8685615,207.8685615,null,null]},"corridorCone":{"unbounded":[0.2162126,0.9097432,0.9097432,null,null],"tight":[0.2162126,0.9097432,0.9097432,null,null],"reference":[0.2162126,0.9097432,0.9097432,null,null],"adaptive":[0.2162126,0.9097432,0.9097432,null,null]}}},"54":{"lat":25.0,"lon":122.1,"bearing":-0.2639689749366532,"n":6,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[379.4165564375986,292.137290738372],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":457},"raw":{"ellipse":[1.3067527,1.3585618,1.5003076,1.6093428,1.6638604],"circle":[452.2343261,462.0382026,516.2395244,557.9328489,578.7795111],"corridorCone":[1.0,1.0577874,1.075036,1.0883042,1.0949383]},"distribution":[[52.242,70.078],[99.162,236.083]],"quantiles":{"ellipse":{"unbounded":[0.3312171,0.7784489,0.9006965,null,null],"tight":[0.3312171,null,null,null,null],"reference":[0.3312171,0.7784489,0.9006965,null,null],"adaptive":[0.3312171,0.7784489,0.9006965,null,null]},"circle":{"unbounded":[100.0755722,228.0354344,274.4798359,null,null],"tight":[100.0755722,228.0354344,null,null,null],"reference":[100.0755722,228.0354344,274.4798359,null,null],"adaptive":[100.0755722,228.0354344,274.4798359,null,null]},"corridorCone":{"unbounded":[0.3139636,0.7753409,0.8409069,null,null],"tight":[0.3139636,0.7753409,0.8409069,null,null],"reference":[0.3139636,0.7753409,0.8409069,null,null],"adaptive":[0.3139636,0.7753409,0.8409069,null,null]}}},"60":{"lat":25.9,"lon":122.7,"bearing":0.3599218197855294,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[362.19611490258046,325.37332863105377],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":496},"raw":{"ellipse":[1.4418687,1.4566333,1.5888604,1.6905736,1.7414302],"circle":[495.4560483,498.1682984,554.7423234,598.2608042,620.0200446],"corridorCone":[1.0,1.0226589,1.05093,1.072677,1.0835505]},"distribution":[[44.188,94.837],[75.821,251.671]],"quantiles":{"ellipse":{"unbounded":[0.3045308,0.8741204,0.8741204,null,null],"tight":[0.3045308,null,null,null,null],"reference":[0.3045308,0.8741204,0.8741204,null,null],"adaptive":[0.3045308,0.8741204,0.8741204,null,null]},"circle":{"unbounded":[100.0755722,287.4319095,287.4319095,null,null],"tight":[100.0755722,287.4319095,287.4319095,null,null],"reference":[100.0755722,287.4319095,287.4319095,null,null],"adaptive":[100.0755722,287.4319095,287.4319095,null,null]},"corridorCone":{"unbounded":[0.2914724,0.8342396,0.8342396,null,null],"tight":[0.2914724,0.8342396,0.8342396,null,null],"reference":[0.2914724,0.8342396,0.8342396,null,null],"adaptive":[0.2914724,0.8342396,0.8342396,null,null]}}},"66":{"lat":27.4,"lon":123.0,"bearing":0.2789237907203511,"n":5,"fitN":4,"fitEnd":"2026-10-18T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[360.0471394579941,361.58307922171446],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":543},"raw":{"ellipse":[1.4575827,1.5411473,1.6823824,1.7910248,1.845346],"circle":[525.9498268,556.4783306,607.0363458,645.9271267,665.3725171],"corridorCone":[1.0,1.0258582,1.1201439,1.1926713,1.228935]},"distribution":[[47.016,57.101],[62.249,255.714]],"quantiles":{"ellipse":{"unbounded":[0.2049148,0.8803887,0.8803887,null,null],"tight":[0.2049148,0.8803887,0.8803887,null,null],"reference":[0.2049148,0.8803887,0.8803887,null,null],"adaptive":[0.2049148,0.8803887,0.8803887,null,null]},"circle":{"unbounded":[73.9660848,318.315117,318.315117,null,null],"tight":[73.9660848,318.315117,318.315117,null,null],"reference":[73.9660848,318.315117,318.315117,null,null],"adaptive":[73.9660848,318.315117,318.315117,null,null]},"corridorCone":{"unbounded":[0.157919,0.8743193,0.8743193,null,null],"tight":[0.157919,0.8743193,0.8743193,null,null],"reference":[0.157919,0.8743193,0.8743193,null,null],"adaptive":[0.157919,0.8743193,0.8743193,null,null]}}},"72":{"lat":28.5,"lon":123.5,"bearing":0.3838738055643942,"n":4,"fitN":4,"fitEnd":"2026-10-19T00:00:00Z","last":"2026-10-21T00:00:00Z","axes":[319.2987316399742,435.6895423983349],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":545},"raw":{"ellipse":[1.4367185,1.4767067,1.6317467,1.7510082,1.810639],"circle":[541.2363792,549.3670948,627.6584174,687.8825116,717.9945588],"corridorCone":[1.0,1.0690601,1.2467362,1.38341,1.451747]},"distribution":[[38.567,96.665],[85.475,246.739]],"quantiles":{"ellipse":{"unbounded":[0.4664743,0.6802852,0.6802852,null,null],"tight":[0.4664743,0.6802852,0.6802852,null,null],"reference":[0.4664743,0.6802852,0.6802852,null,null],"adaptive":[0.4664743,0.6802852,0.6802852,null,null]},"circle":{"unbounded":[180.7582424,292.5255452,292.5255452,null,null],"tight":[180.7582424,292.5255452,292.5255452,null,null],"reference":[180.7582424,292.5255452,292.5255452,null,null],"adaptive":[180.7582424,292.5255452,292.5255452,null,null]},"corridorCone":{"unbounded":[0.3454922,0.6609597,0.6609597,null,null],"tight":[0.3454922,0.6609597,0.6609597,null,null],"reference":[0.3454922,0.6609597,0.6609597,null,null],"adaptive":[0.3454922,0.6609597,0.6609597,null,null]}}}}},"paper_raw_coordinates|2026-10-21T12:00:00Z|ATCF:UKM/TECHNUM:03":{"source":"Earlier CHAMPI ATCF cycles \u00b7 same aid and TECHNUM 03","nodes":{"6":{"lat":20.0,"lon":126.8,"bearing":-1.2584950045538525,"n":9,"fitN":4,"fitEnd":"2026-10-16T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[18.544372975489914,5.0],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.1250541,1.4295536,2.2051364,2.8017385,3.1000396],"circle":[18.7295474,22.1217686,31.7979516,39.2411694,42.9627782],"corridorCone":[0.4015749,0.8173015,1.4292068,1.8999031,2.1352513]},"distribution":[[16.786,14.423],[51.481,32.257]],"quantiles":{"ellipse":{"unbounded":[3.3404797,5.9313434,6.0225739,9.1117651,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[30.8840801,34.4077471,55.2697331,76.3871331,null],"tight":[30.8840801,34.4077471,null,null,null],"reference":[30.8840801,34.4077471,null,null,null],"adaptive":[30.8840801,34.4077471,null,null,null]},"corridorCone":{"unbounded":[2.8846336,5.8694044,5.9541599,8.4401081,null],"tight":[2.8846336,5.8694044,5.9541599,null,null],"reference":[2.8846336,5.8694044,5.9541599,8.4401081,null],"adaptive":[2.8846336,5.8694044,5.9541599,8.4401081,null]}}},"12":{"lat":20.3,"lon":125.8,"bearing":-1.122150417348272,"n":7,"fitN":4,"fitEnd":"2026-10-17T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[62.28107592238852,22.171487407947346],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":80},"raw":{"ellipse":[1.4142219,1.6455915,1.8584161,2.0221272,2.1039828],"circle":[66.1099675,77.0108313,83.5135268,88.5156003,91.0166371],"corridorCone":[1.0,1.1617954,1.3737501,1.5367922,1.6183133]},"distribution":[[18.174,15.363],[46.357,55.198]],"quantiles":{"ellipse":{"unbounded":[0.9494872,2.0439282,3.2361034,null,null],"tight":[0.9494872,null,null,null,null],"reference":[0.9494872,null,null,null,null],"adaptive":[0.9494872,null,null,null,null]},"circle":{"unbounded":[43.2490957,55.2912771,78.4957661,null,null],"tight":[43.2490957,55.2912771,null,null,null],"reference":[43.2490957,55.2912771,78.4957661,null,null],"adaptive":[43.2490957,55.2912771,78.4957661,null,null]},"corridorCone":{"unbounded":[0.6929359,2.0229903,3.1895336,null,null],"tight":[0.6929359,2.0229903,null,null,null],"reference":[0.6929359,2.0229903,3.1895336,null,null],"adaptive":[0.6929359,2.0229903,3.1895336,null,null]}}},"18":{"lat":20.8,"lon":125.0,"bearing":-1.0310316953763174,"n":8,"fitN":4,"fitEnd":"2026-10-17T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[61.96300367939314,45.05217303568291],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":115},"raw":{"ellipse":[1.362216,1.5478044,1.6965527,1.8109745,1.8681854],"circle":[74.7074771,83.3106629,91.1407493,97.1638927,100.1754644],"corridorCone":[1.0,1.116862,1.2314001,1.3195064,1.3635595]},"distribution":[[25.632,29.179],[67.147,66.58]],"quantiles":{"ellipse":{"unbounded":[1.2814209,1.4743418,2.098022,null,null],"tight":[1.2814209,null,null,null,null],"reference":[1.2814209,1.4743418,null,null,null],"adaptive":[1.2814209,1.4743418,null,null,null]},"circle":{"unbounded":[76.3871331,79.0348865,94.614211,null,null],"tight":[76.3871331,79.0348865,null,null,null],"reference":[76.3871331,79.0348865,94.614211,null,null],"adaptive":[76.3871331,79.0348865,94.614211,null,null]},"corridorCone":{"unbounded":[0.9842013,1.213054,2.0956855,null,null],"tight":[0.9842013,1.213054,null,null,null],"reference":[0.9842013,1.213054,2.0956855,null,null],"adaptive":[0.9842013,1.213054,2.0956855,null,null]}}},"24":{"lat":21.1,"lon":124.4,"bearing":-0.8442294133324338,"n":6,"fitN":4,"fitEnd":"2026-10-18T00:00:00Z","last":"2026-10-21T00:00:00Z","axes":[96.82865696921115,35.32730001000549],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":150},"raw":{"ellipse":[1.481248,1.6776958,1.8666133,2.0119345,2.0845951],"circle":[105.6598766,108.3263893,109.306229,110.0599518,110.4368133],"corridorCone":[1.0,1.3175104,1.59251,1.8040482,1.9098173]},"distribution":[[11.634,48.61],[54.404,83.639]],"quantiles":{"ellipse":{"unbounded":[1.591488,2.3731825,2.4181331,null,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[78.8549647,84.2335954,97.0322219,null,null],"tight":[78.8549647,84.2335954,97.0322219,null,null],"reference":[78.8549647,84.2335954,97.0322219,null,null],"adaptive":[78.8549647,84.2335954,97.0322219,null,null]},"corridorCone":{"unbounded":[1.4685728,2.3636466,2.371459,null,null],"tight":[1.4685728,2.3636466,2.371459,null,null],"reference":[1.4685728,2.3636466,2.371459,null,null],"adaptive":[1.4685728,2.3636466,2.371459,null,null]}}},"30":{"lat":21.9,"lon":123.8,"bearing":-0.7068174101865554,"n":7,"fitN":4,"fitEnd":"2026-10-17T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[78.35514186184807,44.06135690402745],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":175},"raw":{"ellipse":[1.5364911,1.7369269,2.0405783,2.2741563,2.3909453],"circle":[101.4618053,113.6167946,117.8516459,121.1092237,122.7380127],"corridorCone":[1.0,1.1538106,1.6242097,1.9860552,2.1669779]},"distribution":[[25.159,56.864],[76.626,86.651]],"quantiles":{"ellipse":{"unbounded":[1.719519,1.8667048,2.406702,null,null],"tight":[null,null,null,null,null],"reference":[1.719519,1.8667048,null,null,null],"adaptive":[1.719519,1.8667048,null,null,null]},"circle":{"unbounded":[78.5688305,108.3025087,113.2588019,null,null],"tight":[78.5688305,108.3025087,113.2588019,null,null],"reference":[78.5688305,108.3025087,113.2588019,null,null],"adaptive":[78.5688305,108.3025087,113.2588019,null,null]},"corridorCone":{"unbounded":[1.2905551,1.6892738,2.3826094,null,null],"tight":[1.2905551,1.6892738,2.3826094,null,null],"reference":[1.2905551,1.6892738,2.3826094,null,null],"adaptive":[1.2905551,1.6892738,2.3826094,null,null]}}},"36":{"lat":22.7,"lon":122.9,"bearing":-0.808120307760689,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[78.67808471698797,58.90828371891651],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":200},"raw":{"ellipse":[1.4634419,1.5138562,1.5570364,1.590252,1.6068598],"circle":[100.207313,103.0136931,108.6019746,112.9006526,115.0499916],"corridorCone":[1.0,1.0273758,1.0748133,1.1113038,1.129549]},"distribution":[[14.319,70.76],[31.393,93.124]],"quantiles":{"ellipse":{"unbounded":[1.2699334,1.6760893,1.6760893,null,null],"tight":[1.2699334,1.6760893,1.6760893,null,null],"reference":[1.2699334,1.6760893,1.6760893,null,null],"adaptive":[1.2699334,1.6760893,1.6760893,null,null]},"circle":{"unbounded":[77.8365562,100.6975952,100.6975952,null,null],"tight":[77.8365562,100.6975952,100.6975952,null,null],"reference":[77.8365562,100.6975952,100.6975952,null,null],"adaptive":[77.8365562,100.6975952,100.6975952,null,null]},"corridorCone":{"unbounded":[1.2011918,1.6326111,1.6326111,null,null],"tight":[1.2011918,1.6326111,1.6326111,null,null],"reference":[1.2011918,1.6326111,1.6326111,null,null],"adaptive":[1.2011918,1.6326111,1.6326111,null,null]}}},"42":{"lat":23.4,"lon":122.1,"bearing":-1.1913530252810838,"n":6,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[97.19045783283678,47.00338945845142],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":250},"raw":{"ellipse":[1.4790961,1.7192269,1.8678428,1.9821628,2.0393228],"circle":[114.262194,120.2690159,122.0588419,123.4356312,124.1240258],"corridorCone":[1.0,1.6286802,1.7329069,1.8130813,1.8531685]},"distribution":[[14.007,64.5],[63.43,101.478]],"quantiles":{"ellipse":{"unbounded":[1.5132404,1.6631414,2.8563842,null,null],"tight":[1.5132404,1.6631414,null,null,null],"reference":[1.5132404,1.6631414,null,null,null],"adaptive":[1.5132404,1.6631414,null,null,null]},"circle":{"unbounded":[78.5606915,110.2059357,134.2660138,null,null],"tight":[78.5606915,110.2059357,134.2660138,null,null],"reference":[78.5606915,110.2059357,134.2660138,null,null],"adaptive":[78.5606915,110.2059357,134.2660138,null,null]},"corridorCone":{"unbounded":[1.3900326,1.4615546,2.8563434,null,null],"tight":[1.3900326,1.4615546,2.8563434,null,null],"reference":[1.3900326,1.4615546,2.8563434,null,null],"adaptive":[1.3900326,1.4615546,2.8563434,null,null]}}},"48":{"lat":23.4,"lon":121.7,"bearing":-0.7356295528421262,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[105.48348780596497,62.27866359467481],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":300},"raw":{"ellipse":[1.4285064,1.5133045,1.5351029,1.5518708,1.5602548],"circle":[123.1973997,134.2809338,141.4488934,146.9627084,149.7196159],"corridorCone":[1.0,1.0159094,1.0163186,1.0166335,1.0167909]},"distribution":[[18.975,59.2],[51.471,115.135]],"quantiles":{"ellipse":{"unbounded":[0.9993887,1.9802178,1.9802178,null,null],"tight":[0.9993887,1.9802178,1.9802178,null,null],"reference":[0.9993887,1.9802178,1.9802178,null,null],"adaptive":[0.9993887,1.9802178,1.9802178,null,null]},"circle":{"unbounded":[67.5564403,123.4508503,123.4508503,null,null],"tight":[67.5564403,123.4508503,123.4508503,null,null],"reference":[67.5564403,123.4508503,123.4508503,null,null],"adaptive":[67.5564403,123.4508503,123.4508503,null,null]},"corridorCone":{"unbounded":[0.9505701,1.9791383,1.9791383,null,null],"tight":[0.9505701,1.9791383,1.9791383,null,null],"reference":[0.9505701,1.9791383,1.9791383,null,null],"adaptive":[0.9505701,1.9791383,1.9791383,null,null]}}},"54":{"lat":24.3,"lon":121.8,"bearing":-1.38550649372131,"n":6,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-21T06:00:00Z","axes":[98.10079794951471,66.27868365897075],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":350},"raw":{"ellipse":[1.4448187,1.5888212,1.6973161,1.7807737,1.8225024],"circle":[120.1733154,127.478222,142.7035526,154.4153454,160.2712417],"corridorCone":[1.0,1.0591623,1.1308394,1.1859757,1.2135439]},"distribution":[[26.157,72.067],[37.211,106.867]],"quantiles":{"ellipse":{"unbounded":[1.2788057,1.3309426,1.9447753,null,null],"tight":[1.2788057,1.3309426,1.9447753,null,null],"reference":[1.2788057,1.3309426,1.9447753,null,null],"adaptive":[1.2788057,1.3309426,1.9447753,null,null]},"circle":{"unbounded":[89.5838601,89.5971875,131.4655881,null,null],"tight":[89.5838601,89.5971875,131.4655881,null,null],"reference":[89.5838601,89.5971875,131.4655881,null,null],"adaptive":[89.5838601,89.5971875,131.4655881,null,null]},"corridorCone":{"unbounded":[1.2142848,1.3131492,1.9116249,null,null],"tight":[1.2142848,1.3131492,1.9116249,null,null],"reference":[1.2142848,1.3131492,1.9116249,null,null],"adaptive":[1.2142848,1.3131492,1.9116249,null,null]}}},"60":{"lat":23.3,"lon":121.5,"bearing":-1.5608121527149035,"n":5,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-21T00:00:00Z","axes":[98.6691302646357,61.318361817445705],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":400},"raw":{"ellipse":[1.5450467,1.5678945,1.5801451,1.5895686,1.5942804],"circle":[124.3167437,131.385158,132.5534692,133.4521701,133.9015205],"corridorCone":[1.0,1.1322756,1.2001285,1.252323,1.2784203]},"distribution":[[19.677,64.653],[35.082,103.9]],"quantiles":{"ellipse":{"unbounded":[1.0730842,1.9274093,1.9274093,null,null],"tight":[1.0730842,1.9274093,1.9274093,null,null],"reference":[1.0730842,1.9274093,1.9274093,null,null],"adaptive":[1.0730842,1.9274093,1.9274093,null,null]},"circle":{"unbounded":[67.5815315,118.9883279,118.9883279,null,null],"tight":[67.5815315,118.9883279,118.9883279,null,null],"reference":[67.5815315,118.9883279,118.9883279,null,null],"adaptive":[67.5815315,118.9883279,118.9883279,null,null]},"corridorCone":{"unbounded":[1.0543905,1.9191263,1.9191263,null,null],"tight":[1.0543905,1.9191263,1.9191263,null,null],"reference":[1.0543905,1.9191263,1.9191263,null,null],"adaptive":[1.0543905,1.9191263,1.9191263,null,null]}}},"66":{"lat":25.8,"lon":120.8,"bearing":0.01907039042290893,"n":5,"fitN":4,"fitEnd":"2026-10-18T18:00:00Z","last":"2026-10-21T06:00:00Z","axes":[83.22143117197238,72.88683047307248],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":450},"raw":{"ellipse":[1.6709862,1.7125242,1.7256549,1.7357554,1.7408056],"circle":[129.5532946,132.110587,135.691825,138.4466235,139.8240227],"corridorCone":[1.0,1.1829466,1.3119856,1.4112463,1.4608767]},"distribution":[[26.57,63.095],[59.239,93.875]],"quantiles":{"ellipse":{"unbounded":[0.9012488,1.6590494,1.6590494,null,null],"tight":[0.9012488,1.6590494,1.6590494,null,null],"reference":[0.9012488,1.6590494,1.6590494,null,null],"adaptive":[0.9012488,1.6590494,1.6590494,null,null]},"circle":{"unbounded":[67.5609173,126.4931538,126.4931538,null,null],"tight":[67.5609173,126.4931538,126.4931538,null,null],"reference":[67.5609173,126.4931538,126.4931538,null,null],"adaptive":[67.5609173,126.4931538,126.4931538,null,null]},"corridorCone":{"unbounded":[0.865662,1.3777484,1.3777484,null,null],"tight":[0.865662,1.3777484,1.3777484,null,null],"reference":[0.865662,1.3777484,1.3777484,null,null],"adaptive":[0.865662,1.3777484,1.3777484,null,null]}}},"72":{"lat":26.4,"lon":121.0,"bearing":0.2916228816477191,"n":4,"fitN":4,"fitEnd":"2026-10-19T00:00:00Z","last":"2026-10-21T00:00:00Z","axes":[68.86594118602122,66.26706780723755],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":500},"raw":{"ellipse":[1.7691582,1.8847363,2.1430548,2.3417613,2.4411145],"circle":[118.7703895,126.0479445,145.1874824,159.9102038,167.2715645],"corridorCone":[1.0,1.234315,1.4006437,1.5285888,1.5925614]},"distribution":[[21.42,66.001],[63.186,73.911]],"quantiles":{"ellipse":{"unbounded":[1.0570942,1.6244676,1.6244676,null,null],"tight":[1.0570942,1.6244676,1.6244676,null,null],"reference":[1.0570942,1.6244676,1.6244676,null,null],"adaptive":[1.0570942,1.6244676,1.6244676,null,null]},"circle":{"unbounded":[70.0516768,109.810172,109.810172,null,null],"tight":[70.0516768,109.810172,109.810172,null,null],"reference":[70.0516768,109.810172,109.810172,null,null],"adaptive":[70.0516768,109.810172,109.810172,null,null]},"corridorCone":{"unbounded":[1.0568777,1.140402,1.140402,null,null],"tight":[1.0568777,1.140402,1.140402,null,null],"reference":[1.0568777,1.140402,1.140402,null,null],"adaptive":[1.0568777,1.140402,1.140402,null,null]}}}}},"paper_raw_coordinates|2026-10-21T12:00:00Z|Chronos-Bolt-small":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":19.87508755878045,"lon":126.91164447488842,"bearing":-1.0113493336428947,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[22.270161876073796,11.68932369676392],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[2.0209068,2.8896178,3.4456674,4.9518113,6.8590279],"circle":[37.2918337,51.4642366,70.0279152,79.9345451,87.7815122],"corridorCone":[1.0,1.2739675,1.969612,4.8636242,6.5938825]},"distribution":[[37.274,27.511],[75.708,52.326]],"quantiles":{"ellipse":{"unbounded":[3.0127555,3.9787659,4.807742,6.2911243,7.8700378],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[42.6644886,66.5716282,76.3372577,124.4448752,135.1435885],"tight":[null,null,null,null,null],"reference":[42.6644886,null,null,null,null],"adaptive":[42.6644886,null,null,null,null]},"corridorCone":{"unbounded":[2.4872987,3.4893685,3.6425774,4.7587589,5.8874427],"tight":[2.4872987,null,null,null,null],"reference":[2.4872987,3.4893685,3.6425774,null,null],"adaptive":[2.4872987,3.4893685,3.6425774,null,null]}}},"12":{"lat":20.483537738391867,"lon":125.86918743199402,"bearing":-1.0029105327191197,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[48.31136878732352,25.91947977868606],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":92},"raw":{"ellipse":[1.581173,2.4715192,3.5526449,3.9650392,4.2072975],"circle":[66.7080158,100.736553,109.5040249,132.2080956,145.6000099],"corridorCone":[1.0,1.223045,3.2142001,3.7641731,3.9503373]},"distribution":[[40.43,49.286],[130.083,101.81]],"quantiles":{"ellipse":{"unbounded":[2.8014601,3.3454481,3.9509978,4.9788602,7.2026907],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[95.0719094,117.0899209,138.1857228,206.4657546,220.3703778],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.9398044,2.4024701,3.7758457,4.5783457,6.8703099],"tight":[1.9398044,null,null,null,null],"reference":[1.9398044,2.4024701,null,null,null],"adaptive":[1.9398044,2.4024701,null,null,null]}}},"18":{"lat":21.093117763273888,"lon":124.87295727947611,"bearing":-0.9842413605572986,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[76.40900434281198,53.22449333168803],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":150},"raw":{"ellipse":[2.0836663,2.5764534,3.3983769,3.6451937,3.8821716],"circle":[140.5577173,171.1331526,214.3329207,253.5538406,270.1253291],"corridorCone":[1.0,1.4021891,2.0386039,2.8540824,3.3143457]},"distribution":[[61.836,63.015],[205.711,155.79]],"quantiles":{"ellipse":{"unbounded":[2.2680059,2.7847376,3.0226991,3.6116247,4.1143972],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[144.5936832,170.7060693,214.5875025,229.8063719,235.7599717],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[144.5936832,null,null,null,null]},"corridorCone":{"unbounded":[1.3346566,1.8778561,2.7054281,3.1649906,4.0650967],"tight":[1.3346566,null,null,null,null],"reference":[1.3346566,1.8778561,null,null,null],"adaptive":[1.3346566,1.8778561,2.7054281,null,null]}}},"24":{"lat":21.696195511480415,"lon":123.91315245971441,"bearing":-0.9506143032079483,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[76.40370669769901,75.15241749358815],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[2.4697718,3.8698316,4.2187887,4.8554596,5.1662168],"circle":[185.6103532,295.1138858,318.0401067,369.31403,394.1089092],"corridorCone":[1.0,1.6491743,1.8140859,2.6695793,3.2250464]},"distribution":[[79.684,82.625],[252.478,238.462]],"quantiles":{"ellipse":{"unbounded":[3.0660728,3.2731292,3.4326323,4.7319172,5.1526562],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[233.5811292,246.0953572,258.5160983,361.5197121,393.6508746],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2437077,2.291892,2.9600024,3.2285149,3.4915882],"tight":[1.2437077,null,null,null,null],"reference":[1.2437077,null,null,null,null],"adaptive":[1.2437077,2.291892,2.9600024,null,null]}}},"30":{"lat":22.31064623913189,"lon":123.03582089926795,"bearing":-0.9303454969413536,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[125.54087902044394,111.28720062447393],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[1.9397607,3.1166201,4.001545,4.1135448,4.6420061],"circle":[221.2139096,381.9590563,477.8380941,512.3379794,578.323768],"corridorCone":[1.0,1.5442661,1.8826192,2.2529133,2.6648752]},"distribution":[[122.87,122.19],[326.786,361.939]],"quantiles":{"ellipse":{"unbounded":[2.1305447,2.8521003,3.4258196,4.1944072,4.5749382],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[263.9355234,336.3026496,381.7510992,471.3713412,574.2203694],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1465365,1.7261139,2.7732742,3.5477337,4.0395678],"tight":[1.1465365,null,null,null,null],"reference":[1.1465365,null,null,null,null],"adaptive":[1.1465365,1.7261139,null,null,null]}}},"36":{"lat":22.916824879283304,"lon":122.14244891561162,"bearing":-0.9549588796152246,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[132.59928075783364,157.01018006515176],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[2.0208209,3.4182946,4.371099,5.4048743,6.5023194],"circle":[305.5727518,477.3290722,608.917808,721.4927725,862.8002961],"corridorCone":[1.0,1.3897497,1.5280516,1.9470438,2.5552767]},"distribution":[[209.147,176.084],[418.685,469.848]],"quantiles":{"ellipse":{"unbounded":[2.2326457,2.8548002,3.3107388,5.333768,5.565992],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[339.1657359,423.1794207,501.3808658,738.1417152,826.3776899],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2363977,1.997633,2.1497441,3.4290087,5.0834865],"tight":[null,null,null,null,null],"reference":[1.2363977,null,null,null,null],"adaptive":[1.2363977,null,null,null,null]}}},"42":{"lat":23.50441323291942,"lon":121.20312363913257,"bearing":-0.97653631651217,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[167.68378015287595,206.48839323476847],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[2.1372224,3.1270696,4.2457253,5.4760414,6.686893],"circle":[424.542515,563.2933953,747.8068133,927.2255166,1122.0257131],"corridorCone":[1.0,1.2180444,1.4246382,1.9467937,2.3117197]},"distribution":[[272.468,258.254],[517.408,572.554]],"quantiles":{"ellipse":{"unbounded":[2.2636136,2.7529673,3.1857434,4.2781353,5.2570446],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[419.952216,493.1929841,612.9230667,877.6245361,881.5535957],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.3468099,1.7644862,1.8715182,3.6252358,4.1956823],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.3468099,1.7644862,null,null,null]}}},"48":{"lat":24.088333633602065,"lon":120.25167439409029,"bearing":-0.9672572652183979,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[205.59816920011605,254.1142880465644],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[2.1857572,3.028025,4.364421,5.4585977,6.5838153],"circle":[531.3180148,677.7510005,934.3521247,1134.0090253,1358.7068646],"corridorCone":[1.0,1.2164112,1.3684082,2.0108801,2.306374]},"distribution":[[317.84,313.159],[579.342,682.229]],"quantiles":{"ellipse":{"unbounded":[2.2383877,2.7747696,3.107843,4.5768028,4.9638136],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[511.7327042,572.5148784,739.589117,1032.0572091,1096.2117832],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2467374,1.6510407,1.9892205,3.7654525,3.9949121],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.2467374,1.6510407,null,null,null]}}},"54":{"lat":24.67554025458504,"lon":119.34161864675076,"bearing":-0.9703352282758766,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[241.9767776151537,296.8067056184951],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.1509267,2.9516359,4.5516108,5.5902957,6.3870552],"circle":[579.9984069,783.3952451,1152.2065266,1359.2608103,1553.1353032],"corridorCone":[1.0,1.225197,1.66435,2.0515854,2.4025034]},"distribution":[[331.586,371.041],[775.445,834.942]],"quantiles":{"ellipse":{"unbounded":[2.2298478,2.7162211,3.1289687,4.9627958,5.0890403],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[589.5056728,707.2103102,819.4233916,1200.8854649,1398.9637512],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2893726,1.5833229,2.0593722,3.8153759,3.8623006],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.2893726,1.5833229,null,null,null]}}},"60":{"lat":25.251192298551036,"lon":118.38154302849944,"bearing":-0.9757639113458558,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[243.50274049722978,291.49149356513107],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[2.4819292,3.2728407,5.1472813,6.1889086,7.1079971],"circle":[625.1935005,861.1111567,1307.183187,1513.6363016,1740.1693069],"corridorCone":[1.0,1.4947738,2.1297987,2.3668662,2.7084889]},"distribution":[[362.022,408.508],[925.737,989.494]],"quantiles":{"ellipse":{"unbounded":[2.4979399,3.3633764,3.6366594,5.7133468,6.9291844],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[672.7012034,863.8564205,1007.1031305,1391.7120779,1893.0678484],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.5287278,1.8293655,2.4560347,4.2340448,5.3571372],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.5287278,1.8293655,null,null,null]}}},"66":{"lat":25.83362456153851,"lon":117.44960613230342,"bearing":-0.9562878456814902,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[351.69502498880183,297.83013414048247],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[1.9220875,2.9648886,4.3514767,4.8540956,5.501222],"circle":[673.1239314,939.0218592,1455.601963,1699.6468822,1917.173877],"corridorCone":[1.0,1.6178088,2.427014,2.8304398,3.2635123]},"distribution":[[416.912,478.503],[1207.801,1227.781]],"quantiles":{"ellipse":{"unbounded":[2.2981706,2.9029037,4.0073807,4.5295015,7.1055482],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[765.6784071,1013.5070872,1335.5981307,1591.0171952,2239.6255176],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.6207343,1.9848456,2.5303772,4.4677461,5.9268853],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.6207343,1.9848456,null,null,null]}}},"72":{"lat":26.420028749032635,"lon":116.54102202902777,"bearing":-0.9510307437765901,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[408.4084736549176,331.1626167683647],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.9066833,2.8358975,4.2394651,4.6218554,5.1345551],"circle":[733.7614379,996.8315197,1614.2630684,1865.5263373,2044.9002096],"corridorCone":[1.0,1.5869373,2.3783161,3.005083,3.5683546]},"distribution":[[519.824,510.61],[1416.987,1300.43]],"quantiles":{"ellipse":{"unbounded":[2.3629216,2.8304558,4.0829548,4.8701294,7.2374055],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[833.7854649,1155.7217762,1449.2971965,1773.7379709,2619.0305172],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.6282881,1.9186991,2.2766214,4.8111616,5.7327998],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.6282881,1.9186991,null,null,null]}}}}},"paper_raw_coordinates|2026-10-21T12:00:00Z|Chronos-2":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":19.906897591724167,"lon":126.91527726493382,"bearing":-0.9883109976589068,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[28.925567911126933,16.0400308620484],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.5579704,2.1222921,2.761949,3.6922775,4.3880478],"circle":[34.6972718,52.670629,63.4198544,77.8467874,101.9296824],"corridorCone":[1.0,1.1679231,1.5692357,3.0366994,4.1464822]},"distribution":[[14.062,23.691],[85.461,55.037]],"quantiles":{"ellipse":{"unbounded":[2.0207475,3.030157,3.6366532,4.373217,5.7800606],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[42.0262687,58.3800814,86.4319372,100.8915916,110.8690652],"tight":[null,null,null,null,null],"reference":[42.0262687,null,null,null,null],"adaptive":[42.0262687,null,null,null,null]},"corridorCone":{"unbounded":[1.5289496,2.3918535,2.5601282,3.6359139,5.7543911],"tight":[1.5289496,null,null,null,null],"reference":[1.5289496,2.3918535,2.5601282,null,null],"adaptive":[1.5289496,2.3918535,2.5601282,null,null]}}},"12":{"lat":20.50264262345001,"lon":125.94545480936176,"bearing":-0.9898804166788207,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[66.19316485951207,38.13461021080187],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":97},"raw":{"ellipse":[1.5709058,1.9727926,2.464916,3.091213,3.4327604],"circle":[88.9812833,112.6560363,137.6764086,155.3906102,168.4438979],"corridorCone":[1.0,1.0524004,1.5697476,2.8406324,2.9405873]},"distribution":[[38.137,44.701],[140.058,116.645]],"quantiles":{"ellipse":{"unbounded":[1.8276988,2.6236834,3.0691317,3.6768933,4.4835644],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[77.4999983,115.7479225,151.8836926,188.9022125,209.0822707],"tight":[null,null,null,null,null],"reference":[77.4999983,null,null,null,null],"adaptive":[77.4999983,null,null,null,null]},"corridorCone":{"unbounded":[1.1724488,1.8429768,2.3930499,3.6315466,4.3127526],"tight":[1.1724488,null,null,null,null],"reference":[1.1724488,1.8429768,null,null,null],"adaptive":[1.1724488,1.8429768,2.3930499,null,null]}}},"18":{"lat":21.102971172663384,"lon":124.96990854510153,"bearing":-0.9735517897175664,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[77.74796482871028,56.96349707696244],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":165},"raw":{"ellipse":[1.8239784,2.8395655,3.4536853,3.7514614,3.9882292],"circle":[116.5982652,202.412919,253.5357064,263.0784769,280.7448455],"corridorCone":[1.0,1.4013004,1.5141971,2.6436987,3.2323544]},"distribution":[[62.912,64.407],[184.388,164.764]],"quantiles":{"ellipse":{"unbounded":[2.2761992,2.5547268,3.0518277,3.4061528,3.5838634],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[156.1231174,171.4952833,189.5049979,229.1902392,249.057837],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[156.1231174,null,null,null,null]},"corridorCone":{"unbounded":[1.2046077,1.8847246,2.6802886,3.0222926,3.5414459],"tight":[1.2046077,null,null,null,null],"reference":[1.2046077,1.8847246,null,null,null],"adaptive":[1.2046077,1.8847246,2.6802886,null,null]}}},"24":{"lat":21.705594823191596,"lon":124.04857118641041,"bearing":-0.9640408302720719,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[97.50385782088438,88.77956997856857],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[1.9251368,3.0813658,4.089248,4.3294015,4.5874439],"circle":[175.6029077,298.0483536,388.5347546,415.4783215,436.6684151],"corridorCone":[1.0,1.336905,1.5870992,2.0656743,2.8731674]},"distribution":[[93.421,90.601],[234.498,241.575]],"quantiles":{"ellipse":{"unbounded":[2.42515,2.7002798,2.8206246,3.5634168,4.129978],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[216.1557987,248.5615372,260.0235172,347.3285329,402.5317029],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[216.1557987,null,null,null,null]},"corridorCone":{"unbounded":[1.0252147,2.0605599,2.5790889,2.7996057,2.9531862],"tight":[1.0252147,null,null,null,null],"reference":[1.0252147,null,null,null,null],"adaptive":[1.0252147,2.0605599,null,null,null]}}},"30":{"lat":22.29264982613659,"lon":123.12513205654238,"bearing":-0.9577742828268285,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[119.66553399496799,112.22889117671818],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[2.0788672,3.2151166,4.4083317,4.6658132,5.2536866],"circle":[238.2117827,380.9365857,514.8082342,555.6639405,627.5073126],"corridorCone":[1.0,1.5579618,1.7052215,2.20644,2.6343149]},"distribution":[[138.778,121.596],[280.581,377.447]],"quantiles":{"ellipse":{"unbounded":[2.0136204,2.8642475,3.5616521,4.3876199,4.7194603],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[2.0136204,null,null,null,null]},"circle":{"unbounded":[240.8680507,327.712407,399.7212121,494.692266,564.7092503],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[240.8680507,null,null,null,null]},"corridorCone":{"unbounded":[1.2038147,1.662863,2.5786247,3.6324021,4.2366567],"tight":[null,null,null,null,null],"reference":[1.2038147,null,null,null,null],"adaptive":[1.2038147,1.662863,null,null,null]}}},"36":{"lat":22.88980545335024,"lon":122.22876800649459,"bearing":-0.9488771393728843,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[140.23550737942807,162.76392107540545],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[2.038603,3.2714793,4.3408801,5.3772665,6.5163527],"circle":[312.6929988,484.2974378,635.1462607,758.4117064,914.5998925],"corridorCone":[1.0,1.1751652,1.5247516,1.8482884,2.4938546]},"distribution":[[216.01,181.923],[324.052,483.479]],"quantiles":{"ellipse":{"unbounded":[2.1603192,2.6334909,3.2906047,5.1076338,5.3463177],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[308.1111851,393.046342,504.6929698,716.6232297,858.7718934],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1696402,1.8432229,2.1650859,3.3269297,5.0686938],"tight":[null,null,null,null,null],"reference":[1.1696402,null,null,null,null],"adaptive":[1.1696402,null,null,null,null]}}},"42":{"lat":23.479696657751084,"lon":121.32745033176877,"bearing":-0.945675691894752,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[157.5218082957202,220.43592837708576],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[2.0273132,3.1926861,4.5716001,6.0876347,7.5439365],"circle":[419.4450829,569.5544104,772.7572185,970.7597909,1190.2082454],"corridorCone":[1.0,1.1001824,1.3200888,1.8681678,2.2737712]},"distribution":[[249.416,263.419],[419.178,589.407]],"quantiles":{"ellipse":{"unbounded":[2.3188706,2.5765329,3.0434215,4.2303572,5.5438775],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[419.2449633,441.3116798,621.1815413,873.4950095,904.6837715],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.4521957,1.6870023,1.83124,3.4286472,4.0065342],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.4521957,1.6870023,null,null,null]}}},"48":{"lat":24.074384248631787,"lon":120.4390050863285,"bearing":-0.965913906443292,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[224.56740845422283,247.401484688119],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[2.1901296,2.9059742,4.3096127,5.3000488,6.4483516],"circle":[534.0634222,679.1653424,986.4873364,1196.7183682,1450.9621532],"corridorCone":[1.0,1.3029229,1.4793924,2.0813072,2.3651614]},"distribution":[[303.777,289.272],[578.576,709.221]],"quantiles":{"ellipse":{"unbounded":[2.2202933,2.5064468,3.1654666,4.6345913,4.73492],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[509.417271,567.3629134,763.114346,1053.300248,1138.189803],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.3328583,1.6573721,2.1296573,3.9110816,4.1554546],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.3328583,1.6573721,null,null,null]}}},"54":{"lat":24.645897349094437,"lon":119.47711240499069,"bearing":-0.9921345838636123,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[228.49214593469003,275.3645409811286],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.3106232,3.1786106,4.8441838,6.1465126,7.2016223],"circle":[586.7701541,787.3837984,1159.1362377,1419.2459868,1664.4765457],"corridorCone":[1.0,1.435019,1.7522835,2.2182391,2.5568923]},"distribution":[[387.855,317.603],[753.798,798.01]],"quantiles":{"ellipse":{"unbounded":[2.2331215,3.0233671,3.4057009,5.4559951,5.7899651],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[585.7328986,723.7602151,824.1157441,1246.8321031,1466.4755783],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2290628,1.753163,1.9140769,4.1171187,4.1848563],"tight":[null,null,null,null,null],"reference":[1.2290628,null,null,null,null],"adaptive":[1.2290628,1.753163,null,null,null]}}},"60":{"lat":25.21222055733224,"lon":118.52258706116652,"bearing":-0.9881014109661763,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[247.1679194207213,289.80463272856684],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[2.5069913,3.2474168,5.0724227,6.1426967,7.2615248],"circle":[639.2896313,863.4527255,1305.5127716,1535.6036634,1819.8631087],"corridorCone":[1.0,1.5696874,2.0796818,2.4005632,2.7287347]},"distribution":[[441.993,364.712],[941.608,1009.115]],"quantiles":{"ellipse":{"unbounded":[2.5221166,3.435214,3.8277996,5.9367198,7.4121789],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[643.1203639,880.6562196,1045.4911392,1467.3786964,1987.0662201],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2645311,1.8942571,1.9659423,4.3250868,5.0850861],"tight":[null,null,null,null,null],"reference":[1.2645311,null,null,null,null],"adaptive":[1.2645311,1.8942571,1.9659423,null,null]}}},"66":{"lat":25.784288743281067,"lon":117.56769346982833,"bearing":-0.9997036311218874,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[332.7814058857011,305.7861227565353],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[2.0892019,2.9559988,4.4543632,5.149166,6.0321488],"circle":[693.4266102,941.2972167,1446.7869218,1694.567819,1975.9837518],"corridorCone":[1.0,1.6025674,2.371796,2.7409797,3.2305791]},"distribution":[[467.162,391.303],[1237.014,1222.242]],"quantiles":{"ellipse":{"unbounded":[2.3934644,3.0789664,4.3198444,5.0813094,7.4758067],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[764.3152994,1024.2269213,1363.6169478,1690.257318,2376.957098],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2826873,1.8754102,2.0985289,4.5072959,5.5931453],"tight":[null,null,null,null,null],"reference":[1.2826873,null,null,null,null],"adaptive":[1.2826873,1.8754102,2.0985289,null,null]}}},"72":{"lat":26.335329557971757,"lon":116.58063880791258,"bearing":-1.018553385273208,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[391.52624712838934,356.81748915483837],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.963421,2.7072345,4.1791164,4.7643139,5.483977],"circle":[767.2691287,1001.1342035,1596.020501,1834.337656,2092.8882311],"corridorCone":[1.0,1.431365,2.1309707,2.8738262,3.4138448]},"distribution":[[574.145,441.811],[1480.009,1313.423]],"quantiles":{"ellipse":{"unbounded":[2.2756541,2.9383085,4.1821811,4.8190953,7.4238246],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[854.5568964,1150.3425544,1495.5940209,1877.4741708,2769.3312876],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2576626,1.710214,2.1246475,4.5408322,5.4773458],"tight":[null,null,null,null,null],"reference":[1.2576626,null,null,null,null],"adaptive":[1.2576626,1.710214,null,null,null]}}}}},"paper_raw_coordinates|2026-10-21T12:00:00Z|Moirai-1.1-R-small":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":19.89407621014816,"lon":127.00602585182713,"bearing":-0.9255242263082584,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[22.207120042385554,17.585805471165457],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":51},"raw":{"ellipse":[2.0735061,2.5604117,3.6610905,4.1063715,4.633312],"circle":[39.5856731,55.3363364,78.0244933,88.3120742,96.8553389],"corridorCone":[1.0,1.6501219,1.7293326,2.3513749,3.6958425]},"distribution":[[28.543,25.521],[99.82,46.284]],"quantiles":{"ellipse":{"unbounded":[2.4214693,3.1352679,4.3462974,5.494307,7.6255843],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[45.9637645,62.13995,93.4393679,119.4284104,168.83771],"tight":[null,null,null,null,null],"reference":[45.9637645,null,null,null,null],"adaptive":[45.9637645,null,null,null,null]},"corridorCone":{"unbounded":[1.4799647,1.9025597,2.5176339,3.0945982,5.1526636],"tight":[1.4799647,1.9025597,null,null,null],"reference":[1.4799647,1.9025597,2.5176339,null,null],"adaptive":[1.4799647,1.9025597,2.5176339,null,null]}}},"12":{"lat":20.50066900647126,"lon":126.14277201322852,"bearing":-0.9724855161852239,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[56.274578816622565,41.648927613345315],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":94},"raw":{"ellipse":[1.6594308,2.0609559,2.5613533,2.7702501,3.1863246],"circle":[87.1010867,106.7732842,135.5761986,140.4356474,148.9624442],"corridorCone":[1.0,1.181303,1.4404191,2.516756,2.6279839]},"distribution":[[47.945,46.59],[132.62,106.741]],"quantiles":{"ellipse":{"unbounded":[2.1892515,2.354295,2.6721861,4.1403608,4.3280458],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[95.7890869,115.6166762,141.3823186,180.6685298,223.4912568],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1244433,1.534149,2.0658715,2.7575562,3.8877013],"tight":[1.1244433,null,null,null,null],"reference":[1.1244433,1.534149,null,null,null],"adaptive":[1.1244433,1.534149,2.0658715,null,null]}}},"18":{"lat":21.119619630939876,"lon":125.0705997819042,"bearing":-1.010284275146229,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[80.81703196950215,51.4450293476099],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":161},"raw":{"ellipse":[2.0756607,2.5460292,3.2123061,3.6061464,3.8612616],"circle":[136.2821289,180.1027025,235.6936256,252.8470711,265.5196464],"corridorCone":[1.0,1.557354,1.7066852,2.922119,3.3806664]},"distribution":[[62.965,63.616],[183.474,146.422]],"quantiles":{"ellipse":{"unbounded":[2.1441999,2.7637957,2.872596,3.7849514,4.5741996],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[127.1002517,155.5769726,192.1934362,243.9296348,250.8342251],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[127.1002517,155.5769726,null,null,null]},"corridorCone":{"unbounded":[1.2689598,2.0491503,2.7646006,2.9126894,4.5723741],"tight":[1.2689598,null,null,null,null],"reference":[1.2689598,2.0491503,null,null,null],"adaptive":[1.2689598,2.0491503,2.7646006,2.9126894,null]}}},"24":{"lat":21.701557995426842,"lon":124.09111754700211,"bearing":-1.0183075741515972,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[74.2472437118991,81.13461956445718],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[2.8516443,3.5802548,4.3843436,4.7846103,5.1014259],"circle":[216.105119,273.8948325,329.2544686,363.041855,387.9091526],"corridorCone":[1.0,1.2667788,1.8436453,2.7427526,2.9415188]},"distribution":[[85.603,82.94],[240.292,203.879]],"quantiles":{"ellipse":{"unbounded":[2.3318661,3.0072923,3.512926,4.7422525,5.0291744],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[2.3318661,null,null,null,null]},"circle":{"unbounded":[188.8234399,236.9618023,267.0798394,352.5159448,373.6179599],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[188.8234399,null,null,null,null]},"corridorCone":{"unbounded":[1.0504211,1.8926073,2.3395221,2.7842908,3.5368554],"tight":[1.0504211,null,null,null,null],"reference":[1.0504211,null,null,null,null],"adaptive":[1.0504211,1.8926073,2.3395221,null,null]}}},"30":{"lat":22.286560551654322,"lon":123.03053304496092,"bearing":-0.9844384042602755,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[118.13938252791206,122.39280029501302],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[1.9634677,3.1722464,3.4753597,4.230479,4.8659026],"circle":[239.9471054,379.4641959,416.9773157,501.4287821,575.8882281],"corridorCone":[1.0,1.2836823,1.8491805,2.0146156,2.3279932]},"distribution":[[103.857,142.63],[320.446,322.771]],"quantiles":{"ellipse":{"unbounded":[2.3264625,2.7126355,2.973195,4.0047008,4.486234],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[274.996548,331.7266673,352.3848081,489.5809136,530.0105324],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1808285,1.6310333,2.2430755,2.6788967,3.9364914],"tight":[null,null,null,null,null],"reference":[1.1808285,null,null,null,null],"adaptive":[1.1808285,1.6310333,null,null,null]}}},"36":{"lat":22.91896766170935,"lon":122.10363511523582,"bearing":-0.9838815588390205,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[121.87841972233242,181.19603531665066],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[1.942539,3.2161928,4.000132,5.2994408,6.2899764],"circle":[330.2081804,474.5221253,541.9147219,656.8585953,768.7965359],"corridorCone":[1.0,1.0588201,1.3313387,1.6299397,1.9678953]},"distribution":[[166.251,181.494],[394.42,372.85]],"quantiles":{"ellipse":{"unbounded":[2.1503994,2.4554022,3.2172886,4.8407972,5.3312877],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[305.3309192,384.9943695,435.7346488,650.0339463,848.8862262],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.02951,1.4596585,1.9443569,2.3109738,4.5520703],"tight":[null,null,null,null,null],"reference":[1.02951,null,null,null,null],"adaptive":[1.02951,1.4596585,null,null,null]}}},"42":{"lat":23.46357366771394,"lon":121.10867108982484,"bearing":-1.0340051928130858,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[164.46765151186935,227.16891207773307],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[1.8309941,2.7779602,3.6927075,5.1863348,6.426143],"circle":[385.2973916,582.499823,639.1602179,870.2485861,1056.9857279],"corridorCone":[1.0,1.2195715,1.3396705,1.5025869,1.784483]},"distribution":[[204.859,195.726],[429.494,518.929]],"quantiles":{"ellipse":{"unbounded":[2.1327513,2.4748824,3.0010585,4.0364144,4.5315226],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[388.2597187,443.0502539,607.1997957,751.7613042,909.6407269],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[0.8748064,1.3563084,1.764621,2.8730759,3.9685142],"tight":[null,null,null,null,null],"reference":[0.8748064,null,null,null,null],"adaptive":[0.8748064,1.3563084,null,null,null]}}},"48":{"lat":24.03044785391234,"lon":120.06672942803914,"bearing":-1.0718567108218149,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[255.71183569860304,224.63211808243958],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[1.9870424,2.7735534,3.2189473,4.0022931,4.7979814],"circle":[462.5504457,679.5018089,754.2172335,1006.6484055,1222.9707599],"corridorCone":[1.0,1.4729532,1.90591,2.1026747,2.4692722]},"distribution":[[274.281,255.857],[577.549,508.965]],"quantiles":{"ellipse":{"unbounded":[1.9317709,2.1876613,2.8428862,3.903441,4.7705033],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[465.5162888,506.9290781,689.7160709,883.1808839,1074.2500666],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2399263,1.6739428,1.9429309,3.8064547,4.7305363],"tight":[null,null,null,null,null],"reference":[1.2399263,null,null,null,null],"adaptive":[1.2399263,1.6739428,1.9429309,null,null]}}},"54":{"lat":24.576869734746662,"lon":118.85950991603295,"bearing":-1.0875668476013827,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[262.55467120370224,244.4224440768894],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.1843359,3.2214121,3.6325321,4.8265956,6.1106569],"circle":[567.0582398,798.0330774,944.3576132,1256.7988442,1602.5888416],"corridorCone":[1.0,1.3172974,1.8098325,2.1057208,2.4773082]},"distribution":[[423.334,298.793],[748.761,570.166]],"quantiles":{"ellipse":{"unbounded":[2.1801133,2.5238468,3.090168,4.9703493,5.1599843],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[572.0218521,660.427707,779.7462108,1246.2667605,1261.4133995],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2563877,1.7120578,1.9743659,4.0369783,5.1547319],"tight":[null,null,null,null,null],"reference":[1.2563877,null,null,null,null],"adaptive":[1.2563877,1.7120578,1.9743659,null,null]}}},"60":{"lat":25.032299183083122,"lon":117.9552593562729,"bearing":-1.0047863981598522,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[329.3030257619685,314.6911796658008],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[1.6413466,2.7632133,3.1490526,4.0426283,5.0852053],"circle":[538.7397468,905.0557934,996.2645145,1325.5956206,1672.9745217],"corridorCone":[1.0,1.1787662,1.3948875,2.0710401,2.3978753]},"distribution":[[385.773,423.712],[728.953,908.018]],"quantiles":{"ellipse":{"unbounded":[1.9534131,2.5136041,3.0330166,4.2985143,5.4265403],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[632.8057618,791.0489628,981.6907953,1358.6605837,1710.4212538],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.4386463,1.819216,2.2103321,4.0940269,5.334152],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.4386463,1.819216,null,null,null]}}},"66":{"lat":25.666025916129232,"lon":116.9836614059065,"bearing":-1.0463828186948636,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[352.84466281517274,358.0240337932223],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[1.5978589,2.7893817,3.283409,4.0875326,4.9080371],"circle":[564.3001866,991.3344846,1162.4188715,1444.2441548,1733.2904575],"corridorCone":[1.0,1.2840357,1.57712,2.4132578,2.7333287]},"distribution":[[446.983,411.815],[617.553,1168.551]],"quantiles":{"ellipse":{"unbounded":[1.8803084,2.3436834,2.9411665,4.0277489,5.4582211],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.8803084,null,null,null,null]},"circle":{"unbounded":[671.6073709,832.9321394,1051.0449219,1441.8083852,1951.3400781],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[671.6073709,null,null,null,null]},"corridorCone":{"unbounded":[1.1557922,1.7191457,2.2583421,4.0060527,5.1754939],"tight":[null,null,null,null,null],"reference":[1.1557922,null,null,null,null],"adaptive":[1.1557922,1.7191457,null,null,null]}}},"72":{"lat":26.13144870685485,"lon":115.83415550819888,"bearing":-1.1522599000500844,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[315.9940516216513,345.47002566636723],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.9738853,3.2935374,3.9927079,4.9653599,6.0085647],"circle":[624.3845679,1071.2053378,1287.2256787,1587.2994864,1912.5694409],"corridorCone":[1.0,1.5187069,1.9130215,2.7078038,3.1406502]},"distribution":[[578.768,416.634],[1134.664,1292.774]],"quantiles":{"ellipse":{"unbounded":[2.5309747,3.0542688,3.7969763,5.0683346,7.172377],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[833.6796917,1013.087544,1217.5022717,1607.4325033,2347.5858232],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2297784,1.7250307,2.3564746,4.3824424,4.6436375],"tight":[null,null,null,null,null],"reference":[1.2297784,null,null,null,null],"adaptive":[1.2297784,1.7250307,null,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|base":{"source":"2017/19 direct-vector OOS \u00b7 same F2 arm and checkpoint","nodes":{"6":{"lat":31.527077537110724,"lon":131.02574800960792,"bearing":1.441631477253788,"n":229,"fitN":165,"fitEnd":"2017-12-26T06:00:00Z","last":"2019-12-28T18:00:00Z","axes":[22.44572653237678,17.217360070128915],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.6422998,2.2778145,2.946562,4.2262778,4.7582176],"circle":[32.9923686,46.8855432,59.41244,80.7373818,96.8233341],"corridorCone":[1.0,1.4036112,2.0073567,2.7198407,3.7137266]},"distribution":[[20.659,18.151],[64.462,44.842]],"quantiles":{"ellipse":{"unbounded":[1.7327851,2.3513269,2.8787624,4.0869111,4.9112577],"tight":[null,null,null,null,null],"reference":[1.7327851,null,null,null,null],"adaptive":[1.7327851,null,null,null,null]},"circle":{"unbounded":[33.3556673,45.1454274,57.1598089,81.4267089,103.7581958],"tight":[33.3556673,null,null,null,null],"reference":[33.3556673,45.1454274,null,null,null],"adaptive":[33.3556673,45.1454274,null,null,null]},"corridorCone":{"unbounded":[1.0542494,1.5714716,1.961233,2.621454,4.1541785],"tight":[1.0542494,1.5714716,1.961233,null,null],"reference":[1.0542494,1.5714716,1.961233,2.621454,null],"adaptive":[1.0542494,1.5714716,1.961233,2.621454,null]}}},"12":{"lat":31.743910593968884,"lon":133.1473901419646,"bearing":1.487675562556873,"n":220,"fitN":157,"fitEnd":"2017-12-26T12:00:00Z","last":"2019-12-29T00:00:00Z","axes":[39.4841574885729,39.05697166287169],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":80},"raw":{"ellipse":[1.7520929,2.5056996,3.2104021,4.1887334,5.1159689],"circle":[69.0147008,98.1699744,126.3936899,164.3095361,200.0504417],"corridorCone":[1.0,1.5424476,2.0325609,2.8872483,3.6542425]},"distribution":[[46.447,36.343],[150.388,111.352]],"quantiles":{"ellipse":{"unbounded":[1.8721264,2.2891843,3.2801277,4.6784942,6.858138],"tight":[null,null,null,null,null],"reference":[1.8721264,null,null,null,null],"adaptive":[1.8721264,null,null,null,null]},"circle":{"unbounded":[73.4756822,89.8849268,128.5135822,184.3566974,269.9469239],"tight":[null,null,null,null,null],"reference":[73.4756822,null,null,null,null],"adaptive":[73.4756822,null,null,null,null]},"corridorCone":{"unbounded":[0.9307541,1.4361124,2.0567484,2.8537661,3.7301445],"tight":[0.9307541,1.4361124,null,null,null],"reference":[0.9307541,1.4361124,null,null,null],"adaptive":[0.9307541,1.4361124,null,null,null]}}},"24":{"lat":31.882039934401877,"lon":137.73812398997632,"bearing":1.6740325843634118,"n":203,"fitN":148,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[105.59002846536094,102.89977263398873],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":208},"raw":{"ellipse":[1.6911494,2.290035,2.8416388,4.0011899,4.4323556],"circle":[175.4489671,236.450484,295.879821,414.4450344,463.0736631],"corridorCone":[1.0,1.4256019,2.0007648,2.6548122,3.6498693]},"distribution":[[99.414,90.113],[297.877,237.748]],"quantiles":{"ellipse":{"unbounded":[1.5875192,2.0913556,2.8520094,3.7788155,4.5175919],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.5875192,null,null,null,null]},"circle":{"unbounded":[165.9793738,215.818649,295.6647999,395.5347259,469.5961863],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[165.9793738,null,null,null,null]},"corridorCone":{"unbounded":[0.8757342,1.2196251,1.7613323,2.3729469,3.0581476],"tight":[0.8757342,null,null,null,null],"reference":[0.8757342,1.2196251,null,null,null],"adaptive":[0.8757342,1.2196251,1.7613323,null,null]}}},"48":{"lat":30.436746735236987,"lon":144.3309612069596,"bearing":1.6990033272203053,"n":171,"fitN":119,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[255.14823302202788,251.85746434561796],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[1.6108951,2.3382317,3.1634586,3.789605,4.0647553],"circle":[407.5972905,590.7984636,804.5161534,964.3920248,1032.5923873],"corridorCone":[1.0,1.4846606,2.070645,2.8504398,3.6209072]},"distribution":[[208.359,209.398],[625.796,493.047]],"quantiles":{"ellipse":{"unbounded":[1.4361565,1.8369121,2.3896209,3.16945,3.9112629],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.4361565,null,null,null,null]},"circle":{"unbounded":[364.2217591,463.0759915,604.8819791,804.3731128,994.349569],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[364.2217591,null,null,null,null]},"corridorCone":{"unbounded":[0.8314147,1.3643436,1.6677802,2.0133817,2.5681205],"tight":[0.8314147,null,null,null,null],"reference":[0.8314147,null,null,null,null],"adaptive":[0.8314147,1.3643436,1.6677802,null,null]}}},"72":{"lat":30.429690018698924,"lon":150.05663688019735,"bearing":1.597549654739504,"n":141,"fitN":93,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[426.77635003357216,418.5990694260603],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.6857924,2.1318112,2.8309907,3.8477124,4.1497396],"circle":[710.5523446,905.3292358,1197.5405646,1624.7841213,1747.4856022],"corridorCone":[1.0,1.4058136,1.8440712,2.6147998,3.1717645]},"distribution":[[339.406,331.139],[824.942,860.106]],"quantiles":{"ellipse":{"unbounded":[1.2643932,1.7593106,2.2451462,3.1161427,3.5581545],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.2643932,null,null,null,null]},"circle":{"unbounded":[535.5897289,745.3173636,949.0840757,1306.5161135,1510.3564403],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[535.5897289,745.3173636,null,null,null]},"corridorCone":{"unbounded":[0.7910659,1.2242421,1.6295944,2.303104,2.9860596],"tight":[0.7910659,null,null,null,null],"reference":[0.7910659,null,null,null,null],"adaptive":[0.7910659,1.2242421,1.6295944,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|corrected":{"source":"2017/19 direct-vector OOS \u00b7 same F2 arm and checkpoint","nodes":{"6":{"lat":31.612109445654728,"lon":131.04966774576837,"bearing":1.4506053843054267,"n":229,"fitN":165,"fitEnd":"2017-12-26T06:00:00Z","last":"2019-12-28T18:00:00Z","axes":[24.606773956584313,18.927828255550164],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.7675539,2.3913498,2.9658807,3.5649083,4.2904679],"circle":[37.925122,52.6424855,64.0821973,75.1118883,97.3740087],"corridorCone":[1.0,1.5514242,2.1937319,2.8114564,3.4493766]},"distribution":[[25.439,18.859],[65.318,49.214]],"quantiles":{"ellipse":{"unbounded":[1.6349856,2.1562726,2.7553419,3.6568193,4.5602636],"tight":[null,null,null,null,null],"reference":[1.6349856,null,null,null,null],"adaptive":[1.6349856,null,null,null,null]},"circle":{"unbounded":[36.2415161,48.4411329,59.2298508,79.5303151,103.8069914],"tight":[36.2415161,null,null,null,null],"reference":[36.2415161,48.4411329,null,null,null],"adaptive":[36.2415161,48.4411329,null,null,null]},"corridorCone":{"unbounded":[0.9963854,1.2966493,1.8782165,2.6170282,3.4575843],"tight":[0.9963854,1.2966493,1.8782165,null,null],"reference":[0.9963854,1.2966493,1.8782165,2.6170282,null],"adaptive":[0.9963854,1.2966493,1.8782165,2.6170282,null]}}},"12":{"lat":31.817682524897563,"lon":133.23404699124399,"bearing":1.486384969023442,"n":220,"fitN":157,"fitEnd":"2017-12-26T12:00:00Z","last":"2019-12-29T00:00:00Z","axes":[48.40841278795343,38.782061786009166],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":91},"raw":{"ellipse":[1.7997193,2.3860391,2.9023202,4.0205433,4.4538714],"circle":[76.7034957,102.5659634,126.9491707,173.4228396,190.1265523],"corridorCone":[1.0,1.6305819,2.3406675,3.2193217,3.6060382]},"distribution":[[45.682,37.066],[151.346,119.841]],"quantiles":{"ellipse":{"unbounded":[1.7217832,2.3094651,3.151418,4.5944399,5.8986042],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.7217832,null,null,null,null]},"circle":{"unbounded":[75.3054899,102.750517,137.8141863,190.1882853,277.2232121],"tight":[null,null,null,null,null],"reference":[75.3054899,null,null,null,null],"adaptive":[75.3054899,null,null,null,null]},"corridorCone":{"unbounded":[0.9732991,1.5171634,2.1232313,3.1139471,3.8567006],"tight":[0.9732991,1.5171634,null,null,null],"reference":[0.9732991,1.5171634,null,null,null],"adaptive":[0.9732991,1.5171634,2.1232313,null,null]}}},"24":{"lat":32.01064081678703,"lon":138.19122430121058,"bearing":1.62477494947367,"n":203,"fitN":148,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[116.38328006439495,108.02216664784387],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":218},"raw":{"ellipse":[1.6114752,2.2873545,2.8690676,3.4810459,4.7375842],"circle":[180.9029166,251.9273175,327.5277358,391.2198393,546.0242625],"corridorCone":[1.0,1.4028573,1.8422069,2.4399677,3.4335847]},"distribution":[[99.325,84.245],[290.977,262.141]],"quantiles":{"ellipse":{"unbounded":[1.5509834,2.1022656,2.678744,3.7122114,4.4720567],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.5509834,null,null,null,null]},"circle":{"unbounded":[175.3133773,237.8007671,301.6408008,426.1431526,503.4275195],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[175.3133773,null,null,null,null]},"corridorCone":{"unbounded":[0.7798817,1.1870204,1.7722707,2.5036537,3.0942943],"tight":[0.7798817,null,null,null,null],"reference":[0.7798817,1.1870204,null,null,null],"adaptive":[0.7798817,1.1870204,1.7722707,null,null]}}},"48":{"lat":30.915289504701583,"lon":145.8531621315044,"bearing":1.6935192604203146,"n":171,"fitN":119,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[257.9427028919506,231.05532257993218],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[1.8056855,2.7047301,3.3645346,4.1462693,4.7641309],"circle":[446.7942357,679.1357745,806.2268545,1057.5977324,1190.5126932],"corridorCone":[1.0,1.5143775,2.0893905,2.9005816,3.4703546]},"distribution":[[209.063,218.507],[644.694,582.346]],"quantiles":{"ellipse":{"unbounded":[1.5777834,2.1260626,2.8203715,3.7259125,4.178353],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.5777834,null,null,null,null]},"circle":{"unbounded":[388.7414688,519.447894,693.5034016,916.4077139,1056.195025],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[388.7414688,null,null,null,null]},"corridorCone":{"unbounded":[0.9456909,1.4869063,1.9166809,2.5265949,3.4415465],"tight":[0.9456909,null,null,null,null],"reference":[0.9456909,null,null,null,null],"adaptive":[0.9456909,1.4869063,1.9166809,null,null]}}},"72":{"lat":30.4555429092367,"lon":152.86824606425387,"bearing":1.678031906052532,"n":141,"fitN":93,"fitEnd":"2017-12-26T00:00:00Z","last":"2019-12-28T12:00:00Z","axes":[582.1533892790106,372.0903711460426],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.6129065,2.2269544,3.0365373,3.627558,4.3776413],"circle":[841.0966937,988.2896759,1446.6747655,1712.6963359,1928.5185116],"corridorCone":[1.0,1.397888,2.0498821,3.1063172,3.6723755]},"distribution":[[307.67,360.797],[1152.995,933.116]],"quantiles":{"ellipse":{"unbounded":[1.34655,1.8703056,2.5435964,3.3120223,3.7571782],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[620.8855835,812.0761577,1148.1665787,1514.8520033,1922.5643693],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[620.8855835,null,null,null,null]},"corridorCone":{"unbounded":[0.9696492,1.284888,1.8027366,2.7148199,3.2612436],"tight":[0.9696492,null,null,null,null],"reference":[0.9696492,1.284888,null,null,null],"adaptive":[0.9696492,1.284888,1.8027366,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|Chronos-Bolt-small":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":31.96413502214202,"lon":130.59969013157206,"bearing":1.4848109693782265,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[22.270161876073796,11.68932369676392],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[2.0209068,2.8896178,3.4456674,4.9518113,6.8590279],"circle":[37.2918337,51.4642366,70.0279152,79.9345451,87.7815122],"corridorCone":[1.0,1.2739675,1.969612,4.8636242,6.5938825]},"distribution":[[37.274,27.511],[75.708,52.326]],"quantiles":{"ellipse":{"unbounded":[3.0127555,3.9787659,4.807742,6.2911243,7.8700378],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[42.6644886,66.5716282,76.3372577,124.4448752,135.1435885],"tight":[null,null,null,null,null],"reference":[42.6644886,null,null,null,null],"adaptive":[42.6644886,null,null,null,null]},"corridorCone":{"unbounded":[2.4872987,3.4893685,3.6425774,4.7587589,5.8874427],"tight":[2.4872987,null,null,null,null],"reference":[2.4872987,3.4893685,3.6425774,null,null],"adaptive":[2.4872987,3.4893685,3.6425774,null,null]}}},"12":{"lat":32.07546322575483,"lon":132.2744570317982,"bearing":1.5113378357290617,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[48.31136878732352,25.91947977868606],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":92},"raw":{"ellipse":[1.581173,2.4715192,3.5526449,3.9650392,4.2072975],"circle":[66.7080158,100.736553,109.5040249,132.2080956,145.6000099],"corridorCone":[1.0,1.223045,3.2142001,3.7641731,3.9503373]},"distribution":[[40.43,49.286],[130.083,101.81]],"quantiles":{"ellipse":{"unbounded":[2.8014601,3.3454481,3.9509978,4.9788602,7.2026907],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[95.0719094,117.0899209,138.1857228,206.4657546,220.3703778],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.9398044,2.4024701,3.7758457,4.5783457,6.8703099],"tight":[1.9398044,null,null,null,null],"reference":[1.9398044,2.4024701,null,null,null],"adaptive":[1.9398044,2.4024701,null,null,null]}}},"18":{"lat":32.13722588107338,"lon":134.0972939276175,"bearing":1.5966623138853875,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[76.40900434281198,53.22449333168803],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":150},"raw":{"ellipse":[2.0836663,2.5764534,3.3983769,3.6451937,3.8821716],"circle":[140.5577173,171.1331526,214.3329207,253.5538406,270.1253291],"corridorCone":[1.0,1.4021891,2.0386039,2.8540824,3.3143457]},"distribution":[[61.836,63.015],[205.711,155.79]],"quantiles":{"ellipse":{"unbounded":[2.2680059,2.7847376,3.0226991,3.6116247,4.1143972],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[144.5936832,170.7060693,214.5875025,229.8063719,235.7599717],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[144.5936832,null,null,null,null]},"corridorCone":{"unbounded":[1.3346566,1.8778561,2.7054281,3.1649906,4.0650967],"tight":[1.3346566,null,null,null,null],"reference":[1.3346566,1.8778561,null,null,null],"adaptive":[1.3346566,1.8778561,2.7054281,null,null]}}},"24":{"lat":31.98614077007359,"lon":136.0255209242216,"bearing":1.6538840915608435,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[76.40370669769901,75.15241749358815],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[2.4697718,3.8698316,4.2187887,4.8554596,5.1662168],"circle":[185.6103532,295.1138858,318.0401067,369.31403,394.1089092],"corridorCone":[1.0,1.6491743,1.8140859,2.6695793,3.2250464]},"distribution":[[79.684,82.625],[252.478,238.462]],"quantiles":{"ellipse":{"unbounded":[3.0660728,3.2731292,3.4326323,4.7319172,5.1526562],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[233.5811292,246.0953572,258.5160983,361.5197121,393.6508746],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2437077,2.291892,2.9600024,3.2285149,3.4915882],"tight":[1.2437077,null,null,null,null],"reference":[1.2437077,null,null,null,null],"adaptive":[1.2437077,2.291892,2.9600024,null,null]}}},"30":{"lat":31.843171676925262,"lon":138.25630888910587,"bearing":1.6367081002225863,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[125.54087902044394,111.28720062447393],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[1.9397607,3.1166201,4.001545,4.1135448,4.6420061],"circle":[221.2139096,381.9590563,477.8380941,512.3379794,578.323768],"corridorCone":[1.0,1.5442661,1.8826192,2.2529133,2.6648752]},"distribution":[[122.87,122.19],[326.786,361.939]],"quantiles":{"ellipse":{"unbounded":[2.1305447,2.8521003,3.4258196,4.1944072,4.5749382],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[263.9355234,336.3026496,381.7510992,471.3713412,574.2203694],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1465365,1.7261139,2.7732742,3.5477337,4.0395678],"tight":[1.1465365,null,null,null,null],"reference":[1.1465365,null,null,null,null],"adaptive":[1.1465365,1.7261139,null,null,null]}}},"36":{"lat":31.736842029346562,"lon":140.4727946049241,"bearing":1.6208384599995798,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[132.59928075783364,157.01018006515176],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[2.0208209,3.4182946,4.371099,5.4048743,6.5023194],"circle":[305.5727518,477.3290722,608.917808,721.4927725,862.8002961],"corridorCone":[1.0,1.3897497,1.5280516,1.9470438,2.5552767]},"distribution":[[209.147,176.084],[418.685,469.848]],"quantiles":{"ellipse":{"unbounded":[2.2326457,2.8548002,3.3107388,5.333768,5.565992],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[339.1657359,423.1794207,501.3808658,738.1417152,826.3776899],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2363977,1.997633,2.1497441,3.4290087,5.0834865],"tight":[null,null,null,null,null],"reference":[1.2363977,null,null,null,null],"adaptive":[1.2363977,null,null,null,null]}}},"42":{"lat":31.661153612780797,"lon":142.5400406464679,"bearing":1.6235572237190228,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[167.68378015287595,206.48839323476847],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[2.1372224,3.1270696,4.2457253,5.4760414,6.686893],"circle":[424.542515,563.2933953,747.8068133,927.2255166,1122.0257131],"corridorCone":[1.0,1.2180444,1.4246382,1.9467937,2.3117197]},"distribution":[[272.468,258.254],[517.408,572.554]],"quantiles":{"ellipse":{"unbounded":[2.2636136,2.7529673,3.1857434,4.2781353,5.2570446],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[419.952216,493.1929841,612.9230667,877.6245361,881.5535957],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.3468099,1.7644862,1.8715182,3.6252358,4.1956823],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.3468099,1.7644862,null,null,null]}}},"48":{"lat":31.554466915999846,"lon":144.5501112993819,"bearing":1.6567128496205186,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[205.59816920011605,254.1142880465644],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[2.1857572,3.028025,4.364421,5.4585977,6.5838153],"circle":[531.3180148,677.7510005,934.3521247,1134.0090253,1358.7068646],"corridorCone":[1.0,1.2164112,1.3684082,2.0108801,2.306374]},"distribution":[[317.84,313.159],[579.342,682.229]],"quantiles":{"ellipse":{"unbounded":[2.2383877,2.7747696,3.107843,4.5768028,4.9638136],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[511.7327042,572.5148784,739.589117,1032.0572091,1096.2117832],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2467374,1.6510407,1.9892205,3.7654525,3.9949121],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.2467374,1.6510407,null,null,null]}}},"54":{"lat":31.334105646728705,"lon":146.86806522412934,"bearing":1.6787121495273045,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[241.9767776151537,296.8067056184951],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.1509267,2.9516359,4.5516108,5.5902957,6.3870552],"circle":[579.9984069,783.3952451,1152.2065266,1359.2608103,1553.1353032],"corridorCone":[1.0,1.225197,1.66435,2.0515854,2.4025034]},"distribution":[[331.586,371.041],[775.445,834.942]],"quantiles":{"ellipse":{"unbounded":[2.2298478,2.7162211,3.1289687,4.9627958,5.0890403],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[589.5056728,707.2103102,819.4233916,1200.8854649,1398.9637512],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2893726,1.5833229,2.0593722,3.8153759,3.8623006],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.2893726,1.5833229,null,null,null]}}},"60":{"lat":31.149549199098225,"lon":148.9418063216891,"bearing":1.6817298757657009,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[243.50274049722978,291.49149356513107],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[2.4819292,3.2728407,5.1472813,6.1889086,7.1079971],"circle":[625.1935005,861.1111567,1307.183187,1513.6363016,1740.1693069],"corridorCone":[1.0,1.4947738,2.1297987,2.3668662,2.7084889]},"distribution":[[362.022,408.508],[925.737,989.494]],"quantiles":{"ellipse":{"unbounded":[2.4979399,3.3633764,3.6366594,5.7133468,6.9291844],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[672.7012034,863.8564205,1007.1031305,1391.7120779,1893.0678484],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.5287278,1.8293655,2.4560347,4.2340448,5.3571372],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.5287278,1.8293655,null,null,null]}}},"66":{"lat":30.927506429438726,"lon":151.11704306254012,"bearing":1.7263694728094803,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[351.69502498880183,297.83013414048247],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[1.9220875,2.9648886,4.3514767,4.8540956,5.501222],"circle":[673.1239314,939.0218592,1455.601963,1699.6468822,1917.173877],"corridorCone":[1.0,1.6178088,2.427014,2.8304398,3.2635123]},"distribution":[[416.912,478.503],[1207.801,1227.781]],"quantiles":{"ellipse":{"unbounded":[2.2981706,2.9029037,4.0073807,4.5295015,7.1055482],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[765.6784071,1013.5070872,1335.5981307,1591.0171952,2239.6255176],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.6207343,1.9848456,2.5303772,4.4677461,5.9268853],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.6207343,1.9848456,null,null,null]}}},"72":{"lat":30.573711281847974,"lon":153.23190589031333,"bearing":1.7724664517903874,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[408.4084736549176,331.1626167683647],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.9066833,2.8358975,4.2394651,4.6218554,5.1345551],"circle":[733.7614379,996.8315197,1614.2630684,1865.5263373,2044.9002096],"corridorCone":[1.0,1.5869373,2.3783161,3.005083,3.5683546]},"distribution":[[519.824,510.61],[1416.987,1300.43]],"quantiles":{"ellipse":{"unbounded":[2.3629216,2.8304558,4.0829548,4.8701294,7.2374055],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[833.7854649,1155.7217762,1449.2971965,1773.7379709,2619.0305172],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.6282881,1.9186991,2.2766214,4.8111616,5.7327998],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.6282881,1.9186991,null,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|Chronos-2":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":31.601751976377354,"lon":130.76137959419833,"bearing":1.4778528451005029,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[28.925567911126933,16.0400308620484],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.5579704,2.1222921,2.761949,3.6922775,4.3880478],"circle":[34.6972718,52.670629,63.4198544,77.8467874,101.9296824],"corridorCone":[1.0,1.1679231,1.5692357,3.0366994,4.1464822]},"distribution":[[14.062,23.691],[85.461,55.037]],"quantiles":{"ellipse":{"unbounded":[2.0207475,3.030157,3.6366532,4.373217,5.7800606],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[42.0262687,58.3800814,86.4319372,100.8915916,110.8690652],"tight":[null,null,null,null,null],"reference":[42.0262687,null,null,null,null],"adaptive":[42.0262687,null,null,null,null]},"corridorCone":{"unbounded":[1.5289496,2.3918535,2.5601282,3.6359139,5.7543911],"tight":[1.5289496,null,null,null,null],"reference":[1.5289496,2.3918535,2.5601282,null,null],"adaptive":[1.5289496,2.3918535,2.5601282,null,null]}}},"12":{"lat":31.722050992193097,"lon":132.4126220985351,"bearing":1.47200433978651,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[66.19316485951207,38.13461021080187],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":97},"raw":{"ellipse":[1.5709058,1.9727926,2.464916,3.091213,3.4327604],"circle":[88.9812833,112.6560363,137.6764086,155.3906102,168.4438979],"corridorCone":[1.0,1.0524004,1.5697476,2.8406324,2.9405873]},"distribution":[[38.137,44.701],[140.058,116.645]],"quantiles":{"ellipse":{"unbounded":[1.8276988,2.6236834,3.0691317,3.6768933,4.4835644],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[77.4999983,115.7479225,151.8836926,188.9022125,209.0822707],"tight":[null,null,null,null,null],"reference":[77.4999983,null,null,null,null],"adaptive":[77.4999983,null,null,null,null]},"corridorCone":{"unbounded":[1.1724488,1.8429768,2.3930499,3.6315466,4.3127526],"tight":[1.1724488,null,null,null,null],"reference":[1.1724488,1.8429768,null,null,null],"adaptive":[1.1724488,1.8429768,2.3930499,null,null]}}},"18":{"lat":31.879750608470953,"lon":134.0594112089119,"bearing":1.4725313649558418,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[77.74796482871028,56.96349707696244],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":165},"raw":{"ellipse":[1.8239784,2.8395655,3.4536853,3.7514614,3.9882292],"circle":[116.5982652,202.412919,253.5357064,263.0784769,280.7448455],"corridorCone":[1.0,1.4013004,1.5141971,2.6436987,3.2323544]},"distribution":[[62.912,64.407],[184.388,164.764]],"quantiles":{"ellipse":{"unbounded":[2.2761992,2.5547268,3.0518277,3.4061528,3.5838634],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[156.1231174,171.4952833,189.5049979,229.1902392,249.057837],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[156.1231174,null,null,null,null]},"corridorCone":{"unbounded":[1.2046077,1.8847246,2.6802886,3.0222926,3.5414459],"tight":[1.2046077,null,null,null,null],"reference":[1.2046077,1.8847246,null,null,null],"adaptive":[1.2046077,1.8847246,2.6802886,null,null]}}},"24":{"lat":31.99903085341768,"lon":135.72427558832794,"bearing":1.488769471241972,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[97.50385782088438,88.77956997856857],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[1.9251368,3.0813658,4.089248,4.3294015,4.5874439],"circle":[175.6029077,298.0483536,388.5347546,415.4783215,436.6684151],"corridorCone":[1.0,1.336905,1.5870992,2.0656743,2.8731674]},"distribution":[[93.421,90.601],[234.498,241.575]],"quantiles":{"ellipse":{"unbounded":[2.42515,2.7002798,2.8206246,3.5634168,4.129978],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[216.1557987,248.5615372,260.0235172,347.3285329,402.5317029],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[216.1557987,null,null,null,null]},"corridorCone":{"unbounded":[1.0252147,2.0605599,2.5790889,2.7996057,2.9531862],"tight":[1.0252147,null,null,null,null],"reference":[1.0252147,null,null,null,null],"adaptive":[1.0252147,2.0605599,null,null,null]}}},"30":{"lat":32.1133609420607,"lon":137.41324185707379,"bearing":1.5337190673435441,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[119.66553399496799,112.22889117671818],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[2.0788672,3.2151166,4.4083317,4.6658132,5.2536866],"circle":[238.2117827,380.9365857,514.8082342,555.6639405,627.5073126],"corridorCone":[1.0,1.5579618,1.7052215,2.20644,2.6343149]},"distribution":[[138.778,121.596],[280.581,377.447]],"quantiles":{"ellipse":{"unbounded":[2.0136204,2.8642475,3.5616521,4.3876199,4.7194603],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[2.0136204,null,null,null,null]},"circle":{"unbounded":[240.8680507,327.712407,399.7212121,494.692266,564.7092503],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[240.8680507,null,null,null,null]},"corridorCone":{"unbounded":[1.2038147,1.662863,2.5786247,3.6324021,4.2366567],"tight":[null,null,null,null,null],"reference":[1.2038147,null,null,null,null],"adaptive":[1.2038147,1.662863,null,null,null]}}},"36":{"lat":32.10569160405397,"lon":139.07777472148155,"bearing":1.5595387348164553,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[140.23550737942807,162.76392107540545],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[2.038603,3.2714793,4.3408801,5.3772665,6.5163527],"circle":[312.6929988,484.2974378,635.1462607,758.4117064,914.5998925],"corridorCone":[1.0,1.1751652,1.5247516,1.8482884,2.4938546]},"distribution":[[216.01,181.923],[324.052,483.479]],"quantiles":{"ellipse":{"unbounded":[2.1603192,2.6334909,3.2906047,5.1076338,5.3463177],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[308.1111851,393.046342,504.6929698,716.6232297,858.7718934],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1696402,1.8432229,2.1650859,3.3269297,5.0686938],"tight":[null,null,null,null,null],"reference":[1.1696402,null,null,null,null],"adaptive":[1.1696402,null,null,null,null]}}},"42":{"lat":32.14933748174542,"lon":141.0052277493471,"bearing":1.5777477991589761,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[157.5218082957202,220.43592837708576],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[2.0273132,3.1926861,4.5716001,6.0876347,7.5439365],"circle":[419.4450829,569.5544104,772.7572185,970.7597909,1190.2082454],"corridorCone":[1.0,1.1001824,1.3200888,1.8681678,2.2737712]},"distribution":[[249.416,263.419],[419.178,589.407]],"quantiles":{"ellipse":{"unbounded":[2.3188706,2.5765329,3.0434215,4.2303572,5.5438775],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[419.2449633,441.3116798,621.1815413,873.4950095,904.6837715],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.4521957,1.6870023,1.83124,3.4286472,4.0065342],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.4521957,1.6870023,null,null,null]}}},"48":{"lat":32.08343479920938,"lon":142.92151610466453,"bearing":1.6514257935391978,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[224.56740845422283,247.401484688119],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[2.1901296,2.9059742,4.3096127,5.3000488,6.4483516],"circle":[534.0634222,679.1653424,986.4873364,1196.7183682,1450.9621532],"corridorCone":[1.0,1.3029229,1.4793924,2.0813072,2.3651614]},"distribution":[[303.777,289.272],[578.576,709.221]],"quantiles":{"ellipse":{"unbounded":[2.2202933,2.5064468,3.1654666,4.6345913,4.73492],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[509.417271,567.3629134,763.114346,1053.300248,1138.189803],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.3328583,1.6573721,2.1296573,3.9110816,4.1554546],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.3328583,1.6573721,null,null,null]}}},"54":{"lat":31.88137782270207,"lon":144.88279698085398,"bearing":1.7277197523786203,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[228.49214593469003,275.3645409811286],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.3106232,3.1786106,4.8441838,6.1465126,7.2016223],"circle":[586.7701541,787.3837984,1159.1362377,1419.2459868,1664.4765457],"corridorCone":[1.0,1.435019,1.7522835,2.2182391,2.5568923]},"distribution":[[387.855,317.603],[753.798,798.01]],"quantiles":{"ellipse":{"unbounded":[2.2331215,3.0233671,3.4057009,5.4559951,5.7899651],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[585.7328986,723.7602151,824.1157441,1246.8321031,1466.4755783],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2290628,1.753163,1.9140769,4.1171187,4.1848563],"tight":[null,null,null,null,null],"reference":[1.2290628,null,null,null,null],"adaptive":[1.2290628,1.753163,null,null,null]}}},"60":{"lat":31.586512063424216,"lon":146.6651056071173,"bearing":1.7514702105766737,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[247.1679194207213,289.80463272856684],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[2.5069913,3.2474168,5.0724227,6.1426967,7.2615248],"circle":[639.2896313,863.4527255,1305.5127716,1535.6036634,1819.8631087],"corridorCone":[1.0,1.5696874,2.0796818,2.4005632,2.7287347]},"distribution":[[441.993,364.712],[941.608,1009.115]],"quantiles":{"ellipse":{"unbounded":[2.5221166,3.435214,3.8277996,5.9367198,7.4121789],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[643.1203639,880.6562196,1045.4911392,1467.3786964,1987.0662201],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2645311,1.8942571,1.9659423,4.3250868,5.0850861],"tight":[null,null,null,null,null],"reference":[1.2645311,null,null,null,null],"adaptive":[1.2645311,1.8942571,1.9659423,null,null]}}},"66":{"lat":31.287901987195298,"lon":148.69982155235482,"bearing":1.8106892517475999,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[332.7814058857011,305.7861227565353],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[2.0892019,2.9559988,4.4543632,5.149166,6.0321488],"circle":[693.4266102,941.2972167,1446.7869218,1694.567819,1975.9837518],"corridorCone":[1.0,1.6025674,2.371796,2.7409797,3.2305791]},"distribution":[[467.162,391.303],[1237.014,1222.242]],"quantiles":{"ellipse":{"unbounded":[2.3934644,3.0789664,4.3198444,5.0813094,7.4758067],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[764.3152994,1024.2269213,1363.6169478,1690.257318,2376.957098],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2826873,1.8754102,2.0985289,4.5072959,5.5931453],"tight":[null,null,null,null,null],"reference":[1.2826873,null,null,null,null],"adaptive":[1.2826873,1.8754102,2.0985289,null,null]}}},"72":{"lat":30.7707826648959,"lon":150.59194031005586,"bearing":1.8880232817593912,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[391.52624712838934,356.81748915483837],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.963421,2.7072345,4.1791164,4.7643139,5.483977],"circle":[767.2691287,1001.1342035,1596.020501,1834.337656,2092.8882311],"corridorCone":[1.0,1.431365,2.1309707,2.8738262,3.4138448]},"distribution":[[574.145,441.811],[1480.009,1313.423]],"quantiles":{"ellipse":{"unbounded":[2.2756541,2.9383085,4.1821811,4.8190953,7.4238246],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[854.5568964,1150.3425544,1495.5940209,1877.4741708,2769.3312876],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2576626,1.710214,2.1246475,4.5408322,5.4773458],"tight":[null,null,null,null,null],"reference":[1.2576626,null,null,null,null],"adaptive":[1.2576626,1.710214,null,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|Moirai-1.1-R-small":{"source":"2023/24 IBTrACS \u00b7 matching 72 h TSFM adapter","nodes":{"6":{"lat":31.311768900477826,"lon":130.43905064677392,"bearing":1.4519910129228426,"n":24,"fitN":17,"fitEnd":"2023-11-12T00:00:00Z","last":"2024-11-11T06:00:00Z","axes":[22.207120042385554,17.585805471165457],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":51},"raw":{"ellipse":[2.0735061,2.5604117,3.6610905,4.1063715,4.633312],"circle":[39.5856731,55.3363364,78.0244933,88.3120742,96.8553389],"corridorCone":[1.0,1.6501219,1.7293326,2.3513749,3.6958425]},"distribution":[[28.543,25.521],[99.82,46.284]],"quantiles":{"ellipse":{"unbounded":[2.4214693,3.1352679,4.3462974,5.494307,7.6255843],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[45.9637645,62.13995,93.4393679,119.4284104,168.83771],"tight":[null,null,null,null,null],"reference":[45.9637645,null,null,null,null],"adaptive":[45.9637645,null,null,null,null]},"corridorCone":{"unbounded":[1.4799647,1.9025597,2.5176339,3.0945982,5.1526636],"tight":[1.4799647,1.9025597,null,null,null],"reference":[1.4799647,1.9025597,2.5176339,null,null],"adaptive":[1.4799647,1.9025597,2.5176339,null,null]}}},"12":{"lat":31.480635379849897,"lon":132.21845210463363,"bearing":1.2628818937155186,"n":24,"fitN":17,"fitEnd":"2023-11-12T06:00:00Z","last":"2024-11-11T12:00:00Z","axes":[56.274578816622565,41.648927613345315],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":94},"raw":{"ellipse":[1.6594308,2.0609559,2.5613533,2.7702501,3.1863246],"circle":[87.1010867,106.7732842,135.5761986,140.4356474,148.9624442],"corridorCone":[1.0,1.181303,1.4404191,2.516756,2.6279839]},"distribution":[[47.945,46.59],[132.62,106.741]],"quantiles":{"ellipse":{"unbounded":[2.1892515,2.354295,2.6721861,4.1403608,4.3280458],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[95.7890869,115.6166762,141.3823186,180.6685298,223.4912568],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1244433,1.534149,2.0658715,2.7575562,3.8877013],"tight":[1.1244433,null,null,null,null],"reference":[1.1244433,1.534149,null,null,null],"adaptive":[1.1244433,1.534149,2.0658715,null,null]}}},"18":{"lat":32.29866362560607,"lon":133.9603980028628,"bearing":1.2936280212293914,"n":24,"fitN":17,"fitEnd":"2023-11-12T12:00:00Z","last":"2024-11-11T18:00:00Z","axes":[80.81703196950215,51.4450293476099],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":161},"raw":{"ellipse":[2.0756607,2.5460292,3.2123061,3.6061464,3.8612616],"circle":[136.2821289,180.1027025,235.6936256,252.8470711,265.5196464],"corridorCone":[1.0,1.557354,1.7066852,2.922119,3.3806664]},"distribution":[[62.965,63.616],[183.474,146.422]],"quantiles":{"ellipse":{"unbounded":[2.1441999,2.7637957,2.872596,3.7849514,4.5741996],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[127.1002517,155.5769726,192.1934362,243.9296348,250.8342251],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[127.1002517,155.5769726,null,null,null]},"corridorCone":{"unbounded":[1.2689598,2.0491503,2.7646006,2.9126894,4.5723741],"tight":[1.2689598,null,null,null,null],"reference":[1.2689598,2.0491503,null,null,null],"adaptive":[1.2689598,2.0491503,2.7646006,2.9126894,null]}}},"24":{"lat":32.37643574000366,"lon":135.86415096414362,"bearing":1.464768637479023,"n":24,"fitN":17,"fitEnd":"2023-11-12T18:00:00Z","last":"2024-11-12T00:00:00Z","axes":[74.2472437118991,81.13461956445718],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":225},"raw":{"ellipse":[2.8516443,3.5802548,4.3843436,4.7846103,5.1014259],"circle":[216.105119,273.8948325,329.2544686,363.041855,387.9091526],"corridorCone":[1.0,1.2667788,1.8436453,2.7427526,2.9415188]},"distribution":[[85.603,82.94],[240.292,203.879]],"quantiles":{"ellipse":{"unbounded":[2.3318661,3.0072923,3.512926,4.7422525,5.0291744],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[2.3318661,null,null,null,null]},"circle":{"unbounded":[188.8234399,236.9618023,267.0798394,352.5159448,373.6179599],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[188.8234399,null,null,null,null]},"corridorCone":{"unbounded":[1.0504211,1.8926073,2.3395221,2.7842908,3.5368554],"tight":[1.0504211,null,null,null,null],"reference":[1.0504211,null,null,null,null],"adaptive":[1.0504211,1.8926073,2.3395221,null,null]}}},"30":{"lat":32.575357794607605,"lon":137.27111417384026,"bearing":1.3079850345144852,"n":24,"fitN":17,"fitEnd":"2023-11-13T00:00:00Z","last":"2024-11-12T06:00:00Z","axes":[118.13938252791206,122.39280029501302],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":262},"raw":{"ellipse":[1.9634677,3.1722464,3.4753597,4.230479,4.8659026],"circle":[239.9471054,379.4641959,416.9773157,501.4287821,575.8882281],"corridorCone":[1.0,1.2836823,1.8491805,2.0146156,2.3279932]},"distribution":[[103.857,142.63],[320.446,322.771]],"quantiles":{"ellipse":{"unbounded":[2.3264625,2.7126355,2.973195,4.0047008,4.486234],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[274.996548,331.7266673,352.3848081,489.5809136,530.0105324],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.1808285,1.6310333,2.2430755,2.6788967,3.9364914],"tight":[null,null,null,null,null],"reference":[1.1808285,null,null,null,null],"adaptive":[1.1808285,1.6310333,null,null,null]}}},"36":{"lat":33.23336489476659,"lon":139.37735433057873,"bearing":1.4601611472627614,"n":24,"fitN":17,"fitEnd":"2023-11-13T06:00:00Z","last":"2024-11-12T12:00:00Z","axes":[121.87841972233242,181.19603531665066],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":300},"raw":{"ellipse":[1.942539,3.2161928,4.000132,5.2994408,6.2899764],"circle":[330.2081804,474.5221253,541.9147219,656.8585953,768.7965359],"corridorCone":[1.0,1.0588201,1.3313387,1.6299397,1.9678953]},"distribution":[[166.251,181.494],[394.42,372.85]],"quantiles":{"ellipse":{"unbounded":[2.1503994,2.4554022,3.2172886,4.8407972,5.3312877],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[305.3309192,384.9943695,435.7346488,650.0339463,848.8862262],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.02951,1.4596585,1.9443569,2.3109738,4.5520703],"tight":[null,null,null,null,null],"reference":[1.02951,null,null,null,null],"adaptive":[1.02951,1.4596585,null,null,null]}}},"42":{"lat":33.065015672038236,"lon":140.88995240566032,"bearing":1.6835322976710057,"n":24,"fitN":17,"fitEnd":"2023-11-13T12:00:00Z","last":"2024-11-12T18:00:00Z","axes":[164.46765151186935,227.16891207773307],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":375},"raw":{"ellipse":[1.8309941,2.7779602,3.6927075,5.1863348,6.426143],"circle":[385.2973916,582.499823,639.1602179,870.2485861,1056.9857279],"corridorCone":[1.0,1.2195715,1.3396705,1.5025869,1.784483]},"distribution":[[204.859,195.726],[429.494,518.929]],"quantiles":{"ellipse":{"unbounded":[2.1327513,2.4748824,3.0010585,4.0364144,4.5315226],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[388.2597187,443.0502539,607.1997957,751.7613042,909.6407269],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[0.8748064,1.3563084,1.764621,2.8730759,3.9685142],"tight":[null,null,null,null,null],"reference":[0.8748064,null,null,null,null],"adaptive":[0.8748064,1.3563084,null,null,null]}}},"48":{"lat":32.8965400888692,"lon":142.97516808606122,"bearing":1.9826882023926307,"n":24,"fitN":17,"fitEnd":"2023-11-13T18:00:00Z","last":"2024-11-13T00:00:00Z","axes":[255.71183569860304,224.63211808243958],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":450},"raw":{"ellipse":[1.9870424,2.7735534,3.2189473,4.0022931,4.7979814],"circle":[462.5504457,679.5018089,754.2172335,1006.6484055,1222.9707599],"corridorCone":[1.0,1.4729532,1.90591,2.1026747,2.4692722]},"distribution":[[274.281,255.857],[577.549,508.965]],"quantiles":{"ellipse":{"unbounded":[1.9317709,2.1876613,2.8428862,3.903441,4.7705033],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[465.5162888,506.9290781,689.7160709,883.1808839,1074.2500666],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2399263,1.6739428,1.9429309,3.8064547,4.7305363],"tight":[null,null,null,null,null],"reference":[1.2399263,null,null,null,null],"adaptive":[1.2399263,1.6739428,1.9429309,null,null]}}},"54":{"lat":32.39036734389494,"lon":143.65903616088497,"bearing":2.08302307005594,"n":24,"fitN":17,"fitEnd":"2023-11-14T00:00:00Z","last":"2024-11-13T06:00:00Z","axes":[262.55467120370224,244.4224440768894],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":525},"raw":{"ellipse":[2.1843359,3.2214121,3.6325321,4.8265956,6.1106569],"circle":[567.0582398,798.0330774,944.3576132,1256.7988442,1602.5888416],"corridorCone":[1.0,1.3172974,1.8098325,2.1057208,2.4773082]},"distribution":[[423.334,298.793],[748.761,570.166]],"quantiles":{"ellipse":{"unbounded":[2.1801133,2.5238468,3.090168,4.9703493,5.1599843],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[572.0218521,660.427707,779.7462108,1246.2667605,1261.4133995],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2563877,1.7120578,1.9743659,4.0369783,5.1547319],"tight":[null,null,null,null,null],"reference":[1.2563877,null,null,null,null],"adaptive":[1.2563877,1.7120578,1.9743659,null,null]}}},"60":{"lat":31.819021892833227,"lon":145.76502589165534,"bearing":1.5605569622688527,"n":24,"fitN":17,"fitEnd":"2023-11-14T06:00:00Z","last":"2024-11-13T12:00:00Z","axes":[329.3030257619685,314.6911796658008],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":600},"raw":{"ellipse":[1.6413466,2.7632133,3.1490526,4.0426283,5.0852053],"circle":[538.7397468,905.0557934,996.2645145,1325.5956206,1672.9745217],"corridorCone":[1.0,1.1787662,1.3948875,2.0710401,2.3978753]},"distribution":[[385.773,423.712],[728.953,908.018]],"quantiles":{"ellipse":{"unbounded":[1.9534131,2.5136041,3.0330166,4.2985143,5.4265403],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[632.8057618,791.0489628,981.6907953,1358.6605837,1710.4212538],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.4386463,1.819216,2.2103321,4.0940269,5.334152],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.4386463,1.819216,null,null,null]}}},"66":{"lat":32.467322433477236,"lon":148.00169770185028,"bearing":1.5539230928526675,"n":24,"fitN":17,"fitEnd":"2023-11-14T12:00:00Z","last":"2024-11-13T18:00:00Z","axes":[352.84466281517274,358.0240337932223],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":675},"raw":{"ellipse":[1.5978589,2.7893817,3.283409,4.0875326,4.9080371],"circle":[564.3001866,991.3344846,1162.4188715,1444.2441548,1733.2904575],"corridorCone":[1.0,1.2840357,1.57712,2.4132578,2.7333287]},"distribution":[[446.983,411.815],[617.553,1168.551]],"quantiles":{"ellipse":{"unbounded":[1.8803084,2.3436834,2.9411665,4.0277489,5.4582211],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[1.8803084,null,null,null,null]},"circle":{"unbounded":[671.6073709,832.9321394,1051.0449219,1441.8083852,1951.3400781],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[671.6073709,null,null,null,null]},"corridorCone":{"unbounded":[1.1557922,1.7191457,2.2583421,4.0060527,5.1754939],"tight":[null,null,null,null,null],"reference":[1.1557922,null,null,null,null],"adaptive":[1.1557922,1.7191457,null,null,null]}}},"72":{"lat":32.008639749033634,"lon":149.7926990683162,"bearing":1.8731169124184157,"n":24,"fitN":17,"fitEnd":"2023-11-14T18:00:00Z","last":"2024-11-14T00:00:00Z","axes":[315.9940516216513,345.47002566636723],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":750},"raw":{"ellipse":[1.9738853,3.2935374,3.9927079,4.9653599,6.0085647],"circle":[624.3845679,1071.2053378,1287.2256787,1587.2994864,1912.5694409],"corridorCone":[1.0,1.5187069,1.9130215,2.7078038,3.1406502]},"distribution":[[578.768,416.634],[1134.664,1292.774]],"quantiles":{"ellipse":{"unbounded":[2.5309747,3.0542688,3.7969763,5.0683346,7.172377],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[833.6796917,1013.087544,1217.5022717,1607.4325033,2347.5858232],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"corridorCone":{"unbounded":[1.2297784,1.7250307,2.3564746,4.3824424,4.6436375],"tight":[null,null,null,null,null],"reference":[1.2297784,null,null,null,null],"adaptive":[1.2297784,1.7250307,null,null,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|ATCF:CMC / TECHNUM 03":{"source":"Earlier CHAMPI ATCF cycles \u00b7 same aid and TECHNUM 03","nodes":{"6":{"lat":33.2,"lon":130.9,"bearing":1.3465276689140588,"n":18,"fitN":4,"fitEnd":"2026-10-16T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[61.41693586595839,10.338949345397129],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":75},"raw":{"ellipse":[1.6771503,1.9717339,3.2251656,4.1893439,4.6714331],"circle":[71.6122136,79.5684708,89.3725554,96.914159,100.6849608],"corridorCone":[1.0,1.0941427,2.6569671,3.8591398,4.4602261]},"distribution":[[19.747,11.419],[44.642,53.058]],"quantiles":{"ellipse":{"unbounded":[1.3217485,2.8856399,5.1460006,5.6086463,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[31.7961472,39.2828834,62.0635505,104.0263372,null],"tight":[31.7961472,null,null,null,null],"reference":[31.7961472,39.2828834,null,null,null],"adaptive":[31.7961472,39.2828834,62.0635505,null,null]},"corridorCone":{"unbounded":[1.1946613,2.8799187,5.1301171,5.4241881,null],"tight":[1.1946613,2.8799187,null,null,null],"reference":[1.1946613,2.8799187,null,null,null],"adaptive":[1.1946613,2.8799187,5.1301171,5.4241881,null]}}},"12":{"lat":33.7,"lon":133.7,"bearing":1.3352830847946924,"n":16,"fitN":4,"fitEnd":"2026-10-17T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[108.68518943594809,53.6259279232038],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":120},"raw":{"ellipse":[1.4254897,1.6548454,1.7402645,1.8059715,1.838825],"circle":[121.7931115,132.3604585,140.349715,146.4952969,149.5680878],"corridorCone":[1.0,1.2881568,1.3410558,1.3817474,1.4020931]},"distribution":[[30.587,21.061],[51.988,50.778]],"quantiles":{"ellipse":{"unbounded":[0.5354621,0.7917351,0.9360063,1.1462839,null],"tight":[0.5354621,null,null,null,null],"reference":[0.5354621,null,null,null,null],"adaptive":[0.5354621,0.7917351,0.9360063,null,null]},"circle":{"unbounded":[46.0670227,55.5975401,59.6296052,84.2335954,null],"tight":[46.0670227,55.5975401,59.6296052,null,null],"reference":[46.0670227,55.5975401,59.6296052,null,null],"adaptive":[46.0670227,55.5975401,59.6296052,84.2335954,null]},"corridorCone":{"unbounded":[0.3959319,0.6971087,0.9227861,1.1077019,null],"tight":[0.3959319,0.6971087,0.9227861,1.1077019,null],"reference":[0.3959319,0.6971087,0.9227861,1.1077019,null],"adaptive":[0.3959319,0.6971087,0.9227861,1.1077019,null]}}},"18":{"lat":34.4,"lon":136.9,"bearing":1.1758205568437041,"n":17,"fitN":4,"fitEnd":"2026-10-17T06:00:00Z","last":"2026-10-25T18:00:00Z","axes":[135.0635022857607,74.85942767338128],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":162},"raw":{"ellipse":[1.5637649,1.6119493,1.6276089,1.6396547,1.6456776],"circle":[158.2810331,165.3516361,178.7833451,189.1154289,194.2814709],"corridorCone":[1.0,1.2257862,1.2689865,1.3022176,1.3188331]},"distribution":[[23.15,29.089],[77.691,82.86]],"quantiles":{"ellipse":{"unbounded":[0.4185803,0.922926,1.1166425,1.3661471,null],"tight":[0.4185803,null,null,null,null],"reference":[0.4185803,null,null,null,null],"adaptive":[0.4185803,0.922926,1.1166425,null,null]},"circle":{"unbounded":[31.3928659,85.7832597,100.5222145,118.018176,null],"tight":[31.3928659,85.7832597,null,null,null],"reference":[31.3928659,85.7832597,100.5222145,null,null],"adaptive":[31.3928659,85.7832597,100.5222145,118.018176,null]},"corridorCone":{"unbounded":[0.3885802,0.6510467,1.1034098,1.2616836,null],"tight":[0.3885802,0.6510467,1.1034098,null,null],"reference":[0.3885802,0.6510467,1.1034098,1.2616836,null],"adaptive":[0.3885802,0.6510467,1.1034098,1.2616836,null]}}},"24":{"lat":35.8,"lon":139.8,"bearing":1.1106800071502376,"n":15,"fitN":4,"fitEnd":"2026-10-18T00:00:00Z","last":"2026-10-25T12:00:00Z","axes":[157.47593725933564,94.94976866771628],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":194},"raw":{"ellipse":[1.4451239,1.4660593,1.4987675,1.5239276,1.5365077],"circle":[190.7857839,195.9976171,205.2588491,212.3828737,215.944886],"corridorCone":[1.0,1.0301143,1.1199358,1.1890293,1.223576]},"distribution":[[38.955,25.05],[65.789,79.921]],"quantiles":{"ellipse":{"unbounded":[0.4320089,0.7016246,0.842383,0.9361658,null],"tight":[0.4320089,0.7016246,null,null,null],"reference":[0.4320089,0.7016246,0.842383,0.9361658,null],"adaptive":[0.4320089,0.7016246,0.842383,0.9361658,null]},"circle":{"unbounded":[58.6076076,75.0199194,88.5224773,125.9085604,null],"tight":[58.6076076,75.0199194,88.5224773,null,null],"reference":[58.6076076,75.0199194,88.5224773,125.9085604,null],"adaptive":[58.6076076,75.0199194,88.5224773,125.9085604,null]},"corridorCone":{"unbounded":[0.2638202,0.6076025,0.8374311,0.8780973,null],"tight":[0.2638202,0.6076025,0.8374311,0.8780973,null],"reference":[0.2638202,0.6076025,0.8374311,0.8780973,null],"adaptive":[0.2638202,0.6076025,0.8374311,0.8780973,null]}}},"30":{"lat":37.5,"lon":145.2,"bearing":1.140491768327134,"n":16,"fitN":4,"fitEnd":"2026-10-17T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[225.11781715143553,101.10645871239032],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":243},"raw":{"ellipse":[1.2954817,1.3303475,1.5245872,1.6740023,1.7487099],"circle":[238.2772044,247.1012612,278.9444562,303.4392216,315.6866043],"corridorCone":[1.0,1.0584223,1.1250271,1.1762616,1.2018788]},"distribution":[[47.287,18.06],[89.898,109.398]],"quantiles":{"ellipse":{"unbounded":[0.4177296,0.7894445,1.0862277,1.5265914,null],"tight":[0.4177296,null,null,null,null],"reference":[0.4177296,null,null,null,null],"adaptive":[0.4177296,0.7894445,null,null,null]},"circle":{"unbounded":[59.1959194,108.0304373,115.4190619,170.8332993,null],"tight":[59.1959194,108.0304373,115.4190619,null,null],"reference":[59.1959194,108.0304373,115.4190619,170.8332993,null],"adaptive":[59.1959194,108.0304373,115.4190619,170.8332993,null]},"corridorCone":{"unbounded":[0.1881129,0.7888983,1.0774862,1.4825567,null],"tight":[0.1881129,0.7888983,1.0774862,null,null],"reference":[0.1881129,0.7888983,1.0774862,1.4825567,null],"adaptive":[0.1881129,0.7888983,1.0774862,1.4825567,null]}}},"36":{"lat":40.1,"lon":151.6,"bearing":0.9150155846039414,"n":14,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[181.96024286134895,139.74495552991561],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":237},"raw":{"ellipse":[1.3801995,1.5120944,1.7458908,1.9257342,2.0156559],"circle":[225.3549236,246.0303725,290.2899146,324.3357162,341.3586171],"corridorCone":[1.0,1.056554,1.0982788,1.1303747,1.1464227]},"distribution":[[30.588,29.512],[96.929,91.055]],"quantiles":{"ellipse":{"unbounded":[0.5531006,0.677188,0.6808132,0.8087672,null],"tight":[0.5531006,0.677188,0.6808132,0.8087672,null],"reference":[0.5531006,0.677188,0.6808132,0.8087672,null],"adaptive":[0.5531006,0.677188,0.6808132,0.8087672,null]},"circle":{"unbounded":[89.6009089,98.5173115,107.9006839,129.4595445,null],"tight":[89.6009089,98.5173115,107.9006839,129.4595445,null],"reference":[89.6009089,98.5173115,107.9006839,129.4595445,null],"adaptive":[89.6009089,98.5173115,107.9006839,129.4595445,null]},"corridorCone":{"unbounded":[0.2293209,0.5633837,0.6444769,0.8023742,null],"tight":[0.2293209,0.5633837,0.6444769,0.8023742,null],"reference":[0.2293209,0.5633837,0.6444769,0.8023742,null],"adaptive":[0.2293209,0.5633837,0.6444769,0.8023742,null]}}},"42":{"lat":42.9,"lon":154.9,"bearing":0.7821887353585018,"n":15,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-25T18:00:00Z","axes":[252.66082144260906,257.0987882246465],"radii":{"unbounded":null,"tight":188,"reference":250,"adaptive":373},"raw":{"ellipse":[1.3539423,1.5376383,1.5794001,1.6115245,1.6275867],"circle":[344.7690096,392.4533453,403.0061693,411.1237263,415.1825047],"corridorCone":[1.0,1.16806,1.1837767,1.1958664,1.2019112]},"distribution":[[45.781,20.934],[106.897,113.545]],"quantiles":{"ellipse":{"unbounded":[0.2443875,0.4237389,0.489524,0.7567111,null],"tight":[0.2443875,0.4237389,0.489524,null,null],"reference":[0.2443875,0.4237389,0.489524,0.7567111,null],"adaptive":[0.2443875,0.4237389,0.489524,0.7567111,null]},"circle":{"unbounded":[61.7727029,108.9271853,125.5605947,194.1788966,null],"tight":[61.7727029,108.9271853,125.5605947,null,null],"reference":[61.7727029,108.9271853,125.5605947,194.1788966,null],"adaptive":[61.7727029,108.9271853,125.5605947,194.1788966,null]},"corridorCone":{"unbounded":[0.0814241,0.1547256,0.4219654,0.713393,null],"tight":[0.0814241,0.1547256,0.4219654,0.713393,null],"reference":[0.0814241,0.1547256,0.4219654,0.713393,null],"adaptive":[0.0814241,0.1547256,0.4219654,0.713393,null]}}},"48":{"lat":44.9,"lon":158.0,"bearing":0.8269038928878957,"n":14,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[299.3422853582891,228.40016329017772],"radii":{"unbounded":null,"tight":225,"reference":300,"adaptive":419},"raw":{"ellipse":[1.4333416,1.6585459,1.7104342,1.7503482,1.7703053],"circle":[382.9531424,442.9864258,451.2688645,457.6399712,460.8255245],"corridorCone":[1.0,1.1584095,1.2479271,1.3167869,1.3512168]},"distribution":[[22.008,36.729],[99.921,99.638]],"quantiles":{"ellipse":{"unbounded":[0.2698603,0.3882113,0.5192993,0.9310601,null],"tight":[0.2698603,0.3882113,0.5192993,null,null],"reference":[0.2698603,0.3882113,0.5192993,0.9310601,null],"adaptive":[0.2698603,0.3882113,0.5192993,0.9310601,null]},"circle":{"unbounded":[73.9848267,111.1950802,119.1840458,274.4518866,null],"tight":[73.9848267,111.1950802,119.1840458,null,null],"reference":[73.9848267,111.1950802,119.1840458,274.4518866,null],"adaptive":[73.9848267,111.1950802,119.1840458,274.4518866,null]},"corridorCone":{"unbounded":[0.1676073,0.2162126,0.2506966,0.9097432,null],"tight":[0.1676073,0.2162126,0.2506966,0.9097432,null],"reference":[0.1676073,0.2162126,0.2506966,0.9097432,null],"adaptive":[0.1676073,0.2162126,0.2506966,0.9097432,null]}}},"54":{"lat":47.0,"lon":161.2,"bearing":0.6293471425159939,"n":15,"fitN":4,"fitEnd":"2026-10-18T06:00:00Z","last":"2026-10-25T18:00:00Z","axes":[379.4165564375986,292.137290738372],"radii":{"unbounded":null,"tight":262,"reference":350,"adaptive":457},"raw":{"ellipse":[1.3067527,1.3585618,1.5003076,1.6093428,1.6638604],"circle":[452.2343261,462.0382026,516.2395244,557.9328489,578.7795111],"corridorCone":[1.0,1.0577874,1.075036,1.0883042,1.0949383]},"distribution":[[45.606,33.797],[105.584,178.294]],"quantiles":{"ellipse":{"unbounded":[0.2116804,0.2581421,0.7784489,0.9006965,null],"tight":[0.2116804,0.2581421,null,null,null],"reference":[0.2116804,0.2581421,0.7784489,0.9006965,null],"adaptive":[0.2116804,0.2581421,0.7784489,0.9006965,null]},"circle":{"unbounded":[77.6046134,80.312575,228.0354344,302.0556211,null],"tight":[77.6046134,80.312575,228.0354344,null,null],"reference":[77.6046134,80.312575,228.0354344,302.0556211,null],"adaptive":[77.6046134,80.312575,228.0354344,302.0556211,null]},"corridorCone":{"unbounded":[0.1156899,0.25762,0.3627641,0.8409069,null],"tight":[0.1156899,0.25762,0.3627641,0.8409069,null],"reference":[0.1156899,0.25762,0.3627641,0.8409069,null],"adaptive":[0.1156899,0.25762,0.3627641,0.8409069,null]}}},"60":{"lat":49.3,"lon":162.8,"bearing":0.3895953771709045,"n":14,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[362.19611490258046,325.37332863105377],"radii":{"unbounded":null,"tight":300,"reference":400,"adaptive":496},"raw":{"ellipse":[1.4418687,1.4566333,1.5888604,1.6905736,1.7414302],"circle":[495.4560483,498.1682984,554.7423234,598.2608042,620.0200446],"corridorCone":[1.0,1.0226589,1.05093,1.072677,1.0835505]},"distribution":[[42.806,37.917],[94.083,185.328]],"quantiles":{"ellipse":{"unbounded":[0.21922,0.3526639,0.399849,0.8741204,null],"tight":[0.21922,0.3526639,0.399849,null,null],"reference":[0.21922,0.3526639,0.399849,0.8741204,null],"adaptive":[0.21922,0.3526639,0.399849,0.8741204,null]},"circle":{"unbounded":[76.4889119,127.1032714,136.3667447,287.4319095,null],"tight":[76.4889119,127.1032714,136.3667447,287.4319095,null],"reference":[76.4889119,127.1032714,136.3667447,287.4319095,null],"adaptive":[76.4889119,127.1032714,136.3667447,287.4319095,null]},"corridorCone":{"unbounded":[0.1338959,0.2914724,0.3064726,0.8342396,null],"tight":[0.1338959,0.2914724,0.3064726,0.8342396,null],"reference":[0.1338959,0.2914724,0.3064726,0.8342396,null],"adaptive":[0.1338959,0.2914724,0.3064726,0.8342396,null]}}},"66":{"lat":50.4,"lon":163.4,"bearing":0.697123102992394,"n":14,"fitN":4,"fitEnd":"2026-10-18T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[360.0471394579941,361.58307922171446],"radii":{"unbounded":null,"tight":338,"reference":450,"adaptive":543},"raw":{"ellipse":[1.4575827,1.5411473,1.6823824,1.7910248,1.845346],"circle":[525.9498268,556.4783306,607.0363458,645.9271267,665.3725171],"corridorCone":[1.0,1.0258582,1.1201439,1.1926713,1.228935]},"distribution":[[53.488,27.778],[173.409,137.3]],"quantiles":{"ellipse":{"unbounded":[0.2823793,0.495889,0.5366892,0.8803887,null],"tight":[0.2823793,0.495889,0.5366892,0.8803887,null],"reference":[0.2823793,0.495889,0.5366892,0.8803887,null],"adaptive":[0.2823793,0.495889,0.5366892,0.8803887,null]},"circle":{"unbounded":[101.6753772,179.1891917,193.2504561,318.315117,null],"tight":[101.6753772,179.1891917,193.2504561,318.315117,null],"reference":[101.6753772,179.1891917,193.2504561,318.315117,null],"adaptive":[101.6753772,179.1891917,193.2504561,318.315117,null]},"corridorCone":{"unbounded":[0.0771304,0.157919,0.200466,0.8743193,null],"tight":[0.0771304,0.157919,0.200466,0.8743193,null],"reference":[0.0771304,0.157919,0.200466,0.8743193,null],"adaptive":[0.0771304,0.157919,0.200466,0.8743193,null]}}},"72":{"lat":51.1,"lon":165.4,"bearing":1.0790770030689911,"n":13,"fitN":4,"fitEnd":"2026-10-19T00:00:00Z","last":"2026-10-25T12:00:00Z","axes":[319.2987316399742,435.6895423983349],"radii":{"unbounded":null,"tight":375,"reference":500,"adaptive":545},"raw":{"ellipse":[1.4367185,1.4767067,1.6317467,1.7510082,1.810639],"circle":[541.2363792,549.3670948,627.6584174,687.8825116,717.9945588],"corridorCone":[1.0,1.0690601,1.2467362,1.38341,1.451747]},"distribution":[[41.98,42.803],[228.046,146.043]],"quantiles":{"ellipse":{"unbounded":[0.2096192,0.6355696,0.7905798,1.0070509,null],"tight":[0.2096192,0.6355696,0.7905798,null,null],"reference":[0.2096192,0.6355696,0.7905798,1.0070509,null],"adaptive":[0.2096192,0.6355696,0.7905798,1.0070509,null]},"circle":{"unbounded":[80.2683822,202.9365535,292.5255452,322.9764346,null],"tight":[80.2683822,202.9365535,292.5255452,322.9764346,null],"reference":[80.2683822,202.9365535,292.5255452,322.9764346,null],"adaptive":[80.2683822,202.9365535,292.5255452,322.9764346,null]},"corridorCone":{"unbounded":[0.098242,0.1685999,0.3454922,0.6609597,null],"tight":[0.098242,0.1685999,0.3454922,0.6609597,null],"reference":[0.098242,0.1685999,0.3454922,0.6609597,null],"adaptive":[0.098242,0.1685999,0.3454922,0.6609597,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|ATCF:NGX / TECHNUM 03":{"source":"Earlier CHAMPI ATCF cycles \u00b7 same aid and TECHNUM 03","nodes":{"6":{"lat":32.1,"lon":130.9,"bearing":1.496918867375309,"n":13,"fitN":4,"fitEnd":"2026-10-16T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[12.051109214770083,15.032578703541295],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[2.3885132,3.2865483,3.3154888,3.3377508,3.3488818],"circle":[31.0675882,39.992565,43.7523489,46.6444903,48.090561],"corridorCone":[1.0,1.4750427,2.1449403,2.6602462,2.9178991]},"distribution":[[24.28,14.048],[59.848,51.443]],"quantiles":{"ellipse":{"unbounded":[3.3684823,4.6510636,5.4190537,9.9999484,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[43.3205298,66.7055823,70.0412574,122.3145883,null],"tight":[null,null,null,null,null],"reference":[43.3205298,null,null,null,null],"adaptive":[43.3205298,null,null,null,null]},"corridorCone":{"unbounded":[0.9344926,2.3292176,3.4901988,4.162949,null],"tight":[0.9344926,2.3292176,null,null,null],"reference":[0.9344926,2.3292176,null,null,null],"adaptive":[0.9344926,2.3292176,null,null,null]}}},"12":{"lat":32.2,"lon":132.7,"bearing":1.370043757362724,"n":11,"fitN":4,"fitEnd":"2026-10-17T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[38.80013365111815,49.851535030468014],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":80},"raw":{"ellipse":[1.4088537,1.6901805,2.1179263,2.4469616,2.6114792],"circle":[63.613007,71.0827834,90.6371409,105.6789544,113.1998612],"corridorCone":[1.0,1.1389231,1.3764095,1.5590913,1.6504322]},"distribution":[[22.764,24.429],[100.318,50.457]],"quantiles":{"ellipse":{"unbounded":[0.7909878,1.0992831,2.6119549,4.3345729,null],"tight":[0.7909878,1.0992831,null,null,null],"reference":[0.7909878,1.0992831,null,null,null],"adaptive":[0.7909878,1.0992831,null,null,null]},"circle":{"unbounded":[32.2517989,51.2025364,102.0063192,185.0954404,null],"tight":[32.2517989,51.2025364,null,null,null],"reference":[32.2517989,51.2025364,null,null,null],"adaptive":[32.2517989,51.2025364,null,null,null]},"corridorCone":{"unbounded":[0.4900287,0.6544203,1.012136,2.469572,null],"tight":[0.4900287,0.6544203,1.012136,null,null],"reference":[0.4900287,0.6544203,1.012136,null,null],"adaptive":[0.4900287,0.6544203,1.012136,null,null]}}},"18":{"lat":32.9,"lon":135.1,"bearing":1.370868585955854,"n":12,"fitN":4,"fitEnd":"2026-10-17T06:00:00Z","last":"2026-10-25T18:00:00Z","axes":[66.15138656002541,52.83523603319311],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":115},"raw":{"ellipse":[1.2480367,1.5842683,1.8614106,2.074597,2.1811902],"circle":[76.5592446,94.8473809,110.7209546,122.9313959,129.0366166],"corridorCone":[1.0,1.1199127,1.3529106,1.5321397,1.6217543]},"distribution":[[18.568,19.114],[53.333,51.411]],"quantiles":{"ellipse":{"unbounded":[0.6121353,0.9346065,1.3324274,1.3531071,null],"tight":[0.6121353,0.9346065,null,null,null],"reference":[0.6121353,0.9346065,1.3324274,1.3531071,null],"adaptive":[0.6121353,0.9346065,1.3324274,1.3531071,null]},"circle":{"unbounded":[33.3585241,52.9482497,74.4504035,80.1104735,null],"tight":[33.3585241,52.9482497,74.4504035,80.1104735,null],"reference":[33.3585241,52.9482497,74.4504035,80.1104735,null],"adaptive":[33.3585241,52.9482497,74.4504035,80.1104735,null]},"corridorCone":{"unbounded":[0.3997645,0.9235047,0.977515,1.24835,null],"tight":[0.3997645,0.9235047,0.977515,1.24835,null],"reference":[0.3997645,0.9235047,0.977515,1.24835,null],"adaptive":[0.3997645,0.9235047,0.977515,1.24835,null]}}},"24":{"lat":33.0,"lon":136.8,"bearing":1.362864078198013,"n":10,"fitN":4,"fitEnd":"2026-10-18T00:00:00Z","last":"2026-10-25T12:00:00Z","axes":[61.31507869224136,24.911077057506954],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":150},"raw":{"ellipse":[1.3664973,1.4855321,2.5535104,3.3750323,3.7857932],"circle":[65.6002705,66.6817891,89.751048,107.4966318,116.3694237],"corridorCone":[1.0,1.1040922,2.2496074,3.1307729,3.5713556]},"distribution":[[32.758,28.283],[47.218,62.695]],"quantiles":{"ellipse":{"unbounded":[1.6154765,2.4452692,2.5701104,3.476159,null],"tight":[1.6154765,null,null,null,null],"reference":[1.6154765,2.4452692,null,null,null],"adaptive":[1.6154765,2.4452692,null,null,null]},"circle":{"unbounded":[58.47771,67.5815315,80.9907588,89.5287438,null],"tight":[58.47771,67.5815315,80.9907588,89.5287438,null],"reference":[58.47771,67.5815315,80.9907588,89.5287438,null],"adaptive":[58.47771,67.5815315,80.9907588,89.5287438,null]},"corridorCone":{"unbounded":[1.4269863,2.3888102,2.4128084,3.4524,null],"tight":[1.4269863,2.3888102,2.4128084,3.4524,null],"reference":[1.4269863,2.3888102,2.4128084,3.4524,null],"adaptive":[1.4269863,2.3888102,2.4128084,3.4524,null]}}},"30":{"lat":33.8,"lon":139.5,"bearing":1.2505308013573277,"n":11,"fitN":4,"fitEnd":"2026-10-17T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[70.7536591246142,54.4932883097996],"radii":{"unbounded":null,"tight":131,"reference":175,"adaptive":175},"raw":{"ellipse":[1.254439,1.4270786,1.5327011,1.6139492,1.6545733],"circle":[82.3185373,88.1947017,95.7944114,101.640342,104.5633073],"corridorCone":[1.0,1.0893045,1.1247818,1.152072,1.1657171]},"distribution":[[54.582,33.94],[95.722,63.708]],"quantiles":{"ellipse":{"unbounded":[0.8165526,1.7880429,1.8212293,2.1795458,null],"tight":[0.8165526,1.7880429,1.8212293,null,null],"reference":[0.8165526,1.7880429,1.8212293,2.1795458,null],"adaptive":[0.8165526,1.7880429,1.8212293,2.1795458,null]},"circle":{"unbounded":[57.7353217,114.9841421,123.7677688,125.7557744,null],"tight":[57.7353217,114.9841421,123.7677688,125.7557744,null],"reference":[57.7353217,114.9841421,123.7677688,125.7557744,null],"adaptive":[57.7353217,114.9841421,123.7677688,125.7557744,null]},"corridorCone":{"unbounded":[0.6228366,0.9825656,1.1691023,2.038455,null],"tight":[0.6228366,0.9825656,1.1691023,2.038455,null],"reference":[0.6228366,0.9825656,1.1691023,2.038455,null],"adaptive":[0.6228366,0.9825656,1.1691023,2.038455,null]}}},"36":{"lat":35.0,"lon":144.4,"bearing":1.3066140594956077,"n":9,"fitN":4,"fitEnd":"2026-10-18T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[85.17970842297483,28.240535916243594],"radii":{"unbounded":null,"tight":150,"reference":200,"adaptive":200},"raw":{"ellipse":[1.6092037,1.942511,2.1206723,2.2577195,2.3262431],"circle":[97.4773103,97.7233177,107.0773843,114.2728202,117.8705381],"corridorCone":[1.0,1.3993387,1.7264569,1.9780862,2.1039009]},"distribution":[[57.884,39.299],[107.898,72.954]],"quantiles":{"ellipse":{"unbounded":[1.7461181,1.804222,2.6179537,3.7497249,null],"tight":[1.7461181,null,null,null,null],"reference":[1.7461181,1.804222,null,null,null],"adaptive":[1.7461181,1.804222,null,null,null]},"circle":{"unbounded":[65.6971486,101.0227897,107.603978,190.0130396,null],"tight":[65.6971486,101.0227897,107.603978,null,null],"reference":[65.6971486,101.0227897,107.603978,190.0130396,null],"adaptive":[65.6971486,101.0227897,107.603978,190.0130396,null]},"corridorCone":{"unbounded":[1.3915953,1.7780813,2.4304674,3.1947025,null],"tight":[1.3915953,1.7780813,2.4304674,3.1947025,null],"reference":[1.3915953,1.7780813,2.4304674,3.1947025,null],"adaptive":[1.3915953,1.7780813,2.4304674,3.1947025,null]}}}}},"direct_vector_feedback_v1|2026-10-26T00:00:00Z|ATCF:UKM / TECHNUM 03":{"source":"Earlier CHAMPI ATCF cycles \u00b7 same aid and TECHNUM 03","nodes":{"6":{"lat":31.7,"lon":131.3,"bearing":1.287559116536306,"n":18,"fitN":4,"fitEnd":"2026-10-16T18:00:00Z","last":"2026-10-25T18:00:00Z","axes":[18.544372975489914,5.0],"radii":{"unbounded":null,"tight":38,"reference":50,"adaptive":50},"raw":{"ellipse":[1.1250541,1.4295536,2.2051364,2.8017385,3.1000396],"circle":[18.7295474,22.1217686,31.7979516,39.2411694,42.9627782],"corridorCone":[0.4015749,0.8173015,1.4292068,1.8999031,2.1352513]},"distribution":[[12.144,13.151],[38.332,33.5]],"quantiles":{"ellipse":{"unbounded":[2.9811024,4.5104962,6.0225739,9.1117651,null],"tight":[null,null,null,null,null],"reference":[null,null,null,null,null],"adaptive":[null,null,null,null,null]},"circle":{"unbounded":[24.3516054,34.4077471,45.4877988,76.3871331,null],"tight":[24.3516054,34.4077471,null,null,null],"reference":[24.3516054,34.4077471,45.4877988,null,null],"adaptive":[24.3516054,34.4077471,45.4877988,null,null]},"corridorCone":{"unbounded":[2.8846336,4.4831892,5.9541599,8.7263108,null],"tight":[2.8846336,4.4831892,5.9541599,null,null],"reference":[2.8846336,4.4831892,5.9541599,8.7263108,null],"adaptive":[2.8846336,4.4831892,5.9541599,8.7263108,null]}}},"12":{"lat":32.2,"lon":133.4,"bearing":1.29474251548704,"n":16,"fitN":4,"fitEnd":"2026-10-17T12:00:00Z","last":"2026-10-25T12:00:00Z","axes":[62.28107592238852,22.171487407947346],"radii":{"unbounded":null,"tight":60,"reference":80,"adaptive":80},"raw":{"ellipse":[1.4142219,1.6455915,1.8584161,2.0221272,2.1039828],"circle":[66.1099675,77.0108313,83.5135268,88.5156003,91.0166371],"corridorCone":[1.0,1.1617954,1.3737501,1.5367922,1.6183133]},"distribution":[[19.16,11.184],[40.951,46.183]],"quantiles":{"ellipse":{"unbounded":[0.8923509,1.4003353,2.0439282,3.2361034,null],"tight":[0.8923509,null,null,null,null],"reference":[0.8923509,null,null,null,null],"adaptive":[0.8923509,null,null,null,null]},"circle":{"unbounded":[34.6975701,43.2490957,53.7803735,78.4957661,null],"tight":[34.6975701,43.2490957,53.7803735,null,null],"reference":[34.6975701,43.2490957,53.7803735,78.4957661,null],"adaptive":[34.6975701,43.2490957,53.7803735,78.4957661,null]},"corridorCone":{"unbounded":[0.5293036,1.3845571,2.0229903,3.1895336,null],"tight":[0.5293036,1.3845571,2.0229903,null,null],"reference":[0.5293036,1.3845571,2.0229903,3.1895336,null],"adaptive":[0.5293036,1.3845571,2.0229903,3.1895336,null]}}},"18":{"lat":33.0,"lon":136.8,"bearing":1.709064151388172,"n":17,"fitN":4,"fitEnd":"2026-10-17T06:00:00Z","last":"2026-10-25T18:00:00Z","axes":[61.96300367939314,45.05217303568291],"radii":{"unbounded":null,"tight":86,"reference":115,"adaptive":115},"raw":{"ellipse":[1.362216,1.5478044,1.6965527,1.8109745,1.8681854],"circle":[74.7074771,83.3106629,91.1407493,97.1638927,100.1754644],"corridorCone":[1.0,1.116862,1.2314001,1.3195064,1.3635595]},"distribution":[[23.836,30.977],[64.677,51.038]],"quantiles":{"ellipse":{"unbounded":[0.8393233,1.2814209,1.4058228,2.098022,null],"tight":[0.8393233,1.2814209,null,null,null],"reference":[0.8393233,1.2814209,1.4058228,null,null],"adaptive":[0.8393233,1.2814209,1.4058228,null,null]},"circle":{"unbounded":[42.7261158,75.3178216,78.9757944,94.614211,null],"tight":[42.7261158,75.3178216,78.9757944,null,null],"reference":[42.7261158,75.3178216,78.9757944,94.614211,null],"adaptive":[42.7261158,75.3178216,78.9757944,94.614211,null]},"corridorCone":{"unbounded":[0.687591,0.8718525,1.0793968,2.0956855,null],"tight":[0.687591,0.8718525,1.0793968,null,null],"reference":[0.687591,0.8718525,1.0793968,2.0956855,null],"adaptive":[0.687591,0.8718525,1.0793968,2.0956855,null]}}},"24":{"lat":32.6,"lon":137.6,"bearing":2.1111846250488173,"n":15,"fitN":4,"fitEnd":"2026-10-18T00:00:00Z","last":"2026-10-25T12:00:00Z","axes":[96.82865696921115,35.32730001000549],"radii":{"unbounded":null,"tight":112,"reference":150,"adaptive":150},"raw":{"ellipse":[1.481248,1.6776958,1.8666133,2.0119345,2.0845951],"circle":[105.6598766,108.3263893,109.306229,110.0599518,110.4368133],"corridorCone":[1.0,1.3175104,1.59251,1.8040482,1.9098173]},"distribution":[[20.971,34.152],[62.978,98.8]],"quantiles":{"ellipse":{"unbounded":[0.9697843,1.591488,2.4181331,6.2126965,null],"tight":[0.9697843,null,null,null,null],"reference":[0.9697843,null,null,null,null],"adaptive":[0.9697843,null,null,null,null]},"circle":{"unbounded":[45.7430827,78.8549647,97.0322219,227.7617546,null],"tight":[45.7430827,78.8549647,97.0322219,null,null],"reference":[45.7430827,78.8549647,97.0322219,null,null],"adaptive":[45.7430827,78.8549647,97.0322219,null,null]},"corridorCone":{"unbounded":[0.9667332,1.4685728,2.371459,6.1759018,null],"tight":[0.9667332,1.4685728,2.371459,null,null],"reference":[0.9667332,1.4685728,2.371459,null,null],"adaptive":[0.9667332,1.4685728,2.371459,null,null]}}}}}},"adaptiveContext":{"base:6":[[1722880800000,0,null],[1722924000000,1,null],[1722967200000,2,null],[1723010400000,3,[1.78316,1.21463]],[1723053600000,4,[1.38622,1.06633]],[1723096800000,4,[0.91201,0.89547]],[1723140000000,4,[0.92743,0.89547]],[1723183200000,4,[0.83813,0.56535]],[1723226400000,4,[0.62008,1.23583]],[1723269600000,4,[0.83813,1.14678]],[1723312800000,4,[1.05836,1.14678]],[1723356000000,4,[0.86775,1.62025]],[1723356000000,0,null],[1723399200000,4,[1.36778,1.28416]],[1723399200000,1,null],[1723442400000,4,[1.07437,1.67659]],[1723442400000,2,null],[1723442400000,0,null],[1723485600000,4,[1.14229,1.67659]],[1723485600000,3,[0.70633,1.33212]],[1723485600000,1,null],[1723485600000,0,null],[1723528800000,4,[1.6608,1.61559]],[1723528800000,4,[0.98288,0.85635]],[1723528800000,2,null],[1723528800000,1,null],[1723572000000,4,[1.53181,1.40469]],[1723572000000,4,[0.51335,0.85635]],[1723572000000,3,[0.43718,0.43134]],[1723572000000,2,null],[1723615200000,4,[1.53181,0.57113]],[1723615200000,4,[1.05416,0.97667]],[1723615200000,4,[0.48021,0.27346]],[1723615200000,3,[1.16632,0.25551]],[1723658400000,4,[1.81515,1.36138]],[1723658400000,4,[0.51858,0.36202]],[1723658400000,4,[1.3966,0.95641]],[1723701600000,4,[1.69192,2.17668]],[1723701600000,4,[0.51858,0.58571]],[1723701600000,4,[1.27756,1.3013]],[1723744800000,4,[2.10508,4.18926]],[1723744800000,4,[0.73801,0.5759]],[1723744800000,4,[1.49018,1.87657]],[1723788000000,4,[4.09488,4.93667]],[1723788000000,4,[0.75904,0.84712]],[1723788000000,4,[1.66294,3.5779]],[1723831200000,4,[3.97165,4.93667]],[1723831200000,4,[0.75904,1.12832]],[1723831200000,4,[2.67197,2.64663]],[1723874400000,4,[0.75904,0.91364]],[1723874400000,4,[3.76122,2.50525]],[1723917600000,4,[0.66066,1.14057]],[1723917600000,4,[3.76122,0.65003]],[1723960800000,4,[0.55838,1.37851]],[1723960800000,4,[2.64991,0.65003]],[1724004000000,4,[0.55838,1.37851]],[1724004000000,4,[1.30107,0.56573]],[1724047200000,4,[0.79935,1.53854]],[1724090400000,4,[1.04209,1.74552]],[1724133600000,4,[1.04209,1.99925]],[1724176800000,4,[1.00544,1.88286]]],"base:12":[[1722902400000,0,null],[1722945600000,1,null],[1722988800000,3,[1.95415,0.96053]],[1723032000000,5,[1.78316,0.96053]],[1723075200000,6,[1.35309,0.75745]],[1723118400000,6,[0.98813,0.56535]],[1723161600000,6,[0.98813,0.73185]],[1723204800000,6,[0.83813,0.96058]],[1723248000000,6,[0.69104,1.39486]],[1723291200000,6,[0.50044,1.1853]],[1723334400000,6,[0.69802,1.1853]],[1723377600000,6,[1.05451,1.41069]],[1723377600000,0,null],[1723420800000,6,[1.05451,1.60762]],[1723420800000,1,null],[1723464000000,6,[1.06355,1.66956]],[1723464000000,3,[1.25943,1.3242]],[1723464000000,0,null],[1723507200000,6,[1.14229,1.9613]],[1723507200000,5,[1.25943,1.33212]],[1723507200000,1,null],[1723507200000,0,null],[1723550400000,6,[1.14229,2.34888]],[1723550400000,6,[1.07723,1.32816]],[1723550400000,3,[0.32562,0.49309]],[1723550400000,1,null],[1723593600000,6,[1.38713,1.74555]],[1723593600000,6,[1.07723,1.39237]],[1723593600000,5,[0.43718,0.43134]],[1723593600000,3,[1.16632,0.24624]],[1723636800000,6,[1.08469,0.51917]],[1723636800000,6,[1.18662,1.20994]],[1723636800000,6,[0.3814,0.1236]],[1723636800000,5,[0.93972,0.25551]],[1723680000000,6,[1.28425,1.2545]],[1723680000000,6,[0.48666,0.1236]],[1723680000000,6,[0.94609,1.03107]],[1723723200000,6,[1.28425,1.85808]],[1723723200000,6,[0.42295,1.07206]],[1723723200000,6,[1.17063,1.34287]],[1723766400000,6,[2.10508,3.60349]],[1723766400000,6,[0.48259,1.25063]],[1723766400000,6,[1.66294,1.41108]],[1723809600000,6,[4.29225,5.08554]],[1723809600000,6,[0.48259,1.07295]],[1723809600000,6,[1.70646,2.38537]],[1723852800000,6,[0.4922,0.68568]],[1723852800000,6,[2.78688,3.62092]],[1723896000000,6,[0.31116,0.96091]],[1723896000000,6,[3.86475,2.22001]],[1723939200000,6,[0.31116,1.14057]],[1723939200000,6,[3.76122,1.00049]],[1723982400000,6,[0.31116,1.37851]],[1723982400000,6,[1.42346,1.34856]],[1724025600000,6,[0.92202,1.53995]],[1724025600000,6,[0.78492,0.95117]],[1724068800000,6,[1.04209,1.53995]],[1724112000000,6,[1.12934,1.51033]],[1724155200000,6,[1.00667,1.7159]],[1724198400000,6,[1.09269,1.99925]]],"base:18":[[1722924000000,0,null],[1722967200000,1,null],[1723010400000,3,[1.95415,0.96053]],[1723053600000,5,[1.83427,0.91802]],[1723096800000,6,[1.51664,0.76297]],[1723140000000,6,[0.99633,0.7996]],[1723183200000,6,[1.29063,0.96058]],[1723226400000,6,[0.79969,1.21259]],[1723269600000,6,[0.5919,1.15767]],[1723312800000,6,[0.36016,1.48134]],[1723356000000,6,[0.36016,1.35323]],[1723399200000,6,[0.61345,1.48134]],[1723399200000,0,null],[1723442400000,6,[0.93173,1.5691]],[1723442400000,1,null],[1723485600000,6,[1.22404,1.5691]],[1723485600000,3,[1.25943,1.90479]],[1723485600000,0,null],[1723528800000,6,[0.84198,1.74153]],[1723528800000,5,[1.25943,1.90479]],[1723528800000,1,null],[1723528800000,0,null],[1723572000000,6,[0.51348,2.50216]],[1723572000000,6,[0.93996,1.57626]],[1723572000000,3,[0.33744,0.43134]],[1723572000000,1,null],[1723615200000,6,[0.51348,2.50216]],[1723615200000,6,[1.16697,1.31742]],[1723615200000,5,[0.46429,0.1316]],[1723615200000,3,[1.11661,0.20253]],[1723658400000,6,[1.21591,1.19108]],[1723658400000,6,[0.31561,0.05002]],[1723658400000,5,[0.97635,0.24624]],[1723701600000,6,[1.65507,0.86906]],[1723701600000,6,[0.3551,0.09482]],[1723701600000,6,[0.96441,0.74052]],[1723744800000,6,[1.19465,1.49448]],[1723744800000,6,[0.41307,0.8557]],[1723744800000,6,[1.14718,1.43587]],[1723788000000,6,[1.62537,2.1325]],[1723788000000,6,[0.4613,1.49924]],[1723788000000,6,[1.63392,1.21573]],[1723831200000,6,[3.06728,3.80046]],[1723831200000,6,[0.20556,1.49924]],[1723831200000,6,[1.93347,2.03658]],[1723874400000,6,[0.04906,0.76477]],[1723874400000,6,[1.63392,2.76054]],[1723917600000,6,[0.04906,0.76477]],[1723917600000,6,[2.92813,2.76054]],[1723960800000,6,[0.16363,0.57924]],[1723960800000,6,[2.44471,1.53444]],[1724004000000,6,[0.79536,1.17038]],[1724004000000,6,[1.25257,1.4837]],[1724047200000,6,[1.55236,1.18811]],[1724090400000,6,[1.55236,1.18811]],[1724133600000,6,[1.27878,0.97051]],[1724176800000,6,[1.27878,1.53976]],[1724220000000,6,[1.27878,4.44731]]],"base:24":[[1722945600000,0,null],[1722988800000,1,null],[1723032000000,3,[1.95415,0.96053]],[1723075200000,5,[1.95415,0.96053]],[1723118400000,6,[1.67303,0.99064]],[1723161600000,6,[1.41409,0.81587]],[1723204800000,6,[1.41409,0.74947]],[1723248000000,6,[0.91881,1.05674]],[1723291200000,6,[0.91881,1.32511]],[1723334400000,6,[0.76667,1.76403]],[1723377600000,6,[0.59122,2.00652]],[1723420800000,6,[0.59122,1.73756]],[1723420800000,0,null],[1723464000000,6,[0.54425,1.73756]],[1723464000000,1,null],[1723507200000,6,[1.10126,1.57287]],[1723507200000,3,[1.25943,1.90479]],[1723507200000,0,null],[1723550400000,6,[1.33159,1.98339]],[1723550400000,5,[0.99411,1.94546]],[1723550400000,1,null],[1723550400000,0,null],[1723593600000,6,[1.13474,2.35267]],[1723593600000,6,[0.73236,2.02588]],[1723593600000,3,[0.33744,0.43134]],[1723593600000,1,null],[1723636800000,6,[1.05542,2.35267]],[1723636800000,6,[0.50725,1.84657]],[1723636800000,5,[0.33744,0.29281]],[1723636800000,3,[1.11661,0.20253]],[1723680000000,6,[1.01974,1.19108]],[1723680000000,6,[0.31561,0.17543]],[1723680000000,5,[1.11661,0.24624]],[1723723200000,6,[1.55754,1.06579]],[1723723200000,6,[0.44981,0.4219]],[1723723200000,6,[1.21731,1.10375]],[1723766400000,6,[1.34168,1.15669]],[1723766400000,6,[0.50778,0.58705]],[1723766400000,6,[1.42233,1.78667]],[1723809600000,6,[1.62537,2.24825]],[1723809600000,6,[0.70463,1.21178]],[1723809600000,6,[1.4635,2.04949]],[1723852800000,6,[0.43131,1.6767]],[1723852800000,6,[1.87342,2.04949]],[1723896000000,6,[2.54344,2.78907]],[1723896000000,6,[0.27631,1.69772]],[1723896000000,6,[1.8564,1.98791]],[1723939200000,6,[0.36507,1.01726]],[1723939200000,6,[2.84428,1.65694]],[1723982400000,6,[0.45333,0.70784]],[1723982400000,6,[2.3054,1.6242]],[1724025600000,6,[0.5176,0.86091]],[1724025600000,6,[1.79877,1.4837]],[1724068800000,6,[0.91623,1.00852]],[1724112000000,6,[0.94493,1.18811]],[1724155200000,6,[0.94493,1.95044]],[1724198400000,6,[1.24968,2.26733]]],"base:30":[[1722967200000,0,null],[1723010400000,1,null],[1723053600000,3,[1.95415,0.96053]],[1723096800000,5,[2.3257,0.96053]],[1723140000000,6,[1.89421,0.865]],[1723183200000,6,[1.65031,0.51257]],[1723226400000,6,[1.50764,0.51257]],[1723269600000,6,[1.33557,0.80403]],[1723312800000,6,[1.05508,1.22506]],[1723356000000,6,[1.0731,2.36679]],[1723399200000,6,[0.87466,2.68]],[1723442400000,6,[0.46316,2.05173]],[1723442400000,0,null],[1723485600000,6,[0.31539,2.32007]],[1723485600000,1,null],[1723528800000,6,[0.31539,1.74071]],[1723528800000,3,[1.25943,1.90479]],[1723528800000,0,null],[1723572000000,6,[1.90836,1.98339]],[1723572000000,5,[0.99411,1.94546]],[1723572000000,1,null],[1723572000000,0,null],[1723615200000,6,[1.90836,1.98339]],[1723615200000,6,[0.55547,2.65421]],[1723615200000,3,[0.33744,0.43134]],[1723615200000,1,null],[1723658400000,6,[0.47579,2.65421]],[1723658400000,5,[0.29378,0.29281]],[1723658400000,3,[1.11661,0.20253]],[1723701600000,6,[0.60467,1.56253]],[1723701600000,6,[0.31561,0.28161]],[1723701600000,5,[1.48682,0.24624]],[1723744800000,6,[0.8311,1.32583]],[1723744800000,6,[0.49226,0.3376]],[1723744800000,6,[1.24037,1.67306]],[1723788000000,6,[1.31167,1.63604]],[1723788000000,6,[0.49226,0.34001]],[1723788000000,6,[1.48367,1.78909]],[1723831200000,6,[1.38991,2.55219]],[1723831200000,6,[0.61113,0.61021]],[1723831200000,6,[1.87166,2.06106]],[1723874400000,6,[0.44115,2.40979]],[1723874400000,6,[2.27508,1.63924]],[1723917600000,6,[3.17456,3.30342]],[1723917600000,6,[0.57847,2.40979]],[1723917600000,6,[2.3593,1.2867]],[1723960800000,6,[0.27481,1.27631]],[1723960800000,6,[4.11557,1.6225]],[1724004000000,6,[0.27481,0.91962]],[1724004000000,6,[4.11557,1.79744]],[1724047200000,6,[0.19352,0.88218]],[1724090400000,6,[0.28178,1.90803]],[1724133600000,6,[0.69627,2.11829]],[1724176800000,6,[1.0329,1.95044]],[1724220000000,6,[1.99452,1.90469]]],"base:36":[[1722988800000,0,null],[1723032000000,1,null],[1723075200000,3,[1.95415,0.96053]],[1723118400000,5,[2.3257,0.96053]],[1723161600000,6,[2.13992,0.99064]],[1723204800000,6,[1.93914,0.75035]],[1723248000000,6,[1.52291,0.97605]],[1723291200000,6,[1.17167,0.78469]],[1723334400000,6,[0.89119,1.16966]],[1723377600000,6,[1.00237,1.50931]],[1723420800000,6,[0.99611,2.04912]],[1723464000000,6,[1.25141,1.91518]],[1723464000000,0,null],[1723507200000,6,[1.20071,1.69133]],[1723507200000,1,null],[1723550400000,6,[1.98027,1.35144]],[1723550400000,3,[1.25943,1.90479]],[1723550400000,0,null],[1723593600000,6,[2.17065,1.33383]],[1723593600000,5,[0.99411,1.94546]],[1723593600000,1,null],[1723593600000,0,null],[1723636800000,6,[2.39353,1.33383]],[1723636800000,6,[0.79454,2.90439]],[1723636800000,3,[0.33744,0.43134]],[1723636800000,1,null],[1723680000000,6,[0.55547,3.06111]],[1723680000000,5,[0.29378,0.29281]],[1723680000000,3,[1.11661,0.20253]],[1723723200000,6,[0.85695,2.0359]],[1723723200000,6,[0.31561,0.27553]],[1723723200000,5,[1.48682,0.24624]],[1723766400000,6,[0.91147,1.28812]],[1723766400000,6,[0.5047,0.27553]],[1723766400000,6,[1.30172,1.67306]],[1723809600000,6,[1.47028,1.6313]],[1723809600000,6,[0.64322,0.23934]],[1723809600000,6,[1.73425,1.74805]],[1723852800000,6,[0.61113,0.49316]],[1723852800000,6,[1.98275,1.92514]],[1723896000000,6,[2.63872,2.82612]],[1723896000000,6,[0.44115,1.43997]],[1723896000000,6,[2.31053,1.68397]],[1723939200000,6,[0.4453,2.22699]],[1723939200000,6,[2.3593,1.61364]],[1723982400000,6,[0.46729,1.55375]],[1723982400000,6,[3.61504,1.94354]],[1724025600000,6,[0.31034,0.89088]],[1724025600000,6,[5.28336,2.41548]],[1724068800000,6,[0.28825,1.31293]],[1724112000000,6,[0.3018,2.07667]],[1724155200000,6,[1.07835,2.07667]],[1724198400000,6,[1.59871,1.90277]]],"base:42":[[1723010400000,0,null],[1723053600000,1,null],[1723096800000,3,[1.95415,0.96053]],[1723140000000,5,[2.3257,0.96053]],[1723183200000,6,[2.14709,1.05037]],[1723226400000,6,[2.14709,0.973]],[1723269600000,6,[1.30114,1.05602]],[1723312800000,6,[0.9242,0.85208]],[1723356000000,6,[0.9242,0.98421]],[1723399200000,6,[1.03031,1.10675]],[1723442400000,6,[1.39899,1.55868]],[1723485600000,6,[1.76935,1.79755]],[1723485600000,0,null],[1723528800000,6,[1.79237,1.49133]],[1723528800000,1,null],[1723572000000,6,[1.98027,1.11381]],[1723572000000,3,[1.25943,1.90479]],[1723572000000,0,null],[1723615200000,6,[1.96353,1.11381]],[1723615200000,5,[0.99411,1.94546]],[1723615200000,1,null],[1723615200000,0,null],[1723658400000,6,[0.79454,3.20937]],[1723658400000,3,[0.33744,0.43134]],[1723658400000,1,null],[1723701600000,6,[0.47937,3.20937]],[1723701600000,5,[0.29378,0.29281]],[1723701600000,3,[1.11661,0.20253]],[1723744800000,6,[0.77185,2.59818]],[1723744800000,6,[0.31561,0.28673]],[1723744800000,5,[1.48682,0.24624]],[1723788000000,6,[1.21514,0.80218]],[1723788000000,6,[0.53409,0.27553]],[1723788000000,6,[1.46527,1.67306]],[1723831200000,6,[1.42633,0.80218]],[1723831200000,6,[0.74639,0.29182]],[1723831200000,6,[1.46527,1.8625]],[1723874400000,6,[0.74639,0.58829]],[1723874400000,6,[1.61035,1.96702]],[1723917600000,6,[3.34853,2.73239]],[1723917600000,6,[0.89851,0.67688]],[1723917600000,6,[1.8073,1.62099]],[1723960800000,6,[0.55677,1.9061]],[1723960800000,6,[1.8073,1.62099]],[1724004000000,6,[0.65291,1.9061]],[1724004000000,6,[2.29312,1.43184]],[1724047200000,6,[0.51045,1.00936]],[1724090400000,6,[0.35006,1.00936]],[1724133600000,6,[0.43901,2.12884]],[1724176800000,6,[1.15514,2.12884]],[1724220000000,6,[1.52866,2.05525]]],"base:48":[[1723032000000,0,null],[1723075200000,1,null],[1723118400000,3,[1.95415,0.96053]],[1723161600000,5,[2.3257,0.96053]],[1723204800000,6,[2.14709,1.05037]],[1723248000000,6,[2.24471,1.30293]],[1723291200000,6,[1.50909,1.25459]],[1723334400000,6,[0.90098,0.86969]],[1723377600000,6,[0.67899,0.78816]],[1723420800000,6,[0.72895,0.899]],[1723464000000,6,[0.79392,1.61311]],[1723507200000,6,[1.39899,1.61311]],[1723507200000,0,null],[1723550400000,6,[1.49148,1.59754]],[1723550400000,1,null],[1723593600000,6,[1.58145,1.42092]],[1723593600000,3,[1.25943,1.90479]],[1723593600000,0,null],[1723636800000,6,[1.56521,1.52158]],[1723636800000,5,[0.99411,1.94546]],[1723636800000,1,null],[1723636800000,0,null],[1723680000000,6,[0.79454,3.20937]],[1723680000000,3,[0.33744,0.43134]],[1723680000000,1,null],[1723723200000,6,[0.47937,3.37516]],[1723723200000,5,[0.29378,0.29281]],[1723723200000,3,[1.11661,0.20253]],[1723766400000,6,[0.70472,2.88753]],[1723766400000,6,[0.31561,0.28673]],[1723766400000,5,[1.48682,0.24624]],[1723809600000,6,[0.58022,1.68254]],[1723809600000,6,[0.53409,0.27553]],[1723809600000,6,[1.46527,1.67306]],[1723852800000,6,[0.74639,0.29182]],[1723852800000,6,[1.46527,1.8625]],[1723896000000,6,[1.57177,2.12005]],[1723896000000,6,[0.74639,0.48196]],[1723896000000,6,[0.78518,2.16334]],[1723939200000,6,[0.61113,0.88132]],[1723939200000,6,[0.87205,1.81731]],[1723982400000,6,[0.48685,1.56501]],[1723982400000,6,[1.68068,1.33541]],[1724025600000,6,[0.4215,1.6592]],[1724025600000,6,[1.72014,1.2435]],[1724068800000,6,[0.4215,1.35906]],[1724112000000,6,[0.35006,1.08165]],[1724155200000,6,[0.45158,1.6901]],[1724198400000,6,[1.06384,2.24447]]],"base:54":[[1723053600000,0,null],[1723096800000,1,null],[1723140000000,3,[1.95415,0.96053]],[1723183200000,5,[2.3257,0.96053]],[1723226400000,6,[2.14709,1.05037]],[1723269600000,6,[2.24471,1.53352]],[1723312800000,6,[1.89717,1.53352]],[1723356000000,6,[0.66456,0.89265]],[1723399200000,6,[0.49253,0.56795]],[1723442400000,6,[0.32135,0.56795]],[1723485600000,6,[0.50626,1.48117]],[1723528800000,6,[0.57003,1.50213]],[1723528800000,0,null],[1723572000000,6,[1.37509,2.01188]],[1723572000000,1,null],[1723615200000,6,[1.38094,1.42092]],[1723615200000,3,[1.25943,1.90479]],[1723615200000,0,null],[1723658400000,5,[0.99411,1.94546]],[1723658400000,1,null],[1723658400000,0,null],[1723701600000,6,[0.79454,3.20937]],[1723701600000,3,[0.33744,0.43134]],[1723701600000,1,null],[1723744800000,6,[0.47937,3.37516]],[1723744800000,5,[0.29378,0.29281]],[1723744800000,3,[1.11661,0.20253]],[1723788000000,6,[0.44156,3.12936]],[1723788000000,6,[0.31561,0.28673]],[1723788000000,5,[1.48682,0.24624]],[1723831200000,6,[0.31707,2.3821]],[1723831200000,6,[0.53164,0.27553]],[1723831200000,6,[1.46527,1.67306]],[1723874400000,6,[0.69097,0.29182]],[1723874400000,6,[1.46527,1.8625]],[1723917600000,6,[0.7986,1.95786]],[1723917600000,6,[0.68853,0.37392]],[1723917600000,6,[0.4954,2.23552]],[1723960800000,6,[0.40318,0.99165]],[1723960800000,6,[0.4954,2.23552]],[1724004000000,6,[0.40318,1.34186]],[1724004000000,6,[0.92705,1.46246]],[1724047200000,6,[0.23865,1.43433]],[1724090400000,6,[0.29192,1.40492]],[1724133600000,6,[0.29192,0.9755]],[1724176800000,6,[0.32709,0.9755]],[1724220000000,6,[1.06384,2.74707]]],"base:60":[[1723075200000,0,null],[1723118400000,1,null],[1723161600000,3,[1.95415,0.96053]],[1723204800000,5,[2.3257,0.96053]],[1723248000000,6,[2.14709,1.05037]],[1723291200000,6,[2.24471,1.53352]],[1723334400000,6,[1.89717,1.53352]],[1723377600000,6,[1.11831,1.10776]],[1723420800000,6,[0.39309,0.51732]],[1723464000000,6,[0.31563,0.38675]],[1723507200000,6,[0.41437,0.80315]],[1723550400000,6,[0.55482,1.33338]],[1723550400000,0,null],[1723593600000,6,[1.40795,1.54675]],[1723593600000,1,null],[1723636800000,6,[1.67133,1.29855]],[1723636800000,3,[1.25943,1.90479]],[1723636800000,0,null],[1723680000000,5,[0.99411,1.94546]],[1723680000000,1,null],[1723680000000,0,null],[1723723200000,6,[0.79454,3.20937]],[1723723200000,3,[0.33744,0.43134]],[1723723200000,1,null],[1723766400000,6,[0.47937,3.37516]],[1723766400000,5,[0.29378,0.29281]],[1723766400000,3,[1.11661,0.20253]],[1723809600000,6,[0.44156,3.12936]],[1723809600000,6,[0.31561,0.28673]],[1723809600000,5,[1.48682,0.24624]],[1723852800000,6,[0.53164,0.27553]],[1723852800000,6,[1.46527,1.67306]],[1723896000000,6,[0.69255,1.65784]],[1723896000000,6,[0.60552,0.2434]],[1723896000000,6,[1.46527,1.8625]],[1723939200000,6,[0.68853,0.2584]],[1723939200000,6,[0.71719,1.9913]],[1723982400000,6,[0.66727,0.57007]],[1723982400000,6,[0.4954,1.9913]],[1724025600000,6,[0.53716,0.84684]],[1724025600000,6,[1.05738,1.47791]],[1724068800000,6,[0.52679,0.96224]],[1724112000000,6,[0.34927,0.93215]],[1724155200000,6,[0.4865,0.8131]],[1724198400000,6,[0.4865,0.8131]]],"base:66":[[1723096800000,0,null],[1723140000000,1,null],[1723183200000,3,[1.95415,0.96053]],[1723226400000,5,[2.3257,0.96053]],[1723269600000,6,[2.14709,1.05037]],[1723312800000,6,[2.24471,1.53352]],[1723356000000,6,[1.89717,1.57227]],[1723399200000,6,[1.67918,1.47736]],[1723442400000,6,[0.28745,0.60909]],[1723485600000,6,[0.28745,0.34736]],[1723528800000,6,[0.35833,0.34736]],[1723572000000,6,[0.70434,1.37979]],[1723572000000,0,null],[1723615200000,6,[1.35813,1.56706]],[1723615200000,1,null],[1723658400000,3,[1.25943,1.90479]],[1723658400000,0,null],[1723701600000,5,[0.99411,1.94546]],[1723701600000,1,null],[1723701600000,0,null],[1723744800000,6,[0.79454,3.20937]],[1723744800000,3,[0.33744,0.43134]],[1723744800000,1,null],[1723788000000,6,[0.47937,3.37516]],[1723788000000,5,[0.29378,0.29281]],[1723788000000,3,[1.11661,0.20253]],[1723831200000,6,[0.54743,3.12936]],[1723831200000,6,[0.31561,0.28673]],[1723831200000,5,[1.48682,0.24624]],[1723874400000,6,[0.53164,0.27553]],[1723874400000,6,[1.46527,1.67306]],[1723917600000,6,[0.59027,1.48257]],[1723917600000,6,[0.56984,0.16718]],[1723917600000,6,[1.46527,1.8625]],[1723960800000,6,[0.62578,0.16718]],[1723960800000,6,[0.71719,2.07825]],[1724004000000,6,[0.65416,0.54712]],[1724004000000,6,[0.4771,2.07825]],[1724047200000,6,[0.65416,0.8301]],[1724090400000,6,[0.58253,1.07147]],[1724133600000,6,[0.32093,0.8301]],[1724176800000,6,[0.4538,0.90238]],[1724220000000,6,[0.4865,0.90238]]],"base:72":[[1723118400000,0,null],[1723161600000,1,null],[1723204800000,3,[1.95415,0.96053]],[1723248000000,5,[2.3257,0.96053]],[1723291200000,6,[2.14709,1.05037]],[1723334400000,6,[2.24471,1.53352]],[1723377600000,6,[1.89717,1.57227]],[1723420800000,6,[1.79218,1.57227]],[1723464000000,6,[0.94393,1.08382]],[1723507200000,6,[0.27742,0.48533]],[1723550400000,6,[0.36954,0.31311]],[1723593600000,6,[0.71602,0.92399]],[1723593600000,0,null],[1723636800000,6,[1.12198,1.61688]],[1723636800000,1,null],[1723680000000,3,[1.25943,1.90479]],[1723680000000,0,null],[1723723200000,5,[0.99411,1.94546]],[1723723200000,1,null],[1723723200000,0,null],[1723766400000,6,[0.79454,3.20937]],[1723766400000,3,[0.33744,0.43134]],[1723766400000,1,null],[1723809600000,6,[0.47937,3.37516]],[1723809600000,5,[0.29378,0.29281]],[1723809600000,3,[1.11661,0.20253]],[1723852800000,6,[0.31561,0.28673]],[1723852800000,5,[1.48682,0.24624]],[1723896000000,6,[0.46584,2.811]],[1723896000000,6,[0.53164,0.27553]],[1723896000000,6,[1.46527,1.67306]],[1723939200000,6,[0.56984,0.16718]],[1723939200000,6,[1.46527,1.8625]],[1723982400000,6,[0.62578,0.11334]],[1723982400000,6,[0.71719,2.07825]],[1724025600000,6,[0.65416,0.5262]],[1724025600000,6,[0.59643,2.16422]],[1724068800000,6,[0.65416,1.00167]],[1724112000000,6,[0.51097,1.2283]],[1724155200000,6,[0.22963,1.24286]],[1724198400000,6,[0.3157,0.90238]]],"corrected:6":[[1722880800000,0,null],[1722924000000,1,null],[1722967200000,2,null],[1723010400000,3,[0.67634,1.85508]],[1723053600000,4,[0.37244,1.33842]],[1723096800000,4,[0.26273,1.33842]],[1723140000000,4,[0.5282,1.55002]],[1723183200000,4,[0.5282,0.68042]],[1723226400000,4,[0.65776,1.22582]],[1723269600000,4,[0.83198,1.17351]],[1723312800000,4,[0.83198,1.17351]],[1723356000000,4,[0.75261,1.60615]],[1723356000000,0,null],[1723399200000,4,[1.07982,1.73589]],[1723399200000,1,null],[1723442400000,4,[1.07982,1.73589]],[1723442400000,2,null],[1723442400000,0,null],[1723485600000,4,[1.80537,1.69452]],[1723485600000,3,[0.97058,0.93517]],[1723485600000,1,null],[1723485600000,0,null],[1723528800000,4,[2.24785,1.53153]],[1723528800000,4,[1.58498,0.71369]],[1723528800000,2,null],[1723528800000,1,null],[1723572000000,4,[2.24785,1.0519]],[1723572000000,4,[0.72602,1.17425]],[1723572000000,3,[0.47279,0.37953]],[1723572000000,2,null],[1723615200000,4,[1.92878,0.98338]],[1723615200000,4,[1.00814,1.17425]],[1723615200000,4,[0.44834,0.37753]],[1723615200000,3,[0.88204,0.82555]],[1723658400000,4,[1.97909,1.44984]],[1723658400000,4,[0.55597,0.37753]],[1723658400000,4,[1.33707,1.58284]],[1723701600000,4,[2.16642,2.55666]],[1723701600000,4,[0.58251,1.08872]],[1723701600000,4,[0.92238,1.63683]],[1723744800000,4,[3.67621,5.01074]],[1723744800000,4,[0.84302,1.09059]],[1723744800000,4,[1.52992,1.93819]],[1723788000000,4,[5.17811,5.88506]],[1723788000000,4,[1.04522,1.19413]],[1723788000000,4,[2.38767,4.04037]],[1723831200000,4,[5.17811,5.88506]],[1723831200000,4,[1.13532,0.97629]],[1723831200000,4,[3.50667,3.03571]],[1723874400000,4,[1.13532,0.88194]],[1723874400000,4,[4.01053,2.82292]],[1723917600000,4,[0.82665,1.27187]],[1723917600000,4,[4.01053,0.37721]],[1723960800000,4,[0.4648,1.51755]],[1723960800000,4,[2.56664,0.37721]],[1724004000000,4,[0.4648,1.78252]],[1724004000000,4,[1.39317,0.2783]],[1724047200000,4,[0.46067,2.38569]],[1724090400000,4,[0.96586,2.38569]],[1724133600000,4,[1.219,2.04667]],[1724176800000,4,[0.61781,1.05918]]],"corrected:12":[[1722902400000,0,null],[1722945600000,1,null],[1722988800000,3,[2.22428,1.26324]],[1723032000000,5,[0.89389,1.26324]],[1723075200000,6,[0.78511,1.0425]],[1723118400000,6,[0.56662,0.68042]],[1723161600000,6,[0.5282,1.2498]],[1723204800000,6,[0.5282,1.61298]],[1723248000000,6,[0.68501,1.6879]],[1723291200000,6,[0.68501,0.72022]],[1723334400000,6,[0.69555,0.67687]],[1723377600000,6,[0.88596,1.15286]],[1723377600000,0,null],[1723420800000,6,[0.88596,1.67816]],[1723420800000,1,null],[1723464000000,6,[1.19286,1.50523]],[1723464000000,3,[1.71564,0.43857]],[1723464000000,0,null],[1723507200000,6,[1.41875,1.88495]],[1723507200000,5,[0.97058,0.93517]],[1723507200000,1,null],[1723507200000,0,null],[1723550400000,6,[1.85366,1.71201]],[1723550400000,6,[0.93796,0.79094]],[1723550400000,3,[0.28113,0.71053]],[1723550400000,1,null],[1723593600000,6,[1.27939,1.86751]],[1723593600000,6,[0.93796,1.35741]],[1723593600000,5,[0.47279,0.71053]],[1723593600000,3,[0.84337,0.66904]],[1723636800000,6,[1.17843,0.98338]],[1723636800000,6,[0.85474,0.97227]],[1723636800000,6,[0.44834,0.40372]],[1723636800000,5,[0.84337,0.82555]],[1723680000000,6,[0.85989,0.94355]],[1723680000000,6,[0.44834,0.64945]],[1723680000000,6,[0.80225,1.34659]],[1723723200000,6,[0.92927,2.03226]],[1723723200000,6,[0.36583,1.45328]],[1723723200000,6,[0.92238,1.34659]],[1723766400000,6,[2.8319,4.73334]],[1723766400000,6,[0.60708,1.57792]],[1723766400000,6,[1.4084,1.34887]],[1723809600000,6,[5.17811,6.07427]],[1723809600000,6,[0.60708,0.84551]],[1723809600000,6,[1.4084,2.6158]],[1723852800000,6,[0.80928,0.73768]],[1723852800000,6,[3.50667,4.42677]],[1723896000000,6,[0.50483,1.03326]],[1723896000000,6,[4.51945,2.11181]],[1723939200000,6,[0.49085,1.27187]],[1723939200000,6,[4.01053,0.37721]],[1723982400000,6,[0.4648,1.78252]],[1723982400000,6,[1.31091,0.84394]],[1724025600000,6,[1.06186,1.78252]],[1724025600000,6,[0.99763,1.08381]],[1724068800000,6,[1.05289,2.22943]],[1724112000000,6,[1.24857,1.3646]],[1724155200000,6,[0.90052,0.96704]],[1724198400000,6,[1.26795,0.86016]]],"corrected:18":[[1722924000000,0,null],[1722967200000,1,null],[1723010400000,3,[2.22428,1.26324]],[1723053600000,5,[1.79258,0.90059]],[1723096800000,6,[1.20292,1.08191]],[1723140000000,6,[0.81722,0.67589]],[1723183200000,6,[1.31053,1.38931]],[1723226400000,6,[0.87296,1.59727]],[1723269600000,6,[0.64539,1.44918]],[1723312800000,6,[0.40641,1.09266]],[1723356000000,6,[0.40641,0.91435]],[1723399200000,6,[0.68289,1.21363]],[1723399200000,0,null],[1723442400000,6,[0.999,1.33323]],[1723442400000,1,null],[1723485600000,6,[1.14684,1.3469]],[1723485600000,3,[1.71564,0.93517]],[1723485600000,0,null],[1723528800000,6,[1.31536,1.50764]],[1723528800000,5,[1.15148,1.08966]],[1723528800000,1,null],[1723528800000,0,null],[1723572000000,6,[0.93798,2.0655]],[1723572000000,6,[0.77007,1.45143]],[1723572000000,3,[0.28113,0.71053]],[1723572000000,1,null],[1723615200000,6,[0.37214,2.21187]],[1723615200000,6,[0.77007,1.18367]],[1723615200000,5,[0.55106,0.71053]],[1723615200000,3,[0.99601,0.53299]],[1723658400000,6,[0.8606,1.24424]],[1723658400000,6,[0.42941,0.30323]],[1723658400000,5,[0.95069,0.66904]],[1723701600000,6,[1.18495,0.55921]],[1723701600000,6,[0.42941,0.54178]],[1723701600000,6,[0.89703,0.90703]],[1723744800000,6,[0.74346,1.33157]],[1723744800000,6,[0.25923,0.88015]],[1723744800000,6,[1.1626,1.34659]],[1723788000000,6,[1.06266,2.6783]],[1723788000000,6,[0.36632,1.35182]],[1723788000000,6,[1.25175,1.08971]],[1723831200000,6,[2.87664,5.01871]],[1723831200000,6,[0.31914,1.22718]],[1723831200000,6,[1.26511,1.74209]],[1723874400000,6,[0.31914,0.92668]],[1723874400000,6,[1.26511,3.40213]],[1723917600000,6,[0.37228,0.92668]],[1723917600000,6,[3.56812,3.40213]],[1723960800000,6,[0.45287,0.92668]],[1723960800000,6,[3.56812,1.01026]],[1724004000000,6,[0.66494,1.50089]],[1724004000000,6,[1.40639,0.78682]],[1724047200000,6,[1.8361,1.43583]],[1724090400000,6,[1.8361,1.43583]],[1724133600000,6,[1.25479,1.03447]],[1724176800000,6,[1.25479,0.88748]],[1724220000000,6,[1.59265,1.66208]]],"corrected:24":[[1722945600000,0,null],[1722988800000,1,null],[1723032000000,3,[2.22428,1.26324]],[1723075200000,5,[2.22428,1.19451]],[1723118400000,6,[1.63674,1.22887]],[1723161600000,6,[1.24937,0.73802]],[1723204800000,6,[1.28911,0.6231]],[1723248000000,6,[1.28911,1.01048]],[1723291200000,6,[1.47313,1.35618]],[1723334400000,6,[1.02167,1.50428]],[1723377600000,6,[0.7378,1.67625]],[1723420800000,6,[0.68432,1.49887]],[1723420800000,0,null],[1723464000000,6,[0.73905,1.49887]],[1723464000000,1,null],[1723507200000,6,[1.14684,1.49887]],[1723507200000,3,[1.71564,0.93517]],[1723507200000,0,null],[1723550400000,6,[1.62944,1.83931]],[1723550400000,5,[1.15148,1.86637]],[1723550400000,1,null],[1723550400000,0,null],[1723593600000,6,[1.62944,1.99073]],[1723593600000,6,[0.76628,1.90451]],[1723593600000,3,[0.28113,0.71053]],[1723593600000,1,null],[1723636800000,6,[1.5446,2.0655]],[1723636800000,6,[0.57094,1.69638]],[1723636800000,5,[0.28113,0.17855]],[1723636800000,3,[0.99601,0.53299]],[1723680000000,6,[0.88168,1.24424]],[1723680000000,6,[0.37143,0.16283]],[1723680000000,5,[0.99601,0.66904]],[1723723200000,6,[1.18495,0.95332]],[1723723200000,6,[0.50639,0.24929]],[1723723200000,6,[1.18526,0.90703]],[1723766400000,6,[0.93116,1.00087]],[1723766400000,6,[0.52421,0.48784]],[1723766400000,6,[1.61519,1.42917]],[1723809600000,6,[1.05869,1.01448]],[1723809600000,6,[0.65544,1.03577]],[1723809600000,6,[1.61519,1.69587]],[1723852800000,6,[0.50794,1.40216]],[1723852800000,6,[1.58338,1.74426]],[1723896000000,6,[3.41026,4.67827]],[1723896000000,6,[0.45833,1.26693]],[1723896000000,6,[1.63621,1.78902]],[1723939200000,6,[0.53892,1.07426]],[1723939200000,6,[3.39745,2.29278]],[1723982400000,6,[0.72998,1.01479]],[1723982400000,6,[3.39745,1.17636]],[1724025600000,6,[0.74301,0.89283]],[1724025600000,6,[1.58935,0.78682]],[1724068800000,6,[0.83509,1.16085]],[1724112000000,6,[1.05426,1.46267]],[1724155200000,6,[0.95187,1.53107]],[1724198400000,6,[1.38155,1.2053]]],"corrected:30":[[1722967200000,0,null],[1723010400000,1,null],[1723053600000,3,[2.22428,1.26324]],[1723096800000,5,[2.37245,1.19451]],[1723140000000,6,[2.00843,1.043]],[1723183200000,6,[1.47691,0.731]],[1723226400000,6,[1.43127,0.6231]],[1723269600000,6,[1.44731,0.85853]],[1723312800000,6,[1.68677,1.24882]],[1723356000000,6,[1.63755,1.90965]],[1723399200000,6,[1.16883,2.18703]],[1723442400000,6,[0.5723,1.80402]],[1723442400000,0,null],[1723485600000,6,[0.36607,2.03699]],[1723485600000,1,null],[1723528800000,6,[0.36607,1.83176]],[1723528800000,3,[1.71564,0.93517]],[1723528800000,0,null],[1723572000000,6,[1.92265,1.87347]],[1723572000000,5,[1.15148,1.86637]],[1723572000000,1,null],[1723572000000,0,null],[1723615200000,6,[1.92265,1.87347]],[1723615200000,6,[0.96981,2.32548]],[1723615200000,3,[0.28113,0.71053]],[1723615200000,1,null],[1723658400000,6,[0.57094,2.32548]],[1723658400000,5,[0.17201,0.54445]],[1723658400000,3,[0.99601,0.53299]],[1723701600000,6,[0.57094,1.45247]],[1723701600000,6,[0.37143,0.23358]],[1723701600000,5,[1.43221,0.66904]],[1723744800000,6,[0.60523,1.25637]],[1723744800000,6,[0.39064,0.28791]],[1723744800000,6,[1.21411,1.41956]],[1723788000000,6,[1.22932,1.00087]],[1723788000000,6,[0.47054,0.22215]],[1723788000000,6,[1.63929,1.51065]],[1723831200000,6,[1.22932,1.53029]],[1723831200000,6,[0.50592,0.48882]],[1723831200000,6,[1.84247,1.69587]],[1723874400000,6,[0.50592,1.99]],[1723874400000,6,[1.89583,1.07522]],[1723917600000,6,[3.53107,3.69323]],[1723917600000,6,[0.58033,1.99]],[1723917600000,6,[1.95202,1.03722]],[1723960800000,6,[0.58033,1.12603]],[1723960800000,6,[4.18176,1.02554]],[1724004000000,6,[0.64134,1.06655]],[1724004000000,6,[4.18176,1.17636]],[1724047200000,6,[0.72998,1.06655]],[1724090400000,6,[0.78199,1.69003]],[1724133600000,6,[1.00865,1.85263]],[1724176800000,6,[0.98311,1.78049]],[1724220000000,6,[1.78144,1.20361]]],"corrected:36":[[1722988800000,0,null],[1723032000000,1,null],[1723075200000,3,[2.22428,1.26324]],[1723118400000,5,[2.37245,1.19451]],[1723161600000,6,[2.26947,1.22887]],[1723204800000,6,[1.89379,0.88903]],[1723248000000,6,[1.39095,0.85853]],[1723291200000,6,[1.40698,0.85853]],[1723334400000,6,[1.49631,1.11426]],[1723377600000,6,[1.67809,1.57161]],[1723420800000,6,[1.38973,1.78142]],[1723464000000,6,[1.36405,1.44808]],[1723464000000,0,null],[1723507200000,6,[1.10248,1.30252]],[1723507200000,1,null],[1723550400000,6,[1.91512,1.21283]],[1723550400000,3,[1.71564,0.93517]],[1723550400000,0,null],[1723593600000,6,[2.05611,0.98141]],[1723593600000,5,[1.15148,1.86637]],[1723593600000,1,null],[1723593600000,0,null],[1723636800000,6,[2.32338,0.98141]],[1723636800000,6,[0.96981,2.59824]],[1723636800000,3,[0.28113,0.71053]],[1723636800000,1,null],[1723680000000,6,[0.62964,2.59824]],[1723680000000,5,[0.17201,0.54445]],[1723680000000,3,[0.99601,0.53299]],[1723723200000,6,[0.69612,1.86391]],[1723723200000,6,[0.26125,0.34578]],[1723723200000,5,[1.43221,0.66904]],[1723766400000,6,[1.06658,1.08731]],[1723766400000,6,[0.28046,0.24605]],[1723766400000,6,[1.21411,1.41956]],[1723809600000,6,[1.41367,1.22763]],[1723809600000,6,[0.58288,0.24605]],[1723809600000,6,[1.68025,1.50112]],[1723852800000,6,[0.50592,0.28968]],[1723852800000,6,[1.95592,1.51402]],[1723896000000,6,[2.29143,2.07855]],[1723896000000,6,[0.50592,1.09578]],[1723896000000,6,[1.95202,1.10867]],[1723939200000,6,[0.548,1.68847]],[1723939200000,6,[1.95202,1.10867]],[1723982400000,6,[0.58761,1.35333]],[1723982400000,6,[3.35249,1.05431]],[1724025600000,6,[0.47436,1.0667]],[1724025600000,6,[5.03483,1.55947]],[1724068800000,6,[0.26141,1.30272]],[1724112000000,6,[0.61452,1.69919]],[1724155200000,6,[1.16373,1.54671]],[1724198400000,6,[1.20003,1.47288]]],"corrected:42":[[1723010400000,0,null],[1723053600000,1,null],[1723096800000,3,[2.22428,1.26324]],[1723140000000,5,[2.37245,1.19451]],[1723183200000,6,[2.26947,1.26923]],[1723226400000,6,[2.21256,1.05283]],[1723269600000,6,[1.18899,1.00209]],[1723312800000,6,[1.18899,0.82787]],[1723356000000,6,[1.5132,0.96936]],[1723399200000,6,[1.7943,1.53791]],[1723442400000,6,[1.65434,1.53791]],[1723485600000,6,[1.91216,1.3902]],[1723485600000,0,null],[1723528800000,6,[1.69991,1.0895]],[1723528800000,1,null],[1723572000000,6,[1.91512,0.61463]],[1723572000000,3,[1.71564,0.93517]],[1723572000000,0,null],[1723615200000,6,[1.94351,0.61463]],[1723615200000,5,[1.15148,1.86637]],[1723615200000,1,null],[1723615200000,0,null],[1723658400000,6,[0.96981,3.00037]],[1723658400000,3,[0.28113,0.71053]],[1723658400000,1,null],[1723701600000,6,[0.82424,3.00037]],[1723701600000,5,[0.17201,0.54445]],[1723701600000,3,[0.99601,0.53299]],[1723744800000,6,[0.66043,2.25306]],[1723744800000,6,[0.26125,0.54239]],[1723744800000,5,[1.43221,0.66904]],[1723788000000,6,[1.06658,0.80651]],[1723788000000,6,[0.33479,0.4256]],[1723788000000,6,[1.3854,1.41956]],[1723831200000,6,[1.38513,0.80651]],[1723831200000,6,[0.57747,0.49686]],[1723831200000,6,[1.3854,1.69458]],[1723874400000,6,[0.57747,0.35549]],[1723874400000,6,[1.63343,1.7074]],[1723917600000,6,[2.96165,1.97426]],[1723917600000,6,[0.57747,0.54651]],[1723917600000,6,[1.73476,1.27627]],[1723960800000,6,[0.54091,1.46414]],[1723960800000,6,[1.73476,1.27627]],[1724004000000,6,[0.64062,1.46414]],[1724004000000,6,[1.73476,1.05431]],[1724047200000,6,[0.36366,1.1775]],[1724090400000,6,[0.16575,1.24984]],[1724133600000,6,[0.51963,1.58881]],[1724176800000,6,[1.6144,1.58881]],[1724220000000,6,[1.90824,1.58881]]],"corrected:48":[[1723032000000,0,null],[1723075200000,1,null],[1723118400000,3,[2.22428,1.26324]],[1723161600000,5,[2.37245,1.19451]],[1723204800000,6,[2.26947,1.26923]],[1723248000000,6,[2.21256,1.33456]],[1723291200000,6,[1.31236,1.5038]],[1723334400000,6,[0.65934,0.87843]],[1723377600000,6,[0.41845,1.16405]],[1723420800000,6,[1.06301,1.5645]],[1723464000000,6,[1.06664,1.99473]],[1723507200000,6,[1.56597,1.87087]],[1723507200000,0,null],[1723550400000,6,[1.66137,1.15841]],[1723550400000,1,null],[1723593600000,6,[1.70354,0.68436]],[1723593600000,3,[1.71564,0.93517]],[1723593600000,0,null],[1723636800000,6,[1.83775,0.84141]],[1723636800000,5,[1.15148,1.86637]],[1723636800000,1,null],[1723636800000,0,null],[1723680000000,6,[0.96981,3.00037]],[1723680000000,3,[0.28113,0.71053]],[1723680000000,1,null],[1723723200000,6,[0.69332,3.0975]],[1723723200000,5,[0.17201,0.54445]],[1723723200000,3,[0.99601,0.53299]],[1723766400000,6,[0.53188,2.6737]],[1723766400000,6,[0.26125,0.54239]],[1723766400000,5,[1.43221,0.66904]],[1723809600000,6,[0.69332,1.50855]],[1723809600000,6,[0.33479,0.50505]],[1723809600000,6,[1.3854,1.41956]],[1723852800000,6,[0.52908,0.50505]],[1723852800000,6,[1.3854,1.69458]],[1723896000000,6,[1.96266,1.5323]],[1723896000000,6,[0.52908,0.42859]],[1723896000000,6,[1.61459,1.69458]],[1723939200000,6,[0.38931,0.7502]],[1723939200000,6,[1.71473,0.65329]],[1723982400000,6,[0.3901,1.34174]],[1723982400000,6,[1.71473,0.43527]],[1724025600000,6,[0.34666,1.32722]],[1724025600000,6,[1.71473,0.74803]],[1724068800000,6,[0.18276,1.32722]],[1724112000000,6,[0.18276,1.182]],[1724155200000,6,[1.03299,1.48411]],[1724198400000,6,[1.91058,1.26655]]],"corrected:54":[[1723053600000,0,null],[1723096800000,1,null],[1723140000000,3,[2.22428,1.26324]],[1723183200000,5,[2.37245,1.19451]],[1723226400000,6,[2.26947,1.26923]],[1723269600000,6,[2.21256,1.60219]],[1723312800000,6,[1.39679,1.63138]],[1723356000000,6,[0.36867,1.22494]],[1723399200000,6,[0.3276,1.22494]],[1723442400000,6,[0.3276,1.68548]],[1723485600000,6,[0.49639,2.21762]],[1723528800000,6,[0.69456,2.21762]],[1723528800000,0,null],[1723572000000,6,[1.77803,0.88739]],[1723572000000,1,null],[1723615200000,6,[1.77803,0.88739]],[1723615200000,3,[1.71564,0.93517]],[1723615200000,0,null],[1723658400000,5,[1.15148,1.86637]],[1723658400000,1,null],[1723658400000,0,null],[1723701600000,6,[0.96981,3.00037]],[1723701600000,3,[0.28113,0.71053]],[1723701600000,1,null],[1723744800000,6,[0.49872,3.0975]],[1723744800000,5,[0.17201,0.54445]],[1723744800000,3,[0.99601,0.53299]],[1723788000000,6,[0.49872,3.06291]],[1723788000000,6,[0.26125,0.54239]],[1723788000000,5,[1.43221,0.66904]],[1723831200000,6,[0.42764,1.85268]],[1723831200000,6,[0.33479,0.54239]],[1723831200000,6,[1.3854,1.41956]],[1723874400000,6,[0.55207,0.50505]],[1723874400000,6,[1.3854,1.69458]],[1723917600000,6,[1.62412,1.30952]],[1723917600000,6,[0.55207,0.53043]],[1723917600000,6,[1.53417,1.69458]],[1723960800000,6,[0.33053,0.74349]],[1723960800000,6,[1.65313,0.71359]],[1724004000000,6,[0.33053,1.16072]],[1724004000000,6,[1.72357,0.33663]],[1724047200000,6,[0.33053,1.11284]],[1724090400000,6,[0.1811,1.04871]],[1724133600000,6,[0.1811,0.58171]],[1724176800000,6,[1.48701,0.71499]],[1724220000000,6,[1.86136,0.75387]]],"corrected:60":[[1723075200000,0,null],[1723118400000,1,null],[1723161600000,3,[2.22428,1.26324]],[1723204800000,5,[2.37245,1.19451]],[1723248000000,6,[2.26947,1.26923]],[1723291200000,6,[2.21256,1.60219]],[1723334400000,6,[1.58631,1.67255]],[1723377600000,6,[0.86278,1.26612]],[1723420800000,6,[0.44661,0.81241]],[1723464000000,6,[0.44661,0.81009]],[1723507200000,6,[0.57285,1.75369]],[1723550400000,6,[1.01684,1.77534]],[1723550400000,0,null],[1723593600000,6,[1.87986,1.40072]],[1723593600000,1,null],[1723636800000,6,[1.94456,1.13505]],[1723636800000,3,[1.71564,0.93517]],[1723636800000,0,null],[1723680000000,5,[1.15148,1.86637]],[1723680000000,1,null],[1723680000000,0,null],[1723723200000,6,[0.96981,3.00037]],[1723723200000,3,[0.28113,0.71053]],[1723723200000,1,null],[1723766400000,6,[0.49872,3.0975]],[1723766400000,5,[0.17201,0.54445]],[1723766400000,3,[0.99601,0.53299]],[1723809600000,6,[0.30566,3.06291]],[1723809600000,6,[0.26125,0.54239]],[1723809600000,5,[1.43221,0.66904]],[1723852800000,6,[0.33479,0.54239]],[1723852800000,6,[1.3854,1.41956]],[1723896000000,6,[0.63769,1.47954]],[1723896000000,6,[0.47136,0.52749]],[1723896000000,6,[1.3854,1.69458]],[1723939200000,6,[0.55207,0.49221]],[1723939200000,6,[1.09337,1.90571]],[1723982400000,6,[0.57991,0.57044]],[1723982400000,6,[0.8125,1.67396]],[1724025600000,6,[0.53211,0.77902]],[1724025600000,6,[1.72357,0.92688]],[1724068800000,6,[0.53211,0.79304]],[1724112000000,6,[0.44688,0.71848]],[1724155200000,6,[0.48607,0.55013]],[1724198400000,6,[1.02054,0.55013]]],"corrected:66":[[1723096800000,0,null],[1723140000000,1,null],[1723183200000,3,[2.22428,1.26324]],[1723226400000,5,[2.37245,1.19451]],[1723269600000,6,[2.26947,1.26923]],[1723312800000,6,[2.21256,1.60219]],[1723356000000,6,[1.58631,1.88916]],[1723399200000,6,[1.0023,1.83195]],[1723442400000,6,[0.42229,0.68018]],[1723485600000,6,[0.6234,0.68018]],[1723528800000,6,[0.6234,1.24148]],[1723572000000,6,[1.25847,1.75071]],[1723572000000,0,null],[1723615200000,6,[1.76049,1.75071]],[1723615200000,1,null],[1723658400000,3,[1.71564,0.93517]],[1723658400000,0,null],[1723701600000,5,[1.15148,1.86637]],[1723701600000,1,null],[1723701600000,0,null],[1723744800000,6,[0.96981,3.00037]],[1723744800000,3,[0.28113,0.71053]],[1723744800000,1,null],[1723788000000,6,[0.49872,3.0975]],[1723788000000,5,[0.17201,0.54445]],[1723788000000,3,[0.99601,0.53299]],[1723831200000,6,[0.30566,3.06291]],[1723831200000,6,[0.26125,0.54239]],[1723831200000,5,[1.43221,0.66904]],[1723874400000,6,[0.33479,0.54239]],[1723874400000,6,[1.3854,1.41956]],[1723917600000,6,[0.63769,1.39675]],[1723917600000,6,[0.3938,0.52749]],[1723917600000,6,[1.3854,1.69458]],[1723960800000,6,[0.55207,0.49221]],[1723960800000,6,[0.8125,1.95574]],[1724004000000,6,[0.58008,0.63516]],[1724004000000,6,[0.6469,1.95574]],[1724047200000,6,[0.61055,0.73006]],[1724090400000,6,[0.63045,1.05346]],[1724133600000,6,[0.52265,0.61495]],[1724176800000,6,[0.53715,0.84964]],[1724220000000,6,[0.53715,0.84964]]],"corrected:72":[[1723118400000,0,null],[1723161600000,1,null],[1723204800000,3,[2.22428,1.26324]],[1723248000000,5,[2.37245,1.19451]],[1723291200000,6,[2.26947,1.26923]],[1723334400000,6,[2.21256,1.60219]],[1723377600000,6,[1.58631,1.88916]],[1723420800000,6,[1.16942,1.91329]],[1723464000000,6,[0.49775,1.23871]],[1723507200000,6,[0.68471,0.75727]],[1723550400000,6,[0.69719,0.75727]],[1723593600000,6,[1.57492,0.96029]],[1723593600000,0,null],[1723636800000,6,[1.98074,1.54537]],[1723636800000,1,null],[1723680000000,3,[1.71564,0.93517]],[1723680000000,0,null],[1723723200000,5,[1.15148,1.86637]],[1723723200000,1,null],[1723723200000,0,null],[1723766400000,6,[0.96981,3.00037]],[1723766400000,3,[0.28113,0.71053]],[1723766400000,1,null],[1723809600000,6,[0.49872,3.0975]],[1723809600000,5,[0.17201,0.54445]],[1723809600000,3,[0.99601,0.53299]],[1723852800000,6,[0.26125,0.54239]],[1723852800000,5,[1.43221,0.66904]],[1723896000000,6,[0.43925,2.46512]],[1723896000000,6,[0.33479,0.54239]],[1723896000000,6,[1.3854,1.41956]],[1723939200000,6,[0.3938,0.52749]],[1723939200000,6,[1.3854,1.69458]],[1723982400000,6,[0.53863,0.49221]],[1723982400000,6,[0.8125,1.95574]],[1724025600000,6,[0.52036,0.63516]],[1724025600000,6,[0.77052,1.95574]],[1724068800000,6,[0.55083,0.90258]],[1724112000000,6,[0.54343,1.15142]],[1724155200000,6,[0.54343,1.02349]],[1724198400000,6,[0.55793,0.76731]]]},"earlyErrors":{"base":[[1792044000000,6,-12.910328,5.168113],[1792065600000,12,-11.976241,-18.006988],[1792087200000,18,-42.987321,19.532354],[1792173600000,42,104.561884,-169.718822],[1792195200000,48,221.049484,-143.583817],[1792216800000,54,275.671721,-163.943997],[1792238400000,60,236.484374,-289.998605],[1792260000000,66,321.882647,-244.498469],[1792281600000,72,309.699653,-337.151735],[1792065600000,6,-12.461296,-12.403162],[1792087200000,12,-17.362895,13.056944],[1792173600000,36,144.253479,-122.810589],[1792195200000,42,172.632505,-141.311786],[1792216800000,48,185.317635,-195.955688],[1792238400000,54,221.255445,-241.539284],[1792260000000,60,265.123733,-201.885455],[1792281600000,66,277.685934,-306.619708],[1792303200000,72,248.507485,-367.812363],[1792087200000,6,-19.847526,45.970621],[1792173600000,30,175.500704,-108.411531],[1792195200000,36,230.6287,-100.13442],[1792216800000,42,221.695941,-135.425998],[1792238400000,48,232.823788,-180.948561],[1792260000000,54,272.868974,-205.762449],[1792281600000,60,320.398967,-248.815801],[1792303200000,66,329.859245,-321.767768],[1792324800000,72,306.222314,-315.753105],[1792173600000,24,123.091964,-214.452127],[1792195200000,30,167.285048,-228.448165],[1792216800000,36,170.601709,-276.484923],[1792238400000,42,162.307382,-312.81356],[1792260000000,48,202.856782,-313.072168],[1792281600000,54,214.274742,-386.124052],[1792303200000,60,211.375725,-449.856976],[1792324800000,66,238.034712,-451.648012],[1792346400000,72,250.899473,-462.914641],[1792238400000,6,-4.529262,-20.0082],[1792260000000,12,20.744512,-16.388029],[1792281600000,18,64.745824,-66.510396],[1792303200000,24,13.292501,-92.298148],[1792324800000,30,5.756608,-108.025466],[1792346400000,36,-26.808317,-106.149979],[1792368000000,42,-29.798807,-158.765455],[1792389600000,48,-79.193039,-149.320426],[1792411200000,54,-27.070066,-153.245261],[1792432800000,60,14.001509,-123.192297],[1792454400000,66,57.950557,-120.021254],[1792476000000,72,60.637314,-101.977216],[1792260000000,6,50.67733,18.797477],[1792281600000,12,111.294274,-26.026825],[1792303200000,18,66.829384,-47.813493],[1792324800000,24,43.081282,-37.663864],[1792346400000,30,49.013526,-64.45093],[1792368000000,36,-2.267463,-71.740411],[1792389600000,42,-5.268139,-119.633372],[1792411200000,48,-36.883607,-76.445381],[1792432800000,54,24.733071,-107.525249],[1792454400000,60,96.271046,-74.960503],[1792476000000,66,153.722703,-51.39467],[1792497600000,72,149.62301,-32.187991],[1792281600000,6,7.466352,-63.101292],[1792303200000,12,3.643807,-104.368805],[1792324800000,18,-51.907694,-81.635068],[1792346400000,24,-103.420831,-83.3378],[1792368000000,30,-105.612679,-102.209345],[1792389600000,36,-170.228215,-100.431315],[1792411200000,42,-174.66129,-100.801162],[1792432800000,48,-190.365471,-59.560172],[1792454400000,54,-128.032188,-65.376442],[1792476000000,60,-79.971288,-47.637779],[1792497600000,66,-10.285797,-38.269265],[1792519200000,72,10.055047,-55.815675],[1792303200000,6,-11.040217,-11.146916],[1792324800000,12,-54.578913,12.133047],[1792346400000,18,-33.295198,8.48365],[1792368000000,24,-98.035093,46.109882],[1792389600000,30,-104.280722,36.084808],[1792411200000,36,-118.018635,59.629111],[1792432800000,42,-107.414119,63.074169],[1792454400000,48,-82.105786,74.294932],[1792476000000,54,9.84035,60.452991],[1792497600000,60,57.00369,70.809138],[1792519200000,66,138.474935,67.752555],[1792540800000,72,166.845736,107.326289],[1792324800000,6,15.728491,34.296419],[1792346400000,12,28.823137,41.09748],[1792368000000,18,32.155157,38.734465],[1792389600000,24,-17.751962,64.855024],[1792411200000,30,-8.709674,73.146085],[1792432800000,36,-6.881183,113.517065],[1792454400000,42,41.716989,68.879172],[1792476000000,48,69.603209,81.548934],[1792497600000,54,171.794482,23.395054],[1792519200000,60,232.238508,49.066514],[1792540800000,66,315.653136,67.018211],[1792562400000,72,322.155739,74.376208],[1792346400000,6,21.171906,-20.719187],[1792368000000,12,38.604885,-36.988804],[1792389600000,18,-0.287909,-23.064345],[1792411200000,24,-36.869093,-6.257778],[1792432800000,30,-19.415548,17.236215],[1792454400000,36,-8.511565,18.599857],[1792476000000,42,58.932623,17.681468],[1792497600000,48,121.956363,-3.526166],[1792519200000,54,223.850892,-51.77151],[1792540800000,60,307.913505,-31.971385],[1792562400000,66,377.019591,-44.798628],[1792368000000,6,-12.896268,8.777216],[1792389600000,12,-34.562958,21.563622],[1792411200000,18,-73.005102,60.61101],[1792432800000,24,-78.418788,133.191984],[1792454400000,30,-28.581227,131.649899],[1792476000000,36,-16.859695,162.172397],[1792497600000,42,44.32656,143.207502],[1792519200000,48,123.36685,144.669126],[1792540800000,54,217.005335,136.446408],[1792562400000,60,245.993769,206.494021],[1792411200000,6,13.016724,25.34255],[1792432800000,12,43.484515,56.607004],[1792454400000,18,80.226169,85.652541],[1792476000000,24,140.266187,81.322079],[1792497600000,30,208.605295,63.831998],[1792519200000,36,267.453921,6.218812],[1792540800000,42,357.765823,-2.62239],[1792562400000,48,429.616052,21.382368],[1792432800000,6,11.523371,13.239066],[1792454400000,12,59.048087,13.024016],[1792476000000,18,113.494207,2.849495],[1792497600000,24,165.038828,-40.53013],[1792519200000,30,246.44522,-64.840717],[1792540800000,36,318.571334,-47.47492],[1792562400000,42,389.618152,59.329933],[1792454400000,6,-3.436351,-10.459273],[1792476000000,12,63.797882,-19.602491],[1792497600000,18,123.996771,-46.867404],[1792519200000,24,168.013422,-128.911255],[1792540800000,30,266.788309,-109.155003],[1792562400000,36,292.153717,-140.410991],[1792497600000,6,4.948429,-17.999321],[1792519200000,12,77.96443,-62.521858],[1792540800000,18,154.424062,-79.16089],[1792562400000,24,174.430608,-75.828517],[1792540800000,6,11.982259,25.547305],[1792562400000,12,68.991788,26.246198]],"corrected":[[1792044000000,6,-13.639963,1.071643],[1792065600000,12,-30.934069,-8.85098],[1792087200000,18,-59.899799,28.731868],[1792173600000,42,70.31666,-139.531171],[1792195200000,48,170.989018,-119.243393],[1792216800000,54,220.36985,-122.479112],[1792238400000,60,183.559085,-236.42262],[1792260000000,66,265.36224,-178.409781],[1792281600000,72,268.55776,-229.220692],[1792065600000,6,-13.918781,-17.248027],[1792087200000,12,-38.813701,18.782444],[1792173600000,36,126.682092,-104.200232],[1792195200000,42,147.447553,-132.356639],[1792216800000,48,148.946129,-174.847828],[1792238400000,54,189.249331,-212.191825],[1792260000000,60,226.118278,-176.509387],[1792281600000,66,249.45363,-270.992597],[1792303200000,72,237.162447,-321.397727],[1792087200000,6,-29.129522,40.989243],[1792173600000,30,155.590301,-73.773459],[1792195200000,36,204.352564,-52.781677],[1792216800000,42,179.938223,-99.57778],[1792238400000,48,186.835135,-125.075859],[1792260000000,54,226.388705,-131.201055],[1792281600000,60,277.599594,-173.70819],[1792303200000,66,305.835392,-191.211712],[1792324800000,72,275.874023,-120.147834],[1792173600000,24,92.356391,-237.438533],[1792195200000,30,145.787767,-240.233825],[1792216800000,36,150.175932,-298.313114],[1792238400000,42,122.165926,-329.483748],[1792260000000,48,150.615187,-340.168168],[1792281600000,54,198.039536,-393.103994],[1792303200000,60,177.418914,-450.924833],[1792324800000,66,189.456939,-461.62803],[1792346400000,72,210.909714,-466.177463],[1792238400000,6,-3.013849,-19.596217],[1792260000000,12,4.241051,5.966453],[1792281600000,18,52.934627,-43.714922],[1792303200000,24,4.358827,-62.438287],[1792324800000,30,3.7722,-73.431758],[1792346400000,36,-24.289907,-60.50071],[1792368000000,42,-26.56166,-112.405757],[1792389600000,48,-71.571163,-104.891643],[1792411200000,54,-9.677481,-89.235327],[1792432800000,60,2.984943,-47.868581],[1792454400000,66,55.411972,-27.853882],[1792476000000,72,56.186756,74.265735],[1792260000000,6,44.413727,26.067831],[1792281600000,12,91.591357,-5.117598],[1792303200000,18,49.699545,-38.073902],[1792324800000,24,28.26067,-24.870833],[1792346400000,30,35.423587,-44.544677],[1792368000000,36,-10.878254,-43.909564],[1792389600000,42,-13.353058,-91.56658],[1792411200000,48,-40.014671,-49.395037],[1792432800000,54,31.280406,-54.505688],[1792454400000,60,66.90315,-18.681],[1792476000000,66,119.097553,32.296286],[1792497600000,72,117.534227,131.684352],[1792281600000,6,7.78586,-67.011631],[1792303200000,12,-20.129881,-103.965081],[1792324800000,18,-77.924102,-85.984764],[1792346400000,24,-131.009326,-101.965151],[1792368000000,30,-128.147677,-116.76483],[1792389600000,36,-200.831864,-113.868656],[1792411200000,42,-212.066156,-113.458228],[1792432800000,48,-236.642574,-90.133184],[1792454400000,54,-175.892631,-88.803123],[1792476000000,60,-131.956261,-67.405024],[1792497600000,66,-62.341711,-55.546454],[1792519200000,72,-49.7034,-68.822867],[1792303200000,6,-11.514937,-10.350477],[1792324800000,12,-77.795036,31.316202],[1792346400000,18,-53.888672,37.827651],[1792368000000,24,-116.439306,91.065726],[1792389600000,30,-118.035211,78.826167],[1792411200000,36,-134.601678,126.998841],[1792432800000,42,-121.029729,133.37616],[1792454400000,48,-124.294115,145.30726],[1792476000000,54,-18.202373,163.33055],[1792497600000,60,14.138875,178.347076],[1792519200000,66,28.174183,205.897575],[1792540800000,72,-56.365147,328.203768],[1792324800000,6,7.033469,37.607833],[1792346400000,12,1.310813,61.676553],[1792368000000,18,9.266182,58.253267],[1792389600000,24,-44.738816,90.090311],[1792411200000,30,-33.506408,106.183339],[1792432800000,36,-26.326538,163.509252],[1792454400000,42,32.38014,120.592541],[1792476000000,48,4.507428,154.672138],[1792497600000,54,118.969322,160.409406],[1792519200000,60,179.830709,160.860153],[1792540800000,66,179.923824,269.462097],[1792562400000,72,81.256705,420.833961],[1792346400000,6,21.517593,-23.651386],[1792368000000,12,16.923095,-37.865121],[1792389600000,18,-21.718959,-33.035659],[1792411200000,24,-63.297451,-31.923329],[1792432800000,30,-40.994275,-3.10941],[1792454400000,36,-33.550731,-9.521046],[1792476000000,42,32.947993,-12.493276],[1792497600000,48,79.238741,-33.996121],[1792519200000,54,186.569404,-81.295417],[1792540800000,60,276.736754,-58.164346],[1792562400000,66,342.664126,-58.006635],[1792368000000,6,-15.266671,5.799314],[1792389600000,12,-59.279822,26.075799],[1792411200000,18,-93.84731,64.328432],[1792432800000,24,-111.273684,136.987779],[1792454400000,30,-64.302265,141.786589],[1792476000000,36,-58.871178,183.156389],[1792497600000,42,-0.140154,161.457192],[1792519200000,48,39.269614,172.521588],[1792540800000,54,125.344482,186.89825],[1792562400000,60,141.475582,245.169644],[1792411200000,6,10.426574,23.93245],[1792432800000,12,22.329551,59.065157],[1792454400000,18,67.825771,74.978918],[1792476000000,24,114.315505,70.119072],[1792497600000,30,180.208565,67.916523],[1792519200000,36,233.415628,14.192034],[1792540800000,42,315.636853,11.210999],[1792562400000,48,343.295877,38.373552],[1792432800000,6,10.701068,9.324681],[1792454400000,12,36.41717,10.472745],[1792476000000,18,86.727177,-22.177552],[1792497600000,24,124.276995,-70.980133],[1792519200000,30,211.94992,-86.056706],[1792540800000,36,270.255904,-86.078489],[1792562400000,42,337.045025,-6.722888],[1792454400000,6,-2.123804,-14.119605],[1792476000000,12,43.248233,-22.571333],[1792497600000,18,94.220443,-67.977367],[1792519200000,24,129.583998,-156.118684],[1792540800000,30,234.719006,-135.693293],[1792562400000,36,249.173773,-173.954016],[1792497600000,6,6.246151,-21.713945],[1792519200000,12,52.450823,-61.605486],[1792540800000,18,121.112753,-101.588074],[1792562400000,24,136.556495,-97.154978],[1792540800000,6,11.227452,24.896066],[1792562400000,12,47.336573,37.274122]]},"adaptiveValidation":{"strategy":"hybrid","shrink":6,"training":[{"method":["global",6],"arms":{"base":{"n":449,"targets":450,"coverage":0.910913140311804,"area":1732906,"width":1235.807803112537},"corrected":{"n":449,"targets":450,"coverage":0.8997772828507795,"area":1483379,"width":1130.0980184790897}}},{"method":["local",6],"arms":{"base":{"n":305,"targets":450,"coverage":0.7147540983606557,"area":693186,"width":750.7617494859577},"corrected":{"n":305,"targets":450,"coverage":0.7868852459016393,"area":714025,"width":756.8373435529196}}},{"method":["localSplit",6],"arms":{"base":{"n":209,"targets":450,"coverage":0.8516746411483254,"area":2191555,"width":1545.1798583803795},"corrected":{"n":209,"targets":450,"coverage":0.861244019138756,"area":2343987,"width":1920.6011235715398}}},{"method":["motion",6],"arms":{"base":{"n":449,"targets":450,"coverage":0.8953229398663697,"area":1673012,"width":1166.8513661269474},"corrected":{"n":449,"targets":450,"coverage":0.888641425389755,"area":1506086,"width":1117.9258202442454}}},{"method":["existing",6],"arms":{"base":{"n":449,"targets":450,"coverage":0.8775055679287305,"area":2165052,"width":1251.338863673017},"corrected":{"n":449,"targets":450,"coverage":0.8530066815144766,"area":1725292,"width":1122.3620345223637}}},{"method":["hybrid",3],"arms":{"base":{"n":449,"targets":450,"coverage":0.7728285077951003,"area":1334822,"width":1014.854452952019},"corrected":{"n":449,"targets":450,"coverage":0.8106904231625836,"area":1307079,"width":1007.1210463372304}}},{"method":["hybrid",6],"arms":{"base":{"n":449,"targets":450,"coverage":0.7951002227171492,"area":1364846,"width":1027.553987814632},"corrected":{"n":449,"targets":450,"coverage":0.8195991091314031,"area":1280092,"width":1001.4016003761495}}},{"method":["hybrid",12],"arms":{"base":{"n":449,"targets":450,"coverage":0.8062360801781737,"area":1315648,"width":1017.2843430840533},"corrected":{"n":449,"targets":450,"coverage":0.8329621380846325,"area":1279569,"width":1003.7889954176616}}}],"metrics":{"base":{"24":{"global":[{"level":0.5,"n":70,"targets":70,"coverage":0.7714285714285715,"area":94414,"width":284.69215140314213,"raw":{"n":70,"targets":70,"coverage":0.7571428571428571,"area":53756,"width":221.84707425544144}},{"level":0.67,"n":70,"targets":70,"coverage":0.7857142857142857,"area":139503,"width":342.6135074822756,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":105097,"width":311.6336961474848}},{"level":0.8,"n":70,"targets":70,"coverage":0.8142857142857143,"area":238859,"width":451.63707562280644,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":149192,"width":372.8405658988363}},{"level":0.9,"n":70,"targets":70,"coverage":0.9,"area":542517,"width":690.2885967296795,"raw":{"n":70,"targets":70,"coverage":0.8428571428571429,"area":235606,"width":464.7940748396326}},{"level":0.95,"n":70,"targets":70,"coverage":0.9714285714285714,"area":920562,"width":911.204274062094,"raw":{"n":70,"targets":70,"coverage":0.9,"area":369794,"width":586.288800497045}}],"local":[{"level":0.5,"n":62,"targets":70,"coverage":0.5161290322580645,"area":26001,"width":137.22682625224476,"raw":{"n":70,"targets":70,"coverage":0.7571428571428571,"area":53756,"width":221.84707425544144}},{"level":0.67,"n":54,"targets":70,"coverage":0.6296296296296297,"area":60525,"width":211.02983804183646,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":105097,"width":311.6336961474848}},{"level":0.8,"n":50,"targets":70,"coverage":0.66,"area":95490,"width":276.67038106812805,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":149192,"width":372.8405658988363}},{"level":0.9,"n":30,"targets":70,"coverage":0.7,"area":196586,"width":431.3201395365422,"raw":{"n":70,"targets":70,"coverage":0.8428571428571429,"area":235606,"width":464.7940748396326}},{"level":0.95,"n":0,"targets":70,"coverage":null,"area":null,"width":null,"raw":{"n":70,"targets":70,"coverage":0.9,"area":369794,"width":586.288800497045}}],"localSplit":[{"level":0.5,"n":46,"targets":70,"coverage":0.32608695652173914,"area":14317,"width":82.72987157360363,"raw":{"n":50,"targets":70,"coverage":0.4,"area":18455,"width":93.62203070919603}},{"level":0.67,"n":38,"targets":70,"coverage":0.47368421052631576,"area":24070,"width":107.86942308216844,"raw":{"n":50,"targets":70,"coverage":0.5,"area":26515,"width":111.6567513168332}},{"level":0.8,"n":34,"targets":70,"coverage":0.5588235294117647,"area":39823,"width":131.45069075966984,"raw":{"n":50,"targets":70,"coverage":0.72,"area":59137,"width":177.77232130056458}},{"level":0.9,"n":14,"targets":70,"coverage":0.2857142857142857,"area":217583,"width":262.161453600646,"raw":{"n":50,"targets":70,"coverage":0.74,"area":95906,"width":228.630452057281}},{"level":0.95,"n":0,"targets":70,"coverage":null,"area":null,"width":null,"raw":{"n":50,"targets":70,"coverage":0.74,"area":118096,"width":254.0595174356391}}],"motion":[{"level":0.5,"n":70,"targets":70,"coverage":0.7571428571428571,"area":61261,"width":232.1728055805635,"raw":{"n":70,"targets":70,"coverage":0.7571428571428571,"area":55867,"width":224.86138214309716}},{"level":0.67,"n":70,"targets":70,"coverage":0.7857142857142857,"area":103284,"width":295.2674036465272,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":106096,"width":311.86996832804925}},{"level":0.8,"n":70,"targets":70,"coverage":0.8285714285714286,"area":169497,"width":381.5607797221615,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":152020,"width":374.5678416701464}},{"level":0.9,"n":70,"targets":70,"coverage":0.8571428571428571,"area":364520,"width":552.1030854384184,"raw":{"n":70,"targets":70,"coverage":0.8428571428571429,"area":238177,"width":466.6391595465823}},{"level":0.95,"n":70,"targets":70,"coverage":0.9714285714285714,"area":587570,"width":722.3951695920101,"raw":{"n":70,"targets":70,"coverage":0.9142857142857143,"area":370288,"width":584.4386519444254}}],"hybrid":[{"level":0.5,"n":70,"targets":70,"coverage":0.5285714285714286,"area":23906,"width":138.562935434873,"raw":{"n":70,"targets":70,"coverage":0.7571428571428571,"area":56192,"width":213.30480105732067}},{"level":0.67,"n":70,"targets":70,"coverage":0.6571428571428571,"area":42789,"width":184.54358623268413,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":108191,"width":297.9117779927089}},{"level":0.8,"n":70,"targets":70,"coverage":0.7142857142857143,"area":88723,"width":263.18188774478716,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":156050,"width":359.25120674761}},{"level":0.9,"n":58,"targets":70,"coverage":0.8275862068965517,"area":191168,"width":409.4487110619744,"raw":{"n":70,"targets":70,"coverage":0.8428571428571429,"area":246713,"width":451.0632879119532}},{"level":0.95,"n":28,"targets":70,"coverage":1,"area":344728,"width":515.7674458312196,"raw":{"n":70,"targets":70,"coverage":0.9,"area":373835,"width":556.5525581555073}}],"existing":[{"level":0.5,"n":70,"targets":70,"coverage":0.7571428571428571,"area":61261,"width":232.1728055805635,"raw":{"n":70,"targets":70,"coverage":0.7571428571428571,"area":55867,"width":224.86138214309716}},{"level":0.67,"n":70,"targets":70,"coverage":0.7857142857142857,"area":103284,"width":295.2674036465272,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":106096,"width":311.86996832804925}},{"level":0.8,"n":70,"targets":70,"coverage":0.8285714285714286,"area":169497,"width":381.5607797221615,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":152020,"width":374.5678416701464}},{"level":0.9,"n":70,"targets":70,"coverage":0.8571428571428571,"area":364520,"width":552.1030854384184,"raw":{"n":70,"targets":70,"coverage":0.8428571428571429,"area":238177,"width":466.6391595465823}},{"level":0.95,"n":70,"targets":70,"coverage":0.9714285714285714,"area":587570,"width":722.3951695920101,"raw":{"n":70,"targets":70,"coverage":0.9142857142857143,"area":370288,"width":584.4386519444254}}]},"48":{"global":[{"level":0.5,"n":132,"targets":132,"coverage":0.8106060606060606,"area":487620,"width":630.1963697768551,"raw":{"n":132,"targets":132,"coverage":0.75,"area":222801,"width":441.5078375936723}},{"level":0.67,"n":132,"targets":132,"coverage":0.8257575757575758,"area":676730,"width":745.6556294445119,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":376205,"width":577.5195227857773}},{"level":0.8,"n":132,"targets":132,"coverage":0.8560606060606061,"area":1145833,"width":966.6447006563375,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":615721,"width":731.6218114267687}},{"level":0.9,"n":132,"targets":132,"coverage":0.9015151515151515,"area":2232496,"width":1388.7367757444933,"raw":{"n":132,"targets":132,"coverage":0.8636363636363636,"area":980702,"width":926.2843565340901}},{"level":0.95,"n":132,"targets":132,"coverage":0.946969696969697,"area":2899077,"width":1632.1720639761734,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1462307,"width":1132.5955372294297}}],"local":[{"level":0.5,"n":108,"targets":132,"coverage":0.5555555555555556,"area":92550,"width":260.7163057763893,"raw":{"n":132,"targets":132,"coverage":0.75,"area":222801,"width":441.5078375936723}},{"level":0.67,"n":92,"targets":132,"coverage":0.6086956521739131,"area":178255,"width":375.0450941406333,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":376205,"width":577.5195227857773}},{"level":0.8,"n":84,"targets":132,"coverage":0.6547619047619048,"area":253185,"width":461.3048885397086,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":615721,"width":731.6218114267687}},{"level":0.9,"n":44,"targets":132,"coverage":0.5909090909090909,"area":336293,"width":572.6677869928236,"raw":{"n":132,"targets":132,"coverage":0.8636363636363636,"area":980702,"width":926.2843565340901}},{"level":0.95,"n":0,"targets":132,"coverage":null,"area":null,"width":null,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1462307,"width":1132.5955372294297}}],"localSplit":[{"level":0.5,"n":76,"targets":132,"coverage":0.2894736842105263,"area":26142,"width":125.00647940365508,"raw":{"n":84,"targets":132,"coverage":0.4523809523809524,"area":80593,"width":211.58019681821358}},{"level":0.67,"n":60,"targets":132,"coverage":0.36666666666666664,"area":43368,"width":161.26355692843453,"raw":{"n":84,"targets":132,"coverage":0.5119047619047619,"area":94966,"width":232.70109832925195}},{"level":0.8,"n":52,"targets":132,"coverage":0.4230769230769231,"area":60916,"width":185.74177464119254,"raw":{"n":84,"targets":132,"coverage":0.6904761904761905,"area":166934,"width":320.78281256747647}},{"level":0.9,"n":15,"targets":132,"coverage":0.26666666666666666,"area":210813,"width":264.6982664133849,"raw":{"n":84,"targets":132,"coverage":0.7261904761904762,"area":238710,"width":388.537977366111}},{"level":0.95,"n":0,"targets":132,"coverage":null,"area":null,"width":null,"raw":{"n":84,"targets":132,"coverage":0.7261904761904762,"area":279948,"width":422.4155597654279}}],"motion":[{"level":0.5,"n":132,"targets":132,"coverage":0.7878787878787878,"area":388148,"width":530.4979720344052,"raw":{"n":132,"targets":132,"coverage":0.7575757575757576,"area":229954,"width":436.927161657133}},{"level":0.67,"n":132,"targets":132,"coverage":0.8181818181818182,"area":561543,"width":648.4280589878274,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":370666,"width":559.2108728940364}},{"level":0.8,"n":132,"targets":132,"coverage":0.8560606060606061,"area":976453,"width":840.5550744303551,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":625781,"width":719.0864759621503}},{"level":0.9,"n":132,"targets":132,"coverage":0.8787878787878788,"area":1635926,"width":1113.5034024682752,"raw":{"n":132,"targets":132,"coverage":0.8636363636363636,"area":1005249,"width":910.7113261336048}},{"level":0.95,"n":132,"targets":132,"coverage":0.946969696969697,"area":2245677,"width":1354.0458329643407,"raw":{"n":132,"targets":132,"coverage":0.9090909090909091,"area":1463733,"width":1102.4727597450187}}],"hybrid":[{"level":0.5,"n":132,"targets":132,"coverage":0.5909090909090909,"area":163454,"width":314.8544257763801,"raw":{"n":132,"targets":132,"coverage":0.7575757575757576,"area":228934,"width":423.73982259016776}},{"level":0.67,"n":132,"targets":132,"coverage":0.6893939393939394,"area":273323,"width":419.80532755874106,"raw":{"n":132,"targets":132,"coverage":0.8181818181818182,"area":380735,"width":549.5175403789447}},{"level":0.8,"n":132,"targets":132,"coverage":0.7575757575757576,"area":466437,"width":556.9563599240329,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":620308,"width":695.7071995381901}},{"level":0.9,"n":108,"targets":132,"coverage":0.8240740740740741,"area":845243,"width":765.9453444676687,"raw":{"n":132,"targets":132,"coverage":0.8636363636363636,"area":1025902,"width":895.1293223095802}},{"level":0.95,"n":64,"targets":132,"coverage":1,"area":1716782,"width":1101.4899075797775,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1526355,"width":1086.2772667724641}}],"existing":[{"level":0.5,"n":132,"targets":132,"coverage":0.7575757575757576,"area":265759,"width":459.66556134569925,"raw":{"n":132,"targets":132,"coverage":0.7575757575757576,"area":229674,"width":435.7365711596089}},{"level":0.67,"n":132,"targets":132,"coverage":0.8106060606060606,"area":389107,"width":562.5245618601145,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":371127,"width":558.0960820324283}},{"level":0.8,"n":132,"targets":132,"coverage":0.8409090909090909,"area":559820,"width":683.0457455896823,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":627216,"width":717.7484864330884}},{"level":0.9,"n":132,"targets":132,"coverage":0.8636363636363636,"area":904860,"width":889.7760042996047,"raw":{"n":132,"targets":132,"coverage":0.8636363636363636,"area":1007495,"width":909.2782908825343}},{"level":0.95,"n":132,"targets":132,"coverage":0.9318181818181818,"area":1435596,"width":1132.1922301193038,"raw":{"n":132,"targets":132,"coverage":0.9090909090909091,"area":1470428,"width":1101.3103539168592}}]},"72":{"global":[{"level":0.5,"n":186,"targets":186,"coverage":0.8172043010752689,"area":1017654,"width":960.0012663389814,"raw":{"n":186,"targets":186,"coverage":0.7634408602150538,"area":517203,"width":687.9615945107633}},{"level":0.67,"n":186,"targets":186,"coverage":0.8494623655913979,"area":1701112,"width":1219.162543211702,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":814486,"width":874.0039289827571}},{"level":0.8,"n":186,"targets":186,"coverage":0.8763440860215054,"area":2781657,"width":1566.5026187197598,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1375670,"width":1121.7172553472167}},{"level":0.9,"n":186,"targets":186,"coverage":0.9247311827956989,"area":4761787,"width":2105.583049995152,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":2045104,"width":1385.5792261949366}},{"level":0.95,"n":186,"targets":186,"coverage":0.9623655913978495,"area":6055790,"width":2419.9018697287793,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":3159886,"width":1717.4127479791748}}],"local":[{"level":0.5,"n":138,"targets":186,"coverage":0.5289855072463768,"area":178610,"width":375.2495749041449,"raw":{"n":186,"targets":186,"coverage":0.7634408602150538,"area":517203,"width":687.9615945107633}},{"level":0.67,"n":114,"targets":186,"coverage":0.5964912280701754,"area":301265,"width":502.4991163318132,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":814486,"width":874.0039289827571}},{"level":0.8,"n":102,"targets":186,"coverage":0.6176470588235294,"area":390661,"width":588.4052345067374,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1375670,"width":1121.7172553472167}},{"level":0.9,"n":45,"targets":186,"coverage":0.5777777777777777,"area":349709,"width":583.6780743874072,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":2045104,"width":1385.5792261949366}},{"level":0.95,"n":0,"targets":186,"coverage":null,"area":null,"width":null,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":3159886,"width":1717.4127479791748}}],"localSplit":[{"level":0.5,"n":90,"targets":186,"coverage":0.24444444444444444,"area":32981,"width":145.92549545770748,"raw":{"n":102,"targets":186,"coverage":0.4117647058823529,"area":138712,"width":288.34275766784054}},{"level":0.67,"n":66,"targets":186,"coverage":0.3333333333333333,"area":49064,"width":176.42212720980652,"raw":{"n":102,"targets":186,"coverage":0.47058823529411764,"area":160386,"width":313.4178329563104}},{"level":0.8,"n":55,"targets":186,"coverage":0.4,"area":63415,"width":194.16748806863967,"raw":{"n":102,"targets":186,"coverage":0.6372549019607843,"area":254075,"width":409.0547468929761}},{"level":0.9,"n":15,"targets":186,"coverage":0.26666666666666666,"area":210813,"width":264.6982664133849,"raw":{"n":102,"targets":186,"coverage":0.6764705882352942,"area":344013,"width":482.6216037673345}},{"level":0.95,"n":0,"targets":186,"coverage":null,"area":null,"width":null,"raw":{"n":102,"targets":186,"coverage":0.6764705882352942,"area":394806,"width":519.4050322045136}}],"motion":[{"level":0.5,"n":186,"targets":186,"coverage":0.8118279569892473,"area":939807,"width":869.8051558247934,"raw":{"n":186,"targets":186,"coverage":0.7688172043010753,"area":516579,"width":670.0196135079992}},{"level":0.67,"n":186,"targets":186,"coverage":0.8440860215053764,"area":1570896,"width":1112.0988547433053,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":831391,"width":854.4816772358204}},{"level":0.8,"n":186,"targets":186,"coverage":0.8763440860215054,"area":2616856,"width":1437.7529273219234,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1360995,"width":1086.8742824972223}},{"level":0.9,"n":186,"targets":186,"coverage":0.9086021505376344,"area":4271080,"width":1861.5161462555454,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":2060106,"width":1350.8932140244854}},{"level":0.95,"n":186,"targets":186,"coverage":0.9623655913978495,"area":5192593,"width":2114.111147967359,"raw":{"n":186,"targets":186,"coverage":0.9139784946236559,"area":3069538,"width":1647.0140137053909}}],"hybrid":[{"level":0.5,"n":186,"targets":186,"coverage":0.6559139784946236,"area":545847,"width":583.8747013715719,"raw":{"n":186,"targets":186,"coverage":0.7688172043010753,"area":509970,"width":641.9556422748465}},{"level":0.67,"n":186,"targets":186,"coverage":0.7258064516129032,"area":1116528,"width":821.4149275473067,"raw":{"n":186,"targets":186,"coverage":0.8279569892473119,"area":852259,"width":831.1056005069748}},{"level":0.8,"n":186,"targets":186,"coverage":0.7741935483870968,"area":1650726,"width":1030.8368864920499,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1378399,"width":1051.0930829432775}},{"level":0.9,"n":153,"targets":186,"coverage":0.869281045751634,"area":2839139,"width":1391.2479932755755,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":2114380,"width":1316.3451900467303}},{"level":0.95,"n":108,"targets":186,"coverage":1,"area":4991173,"width":1993.5206510691937,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":3106424,"width":1594.852728263822}}],"existing":[{"level":0.5,"n":186,"targets":186,"coverage":0.7688172043010753,"area":700378,"width":739.7584394285692,"raw":{"n":186,"targets":186,"coverage":0.7688172043010753,"area":515181,"width":664.7312927605745}},{"level":0.67,"n":186,"targets":186,"coverage":0.8118279569892473,"area":1170432,"width":947.7337244211838,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":843610,"width":852.1540415426816}},{"level":0.8,"n":186,"targets":186,"coverage":0.8440860215053764,"area":1551843,"width":1107.9096824310882,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1367250,"width":1080.2104001727282}},{"level":0.9,"n":186,"targets":186,"coverage":0.8763440860215054,"area":2182185,"width":1346.4572205016848,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":2097016,"width":1347.8968220653046}},{"level":0.95,"n":186,"targets":186,"coverage":0.9247311827956989,"area":2989815,"width":1608.3391646045359,"raw":{"n":186,"targets":186,"coverage":0.9139784946236559,"area":3081096,"width":1637.3218383420342}}]}},"corrected":{"24":{"global":[{"level":0.5,"n":70,"targets":70,"coverage":0.7571428571428571,"area":79520,"width":261.0695509039611,"raw":{"n":70,"targets":70,"coverage":0.7142857142857143,"area":56637,"width":226.3227789364082}},{"level":0.67,"n":70,"targets":70,"coverage":0.7714285714285715,"area":117726,"width":325.2292011961147,"raw":{"n":70,"targets":70,"coverage":0.7714285714285715,"area":107973,"width":314.69590485046086}},{"level":0.8,"n":70,"targets":70,"coverage":0.8142857142857143,"area":170752,"width":396.33616484556245,"raw":{"n":70,"targets":70,"coverage":0.8142857142857143,"area":162049,"width":389.71948296879856}},{"level":0.9,"n":70,"targets":70,"coverage":0.8857142857142857,"area":426877,"width":622.3291488178027,"raw":{"n":70,"targets":70,"coverage":0.8714285714285714,"area":227553,"width":466.4119584836917}},{"level":0.95,"n":70,"targets":70,"coverage":1,"area":1427717,"width":1109.471530015601,"raw":{"n":70,"targets":70,"coverage":0.9,"area":306419,"width":539.5789466797506}}],"local":[{"level":0.5,"n":62,"targets":70,"coverage":0.5,"area":23909,"width":133.66865517458146,"raw":{"n":70,"targets":70,"coverage":0.7142857142857143,"area":56637,"width":226.3227789364082}},{"level":0.67,"n":54,"targets":70,"coverage":0.5925925925925926,"area":55805,"width":204.96476175630048,"raw":{"n":70,"targets":70,"coverage":0.7714285714285715,"area":107973,"width":314.69590485046086}},{"level":0.8,"n":50,"targets":70,"coverage":0.64,"area":86238,"width":263.40089847631856,"raw":{"n":70,"targets":70,"coverage":0.8142857142857143,"area":162049,"width":389.71948296879856}},{"level":0.9,"n":30,"targets":70,"coverage":0.6666666666666666,"area":183735,"width":411.2521946765647,"raw":{"n":70,"targets":70,"coverage":0.8714285714285714,"area":227553,"width":466.4119584836917}},{"level":0.95,"n":0,"targets":70,"coverage":null,"area":null,"width":null,"raw":{"n":70,"targets":70,"coverage":0.9,"area":306419,"width":539.5789466797506}}],"localSplit":[{"level":0.5,"n":46,"targets":70,"coverage":0.2608695652173913,"area":10017,"width":83.44710775355627,"raw":{"n":50,"targets":70,"coverage":0.36,"area":14241,"width":98.20971881071111}},{"level":0.67,"n":38,"targets":70,"coverage":0.47368421052631576,"area":24971,"width":137.87789506130753,"raw":{"n":50,"targets":70,"coverage":0.44,"area":17494,"width":110.98776241453378}},{"level":0.8,"n":34,"targets":70,"coverage":0.5,"area":37382,"width":171.0335279011546,"raw":{"n":50,"targets":70,"coverage":0.72,"area":55253,"width":213.88850226490885}},{"level":0.9,"n":14,"targets":70,"coverage":0.2857142857142857,"area":158832,"width":292.1111350557579,"raw":{"n":50,"targets":70,"coverage":0.78,"area":102203,"width":293.0429175344281}},{"level":0.95,"n":0,"targets":70,"coverage":null,"area":null,"width":null,"raw":{"n":50,"targets":70,"coverage":0.8,"area":131514,"width":332.6201251691875}}],"motion":[{"level":0.5,"n":70,"targets":70,"coverage":0.7714285714285715,"area":69347,"width":251.06738130815958,"raw":{"n":70,"targets":70,"coverage":0.7142857142857143,"area":57765,"width":229.48339943431415}},{"level":0.67,"n":70,"targets":70,"coverage":0.7714285714285715,"area":112096,"width":321.17838231598836,"raw":{"n":70,"targets":70,"coverage":0.7714285714285715,"area":105057,"width":312.86656303269694}},{"level":0.8,"n":70,"targets":70,"coverage":0.8142857142857143,"area":148514,"width":374.7040900482345,"raw":{"n":70,"targets":70,"coverage":0.8,"area":162301,"width":392.1710854800861}},{"level":0.9,"n":70,"targets":70,"coverage":0.8857142857142857,"area":373162,"width":589.1095648116402,"raw":{"n":70,"targets":70,"coverage":0.8571428571428571,"area":227167,"width":468.0678898481821}},{"level":0.95,"n":70,"targets":70,"coverage":1,"area":1067160,"width":983.4464604661106,"raw":{"n":70,"targets":70,"coverage":0.8857142857142857,"area":311454,"width":545.3582887602894}}],"hybrid":[{"level":0.5,"n":70,"targets":70,"coverage":0.5428571428571428,"area":25395,"width":147.09571724314424,"raw":{"n":70,"targets":70,"coverage":0.7428571428571429,"area":57740,"width":226.84223906735414}},{"level":0.67,"n":70,"targets":70,"coverage":0.6285714285714286,"area":44979,"width":195.67201602889645,"raw":{"n":70,"targets":70,"coverage":0.7714285714285715,"area":104281,"width":306.75880269682176}},{"level":0.8,"n":70,"targets":70,"coverage":0.7,"area":89951,"width":273.25949432545656,"raw":{"n":70,"targets":70,"coverage":0.7857142857142857,"area":167028,"width":391.28548582082976}},{"level":0.9,"n":58,"targets":70,"coverage":0.8275862068965517,"area":198183,"width":422.70260487650364,"raw":{"n":70,"targets":70,"coverage":0.8571428571428571,"area":233893,"width":466.0212049658455}},{"level":0.95,"n":28,"targets":70,"coverage":1,"area":625056,"width":750.2360464540907,"raw":{"n":70,"targets":70,"coverage":0.8857142857142857,"area":320492,"width":545.0447638280039}}],"existing":[{"level":0.5,"n":70,"targets":70,"coverage":0.7428571428571429,"area":64549,"width":238.48900499858968,"raw":{"n":70,"targets":70,"coverage":0.7142857142857143,"area":57830,"width":230.46676500467444}},{"level":0.67,"n":70,"targets":70,"coverage":0.7857142857142857,"area":103347,"width":306.76988908942167,"raw":{"n":70,"targets":70,"coverage":0.7714285714285715,"area":104887,"width":313.0409392103376}},{"level":0.8,"n":70,"targets":70,"coverage":0.8,"area":136812,"width":356.93911213900634,"raw":{"n":70,"targets":70,"coverage":0.8,"area":162292,"width":393.11558527992804}},{"level":0.9,"n":70,"targets":70,"coverage":0.9142857142857143,"area":283600,"width":512.4595051718569,"raw":{"n":70,"targets":70,"coverage":0.8714285714285714,"area":227046,"width":469.04652068501724}},{"level":0.95,"n":70,"targets":70,"coverage":0.9857142857142858,"area":960582,"width":929.7866297644085,"raw":{"n":70,"targets":70,"coverage":0.9,"area":311728,"width":547.3961785339521}}]},"48":{"global":[{"level":0.5,"n":132,"targets":132,"coverage":0.803030303030303,"area":416686,"width":575.7978205842,"raw":{"n":132,"targets":132,"coverage":0.75,"area":229350,"width":442.8958925085373}},{"level":0.67,"n":132,"targets":132,"coverage":0.8181818181818182,"area":599829,"width":697.6952935510559,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":378261,"width":576.169985425295}},{"level":0.8,"n":132,"targets":132,"coverage":0.8560606060606061,"area":878612,"width":845.9582251659758,"raw":{"n":132,"targets":132,"coverage":0.8409090909090909,"area":565927,"width":704.5449085278675}},{"level":0.9,"n":132,"targets":132,"coverage":0.8939393939393939,"area":1716585,"width":1224.2617550401933,"raw":{"n":132,"targets":132,"coverage":0.8787878787878788,"area":853799,"width":869.3570513896195}},{"level":0.95,"n":132,"targets":132,"coverage":0.9848484848484849,"area":3094313,"width":1717.9182353418655,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1301774,"width":1061.6753456700062}}],"local":[{"level":0.5,"n":108,"targets":132,"coverage":0.5370370370370371,"area":90450,"width":258.5570018094793,"raw":{"n":132,"targets":132,"coverage":0.75,"area":229350,"width":442.8958925085373}},{"level":0.67,"n":92,"targets":132,"coverage":0.5869565217391305,"area":167290,"width":359.74545607869527,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":378261,"width":576.169985425295}},{"level":0.8,"n":84,"targets":132,"coverage":0.6428571428571429,"area":241896,"width":445.7095568037853,"raw":{"n":132,"targets":132,"coverage":0.8409090909090909,"area":565927,"width":704.5449085278675}},{"level":0.9,"n":44,"targets":132,"coverage":0.5909090909090909,"area":319349,"width":553.3116098868276,"raw":{"n":132,"targets":132,"coverage":0.8787878787878788,"area":853799,"width":869.3570513896195}},{"level":0.95,"n":0,"targets":132,"coverage":null,"area":null,"width":null,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1301774,"width":1061.6753456700062}}],"localSplit":[{"level":0.5,"n":76,"targets":132,"coverage":0.2631578947368421,"area":26786,"width":125.87946266879197,"raw":{"n":84,"targets":132,"coverage":0.40476190476190477,"area":66150,"width":190.85462918574945}},{"level":0.67,"n":60,"targets":132,"coverage":0.4,"area":60528,"width":195.61685135732398,"raw":{"n":84,"targets":132,"coverage":0.47619047619047616,"area":77656,"width":208.58179309686386}},{"level":0.8,"n":52,"targets":132,"coverage":0.40384615384615385,"area":80294,"width":228.7391850129402,"raw":{"n":84,"targets":132,"coverage":0.7142857142857143,"area":158506,"width":322.56653208145025}},{"level":0.9,"n":15,"targets":132,"coverage":0.26666666666666666,"area":156882,"width":294.2439609937738,"raw":{"n":84,"targets":132,"coverage":0.75,"area":243819,"width":410.247100531132}},{"level":0.95,"n":0,"targets":132,"coverage":null,"area":null,"width":null,"raw":{"n":84,"targets":132,"coverage":0.7857142857142857,"area":294012,"width":454.08738475597255}}],"motion":[{"level":0.5,"n":132,"targets":132,"coverage":0.8106060606060606,"area":391612,"width":559.7746540198004,"raw":{"n":132,"targets":132,"coverage":0.7348484848484849,"area":224397,"width":446.41618685304155}},{"level":0.67,"n":132,"targets":132,"coverage":0.8106060606060606,"area":611776,"width":700.2429500154988,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":386428,"width":587.7321523907516}},{"level":0.8,"n":132,"targets":132,"coverage":0.8484848484848485,"area":828251,"width":816.4698491874785,"raw":{"n":132,"targets":132,"coverage":0.8333333333333334,"area":568124,"width":715.5598371503949}},{"level":0.9,"n":132,"targets":132,"coverage":0.9015151515151515,"area":1603974,"width":1187.1985758960989,"raw":{"n":132,"targets":132,"coverage":0.8712121212121212,"area":871438,"width":887.7912615806423}},{"level":0.95,"n":132,"targets":132,"coverage":0.9848484848484849,"area":2874320,"width":1653.3009133714877,"raw":{"n":132,"targets":132,"coverage":0.8939393939393939,"area":1280297,"width":1068.7853910216515}}],"hybrid":[{"level":0.5,"n":132,"targets":132,"coverage":0.5984848484848485,"area":175336,"width":337.23346788756265,"raw":{"n":132,"targets":132,"coverage":0.7348484848484849,"area":228263,"width":445.7476880775443}},{"level":0.67,"n":132,"targets":132,"coverage":0.6742424242424242,"area":306199,"width":446.77602932565395,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":384188,"width":582.1064434427103}},{"level":0.8,"n":132,"targets":132,"coverage":0.7424242424242424,"area":536572,"width":603.2003171605583,"raw":{"n":132,"targets":132,"coverage":0.8257575757575758,"area":576664,"width":716.9110480654726}},{"level":0.9,"n":108,"targets":132,"coverage":0.8333333333333334,"area":933452,"width":838.0361109014879,"raw":{"n":132,"targets":132,"coverage":0.8787878787878788,"area":894303,"width":890.3259970277838}},{"level":0.95,"n":64,"targets":132,"coverage":1,"area":1950896,"width":1314.5594225763418,"raw":{"n":132,"targets":132,"coverage":0.8939393939393939,"area":1313004,"width":1073.3325061636592}}],"existing":[{"level":0.5,"n":132,"targets":132,"coverage":0.7727272727272727,"area":261712,"width":473.8944498025165,"raw":{"n":132,"targets":132,"coverage":0.7348484848484849,"area":224431,"width":446.9376685948994}},{"level":0.67,"n":132,"targets":132,"coverage":0.803030303030303,"area":388714,"width":585.3680800796661,"raw":{"n":132,"targets":132,"coverage":0.8106060606060606,"area":386337,"width":587.8246246061672}},{"level":0.8,"n":132,"targets":132,"coverage":0.8257575757575758,"area":572083,"width":704.715521598866,"raw":{"n":132,"targets":132,"coverage":0.8333333333333334,"area":568118,"width":716.0607082563715}},{"level":0.9,"n":132,"targets":132,"coverage":0.9090909090909091,"area":971283,"width":947.0204626511946,"raw":{"n":132,"targets":132,"coverage":0.8787878787878788,"area":871374,"width":888.3102324789638}},{"level":0.95,"n":132,"targets":132,"coverage":0.9621212121212122,"area":1817169,"width":1347.212356867285,"raw":{"n":132,"targets":132,"coverage":0.9015151515151515,"area":1280443,"width":1069.8660901440483}}]},"72":{"global":[{"level":0.5,"n":186,"targets":186,"coverage":0.8118279569892473,"area":928222,"width":893.2661942159502,"raw":{"n":186,"targets":186,"coverage":0.7580645161290323,"area":468305,"width":651.2404931723499}},{"level":0.67,"n":186,"targets":186,"coverage":0.8387096774193549,"area":1455352,"width":1114.692984169854,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":808233,"width":856.2041659534863}},{"level":0.8,"n":186,"targets":186,"coverage":0.8709677419354839,"area":2271613,"width":1383.1642609280584,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1256471,"width":1063.8406136838003}},{"level":0.9,"n":186,"targets":186,"coverage":0.9086021505376344,"area":3574731,"width":1809.2791426333815,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":1942732,"width":1322.2208749983188}},{"level":0.95,"n":186,"targets":186,"coverage":0.9838709677419355,"area":5028340,"width":2256.069273940772,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":2773883,"width":1584.816441002776}}],"local":[{"level":0.5,"n":138,"targets":186,"coverage":0.5144927536231884,"area":164536,"width":360.3165669963785,"raw":{"n":186,"targets":186,"coverage":0.7580645161290323,"area":468305,"width":651.2404931723499}},{"level":0.67,"n":114,"targets":186,"coverage":0.5789473684210527,"area":279934,"width":476.4229691050676,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":808233,"width":856.2041659534863}},{"level":0.8,"n":102,"targets":186,"coverage":0.6078431372549019,"area":370016,"width":564.7107749312144,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1256471,"width":1063.8406136838003}},{"level":0.9,"n":45,"targets":186,"coverage":0.5777777777777777,"area":331579,"width":563.53870033144,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":1942732,"width":1322.2208749983188}},{"level":0.95,"n":0,"targets":186,"coverage":null,"area":null,"width":null,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":2773883,"width":1584.816441002776}}],"localSplit":[{"level":0.5,"n":90,"targets":186,"coverage":0.2222222222222222,"area":36940,"width":149.60918614912998,"raw":{"n":102,"targets":186,"coverage":0.38235294117647056,"area":112239,"width":255.84779397497203}},{"level":0.67,"n":66,"targets":186,"coverage":0.36363636363636365,"area":85065,"width":227.09168233796598,"raw":{"n":102,"targets":186,"coverage":0.4411764705882353,"area":130302,"width":277.4990334540516}},{"level":0.8,"n":55,"targets":186,"coverage":0.38181818181818183,"area":95293,"width":246.90464202334542,"raw":{"n":102,"targets":186,"coverage":0.6568627450980392,"area":236503,"width":399.3798294351566}},{"level":0.9,"n":15,"targets":186,"coverage":0.26666666666666666,"area":156882,"width":294.2439609937738,"raw":{"n":102,"targets":186,"coverage":0.696078431372549,"area":343720,"width":493.13428788216044}},{"level":0.95,"n":0,"targets":186,"coverage":null,"area":null,"width":null,"raw":{"n":102,"targets":186,"coverage":0.7254901960784313,"area":405646,"width":540.0115171056617}}],"motion":[{"level":0.5,"n":186,"targets":186,"coverage":0.8172043010752689,"area":899757,"width":859.0363272291047,"raw":{"n":186,"targets":186,"coverage":0.7526881720430108,"area":473704,"width":645.5756527880309}},{"level":0.67,"n":186,"targets":186,"coverage":0.8333333333333334,"area":1438982,"width":1084.6193424247567,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":831616,"width":855.1419320070942}},{"level":0.8,"n":186,"targets":186,"coverage":0.8655913978494624,"area":2180180,"width":1321.069322196072,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1276566,"width":1055.545473226681}},{"level":0.9,"n":186,"targets":186,"coverage":0.9247311827956989,"area":3561585,"width":1760.0549074767905,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":1960683,"width":1309.9638618710028}},{"level":0.95,"n":186,"targets":186,"coverage":0.9838709677419355,"area":4901000,"width":2168.8459685489597,"raw":{"n":186,"targets":186,"coverage":0.9032258064516129,"area":2710358,"width":1545.1677382388268}}],"hybrid":[{"level":0.5,"n":186,"targets":186,"coverage":0.6559139784946236,"area":500325,"width":567.5580092674546,"raw":{"n":186,"targets":186,"coverage":0.7526881720430108,"area":480475,"width":633.5756656098621}},{"level":0.67,"n":186,"targets":186,"coverage":0.7150537634408602,"area":965465,"width":778.1411084953809,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":849525,"width":838.5192460413882}},{"level":0.8,"n":186,"targets":186,"coverage":0.7634408602150538,"area":1433238,"width":984.0217107353149,"raw":{"n":186,"targets":186,"coverage":0.8387096774193549,"area":1309772,"width":1042.368392605553}},{"level":0.9,"n":153,"targets":186,"coverage":0.869281045751634,"area":2479450,"width":1336.195399669444,"raw":{"n":186,"targets":186,"coverage":0.8817204301075269,"area":1965534,"width":1281.1987164399372}},{"level":0.95,"n":108,"targets":186,"coverage":0.9907407407407407,"area":4490753,"width":1958.8755091235982,"raw":{"n":186,"targets":186,"coverage":0.9032258064516129,"area":2712475,"width":1513.212511699252}}],"existing":[{"level":0.5,"n":186,"targets":186,"coverage":0.7849462365591398,"area":545928,"width":675.084848662094,"raw":{"n":186,"targets":186,"coverage":0.7526881720430108,"area":475408,"width":641.4282017570501}},{"level":0.67,"n":186,"targets":186,"coverage":0.8064516129032258,"area":939156,"width":874.4211584384284,"raw":{"n":186,"targets":186,"coverage":0.8172043010752689,"area":838009,"width":850.4135398903021}},{"level":0.8,"n":186,"targets":186,"coverage":0.8333333333333334,"area":1354158,"width":1050.5808327499126,"raw":{"n":186,"targets":186,"coverage":0.8440860215053764,"area":1284464,"width":1049.2075762959919}},{"level":0.9,"n":186,"targets":186,"coverage":0.8978494623655914,"area":1987629,"width":1315.5685656680039,"raw":{"n":186,"targets":186,"coverage":0.8870967741935484,"area":1944186,"width":1295.4668284291845}},{"level":0.95,"n":186,"targets":186,"coverage":0.946236559139785,"area":3039836,"width":1701.2745557446715,"raw":{"n":186,"targets":186,"coverage":0.9086021505376344,"area":2711847,"width":1532.731209584012}}]}}},"trainingStorms":["SHANSHAN","YAGI"],"testStorms":["KONG-REY"]},"rule":{"window_h":12,"dwell_h":24,"grid_h":6,"speed_floor_kmh":7.842475933940574,"sector_back_deg":[247.5,337.5],"sector_north_edges_deg":[337.5,67.5]}};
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

function addPaperComparators(cases){
 const c=cases.find(c=>c.paperFigure&&c.issue===paperShowcase.issue);
 if(!c||c.paths.some(path=>path.protocol))return;
 const fixes=new Map(c.observations.map(o=>[Date.parse(o.time),o]));
 for(const path of paperShowcase.additions){
  if(c.paths.some(p=>p.id===path.id))continue;
  const points=path.points.map(p=>{
   const fix=fixes.get(Date.parse(p.time));
   return {...p,stormId:c.stormId,experiment:path.protocol,source:path.replay?
    '72 h frozen-model replay with archived issue-time observations':'UCAR ATCF A-deck',
    ...(fix?{truth:[fix.lat,fix.lon]}:{})};
  });
  c.paths.push({...path,points});
 }
}

function attachArchivedCone(c,path,point){
 delete point.calibratedCone;
 if(c.stormId!=='CHAMPI_2026'||c.mode==='imported')return;
 const entry=paperShowcase.cones[[c.experiment,c.issue,path.id].join('|')],node=entry?.nodes[point.forecastLead];
 if(!node||Date.parse(point.issuedAt)!==Date.parse(c.issue)||Date.parse(node.last)>=Date.parse(c.issue)||
    Math.abs(node.lat-point.lat)>1e-8||Math.abs(node.lon-point.lon)>1e-8||
    Date.parse(point.time)!==Date.parse(c.issue)+point.forecastLead*3600000)return;
 Object.defineProperty(point,'calibratedCone',{value:{...node,source:entry.source},configurable:true});
}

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

function episodeTracks(c){
 const issue=Date.parse(c.issue),end=Date.parse(c.validUntil);
 const actual=new Map(c.observations.filter(p=>Date.parse(p.time)<=end).map(p=>[Date.parse(p.time),p]));
 const prefix=new Map(issuedObservations(c).filter(p=>Date.parse(p.time)<=issue).map(p=>[Date.parse(p.time),p]));
 return {actual,models:c.paths.map(path=>({path,track:new Map([...prefix,
  ...issuedTrack(c,path.id).map(p=>[Date.parse(p.time),p])])}))};
}

function recurvatureOnset(track,issue,dwell=paperShowcase.rule.dwell_h){
 const rule=paperShowcase.rule;
 const hour=3600000,window=rule.window_h*hour,step=rule.grid_h*hour;
 const [west,north]=rule.sector_back_deg,[wrap,ne]=rule.sector_north_edges_deg;
 const span=dwell/rule.grid_h;
 for(const time of [...track.keys()].filter(t=>t>issue&&(t-issue)%step===0).sort((a,b)=>a-b)){
  const check=Array.from({length:span},(_,i)=>{
   const from=time-i*step,to=time+i*step;
   const back=trackMotion(track.get(from-window),track.get(from),rule.window_h);
   const ahead=trackMotion(track.get(to),track.get(to+window),rule.window_h);
   const degrees=motion=>(motion.bearing*180/Math.PI+360)%360;
   return back?.bearing!=null&&ahead?.bearing!=null&&degrees(back)>=west&&degrees(back)<north&&
    (degrees(ahead)>=wrap||degrees(ahead)<=ne)&&ahead.speed>=rule.speed_floor_kmh;
  });
  if(check.every(Boolean))return time;
 }
 return null;
}

function turnAt(track,time){
 const step=6*3600000;
 const incoming=trackMotion(track.get(time-2*step),track.get(time-step),6);
 const outgoing=trackMotion(track.get(time-step),track.get(time),6);
 return incoming?.bearing!=null&&outgoing?.bearing!=null?wrapAngle(outgoing.bearing-incoming.bearing):null;
}

function turningSummary(c,h){
 const issue=Date.parse(c.issue),time=issue+h*3600000,step=6*3600000;
 const {actual,models}=episodeTracks(c),fix=actual.get(time);
 const previous=actual.get(time-step),observed=trackMotion(previous,fix,6);
 const tangent=observed?.bearing!=null?geographicOffset(fix,previous)[1]+Math.PI:null;
 const onset=recurvatureOnset(actual,issue,12),angle=turnAt(actual,time),sustained=recurvatureOnset(actual,issue);
 const rows=models.map(({path,track})=>{
  const point=track.get(time),motion=trackMotion(track.get(time-step),point,6),turn=turnAt(track,time);
  const predictedOnset=recurvatureOnset(track,issue,12);
  const error=fix&&point&&tangent!=null?fieldCoordinates(fix,tangent,point):null;
  return {path,motion,turn,predictedOnset,lag:onset!=null&&predictedOnset!=null?(predictedOnset-onset)/3600000:null,error};
 });
 return {issue,h,observed,onset,angle,sustained,rows};
}

const modelLabel=path=>modelNames[path.id]??path.label;
const compassHeading=motion=>motion?.bearing==null?'—':deg(motion.bearing)+'° '+compass[directionIndex(motion.bearing)];
const signedAngle=angle=>angle==null?'—':Math.round(Math.abs(angle)*180/Math.PI)+'° '+(angle<0?'CCW':'CW');
const signedKm=value=>value==null?'—':(value>=0?'+':'−')+oneDecimal(Math.abs(value));

function commonModelStats(c,level,preset,strategy='existing'){
 const issue=Date.parse(c.issue),step=6*3600000;
 const {actual,models}=episodeTracks(c);
 const entries=models.map(({path,track})=>({path,track,data:forecastCone(c,path,'ellipse',level,preset,strategy)}));
 const byTime=entries.map(({data})=>new Map(data.points.map((p,i)=>[Date.parse(p.time),{p,region:data.regions[i]}])
  .filter(([time,{p}])=>time===issue+p.forecastLead*3600000&&Date.parse(p.issuedAt)===issue)));
 const times=[...(byTime[0]?.keys()??[])].filter(t=>actual.has(t)&&byTime.every(map=>map.has(t)));
 const headings=new Map(times.flatMap(t=>{
  const from=actual.get(t-step),to=actual.get(t);
  const actualMotion=trackMotion(from,to,6);
  const estimates=entries.map(e=>trackMotion(e.track.get(t-step),e.track.get(t),6));
  if(actualMotion?.bearing==null||estimates.some(m=>m?.bearing==null))return [];
  return [[t,estimates.map(m=>Math.abs(wrapAngle(m.bearing-actualMotion.bearing))*180/Math.PI)]];
 }));
 const regions=times.filter(t=>byTime.every(map=>map.get(t).region?.covered!=null));
 const mean=values=>values.length?values.reduce((sum,n)=>sum+n,0)/values.length:null;
 return {leads:times.map(t=>(t-issue)/3600000),headN:headings.size,regionN:regions.length,rows:entries.map(({path},i)=>({
  path,error:mean(times.map(t=>geographicOffset(byTime[i].get(t).p,actual.get(t))[0])),
  heading:mean([...headings.values()].map(h=>h[i])),hits:regions.filter(t=>byTime[i].get(t).region.covered).length,
  area:mean(regions.map(t=>byTime[i].get(t).region.area))
 }))};
}

function coneStudyChart(c,selected){
 const study=paperShowcase.adaptiveValidation;
 const strategy=$('coneStrategy').value||study?.strategy;
 const id=selected==='both'?'corrected':selected;
 const window=c.windowLead??72,h=[24,48,72].includes(window)?window:null;
 if(!c.paperFigure||!study||!h||!study.metrics[id]||$('regionShape').value!=='ellipse'||$('boundedCone').checked)
  return '<p class="mini muted">Held-out verification is available for unbounded Base and R-ICL ellipses in the 24, 48 and 72 h windows.</p>';
 const metrics=study.metrics[id][h][strategy];
 if(!metrics)return '';
 const row=metrics.find(row=>row.level===(+$('level').value||.67));
 const trade=$('coneChart').value==='area',x0=35,y0=117,w=247,height=91;
 const entries=metrics.flatMap(row=>[row,row.raw]).filter(row=>row.coverage!=null);
 const ceiling=trade?Math.max(1,...entries.map(row=>row.area))/0.94:1;
 const x=value=>x0+w*value,y=value=>y0-height*value/ceiling;
 const series=(raw,color)=>{
  const pts=metrics.flatMap(row=>{
   const r=raw?row.raw:row;
   return r.coverage==null?[]:[[row.level,r]];
  });
  return '<polyline fill="none" stroke="'+color+'" stroke-width="1.6" points="'+pts.map(([level,r])=>
   [x(trade?r.coverage:level),y(trade?r.area:r.coverage)].join(',')).join(' ')+'"/>'+
   pts.map(([level,r])=>'<circle cx="'+x(trade?r.coverage:level)+'" cy="'+y(trade?r.area:r.coverage)+'" r="3" fill="'+color+
    '"><title>'+percent(level)+' level · '+(100*r.coverage).toFixed(1)+'% observed · '+Math.round(r.area).toLocaleString('en-US')+
    ' km² · N='+r.n+'/'+r.targets+'</title></circle>').join('');
 };
 const ticks=[0,.25,.5,.75,1].map(t=>'<line x1="'+x(t)+'" x2="'+x(t)+'" y1="26" y2="117" stroke="#335162"/>'+
  '<text x="'+x(t)+'" y="130" text-anchor="middle">'+Math.round(t*100)+'%</text>').join('');
 const line=trade?'':'<path d="M35 117L282 26" fill="none" stroke="#577483" stroke-dasharray="3 4"/>';
 return '<svg viewBox="0 0 302 148" role="img" aria-label="'+(trade?'Coverage–area trade-off':'Held-out reliability diagram')+'"><g fill="#abc6d4" font-size="9">'+
  ticks+'<text x="36" y="14">'+(trade?'Mean area · up to '+Math.round(ceiling/1000).toLocaleString('en-US')+'k km²':'Empirical coverage')+'</text>'+
  '<text x="159" y="144" text-anchor="middle">'+(trade?'Empirical coverage':'Target level')+'</text></g>'+line+
  series(true,'#e4a971')+series(false,'#54daee')+'</svg><p class="mini muted">'+study.testStorms.join(', ')+' held out · +6–'+h+
  ' h · '+(id==='base'?'Base':'R-ICL')+' · <span style="color:#54daee">Conformalized</span> · <span style="color:#e4a971">Raw model</span>.</p>'+
  (row?.n?'<p class="mini muted">'+percent(row.level)+' target · '+(100*row.coverage).toFixed(1)+'% observed · N='+row.n+'/'+row.targets+'.</p>':'');
}

function turnDiscussion(summary){
 const {observed,onset,issue,h,rows}=summary;
 if(!h||observed?.bearing==null)return 'A matched six-hour observed heading is unavailable at this lead.';
 const heading='At +'+h+' h, the observed six-hour heading was '+compassHeading(observed)+'. ';
 const available=rows.filter(row=>row.motion?.bearing!=null);
 const models=available.map(row=>modelLabel(row.path)+' '+compassHeading(row.motion));
 const closest=available.reduce((best,row)=>!best||
  Math.abs(wrapAngle(row.motion.bearing-observed.bearing))<Math.abs(wrapAngle(best.motion.bearing-observed.bearing))?row:best,null);
 const lag=row=>row.lag===0?'matched the observed onset':row.lag==null?
  'did not resolve an onset in this window':Math.abs(row.lag)+' h '+(row.lag>0?'late':'early');
 const paired=rows.filter(row=>['base','corrected'].includes(row.path.id));
 return heading+(models.length?'Forecast headings were '+models.join(', ')+'. ':'Forecast headings are unavailable. ')+
  (closest?modelLabel(closest.path)+' had the smallest heading error at this lead. ':'')+
  (onset==null?'The archived window does not resolve the sustained observed turn.':
   'The 12 h dwell diagnostic detects the observed turn at +'+(onset-issue)/3600000+' h. '+
   paired.map(row=>modelLabel(row.path)+' '+lag(row)).join('. ')+'.');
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

function caseHeadingDiscussion(c,fallback){
 if(!c.paperFigure)return fallback;
 const tracks=['base','corrected'].map(id=>issuedTrack(c,id));
 const last=tracks[1].at(-1);
 if(!last)return fallback;
 const motions=tracks.map(track=>trackMotion(track.find(p=>p.forecastLead===last.forecastLead-6),
  track.find(p=>p.forecastLead===last.forecastLead),6));
 if(motions.some(m=>m?.bearing==null))return fallback;
 const phase='In the six hours ending at +'+last.forecastLead+' h, ';
 return phase+'Base heads '+compassHeading(motions[0])+' and R-ICL heads '+compassHeading(motions[1])+'.';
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
  tendency:caseHeadingDiscussion(c,tendency),uncertainty,refinement:refinementText(correction),correction,chart:directionalOutlook(origin,lead(chartLead)),origin};
}

function forecastHighlights(c){
 if(c.paperFigure){
  const paths=['base','corrected'].map(id=>c.paths.find(path=>path.id===id));
  const report=ForecastViews.performance([c],c.storm,'fixed',c.issue);
  const aligned=paths.map(path=>new Map(path.points.filter(p=>p.truth).map(p=>
   [p.time,p.regions?.find(r=>r.method==='EllipseCP'&&Math.abs(r.level-.9)<1e-8)])));
  const shared=[...aligned[0].keys()].filter(t=>aligned.every(map=>map.get(t)));
  if(!report.n||!shared.length)return null;
  const [first,second]=aligned.map(map=>shared.map(t=>map.get(t)));
  const total=rows=>rows.reduce((sum,row)=>sum+row.area,0),coverage=rows=>rows.filter(r=>r.covered).length/shared.length;
  return {scope:'Paper issue · +6–'+report.leads.at(-1).lead+' h',metric:'90% EllipseCP · '+shared.length+' paired regions',
   n:report.n,error:report.reduction,area:100*(1-total(second)/total(first)),
   baseCoverage:coverage(first),coverage:coverage(second)};
 }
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
  $('showFeatured').onclick=()=>this.ui.navigate('reference');
  $('insightsLink').onclick=()=>this.ui.openDesk('insights');
  $('fullBenchmark').onclick=()=>this.ui.showPerformance();
  $('caseComparisonRows').onclick=event=>{
   const model=event.target.closest('[data-cone-model]')?.dataset.coneModel;
   if(model)this.ui.selectCone(model);
  };
 }
 update(c,point,force=false){
  const leadOptions=[6,12,24].filter(h=>issuedTrack(c,'corrected').some(p=>p.forecastLead===h));
  const select=$('directionLead'),lead=leadOptions.includes(this.chartLead)?this.chartLead:leadOptions.at(-1);
  const key=[c.stormId,c.experiment,c.issue,c.windowLead,point?.h,lead,$('correctionLens').checked,this.ui.desk,
   $('level').value,$('boundedCone').checked,$('maximumRadius').value].join('|');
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
  $('caseKind').textContent=c.paperFigure?'Paper case · Taiwan recurvature':c.showcase?'Selected archive example':c.replay?'Across-issue diagnostic':'Archived forecast';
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
  $('showFeatured').hidden=c.paperFigure||c.storm!=='CHAMPI';
  $('featuredNote').textContent=c.showcase?'Selected retrospectively for lower error and smaller regions. Full Benchmark includes all issues.':'';
  const report=forecastHighlights(c);
  $('researchFigures').innerHTML=report?[
   [oneDecimal(Math.abs(report.error))+'%',report.error>=0?'lower mean error':'higher mean error'],
   [oneDecimal(Math.abs(report.area))+'%',report.area>=0?'smaller region area':'larger region area'],
   [(100*report.coverage).toFixed(1)+'%','R-ICL empirical coverage'],[report.n,'paired forecast positions']
  ].map(([value,label])=>'<div><strong>'+value+'</strong><span>'+label+'</span></div>').join(''):'<p class="muted">No published paired summary for this case.</p>';
  $('researchScope').textContent=report?report.scope+' · '+report.metric+' · Base coverage '+(100*report.baseCoverage).toFixed(1)+'%.':'';
  if(this.ui.desk==='insights')this.renderCaseComparison(c,point?.h??0);
 }
 renderCaseComparison(c,h){
  const level=+this.ui.uncertaintyLevelsByView?.cone||.67,preset=$('boundedCone').checked?$('maximumRadius').value:null;
  const strategy=$('coneStrategy').value||'existing';
  const key=[level,preset,strategy].join('|');
  if(this.comparisonCase!==c||this.comparisonKey!==key){
   this.comparisonCase=c;this.comparisonKey=key;
   const scope=$('caseComparisonScope'),body=$('caseComparisonRows');
   if(c.replay){
    scope.textContent='Open a single issued forecast to compare models at common valid times.';
    body.replaceChildren();
   }else{
    const result=commonModelStats(c,level,preset,strategy);
    const number=(value,places=1)=>value==null?'—':value.toLocaleString('en-US',{maximumFractionDigits:places,minimumFractionDigits:places});
    scope.textContent='Issued '+utcLabel(c.issue)+' · '+result.leads.length+' common verifying targets'+
     (result.leads.length?' at +'+result.leads.join(', +')+' h':'')+
     ' · Heading N='+result.headN+' · '+percent(level)+' ellipse coverage and area N='+result.regionN+'.';
    body.innerHTML=result.rows.map(row=>{
     const {path}=row,available=path.points.some(p=>p.probability||p.calibratedCone);
     const name=safeText(modelLabel(path));
     const label=available?'<button type="button" data-cone-model="'+safeText(path.id)+'" title="Show forecast cone">'+name+'</button>':name;
     return '<tr><th scope="row">'+label+'</th><td>'+number(row.error)+'</td><td>'+number(row.heading)+'</td>'+
      '<td>'+(result.regionN?row.hits+'/'+result.regionN:'—')+'</td><td>'+number(row.area,0)+'</td><td>'+result.leads.length+'</td></tr>';
    }).join('');
   }
   $('caseNotesSource').textContent=c.paperFigure?'Paper coordinates are unchanged. CMC and UKM are archived ATCF guidance. Chronos and Moirai are same-origin frozen-model replays. Same-issue NGX guidance is unavailable.':
    c.experiment==='direct_vector_feedback_v1'?'The later archive has a matched +6 h fix. Subsequent leads have no verifying observation. Cone calibration uses earlier historical errors.':'';
  }
  $('turnVerification').hidden=!c.paperFigure;
  if(!c.paperFigure)return;
  const summary=turningSummary(c,h),lag=value=>value==null?'—':(value>0?'+':'')+value+' h';
  $('caseVerification').textContent=turnDiscussion(summary)+' '+refinementText(correctionAt(c,h));
  $('turnRows').innerHTML='<tr><th scope="row">Observed</th><td>'+compassHeading(summary.observed)+'</td><td>'+signedAngle(summary.angle)+'</td><td>—</td><td>—</td></tr>'+
   summary.rows.map(row=>'<tr><th scope="row">'+safeText(modelLabel(row.path))+'</th><td>'+compassHeading(row.motion)+'</td><td>'+
    signedAngle(row.turn)+'</td><td>'+lag(row.lag)+'</td><td>'+signedKm(row.error?.[0])+' / '+signedKm(row.error?.[1])+'</td></tr>').join('');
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
 for(const c of cases.filter(c=>c.mode==='paper'&&!c.replay))for(const path of c.paths.filter(p=>Object.hasOwn(modelNames,p.id))){
  path.points.forEach((p,i)=>paperBearings.set(key(p,path.id),{bearing:localBearing(path.points,i),geometry:forecastMotion(path,c.forecastOrigin,i)}));
 }
 for(const c of cases){
  if(c.replay)continue;
  for(const path of c.paths)path.points.forEach((p,i)=>{
   // Strip derived metadata in imports, then derive it only for a compatible predictor.
   delete p.probability;
   attachArchivedCone(c,path,p);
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
   const stream=[c.stormId,c.experiment,c.mode,c.retrospectiveReplay,path.id].join('|');
   const rows=earlier.get(stream)??(paper&&c.storm==='CHAMPI'?
    (paperShowcase.earlyErrors[path.id]??[]).map(([time,lead,a,b])=>
     ({time,valid:time,lead,offset:[a,b],error:Math.hypot(a,b),replayCalibration:true})):[]);
   for(const p of path.points){
    const info=p.probability;
    if(!info)continue;
    info.coneRecent=recentConeError(rows.filter(r=>!r.replayCalibration),cutoff,p.forecastLead);
    if(paper){
     const historical=paperShowcase.adaptiveContext[path.id+':'+p.forecastLead]??[];
     const local=rows.filter(r=>r.lead===p.forecastLead&&r.time<cutoff&&r.offset);
     info.stormConeContext={local,historical};
     info.axisFactors=recentAxisFactors(rows,cutoff,p.forecastLead,library,path.id);
    }
    if(paper)paperRecent.set(key(p,path.id),info.coneRecent);
    const valid=Date.parse(p.time),fix=fixes.get(valid),time=Date.parse(fix?.availableAt??(paper?fix?.time:null));
    const issued=paper||c.retrospectiveReplay?cutoff:Date.parse(c.generatedAt);
    if(time>=valid&&issued<valid)rows.push({time,valid,lead:p.forecastLead,error:geographicOffset(p,fix)[0],
     offset:paper?fieldCoordinates(p,info.bearing,fix).slice(0,2):null});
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
  const preset=$('boundedCone').checked?$('maximumRadius').value:null;
  const strategy=$('coneStrategy').value||'existing',raw=$('coneSource').value==='raw';
  const nested=$('coneOverlay').value==='nested'&&app.ui.desk==='uncertainty';
  const visual=[];
  for(const path of c.paths){
   const id=path.id;
   if((model==='both'?!Object.hasOwn(modelNames,id):id!==model)||!app.ui.visible.has(id))continue;
   const data=forecastCone(c,path,mode,level,preset,strategy,raw);
   const geometry=meshForecastCone(data,c.forecastOrigin);
   this.cones.push({id,data,geometry});
   const levels=nested&&id!=='base'?[...new Set([.5,.67,.9,level])].sort((a,b)=>b-a):[level];
   for(const layer of levels){
    const entry=layer===level?data:forecastCone(c,path,mode,layer,preset,strategy,raw);
    const shape=layer===level?geometry:meshForecastCone(entry,c.forecastOrigin);
    if(shape)visual.push({id,data:entry,geometry:shape,level:layer});
   }
  }
  const primary=this.cones.find(cone=>cone.id==='corrected'&&cone.geometry)||this.cones.find(cone=>cone.geometry)||visual[0];
  for(const {id,data,geometry,level:layer} of visual){
   const color=app.ui.colors[id],secondary=id!==primary.id;
   const buffer=values=>new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(values,3));
   if(!secondary){
    const fill=new THREE.Mesh(buffer(geometry.fill),new THREE.MeshBasicMaterial({
     color,transparent:true,opacity:nested?.09:.2,side:THREE.DoubleSide,depthWrite:false
    }));
    fill.renderOrder=4;this.group.add(fill);
   }
   // One boundary mesh; an amber comparison boundary keeps the cyan fill legible.
   const style={color,transparent:true,opacity:secondary?.83:nested&&layer!==level?.63:.97,depthWrite:false};
   const material=secondary?new THREE.LineDashedMaterial({...style,dashSize:.004,gapSize:.0028}):new THREE.LineBasicMaterial(style);
   const border=new THREE.LineSegments(buffer(geometry.outline),material);
   border.computeLineDistances();border.renderOrder=6;this.group.add(border);
   if(nested&&visual.length>1&&!secondary){
    const label=document.createElement('div');label.className='field-label cone-lead';
    label.textContent=percent(layer);$('fieldLabels').append(label);
    this.labels.push({node:label,points:geometry.bounds,level:layer});
   }
   if(layer===level&&mode==='ellipse'&&$('localEllipses').checked)for(const region of data.regions.filter(r=>r.radial)){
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
   key.textContent=primary?(primary.data.partial?'Partial Forecast Cone':coneModes[mode])+' · '+percent(primary.level??level)+(raw?' model level':mode==='corridorCone'?' cross-track only':' pointwise · cyclone center')+
    (this.cones.filter(cone=>cone.geometry).length>1?' · Base dashed':' · '+(modelNames[primary.id]??primary.id)):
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
 if(!c.paperFigure||app.ui.desk==='uncertainty')for(const entry of cones)vectors.push(...(entry.geometry?.bounds??[]));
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
class DataAdapter{static normalize(cases){if(!Array.isArray(cases)){let d=cases;if(d.paths){cases=[d];return this.normalize(cases)}cases=[{storm:d.storm.name,issue:d.storm.issueTime,branch:'Imported research data',observations:d.observations||[],paths:Object.entries(Object.groupBy?Object.groupBy(d.forecasts,p=>p.model):d.forecasts.reduce((a,p)=>((a[p.model]??=[]).push(p),a),{})).map(([id,ps])=>({id:id==='tabpfn_baseline'?'base':id==='residual_corrected'?'corrected':id,label:id,points:ps.map(p=>({...p,h:p.horizonHours,regions:p.conformalRegion?[{...p.conformalRegion}]:[]}))}))}]}for(let c of cases){c.mode??='paper';c.experiment??='imported';c.stormId??=c.storm;c.branch??='Imported local experiment';if(!c.storm||!Number.isFinite(Date.parse(c.issue)))throw Error('Invalid storm or issue time');for(let path of c.paths){path.points.sort((a,b)=>a.h-b.h);for(let p of path.points){p.time??=new Date(Date.parse(c.issue)+p.h*3600000).toISOString();p.issuedAt??=c.issue;p.forecastLead??=p.h;if(!Number.isFinite(p.lat)||Math.abs(p.lat)>90||!Number.isFinite(p.lon)||!Number.isFinite(p.h)||p.h<0)throw Error('Invalid coordinates or horizon');if(p.lon< -180||p.lon>=180)p.lon=((p.lon+180)%360+360)%360-180;for(let q of p.regions||[]){if(!Number.isFinite(q.level)||q.level<=0||q.level>=1)throw Error('Region level must be between 0 and 1');if(q.polygon){if(q.polygon.length<3||q.polygon.some(v=>v.length!==2||!v.every(Number.isFinite)||Math.abs(v[1])>90))throw Error('Invalid region polygon');continue;}if(q.semiMajorKm){let t=(90-(q.bearingDegrees||0))*Math.PI/180,a=q.semiMajorKm,b=q.semiMinorKm;q.sigma=[a*a*Math.cos(t)**2+b*b*Math.sin(t)**2,(a*a-b*b)*Math.cos(t)*Math.sin(t),a*a*Math.sin(t)**2+b*b*Math.cos(t)**2];q.hi=1;q.lo=0}if(!q.sigma||q.sigma[0]<=0||q.sigma[0]*q.sigma[2]-q.sigma[1]**2<=0)throw Error('Region covariance must be positive definite')}}}c.observations=(c.observations||[]).map(o=>({...o,time:o.time||o.valid_at_utc})).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));for(let path of c.paths)for(let p of path.points){if(!p.truth){let t=Date.parse(p.time||c.issue)+(!p.time?p.h*3600000:0),o=c.observations.find(o=>Date.parse(o.time)===t);if(o)p.truth=[o.lat,o.lon]}}c.validFrom??=c.paths.flatMap(p=>p.points.map(p=>p.time)).sort()[0];c.validUntil??=c.paths.flatMap(p=>p.points.map(p=>p.time)).sort().at(-1);c.observedFrom??=c.observations[0]?.time||'Unavailable';c.observedUntil??=c.observations.at(-1)?.time||'Unavailable';}return cases}}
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
  this.openDesk('uncertainty');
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
 $('modelMode').onclick=()=>this.openDesk('insights');
 $('archivedFeatured').onclick=()=>this.openResearchArchive('showcase');
 $('archivedLater').onclick=()=>this.openResearchArchive('later');
 $('casePreset').onchange=()=>this.navigate($('casePreset').value);
 $('performanceBack').onclick=() =>this.showPerformance();$('performancePath').onclick=()=>this.openDesk('forecast');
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
 $('coneStrategy').value=paperShowcase.adaptiveValidation?.strategy??'hybrid';
 for(const id of ['coneStrategy','coneOverlay','coneSource'])$(id).onchange=()=>app.changed(false);
 $('coneChart').onchange=()=>$('coneChartPlot').innerHTML=coneStudyChart(app.current,$('regionModel').value);
 $('regionModel').oninput=()=>{const model=$('regionModel').value;if(model==='both'){this.visible.add('base');this.visible.add('corrected')}else this.visible.add(model);app.changed(false);if(isCone($('regionShape').value))app.frame()};
 $('returnToCone').onclick=()=>this.changeUncertainty(this.coneMode||'ellipse');
 $('boundedCone').oninput=()=>{app.changed(false);app.frame()};
 for(const id of ['maximumRadius','level'])$(id).oninput=()=>{
  if(id==='level')this.uncertaintyLevelsByView[isCone($('regionShape').value)?'cone':'local']=$('level').value;
  app.changed();
  if(isCone($('regionShape').value))app.frame();
 };
 for(const id of ['regions','probabilityLabels','showSamples','localEllipses','errorLinks'])$(id).oninput=()=>app.changed(false);
 $('focusField').onclick=()=>this.focusUncertainty();
 this.view='reference';this.visible=new Set(['observed','base','corrected']);this.colors={...COL};this.labels=[];for(let [name,lat,lon] of [['TAIWAN',23.7,121],['PHILIPPINES',13,122],['JAPAN',36,137],['CHINA',29,112],['HONG KONG',22.3,114.2],['PHILIPPINE SEA',20,134]]){let el=document.createElement('div');el.className='geo-label';el.textContent=name;document.body.append(el);this.labels.push({el,v:GeoProjection.v(lat,lon,1.005)})}for(let b of document.querySelectorAll('[data-view]'))b.onclick=()=>{this.setView(b.dataset.view)};$('resetView').onclick=()=>app.frame();$('analysis').onclick=()=>this.openDesk('insights');$('explore').onclick=()=>this.openDesk('forecast');$('compare').onclick=()=>{for(let p of app.current.paths)this.visible.add(p.id);app.changed();$('metrics').classList.add('show')};$('closeMetrics').onclick=()=>$('metrics').classList.remove('show');$('windRadii').onchange=()=>app.changed();$('observed').onchange=e=>{e.target.checked?this.visible.add('observed'):this.visible.delete('observed');app.changed()};$('stormSelect').onchange=()=>this.navigate(this.view==='cycles'?'cycles':this.defaultView($('stormSelect').value));$('experimentMode').onchange=()=>this.navigate($('experimentMode').value==='paper'?'rolling':'models');for(const button of document.querySelectorAll('[data-case-view]'))button.onclick=()=>this.navigate(button.dataset.caseView);$('hideEvidence').onclick=()=>{$('evidencePlot').hidden=!$('evidencePlot').hidden;$('evidenceNote').hidden=$('evidencePlot').hidden;$('hideEvidence').textContent=$('evidencePlot').hidden?'Show chart':'Hide chart'};for(const id of ['smoothPaths','connectRolling','fullContext'])$(id).onchange=()=>{app.track.load(app.current,this.colors);app.changed();app.frame()};$('experimentSelect').onchange=()=>this.issues('experiment');$('rollingLead').onchange=()=>{this.performanceLead=+$('rollingLead').value;this.issues('lead')};$('prevCycle').onclick=()=>this.cycle(-1);$('nextCycle').onclick=()=>this.cycle(1);$('tour').onclick=()=>{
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
 return storm==='CHAMPI'?'reference':'showcase';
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
 $('caseInsights').hidden=desk!=='insights';
 $('deskTitle').textContent=desk==='uncertainty'?'Uncertainty':desk==='models'||desk==='insights'?'Model Insights':'Forecast';
 const primary={forecast:'path',performance:'performance',models:'performance',insights:'performance',uncertainty:'uncertainty',methodology:'methodology'}[desk];
 for(const button of document.querySelectorAll('[data-primary-view]')){
  const active=button.dataset.primaryView===primary||desk==='models'&&button.dataset.primaryView==='models';
  button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
 }
}
closeDeskPanels(){
 this.performanceOpen=false;
 document.body.classList.remove('performanceMode');$('performancePanel').hidden=true;
}
openDesk(desk){
 this.closeDeskPanels();
 this.setDesk(desk);
 app.timeline.play=false;app.timeline.render();app.touring=false;
 app.changed(false);
}
openResearchArchive(view){
 $('stormSelect').value='CHAMPI';
 this.setDesk(view==='later'?'insights':'forecast');
 this.navigate(view);
 if(view==='later')this.openDesk('insights');
}
selectCone(id,h){
 if(h!=null){app.timeline.h=h;app.timeline.play=false;app.timeline.render()}
 this.closeDeskPanels();
 this.setDesk('uncertainty');
 this.visible.add(id);
 $('regionModel').value=id;
 this.overviewModel=null;
 this.changeUncertainty(this.coneMode||'ellipse');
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
 const preset=$('casePreset');preset.hidden=c.storm==='CHAMPI';$('paperCaseName').hidden=!preset.hidden;
 $('paperCaseName').textContent=c.paperFigure?'Paper case · 21 Oct, 12 UTC':c.showcase?'Research archive · 23 Oct, 00 UTC':'Archived issue · '+utcLabel(c.issue);
 for(const option of preset.options)if(option.value==='reference')option.disabled=c.storm!=='CHAMPI';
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
 $('archivedFeatured').hidden=$('archivedLater').hidden=storm!=='CHAMPI';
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
 if(select.options.length){if(['models','later'].includes(view)||app.cases[+select.value].paperFigure)for(const path of app.cases[+select.value].paths)this.visible.add(path.id);app.load(+select.value)}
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
 const available=c.paths.some(path=>path.points.some(p=>p.probability||p.calibratedCone));
 const overview=isCone($('regionShape').value);
 const model=$('regionModel'),prior=model.value;
 model.replaceChildren();
 for(const [id,name] of [['corrected','R-ICL only'],['base','Base only'],['both','Base vs R-ICL']])model.add(new Option(name,id));
 for(const path of c.paths.filter(p=>!Object.hasOwn(modelNames,p.id)))model.add(new Option(this.label(path),path.id));
 model.value=[...model.options].some(o=>o.value===prior)?prior:'corrected';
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
 $('coneLevelLabel').textContent=overview&&$('coneSource').value==='raw'?'Fitted quantile':'Coverage';
 for(const id of ['coneStrategyControl','coneOverlayControl','coneSourceControl','coneStudy'])$(id).hidden=!overview;
 $('coneStrategyControl').hidden=!overview||!c.paperFigure||!['base','corrected','both'].includes($('regionModel').value);
 $('focusField').textContent=overview?'Focus cone':'Focus field';
 if(!$('regions').checked){target.textContent='Uncertainty hidden.';return}
 if(overview){this.coneReadout(c,target,level,h);return}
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
coneReadout(c,target,level,h){
 const corridor=$('regionShape').value==='corridorCone',raw=$('coneSource').value==='raw';
 $('regionNote').textContent=raw?'Raw regions use quantiles of fitting residual scores. Empirical verification is shown separately.':corridor?
  'The corridor uses calibrated cross-track intervals at each valid time. It shows lateral displacement from the issued track. Along-track position and speed errors are outside this coverage definition.':
  'Each six-hour region uses earlier errors. Ellipse scales adapt to forecast motion and available recent errors when supported by training. The cone covers the cyclone center at individual valid times. Wind and rain hazards may extend beyond it.';
 if(c.replay){target.textContent='A cone needs one forecast issue. Open Path forecast or a single rolling cycle.';return}
 const models=app.region.cones??[];
 $('coneChartPlot').innerHTML=coneStudyChart(c,$('regionModel').value);
 if(!models.length){target.textContent='Select a visible forecast model.';return}
 const paired=coneComparison(models.map(entry=>entry.data));
 const context=document.createElement('p');context.className='mini muted';
 context.textContent=c.issue.slice(5,16).replace('T',' ')+' UTC · '+percent(level)+(raw?' fitted score quantile. ':corridor?' cross-track target. ':' pointwise target. ')+(models.length>1?
  'Comparison uses shared leads and verifying positions.':'Select a forecast dot for local uncertainty.');
 target.append(context);
 const km=x=>x==null?'—':Math.round(x).toLocaleString('en-US')+' km';
 const area=x=>x==null?'—':formatFanArea(x);
 for(const [i,{id,data}] of models.entries()){
  const q=paired[i],box=document.createElement('article');box.className='field-result';
  const title=document.createElement('strong');title.textContent=this.label(c.paths.find(path=>path.id===id));title.style.color=app.ui.colors[id];box.append(title);
  const forecast=h==null?null:data.regions[data.points.findIndex(p=>p.h===h)];
  const note=document.createElement('p');note.className='mini muted';
  note.textContent=(forecast?.source??'')+(forecast?.point?.calibratedCone&&id.startsWith('ATCF:')?
   ' · Region calibrated by TYPHOON LAB from archived model guidance.':'');box.append(note);
  if(data.reason){const note=document.createElement('p');note.className='bad';note.textContent=data.reason;box.append(note)}
  const stats=document.createElement('dl');
  for(const [name,value] of [
   [raw?'Fitted score quantile':'Nominal pointwise target',percent(level)],
  ['Calibration N · selected lead',forecast?.raw?'—':forecast?.n??'—'],
   ['Mature same-storm N · selected lead',forecast?.localN??'—'],
   ['Selected lead AT / CT axes',forecast?.at!=null?km(forecast.at)+' / '+km(forecast.ct):'—'],
   ['Selected lead region area',area(forecast?.area)],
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
}app.region.clearHover();let {p,id}=hit.object.userData,text=`${id==='corrected'?'TabPFN · R-ICL':id==='base'?'TabPFN Base':id} · +${p.forecastLead??p.h??0} h\n${p.issuedAt?'Issued '+p.issuedAt+'\n':''}${p.lat.toFixed(3)}° N, ${p.lon.toFixed(3)}° E\n${p.time||p.valid_at_utc||''}`;let tip=$('tooltip');tip.textContent=text;tip.style.whiteSpace='pre-line';tip.style.display='block';tip.style.left=Math.min(innerWidth-270,e.clientX+14)+'px';tip.style.top=Math.min(innerHeight-110,e.clientY+14)+'px';if(click){if(id!=='observed'){if(Object.hasOwn(modelNames,id))this.inspectForecastNode(p,id);else this.selectCone(id,p.h)}$('detail').textContent=text;$('detail').style.whiteSpace='pre-line'}}update(){let camera=app.manager.camera;const c=app.current,point=app.currentPosition,base=c.paths.find(p=>p.id==='base')?.points.find(p=>p.time===point?.time),truth=c.observations.find(o=>o.time===point?.time),origin=c.replay?null:c.forecastOrigin;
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
class Application{async init(){await stage(0,'Loading forecast archive');const [cases,coast,probability]=await Promise.all([loadArchiveAsset('forecasts.json'),loadArchiveAsset('coastline.json'),loadArchiveAsset('probability-field-924bb7f11a80.json')]);this.probabilityLibrary=probability;this.cases=ForecastViews.rollingViews(DataAdapter.normalize(cases));this.cases.push(...DataAdapter.normalize(this.probabilityLibrary.rollingCycles??[]));addPaperComparators(this.cases);attachProbabilityFields(this.cases,this.probabilityLibrary);await stage(1,'Building WebGL scene');this.manager=new SceneManager();await stage(2,'Generating ocean, land and atmosphere');this.earth=new EarthRenderer(this.manager.scene,coast);this.atmosphere=new AtmosphereRenderer(this.manager.scene);this.weather=new WeatherEffects(this.manager.scene);await stage(3,'Preparing storm and forecast geometry');this.storm=new TyphoonSystem(this.manager.scene);this.track=new TrackRenderer(this.manager.scene);this.region=new ConformalRegionRenderer(this.manager.scene);this.windRegion=new WindRadiusRenderer(this.manager.scene);this.camera=new CameraController(this.manager);this.timeline=new TimelineController();await stage(4,'Connecting scientific controls');this.ui=new UIController();this.ui.populate();await stage(5,'Compiling procedural materials');this.manager.renderer.compile(this.manager.scene,this.manager.camera);this.elapsed=0;this.intro=false;$('introSkip').style.display='none';this.frame();this.manager.start();await stage(6,'Ready');$('loading').style.display='none';window.typhoonLab={app:this,GeoProjection,DataAdapter};}focus(){let pts=this.current.paths.filter(p=>['base','corrected'].includes(p.id)).flatMap(p=>p.points);let vec=pts.reduce((s,p)=>s.add(GeoProjection.v(p.lat,p.lon)),new THREE.Vector3()).normalize();return{lat:Math.asin(vec.y)*180/Math.PI,lon:Math.atan2(-vec.z,vec.x)*180/Math.PI}}load(i){
 const initial=!this.currentSource;
 this.currentSource=this.cases[i];const raw=this.currentSource,picker=$('forecastWindow'),previous=initial&&raw.showcase?'48':picker.value||'all';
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
  $('regionShape').value,$('regions').checked,$('probabilityLabels').value,$('showSamples').checked,$('localEllipses').checked,
  $('coneStrategy').value,$('coneOverlay').value,$('coneSource').value,this.ui.desk==='uncertainty',...this.ui.visible].join('|');
 if(key!==this.regionKey){
  this.region.load(this.current,+$('level').value,h,$('regionModel').value,.62);
  this.regionKey=key;this.readoutKey=null;
 }
 const readout=[key,h].join('|');
 if(readout!==this.readoutKey){this.readoutKey=readout;this.ui.uncertaintyReadout(this.current,h)}
 if(metrics)this.ui.metrics();
 const path=this.current.paths.find(p=>p.id==='corrected')||this.current.paths[0],ps=path.points;
 const selected=ps.filter(p=>p.h<=this.timeline.h+.001).at(-1),p=selected||(!this.current.replay?this.current.forecastOrigin:null)||ps[0];
 this.currentPosition=p;this.currentForecast=selected;
 this.ui.dashboard?.update(this.current,selected);
 this.track.guide(this.current,h,this.ui.visible,$('correctionLens').checked);
 const displayedRegion=overview?this.region.cones?.find(cone=>cone.geometry):this.region.fields?.[0];
 $('legendRegion').hidden=!$('regions').checked||!displayedRegion;
 $('legendRegionText').textContent=overview?
  percent(+$('level').value)+($('coneSource').value==='raw'?' model region':$('regionShape').value==='corridorCone'?' cross-track':' pointwise cone')+
  (displayedRegion?.data?.partial?' · partial':''):'Centre uncertainty';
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

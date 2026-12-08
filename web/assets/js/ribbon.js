// Liquid-chrome art in WebGL, one canvas per <div class="art" data-art="…">.
//   strands: chrome ribbons that leave one bundle on the left and fan out (the hero)
//   streaks: thin light on dark, travelling along curves (dark sections)
//   vortex:  soft silk turning around a point (light sections)
// Draws only while on screen; one still frame when the reader prefers less motion. The pointer moves the light.
const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG = `precision highp float;
uniform vec2 R;uniform float T;uniform vec2 M;uniform float MODE;
const float PI=3.14159265;
float fan(float x){return smoothstep(.12,1.05,x);}
float lineY(float i,float x,float n){
  float k=i/(n-1.)-.5,f=fan(x);
  return .36+.30*f+k*1.15*f*f+.055*sin(x*2.3+T*.22+i*1.7)*f+.02*sin(x*5.3-T*.31+i*2.3);
}
float widthOf(float i,float x){return (.050+.014*sin(i*3.1+x*2.7+T*.1))*(1.15-.35*fan(x));}
vec3 chrome(float s,float slope,float x,float i){
  vec2 t=normalize(vec2(1.,slope)),nn=vec2(-t.y,t.x);
  vec3 n=vec3(nn*s,sqrt(max(0.,1.-s*s)));
  vec3 r=reflect(vec3(0.,0.,-1.),n);
  float g=r.y*.85+r.x*.25+(M.y-.5)*.35+(M.x-.5)*.1;
  float b=mix(.30,.98,smoothstep(-.95,.65,g));
  b-=.30*exp(-pow((g+.12)*4.5,2.));
  b+=.22*exp(-pow((g-.58)*8.,2.));
  vec3 c=mix(vec3(.47,.48,.60),vec3(.98,.98,1.),clamp(b,0.,1.));
  vec3 film=.5+.5*cos(2.*PI*(vec3(0.,.33,.67)+s*1.6+x*.8+T*.04));
  float m=smoothstep(.55,.97,abs(s))*pow(.5+.5*sin(x*5.5+i*2.4-T*.35),5.);
  c=mix(c,film*.6+.42,m*.32);
  c*=mix(1.,.62,smoothstep(.90,1.,abs(s)));
  c+=vec3(.9,.55,.6)*.12*exp(-pow((abs(s)-.86)*30.,2.));
  return c;
}
void main(){
  vec2 p=gl_FragCoord.xy/R;float a=R.x/R.y,aa=1.6/R.y;
  vec3 col=vec3(0.);float al=0.;
  if(MODE<.5){ // strands
    const float N=5.;
    for(float i=0.;i<N;i++){
      float x=p.x,y=lineY(i,x,N),dy=(lineY(i,x+.001,N)-y)/.001/a;
      float d=(p.y-y)/sqrt(1.+dy*dy),w=widthOf(i,x);
      float sh=.16*smoothstep(w*1.9,w*.7,abs(d+.012))*(1.-al*.5);
      col*=1.-sh;al=al+sh*(1.-al);
      float cov=smoothstep(w+aa,w-aa,abs(d));
      if(cov>0.){vec3 c=chrome(clamp(d/w,-1.,1.),dy,x,i);col=c*cov+col*(1.-cov);al=cov+al*(1.-cov);}
    }
  }else if(MODE<1.5){ // streaks
    const float N=9.;
    for(float i=0.;i<N;i++){
      float x=p.x,k=i/(N-1.)-.5;
      float y=.5+k*1.6*(x-.5)*(x-.5)*4.*sign(x-.5+.0001)*.5+k*.35+.06*sin(x*3.+T*.2+i);
      float y2=.5+k*1.6*(x+.001-.5)*(x+.001-.5)*4.*sign(x+.001-.5)*.5+k*.35+.06*sin((x+.001)*3.+T*.2+i);
      float dy=(y2-y)/.001/a,d=abs(p.y-y)/sqrt(1.+dy*dy);
      float hot=pow(.5+.5*sin(x*2.6-T*.5+i*2.1),8.),w=.0012+.010*hot;
      float g=exp(-d/w)*(.15+.85*hot);
      vec3 c=mix(vec3(.55,.62,.75),vec3(1.,.96,.9),hot);
      c+=vec3(.25,-.05,-.2)*exp(-abs(d-.004)/w)*hot;
      col+=c*g*.9;al+=g*.9;
    }
    al=clamp(al,0.,1.);
  }else{ // vortex
    vec2 c=vec2(.64*a,.5)+(M-.5)*.04,q=vec2(p.x*a,p.y)-c;
    float r=length(q),th=atan(q.y,q.x);
    for(float i=0.;i<6.;i++){
      float ti=i*1.0472+2.4*log(r+.04)-T*.10;
      float df=mod(th-ti+PI,2.*PI)-PI,d=df*r,w=.035+.22*r;
      float s=clamp(d/w,-1.,1.),sh=exp(-pow(d/w,2.)*2.2);
      float lit=.55+.45*sqrt(max(0.,1.-s*s))-.25*s;
      float fade=smoothstep(.02,.2,r)*(1.-smoothstep(.55,1.15,r));
      vec2 e=min(p,1.-p);float edge=smoothstep(0.,.18,e.x)*smoothstep(0.,.12,e.y);float cov=sh*fade*.6*edge;
      vec3 cc=mix(vec3(.60,.62,.66),vec3(.99),clamp(lit,0.,1.));
      col=cc*cov+col*(1.-cov);al=cov+al*(1.-cov);
    }
  }
  gl_FragColor=vec4(col,al);
}`;

// The hero: two linked chrome rings, raymarched in real 3D. One mirror chrome, one iridescent pearl: two locks, two kinds of maths.
// A studio of soft boxes is reflected in them; they cast a soft shadow on an unseen floor. O = where they sit (x, y) and how big.
const FRAG_RINGS = `precision highp float;
uniform vec2 R;uniform float T;uniform vec2 M;uniform vec3 O;uniform float IN;
const float PI=3.14159265;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float ring(vec3 p,float r,vec2 b,float k){vec2 q=vec2(length(p.xz)-r,p.y);vec2 d=abs(q)-b+k;return length(max(d,0.))+min(max(d.x,d.y),0.)-k;}
vec3 group(vec3 p){
  p.xy-=O.xy;p/=O.z;
  float spin=T*.16+3.2*exp(-IN*1.4)+(M.x-.5)*.9;
  p.xz*=rot(spin);
  p.yz*=rot(.42+(M.y-.5)*.55+sin(T*.23)*.07);
  p.xy*=rot(.18+sin(T*.17)*.05);
  return p;
}
vec2 map(vec3 p){
  vec3 q=group(p);
  vec3 a=q+vec3(.56,0.,0.);
  vec3 b=q-vec3(.56,0.,0.);b.yz*=rot(PI*.5);
  float da=ring(a,1.,vec2(.15,.2),.13),db=ring(b,1.,vec2(.2,.15),.13);
  return da<db?vec2(da*O.z,1.):vec2(db*O.z,2.);
}
vec3 nrm(vec3 p){vec2 e=vec2(.0015,-.0015);return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x);}
float panel(vec3 d,vec3 n,vec3 u,vec2 s){float k=dot(d,n);if(k<=0.)return 0.;vec3 w=d/k-n,v=cross(n,u);vec2 uv=vec2(dot(w,u),dot(w,v));vec2 e=smoothstep(s,s*.55,abs(uv));return e.x*e.y;}
vec3 env(vec3 d){
  float y=d.y;
  vec3 c=mix(vec3(.86,.87,.91),vec3(1.),smoothstep(-.1,.8,y));
  c=mix(c,vec3(.58,.59,.68),smoothstep(.02,-.5,y));
  c*=1.-.22*exp(-pow((y+.03)*7.,2.));
  c+=1.3*panel(d,normalize(vec3(-.55,.75,.35)),normalize(vec3(1.,.3,0.)),vec2(.55,.22));
  c+=.9*panel(d,normalize(vec3(.8,.35,.3)),vec3(0.,1.,0.),vec2(.18,.75));
  c+=.6*panel(d,normalize(vec3(.1,.2,1.)),vec3(1.,0.,0.),vec2(.9,.12));
  c+=vec3(.25,.28,.45)*.35*panel(d,normalize(vec3(-.9,-.1,-.2)),vec3(0.,1.,0.),vec2(.3,.9));
  return c;
}
vec3 film(float c,float t){return .5+.5*cos(2.*PI*(vec3(0.,.33,.67)+t*(1.-c)*2.2+.1));}
float soft(vec3 ro,vec3 rd){float r=1.,t=.05;for(int i=0;i<28;i++){float h=map(ro+rd*t).x;r=min(r,10.*h/t);t+=clamp(h,.04,.4);if(r<.01||t>8.)break;}return clamp(r,0.,1.);}
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*R)/R.y;
  vec3 ro=vec3(0.,0.,6.),rd=normalize(vec3(uv,-1.85));
  float t=0.,id=0.;
  for(int i=0;i<110;i++){vec2 h=map(ro+rd*t);if(h.x<.0008*t){id=h.y;break;}t+=h.x;if(t>12.)break;}
  vec4 outc=vec4(0.);
  float floorY=O.y-1.75*O.z;
  if(id>0.){
    vec3 p=ro+rd*t,n=nrm(p),v=-rd,r=reflect(rd,n);
    float nv=clamp(dot(n,v),0.,1.),fr=pow(1.-nv,5.);
    float ao=1.;{float s=0.,w=1.;for(int i=1;i<5;i++){float h=.06*float(i);s+=(h-map(p+n*h).x)*w;w*=.6;}ao=clamp(1.-2.2*s,0.,1.);}
    vec3 col;
    if(id<1.5){ // mirror chrome, cool tint
      vec3 f0=vec3(.86,.87,.95);
      col=env(r)*mix(f0,vec3(1.),fr);
      col=mix(col,col*mix(vec3(1.),film(nv,.9),.55)*1.18,.22*pow(1.-nv,2.));
    }else{ // pearl: soft body, iridescent skin, clear reflections
      vec3 L=normalize(vec3(-.45,.8,.5));
      float dif=.5+.5*dot(n,L);
      vec3 body=vec3(.93,.93,.98)*(.62+.42*dif);
      col=mix(body,env(r),.22+.7*fr);
      col*=mix(vec3(1.),mix(vec3(1.),film(nv,1.1),.45)*1.06,.4);
      col+=vec3(1.)*pow(max(dot(r,L),0.),40.)*.5;
    }
    col*=.55+.45*ao;
    outc=vec4(col,1.);
  }else if(rd.y<0.){
    float tf=(floorY-ro.y)/rd.y;
    vec3 p=ro+rd*tf;
    float sh=1.-soft(p,normalize(vec3(-.2,1.,.15)));
    float fade=exp(-.06*dot(p.xz-vec2(O.x,0.),p.xz-vec2(O.x,0.)));
    float a=sh*.32*fade;
    outc=vec4(vec3(.30,.30,.40)*a,a);
  }
  float g=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5)-.5)/255.;
  outc.rgb=pow(max(outc.rgb,0.),vec3(.95))+g*outc.a;
  outc*=smoothstep(0.,1.,IN*1.6);
  gl_FragColor=outc;
}`;

const MODES = { strands: 0, streaks: 1, vortex: 2, rings: 3 };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

export function mountArt(el) {
  const canvas = el.appendChild(document.createElement('canvas'));
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) { el.remove(); return; }
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, el.dataset.art === 'rings' ? FRAG_RINGS : FRAG)); gl.linkProgram(prog); gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = Object.fromEntries(['R', 'T', 'M', 'MODE', 'O', 'IN'].map((k) => [k, gl.getUniformLocation(prog, k)]));
  gl.uniform1f(U.MODE, MODES[el.dataset.art] ?? 0);

  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  addEventListener('pointermove', (e) => { mouse.tx = e.clientX / innerWidth; mouse.ty = 1 - e.clientY / innerHeight; }, { passive: true });
  const rings = el.dataset.art === 'rings', scale = el.dataset.art === 'streaks' || rings ? 1 : 0.75; // the soft ones can render smaller
  const size = () => {
    const dpr = Math.min(devicePixelRatio || 1, rings ? 1.5 : 1.75) * scale, w = Math.max(1, Math.round(el.clientWidth * dpr)), h = Math.max(1, Math.round(el.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    gl.uniform2f(U.R, w, h);
    if (rings) { // where the rings sit: beside the words on wide screens, under them on narrow ones (world units at the focal plane)
      const a = w / h, half = 6 / 1.85;
      // data-ring="x,y,size" places them by hand: x and y from -1 to 1 across the frame (social cards use it)
      const by = el.dataset.ring?.split(',').map(Number);
      if (by?.length === 3) gl.uniform3f(U.O, half * a * by[0], half * by[1], by[2]);
      else if (a >= 1.1) gl.uniform3f(U.O, half * a * 0.22, 0.05, Math.min(0.7, 0.18 * a + 0.38)); else gl.uniform3f(U.O, 0, -half * 0.22, Math.min(0.62, a * 0.85));
    }
  };
  let started = 0;
  (window.__entered ?? Promise.resolve()).then(() => (started = performance.now()));
  let on = false, raf = 0, t0 = performance.now() - Math.random() * 20000;
  const frame = (now) => {
    size();
    mouse.x += (mouse.tx - mouse.x) * 0.04; mouse.y += (mouse.ty - mouse.y) * 0.04;
    gl.uniform1f(U.T, (now - t0) / 1000); gl.uniform2f(U.M, mouse.x, mouse.y);
    if (U.IN) gl.uniform1f(U.IN, still ? 9 : started ? (now - started) / 1000 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (on && !still) raf = requestAnimationFrame(frame);
  };
  new IntersectionObserver(([e]) => {
    on = e.isIntersecting; cancelAnimationFrame(raf);
    if (on) raf = requestAnimationFrame(frame);
  }).observe(el);
  addEventListener('resize', () => { if (!on || still) requestAnimationFrame(frame); });
  el.classList.add('ready');
}

export const mountAll = () => document.querySelectorAll('.art[data-art]').forEach(mountArt);

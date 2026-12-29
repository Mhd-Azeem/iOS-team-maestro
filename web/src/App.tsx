import {lazy,Suspense} from "react";
const ReportsPage=lazy(()=>import("./ReportsPage"));
import PlatformOwnerPortal from "./PlatformOwnerPortal";
import {FormEvent,useEffect,useRef,useState} from "react";
const API=import.meta.env.VITE_API_BASE_URL||"http://localhost:8787";
async function api(path:string,options:RequestInit={}){const token=localStorage.getItem("sat_token"),headers=new Headers(options.headers||{});headers.set("Content-Type","application/json");if(token)headers.set("Authorization","Bearer "+token);const r=await fetch(API+path,{...options,headers}),d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Request failed.");return d}
async function prepareLogo(file:File):Promise<string>{
  if(!file.type.startsWith("image/"))throw new Error("Please select an image file.");
  if(file.size>8*1024*1024)throw new Error("Logo image must be smaller than 8 MB.");
  return await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("Could not read the selected logo."));
    reader.onload=()=>{
      const img=new Image();
      img.onerror=()=>reject(new Error("Could not open the selected logo."));
      img.onload=()=>{
        const max=512,scale=Math.min(1,max/Math.max(img.width,img.height));
        const canvas=document.createElement("canvas");
        canvas.width=Math.max(1,Math.round(img.width*scale));
        canvas.height=Math.max(1,Math.round(img.height*scale));
        const ctx=canvas.getContext("2d");
        if(!ctx)return reject(new Error("Could not prepare the selected logo."));
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL("image/webp",0.86));
      };
      img.src=String(reader.result||"");
    };
    reader.readAsDataURL(file);
  });
}

type MaestroLanguage="en"|"si"|"ta";
const translations:Record<MaestroLanguage,Record<string,string>>={
  en:{home:"Home",history:"History",students:"Students",settings:"Settings",profile:"Profile",attendance:"Attendance",reports:"Reports",welcome:"Welcome back",language:"Language",update:"Check for updates"},
  si:{home:"මුල් පිටුව",history:"ඉතිහාසය",students:"සිසුන්",settings:"සැකසුම්",profile:"පැතිකඩ",attendance:"පැමිණීම",reports:"වාර්තා",welcome:"නැවත සාදරයෙන් පිළිගනිමු",language:"භාෂාව",update:"යාවත්කාලීන පරීක්ෂා කරන්න"},
  ta:{home:"முகப்பு",history:"வரலாறு",students:"மாணவர்கள்",settings:"அமைப்புகள்",profile:"சுயவிவரம்",attendance:"வருகை",reports:"அறிக்கைகள்",welcome:"மீண்டும் வருக",language:"மொழி",update:"புதுப்பிப்பைச் சரிபார்க்கவும்"}
};
declare global {interface Window {MaestroAndroid?:{checkForUpdates:()=>void;getBuildNumber:()=>number;saveReportFile?:(filename:string,mimeType:string,base64:string)=>void}}}

type C={id:number;display_name:string;grade_id:number};type S={id:number;admission_number:string;full_name:string;grade_id:number|null;class_id:number|null;grade_name?:string|null;class_name?:string|null};
export default function App(){return window.location.hash==="#platform"?<PlatformOwnerPortal/>:<SchoolApp/>}
function SchoolApp(){const[registration,setRegistration]=useState<{siteKey:string|null;host:string|null}>({siteKey:null,host:null});const[language,setLanguage]=useState<MaestroLanguage>(()=>(localStorage.getItem("maestro_language") as MaestroLanguage)||"en");const t=(key:string)=>translations[language]?.[key]||translations.en[key]||key;const[ready,setReady]=useState<boolean|null>(null),[me,setMe]=useState<any>(null),[error,setError]=useState(""),[page,setPage]=useState("home"),[dash,setDash]=useState<any>(null),[classes,setClasses]=useState<C[]>([]),[success,setSuccess]=useState("");
useEffect(()=>{localStorage.setItem("maestro_language",language);document.documentElement.lang=language},[language]);
async function boot(){setError("");setReady(null);const s=await api("/api/public/status");setReady(s.initialized);setRegistration({siteKey:s.turnstileSiteKey,host:s.registrationHost});if(localStorage.getItem("sat_token"))try{const m=await api("/api/me");const localLogo=localStorage.getItem("sat_logo_"+m.school.id);const logoScale=Number(localStorage.getItem("sat_logo_scale_"+m.school.id)||"100");if(localLogo!==null)m.school={...m.school,logo_url:localLogo||null};m.school={...m.school,logo_scale:logoScale};setMe(m);document.documentElement.style.setProperty("--primary",m.school.primary_color||"#008759")}catch{localStorage.removeItem("sat_token")}}
useEffect(()=>{boot().catch(e=>setError(e?.message||"Unable to connect to the attendance server."))},[]);const [initialClass,setInitialClass]=useState(0);
const [loading,setLoading]=useState(false),[problem,setProblem]=useState("");
const requestId=useRef(0);
function openPage(next:string,id=0){
  setInitialClass(id);
  setPage(next);
}
async function refresh(){
  const id=++requestId.current;
  setLoading(true);setProblem("");
  try{
    const [summary,list]=await Promise.all([api("/api/dashboard"),api("/api/classes")]);
    if(id===requestId.current){setDash(summary);setClasses(list)}
  }catch{
    if(id===requestId.current){setDash(null);setProblem("Could not refresh class status. Check your connection and try again.")}
  }finally{if(id===requestId.current)setLoading(false)}
}
useEffect(()=>{
  if(me&&!me.user.force_password_change)void refresh();
  return ()=>{requestId.current++};
},[me]);
useEffect(()=>{window.scrollTo(0,0)},[page]);
async function setup(e:FormEvent<HTMLFormElement>){e.preventDefault();setError("");const f=new FormData(e.currentTarget),password=String(f.get("password")||""),confirm=String(f.get("confirmPassword")||"");if(password!==confirm){setError("Passwords do not match.");return}try{const d=await api("/api/register",{method:"POST",body:JSON.stringify({schoolName:f.get("schoolName"),shortName:f.get("shortName"),motto:f.get("motto"),appName:f.get("appName"),adminName:f.get("adminName"),username:f.get("username"),password,turnstileToken:f.get("cf-turnstile-response")})});if(d.status==="PENDING"){setError("School registration received. Your account will be available after verification and approval.");return}if(!d.token)throw new Error("Registration did not return a valid session.");localStorage.setItem("sat_token",d.token);await boot()}catch(x:any){setError(x.message)}}
async function login(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);try{const d=await api("/api/login",{method:"POST",body:JSON.stringify({username:f.get("username"),password:f.get("password")})});localStorage.setItem("sat_token",d.token);await boot()}catch(x:any){setError(x.message)}}
async function logout(){try{await api("/api/logout",{method:"POST"})}catch{}localStorage.removeItem("sat_token");setMe(null);setDash(null);setClasses([]);openPage("home");setSuccess("");setError("")}
if(ready===null)return <div className="splash">{error?<div><h2>Connection problem</h2><p>{error}</p><button onClick={()=>boot().catch(e=>setError(e?.message||"Unable to connect to the attendance server."))}>Retry</button></div>:<div>Loading…</div>}</div>;
if(!me)return <AuthPortal initialized={!!ready} error={error} onLogin={login} onRegister={setup} registration={registration}/>;
if(me.user.force_password_change)return <div className="auth"><div className="card authcard">
  <h2>Change your temporary password</h2>
  {error&&<div className="error">{error}</div>}
  <form onSubmit={async e=>{
    e.preventDefault();
    const values=new FormData(e.currentTarget);
    setError("");
    if(values.get("newPassword")!==values.get("confirmPassword")){setError("Passwords do not match.");return}
    try{
      await api("/api/password/change",{method:"POST",body:JSON.stringify(Object.fromEntries(values))});
      localStorage.removeItem("sat_token");
      setMe(null);
      setError("Password changed. Sign in with your new password.");
    }catch(e){setError(e instanceof Error?e.message:"Password change failed.")}
  }}>
    <label>Temporary password<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128}/></label>
    <label>New password<input name="newPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128}/></label>
    <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128}/></label>
    <button type="submit">Change password</button><button type="button" onClick={logout}>Sign out</button>
  </form>
</div></div>;
const isAdmin=["SUPER_ADMIN","SCHOOL_ADMIN"].includes(me.user.role);const isTeacher=me.user.role==="TEACHER";const nav=[["home",t("home"),"home"],...(isTeacher?[["attendance",t("attendance"),"check"]]:[]),["history",t("history"),"history"],...(isAdmin?[["students",t("students"),"students"],["reports",t("reports"),"reports"],["settings",t("settings"),"settings"]]:[]),["profile",t("profile"),"profile"]];
return <div className="shell"><aside><div className="school"><div className="schoolmark">{me.school.logo_url?<img src={me.school.logo_url} alt="School logo" style={{width:(me.school.logo_scale||100)+"%",height:(me.school.logo_scale||100)+"%"}}/>:(me.school.short_name||me.school.name).slice(0,2).toUpperCase()}</div><div><b>{me.school.name}</b><small>{me.school.app_name}</small></div></div><nav>{nav.map(n=><button className={page===n[0]?"active":""} aria-current={page===n[0]?"page":undefined} onClick={()=>openPage(n[0])} key={n[0]}><Icon name={n[2]}/><span>{n[1]}</span></button>)}</nav><button className="logoutBtn" onClick={logout}><Icon name="logout"/><span>Logout</span></button></aside><main><header className="pageHead"><div><span className="eyebrow">{me.school.short_name||"School Attendance"}</span><h1>{page==="home"?me.school.name:t(page)}</h1><p>{me.user.full_name} · {me.user.role.replaceAll("_"," ")}</p></div><button aria-label={t("profile")} className="avatar" onClick={()=>openPage("profile")}>{me.school.logo_url?<img alt="" src={me.school.logo_url} style={{width:(me.school.logo_scale||100)+"%"}}/>:me.user.full_name.slice(0,1).toUpperCase()}</button></header>{error&&<div className="error">{error}</div>}
{page==="home"&&<Overview dash={dash} classes={classes} teacher={isTeacher} admin={isAdmin} open={openPage} refresh={refresh} loading={loading} problem={problem}/>}
{page!=="home"&&problem&&<div role="alert">{problem}<button className="linkBtn" onClick={refresh}>Retry</button></div>}
{page==="attendance"&&isTeacher&&<TeacherAttendancePortal classes={classes} initialClass={initialClass} scope={me.school.id+"_"+me.user.id} done={m=>{setSuccess(m);void refresh()}}/>}
{page==="history"&&<History/>}{page==="reports"&&isAdmin&&<Suspense fallback={<p role="status">Loading reports…</p>}><ReportsPage api={api}/></Suspense>}{page==="students"&&isAdmin&&<StudentsPage classes={classes} done={m=>{setSuccess(m);void refresh()}}/>}{page==="settings"&&<SettingsPage isAdmin={isAdmin} canReviewPrivacy={["SUPER_ADMIN","SCHOOL_ADMIN"].includes(me.user.role)} classes={classes} school={me.school} refresh={refresh} onSchoolUpdated={school=>setMe((current:any)=>({...current,school}))} done={m=>setSuccess(m)} language={language} setLanguage={setLanguage}/>}
{page==="profile"&&<div className="card profileCard"><div className="profileAvatar">{me.user.full_name.slice(0,1).toUpperCase()}</div><h2>{me.user.full_name}</h2><p className="muted">@{me.user.username}</p><span className="rolePill">{me.user.role.replaceAll("_"," ")}</span><button className="secondaryDanger" onClick={logout}><Icon name="logout"/> Logout</button></div>}</main><div className="bottom">{nav.filter(n=>n[0]!=="profile").map(n=><button className={page===n[0]?"active":""} aria-current={page===n[0]?"page":undefined} onClick={()=>openPage(n[0])} key={n[0]}><Icon name={n[2]}/><span>{n[1]}</span></button>)}</div>{success&&<div className="modalbg"><div className="modal"><b>✓</b><h2>Saved</h2><p>{success}</p><button onClick={()=>setSuccess("")}>OK</button></div></div>}</div>}
function AuthPortal({initialized,error,onLogin,onRegister,registration}:{initialized:boolean;error:string;registration:{siteKey:string|null;host:string|null};onLogin:(e:FormEvent<HTMLFormElement>)=>void;onRegister:(e:FormEvent<HTMLFormElement>)=>void}){
  const[tab,setTab]=useState<"login"|"register">(initialized&&window.location.hash!=="#register"?"login":"register");
  const [widgetKey,setWidgetKey]=useState(0);
  const hostedRegistration=registration.host && registration.host!==window.location.hostname;
  return <div className="auth">
    <div className="authGlow one"/><div className="authGlow two"/>
    <div className="brand"><div className="brandIcon"><Icon name="school"/></div><h1>School Attendance</h1><p>Class registers and daily reports</p></div>
    <div className="card authcard">
      <div className="authTabs">
        <button type="button" className={tab==="login"?"active":""} onClick={()=>setTab("login")}>Login</button>
        <button type="button" className={tab==="register"?"active":""} onClick={()=>setTab("register")}>Register</button>
      </div>
      {error&&<div className="error">{error}</div>}
      {tab==="login"?<form onSubmit={onLogin}>
        <div className="authTitle"><span className="eyebrow">Welcome back</span><h2>Login</h2><p>Sign in to your school account.</p></div>
        <label>Username<input name="username" autoComplete="username" required/></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required/></label>
        <button className="primaryAction">Login</button><p className="settingsHint">Administrator forgot your password? Contact the verified platform support team. Self-service email recovery will be enabled only after secure server verification is ready.</p>
      </form>:hostedRegistration?<p>Complete school verification on the school attendance website. <a href={`https://${registration.host}/#register`} target="_blank" rel="noopener noreferrer">Open registration</a></p>:<form onSubmit={async e=>{
        try{await onRegister(e)}finally{if(registration.siteKey)setWidgetKey(key=>key+1)}
      }}>
        <div className="authTitle"><span className="eyebrow">New school</span><h2>Register</h2><p>Request school verification. Access is enabled only after administrator approval.</p></div>
        <label>School Name<input name="schoolName" required/></label>
        <label>Short Name <span className="optionalText">Optional</span><input name="shortName"/></label>
        <label>Motto <span className="optionalText">Optional</span><input name="motto"/></label>
        <label>App Name <span className="optionalText">Optional</span><input name="appName" defaultValue="School Attendance App"/></label>
        <label>Administrator Name<input name="adminName" required/></label>
        <label>Username<input name="username" autoComplete="username" required/></label>
        <label>Password<input name="password" type="password" minLength={10} autoComplete="new-password" required/></label>
        <label>Confirm Password<input name="confirmPassword" type="password" minLength={6} autoComplete="new-password" required/></label>
        {registration.siteKey&&<RegistrationChallenge key={widgetKey} siteKey={registration.siteKey}/>}
        <button className="primaryAction">Register School</button>
      </form>}
    </div>
  </div>
}
type Turnstile = {
  render: (container:HTMLElement, options:{sitekey:string;action:string})=>string;
  remove: (widgetId:string)=>void;
};
let turnstileScript:Promise<Turnstile>|undefined;
function loadTurnstile():Promise<Turnstile>{
  if(turnstileScript)return turnstileScript;
  turnstileScript=new Promise<Turnstile>((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async=true;
    script.onload=()=>{
      const api=(window as Window&{turnstile?:Turnstile}).turnstile;
      if(api)resolve(api);else reject(new Error("Verification failed to load."));
    };
    script.onerror=()=>{script.remove();reject(new Error("Verification failed to load."))};
    document.head.appendChild(script);
  }).catch(error=>{turnstileScript=undefined;throw error});
  return turnstileScript;
}
function RegistrationChallenge({siteKey}:{siteKey:string}){
  const box=useRef<HTMLDivElement>(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    let widgetId:string|undefined;
    let turnstile:Turnstile|undefined;
    loadTurnstile().then(api=>{
      if(!active||!box.current)return;
      turnstile=api;
      widgetId=api.render(box.current,{sitekey:siteKey,action:"school_registration"});
    }).catch(()=>{if(active)setError("Verification could not load. Refresh and try again.")});
    return ()=>{active=false;if(widgetId)turnstile?.remove(widgetId)};
  },[siteKey]);
  return <><div ref={box}/>{error&&<p role="alert">{error}</p>}</>;
}
type Summary={totalStudents:number;presentToday:number;absentToday:number;submitted:number;totalClasses:number;pending:{id:number}[]}
function Overview({classes,dash,teacher,admin,open,refresh,loading,problem}:{
  classes:C[];dash:Summary|null;teacher:boolean;admin:boolean;open:(page:string,id?:number)=>void;
  refresh:()=>void;loading:boolean;problem:string
}){
  const [filter,setFilter]=useState("All"),[query,setQuery]=useState("");
  const pending=new Set(dash?.pending.map(c=>c.id));
  const percent=dash?.totalClasses?Math.round(100*dash.submitted/dash.totalClasses):0;
  const visible=classes.filter(c=>c.display_name.toLowerCase().includes(query.trim().toLowerCase())
    && (filter==="All"||pending.has(c.id)===(filter==="Pending")));
  const today=new Date().toLocaleDateString("en-GB",{weekday:"short",day:"numeric",month:"long",timeZone:"Asia/Colombo"});
  return <>
    <section className="daily">
      <div>
        <div className="dailyDate"><Icon name="calendar"/>{today}</div>
        <h2>{dash?<>{dash.submitted} <span>/ {dash.totalClasses}</span></>:"—"}</h2>
        <p>{teacher?"Assigned classes submitted":"Classes submitted"}</p>
      </div>
      <div className="dial">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="43" stroke="#ffffff26"/>
          <circle cx="50" cy="50" r="43" stroke="#79efd0" pathLength="100" strokeDasharray={percent+" 100"} strokeLinecap="round" transform="rotate(-90 50 50)"/>
        </svg>
        <b>{dash?.totalClasses?percent+"%":"—"}</b>
      </div>
    </section>
    <div className="metrics" aria-label="School totals">
      {([["students","Enrolled",dash?.totalStudents],["present","Present",dash?.presentToday],["absent","Absent",dash?.absentToday]] as const).map(([icon,label,count])=>
        <div key={icon}><Icon name={icon}/><strong>{count?.toLocaleString()??"—"}</strong>{label}</div>)}
    </div>
    <div className="shortcuts">
      {teacher&&<button onClick={()=>open("attendance")}><Icon name="check"/>Mark attendance</button>}
      {admin&&<button onClick={()=>open("students")}><Icon name="students"/>Add students</button>}
      <button onClick={()=>open(admin?"reports":"history")}><Icon name={admin?"reports":"history"}/>{admin?"View reports":"History"}</button>
    </div>
    <section className="card sectionCard roster">
      <div className="sectionTitle"><h2>{teacher?"My classes":"Class status"}</h2>
        <button className="linkBtn" disabled={loading} onClick={refresh}>{loading?"Loading…":"Refresh"}</button>
      </div>
      {problem&&<p role="alert" className="error">{problem}</p>}
      {dash&&classes.length>0&&<>
        <div className="filters">{["All","Pending","Submitted"].map(f=>
          <button key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}>{f}{f==="Pending"?" "+pending.size:""}</button>)}</div>
        {classes.length>5&&<input type="search" aria-label="Find class" placeholder="Find a class" value={query} onChange={e=>setQuery(e.target.value)}/>}
        {visible.map(c=>{
          const waiting=pending.has(c.id);
          const content=<><span className="classIdentity"><Icon name="classes"/>{c.display_name}</span>
            <span className={waiting?"status pending":"status done"}>{waiting?"Pending":"Submitted"}</span></>;
          return teacher?<button key={c.id} className="row openClass" onClick={()=>open("attendance",c.id)}>{content}<span aria-hidden="true">›</span></button>
            :<div className="row" key={c.id}>{content}</div>
        })}
        {!visible.length&&<p className="muted">No classes match this filter.</p>}
      </>}
      {dash&&!classes.length&&<p className="muted">{admin?"Add grades and classes in Settings.":"No classes assigned yet."}</p>}
    </section>
  </>
}

function History(){
  const [rows,setRows]=useState<any[]|null>(null),[query,setQuery]=useState(""),[date,setDate]=useState("");
  const [error,setError]=useState(""),[attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;
    setError("");
    api("/api/attendance/history").then(data=>{if(active)setRows(data)}).catch(e=>{if(active)setError(e.message)});
    return ()=>{active=false};
  },[attempt]);
  const filtered=rows?.filter(r=>(!date||r.date===date)&&
    [r.class_name,r.submitted_by].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="card sectionCard roster">
    <div className="sectionTitle"><h2>Recent submissions</h2><span className="countPill">{filtered?.length??"…"}</span></div>
    <input type="search" placeholder="Find class or teacher" aria-label="Find class or teacher" value={query} onChange={e=>setQuery(e.target.value)}/>
    <label>Submission date<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
    {(date||query)&&<button className="linkBtn" onClick={()=>{setDate("");setQuery("")}}>Clear filters</button>}
    {error?<div role="alert">{error} <button onClick={()=>retry(v=>v+1)}>Retry</button></div>:!filtered?<p>Loading history…</p>:
      !filtered.length?<p>No matching records in recent submissions.</p>:filtered.map(r=>
      <div className="row historyRow" key={r.id}><div><b>{r.class_name}</b><small>{r.date} · {r.submitted_by}</small></div>
        <div className="historyCounts"><span className="miniGood">{r.present_count||0} P</span><span className="miniBad">{r.absent_count||0} A</span></div></div>)}
    {rows?.length===200&&<small>Showing the latest 200 records only.</small>}
  </section>
}
function ClassRegister({id,scope,done}:{id:number;scope:string;done:()=>void}){
  const [students,setStudents]=useState<S[]|null>(null),[error,setError]=useState(""),[attempt,retry]=useState(0);
  useEffect(()=>{
    if(!id)return;
    let current=true;
    setError("");
    api("/api/students?class_id="+id).then(data=>{if(current)setStudents(data)})
      .catch(e=>{if(current)setError(e.message)});
    return ()=>{current=false};
  },[id,attempt]);
  if(!id)return <div className="emptyState"><Icon name="classes"/>Choose a class to start marking.</div>;
  if(error)return <p role="alert">{error} <button onClick={()=>retry(n=>n+1)}>Retry</button></p>;
  if(!students)return <p role="status">Loading students…</p>;
  if(!students.length)return <p>No students in this class.</p>;
  return <Attendance students={students} classId={id} scope={scope} done={done}/>;
}
function TeacherAttendancePortal({classes,initialClass,scope,done}:{classes:C[];initialClass:number;scope:string;done:(message:string)=>void}){
  const[mode,setMode]=useState<"student"|"teacher">("student");
  const[selectedClass,setSelectedClass]=useState(initialClass);
  function selectClass(id:number){setSelectedClass(id)}
  return <div className="teacherAttendancePage">
    <div className="card sectionCard">
      <div className="sectionTitle"><div><span className="eyebrow">Teacher only</span><h2>Attendance</h2></div><div className="sectionIcon"><Icon name="check"/></div></div>
      <p className="settingsHint">Choose a register and class to begin.</p>
      <div className="segmented attendanceTabs">
        <button type="button" className={mode==="student"?"active":""} onClick={()=>setMode("student")}>Students</button>
        <button type="button" className={mode==="teacher"?"active":""} onClick={()=>setMode("teacher")}>Teacher periods</button>
      </div>
    </div>
    <div className="card sectionCard">
      <label>Choose class<select value={selectedClass||""} onChange={e=>selectClass(Number(e.target.value))}><option value="">Select a class</option>{classes.map(c=><option value={c.id} key={c.id}>{c.display_name}</option>)}</select></label>
      {mode==="student"
        ? <ClassRegister key={selectedClass} id={selectedClass} scope={scope} done={()=>done("Student attendance has been saved.")}/>
        : <TeacherPeriodAttendance classId={selectedClass} done={()=>done("Teacher attendance has been saved.")}/>}
    </div>
  </div>
}

function TeacherPeriodAttendance({classId,done}:{classId:number;done:()=>void}){
  const[error,setError]=useState("");
  const[date,setDate]=useState(new Date(Date.now()+330*60_000).toISOString().slice(0,10));
  const[selections,setSelections]=useState<Record<number,string>>({});
  const[busy,setBusy]=useState(false);
  const statuses=[{value:"ARRIVED",label:"Arrived",symbol:"✓"},{value:"DELAYED",label:"Delayed",symbol:"◷"},{value:"RELIEF",label:"Relief",symbol:"↔"},{value:"NO TEACHER PRESENTED",label:"Not arrived",symbol:"✕"}];
  useEffect(()=>{setSelections({});setError("")},[classId,date]);
  const completed=Object.keys(selections).length;
  async function send(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");
    if(!classId){setError("Select a class first.");return}
    const periods=Array.from({length:9},(_,i)=>({period:i+1,status:selections[i+1]||""}));
    if(periods.some(p=>!p.status)){setError("Tap a status for all 9 periods before submitting.");return}
    setBusy(true);
    try{
      await api("/api/teacher-period-attendance",{method:"POST",body:JSON.stringify({class_id:classId,date,periods})});
      done();
    }catch(x:any){setError(x.message)}
    finally{setBusy(false)}
  }
  if(!classId)return <div className="emptyState"><Icon name="classes"/><b>Select a class</b><span>Choose your assigned class above to mark teacher attendance.</span></div>;
  return <form className="attendanceForm teacherPeriodForm" onSubmit={send}>
    <label>Date<input type="date" name="date" value={date} onChange={e=>setDate(e.target.value)} required/></label>
    <div className="periodProgress"><b>{completed} of 9 periods marked</b><span>{completed===9?"Ready to submit":"Tap one option for each period"}</span></div>
    {error&&<div className="error" role="alert">{error}</div>}
    <div className="periodTableScroll"><table className="periodRadioTable"><thead><tr><th scope="col">Period</th>{statuses.map(status=><th scope="col" key={status.value}>{status.label}</th>)}</tr></thead><tbody>{Array.from({length:9},(_,i)=><tr key={i+1}><th scope="row">Period {i+1}</th>{statuses.map(status=><td key={status.value}><label className="periodRadioCell"><input type="radio" name={"period_"+(i+1)} value={status.value} checked={selections[i+1]===status.value} onChange={()=>setSelections(current=>({...current,[i+1]:status.value}))} aria-label={"Period "+(i+1)+": "+status.label}/></label></td>)}</tr>)}</tbody></table></div>
    <button className="primaryAction" disabled={busy||completed!==9}><Icon name="check"/>{busy?"Submitting…":"Submit Teacher Attendance"}</button>
  </form>
}

function Attendance({students,classId,scope,done}:{students:S[];classId:number;scope:string;done:()=>void}){
  const [date,setDate]=useState(new Date(Date.now()+330*60_000).toISOString().slice(0,10));
  const draftKey="maestro_draft_"+scope+"_"+classId+"_"+date;
  return <Register key={draftKey} {...{students,classId,done,date,setDate,draftKey}}/>;
}
function Register({students,classId,done,date,setDate,draftKey}:{students:S[];classId:number;done:()=>void;date:string;setDate:(v:string)=>void;draftKey:string}){
  const [draft]=useState(()=>{
    try{
      const saved=JSON.parse(localStorage.getItem(draftKey)||"{}");
      const marks:Record<number,string>={};
      for(const {id} of students){
        const value=saved.marks?.[id];
        if(value==="PRESENT"||value==="ABSENT")marks[id]=value;
      }
      return {marks,reason:typeof saved.reason==="string"?saved.reason:""};
    }catch{return {marks:{},reason:""}}
  });
  const [marks,setMarks]=useState<Record<number,string>>(draft.marks),[reason,setReason]=useState<string>(draft.reason);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[storageError,setStorageError]=useState(false);
  const [query,setQuery]=useState(""),[remaining,setRemaining]=useState(false);
  useEffect(()=>{
    try{
      if(Object.keys(marks).length||reason)localStorage.setItem(draftKey,JSON.stringify({marks,reason}));
      else localStorage.removeItem(draftKey);
      setStorageError(false);
    }catch{setStorageError(true)}
  },[marks,reason,draftKey]);
  const visible=students.filter(s=>(!remaining||!marks[s.id])&&(s.full_name+" "+s.admission_number).toLowerCase().includes(query.trim().toLowerCase()));
  const marked=Object.keys(marks).length;
  const absent=Object.values(marks).filter(m=>m==="ABSENT").length;
  const complete=students.length>0&&students.every(s=>marks[s.id]==="PRESENT"||marks[s.id]==="ABSENT");
  async function send(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!classId||!complete||busy||!date)return;setBusy(true);setMessage("");try{
    await api("/api/attendance",{method:"POST",body:JSON.stringify({class_id:classId,date,records:students.map(s=>({student_id:s.id,status:marks[s.id]})),reason})});
    try{localStorage.removeItem(draftKey)}catch{setStorageError(true)}setMarks({});setReason("");setRemaining(false);setQuery("");done();
  }catch(x:any){setMessage("Submission not confirmed: "+x.message+". Review and retry when connected.")}
  finally{setBusy(false)}}
  return <form className="attendanceForm" onSubmit={send}>
    <fieldset disabled={busy}>
    <label>Date<input required type="date" value={date} onChange={e=>{if(e.target.value)setDate(e.target.value)}}/></label>
    <div className="tally">
      <b>{marked} / {students.length} marked</b><span>{marked-absent} present · {absent} absent</span>
      <progress value={marked} max={students.length}/>
      <small>{storageError?"Storage unavailable. Keep this page open until submitted.":marked||reason?"Draft saved on this device · Not submitted":"Drafts save on this device"}</small>
    </div>
    <input type="search" aria-label="Search students" placeholder="Name or admission number" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/>
    <div className="filters">{["Everyone","Unmarked"].map((label,i)=><button type="button" key={label} aria-pressed={remaining===!!i} onClick={()=>setRemaining(!!i)}>{label} {i?students.length-marked:students.length}</button>)}</div>
    {!visible.length&&<p>{complete?"All students marked.":"No matching students."}</p>}
    <div className="studentList">{visible.map(s=><div className="student" key={s.id}><div className="studentInfo"><span className="studentAvatar">{s.full_name.slice(0,1).toUpperCase()}</span><div><b>{s.full_name}</b><small>{s.admission_number}</small></div></div><div className="attendanceChoice"><label className="presentChoice"><input type="radio" name={"s"+s.id} value="PRESENT" checked={marks[s.id]==="PRESENT"} onChange={()=>setMarks(m=>({...m,[s.id]:"PRESENT"}))}/><span>Present</span></label><label className="absentChoice"><input type="radio" name={"s"+s.id} value="ABSENT" checked={marks[s.id]==="ABSENT"} onChange={()=>setMarks(m=>({...m,[s.id]:"ABSENT"}))}/><span>Absent</span></label></div></div>)}</div>
    <label>Correction reason (for changes only)<input value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/></label>
    {message&&<div className="error" role="status">{message}</div>}
    <button className="primaryAction" disabled={!complete||busy}><Icon name="check"/>{busy?"Submitting…":"Submit attendance"}</button>
    </fieldset>
  </form>
}
function StudentsPage({classes,done}:{classes:C[];done:(message:string)=>void}){
  const[mode,setMode]=useState<"individual"|"bulk">("individual");
  const[grades,setGrades]=useState<any[]>([]);
  const[error,setError]=useState("");
  const[bulkText,setBulkText]=useState("");
  useEffect(()=>{api("/api/grades").then(setGrades).catch(e=>setError(e.message))},[]);
  async function addOne(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");
    const form=e.currentTarget,f=new FormData(form),grade=Number(f.get("grade_id")||0),cls=Number(f.get("class_id")||0);
    try{
      await api("/api/students",{method:"POST",body:JSON.stringify({
        admission_number:f.get("admission"),
        full_name:f.get("full_name"),
        grade_id:grade||null,
        class_id:cls||null
      })});
      form.reset();done("Student added successfully.");
    }catch(x:any){setError(x.message)}
  }

  async function addBulk(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");
    const f=new FormData(e.currentTarget),grade=Number(f.get("grade_id")||0),cls=Number(f.get("class_id")||0);
    try{
    const rows=bulkText.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).map((line,index)=>{
      const parts=line.split(",");const admission=(parts.shift()||"").trim();const full_name=parts.join(",").trim();
      if(!admission||!full_name)throw new Error("Line "+(index+1)+" must be: admission number, student name");
      return {admission_number:admission,full_name,grade_id:grade||null,class_id:cls||null};
    });
      if(!rows.length||rows.length>500)throw new Error("Enter between 1 and 500 students.");
      if(new Set(rows.map(r=>r.admission_number)).size!==rows.length)throw new Error("Remove duplicate admission numbers before adding students.");
      const result=await api("/api/students/bulk",{method:"POST",body:JSON.stringify({students:rows})});
      setBulkText("");done((result.added||rows.length)+" students added successfully.");
    }catch(x:any){setError(x.message)}
  }

  const classOptions=(gradeId:number)=>gradeId?classes.filter(c=>c.grade_id===gradeId):classes;

  return <div className="studentManage">
    <div className="card sectionCard">
      <div className="sectionTitle"><div><span className="eyebrow">Student records</span><h2>Add Students</h2></div><div className="sectionIcon"><Icon name="students"/></div></div>
      <p className="settingsHint">You can assign a grade and class later.</p>
      <div className="segmented">
        <button type="button" className={mode==="individual"?"active":""} onClick={()=>{setMode("individual");setError("")}}>Individual</button>
        <button type="button" className={mode==="bulk"?"active":""} onClick={()=>{setMode("bulk");setError("")}}>Bulk Add</button>
      </div>
      {error&&<div className="error">{error}</div>}
    </div>

    {mode==="individual"?<IndividualStudentForm grades={grades} classes={classes} onSubmit={addOne}/>:<form className="card studentAddCard" onSubmit={addBulk}>
      <div className="formHeading"><div><span className="eyebrow">Multiple students</span><h3>Bulk Student Add</h3></div><span className="countPill">Up to 500</span></div>
      <label>Grade <span className="optionalText">Optional</span>
        <select name="grade_id"><option value="">No grade assigned</option>{grades.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}</select>
      </label>
      <label>Class <span className="optionalText">Optional</span>
        <select name="class_id"><option value="">No class assigned</option>{classes.map(c=><option value={c.id} key={c.id}>{c.display_name}</option>)}</select>
      </label>
      <label>Students
        <textarea className="bulkBox" value={bulkText} onChange={e=>setBulkText(e.target.value)} placeholder={"1001, Ahmed Azeem\n1002, Fathima Nisa\n1003, Mohamed Rifan"} required/>
      </label>
      <div className="formatHint"><b>Format:</b> one student per line — <code>Admission Number, Student Name</code></div>
      <button className="primaryAction"><Icon name="students"/>Add Students</button>
    </form>}
  </div>
}

function IndividualStudentForm({grades,classes,onSubmit}:{grades:any[];classes:C[];onSubmit:(e:FormEvent<HTMLFormElement>)=>void}){
  const[selectedGrade,setSelectedGrade]=useState(0);
  const visibleClasses=selectedGrade?classes.filter(c=>c.grade_id===selectedGrade):classes;
  return <form className="card studentAddCard" onSubmit={onSubmit}>
    <div className="formHeading"><div><span className="eyebrow">One student</span><h3>Individual Student Add</h3></div><div className="sectionIcon"><Icon name="profile"/></div></div>
    <label>Admission Number<input name="admission" placeholder="e.g. 10542" required/></label>
    <label>Full Name<input name="full_name" placeholder="Student full name" required/></label>
    <label>Grade <span className="optionalText">Optional</span>
      <select name="grade_id" onChange={e=>setSelectedGrade(Number(e.target.value)||0)}>
        <option value="">No grade assigned</option>{grades.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}
      </select>
    </label>
    <label>Class <span className="optionalText">Optional</span>
      <select name="class_id"><option value="">No class assigned</option>{visibleClasses.map(c=><option value={c.id} key={c.id}>{c.display_name}</option>)}</select>
    </label>
    <button className="primaryAction"><Icon name="students"/>Add Student</button>
  </form>
}

function SettingsPage({isAdmin,canReviewPrivacy,classes,school,refresh,onSchoolUpdated,done,language,setLanguage}:{isAdmin:boolean;canReviewPrivacy:boolean;classes:C[];school:any;refresh:()=>void;onSchoolUpdated:(school:any)=>void;done:(message:string)=>void;language:MaestroLanguage;setLanguage:(l:MaestroLanguage)=>void}){
  const[grades,setGrades]=useState<any[]>([]);
  const[teachers,setTeachers]=useState<any[]>([]);
  const[error,setError]=useState("");
  const[logoPreview,setLogoPreview]=useState<string>(school?.logo_url||"");
  const[logoBusy,setLogoBusy]=useState(false);
  const[logoScale,setLogoScale]=useState<number>(Number(school?.logo_scale||100));
  const[gradeInput,setGradeInput]=useState("");
  const[classInput,setClassInput]=useState("");

  async function loadGrades(){try{setGrades(await api("/api/grades"))}catch(e:any){setError(e.message)}}
  async function loadTeachers(){try{setTeachers(await api("/api/teachers"))}catch(e:any){setError(e.message)}}
  useEffect(()=>{if(isAdmin){loadGrades();loadTeachers()}},[isAdmin]);
  useEffect(()=>{
    setLogoPreview(school?.logo_url||"");
    const saved=Number(localStorage.getItem("sat_logo_scale_"+school.id)||school?.logo_scale||100);
    setLogoScale(Math.min(140,Math.max(40,saved)));
  },[school?.id,school?.logo_url]);

  function normalizedGrade(value:string){
    const v=value.trim();
    if(!v)return "";
    return /^grade\s+/i.test(v)?v:"Grade "+v;
  }
  const previewGrade=normalizedGrade(gradeInput)||"Grade 10";
  const previewOutput=previewGrade+(classInput.trim()?"-"+classInput.trim():"");

  async function changeLogo(e:any){
    const file=e.target.files?.[0];if(!file)return;
    setError("");setLogoBusy(true);
    try{
      const logo_url=await prepareLogo(file);
      localStorage.setItem("sat_logo_"+school.id,logo_url);
      const localSchool={...school,logo_url,logo_scale:logoScale};
      setLogoPreview(logo_url);onSchoolUpdated(localSchool);
      try{
        const result=await api("/api/school/branding",{method:"PATCH",body:JSON.stringify({logo_url})});
        if(result?.school){onSchoolUpdated({...result.school,logo_scale:logoScale})}
        done("School logo updated successfully.");
      }catch{
        done("School logo saved on this device.");
      }
    }catch(x:any){setError(x.message)}
    finally{setLogoBusy(false);e.target.value=""}
  }
  function resizeLogo(value:number){
    const size=Math.min(140,Math.max(40,value));
    setLogoScale(size);
    localStorage.setItem("sat_logo_scale_"+school.id,String(size));
    onSchoolUpdated({...school,logo_url:logoPreview||school.logo_url,logo_scale:size});
  }
  async function removeLogo(){
    setError("");setLogoBusy(true);
    try{
      localStorage.setItem("sat_logo_"+school.id,"");
      setLogoPreview("");onSchoolUpdated({...school,logo_url:null,logo_scale:logoScale});
      try{await api("/api/school/branding",{method:"PATCH",body:JSON.stringify({logo_url:null})})}catch{}
      done("School logo removed.");
    }catch(x:any){setError(x.message)}
    finally{setLogoBusy(false)}
  }

  async function addGradeWithOptionalClass(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");
    const gradeName=normalizedGrade(gradeInput);
    const className=classInput.trim();
    if(!gradeName){setError("Grade is required.");return}
    try{
      let currentGrades=grades;
      let grade=currentGrades.find((g:any)=>String(g.name).toLowerCase()===gradeName.toLowerCase());
      if(!grade){
        const created=await api("/api/grades",{method:"POST",body:JSON.stringify({name:gradeName})});
        await loadGrades();
        grade={id:created.id,name:gradeName};
      }
      if(className){
        await api("/api/classes",{method:"POST",body:JSON.stringify({
          grade_id:Number(grade.id),
          name:className,
          display_name:gradeName+"-"+className
        })});
        refresh();
      }
      setGradeInput("");setClassInput("");
      done(className?"Grade and class added successfully.":"Grade added successfully.");
    }catch(x:any){setError(x.message)}
  }

  async function addTeacher(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");const form=e.currentTarget,f=new FormData(form),classId=Number(f.get("class_id")||0);
    try{await api("/api/teachers",{method:"POST",body:JSON.stringify({full_name:f.get("full_name"),username:f.get("username"),password:f.get("password"),class_ids:classId?[classId]:[]})});await loadTeachers();form.reset();done("Teacher added successfully.")}
    catch(x:any){setError(x.message)}
  }

  async function resetTeacherPassword(teacherId:number,e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError("");
    const form=e.currentTarget,f=new FormData(form),password=String(f.get("password")||"");
    try{
      await api("/api/teachers/"+teacherId+"/password",{method:"PATCH",body:JSON.stringify({password})});
      form.reset();done("Teacher temporary password reset successfully.");
    }catch(x:any){setError(x.message)}
  }

  return <div className="settingsPage">
    <div className="card sectionCard">
      <div className="sectionTitle"><div><span className="eyebrow">Administration</span><h2>Settings</h2></div><div className="sectionIcon"><Icon name="settings"/></div></div>
      <p className="settingsHint">Manage school branding, grades, classes and teacher accounts.</p>
      {error&&<div className="error">{error}</div>}
    </div>

    <div className="settingsAccordionList">\n      <details className="settingsAccordion"><summary><span><Icon name="settings"/>Language / භාෂාව / மொழி</span><b>⌄</b></summary><div className="accordionBody"><label>App language<select value={language} onChange={e=>setLanguage(e.target.value as MaestroLanguage)}><option value="en">English</option><option value="si">සිංහල</option><option value="ta">தமிழ்</option></select></label><p className="settingsHint">Navigation translations are available now. Full form and report translations are being prepared.</p></div></details>\n      <details className="settingsAccordion"><summary><span><Icon name="settings"/>App updates</span><b>⌄</b></summary><div className="accordionBody"><p>Installed build: {window.MaestroAndroid?.getBuildNumber?.()??"Web version"}</p><button type="button" onClick={()=>window.MaestroAndroid?.checkForUpdates ? window.MaestroAndroid.checkForUpdates() : window.open("https://github.com/Mhd-Azeem/iOS-team-maestro/releases","_blank","noopener,noreferrer")}>Check for updates</button></div></details>
      {isAdmin&&<div className="settingsGroupHeading"><span>School administration</span><small>Administrator only</small></div>}
      {isAdmin&&<AttendancePolicySettings/>}
      {isAdmin&&<details className="settingsAccordion">
        <summary><span><Icon name="school"/>School Logo</span><b>⌄</b></summary>
        <div className="accordionBody brandingCard">
          <div className="logoPreview">{logoPreview?<img src={logoPreview} alt="School logo preview" style={{width:logoScale+"px",height:logoScale+"px"}}/>:<div className="logoPlaceholder"><Icon name="school"/><span>No logo</span></div>}</div>
          <label className="logoUpload">Choose Logo<input type="file" accept="image/*" onChange={changeLogo} disabled={logoBusy}/></label>
          {logoPreview&&<label className="logoSizeControl">Logo Size <span>{logoScale}%</span><input type="range" min="40" max="140" step="5" value={logoScale} onChange={e=>resizeLogo(Number(e.target.value))}/></label>}
          <small className="logoHelp">Choose the image, then drag the size slider until the logo looks right.</small>
          {logoPreview&&<button type="button" className="secondaryDanger" onClick={removeLogo} disabled={logoBusy}>Remove Logo</button>}
        </div>
      </details>}

      {isAdmin&&<details className="settingsAccordion">
        <summary><span><Icon name="classes"/>Add Grade</span><b>⌄</b></summary>
        <form className="accordionBody gradeClassForm" onSubmit={addGradeWithOptionalClass}>
          <label className="inlineSettingRow"><span>Grade</span><input value={gradeInput} onChange={e=>setGradeInput(e.target.value)} placeholder="eg: 10" required/></label>
          <label className="inlineSettingRow"><span>Class</span><input value={classInput} onChange={e=>setClassInput(e.target.value)} placeholder="eg: A (Optional)"/></label>
          <div className="gradeClassPreview"><small>Output</small><strong>{previewOutput}</strong></div>
          <button type="submit">Add Grade{classInput.trim()?" & Class":""}</button>
        </form>
      </details>}

      {isAdmin&&<details className="settingsAccordion">
        <summary><span><Icon name="profile"/>Add Teacher</span><b>⌄</b></summary>
        <form className="accordionBody" onSubmit={addTeacher}>
          <input name="full_name" placeholder="Teacher full name" required/>
          <input name="username" placeholder="Username" required/>
          <input name="password" placeholder="Temporary password" minLength={4} required/>
          <label>Assigned Class <span className="optionalText">Optional</span><select name="class_id"><option value="">No class assigned</option>{classes.map(c=><option value={c.id} key={c.id}>{c.display_name}</option>)}</select></label>
          <button>Add Teacher</button>
        </form>
      </details>}

      {isAdmin&&<details className="settingsAccordion">
        <summary><span><Icon name="students"/>Teachers List</span><span className="countPill">{teachers.length}</span></summary>
        <div className="accordionBody teacherListCard">
          <p className="settingsHint">Passwords are not stored in readable form. Set a new temporary password whenever a teacher needs one.</p>
          {teachers.length?teachers.map(t=><div className="teacherAccountRow" key={t.id}>
            <div className="teacherAccountInfo">
              <div className="teacherAccountTop"><b>{t.full_name}</b><span className={t.active?"status done":"status pending"}>{t.active?"Active":"Inactive"}</span></div>
              <span className="teacherMeta">@{t.username}</span>
              <span className="teacherMeta">{t.class_names?("Class: "+t.class_names):"No class assigned"}</span>
            </div>
            <form className="teacherPasswordReset" onSubmit={e=>resetTeacherPassword(t.id,e)}>
              <input name="password" type="text" minLength={4} placeholder="New temporary password" required/>
              <button type="submit">Reset Password</button>
            </form>
          </div>):<div className="emptyState"><Icon name="profile"/><b>No teachers added</b><span>Teachers you create will appear here.</span></div>}
        </div>
      </details>}
    </div>
  </div>
}

function AttendancePolicySettings(){
  const [deadline,setDeadline]=useState("");
  const [allowEdit,setAllowEdit]=useState(true);
  const [loaded,setLoaded]=useState(false);
  const [message,setMessage]=useState("");
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    api("/api/settings").then(settings=>{
      setDeadline(settings.submission_deadline??"");
      setAllowEdit(settings.allow_attendance_edit!==0);
      setLoaded(true);
    }).catch(e=>setMessage(e.message));
  },[]);
  return <details className="settingsAccordion">
    <summary><span><Icon name="settings"/>Attendance locks</span><b>⌄</b></summary>
    <form className="accordionBody" onSubmit={async e=>{
      e.preventDefault();
      setSaving(true);
      setMessage("");
      try{
        await api("/api/settings",{method:"PATCH",body:JSON.stringify({submission_deadline:deadline,allow_attendance_edit:Number(allowEdit)})});
        setMessage("Attendance settings saved.");
      }catch(e){setMessage(e instanceof Error?e.message:"Settings could not be saved.")}
      finally{setSaving(false)}
    }}>
      <label>Daily deadline (Sri Lanka time)<input type="time" value={deadline} disabled={!loaded} onChange={e=>setDeadline(e.target.value)}/></label>
      <small>Leave the time blank to allow submissions for past dates.</small>
      <label><input type="checkbox" checked={allowEdit} disabled={!loaded} onChange={e=>setAllowEdit(e.target.checked)}/> Allow corrections to submitted records</label>
      <button disabled={!loaded||saving}>Save attendance settings</button>
      {message&&<p role="status">{message}</p>}
    </form>
  </details>
}
function Icon({name}:{name:string}){const paths:Record<string,any>={reports:<path d="M4 3v17h17M9 15v-4m5 4V5m5 10V8"/>,home:<><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10.5V20h13v-9.5"/><path d="M9.5 20v-6h5v6"/></>,check:<><path d="M9 11l2 2 4-4"/><path d="M5 4h14v16H5z"/><path d="M8 7h8"/></>,history:<><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></>,manage:<><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></>,profile:<><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,logout:<><path d="M10 5H5v14h5"/><path d="M13 8l4 4-4 4"/><path d="M17 12H9"/></>,students:<><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c.5-4 3-6 6-6s5.5 2 6 6"/><path d="M14 15c3-.5 6 1 7 5"/></>,present:<><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/></>,absent:<><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></>,classes:<><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/></>,calendar:<><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4m8-4v4M3 10h18"/></>,settings:<><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,school:<><path d="m3 10 9-5 9 5-9 5-9-5Z"/><path d="M7 13v4c3 2 7 2 10 0v-4"/><path d="M21 10v6"/></>};return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]||paths.home}</svg>}

function PrivacyPage({isAdmin}:{isAdmin:boolean}){const[policy,setPolicy]=useState(""),[requests,setRequests]=useState<any[]>([]),[message,setMessage]=useState("");async function review(id:number,status:string){try{await api("/api/privacy/requests/"+id,{method:"PATCH",body:JSON.stringify({status})});setRequests(await api("/api/privacy/requests"));setMessage("Request status updated.")}catch(e:any){setMessage(e.message)}}useEffect(()=>{api("/api/privacy").then(r=>setPolicy(r.policy)).catch(e=>setMessage(e.message));if(isAdmin)api("/api/privacy/requests").then(setRequests).catch(e=>setMessage(e.message))},[isAdmin]);async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();try{const f=new FormData(e.currentTarget);await api("/api/privacy/requests",{method:"POST",body:JSON.stringify({type:f.get("type"),details:f.get("details")})});setMessage("Request received. Contact your school administrator for follow-up.");(e.currentTarget as HTMLFormElement).reset()}catch(x:any){setMessage(x.message)}}return <div className="card sectionCard"><h2>Privacy and data requests</h2><p>{policy||"Loading privacy information…"}</p><p className="settingsHint">This is a draft notice and does not replace the official privacy policy.</p><form onSubmit={submit}><label>Request type<select name="type"><option value="ACCESS">Access my data</option><option value="CORRECTION">Request correction</option><option value="ERASURE">Request erasure</option></select></label><label>Details<textarea name="details" maxLength={2000} required/></label><button className="primaryAction">Submit request</button></form>{message&&<p role="status">{message}</p>}{isAdmin&&<section><h3>School privacy requests</h3>{requests.map(r=><div className="row" key={r.id}>{r.request_type} · {r.status} · {r.created_at} {r.status!=="COMPLETED"&&r.status!=="DENIED"&&<button type="button" onClick={()=>review(r.id,"IN_REVIEW")}>Review</button>}</div>)}</section>}</div>}

function SecurityPage(){const[rows,setRows]=useState<any[]>([]),[message,setMessage]=useState("");async function load(){try{setRows(await api("/api/sessions"))}catch(e:any){setMessage(e.message)}}useEffect(()=>{load()},[]);async function revoke(id:number){try{await api("/api/sessions/"+id,{method:"DELETE"});setMessage("Session revoked.");await load()}catch(e:any){setMessage(e.message)}}return <div className="card sectionCard"><h2>Active sessions</h2><p>Review and revoke signed-in sessions. Sessions also expire after inactivity.</p>{message&&<p role="status">{message}</p>}{rows.map(r=><div className="row" key={r.id}><div><b>Session #{r.id}</b><small>Last activity: {r.last_seen_at}</small></div><button type="button" onClick={()=>revoke(r.id)}>Revoke</button></div>)}</div>}

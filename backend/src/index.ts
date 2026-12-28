import {readAttendanceReport} from "./reports";
import {summarizeAttendance} from "../../shared/reports";
import {handleOwnerRequest} from "./platform-owner";
export interface Env {
  DB: D1Database;
  PLATFORM_ALLOWED_ORIGIN?: string;
  PLATFORM_OWNER_PASSWORD_SALT?: string;
  PLATFORM_OWNER_PASSWORD_HASH?: string;
  PLATFORM_OWNER_TOTP_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAME?: string;
}

type Auth = {
  userId: number;
  schoolId: number;
  role: string;
  fullName: string;
  username: string;
  forcePasswordChange: number;
};

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "Authorization, Content-Type",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...corsHeaders
    }
  });
}

function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return hex(new Uint8Array(digest));
}

async function passwordHash(password: string, saltHex: string): Promise<string> {
  const parts = saltHex.match(/../g) || [];
  const salt = new Uint8Array(parts.map((x) => parseInt(x, 16)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 },
    key,
    256
  );
  return hex(new Uint8Array(bits));
}

class InvalidBody extends Error {}

async function requestBody(req: Request): Promise<any> {
  const reader = req.body?.getReader();
  if (!reader) throw new InvalidBody("A JSON object is required.");
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new InvalidBody("Request body is too large.");
      }
      text += decoder.decode(value, {stream: true});
    }
    const body = JSON.parse(text + decoder.decode());
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch (error) {
    if (error instanceof InvalidBody) throw error;
    throw new InvalidBody("A valid JSON object is required.");
  } finally {
    reader.releaseLock();
  }
}

async function reserveAttempt(env: Env, scope: string, key: string, limit: number): Promise<boolean> {
  const bucket = Math.floor(Date.now() / (15 * 60 * 1000));
  const fingerprint = await sha256(scope + ":" + key);
  const row = await env.DB.prepare(
    `INSERT INTO request_limits(fingerprint,bucket,attempts) VALUES(?,?,1)
     ON CONFLICT(fingerprint,bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<?
     RETURNING attempts`
  ).bind(fingerprint,bucket,limit).first();
  if (Math.random() < 0.01) {
    await env.DB.prepare("DELETE FROM request_limits WHERE bucket<?").bind(bucket-4).run();
  }
  return !!row;
}

async function createSession(env: Env, userId: number, schoolId: number): Promise<string> {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare(
    "INSERT INTO sessions(user_id,school_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','+7 days'))"
  ).bind(userId, schoolId, await sha256(token)).run();
  return token;
}

async function authenticate(req: Request, env: Env): Promise<Auth | null> {
  const header = req.headers.get("authorization");
  if (!header || !/^Bearer [0-9a-f]{64}$/.test(header)) return null;
  const tokenHash = await sha256(header.slice(7));
  const session = await env.DB.prepare(
    `SELECT u.id userId,u.school_id schoolId,u.role,u.full_name fullName,u.username,u.force_password_change forcePasswordChange
     FROM sessions s
     JOIN users u ON u.id=s.user_id AND u.school_id=s.school_id
     JOIN schools sc ON sc.id=s.school_id
     WHERE s.token_hash=?
       AND s.expires_at>datetime('now')
       AND s.created_at>datetime('now','-7 days')
       AND s.last_seen_at>datetime('now','-4 hours')
       AND u.active=1
       AND sc.active=1
       AND sc.verification_status='APPROVED'`
  ).bind(tokenHash).first<Auth>();
  if(session) await env.DB.prepare("UPDATE sessions SET last_seen_at=CURRENT_TIMESTAMP WHERE token_hash=? AND last_seen_at<datetime('now','-5 minutes')").bind(tokenHash).run();
  return session || null;
}

// Match the operating timezone of the Sri Lankan schools using this deployment.
function schoolClock() {
  const local = new Date(Date.now() + 330 * 60_000).toISOString();
  return {date: local.slice(0,10), time: local.slice(11,16)};
}

function validAttendanceDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === date;
}

function isAdmin(auth: Auth): boolean {
  return ["SUPER_ADMIN", "SCHOOL_ADMIN"].includes(auth.role);
}

async function classAllowed(env: Env, auth: Auth, classId: number): Promise<boolean> {
  if (auth.role !== "TEACHER") {
    return !!await env.DB.prepare(
      "SELECT id FROM classes WHERE id=? AND school_id=? AND active=1"
    ).bind(classId, auth.schoolId).first();
  }
  return !!await env.DB.prepare(
    `SELECT 1
     FROM teacher_class_assignments t
     JOIN classes c ON c.id=t.class_id
     WHERE t.school_id=? AND t.teacher_id=? AND t.class_id=? AND c.school_id=t.school_id AND c.active=1`
  ).bind(auth.schoolId, auth.userId, classId).first();
}

async function registerSchool(req: Request, env: Env): Promise<Response> {
  const b = await requestBody(req);
  if (env.TURNSTILE_SECRET || env.TURNSTILE_SITE_KEY || env.TURNSTILE_HOSTNAME) {
    if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_HOSTNAME) {
      return fail("School verification is temporarily unavailable.",503);
    }
    const token = b.turnstileToken;
    if (typeof token !== "string" || !token || token.length > 2048) return fail("Complete school registration verification.",403);
    try {
      const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
        method:"POST",
        body:new URLSearchParams({secret:env.TURNSTILE_SECRET,response:token}),
        signal:AbortSignal.timeout(5000)
      });
      if (!response.ok) return fail("School verification is temporarily unavailable.",503);
      const verification = await response.json<{success?:boolean;hostname?:string;action?:string}>();
      if (!verification.success || verification.hostname !== env.TURNSTILE_HOSTNAME || verification.action !== "school_registration") {
        return fail("Verification could not be confirmed. Refresh and try again.",403);
      }
    } catch {
      return fail("School verification is temporarily unavailable.",503);
    }
  }
  const schoolName = String(b.schoolName || "").trim();
  const adminName = String(b.adminName || "").trim();
  const username = String(b.username || "").trim();
  const password = String(b.password || "");

  if (!schoolName || !adminName || !username || !password) {
    return fail("School name, administrator name, username and password are required.");
  }
  if (password.length < 10 || password.length > 128) return fail("Password must be between 10 and 128 characters.");

  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE username=? COLLATE NOCASE LIMIT 1"
  ).bind(username).first();
  if (existing) return fail("This username is already in use.", 409);

  let schoolId: number | undefined;
  try {
    const school = await env.DB.prepare(
      "INSERT INTO schools(name,short_name,motto,app_name) VALUES(?,?,?,?)"
    ).bind(
      schoolName,
      String(b.shortName || "").trim() || null,
      String(b.motto || "").trim() || null,
      String(b.appName || "School Attendance App").trim() || "School Attendance App"
    ).run();

    schoolId = Number(school.meta.last_row_id);
    if (!schoolId) throw new Error("School creation failed");

    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(password, salt);
    const user = await env.DB.prepare(
      `INSERT INTO users(school_id,full_name,username,password_hash,password_salt,role)
       VALUES(?,?,?,?,?,'SCHOOL_ADMIN')`
    ).bind(schoolId, adminName, username, hash, salt).run();

    const userId = Number(user.meta.last_row_id);
    if (!userId) throw new Error("Administrator creation failed");

    await env.DB.prepare(
      "INSERT OR IGNORE INTO school_settings(school_id) VALUES(?)"
    ).bind(schoolId).run();

    return json({ ok: true, schoolId, status: "PENDING", message: "Registration submitted for verification. Access will be enabled after approval." }, 202);
  } catch (error) {
    console.error("Registration failed", error);
    if (schoolId) {
      try {
        await env.DB.prepare("DELETE FROM school_settings WHERE school_id=?").bind(schoolId).run();
        await env.DB.prepare("DELETE FROM users WHERE school_id=?").bind(schoolId).run();
        await env.DB.prepare("DELETE FROM schools WHERE id=?").bind(schoolId).run();
      } catch (cleanupError) {
        console.error("Registration cleanup failed", cleanupError);
      }
    }
    return fail("Registration could not be completed.", 500);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const requestUrl = new URL(req.url);
    if(requestUrl.pathname.startsWith("/api/owner/")){
      try{return await handleOwnerRequest(req,env,requestUrl)}catch(error){console.error("Platform owner API failure",error);return fail("Platform service error.",500)}
    }
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    if(origin && env.PLATFORM_ALLOWED_ORIGIN && origin !== env.PLATFORM_ALLOWED_ORIGIN && origin !== "https://appassets.androidplatform.net") return fail("Origin not allowed.",403);
    const path = url.pathname;
    const clientIp = req.headers.get("cf-connecting-ip") || "unknown";

    try {
      if (path === "/api/health" && req.method === "GET") {
        return json({ ok: true, service: "maestro-school-attendance-api" });
      }

      if (path === "/api/public/status" && req.method === "GET") {
        const row = await env.DB.prepare("SELECT COUNT(*) count FROM schools WHERE active=1").first<{count:number}>();
        return json({ initialized: (row?.count || 0) > 0, registrationOpen: true, turnstileSiteKey: env.TURNSTILE_SITE_KEY || null, registrationHost: env.TURNSTILE_HOSTNAME || null });
      }

      if (path === "/api/privacy" && req.method === "GET") {
        return json({ policy: "School administrators control school records. Access is limited by school and role. Contact the school administrator for correction, access or deletion requests. Data retention and deletion are subject to applicable legal obligations.", version: "draft-2026-10" });
      }
      if (["/api/register", "/api/public/setup"].includes(path) && req.method === "POST") {
        if (!await reserveAttempt(env, "registration", clientIp, 5)) return fail("Too many registrations. Try again later.", 429);
        return await registerSchool(req, env);
      }

      if (path === "/api/login" && req.method === "POST") {
        if (!await reserveAttempt(env, "login-ip", clientIp, 40)) return fail("Too many sign-in attempts. Try again later.", 429);
        const b = await requestBody(req);
        const username = typeof b.username === "string" ? b.username.trim() : "";
        const password = typeof b.password === "string" ? b.password : "";
        if (!username || username.length > 128 || !password || password.length > 128) return fail("Invalid username or password.", 401);
        if (!await reserveAttempt(env, "login-account", username.toLowerCase(), 15)) return fail("Too many sign-in attempts. Try again later.", 429);
        const user = await env.DB.prepare(
          `SELECT u.*,s.active school_active
           FROM users u
           JOIN schools s ON s.id=u.school_id
           WHERE u.username=? COLLATE NOCASE
           LIMIT 1`
        ).bind(username).first<any>();

        if (!user || !user.active || !user.school_active) {
          return fail("Invalid username or password.", 401);
        }

        const hash = await passwordHash(password, String(user.password_salt));
        if (hash !== user.password_hash) return fail("Invalid username or password.", 401);
        const approval = await env.DB.prepare("SELECT verification_status FROM schools WHERE id=?").bind(user.school_id).first<{verification_status:string}>();
        if (approval?.verification_status !== "APPROVED") return fail("School approval is pending or suspended.", 403);

        return json({ token: await createSession(env, user.id, user.school_id) });
      }

      const auth = await authenticate(req, env);
      if (!auth) return fail("Please sign in to continue.", 401);

      if (auth.forcePasswordChange && !["/api/me", "/api/logout", "/api/password/change"].includes(path)) {
        return fail("Change your temporary password to continue.", 403);
      }

      if (path === "/api/password/change" && req.method === "POST") {
        if (!auth.forcePasswordChange) return fail("No temporary password change is required.", 403);
        if (!await reserveAttempt(env, "password-change", String(auth.userId), 10)) return fail("Too many attempts. Try again later.", 429);
        const {currentPassword, newPassword} = await requestBody(req);
        if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 128 ||
            typeof newPassword !== "string" || newPassword.length < 10 || newPassword.length > 128 || newPassword === currentPassword) {
          return fail("Choose a different password between 10 and 128 characters.");
        }
        const user = await env.DB.prepare("SELECT password_hash,password_salt FROM users WHERE id=? AND school_id=?")
          .bind(auth.userId,auth.schoolId).first<{password_hash:string;password_salt:string}>();
        if (!user || await passwordHash(currentPassword,user.password_salt) !== user.password_hash) {
          return fail("The current password is incorrect.", 403);
        }
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await passwordHash(newPassword,salt);
        const [updated] = await env.DB.batch([
          env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,force_password_change=0 WHERE id=? AND school_id=? AND password_hash=? AND force_password_change=1")
            .bind(hash,salt,auth.userId,auth.schoolId,user.password_hash),
          env.DB.prepare(`INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id)
            SELECT ?,?,'PASSWORD_CHANGED','user',? WHERE changes()=1`).bind(auth.schoolId,auth.userId,String(auth.userId)),
          env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND school_id=? AND changes()=1").bind(auth.userId,auth.schoolId)
        ]);
        if (!updated.meta.changes) return fail("Credentials changed. Sign in again.", 409);
        return json({ok:true});
      }

      if (path === "/api/sessions" && req.method === "GET") {
        const rows=await env.DB.prepare("SELECT id,created_at,expires_at,last_seen_at FROM sessions WHERE school_id=? AND user_id=? ORDER BY id DESC LIMIT 50").bind(auth.schoolId,auth.userId).all();
        return json(rows.results);
      }
      const sessionMatch = new RegExp("^/api/sessions/([0-9]+)$").exec(path);
      if(sessionMatch && req.method === "DELETE") {
        await env.DB.prepare("DELETE FROM sessions WHERE id=? AND user_id=? AND school_id=?").bind(Number(sessionMatch[1]),auth.userId,auth.schoolId).run();
        return json({ok:true});
      }
      if (path === "/api/sessions/revoke-all" && req.method === "POST") {
        await env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND school_id=?").bind(auth.userId,auth.schoolId).run();
        return json({ok:true});
      }
      if (path === "/api/logout" && req.method === "POST") {
        const token = req.headers.get("authorization")!.slice(7);
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?")
          .bind(await sha256(token)).run();
        return json({ ok: true });
      }

      if (path === "/api/me" && req.method === "GET") {
        const school = await env.DB.prepare(
          `SELECT id,name,short_name,motto,logo_url,app_name,
                  primary_color,secondary_color,accent_color,background_color
           FROM schools WHERE id=?`
        ).bind(auth.schoolId).first();
        return json({
          user: {
            id: auth.userId,
            full_name: auth.fullName,
            username: auth.username,
            force_password_change: !!auth.forcePasswordChange,
            role: auth.role
          },
          school
        });
      }

      if (path === "/api/school/branding" && req.method === "PATCH") {
        if (!isAdmin(auth)) return fail("You do not have permission to change school branding.", 403);
        const b = await requestBody(req);
        let logoUrl: string | null = b.logo_url == null || b.logo_url === "" ? null : String(b.logo_url);
        if (logoUrl) {
          if (!/^data:image\/(png|jpeg|webp);base64,/i.test(logoUrl)) {
            return fail("Logo must be a PNG, JPG or WebP image.");
          }
          if (logoUrl.length > 1000000) {
            return fail("Logo image is too large. Please choose a smaller image.");
          }
        }
        await env.DB.prepare(
          "UPDATE schools SET logo_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
        ).bind(logoUrl, auth.schoolId).run();
        const school = await env.DB.prepare(
          `SELECT id,name,short_name,motto,logo_url,app_name,
                  primary_color,secondary_color,accent_color,background_color
           FROM schools WHERE id=?`
        ).bind(auth.schoolId).first();
        return json({ ok: true, school });
      }

      if (path === "/api/audit-logs" && req.method === "GET") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const rows = await env.DB.prepare("SELECT id,user_id,action,target_type,target_id,created_at FROM audit_logs WHERE school_id=? ORDER BY id DESC LIMIT 200").bind(auth.schoolId).all();
        return json(rows.results);
      }
      if (path === "/api/attendance/changes" && req.method === "GET") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const rows = await env.DB.prepare("SELECT id,record_id,old_status,new_status,changed_by,reason,changed_at FROM attendance_changes WHERE school_id=? ORDER BY id DESC LIMIT 200").bind(auth.schoolId).all();
        return json(rows.results);
      }
      if (path === "/api/privacy/requests" && req.method === "POST") {
        const b = await requestBody(req);
        if (!["ACCESS","CORRECTION","ERASURE"].includes(b.type)) return fail("Invalid request type.");
        await env.DB.prepare("INSERT INTO privacy_requests(school_id,requester_id,request_type,details) VALUES(?,?,?,?)").bind(auth.schoolId,auth.userId,b.type,String(b.details||"").slice(0,2000)).run();
        return json({ok:true,status:"RECEIVED"},201);
      }
      const privacyMatch=new RegExp("^/api/privacy/requests/([0-9]+)$").exec(path);
      if(privacyMatch && req.method==="PATCH") {
        if(!["SCHOOL_ADMIN","SUPER_ADMIN"].includes(auth.role)) return fail("School administrator required.",403);
        const b=await requestBody(req);
        if(!["IN_REVIEW","COMPLETED","DENIED"].includes(b.status)) return fail("Invalid request status.");
        const id=Number(privacyMatch[1]);
        const changed=await env.DB.batch([
          env.DB.prepare("UPDATE privacy_requests SET status=?,resolved_at=CURRENT_TIMESTAMP,resolution_note=? WHERE id=? AND school_id=? AND status IN ('RECEIVED','IN_REVIEW')").bind(b.status,String(b.note||"").slice(0,1000),id,auth.schoolId),
          env.DB.prepare("INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id,new_values) VALUES(?,?,?,?,?,?)").bind(auth.schoolId,auth.userId,"PRIVACY_REQUEST_REVIEWED","privacy_request",String(id),JSON.stringify({status:b.status}))
        ]);
        return json({ok:true,changed:changed[0].meta.changes});
      }
      if (path === "/api/privacy/requests" && req.method === "GET") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const rows = await env.DB.prepare("SELECT id,request_type,status,created_at FROM privacy_requests WHERE school_id=? ORDER BY id DESC LIMIT 100").bind(auth.schoolId).all();
        return json(rows.results);
      }
      if (path === "/api/dashboard" && req.method === "GET") {
        const date = schoolClock().date;
        const total = await env.DB.prepare(
          "SELECT COUNT(*) count FROM students WHERE school_id=? AND status='ACTIVE'"
        ).bind(auth.schoolId).first<{count:number}>();
        const present = await env.DB.prepare(
          `SELECT COUNT(*) count
           FROM attendance_records r
           JOIN attendance_sessions s ON s.id=r.session_id
           WHERE r.school_id=? AND s.date=? AND r.status='PRESENT'`
        ).bind(auth.schoolId, date).first<{count:number}>();
        const absent = await env.DB.prepare(
          `SELECT COUNT(*) count
           FROM attendance_records r
           JOIN attendance_sessions s ON s.id=r.session_id
           WHERE r.school_id=? AND s.date=? AND r.status='ABSENT'`
        ).bind(auth.schoolId, date).first<{count:number}>();

        let classSql = `SELECT c.id,c.display_name,
          CASE WHEN s.id IS NULL THEN 0 ELSE 1 END submitted
          FROM classes c
          LEFT JOIN attendance_sessions s
            ON s.class_id=c.id AND s.date=? AND s.school_id=c.school_id
          WHERE c.school_id=? AND c.active=1`;
        const args: any[] = [date, auth.schoolId];
        if (auth.role === "TEACHER") {
          classSql += " AND c.id IN (SELECT class_id FROM teacher_class_assignments WHERE school_id=? AND teacher_id=?)";
          args.push(auth.schoolId, auth.userId);
        }
        classSql += " ORDER BY c.display_name";

        const classes = await env.DB.prepare(classSql).bind(...args).all<any>();
        return json({
          totalStudents: total?.count || 0,
          presentToday: present?.count || 0,
          absentToday: absent?.count || 0,
          submitted: classes.results.filter((x) => x.submitted).length,
          totalClasses: classes.results.length,
          pending: classes.results.filter((x) => !x.submitted)
        });
      }

      if (path === "/api/grades" && req.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id,name,sort_order FROM grades WHERE school_id=? AND active=1 ORDER BY sort_order,name"
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/grades" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("You do not have permission to manage grades.", 403);
        const b = await requestBody(req);
        const name = String(b.name || "").trim();
        if (!name) return fail("Grade name is required.");
        try {
          const result = await env.DB.prepare(
            "INSERT INTO grades(school_id,name) VALUES(?,?)"
          ).bind(auth.schoolId, name).run();
          return json({ id: result.meta.last_row_id }, 201);
        } catch {
          return fail("This grade already exists.", 409);
        }
      }

      if (path === "/api/classes" && req.method === "GET") {
        let sql = `SELECT c.id,c.grade_id,c.name,c.display_name,c.academic_year,g.name grade_name
                   FROM classes c
                   LEFT JOIN grades g ON g.id=c.grade_id AND g.school_id=c.school_id
                   WHERE c.school_id=? AND c.active=1`;
        const args: any[] = [auth.schoolId];
        if (auth.role === "TEACHER") {
          sql += " AND c.id IN (SELECT class_id FROM teacher_class_assignments WHERE school_id=? AND teacher_id=?)";
          args.push(auth.schoolId, auth.userId);
        }
        sql += " ORDER BY c.display_name";
        const rows = await env.DB.prepare(sql).bind(...args).all();
        return json(rows.results);
      }

      if (path === "/api/classes" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("You do not have permission to manage classes.", 403);
        const b = await requestBody(req);
        const name = String(b.name || "").trim();
        const displayName = String(b.display_name || "").trim();
        const gradeId = Number(b.grade_id || 0);
        if (!gradeId) return fail("Please select a grade before creating a class.");
        if (!name || !displayName) return fail("Class name and display name are required.");
        const grade = await env.DB.prepare(
          "SELECT id FROM grades WHERE id=? AND school_id=? AND active=1"
        ).bind(gradeId, auth.schoolId).first();
        if (!grade) return fail("Invalid grade.");
        const result = await env.DB.prepare(
          "INSERT INTO classes(school_id,grade_id,name,display_name,academic_year) VALUES(?,?,?,?,?)"
        ).bind(
          auth.schoolId,
          gradeId,
          name,
          displayName,
          String(b.academic_year || "").trim() || null
        ).run();
        return json({ id: result.meta.last_row_id }, 201);
      }

      if (path === "/api/students" && req.method === "GET") {
        const classParam = url.searchParams.get("class_id");
        const classId = classParam ? Number(classParam) : 0;
        if (classId && !await classAllowed(env, auth, classId)) {
          return fail("You do not have permission to view this class.", 403);
        }

        let sql = `SELECT s.id,s.admission_number,s.full_name,s.grade_id,s.class_id,
                          g.name grade_name,c.display_name class_name
                   FROM students s
                   LEFT JOIN grades g ON g.id=s.grade_id AND g.school_id=s.school_id
                   LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
                   WHERE s.school_id=? AND s.status='ACTIVE'`;
        const args: any[] = [auth.schoolId];
        if (classId) {
          sql += " AND s.class_id=?";
          args.push(classId);
        } else if (auth.role === "TEACHER") {
          sql += " AND s.class_id IN (SELECT class_id FROM teacher_class_assignments WHERE school_id=? AND teacher_id=?)";
          args.push(auth.schoolId, auth.userId);
        }
        sql += " ORDER BY COALESCE(c.display_name,''),s.admission_number";
        const rows = await env.DB.prepare(sql).bind(...args).all();
        return json(rows.results);
      }

      if (path === "/api/students" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("You do not have permission to add students.", 403);
        const b = await requestBody(req);
        const admission = String(b.admission_number || "").trim();
        const fullName = String(b.full_name || "").trim();
        if (!admission || !fullName) return fail("Admission number and student name are required.");

        let gradeId: number | null = b.grade_id ? Number(b.grade_id) : null;
        const classId: number | null = b.class_id ? Number(b.class_id) : null;

        if (classId) {
          const cls = await env.DB.prepare(
            "SELECT grade_id FROM classes WHERE id=? AND school_id=? AND active=1"
          ).bind(classId, auth.schoolId).first<{grade_id:number|null}>();
          if (!cls) return fail("Invalid class.");
          if (!gradeId) gradeId = cls.grade_id || null;
        } else if (gradeId) {
          const grade = await env.DB.prepare(
            "SELECT id FROM grades WHERE id=? AND school_id=? AND active=1"
          ).bind(gradeId, auth.schoolId).first();
          if (!grade) return fail("Invalid grade.");
        }

        try {
          const result = await env.DB.prepare(
            "INSERT INTO students(school_id,admission_number,full_name,grade_id,class_id) VALUES(?,?,?,?,?)"
          ).bind(auth.schoolId, admission, fullName, gradeId, classId).run();
          return json({ id: result.meta.last_row_id }, 201);
        } catch {
          return fail("This admission number already exists.", 409);
        }
      }

      if (path === "/api/students/bulk" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("You do not have permission to add students.", 403);
        const b = await requestBody(req);
        const rows = Array.isArray(b.students) ? b.students : [];
        if (!rows.length) return fail("Add at least one student.");
        if (rows.length > 500) return fail("A maximum of 500 students can be added at once.");

        const seen = new Set<string>();
        const prepared: D1PreparedStatement[] = [];

        for (const item of rows) {
          const admission = String(item.admission_number || "").trim();
          const fullName = String(item.full_name || "").trim();
          if (!admission || !fullName) return fail("Every row needs an admission number and student name.");

          const duplicateKey = admission.toLowerCase();
          if (seen.has(duplicateKey)) return fail("Duplicate admission number in bulk list: " + admission);
          seen.add(duplicateKey);

          let gradeId: number | null = item.grade_id ? Number(item.grade_id) : null;
          const classId: number | null = item.class_id ? Number(item.class_id) : null;

          if (classId) {
            const cls = await env.DB.prepare(
              "SELECT grade_id FROM classes WHERE id=? AND school_id=? AND active=1"
            ).bind(classId, auth.schoolId).first<{grade_id:number|null}>();
            if (!cls) return fail("Invalid class for " + admission + ".");
            if (!gradeId) gradeId = cls.grade_id || null;
          } else if (gradeId) {
            const grade = await env.DB.prepare(
              "SELECT id FROM grades WHERE id=? AND school_id=? AND active=1"
            ).bind(gradeId, auth.schoolId).first();
            if (!grade) return fail("Invalid grade for " + admission + ".");
          }

          prepared.push(
            env.DB.prepare(
              "INSERT INTO students(school_id,admission_number,full_name,grade_id,class_id) VALUES(?,?,?,?,?)"
            ).bind(auth.schoolId, admission, fullName, gradeId, classId)
          );
        }

        try {
          await env.DB.batch(prepared);
          return json({ added: prepared.length }, 201);
        } catch {
          return fail("Bulk add failed. Check that admission numbers are unique and try again.", 409);
        }
      }

      if (path === "/api/teachers" && req.method === "GET") {
        if (!isAdmin(auth)) return fail("You do not have permission to view teachers.", 403);
        const rows = await env.DB.prepare(
          `SELECT u.id,u.full_name,u.username,u.active,
                  COALESCE(GROUP_CONCAT(c.display_name, ', '),'') class_names
           FROM users u
           LEFT JOIN teacher_class_assignments t
             ON t.teacher_id=u.id AND t.school_id=u.school_id
           LEFT JOIN classes c
             ON c.id=t.class_id AND c.school_id=u.school_id AND c.active=1
           WHERE u.school_id=? AND u.role='TEACHER'
           GROUP BY u.id,u.full_name,u.username,u.active
           ORDER BY u.full_name`
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/teachers" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("You do not have permission to create teachers.", 403);
        const b = await requestBody(req);
        const fullName = String(b.full_name || "").trim();
        const username = String(b.username || "").trim();
        const password = String(b.password || "");
        if (!fullName || !username || !password) return fail("Teacher name, username and password are required.");
        if (password.length < 10 || password.length > 128) return fail("Temporary password must be between 10 and 128 characters.");

        const exists = await env.DB.prepare(
          "SELECT id FROM users WHERE username=? COLLATE NOCASE LIMIT 1"
        ).bind(username).first();
        if (exists) return fail("This username is already in use.", 409);

        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await passwordHash(password, salt);
        const classIds: number[] = [...new Set<number>((Array.isArray(b.class_ids) ? b.class_ids : []).map((value:unknown) => Number(value)))];
        if (classIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) return fail("Invalid class selection.");
        for (const classId of classIds) {
          if (!await classAllowed(env, auth, classId)) return fail("Class not found in your school.", 400);
        }
        const statements = [
          env.DB.prepare(
            `INSERT INTO users(school_id,full_name,username,password_hash,password_salt,role,force_password_change)
             VALUES(?,?,?,?,?,'TEACHER',1)`
          ).bind(auth.schoolId, fullName, username, hash, salt)
        ];
        for (const classId of classIds) {
          statements.push(env.DB.prepare(
            `INSERT INTO teacher_class_assignments(school_id,teacher_id,class_id)
             VALUES(?,(SELECT id FROM users WHERE username=? AND school_id=?),?)`
          ).bind(auth.schoolId,username,auth.schoolId,classId));
        }
        statements.push(env.DB.prepare(
          `INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id)
           VALUES(?,?,'TEACHER_CREATED','user',(SELECT id FROM users WHERE username=? AND school_id=?))`
        ).bind(auth.schoolId,auth.userId,username,auth.schoolId));
        const [created] = await env.DB.batch(statements);
        const newId = Number(created.meta.last_row_id);
        if (!newId) return fail("Teacher creation failed.", 500);
        return json({ id: newId }, 201);
      }

      const teacherPasswordMatch = path.match(/^\/api\/teachers\/(\d+)\/password$/);
      if (teacherPasswordMatch && req.method === "PATCH") {
        if (!isAdmin(auth)) return fail("You do not have permission to reset teacher passwords.", 403);
        const teacherId = Number(teacherPasswordMatch[1]);
        const b = await requestBody(req);
        const password = String(b.password || "");
        if (password.length < 10 || password.length > 128) return fail("Temporary password must be between 10 and 128 characters.");

        const teacher = await env.DB.prepare(
          "SELECT id FROM users WHERE id=? AND school_id=? AND role='TEACHER'"
        ).bind(teacherId, auth.schoolId).first();
        if (!teacher) return fail("Teacher not found.", 404);

        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await passwordHash(password, salt);
        await env.DB.batch([
          env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,force_password_change=1 WHERE id=? AND school_id=? AND role='TEACHER'")
            .bind(hash,salt,teacherId,auth.schoolId),
          env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND school_id=?").bind(teacherId,auth.schoolId),
          env.DB.prepare("INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id) VALUES(?,?,'TEACHER_PASSWORD_RESET','user',?)")
            .bind(auth.schoolId,auth.userId,String(teacherId))
        ]);

        return json({ ok: true });
      }

      if (path === "/api/attendance" && req.method === "POST") {
        if (auth.role !== "TEACHER") return fail("Only teachers can submit student attendance.", 403);
        const b = await requestBody(req);
        const classId = Number(b.class_id || 0);
        if (!classId || !await classAllowed(env, auth, classId)) {
          return fail("You do not have permission to submit attendance for this class.", 403);
        }

        const active = await env.DB.prepare(
          "SELECT id FROM students WHERE school_id=? AND class_id=? AND status='ACTIVE'"
        ).bind(auth.schoolId, classId).all<{id:number}>();
        const validIds = new Set(active.results.map((x) => x.id));
        const records = Array.isArray(b.records) ? b.records : [];

        if (
          records.length !== validIds.size ||
          new Set(records.map((r: any) => Number(r.student_id))).size !== records.length ||
          records.some((r: any) => !validIds.has(Number(r.student_id)) || !["PRESENT","ABSENT"].includes(String(r.status)))
        ) {
          return fail("Attendance must be recorded for every active student.");
        }

        const date = String(b.date || "").trim();
        if (!validAttendanceDate(date)) return fail("A valid attendance date is required.");
        const now = schoolClock();
        if (date > now.date) return fail("Attendance cannot be submitted for a future date.");
        const policy = await env.DB.prepare("SELECT submission_deadline,allow_attendance_edit FROM school_settings WHERE school_id=?")
          .bind(auth.schoolId).first<{submission_deadline:string|null;allow_attendance_edit:number}>();
        if (policy?.submission_deadline && (date < now.date || now.time >= policy.submission_deadline)) {
          return fail("The attendance submission deadline has passed.", 409);
        }

        const existing = await env.DB.prepare("SELECT id,revision FROM attendance_sessions WHERE school_id=? AND class_id=? AND date=?").bind(auth.schoolId,classId,date).first<{id:number;revision:number}>();
        if (existing && policy?.allow_attendance_edit === 0) return fail("This attendance record is locked.", 409);
        const old = existing ? await env.DB.prepare("SELECT id,student_id,status FROM attendance_records WHERE school_id=? AND session_id=?").bind(auth.schoolId,existing.id).all<{id:number;student_id:number;status:string}>() : {results:[]};
        const previous = new Map(old.results.map(r=>[r.student_id,r]));
        const changes = records.filter((r:any)=>previous.has(Number(r.student_id)) && previous.get(Number(r.student_id))!.status !== r.status);
        const reason = String(b.reason||"").trim();
        if (changes.length && (reason.length < 3 || reason.length > 500)) return fail("A correction reason (3-500 characters) is required.");
        const statements: D1PreparedStatement[] = [
          env.DB.prepare(`INSERT INTO attendance_sessions(school_id,class_id,date,submitted_by)
            VALUES(?,?,?,?) ON CONFLICT(school_id,class_id,date) DO UPDATE SET submitted_by=excluded.submitted_by,updated_at=CURRENT_TIMESTAMP,revision=?`).bind(auth.schoolId,classId,date,auth.userId,(existing?.revision ?? 0)+1)
        ];
        for(const record of records) {
          const studentId=Number(record.student_id), status=String(record.status);
          statements.push(env.DB.prepare(`INSERT INTO attendance_records(school_id,session_id,student_id,status)
            VALUES(?,(SELECT id FROM attendance_sessions WHERE school_id=? AND class_id=? AND date=?),?,?)
            ON CONFLICT(session_id,student_id) DO UPDATE SET status=excluded.status,updated_at=CURRENT_TIMESTAMP`)
            .bind(auth.schoolId,auth.schoolId,classId,date,studentId,status));
          const before=previous.get(studentId);
          if(before && before.status!==status) {
            statements.push(env.DB.prepare(`INSERT INTO attendance_changes(school_id,record_id,old_status,new_status,changed_by,reason)
              VALUES(?,?,?,?,?,?)`).bind(auth.schoolId,before.id,before.status,status,auth.userId,reason));
          }
        }
        statements.push(env.DB.prepare("INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id,new_values) VALUES(?,?,?,?,?,?)")
          .bind(auth.schoolId,auth.userId,changes.length?"ATTENDANCE_CORRECTED":"ATTENDANCE_SUBMITTED","class",String(classId),JSON.stringify({date,changed:changes.length})));
        await env.DB.batch(statements);
        return json({ ok: true });
      }

      if (path === "/api/attendance/history" && req.method === "GET") {
        const rows = await env.DB.prepare(
          `SELECT s.id,s.date,c.display_name class_name,u.full_name submitted_by,
                  SUM(CASE WHEN r.status='PRESENT' THEN 1 ELSE 0 END) present_count,
                  SUM(CASE WHEN r.status='ABSENT' THEN 1 ELSE 0 END) absent_count
           FROM attendance_sessions s
           JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
           JOIN users u ON u.id=s.submitted_by AND u.school_id=s.school_id
           LEFT JOIN attendance_records r ON r.session_id=s.id AND r.school_id=s.school_id
           WHERE s.school_id=?
           GROUP BY s.id
           ORDER BY s.date DESC,s.id DESC
           LIMIT 200`
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/teacher-period-attendance" && req.method === "POST") {
        if (auth.role !== "TEACHER") return fail("Only teachers can submit teacher attendance.", 403);
        const b = await requestBody(req);
        const classId = Number(b.class_id || 0);
        if (!classId || !await classAllowed(env, auth, classId)) {
          return fail("You do not have permission to submit this class.", 403);
        }
        const date = String(b.date || "").trim();
        if (!validAttendanceDate(date)) return fail("A valid attendance date is required.");
        const periods = Array.isArray(b.periods) ? b.periods : [];
        const allowedStatuses = new Set(["ARRIVED","DELAYED","RELIEF","NO TEACHER PRESENTED"]);
        const periodSettings = await env.DB.prepare("SELECT period_count,submission_deadline,allow_attendance_edit FROM school_settings WHERE school_id=?").bind(auth.schoolId).first<{period_count:number;submission_deadline:string|null;allow_attendance_edit:number}>();
        const now = schoolClock();
        if (date > now.date) return fail("Attendance cannot be submitted for a future date.");
        if (periodSettings?.submission_deadline && (date < now.date || now.time >= periodSettings.submission_deadline)) {
          return fail("The attendance submission deadline has passed.",409);
        }
        const periodCount = periodSettings?.period_count || 9;
        if (periods.length !== periodCount) return fail("Teacher attendance must be recorded for all configured periods.");
        if (periods.some((p:any, i:number) => Number(p.period) !== i + 1 || !allowedStatuses.has(String(p.status)))) {
          return fail("Select a valid teacher attendance status for every period.");
        }
        const statements = periods.map((period:any) => env.DB.prepare(
          `INSERT INTO teacher_period_attendance(school_id,class_id,date,period,status,submitted_by)
           VALUES(?,?,?,?,?,?) ON CONFLICT(school_id,class_id,date,period)
           DO UPDATE SET status=excluded.status,submitted_by=excluded.submitted_by,updated_at=CURRENT_TIMESTAMP`
        ).bind(auth.schoolId,classId,date,Number(period.period),String(period.status),auth.userId));
        statements.push(env.DB.prepare(
          "INSERT INTO audit_logs(school_id,user_id,action,target_type,target_id,new_values) VALUES(?,?,?,?,?,?)"
        ).bind(auth.schoolId,auth.userId,"TEACHER_PERIOD_ATTENDANCE_SUBMITTED","class",String(classId),JSON.stringify({date,periodCount})));
        await env.DB.batch(statements);
        return json({ ok: true });
      }

      if ((path === "/api/reports/preview" || path === "/api/reports") && req.method === "GET") {
        if (!await reserveAttempt(env, "report", String(auth.userId), 60)) return fail("Report limit reached. Try again later.",429);
        try {
          const report=await readAttendanceReport(env.DB,auth,url.searchParams);
          if('error' in report)return fail(report.error || "Report failed.",report.status);
          const analytics=summarizeAttendance(report.rows);
          if(path === "/api/reports")return json({
            headers:["Admission","Name","Total records","Present","Absent","Attendance %"],
            rows:analytics.students.map(r=>[r.admission_number,r.full_name,r.total,r.present,r.absent,r.percentage.toFixed(1)+"%"]),
            analytics
          });
          return json({...report,analytics});
        } catch(error) { return fail("Report generation failed. Please try again.",500); }
      }

      if (path === "/api/subjects" && req.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id,name,code,active FROM school_subjects WHERE school_id=? ORDER BY name"
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/subjects" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("Administrator access required.", 403);
        const b = await requestBody(req);
        const name = String(b.name || "").trim();
        const code = String(b.code || "").trim();
        if (!name || name.length > 120 || code.length > 24) return fail("Invalid subject name or code.");
        try {
          const result = await env.DB.prepare(
            "INSERT INTO school_subjects(school_id,name,code) VALUES(?,?,?)"
          ).bind(auth.schoolId,name,code || null).run();
          return json({id:result.meta.last_row_id},201);
        } catch { return fail("This subject already exists.",409); }
      }

      if (path === "/api/period-templates" && req.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id,period_number,label,starts_at,ends_at FROM school_period_templates WHERE school_id=? ORDER BY period_number"
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/period-templates" && req.method === "PUT") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const b = await requestBody(req);
        const periods = Array.isArray(b.periods) ? b.periods : [];
        const settings = await env.DB.prepare("SELECT period_count FROM school_settings WHERE school_id=?").bind(auth.schoolId).first<{period_count:number}>();
        const count = settings?.period_count || 9;
        if (periods.length !== count || count < 1 || count > 24) return fail("Provide one template for every configured period.");
        const validTime = (v:any) => v == null || v === "" || (typeof v === "string" && /^([01]\\d|2[0-3]):[0-5]\\d$/.test(v));
        if (periods.some((p:any,i:number) => Number(p.period_number) !== i+1 || !String(p.label||"").trim() || String(p.label).length > 80 || !validTime(p.starts_at) || !validTime(p.ends_at))) return fail("Invalid period template.");
        await env.DB.batch([
          env.DB.prepare("DELETE FROM school_period_templates WHERE school_id=?").bind(auth.schoolId),
          ...periods.map((p:any) => env.DB.prepare(
            "INSERT INTO school_period_templates(school_id,period_number,label,starts_at,ends_at) VALUES(?,?,?,?,?)"
          ).bind(auth.schoolId,Number(p.period_number),String(p.label).trim(),p.starts_at||null,p.ends_at||null))
        ]);
        return json({ok:true});
      }

      if (path === "/api/calendar" && req.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT day,day_type,label FROM school_calendar_days WHERE school_id=? ORDER BY day DESC LIMIT 500"
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/calendar" && req.method === "PUT") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const b = await requestBody(req);
        const day = String(b.day||"");
        const dayType = String(b.day_type||"");
        if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(day) || !["SCHOOL_DAY","WEEKEND","HOLIDAY","SPECIAL_HOLIDAY","SPECIAL_SCHOOL_DAY"].includes(dayType)) return fail("Invalid calendar day.");
        const label = String(b.label||"").slice(0,200);
        await env.DB.prepare(
          "INSERT INTO school_calendar_days(school_id,day,day_type,label,created_by) VALUES(?,?,?,?,?) ON CONFLICT(school_id,day) DO UPDATE SET day_type=excluded.day_type,label=excluded.label,created_by=excluded.created_by"
        ).bind(auth.schoolId,day,dayType,label,auth.userId).run();
        return json({ok:true});
      }

      if (path === "/api/notifications" && req.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id,title,message,created_at FROM school_notifications WHERE school_id=? ORDER BY created_at DESC,id DESC LIMIT 100"
        ).bind(auth.schoolId).all();
        return json(rows.results);
      }

      if (path === "/api/notifications" && req.method === "POST") {
        if (!isAdmin(auth)) return fail("Administrator access required.",403);
        const b = await requestBody(req);
        const title = String(b.title||"").trim();
        const message = String(b.message||"").trim();
        if (!title || !message || title.length>120 || message.length>2000) return fail("Invalid notification.");
        const result = await env.DB.prepare(
          "INSERT INTO school_notifications(school_id,created_by,title,message) VALUES(?,?,?,?)"
        ).bind(auth.schoolId,auth.userId,title,message).run();
        return json({id:result.meta.last_row_id},201);
      }

      if (path === "/api/settings" && req.method === "GET") {
        const settings = await env.DB.prepare(
          "SELECT * FROM school_settings WHERE school_id=?"
        ).bind(auth.schoolId).first();
        return json(settings || {});
      }

      if (path === "/api/settings" && req.method === "PATCH") {
        if (!isAdmin(auth)) return fail("You do not have permission to change settings.", 403);
        const b = await requestBody(req);
        if (b.submission_deadline != null && (typeof b.submission_deadline !== "string" ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/.test(b.submission_deadline))) return fail("Use HH:MM for the submission deadline.");
        if (b.allow_attendance_edit != null && ![0,1].includes(b.allow_attendance_edit)) return fail("Invalid attendance edit setting.");
        await env.DB.prepare(
          `UPDATE school_settings
           SET academic_year=COALESCE(?,academic_year),
               period_count=COALESCE(?,period_count),
               allow_attendance_edit=COALESCE(?,allow_attendance_edit),
               submission_deadline=COALESCE(?,submission_deadline)
           WHERE school_id=?`
        ).bind(
          b.academic_year ?? null,
          b.period_count ?? null,
          b.allow_attendance_edit ?? null,
          b.submission_deadline ?? null,
          auth.schoolId
        ).run();
        return json({ ok: true });
      }

      return fail("Not found.", 404);
    } catch (error) {
      if (error instanceof Error && error.message.includes("attendance_session_locked")) return fail("Attendance was locked or updated. Reload and try again.", 409);
      if (error instanceof InvalidBody) return fail(error.message);
      console.error("Unhandled backend error", error);
      return fail("The request could not be completed.", 500);
    }
  }
};


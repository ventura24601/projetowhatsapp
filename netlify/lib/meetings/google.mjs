// Acesso somente leitura ao Google Workspace com conta de serviço + delegação em todo o domínio.
// Sem dependências: o JWT é assinado com node:crypto e trocado por um token de acesso.
import { createSign } from "node:crypto";

export const SCOPE_REPORTS = "https://www.googleapis.com/auth/admin.reports.audit.readonly";
export const SCOPE_CALENDAR = "https://www.googleapis.com/auth/calendar.readonly";

// GOOGLE_SERVICE_ACCOUNT_JSON: o JSON da chave (texto puro ou em base64).
export function serviceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    // Alguns leitores de .env transformam o "\n" da chave em quebra de linha real, o que invalida o JSON.
    try {
      j = JSON.parse(text.replace(/\r?\n/g, "\\n"));
    } catch {
      throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON não é um JSON válido (cole o conteúdo do arquivo da chave inteiro)");
    }
  }
  if (!j.client_email || !j.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON sem client_email/private_key");
  return { email: j.client_email, key: j.private_key.replace(/\\n/g, "\n"), tokenUri: j.token_uri || "https://oauth2.googleapis.com/token" };
}

export const googleConfigured = () => Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON && process.env.GOOGLE_ADMIN_EMAIL);

const b64url = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
const tokens = new Map();

// Token de acesso impersonando `subject` (o administrador ou o próprio executivo).
export async function googleToken(subject, scope) {
  const cacheKey = `${subject}|${scope}`;
  const hit = tokens.get(cacheKey);
  if (hit && hit.exp > Date.now() + 60e3) return hit.token;
  const sa = serviceAccount();
  if (!sa) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON não configurada");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({ iss: sa.email, sub: subject, scope, aud: sa.tokenUri, iat: now, exp: now + 3600 })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(sa.key, "base64url");
  const r = await fetch(sa.tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google token (${subject}): ${j.error || r.status} ${j.error_description || ""}`.trim());
  tokens.set(cacheKey, { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
  return j.access_token;
}

async function gget(url, token) {
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google ${r.status}: ${j.error?.message || JSON.stringify(j).slice(0, 200)}`);
  return j;
}

// Código da reunião normalizado: "abc-defg-hij" / "ABCDEFGHIJ" → "abcdefghij".
export const normCode = (c) => (c ? String(c).toLowerCase().replace(/[^a-z]/g, "") || null : null);

// Parâmetros do evento de auditoria → objeto simples.
export function eventParams(ev) {
  const out = {};
  for (const p of ev.parameters || []) {
    out[p.name] = p.value ?? p.intValue ?? p.boolValue ?? p.multiValue ?? p.multiIntValue ?? null;
  }
  return out;
}

// Item da Reports API (applicationName=meet, eventName=call_ended) → presença.
export function presenceFromActivity(item, ev) {
  const p = eventParams(ev);
  const left = new Date(item.id.time);
  const dur = Number(p.duration_seconds) || 0;
  const identifier = p.identifier ? String(p.identifier).toLowerCase() : null;
  const isExternal = p.is_external === true || p.is_external === "true";
  return {
    pkey: [p.conference_id || "", identifier || p.display_name || "", left.toISOString(), p.endpoint_id || ""].join("|"),
    conference_id: p.conference_id || null,
    meeting_code: normCode(p.meeting_code),
    identifier,
    identifier_type: p.identifier_type || null,
    display_name: p.display_name || null,
    is_external: isExternal,
    organizer_email: p.organizer_email ? String(p.organizer_email).toLowerCase() : null,
    calendar_event_id: p.calendar_event_id || null,
    device_type: p.device_type || null,
    endpoint_id: p.endpoint_id || null,
    duration_seconds: dur,
    // start_timestamp_seconds é o horário exato de entrada; sem ele, entrada = saída − duração.
    joined_at: (p.start_timestamp_seconds ? new Date(Number(p.start_timestamp_seconds) * 1000) : new Date(left.getTime() - dur * 1000)).toISOString(),
    left_at: left.toISOString(),
    raw: p,
  };
}

// Log do Meet: todos os call_ended do domínio na janela (paginado).
export async function fetchMeetPresences({ from, to, admin = process.env.GOOGLE_ADMIN_EMAIL, onRaw }) {
  const token = await googleToken(admin, SCOPE_REPORTS);
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({
      eventName: "call_ended", startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString(), maxResults: "1000",
    });
    if (pageToken) q.set("pageToken", pageToken);
    const j = await gget(`https://admin.googleapis.com/admin/reports/v1/activity/users/all/applications/meet?${q}`, token);
    for (const item of j.items || []) {
      for (const ev of item.events || []) {
        if (ev.name !== "call_ended") continue;
        onRaw?.(item, ev);
        out.push(presenceFromActivity(item, ev));
      }
    }
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

// Agenda principal do executivo (impersonando o próprio executivo).
export async function fetchCalendarEvents({ email, from, to }) {
  const token = await googleToken(email, SCOPE_CALENDAR);
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({
      timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: "true",
      orderBy: "startTime", timeZone: "America/Sao_Paulo", maxResults: "2500",
    });
    if (pageToken) q.set("pageToken", pageToken);
    const j = await gget(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, token);
    out.push(...(j.items || []));
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

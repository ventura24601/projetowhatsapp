// Regra de cruzamento agenda × log do Meet. Funções puras (sem rede, sem banco) — cobertas por scripts/meetings.test.mjs.
import { normCode } from "./google.mjs";

export const DEFAULTS = {
  internal_domains: ["icomtv.com.br"],
  late_tolerance_min: 10,
  min_meeting_min: 10,
  match_before_min: 30,
  match_after_min: 60,
  pending_hours: 6,
  // true = todas as reuniões com Meet da agenda do executivo contam (qualquer outra pessoa na sala é o "outro lado");
  // false = só reuniões com convidado de fora dos domínios internos (cliente).
  all_meetings: true,
};
const SKIP_TYPES = new Set(["focusTime", "outOfOffice", "workingLocation", "birthday", "fromGmail"]);

const MIN = 60e3;
const domainOf = (email) => (email && email.includes("@") ? email.split("@").pop().toLowerCase() : null);
const isInternal = (email, domains) => {
  const d = domainOf(email);
  return Boolean(d) && domains.some((x) => d === x || d.endsWith(`.${x}`));
};

// ------------------------------------------------------------------ agenda

const MEET_RE = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i;
const OTHER_RE = /(zoom\.us\/|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|gotomeeting|jitsi)/i;

// Evento da agenda → reunião com cliente (ou null se não for).
export function scheduledFromEvent(ev, execEmail, cfg = DEFAULTS) {
  cfg = { ...DEFAULTS, ...cfg };
  const domains = cfg.internal_domains;
  const me = execEmail.toLowerCase();
  if (ev.status === "cancelled") return null;
  if (SKIP_TYPES.has(ev.eventType)) return null;
  if (!ev.start?.dateTime || !ev.end?.dateTime) return null; // dia inteiro
  const attendees = (ev.attendees || []).filter((a) => !a.resource);
  const organizer = (ev.organizer?.email || "").toLowerCase();
  const self = attendees.find((a) => a.self || (a.email || "").toLowerCase() === me);
  const isOrganizer = ev.organizer?.self || organizer === me;
  if (!isOrganizer && (!self || self.responseStatus === "declined")) return null;
  if (isOrganizer && self?.responseStatus === "declined") return null;

  const external = attendees.filter((a) => a.email && !isInternal(a.email, domains));
  if (!external.length && !cfg.all_meetings) return null;
  // Quem aparece como "cliente(s)": os convidados de fora; se não houver, os demais convidados.
  const clients = external.length ? external : attendees.filter((a) => a.email && !a.self && a.email.toLowerCase() !== me);

  const meetUri =
    ev.hangoutLink ||
    (ev.conferenceData?.entryPoints || []).find((e) => e.entryPointType === "video" && /meet\.google\.com/.test(e.uri || ""))?.uri ||
    "";
  const code = (meetUri.match(MEET_RE) || [])[1] || null;
  const otherText = [ev.location, ev.description, ...(ev.conferenceData?.entryPoints || []).map((e) => e.uri)].join(" ");
  const other = !code && OTHER_RE.test(otherText);
  if (!code && !other) return null;

  return {
    event_id: ev.id,
    start_at: new Date(ev.start.dateTime).toISOString(),
    end_at: new Date(ev.end.dateTime).toISOString(),
    title: ev.summary || "(sem título)",
    meeting_code: normCode(code),
    link_kind: code ? "meet" : "externo",
    organizer_email: organizer || null,
    // Meet criado por outra organização: o nosso log de auditoria não registra essa sala.
    external_org: Boolean(code) && Boolean(organizer) && !isInternal(organizer, domains),
    clients: clients.map((a) => ({ email: a.email.toLowerCase(), name: a.displayName || null, response: a.responseStatus || null })),
    html_link: ev.htmlLink || null,
  };
}

// ------------------------------------------------------------------ intervalos

export function mergeIntervals(list) {
  const xs = list.filter((i) => i.e > i.s).sort((a, b) => a.s - b.s);
  const out = [];
  for (const i of xs) {
    const last = out[out.length - 1];
    if (last && i.s <= last.e) last.e = Math.max(last.e, i.e);
    else out.push({ s: i.s, e: i.e });
  }
  return out;
}
export const totalMs = (list) => list.reduce((n, i) => n + (i.e - i.s), 0);
export function intersect(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const s = Math.max(a[i].s, b[j].s);
    const e = Math.min(a[i].e, b[j].e);
    if (e > s) out.push({ s, e });
    if (a[i].e < b[j].e) i++;
    else j++;
  }
  return out;
}

// Quem é a pessoa da presença em relação ao executivo da reunião.
export function participantKind(p, execEmail, cfg = DEFAULTS) {
  const id = (p.identifier || "").toLowerCase();
  if (id && id === execEmail.toLowerCase()) return "executivo";
  if (cfg.all_meetings !== false) return "cliente"; // todas as reuniões: qualquer outra pessoa é o outro lado
  if (p.identifier_type === "phone_number" || /phone/i.test(p.identifier_type || "") || /phone|pstn|dial/i.test(p.device_type || "")) return "cliente";
  if (p.is_external) return "cliente";
  if (!id) return "cliente"; // convidado anônimo (sem conta Google)
  if (id.includes("@") && !isInternal(id, cfg.internal_domains)) return "cliente";
  return "interno";
}

const iv = (p) => ({ s: Date.parse(p.joined_at), e: Date.parse(p.left_at) });
const personKey = (p) => p.identifier || `${p.display_name || "?"}#${p.endpoint_id || ""}`;

// Mede uma sala: intervalos do executivo, dos clientes e tempo juntos.
export function measure(presences, execEmail, cfg = DEFAULTS) {
  const byKind = { executivo: [], cliente: [], interno: [] };
  const people = new Map();
  for (const p of presences) {
    const kind = participantKind(p, execEmail, cfg);
    byKind[kind].push(iv(p));
    const k = `${kind}|${personKey(p)}`;
    const cur = people.get(k) || { name: p.display_name || p.identifier || "—", kind, intervals: [] };
    cur.intervals.push(iv(p));
    people.set(k, cur);
  }
  const E = mergeIntervals(byKind.executivo);
  const C = mergeIntervals(byKind.cliente);
  const together = intersect(E, C);
  return {
    E,
    C,
    together_ms: totalMs(together),
    participants: [...people.values()].map((x) => ({ name: x.name, kind: x.kind, minutes: Math.round(totalMs(mergeIntervals(x.intervals)) / MIN) })),
  };
}

// ------------------------------------------------------------------ auditoria

/**
 * @param scheduled  [{executive_id, executive_email, event_id, start_at, end_at, title, meeting_code, link_kind, external_org, clients}]
 * @param presences  presenças do log (ver google.mjs → presenceFromActivity)
 * @param executives [{id, email, name, active}]
 * @param cfg        configuração (DEFAULTS + meet_settings)
 * @param now        Date
 */
export function auditMeetings({ scheduled, presences, executives, cfg = DEFAULTS, now = new Date() }) {
  cfg = { ...DEFAULTS, ...cfg };
  const t = now.getTime();
  const byCode = new Map();
  for (const p of presences) {
    if (!p.meeting_code) continue;
    if (!byCode.has(p.meeting_code)) byCode.set(p.meeting_code, []);
    byCode.get(p.meeting_code).push(p);
  }
  const usedConferences = new Set();
  const rows = [];

  for (const s of scheduled) {
    const start = Date.parse(s.start_at);
    const end = Date.parse(s.end_at);
    if (start > t) continue; // ainda não começou
    const exec = s.executive_email.toLowerCase();
    const clientNames = (s.clients || []).map((c) => c.name || c.email).join(", ");
    const base = {
      audit_key: `${s.executive_id}|${s.event_id}`,
      executive_id: s.executive_id,
      event_id: s.event_id,
      start_at: s.start_at,
      end_at: s.end_at,
      title: s.title,
      clients: clientNames,
      exec_joined_at: null,
      late: false,
      late_min: null,
      together_min: 0,
    };
    const lo = start - cfg.match_before_min * MIN;
    const hi = end + cfg.match_after_min * MIN;
    const events = s.meeting_code
      ? (byCode.get(s.meeting_code) || []).filter((p) => Date.parse(p.joined_at) <= hi && Date.parse(p.left_at) >= lo)
      : [];
    for (const p of events) if (p.conference_id) usedConferences.add(p.conference_id);
    const recent = t - end < cfg.pending_hours * 3600e3;

    if (s.link_kind === "externo" || (s.external_org && !events.length)) {
      rows.push({ ...base, status: "SEM_DADOS", details: { reason: s.link_kind === "externo" ? "outra plataforma" : "Meet de outra organização" } });
      continue;
    }
    if (!events.length) {
      rows.push({ ...base, status: recent ? "PENDENTE" : "NINGUEM_ENTROU", details: { code: s.meeting_code } });
      continue;
    }

    const m = measure(events, exec, cfg);
    const togetherMin = Math.round(m.together_ms / MIN);
    const execJoin = m.E[0]?.s ?? null;
    let status;
    if (m.together_ms > 0) status = togetherMin >= cfg.min_meeting_min ? "REALIZADA" : "CURTA";
    else if (!m.C.length) status = m.E.length ? "CLIENTE_FALTOU" : "NINGUEM_ENTROU";
    else if (!m.E.length || m.E[0].s >= m.C[m.C.length - 1].e) status = "EXECUTIVO_FALTOU";
    else status = "CLIENTE_FALTOU"; // executivo esteve na sala e saiu antes de o cliente chegar
    if (recent && ["EXECUTIVO_FALTOU", "CLIENTE_FALTOU", "NINGUEM_ENTROU"].includes(status)) status = "PENDENTE";

    const lateMs = execJoin != null ? execJoin - start : null;
    rows.push({
      ...base,
      conference_id: events.find((p) => p.conference_id)?.conference_id || null,
      status,
      exec_joined_at: execJoin != null ? new Date(execJoin).toISOString() : null,
      late: lateMs != null && lateMs > cfg.late_tolerance_min * MIN,
      late_min: lateMs != null ? Math.max(0, Math.round(lateMs / MIN)) : null,
      together_min: togetherMin,
      details: { code: s.meeting_code, participants: m.participants },
    });
  }

  // Reuniões do log criadas por um executivo, com cliente presente, que não estão em nenhuma agenda.
  const execByEmail = new Map(executives.filter((x) => x.active !== false).map((x) => [x.email.toLowerCase(), x]));
  const byConf = new Map();
  for (const p of presences) {
    if (!p.conference_id || usedConferences.has(p.conference_id)) continue;
    const org = (p.organizer_email || "").toLowerCase();
    if (!execByEmail.has(org)) continue;
    if (!byConf.has(p.conference_id)) byConf.set(p.conference_id, []);
    byConf.get(p.conference_id).push(p);
  }
  for (const [conf, list] of byConf) {
    const exec = execByEmail.get(list[0].organizer_email.toLowerCase());
    const m = measure(list, exec.email, cfg);
    if (!m.C.length || !m.E.length) continue;
    const first = Math.min(...list.map((p) => Date.parse(p.joined_at)));
    const last = Math.max(...list.map((p) => Date.parse(p.left_at)));
    rows.push({
      audit_key: `${exec.id}|conf:${conf}`,
      executive_id: exec.id,
      event_id: null,
      conference_id: conf,
      start_at: new Date(first).toISOString(),
      end_at: new Date(last).toISOString(),
      title: "(fora da agenda)",
      clients: [...new Set(m.participants.filter((x) => x.kind === "cliente").map((x) => x.name))].join(", "),
      status: "REALIZADA_FORA_DA_AGENDA",
      exec_joined_at: new Date(m.E[0].s).toISOString(),
      late: false,
      late_min: null,
      together_min: Math.round(m.together_ms / MIN),
      details: { code: list[0].meeting_code, participants: m.participants },
    });
  }
  return rows;
}

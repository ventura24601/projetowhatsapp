// Testes do Monitor de Reuniões: regra de cruzamento, filtro da agenda, relatório e banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { auditMeetings, mergeIntervals, scheduledFromEvent } from "../netlify/lib/meetings/match.mjs";
import { buildWeeklyReport, summarize, weekRange } from "../netlify/lib/meetings/report.mjs";
import { presenceFromActivity } from "../netlify/lib/meetings/google.mjs";
import { createLocalDb, asUser, rpc, DEMO_USER } from "./pg-local.mjs";

const EXEC = { id: "e1", name: "Ana Exec", email: "ana@icomtv.com.br", active: true };
const OTHER = { id: "e2", name: "Bruno Exec", email: "bruno@icomtv.com.br", active: true };
const CFG = { internal_domains: ["icomtv.com.br"], all_meetings: false };
const ALL = { internal_domains: ["icomtv.com.br"], all_meetings: true };
const NOW = new Date("2026-11-30T12:00:00-03:00");
const T = (hhmm, day = "2026-11-25") => new Date(`${day}T${hhmm}:00-03:00`).toISOString();

// Meeting agendada 10:00–11:00 com código abc-defg-hij.
const sched = (over = {}) => ({
  executive_id: EXEC.id, executive_email: EXEC.email, event_id: "ev1", start_at: T("10:00"), end_at: T("11:00"),
  title: "Reunião Clínica X", meeting_code: "abcdefghij", link_kind: "meet", external_org: false,
  clients: [{ email: "dono@clinicax.com", name: "Dono Clínica X" }], ...over,
});
let n = 0;
// Presença: entrou às `from`, saiu às `to` (HH:MM).
const pres = (who, from, to, over = {}) => ({
  pkey: `k${n++}`, conference_id: "conf1", meeting_code: "abcdefghij", identifier: who, identifier_type: who ? "email_address" : null,
  display_name: who || "Convidado", is_external: false, organizer_email: EXEC.email, endpoint_id: `ep${n}`,
  joined_at: T(from, over.day), left_at: T(to, over.day), ...over,
});
const run = (presences, scheduled = [sched()], now = NOW) =>
  auditMeetings({ scheduled, presences, executives: [EXEC, OTHER], cfg: CFG, now });

test("reunião normal: executivo e cliente juntos ≥ 10 min = REALIZADA; duração é a interseção", () => {
  const [r] = run([pres(EXEC.email, "09:58", "10:50"), pres("dono@clinicax.com", "10:05", "10:55", { is_external: true })]);
  assert.equal(r.status, "REALIZADA");
  assert.equal(r.together_min, 45);
  assert.equal(r.late, false);
});

test("atraso: executivo entra depois de início + 10 min", () => {
  const [r] = run([pres(EXEC.email, "10:25", "10:50"), pres("dono@clinicax.com", "10:00", "10:50", { is_external: true })]);
  assert.equal(r.status, "REALIZADA");
  assert.equal(r.late, true);
  assert.equal(r.late_min, 25);
});

test("reconexão: intervalos do executivo são unidos e o tempo junto não duplica", () => {
  const [r] = run([
    pres(EXEC.email, "10:00", "10:20"), pres(EXEC.email, "10:22", "10:50"),
    pres("dono@clinicax.com", "10:00", "10:50", { is_external: true }),
  ]);
  assert.equal(r.together_min, 48);
});

test("dois dispositivos ao mesmo tempo: intervalos sobrepostos não somam em dobro", () => {
  const [r] = run([
    pres(EXEC.email, "10:00", "10:40", { device_type: "web" }), pres(EXEC.email, "10:10", "10:45", { device_type: "android" }),
    pres("dono@clinicax.com", "10:00", "11:00", { is_external: true }),
  ]);
  assert.equal(r.together_min, 45);
  assert.deepEqual(mergeIntervals([{ s: 0, e: 10 }, { s: 5, e: 15 }, { s: 20, e: 30 }]), [{ s: 0, e: 15 }, { s: 20, e: 30 }]);
});

test("recorrente com o mesmo código: só conta o log da janela da ocorrência", () => {
  // log só da semana anterior (mesmo código) → esta ocorrência não teve ninguém
  const [r] = run([pres(EXEC.email, "10:00", "10:50", { day: "2026-11-18" }), pres("dono@clinicax.com", "10:00", "10:50", { day: "2026-11-18", is_external: true })]);
  assert.equal(r.status, "NINGUEM_ENTROU");
});

test("cliente sem conta Google (anônimo) conta como cliente", () => {
  const [r] = run([pres(EXEC.email, "10:00", "10:40"), pres(null, "10:02", "10:40", { display_name: "Dr. João", identifier_type: null })]);
  assert.equal(r.status, "REALIZADA");
});

test("cliente por telefone conta como cliente", () => {
  const [r] = run([pres(EXEC.email, "10:00", "10:30"), pres("+55 11 ***-**88", "10:01", "10:30", { identifier_type: "phone_number", device_type: "pstn_in" })]);
  assert.equal(r.status, "REALIZADA");
});

test("funcionário interno a mais na sala não é cliente", () => {
  const [r] = run([pres(EXEC.email, "10:00", "10:40"), pres("carla@icomtv.com.br", "10:00", "10:40")]);
  assert.equal(r.status, "CLIENTE_FALTOU");
  const [r2] = run([pres("carla@icomtv.com.br", "10:00", "10:40"), pres("dono@clinicax.com", "10:00", "10:40", { is_external: true })]);
  assert.equal(r2.status, "EXECUTIVO_FALTOU");
});

test("evento recusado, cancelado, dia inteiro ou só interno não vira reunião com cliente", () => {
  const ev = {
    id: "x", status: "confirmed", summary: "Reunião", hangoutLink: "https://meet.google.com/abc-defg-hij",
    start: { dateTime: "2026-11-25T10:00:00-03:00" }, end: { dateTime: "2026-11-25T11:00:00-03:00" },
    organizer: { email: "bruno@icomtv.com.br" },
    attendees: [{ email: "ana@icomtv.com.br", responseStatus: "accepted" }, { email: "dono@clinicax.com", displayName: "Dono" }],
  };
  const ok = scheduledFromEvent(ev, EXEC.email, CFG);
  assert.equal(ok.meeting_code, "abcdefghij");
  assert.equal(ok.clients[0].email, "dono@clinicax.com");
  assert.equal(scheduledFromEvent({ ...ev, attendees: [{ email: "ana@icomtv.com.br", responseStatus: "declined" }, ev.attendees[1]] }, EXEC.email, CFG), null);
  assert.equal(scheduledFromEvent({ ...ev, status: "cancelled" }, EXEC.email, CFG), null);
  assert.equal(scheduledFromEvent({ ...ev, start: { date: "2026-11-25" }, end: { date: "2026-11-26" } }, EXEC.email, CFG), null);
  assert.equal(scheduledFromEvent({ ...ev, attendees: [ev.attendees[0], { email: "x@icomtv.com.br" }] }, EXEC.email, CFG), null);
  const zoom = scheduledFromEvent({ ...ev, hangoutLink: undefined, location: "https://zoom.us/j/123" }, EXEC.email, CFG);
  assert.equal(zoom.link_kind, "externo");
  assert.equal(run([], [sched({ link_kind: "externo", meeting_code: null })])[0].status, "SEM_DADOS");
});

test("ninguém entrou; pendente se terminou há menos de 6h", () => {
  assert.equal(run([])[0].status, "NINGUEM_ENTROU");
  assert.equal(run([], [sched()], new Date(T("13:00")))[0].status, "PENDENTE");
  assert.equal(run([], [sched({ start_at: T("10:00", "2026-12-01"), end_at: T("11:00", "2026-12-01") })]).length, 0); // futura
});

test("executivo faltou, entrou depois que o cliente saiu, e reunião curta", () => {
  assert.equal(run([pres("dono@clinicax.com", "10:00", "10:20", { is_external: true })])[0].status, "EXECUTIVO_FALTOU");
  assert.equal(run([pres("dono@clinicax.com", "10:00", "10:15", { is_external: true }), pres(EXEC.email, "10:30", "10:40")])[0].status, "EXECUTIVO_FALTOU");
  const [c] = run([pres("dono@clinicax.com", "10:00", "10:30", { is_external: true }), pres(EXEC.email, "10:25", "10:40")]);
  assert.equal(c.status, "CURTA");
  assert.equal(c.together_min, 5);
});

test("todas as reuniões: evento interno conta e colega na sala é o outro lado; bloqueios sem Meet e foco ficam de fora", () => {
  const ev = {
    id: "i1", status: "confirmed", summary: "Reunião Pró Sorriso", hangoutLink: "https://meet.google.com/abc-defg-hij",
    start: { dateTime: "2026-11-25T10:00:00-03:00" }, end: { dateTime: "2026-11-25T11:00:00-03:00" },
    organizer: { email: EXEC.email, self: true }, attendees: [{ email: EXEC.email, self: true }, { email: "carla@icomtv.com.br", displayName: "Carla" }],
  };
  const s = scheduledFromEvent(ev, EXEC.email, ALL);
  assert.equal(s.clients[0].email, "carla@icomtv.com.br");
  assert.equal(scheduledFromEvent({ ...ev, attendees: undefined }, EXEC.email, ALL).clients.length, 0);
  assert.equal(scheduledFromEvent({ ...ev, hangoutLink: undefined }, EXEC.email, ALL), null);
  assert.equal(scheduledFromEvent({ ...ev, eventType: "focusTime" }, EXEC.email, ALL), null);
  const sc = [sched({ clients: [] })];
  const runAll = (ps) => auditMeetings({ scheduled: sc, presences: ps, executives: [EXEC], cfg: ALL, now: NOW });
  assert.equal(runAll([pres(EXEC.email, "10:00", "10:40"), pres("carla@icomtv.com.br", "10:00", "10:40")])[0].status, "REALIZADA");
  assert.equal(runAll([pres("carla@icomtv.com.br", "10:00", "10:40")])[0].status, "EXECUTIVO_FALTOU");
  assert.equal(runAll([])[0].status, "NINGUEM_ENTROU");
});

test("falta com o executivo em outra sala no mesmo horário fica registrada; link colado na descrição vale", () => {
  const [r] = run([
    pres("dono@clinicax.com", "10:01", "10:02", { is_external: true }),
    pres(EXEC.email, "09:56", "10:28", { conference_id: "outra", meeting_code: "zzzzzzzzzz", organizer_email: "miguel@icomtv.com.br" }),
  ]);
  assert.equal(r.status, "EXECUTIVO_FALTOU");
  assert.deepEqual(r.details.elsewhere, { organizer: "miguel@icomtv.com.br", code: "zzzzzzzzzz", minutes: 32 });
  const ev = {
    id: "d1", status: "confirmed", summary: "Reunião", description: "Entre pelo link meet.google.com/abc-defg-hij",
    start: { dateTime: "2026-11-25T10:00:00-03:00" }, end: { dateTime: "2026-11-25T11:00:00-03:00" }, organizer: { email: EXEC.email, self: true },
  };
  assert.equal(scheduledFromEvent(ev, EXEC.email, ALL).meeting_code, "abcdefghij");
});

test("link gerado pelo executivo: ninguém no link da agenda, executivo com cliente em outra sala dele = realizada em outro link", () => {
  const rows = run([
    pres(EXEC.email, "10:02", "10:45", { conference_id: "minha", meeting_code: "zzzzzzzzzz" }),
    pres("dono@clinicax.com", "10:03", "10:45", { conference_id: "minha", meeting_code: "zzzzzzzzzz", is_external: true }),
  ]);
  assert.equal(rows.length, 1); // não vira também "fora da agenda"
  assert.equal(rows[0].status, "REALIZADA");
  assert.equal(rows[0].together_min, 42);
  assert.deepEqual(rows[0].details.alt_link, { code: "zzzzzzzzzz", organizer: EXEC.email });
  // sala só com o executivo não conta
  assert.equal(run([pres(EXEC.email, "10:02", "10:45", { conference_id: "minha", meeting_code: "zzzzzzzzzz" })])[0].status, "NINGUEM_ENTROU");
});

test("reunião interna: mais de 4 pessoas @icommarketing (na agenda ou na sala) sai das métricas", () => {
  const IC = { ...ALL, internal_domains: ["icomtv.com.br", "icommarketing.com.br"] };
  const ic = (n) => `p${n}@icommarketing.com.br`;
  const ev = {
    id: "t1", status: "confirmed", summary: "Treinamento", hangoutLink: "https://meet.google.com/abc-defg-hij",
    start: { dateTime: "2026-11-25T10:00:00-03:00" }, end: { dateTime: "2026-11-25T11:00:00-03:00" }, organizer: { email: ic(0) },
    attendees: [EXEC.email, ic(1), ic(2), ic(3), ic(4), ic(5)].map((email) => ({ email, self: email === EXEC.email })),
  };
  assert.equal(scheduledFromEvent(ev, EXEC.email, IC).internal_count, 5);
  const audit = (sc, ps) => auditMeetings({ scheduled: sc, presences: ps, executives: [EXEC], cfg: IC, now: NOW });
  assert.equal(audit([sched({ internal_count: 5 })], [])[0].status, "INTERNA"); // pela agenda, mesmo sem ninguém na sala
  assert.equal(audit([sched({ internal_count: 4 })], [])[0].status, "NINGUEM_ENTROU"); // 4 não passa do limite
  const sala = [1, 2, 3, 4, 5].map((i) => pres(ic(i), "10:00", "10:30"));
  assert.equal(audit([sched({ internal_count: 1 })], [pres(EXEC.email, "10:00", "10:30"), ...sala])[0].status, "INTERNA"); // pela sala
  // fora da agenda com 5 pessoas @icommarketing não aparece
  assert.equal(audit([], [pres(EXEC.email, "15:00", "15:30", { conference_id: "c9", meeting_code: "zz" }), ...sala.map((p) => ({ ...p, conference_id: "c9", meeting_code: "zz", joined_at: T("15:00"), left_at: T("15:30") }))]).length, 0);
});

test("reunião fora da agenda: criada pelo executivo, com cliente, sem evento", () => {
  const rows = run([
    pres(EXEC.email, "15:00", "15:40", { conference_id: "conf9", meeting_code: "zzzzzzzzzz" }),
    pres("dono@outra.com", "15:01", "15:40", { conference_id: "conf9", meeting_code: "zzzzzzzzzz", is_external: true }),
  ], []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "REALIZADA_FORA_DA_AGENDA");
  assert.equal(rows[0].together_min, 39);
});

test("parser do log: entrada = saída − duração; código normalizado", () => {
  const p = presenceFromActivity(
    { id: { time: "2026-11-25T13:50:00.000Z" } },
    { name: "call_ended", parameters: [
      { name: "identifier", value: "Ana@IcomTV.com.br" }, { name: "duration_seconds", intValue: "3000" },
      { name: "meeting_code", value: "ABCDEFGHIJ" }, { name: "is_external", boolValue: false }, { name: "conference_id", value: "c1" },
    ] },
  );
  assert.equal(p.joined_at, "2026-11-25T13:00:00.000Z");
  assert.equal(p.meeting_code, "abcdefghij");
  assert.equal(p.identifier, "ana@icomtv.com.br");
  const p2 = presenceFromActivity(
    { id: { time: "2026-11-25T13:50:00.000Z" } },
    { name: "call_ended", parameters: [{ name: "duration_seconds", intValue: "3000" }, { name: "start_timestamp_seconds", intValue: String(Date.parse("2026-11-25T13:01:00Z") / 1000) }] },
  );
  assert.equal(p2.joined_at, "2026-11-25T13:01:00.000Z");
});

test("relatório: presença, faltas, ranking e semana segunda a domingo", () => {
  const r = weekRange("2026-11-26");
  assert.equal(r.from.toISOString(), "2026-11-23T03:00:00.000Z");
  assert.equal(r.to.toISOString(), "2026-11-30T03:00:00.000Z");
  const rows = [
    { executive: "Ana", status: "REALIZADA", together_min: 50, start_at: T("10:00"), clients: "X" },
    { executive: "Ana", status: "NINGUEM_ENTROU", together_min: 0, start_at: T("14:00"), clients: "Y" },
    { executive: "Ana", status: "SEM_DADOS", together_min: 0, start_at: T("16:00"), clients: "Z" },
    { executive: "Bruno", status: "CLIENTE_FALTOU", together_min: 0, start_at: T("09:00"), clients: "W", late: true, late_min: 12 },
  ];
  const s = summarize(rows.filter((x) => x.executive === "Ana"));
  assert.equal(s.faltas, 1);
  assert.equal(s.presenca, 50); // 1 ÷ (3 − 1 sem dados)
  const rep = buildWeeklyReport(rows, r);
  assert.match(rep.messages[0], /1\. Ana — 1 falta/);
  assert.match(rep.messages[1], /Qua 25\/11 14:00 · Y · ❌ Ninguém entrou/);
  assert.match(rep.messages[1], /⏰ \+12 min/);
});

test("banco: grava presenças, agenda e auditoria de forma idempotente; config pelo painel", async () => {
  const db = await createLocalDb();
  await asUser(db, DEMO_USER);
  await rpc(db, "whoami");
  const ex = await rpc(db, "meet_admin_save_executive", { p: { name: "Ana Exec", email: "Ana@IcomTV.com.br" } });
  await assert.rejects(rpc(db, "meet_admin_save_executive", { p: { name: "Dup", email: "ana@icomtv.com.br" } }));
  await rpc(db, "meet_admin_save_settings", { p: { internal_domains: ["icomtv.com.br", "IcomMarketing.com.br"], recipients: ["(11) 99999-8888"] } });
  const rt = await rpc(db, "meet_runtime");
  assert.deepEqual(rt.settings.internal_domains.sort(), ["icommarketing.com.br", "icomtv.com.br"]);
  assert.deepEqual(rt.settings.recipients, ["11999998888"]);
  assert.equal(rt.executives[0].email, "ana@icomtv.com.br");

  const p = [pres("ana@icomtv.com.br", "10:00", "10:50")];
  assert.equal(await rpc(db, "meet_save_presences", { p }), 1);
  assert.equal(await rpc(db, "meet_save_presences", { p }), 1); // upsert
  assert.equal(Number((await db.query("select count(*) n from meet_presences")).rows[0].n), 1);

  const from = T("00:00", "2026-11-24");
  const to = T("00:00", "2026-12-01");
  await rpc(db, "meet_save_scheduled", { p_executive: ex.id, p_from: from, p_to: to, p: [sched()] });
  await rpc(db, "meet_save_scheduled", { p_executive: ex.id, p_from: from, p_to: to, p: [sched()] });
  assert.equal(Number((await db.query("select count(*) n from meet_scheduled")).rows[0].n), 1);

  const row = { ...run(p)[0], executive_id: ex.id, audit_key: `${ex.id}|ev1` };
  await rpc(db, "meet_save_audit", { p_from: from, p_to: to, p: [row] });
  await rpc(db, "meet_save_audit", { p_from: from, p_to: to, p: [row] });
  const week = await rpc(db, "meet_week", { p_from: from, p_to: to });
  assert.equal(week.length, 1);
  assert.equal(week[0].executive, "Ana Exec");
  const miss = { ...row, audit_key: `${ex.id}|ev2`, event_id: "ev2", start_at: T("14:00"), end_at: T("15:00"), status: "NINGUEM_ENTROU", together_min: 0 };
  const sd = { ...row, audit_key: `${ex.id}|ev3`, event_id: "ev3", start_at: T("16:00"), end_at: T("17:00"), status: "SEM_DADOS", together_min: 0 };
  await rpc(db, "meet_save_audit", { p_from: from, p_to: to, p: [row, miss, sd] });
  const dash = await rpc(db, "meet_dash", { p_from: from, p_to: to });
  assert.equal(dash.team.agendadas, 3);
  assert.equal(dash.team.faltas, 1);
  assert.equal(dash.team.presenca, 50);
  assert.equal(dash.executives[0].name, "Ana Exec");
  assert.equal(dash.executives[0].faltas, 1);
  assert.equal(dash.meetings.length, 3);
  assert.equal(dash.by_day[0].faltas, 1);
  await rpc(db, "meet_admin_save_executive", { p: { id: ex.id, name: "Ana Exec", email: "ana@icomtv.com.br", team: "redes" } });
  assert.equal((await rpc(db, "meet_dash", { p_from: from, p_to: to, p_team: "black" })).meetings.length, 0);
  assert.equal((await rpc(db, "meet_dash", { p_from: from, p_to: to, p_team: "redes" })).meetings.length, 3);
  await rpc(db, "meet_admin_save_settings", { p: { all_meetings: false } });
  assert.equal((await rpc(db, "meet_runtime")).settings.all_meetings, false);
  const intl = { ...row, audit_key: `${ex.id}|ev4`, event_id: "ev4", start_at: T("17:00"), end_at: T("18:00"), status: "INTERNA", together_min: 0 };
  await rpc(db, "meet_save_audit", { p_from: from, p_to: to, p: [row, miss, sd, intl] });
  const d2 = await rpc(db, "meet_dash", { p_from: from, p_to: to });
  assert.equal(d2.team.agendadas, 3); // a interna não conta
  assert.equal(d2.meetings.length, 3);
  assert.equal(d2.sync.internal, 1);
  assert.equal((await rpc(db, "meet_week", { p_from: from, p_to: to })).length, 3);
  await rpc(db, "meet_admin_save_settings", { p: { internal_meeting_max: 6, internal_meeting_domain: " IcomMarketing.com.br " } });
  const rs = (await rpc(db, "meet_runtime")).settings;
  assert.equal(rs.internal_meeting_max, 6);
  assert.equal(rs.internal_meeting_domain, "icommarketing.com.br");
  const adm = await rpc(db, "meet_admin_get");
  assert.equal(adm.executives[0].team, "redes");
  assert.equal(adm.executives[0].meetings_30d >= 0, true);
});

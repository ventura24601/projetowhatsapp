// Sincronização: busca log do Meet + agendas, cruza e grava (idempotente). Reprocessa os últimos N dias.
import { fetchCalendarEvents, fetchMeetPresences, googleConfigured } from "./google.mjs";
import { DEFAULTS, auditMeetings, scheduledFromEvent } from "./match.mjs";

const DAY = 864e5;

// Meia-noite (horário de Brasília) de N dias atrás.
export function daysAgoBRT(n, now = new Date()) {
  const ymd = new Date(now.getTime() - 3 * 3600e3 - n * DAY).toISOString().slice(0, 10);
  return new Date(`${ymd}T00:00:00-03:00`);
}

/**
 * @param rpc   função (nome, args) → dados; pode ser null no dry-run sem banco
 * @param opts  { days=3, dryRun=false, onlyExec (e-mail), executives, settings, now, onRaw }
 */
export async function syncMeetings(rpc, opts = {}) {
  if (!googleConfigured()) return { ok: false, skipped: "GOOGLE_SERVICE_ACCOUNT_JSON / GOOGLE_ADMIN_EMAIL não configuradas" };
  const now = opts.now || new Date();
  const days = opts.days ?? 3;
  const runtime = opts.executives ? null : await rpc("meet_runtime", {});
  const cfg = { ...DEFAULTS, ...(runtime?.settings || {}), ...(opts.settings || {}) };
  let executives = opts.executives || runtime.executives;
  executives = executives.filter((x) => x.active !== false);
  if (opts.onlyExec) executives = executives.filter((x) => x.email.toLowerCase() === opts.onlyExec.toLowerCase());
  if (!executives.length) return { ok: false, error: "Nenhum executivo ativo cadastrado" };

  const from = daysAgoBRT(days, now);
  const to = now;
  // Margem antes da janela para pegar quem entrou antes de uma reunião do início da janela.
  const presences = await fetchMeetPresences({ from: new Date(from.getTime() - 2 * 3600e3), to, onRaw: opts.onRaw });

  const scheduled = [];
  const errors = [];
  await Promise.all(executives.map(async (x) => {
    try {
      const events = await fetchCalendarEvents({ email: x.email, from, to: new Date(to.getTime() + DAY) });
      const list = events.map((ev) => scheduledFromEvent(ev, x.email, cfg)).filter(Boolean)
        .filter((s) => Date.parse(s.start_at) < to.getTime());
      scheduled.push(...list.map((s) => ({ ...s, executive_id: x.id, executive_email: x.email, executive_name: x.name })));
      if (!opts.dryRun) {
        await rpc("meet_save_scheduled", { p_executive: x.id, p_from: from.toISOString(), p_to: to.toISOString(), p: list });
      }
    } catch (e) {
      errors.push(`${x.email}: ${e.message}`);
    }
  }));

  const rows = auditMeetings({ scheduled, presences, executives, cfg, now });
  // No dry-run de um executivo, "fora da agenda" de outros não interessa.
  const audit = opts.onlyExec ? rows.filter((r) => executives.some((x) => x.id === r.executive_id)) : rows;

  const result = {
    ok: errors.length === 0,
    from: from.toISOString(),
    to: to.toISOString(),
    presences: presences.length,
    scheduled: scheduled.length,
    audited: audit.length,
    errors,
  };
  if (!opts.dryRun) {
    // Erro na agenda de alguém: não regrava a auditoria (evita marcar falta por falta de dados).
    if (!errors.length) {
      await rpc("meet_save_presences", { p: presences });
      await rpc("meet_save_audit", { p_from: from.toISOString(), p_to: to.toISOString(), p: audit });
    } else {
      await rpc("meet_save_presences", { p: presences });
    }
    await rpc("meet_log", { p_kind: "sync", p_result: result });
  }
  return { ...result, rows: audit, scheduledList: scheduled, executives };
}

// Relatório semanal de reuniões (texto para WhatsApp).
export const STATUS = {
  REALIZADA: "✅ Realizada",
  REALIZADA_FORA_DA_AGENDA: "⭐ Fora da agenda",
  CURTA: "⚠️ Curta",
  CLIENTE_FALTOU: "🙋 Cliente faltou",
  EXECUTIVO_FALTOU: "❌ Executivo faltou",
  NINGUEM_ENTROU: "❌ Ninguém entrou",
  SEM_DADOS: "❔ Sem dados",
  PENDENTE: "⏳ Pendente",
  INTERNA: "🏢 Interna",
};
const DOW = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const brt = (iso) => new Date(Date.parse(iso) - 3 * 3600e3);
const dd = (d) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const hm = (d) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
export const hmm = (min) => `${Math.floor(min / 60)}h${String(Math.round(min % 60)).padStart(2, "0")}`;

// Semana (segunda a domingo, horário de Brasília) que contém a data; sem data = semana anterior.
export function weekRange(dateStr, now = new Date()) {
  const base = dateStr ? new Date(`${dateStr}T12:00:00-03:00`) : new Date(now.getTime() - 7 * 864e5);
  const local = brt(base.toISOString());
  const back = (local.getUTCDay() + 6) % 7; // dias desde segunda
  const monday = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back));
  const from = new Date(`${monday.toISOString().slice(0, 10)}T00:00:00-03:00`);
  return { from, to: new Date(from.getTime() + 7 * 864e5) };
}

export function summarize(rows) {
  const by = (s) => rows.filter((r) => r.status === s).length;
  const scheduled = rows.filter((r) => r.status !== "REALIZADA_FORA_DA_AGENDA");
  const done = rows.filter((r) => r.status === "REALIZADA" || r.status === "REALIZADA_FORA_DA_AGENDA");
  const base = scheduled.length - by("SEM_DADOS") - by("PENDENTE");
  const total = done.reduce((n, r) => n + (r.together_min || 0), 0);
  return {
    agendadas: scheduled.length,
    realizadas: done.length,
    fora: by("REALIZADA_FORA_DA_AGENDA"),
    faltas: by("EXECUTIVO_FALTOU") + by("NINGUEM_ENTROU"),
    cliente_faltou: by("CLIENTE_FALTOU"),
    curtas: by("CURTA"),
    atrasos: rows.filter((r) => r.late).length,
    sem_dados: by("SEM_DADOS"),
    pendentes: by("PENDENTE"),
    presenca: base > 0 ? Math.round((100 * (by("REALIZADA") + by("CURTA") + by("CLIENTE_FALTOU"))) / base) : null,
    total_min: total,
    media_min: done.length ? Math.round(total / done.length) : null,
  };
}

const line = (s) =>
  `${s.agendadas} agendadas · ${s.realizadas} realizadas${s.fora ? ` (${s.fora} fora da agenda)` : ""} · *${s.faltas} falta(s)* · ` +
  `${s.cliente_faltou} cliente faltou · ${s.curtas} curta(s) · ${s.atrasos} atraso(s)`;

export function buildWeeklyReport(rows, { from, to }, { maxLen = 3500 } = {}) {
  const period = `${dd(brt(from.toISOString()))} a ${dd(brt(new Date(to.getTime() - 1).toISOString()))}`;
  const team = summarize(rows);
  const execs = [...new Set(rows.map((r) => r.executive))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const per = execs.map((name) => ({ name, rows: rows.filter((r) => r.executive === name), s: summarize(rows.filter((r) => r.executive === name)) }));

  const head = [`*📅 Reuniões com clientes — semana ${period}*`, ""];
  if (!rows.length) return { title: `Reuniões ${period}`, messages: [[...head, "Nenhuma reunião com cliente registrada na semana."].join("\n")], team };

  head.push(`*Equipe:* ${line(team)}`);
  head.push(`Presença ${team.presenca ?? "—"}% · tempo total ${hmm(team.total_min)}${team.pendentes ? ` · ${team.pendentes} pendente(s)` : ""}${team.sem_dados ? ` · ${team.sem_dados} sem dados` : ""}`, "");
  const rank = [...per].sort((a, b) => b.s.faltas - a.s.faltas || a.name.localeCompare(b.name, "pt-BR"));
  head.push("*🏁 Ranking de faltas*");
  rank.forEach((p, i) => head.push(`${i + 1}. ${p.name} — ${p.s.faltas} falta(s)`));
  head.push("", "*👤 Por executivo*");
  for (const p of rank) {
    head.push(`*${p.name}* — ${line(p.s)}`);
    head.push(`   Presença ${p.s.presenca ?? "—"}% · total ${hmm(p.s.total_min)} · média ${p.s.media_min == null ? "—" : `${p.s.media_min} min`}`);
  }

  const details = [];
  let cur = `*📋 Detalhamento — semana ${period}*`;
  for (const p of rank) {
    const block = [`\n*${p.name}*`];
    for (const r of p.rows) {
      const d = brt(r.start_at);
      const who = r.clients || r.title || "—";
      const dur = r.together_min ? ` · ${r.together_min} min` : "";
      const late = r.late ? ` · ⏰ +${r.late_min} min` : "";
      block.push(`${DOW[d.getUTCDay()]} ${dd(d)} ${hm(d)} · ${who.slice(0, 60)} · ${STATUS[r.status] || r.status}${dur}${late}`);
    }
    const text = block.join("\n");
    if (cur.length + text.length > maxLen) {
      details.push(cur);
      cur = `*📋 Detalhamento (cont.)*${text}`;
    } else cur += text;
  }
  details.push(cur);
  return { title: `Reuniões ${period}`, messages: [head.join("\n"), ...details], team, per };
}

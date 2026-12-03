#!/usr/bin/env node
// Monitor de reuniões — comandos locais (lê o .env do projeto).
//
//   npm run reunioes -- teste --exec fulano@icomtv.com.br [--dias 7] [--dominios icomtv.com.br,outro.com.br] [--raw]
//       Dry-run: busca log do Meet + agenda, cruza e imprime a tabela. NÃO grava nem envia nada.
//   npm run relatorio_reunioes -- --semana 2026-11-24 [--enviar]
//       Gera o relatório da semana que contém a data (padrão: semana anterior). Só envia com --enviar.
//   npm run reunioes -- sync [--dias 3]
//       Mesma sincronização da rotina diária (grava no banco).
import { syncMeetings, weeklyReport } from "../netlify/lib/meetings/index.mjs";
import { STATUS } from "../netlify/lib/meetings/report.mjs";
import { adminRpc } from "../netlify/lib/supabase.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith("--") ? argv.shift() : "relatorio";
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
};
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "—");

async function teste() {
  const email = flag("exec");
  if (!email || email === true) throw new Error("Informe --exec email@dominio");
  const days = Number(flag("dias") || 7);
  let executives;
  let settings = {};
  try {
    const rt = await adminRpc("meet_runtime", {});
    settings = rt.settings;
    executives = rt.executives.filter((x) => x.email === email.toLowerCase());
  } catch {
    executives = [];
  }
  if (!executives.length) executives = [{ id: "dry-run", name: email, email: email.toLowerCase(), active: true }];
  if (flag("dominios")) settings = { ...settings, internal_domains: String(flag("dominios")).split(",").map((s) => s.trim().toLowerCase()) };
  let rawShown = 0;
  const r = await syncMeetings(null, {
    days,
    dryRun: true,
    onlyExec: email,
    executives,
    settings,
    onRaw: flag("raw") ? (item, ev) => { if (rawShown++ < 3) console.log("RAW", JSON.stringify({ id: item.id, actor: item.actor, event: ev }, null, 1)); } : undefined,
  });
  if (r.skipped || r.error) return console.log(r.skipped || r.error);
  console.log(`\nJanela ${fmt(r.from)} → ${fmt(r.to)} · ${r.presences} eventos call_ended no domínio · ${r.scheduled} reuniões com cliente na agenda de ${email}`);
  if (r.errors.length) console.log("Erros:", r.errors);
  console.table(r.rows.map((x) => ({
    início: fmt(x.start_at),
    título: (x.title || "").slice(0, 32),
    clientes: (x.clients || "").slice(0, 30),
    status: STATUS[x.status] || x.status,
    "exec entrou": fmt(x.exec_joined_at),
    atraso: x.late ? `${x.late_min} min` : "",
    "juntos (min)": x.together_min,
  })));
  console.log("Nada foi gravado nem enviado (dry-run).");
}

async function relatorio() {
  const week = flag("semana");
  const send = Boolean(flag("enviar"));
  const r = await weeklyReport(adminRpc, { week: week === true ? undefined : week, send });
  r.messages.forEach((m, i) => console.log(`\n----- mensagem ${i + 1}/${r.messages.length} -----\n${m}`));
  console.log(send ? `\nEnvio: ${JSON.stringify(r.delivery)}` : "\n(não enviado — use --enviar para mandar no WhatsApp)");
}

async function sync() {
  const r = await syncMeetings(adminRpc, { days: Number(flag("dias") || 3) });
  const { rows, scheduledList, executives, ...summary } = r;
  console.log(summary);
}

const run = { teste, relatorio, sync }[cmd];
if (!run) {
  console.log("Comandos: teste | relatorio | sync");
  process.exit(1);
}
run().catch((e) => {
  console.error("Erro:", e.message);
  process.exit(1);
});

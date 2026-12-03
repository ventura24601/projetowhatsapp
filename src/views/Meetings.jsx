import { Fragment, useEffect, useState } from "react";
import { rpc } from "../api.js";
import { ago, fmtDateTime, fmtDay, fmtNum, fmtTime } from "../lib/format.js";
import { Card, Delta, Empty, ErrorBox, Kpi, Pill, Seg, useData } from "../components/ui.jsx";

// Monitor de reuniões dos executivos com clientes (Google Meet × agenda).
export const STATUS = {
  REALIZADA: { label: "Realizada", cls: "p-g" },
  REALIZADA_FORA_DA_AGENDA: { label: "Fora da agenda", cls: "p-b" },
  CURTA: { label: "Curta", cls: "p-a" },
  CLIENTE_FALTOU: { label: "Convidado faltou", cls: "p-n" },
  EXECUTIVO_FALTOU: { label: "Executivo faltou", cls: "p-r" },
  NINGUEM_ENTROU: { label: "Ninguém entrou", cls: "p-r" },
  SEM_DADOS: { label: "Sem dados", cls: "p-n" },
  PENDENTE: { label: "Pendente", cls: "p-n" },
  INTERNA: { label: "Interna", cls: "p-n" },
};
const FILTERS = [
  { value: "todas", label: "Todas", test: () => true },
  { value: "faltas", label: "Faltas", test: (m) => m.status === "EXECUTIVO_FALTOU" || m.status === "NINGUEM_ENTROU" },
  { value: "atrasos", label: "Atrasos", test: (m) => m.late },
  { value: "curtas", label: "Curtas", test: (m) => m.status === "CURTA" },
  { value: "cliente", label: "Convidado faltou", test: (m) => m.status === "CLIENTE_FALTOU" },
  { value: "fora", label: "Fora da agenda", test: (m) => m.status === "REALIZADA_FORA_DA_AGENDA" },
  { value: "outras", label: "Sem dados / pendentes", test: (m) => m.status === "SEM_DADOS" || m.status === "PENDENTE" },
];
const hm = (min) => (min == null ? "—" : `${Math.floor(min / 60)}h${String(Math.round(min) % 60).padStart(2, "0")}`);
const pct = (n) => (n == null ? "—" : `${n}%`);
const WEEKDAY = (iso) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short" }).replace(".", "");
const KIND = { executivo: "Executivo", cliente: "Convidado", interno: "Interno" };

function DayChart({ rows }) {
  if (!rows.length) return <Empty>Nenhuma reunião no período.</Empty>;
  const max = Math.max(1, ...rows.map((d) => d.realizadas + d.faltas + d.outras));
  return (
    <>
      <div className="hd-cols" role="img" aria-label="Reuniões por dia: aconteceram, faltas e sem dados">
        {rows.map((d) => (
          <div key={d.day} className="hd-col" title={`${fmtDay(d.day)}: ${d.realizadas} aconteceram · ${d.faltas} falta(s) · ${d.outras} sem dados/pendentes`}>
            <span className="hd-v">{d.realizadas + d.faltas + d.outras || ""}</span>
            <span className="mt-stack" style={{ height: `${(100 * (d.realizadas + d.faltas + d.outras)) / max}%` }}>
              {d.faltas > 0 && <span className="mt-f" style={{ flexGrow: d.faltas }} />}
              {d.outras > 0 && <span className="mt-o" style={{ flexGrow: d.outras }} />}
              {d.realizadas > 0 && <span className="mt-r" style={{ flexGrow: d.realizadas }} />}
            </span>
            <span className="hd-d">{fmtDay(d.day)}</span>
          </div>
        ))}
      </div>
      <div className="mt-legend">
        <span><i className="mt-r" /> Aconteceram</span>
        <span><i className="mt-f" /> Faltas do executivo</span>
        <span><i className="mt-o" /> Sem dados / pendentes</span>
      </div>
    </>
  );
}

export default function Meetings({ ctx }) {
  const [exec, setExec] = useState("");
  // O seletor Todos / Black / Redes do topo filtra pelo time do executivo (cadastrado em Cadastros → Reuniões).
  const team = ctx.inst || "";
  const [filter, setFilter] = useState("todas");
  const [open, setOpen] = useState(null);
  useEffect(() => setExec(""), [team]);
  const { data, error, loading } = useData(
    () => rpc("meet_dash", { p_from: ctx.from, p_to: ctx.to, p_executive: exec || null, p_team: team || null }),
    [ctx.from, ctx.to, exec, team]
  );
  const t = data?.team || {};
  const p = data?.team_prev || {};
  const execs = data?.executives || [];
  const sync = data?.sync;
  const f = FILTERS.find((x) => x.value === filter);
  const meetings = (data?.meetings || []).filter(f.test);
  const counts = Object.fromEntries(FILTERS.map((x) => [x.value, (data?.meetings || []).filter(x.test).length]));

  return (
    <div className="stack">
      <ErrorBox error={error} />
      <p className="note">
        Todas as reuniões com Meet da agenda de cada executivo, cruzadas com o registro de presença do Google Meet (só
        quem entrou, quando e por quanto tempo). <b>Convidado</b> é qualquer outra pessoa na sala. <b>Falta</b> = executivo não entrou ou ninguém entrou (se a reunião não ia
        acontecer, o evento devia ter sido cancelado). <b>Presença</b> = (realizadas + curtas + convidado faltou) ÷ (agendadas −
        sem dados − pendentes). Atualiza todo dia às 7h.
        {sync && <> Última atualização: <b>{sync.at ? ago(sync.at) : "ainda não rodou"}</b>{sync.result?.error && <> — <span className="bad-t">erro: {sync.result.error}</span></>}.</>}
      </p>

      {sync?.internal > 0 && (
        <div className="sub">
          🏢 {fmtNum(sync.internal)} reunião(ões) interna(s) no período ficaram fora dos números (mais de {sync.internal_rule?.max ?? 4} pessoas
          @{sync.internal_rule?.domain || "icommarketing.com.br"}). A regra fica em Cadastros → Reuniões (Meet).
        </div>
      )}

      {sync && !sync.executives && (
        <div className="callout">Nenhum executivo cadastrado. Cadastre em Cadastros → Reuniões (Meet).</div>
      )}

      <div className="row wrap">
        <label className="row">Executivo
          <select className="input" value={exec} onChange={(e) => setExec(e.target.value)}>
            <option value="">Todos</option>
            {execs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
      </div>

      <div className="kpis">
        <Kpi label="Reuniões agendadas" value={fmtNum(t.agendadas ?? 0)} delta={<Delta now={t.agendadas} prev={p.agendadas} fmt={fmtNum} />} sub={t.fora ? ` + ${t.fora} fora da agenda` : null} />
        <Kpi label="Realizadas" value={fmtNum(t.realizadas ?? 0)} sub={t.curtas ? `${fmtNum(t.curtas)} curta(s) à parte` : null} />
        <Kpi label="Faltas do executivo" tone={t.faltas ? "bad" : ""} value={fmtNum(t.faltas ?? 0)} delta={<Delta now={t.faltas} prev={p.faltas} better="down" fmt={fmtNum} />}
          sub={t.faltas ? ` ${fmtNum(t.executivo_faltou)} não entrou · ${fmtNum(t.ninguem_entrou)} ninguém entrou` : null} />
        <Kpi label="Presença" value={pct(t.presenca)} delta={<Delta now={t.presenca} prev={p.presenca} fmt={(v) => `${v} p.p.`} />} />
        <Kpi label="Atrasos" value={fmtNum(t.atrasos ?? 0)} sub={t.cliente_faltou ? `${fmtNum(t.cliente_faltou)} vez(es) o convidado faltou` : null} />
        <Kpi label="Tempo em reunião" value={hm(t.total_min ?? 0)} sub={t.media_min != null ? `média ${hm(t.media_min)} por reunião` : null} />
      </div>

      <Card title="Executivos" hint="Ordenado por faltas no período. Clique para ver só as reuniões dele.">
        {execs.length === 0 ? <Empty>{loading ? "Carregando…" : "Nenhum executivo cadastrado."}</Empty> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr><th>Executivo</th><th>Agendadas</th><th>Realizadas</th><th>Faltas</th><th>Convidado faltou</th><th>Curtas</th><th>Atrasos</th><th>Presença</th><th>Tempo total</th><th>Média</th></tr>
              </thead>
              <tbody>
                {execs.map((x) => (
                  <tr key={x.id} className={`click ${x.active ? "" : "muted"}`} onClick={() => setExec(exec === x.id ? "" : x.id)}>
                    <td><b>{x.name}</b><div className="sub">{x.team ? `${x.team === "redes" ? "Redes" : "Black"} · ` : ""}{x.email}</div></td>
                    <td>{fmtNum(x.agendadas ?? 0)}{x.fora ? <div className="sub">+{x.fora} fora</div> : null}</td>
                    <td>{fmtNum(x.realizadas ?? 0)}</td>
                    <td>{x.faltas ? <Pill cls="p-r">{x.faltas}</Pill> : "0"}{x.prev_faltas != null && <div className="sub">antes: {x.prev_faltas}</div>}</td>
                    <td>{fmtNum(x.cliente_faltou ?? 0)}</td>
                    <td>{fmtNum(x.curtas ?? 0)}</td>
                    <td>{x.atrasos ? <Pill cls="p-a">{x.atrasos}</Pill> : "0"}</td>
                    <td><b>{pct(x.presenca)}</b></td>
                    <td>{hm(x.total_min ?? 0)}</td>
                    <td>{hm(x.media_min)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Reuniões por dia">
        <DayChart rows={data?.by_day || []} />
      </Card>

      <Card title={`Reuniões (${meetings.length})`} hint="Clique numa reunião para ver quem entrou e por quanto tempo.">
        <Seg value={filter} onChange={setFilter} options={FILTERS.map((x) => ({ value: x.value, label: `${x.label} · ${counts[x.value]}` }))} />
        {meetings.length === 0 ? <Empty>{loading ? "Carregando…" : "Nenhuma reunião neste filtro."}</Empty> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Quando</th><th>Executivo</th><th>Reunião / convidados</th><th>Status</th><th>Executivo entrou</th><th>Juntos</th></tr></thead>
              <tbody>
                {meetings.map((m) => {
                  const st = STATUS[m.status] || { label: m.status, cls: "p-n" };
                  return (
                    <Fragment key={m.key}>
                      <tr className="click" onClick={() => setOpen(open === m.key ? null : m.key)}>
                        <td className="nowrap">{WEEKDAY(m.start_at)} {fmtDateTime(m.start_at)}</td>
                        <td>{m.executive}</td>
                        <td><b>{m.title}</b><div className="sub">{m.clients || "—"}</div></td>
                        <td>
                          <Pill cls={st.cls}>{st.label}</Pill>
                          {m.reason && <div className="sub">{m.reason}</div>}
                          {m.alt_link && <div className="sub" title="Ninguém usou o link da agenda; a reunião aconteceu em outro link do Meet no mesmo horário.">↪ feita em outro link{m.alt_link.organizer ? ` (de ${m.alt_link.organizer.split("@")[0]})` : ""}</div>}
                          {m.elsewhere && <div className="sub" title="O executivo não entrou no link da agenda, mas estava em outra sala do Meet no mesmo horário.">↪ estava em outra sala{m.elsewhere.organizer ? ` (de ${m.elsewhere.organizer.split("@")[0]})` : ""} · {m.elsewhere.minutes} min</div>}
                        </td>
                        <td>{m.exec_joined_at ? fmtTime(m.exec_joined_at) : "—"}{m.late && <> <Pill cls="p-a">+{m.late_min} min</Pill></>}</td>
                        <td>{m.together_min ? `${m.together_min} min` : "—"}</td>
                      </tr>
                      {open === m.key && (
                        <tr className="detail">
                          <td colSpan={6}>
                            {m.participants?.length ? (
                              <ul className="mt-people">
                                {m.participants.map((x, i) => <li key={i}><b>{x.name}</b> · {KIND[x.kind] || x.kind} · {x.minutes} min na sala</li>)}
                              </ul>
                            ) : <span className="sub">Nenhum registro de presença no Meet para esta reunião.</span>}
                            {m.elsewhere && (
                              <div className="callout">
                                No horário, {m.executive} estava em outra sala do Meet{m.elsewhere.organizer ? <> criada por <b>{m.elsewhere.organizer}</b></> : ""} por {m.elsewhere.minutes} min (código {m.elsewhere.code || "—"}).
                                O link da agenda não foi usado por ela/ele.
                              </div>
                            )}
                            <div className="sub">Agendada {fmtTime(m.start_at)}–{fmtTime(m.end_at)}</div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

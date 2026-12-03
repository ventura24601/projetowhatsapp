import { useState } from "react";
import { rpc, webhookUrl, DEMO, manageUser } from "../api.js";
import { ago, fmtNum } from "../lib/format.js";
import { Card, Empty, ErrorBox, Modal, Pill, Seg, useData } from "../components/ui.jsx";

const TABS = [
  { value: "numeros", label: "Números monitorados" },
  { value: "time", label: "Atendentes" },
  { value: "novos", label: "Números não cadastrados" },
  { value: "sla", label: "Expediente e SLA" },
  { value: "ignorar", label: "Mensagens ignoradas" },
  { value: "reunioes", label: "Reuniões (Meet)" },
  { value: "users", label: "Usuários" },
];

// Reprocessa grupos (após mudar quem é do time), um por vez, mostrando progresso.
async function rebuild(groupIds, onProgress) {
  for (let i = 0; i < groupIds.length; i++) {
    onProgress?.(i, groupIds.length);
    await rpc("admin_rebuild_group", { p_group: groupIds[i] });
  }
  onProgress?.(groupIds.length, groupIds.length);
}

export default function Settings({ ctx }) {
  const [tab, setTab] = useState("numeros");
  if (!ctx.isAdmin) return <Empty>Apenas administradores acessam os cadastros.</Empty>;
  return (
    <div className="stack">
      <Seg value={tab} onChange={setTab} options={TABS} />
      {tab === "numeros" && <Instances ctx={ctx} />}
      {tab === "time" && <Attendants />}
      {tab === "novos" && <Unknown ctx={ctx} />}
      {tab === "sla" && <SlaSettings />}
      {tab === "ignorar" && <IgnoredMessages />}
      {tab === "reunioes" && <MeetSettings />}
      {tab === "users" && <Users />}
    </div>
  );
}

function Instances({ ctx }) {
  const [shown, setShown] = useState({});
  const [err, setErr] = useState(null);
  async function save(i, patch) {
    try {
      await rpc("save_instance", { p: { id: i.id, ...patch } });
      ctx.reloadInstances();
    } catch (e) {
      setErr(e.message);
    }
  }
  return (
    <>
      <ErrorBox error={err} />
      <p className="note">
        Cada número monitorado é uma instância da Z-API (o número do supervisor que está em todos os grupos). Na Z-API, abra a
        instância → <b>Webhooks</b> → cole a URL abaixo em <b>“Ao receber”</b> e ative <b>“Notificar as enviadas por mim também”</b>,
        para contar as respostas do próprio supervisor.
      </p>
      <div className="grid g2">
        {ctx.instances.map((i) => (
          <Card key={i.id} title={<span className="row"><input type="color" value={i.color} onChange={(e) => save(i, { color: e.target.value })} aria-label="Cor" /> {i.name}</span>}
            hint={`Último evento: ${ago(i.last_event_at)} · ${fmtNum(i.groups)} grupos · ${fmtNum(i.messages_24h)} mensagens em 24h`}
            action={<Pill cls={i.active ? "p-g" : "p-n"}>{i.active ? "ativo" : "pausado"}</Pill>}>
            <div className="form">
              <label>Nome
                <input className="input" defaultValue={i.name} onBlur={(e) => e.target.value !== i.name && save(i, { name: e.target.value })} />
              </label>
              <label>URL do webhook (Z-API → “Ao receber”)
                <div className="row">
                  <input className="input mono" readOnly value={shown[i.id] ? webhookUrl(i) : webhookUrl(i).replace(/token=.*/, "token=••••••••")} />
                  <button className="btn ghost small" onClick={() => setShown({ ...shown, [i.id]: !shown[i.id] })}>{shown[i.id] ? "Ocultar" : "Mostrar"}</button>
                  <button className="btn small" onClick={() => navigator.clipboard.writeText(webhookUrl(i))}>Copiar</button>
                </div>
              </label>
              <div className="sub">Número conectado: {i.connected_phone || "ainda não identificado (aparece no 1º evento)"}</div>
              <label className="check"><input type="checkbox" checked={i.supervisor_is_team} onChange={(e) => save(i, { supervisor_is_team: e.target.checked })} /> Mensagens do supervisor contam como resposta do time</label>
              <label className="check"><input type="checkbox" checked={i.active} onChange={(e) => save(i, { active: e.target.checked })} /> Receber mensagens deste número</label>
              <div>
                <button className="btn ghost small" onClick={() => confirm("Gerar novo token? A URL antiga para de funcionar e precisa ser trocada na Z-API.") && save(i, { regenerate_secret: true })}>Gerar novo token</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
      {DEMO && <p className="note">Modo demonstração: a URL acima aponta para o servidor local.</p>}
    </>
  );
}

const EMPTY = { name: "", phone: "", lid: "", area: "", products: [], active: true, team: "atendimento" };

function Attendants() {
  const list = useData(() => rpc("list_attendants"), []);
  const [edit, setEdit] = useState(null);
  const [progress, setProgress] = useState(null);
  return (
    <>
      <p className="note">
        Só os números cadastrados aqui (além do próprio supervisor) contam como “time”. Todo o resto do grupo é tratado
        como cliente. Quem for cadastrado como <b>Helpdesk</b> (time interno) fica neutro: não conta como cliente nem como
        atendente, não abre espera e não entra no SLA. Ao cadastrar ou alterar alguém, o histórico dos grupos dessa pessoa
        é recalculado.
      </p>
      {progress && <div className="callout">Recalculando grupos… {progress.done}/{progress.total}</div>}
      <Card title={`${(list.data || []).filter((a) => a.team !== "helpdesk").length} atendentes · ${(list.data || []).filter((a) => a.team === "helpdesk").length} helpdesk`} action={<button className="btn" onClick={() => setEdit(EMPTY)}>+ Novo atendente</button>}>
        <ErrorBox error={list.error} />
        {list.data?.length === 0 ? <Empty>Nenhum atendente. Cadastre os números do time ou use a aba “Números não cadastrados”.</Empty> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Nome</th><th>Time</th><th>Telefone</th><th>Área</th><th>Produtos</th><th>Msgs 30d</th><th>Visto</th><th /></tr></thead>
              <tbody>
                {(list.data || []).map((a) => (
                  <tr key={a.id} className={a.active ? "" : "muted"}>
                    <td><b>{a.name}</b>{!a.active && <div className="sub">inativo</div>}</td>
                    <td>{a.team === "helpdesk" ? <Pill cls="p-n">Helpdesk</Pill> : "Atendimento"}</td>
                    <td className="mono">{a.phone}</td>
                    <td>{a.area || "—"}</td>
                    <td>{a.products?.length ? a.products.join(", ") : "—"}</td>
                    <td>{fmtNum(a.msgs_30d)}</td>
                    <td>{ago(a.last_seen)}</td>
                    <td><button className="btn small ghost" onClick={() => setEdit(a)}>Editar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && (
        <AttendantForm
          value={edit}
          onClose={() => setEdit(null)}
          onSaved={async (groups) => {
            setEdit(null);
            if (groups?.length) {
              await rebuild(groups, (done, total) => setProgress({ done, total }));
              setProgress(null);
            }
            list.reload();
          }}
        />
      )}
    </>
  );
}

export function AttendantForm({ value, onClose, onSaved }) {
  const [f, setF] = useState({ ...EMPTY, ...value, lid: value.lid ?? "", area: value.area ?? "", products: value.products ?? [], team: value.team ?? "atendimento" });
  const [err, setErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const instances = useData(() => rpc("list_instances"), []);
  const toggle = (slug) => setF({ ...f, products: f.products.includes(slug) ? f.products.filter((s) => s !== slug) : [...f.products, slug] });

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await rpc("save_attendant", { p: f });
      await onSaved(r.affected_groups);
    } catch (e2) {
      setErr(e2.message);
      setSaving(false);
    }
  }
  async function remove() {
    if (!confirm(`Remover ${f.name}? As mensagens dessa pessoa passam a contar como cliente.`)) return;
    try {
      const r = await rpc("delete_attendant", { p_id: f.id });
      await onSaved(r.affected_groups);
    } catch (e2) {
      setErr(e2.message);
    }
  }

  return (
    <Modal title={f.id ? `Editar · ${f.name}` : "Novo cadastro"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <ErrorBox error={err} />
        <label>Nome<input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>WhatsApp (com DDD)
          <input className="input" required placeholder="(11) 98765-4321" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          <span className="sub">Aceita com ou sem 55 e com ou sem o 9.</span>
        </label>
        <label>Time
          <select className="input" value={f.team} onChange={(e) => setF({ ...f, team: e.target.value })}>
            <option value="atendimento">Atendimento (conta nas métricas)</option>
            <option value="helpdesk">Helpdesk (time interno, fora das métricas)</option>
          </select>
          {f.team === "helpdesk" && <span className="sub">As mensagens continuam visíveis na conversa, mas não contam como cliente nem como resposta do time.</span>}
        </label>
        <label>Área<input className="input" placeholder="Suporte, CS, Atendimento…" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></label>
        <fieldset>
          <legend>Produtos que atende</legend>
          {(instances.data || []).map((i) => (
            <label key={i.slug} className="check"><input type="checkbox" checked={f.products.includes(i.slug)} onChange={() => toggle(i.slug)} /> {i.name}</label>
          ))}
        </fieldset>
        <details>
          <summary>Avançado</summary>
          <label>ID @lid do WhatsApp (opcional)
            <input className="input mono" value={f.lid} onChange={(e) => setF({ ...f, lid: e.target.value })} />
            <span className="sub">Use quando a Z-API não mostrar o telefone da pessoa (privacidade do WhatsApp).</span>
          </label>
        </details>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Ativo</label>
        <div className="form-actions">
          {f.id && <button type="button" className="btn danger ghost" onClick={remove}>Remover</button>}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
          <button className="btn" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</button>
        </div>
      </form>
    </Modal>
  );
}

function Unknown({ ctx }) {
  const list = useData(() => rpc("unknown_senders", { p_instance: ctx.inst, p_days: 30 }), [ctx.inst]);
  const [edit, setEdit] = useState(null);
  const [progress, setProgress] = useState(null);
  return (
    <>
      <p className="note">
        Pessoas que escreveram nos grupos nos últimos 30 dias e hoje contam como cliente. Quem aparece em <b>muitos grupos</b> é
        provavelmente do time — cadastre para entrar nas métricas.
      </p>
      {progress && <div className="callout">Recalculando grupos… {progress.done}/{progress.total}</div>}
      <Card>
        <ErrorBox error={list.error} />
        {list.data?.length === 0 ? <Empty>Nenhum número encontrado.</Empty> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Nome no WhatsApp</th><th>Telefone</th><th>Grupos</th><th>Mensagens</th><th>Números</th><th>Visto</th><th /></tr></thead>
              <tbody>
                {(list.data || []).map((u) => (
                  <tr key={u.key}>
                    <td><b>{u.name || "—"}</b></td>
                    <td className="mono">{u.phone}</td>
                    <td>{u.groups > 2 ? <Pill cls="p-a">{u.groups}</Pill> : u.groups}</td>
                    <td>{fmtNum(u.msgs)}</td>
                    <td>{u.instances?.join(", ")}</td>
                    <td>{ago(u.last_seen)}</td>
                    <td><button className="btn small" onClick={() => setEdit({ name: u.name || "", phone: u.phone, lid: u.lid || "" })}>Cadastrar no time</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && (
        <AttendantForm
          value={edit}
          onClose={() => setEdit(null)}
          onSaved={async (groups) => {
            setEdit(null);
            if (groups?.length) {
              await rebuild(groups, (done, total) => setProgress({ done, total }));
              setProgress(null);
            }
            list.reload();
          }}
        />
      )}
    </>
  );
}

// Relatórios automáticos (e outras mensagens de sistema) que ficam fora de todas as métricas.
function IgnoredMessages() {
  const ov = useData(() => rpc("ignore_overview"), []);
  const [text, setText] = useState(null);
  const [test, setTest] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [msg, setMsg] = useState(null);
  const prefixes = text ?? (ov.data?.prefixes || []).join("\n");
  const lines = prefixes.split("\n").map((l) => l.trim()).filter(Boolean);
  const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trimStart();
  const hit = test.trim() ? lines.find((l) => norm(test).startsWith(norm(l))) : null;

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const groups = await rpc("save_ignore_prefixes", { p_prefixes: lines });
      if (groups?.length) {
        await rebuild(groups, (done, total) => setProgress({ done, total }));
        setProgress(null);
      }
      setText(null);
      await ov.reload();
      setMsg(`Salvo.${groups?.length ? ` ${groups.length} grupo(s) recalculado(s).` : ""}`);
    } catch (e2) {
      setMsg(`Erro: ${e2.message}`);
    }
    setBusy(false);
  }

  return (
    <>
      <p className="note">
        Mensagens que <b>começam</b> com um dos textos abaixo são tratadas como relatório automático: continuam aparecendo
        na conversa, mas ficam fora de <b>todas</b> as métricas — não contam como mensagem do cliente nem do time, não abrem
        espera, não entram no SLA, nos atendimentos, na análise da IA, nos alertas nem nos chamados. Não diferencia acento
        nem maiúscula/minúscula. Ao salvar, o histórico dos grupos afetados é recalculado.
      </p>
      <ErrorBox error={ov.error} />
      {ov.data && (
        <div className="kpis">
          <div className="kpi"><span className="kpi-l">Mensagens ignoradas (30 dias)</span><strong className="kpi-v">{fmtNum(ov.data.count_30d)}</strong></div>
          <div className="kpi"><span className="kpi-l">Grupos com relatórios (30 dias)</span><strong className="kpi-v">{fmtNum(ov.data.groups_30d)}</strong></div>
        </div>
      )}
      <Card title="Filtro de mensagens automáticas">
        <form className="form narrow" onSubmit={save}>
          {msg && <div className="callout">{msg}</div>}
          {progress && <div className="callout">Recalculando grupos… {progress.done}/{progress.total}</div>}
          <label>Ignorar mensagens que começam com (um por linha)
            <textarea className="input mono" rows="7" value={prefixes} onChange={(e) => setText(e.target.value)} />
            <span className="sub">Ex.: <code>*RELATÓRIO</code> pega “*RELATÓRIO DIÁRIO DO FUNIL…”, “*RELATÓRIO COMERCIAL*” etc.</span>
          </label>
          <label>Testar uma mensagem
            <textarea className="input" rows="3" placeholder="Cole aqui uma mensagem para ver se ela seria ignorada" value={test} onChange={(e) => setTest(e.target.value)} />
            {test.trim() && (hit
              ? <span className="good-t">✔ Seria ignorada (começa com “{hit}”)</span>
              : <span className="bad-t">✖ Contaria nas métricas</span>)}
          </label>
          <div className="form-actions"><button className="btn" disabled={busy}>{busy ? "Salvando…" : "Salvar e recalcular"}</button></div>
        </form>
      </Card>
      <Card title="Últimas mensagens ignoradas">
        {!ov.data?.samples?.length ? <Empty>Nenhuma mensagem ignorada ainda.</Empty> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Quando</th><th>Grupo</th><th>Mensagem</th></tr></thead>
              <tbody>
                {ov.data.samples.map((s, i) => (
                  <tr key={i}><td>{ago(s.sent_at)}</td><td>{s.group_name}</td><td className="sub">{s.text}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

const EMPTY_EXEC = { name: "", email: "", active: true, team: "" };
const TEAM_LABEL = { redes: "Redes", black: "Black" };
const splitList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\n,;]+/)).map((x) => x.trim()).filter(Boolean);
const logLine = (at, r) => {
  if (!at) return "nunca rodou";
  const parts = [ago(at)];
  if (r?.error) parts.push(`erro: ${r.error}`);
  else if (r) parts.push(Object.entries(r).filter(([, x]) => typeof x !== "object").map(([k, x]) => `${k}: ${x}`).join(" · "));
  return parts.join(" — ");
};

// Monitor de reuniões dos executivos (Google Meet): executivos, domínios, destinatários e regras.
function MeetSettings() {
  const d = useData(() => rpc("meet_admin_get"), []);
  const [f, setF] = useState(null);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  if (d.error) return <ErrorBox error={d.error} />;
  if (!d.data) return <Empty>Carregando…</Empty>;
  const s = d.data.settings;
  const v = f || { ...s, internal_domains: s.internal_domains.join("\n") };
  const set = (patch) => setF({ ...v, ...patch });

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await rpc("meet_admin_save_settings", { p: { internal_domains: splitList(v.internal_domains), late_tolerance_min: v.late_tolerance_min, min_meeting_min: v.min_meeting_min, match_before_min: v.match_before_min, match_after_min: v.match_after_min, all_meetings: v.all_meetings, internal_meeting_domain: v.internal_meeting_domain, internal_meeting_max: v.internal_meeting_max } });
      setF(null);
      d.reload();
      setMsg("Configuração salva.");
    } catch (e2) {
      setMsg(`Erro: ${e2.message}`);
    } finally {
      setSaving(false);
    }
  }

  const execs = d.data.executives;
  return (
    <>
      <p className="note">
        Cruza a agenda de cada executivo com o log de presença do Google Meet (só metadados: quem entrou, quando e por quanto
        tempo — nada é gravado). Sincroniza todo dia às 7h (reprocessando 3 dias). O acompanhamento fica na página
        Reuniões do menu.
      </p>
      <div className="grid g2">
        <Card title={`${execs.filter((x) => x.active).length} executivos monitorados`} action={<button className="btn" onClick={() => setEdit(EMPTY_EXEC)}>+ Novo executivo</button>}>
          {execs.length === 0 ? <Empty>Cadastre os executivos (nome e e-mail do Google Workspace).</Empty> : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Nome</th><th>Time</th><th>E-mail</th><th>Reuniões 30d</th><th>Faltas 30d</th><th /></tr></thead>
                <tbody>
                  {execs.map((x) => (
                    <tr key={x.id} className={x.active ? "" : "muted"}>
                      <td><b>{x.name}</b>{!x.active && <div className="sub">inativo</div>}</td>
                      <td>{TEAM_LABEL[x.team] || "—"}</td>
                      <td className="mono">{x.email}</td>
                      <td>{fmtNum(x.meetings_30d)}</td>
                      <td>{x.missed_30d ? <Pill cls="p-r">{x.missed_30d}</Pill> : "0"}</td>
                      <td><button className="btn small ghost" onClick={() => setEdit(x)}>Editar</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="sub" style={{ marginTop: 12 }}>
            Última sincronização: {logLine(s.last_sync_at, s.last_sync_result)}<br />
            Presenças no banco: {fmtNum(d.data.presences)}
          </div>
        </Card>
        <Card title="Configuração">
          <form className="form" onSubmit={save}>
            {msg && <div className="callout">{msg}</div>}
            <label>Domínios internos (um por linha)
              <textarea className="input mono" rows="3" value={v.internal_domains} onChange={(e) => set({ internal_domains: e.target.value })} />
              <span className="sub">Convidados desses domínios são funcionários, não clientes.</span>
            </label>
            <label className="check"><input type="checkbox" checked={v.all_meetings !== false} onChange={(e) => set({ all_meetings: e.target.checked })} /> Contar todas as reuniões com Meet do executivo</label>
            <span className="sub">Desmarcado: só conta reunião com convidado de fora dos domínios internos (cliente convidado pela agenda).</span>
            <div className="row wrap">
              <label>Reunião interna: mais de (pessoas)<input className="input" type="number" min="0" value={v.internal_meeting_max ?? 4} onChange={(e) => set({ internal_meeting_max: e.target.value })} /></label>
              <label>com e-mail @<input className="input mono" value={v.internal_meeting_domain ?? "icommarketing.com.br"} onChange={(e) => set({ internal_meeting_domain: e.target.value })} /></label>
            </div>
            <span className="sub">Reuniões assim (contando convidados da agenda ou quem entrou na sala) ficam fora de todas as métricas. Use 0 para desligar.</span>
            <div className="row wrap">
              <label>Tolerância de atraso (min)<input className="input" type="number" min="0" value={v.late_tolerance_min} onChange={(e) => set({ late_tolerance_min: e.target.value })} /></label>
              <label>Tempo mínimo juntos (min)<input className="input" type="number" min="1" value={v.min_meeting_min} onChange={(e) => set({ min_meeting_min: e.target.value })} /></label>
            </div>
            <div className="row wrap">
              <label>Janela antes do início (min)<input className="input" type="number" min="0" value={v.match_before_min} onChange={(e) => set({ match_before_min: e.target.value })} /></label>
              <label>Janela depois do fim (min)<input className="input" type="number" min="0" value={v.match_after_min} onChange={(e) => set({ match_after_min: e.target.value })} /></label>
            </div>
            <div className="form-actions"><button className="btn" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</button></div>
          </form>
        </Card>
      </div>
      {edit && <ExecForm value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); d.reload(); }} />}
    </>
  );
}

function ExecForm({ value, onClose, onSaved }) {
  const [f, setF] = useState(value);
  const [err, setErr] = useState(null);
  async function save(e) {
    e.preventDefault();
    try {
      await rpc("meet_admin_save_executive", { p: f });
      onSaved();
    } catch (e2) {
      setErr(e2.message);
    }
  }
  async function remove() {
    if (!confirm(`Remover ${f.name}? O histórico de reuniões dele também é apagado.`)) return;
    try {
      await rpc("meet_admin_delete_executive", { p_id: f.id });
      onSaved();
    } catch (e2) {
      setErr(e2.message);
    }
  }
  return (
    <Modal title={f.id ? `Editar · ${f.name}` : "Novo executivo"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <ErrorBox error={err} />
        <label>Nome<input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>Time
          <select className="input" value={f.team || ""} onChange={(e) => setF({ ...f, team: e.target.value })}>
            <option value="">—</option>
            <option value="redes">Redes</option>
            <option value="black">Black</option>
          </select>
        </label>
        <label>E-mail do Google Workspace<input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Ativo</label>
        <div className="form-actions">
          {f.id && <button type="button" className="btn danger ghost" onClick={remove}>Remover</button>}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
          <button className="btn">Salvar</button>
        </div>
      </form>
    </Modal>
  );
}

const DAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function SlaSettings() {
  const s = useData(() => rpc("get_settings"), []);
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const v = f || s.data;
  if (!v) return <Empty>Carregando…</Empty>;
  const set = (patch) => setF({ ...v, ...patch });

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const out = await rpc("save_settings", {
        p: {
          ...v,
          business_start: v.business_start.slice(0, 5),
          business_end: v.business_end.slice(0, 5),
          holidays: (typeof v.holidays === "string" ? v.holidays.split(/[\s,;]+/) : v.holidays).filter(Boolean),
          categories: (typeof v.categories === "string" ? v.categories.split("\n") : v.categories).map((c) => c.trim()).filter(Boolean),
        },
      });
      setF(null);
      s.reload();
      setMsg(`Salvo. Métricas dos últimos 120 dias recalculadas (${out ? "ok" : ""}).`);
    } catch (e2) {
      setMsg(`Erro: ${e2.message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Expediente e SLA">
      <form className="form narrow" onSubmit={save}>
        {msg && <div className="callout">{msg}</div>}
        <label>SLA padrão de resposta (minutos)
          <input className="input" type="number" min="1" value={v.default_sla_minutes} onChange={(e) => set({ default_sla_minutes: e.target.value })} />
          <span className="sub">Cada grupo pode ter o seu próprio SLA (aba Grupos → Editar).</span>
        </label>
        <label className="check"><input type="checkbox" checked={v.use_business_hours} onChange={(e) => set({ use_business_hours: e.target.checked })} /> Contar tempo só dentro do expediente</label>
        <div className="row wrap">
          <label>Início<input className="input" type="time" value={v.business_start.slice(0, 5)} onChange={(e) => set({ business_start: e.target.value })} /></label>
          <label>Fim<input className="input" type="time" value={v.business_end.slice(0, 5)} onChange={(e) => set({ business_end: e.target.value })} /></label>
        </div>
        <fieldset>
          <legend>Dias de expediente</legend>
          <div className="row wrap">
            {DAYS.map((d, i) => (
              <label key={d} className="check">
                <input type="checkbox" checked={v.business_days.includes(i + 1)}
                  onChange={(e) => set({ business_days: e.target.checked ? [...v.business_days, i + 1].sort() : v.business_days.filter((x) => x !== i + 1) })} /> {d}
              </label>
            ))}
          </div>
        </fieldset>
        <label>Feriados (AAAA-MM-DD, separados por vírgula)
          <input className="input" value={Array.isArray(v.holidays) ? v.holidays.join(", ") : v.holidays} onChange={(e) => set({ holidays: e.target.value })} />
        </label>
        <label>Silêncio que encerra um atendimento (minutos)
          <input className="input" type="number" min="15" value={v.conversation_gap_minutes} onChange={(e) => set({ conversation_gap_minutes: e.target.value })} />
        </label>
        <label>Categorias usadas pela IA (uma por linha)
          <textarea className="input" rows="8" value={Array.isArray(v.categories) ? v.categories.join("\n") : v.categories} onChange={(e) => set({ categories: e.target.value })} />
        </label>
        <div className="form-actions"><button className="btn" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</button></div>
      </form>
    </Card>
  );
}

const genPassword = () => {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = crypto.getRandomValues(new Uint32Array(12));
  return Array.from(r, (n) => abc[n % abc.length]).join("");
};

function Users() {
  const list = useData(() => rpc("list_users"), []);
  const me = useData(() => rpc("whoami"), []);
  const [err, setErr] = useState(null);
  const [form, setForm] = useState(null); // { mode: "create" | "password", user? }
  const [done, setDone] = useState(null); // credenciais recém-definidas, mostradas uma vez

  async function run(fn) {
    setErr(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setErr(e.message);
    }
  }
  const setRole = (u, role) => run(() => rpc("set_user_role", { p_user: u.user_id, p_role: role }));
  const rename = (u) => {
    const name = prompt("Nome do usuário", u.name || "");
    if (name != null) run(() => rpc("set_user_name", { p_user: u.user_id, p_name: name }));
  };
  const remove = (u) =>
    confirm(`Remover ${u.email}? A pessoa perde o acesso e o login é apagado.`) &&
    run(() => manageUser({ action: "remove", user_id: u.user_id }));

  return (
    <Card
      title="Usuários do painel"
      action={!DEMO && <button className="btn" onClick={() => setForm({ mode: "create" })}>+ Novo usuário</button>}
    >
      <p className="note">
        Só entra no painel quem for cadastrado aqui. <b>Admin</b> vê tudo e altera cadastros;{" "}
        <b>Visualizador</b> só vê os relatórios. Depois do primeiro acesso, cada pessoa pode trocar a própria senha
        em “Trocar senha”, no menu lateral.
      </p>
      {DEMO && <p className="note">No modo demonstração não dá para criar usuários.</p>}
      <ErrorBox error={err || list.error} />
      {done && (
        <div className="callout">
          <b>Acesso de {done.email}</b> — envie estes dados para a pessoa (a senha não aparece de novo):
          <pre>{`Endereço: ${window.location.origin}\nE-mail: ${done.email}\nSenha: ${done.password}`}</pre>
          <div className="row">
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(`Endereço: ${window.location.origin}\nE-mail: ${done.email}\nSenha: ${done.password}`)}>Copiar</button>
            <button className="btn small ghost" onClick={() => setDone(null)}>Fechar</button>
          </div>
        </div>
      )}
      <table className="tbl">
        <thead><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Desde</th><th /></tr></thead>
        <tbody>
          {(list.data || []).map((u) => {
            const self = u.user_id === me.data?.user_id;
            return (
              <tr key={u.user_id}>
                <td>{u.name || <span className="sub">—</span>} <button className="btn small ghost" onClick={() => rename(u)} title="Editar nome">✎</button></td>
                <td>{u.email || u.user_id}{self && <span className="sub"> (você)</span>}</td>
                <td>
                  <select className="input" value={u.role} disabled={self} onChange={(e) => setRole(u, e.target.value)}>
                    <option value="admin">Admin</option>
                    <option value="viewer">Visualizador</option>
                  </select>
                </td>
                <td>{new Date(u.created_at).toLocaleDateString("pt-BR")}</td>
                <td className="row">
                  {!DEMO && <button className="btn small ghost" onClick={() => setForm({ mode: "password", user: u })}>Nova senha</button>}
                  {!DEMO && !self && <button className="btn small ghost danger" onClick={() => remove(u)}>Remover</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {form && (
        <UserForm
          form={form}
          onClose={() => setForm(null)}
          onDone={(cred) => { setForm(null); setDone(cred); list.reload(); }}
        />
      )}
    </Card>
  );
}

function UserForm({ form, onClose, onDone }) {
  const editing = form.mode === "password";
  const [f, setF] = useState({ name: "", email: form.user?.email || "", role: "viewer", password: genPassword() });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (editing) await manageUser({ action: "password", user_id: form.user.user_id, password: f.password });
      else await manageUser({ action: "create", ...f });
      onDone({ email: f.email.trim().toLowerCase(), password: f.password });
    } catch (e2) {
      setErr(e2.message);
    }
    setBusy(false);
  }
  return (
    <Modal title={editing ? `Nova senha · ${form.user.email}` : "Novo usuário"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <ErrorBox error={err} />
        {!editing && (
          <>
            <label>Nome<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label>E-mail<input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <label>Papel
              <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
                <option value="viewer">Visualizador — só vê os relatórios</option>
                <option value="admin">Admin — vê tudo e altera cadastros</option>
              </select>
            </label>
          </>
        )}
        <label>Senha provisória
          <div className="row">
            <input className="input" required minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            <button type="button" className="btn small ghost" onClick={() => setF({ ...f, password: genPassword() })}>Gerar outra</button>
          </div>
          <span className="sub">Mínimo de 8 caracteres. A pessoa pode trocar depois de entrar.</span>
        </label>
        <div className="form-actions"><button className="btn" disabled={busy}>{busy ? "Salvando…" : editing ? "Salvar senha" : "Criar usuário"}</button></div>
      </form>
    </Modal>
  );
}

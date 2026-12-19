import { useCallback, useEffect, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'

type Role = 'admin' | 'manager' | 'agent'

type User = {
  id: string
  name: string
  role: Role
}

type Status = {
  code: string
  label: string
  color: string
  kind: 'final' | 'retry'
  connected: boolean
}

type Call = {
  id: string
  actorId: string
  startedAt: number
  finishedAt: number
  cancelled: boolean
  statusCode: string
  statusLabel: string
  comment: string
  substatus: string
  actorName: string
  provider: string
  technicalResult: string
  answeredAt: number
  endedAt: number
  durationSeconds: number
}

type Note = {
  id: string
  body: string
  createdAt: number
  actorName: string
}

type Lead = {
  id: string
  name: string
  phone: string
  email: string
  statusCode: string
  statusLabel: string
  statusKind: string
  statusColor: string
  callbackAt: number
  assignedTo: string
  agentName: string
  receivedAt: number
  data: Record<string, unknown>
  calls: Call[]
  notes: Note[]
}

type Overview = {
  total: number
  unassigned: number
  callbacksDue: number
  calls: number
  callDurationSeconds: number
  connectedCalls: number
  byStatus: Array<{ label: string; total: number }>
  agents: Array<{ id: string; name: string; assigned: number; open: number; calls: number; connected: number; sales: number; durationSeconds: number }>
}

type ImportLead = {
  name: string
  phone: string
  email?: string
  agentName?: string
  receivedAt?: string
  data?: Record<string, unknown>
}

type Props = {
  user: User
  csrf: string
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

function getError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback
  const message = (payload as { message?: unknown }).message
  if (typeof message === 'string') return message
  if (Array.isArray(message) && message.every((item) => typeof item === 'string')) {
    return message.join(' ')
  }
  return fallback
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  const payload = await readJson(response)
  if (!response.ok) throw new Error(getError(payload, 'La requête a échoué.'))
  return payload as T
}

function csvCell(value: string): string {
  return value.trim()
}

function parseLeadFile(text: string): ImportLead[] {
  const source = text.replace(/^\uFEFF/, '')
  const firstLine = source.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = [';', '\t', ','].sort(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length,
  )[0]
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        cell += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (character === delimiter && !quoted) {
      row.push(csvCell(cell))
      cell = ''
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      row.push(csvCell(cell))
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }
  if (quoted) throw new Error('Le fichier contient un guillemet non fermé.')
  row.push(csvCell(cell))
  if (row.some(Boolean)) rows.push(row)
  if (rows.length < 2) throw new Error('Le fichier ne contient aucun lead à importer.')

  const normalizeHeader = (header: string) =>
    header
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '')
  const headers = rows[0].map(normalizeHeader)
  const column = (...names: string[]) => headers.findIndex((header) => names.includes(header))
  const nameColumn = column('nom', 'name', 'lead')
  const phoneColumn = column('telephone', 'tel', 'phone', 'gsm')
  const emailColumn = column('email', 'mail', 'courriel')
  const agentColumn = column('agent', 'agentname', 'commercial')
  const dateColumn = column('date', 'receivedat', 'datelead')
  if (nameColumn < 0 || phoneColumn < 0) {
    throw new Error('Le fichier doit contenir les colonnes « Nom » et « Téléphone ».')
  }

  return rows.slice(1).map((cells) => {
    const value = (index: number) => (index < 0 ? '' : cells[index] ?? '')
    return {
      name: value(nameColumn),
      phone: value(phoneColumn),
      ...(emailColumn >= 0 ? { email: value(emailColumn) } : {}),
      ...(agentColumn >= 0 ? { agentName: value(agentColumn) } : {}),
      ...(dateColumn >= 0 ? { receivedAt: value(dateColumn) } : {}),
    }
  })
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0))
  const minutes = Math.floor(safe / 60)
  const remainder = safe % 60
  return `${minutes}:${remainder.toString().padStart(2, '0')}`
}

function formatDate(timestamp: number): string {
  if (!timestamp) return ''
  return new Intl.DateTimeFormat('fr-BE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp)
}

function toLocalDateTime(timestamp: number): string {
  const date = new Date(timestamp)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(timestamp - offset).toISOString().slice(0, 16)
}

export default function LeadsWorkspace({ user, csrf }: Props) {
  const isManager = user.role === 'manager' || user.role === 'admin'
  const [leads, setLeads] = useState<Lead[]>([])
  const [statuses, setStatuses] = useState<Status[]>([])
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [workingLead, setWorkingLead] = useState('')
  const [importFileName, setImportFileName] = useState('')
  const [importRows, setImportRows] = useState<ImportLead[]>([])
  const [importError, setImportError] = useState('')
  const [importMessage, setImportMessage] = useState('')
  const [importPending, setImportPending] = useState(false)

  const csrfHeaders = { 'X-CSRF-Token': csrf }

  const refresh = useCallback(async () => {
    setError('')
    const [nextLeads, nextStatuses] = await Promise.all([
      requestJson<Lead[]>('/api/leads'),
      requestJson<Status[]>('/api/statuses'),
    ])
    setLeads(nextLeads)
    setStatuses(nextStatuses)
    if (isManager) {
      const [nextAgents, nextOverview] = await Promise.all([
        requestJson<Array<{ id: string; name: string }>>('/api/agents'),
        requestJson<Overview>('/api/overview'),
      ])
      setAgents(nextAgents)
      setOverview(nextOverview)
    }
  }, [isManager])

  useEffect(() => {
    setLoading(true)
    void refresh()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Impossible de charger les leads.')
      })
      .finally(() => setLoading(false))
  }, [refresh])

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    setImportRows([])
    setImportError('')
    setImportMessage('')
    if (!file) {
      setImportFileName('')
      return
    }
    setImportFileName(file.name)
    try {
      setImportRows(parseLeadFile(await file.text()))
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : 'Impossible de lire ce fichier.')
    }
  }

  async function importLeads() {
    setImportPending(true)
    setImportError('')
    setImportMessage('')
    try {
      const result = await requestJson<{ imported: number; duplicates: number; invalid: number }>(
        '/api/leads/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...csrfHeaders },
          body: JSON.stringify({ leads: importRows }),
        },
      )
      setImportMessage(
        `${result.imported} importé(s), ${result.duplicates} doublon(s), ${result.invalid} numéro(s) invalide(s).`,
      )
      setImportRows([])
      setImportFileName('')
      await refresh()
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : 'L’import a échoué.')
    } finally {
      setImportPending(false)
    }
  }

  async function distributeLeads() {
    setError('')
    try {
      await requestJson('/api/leads/distribute', {
        method: 'POST',
        headers: csrfHeaders,
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'La répartition a échoué.')
    }
  }

  async function assignLead(leadId: string, agentId: string) {
    setWorkingLead(leadId)
    setError('')
    try {
      await requestJson(`/api/leads/${leadId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({ agentId }),
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'L’attribution a échoué.')
    } finally {
      setWorkingLead('')
    }
  }

  async function startCall(leadId: string) {
    setWorkingLead(leadId)
    setError('')
    try {
      await requestJson(`/api/leads/${leadId}/calls/start`, {
        method: 'POST',
        headers: csrfHeaders,
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de démarrer l’appel.')
    } finally {
      setWorkingLead('')
    }
  }

  async function finishCall(event: FormEvent<HTMLFormElement>, lead: Lead, call: Call) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const statusCode = String(form.get('statusCode') ?? '')
    const status = statuses.find((item) => item.code === statusCode)
    const callbackDate = String(form.get('callbackAt') ?? '')
    const callbackAt = callbackDate ? new Date(callbackDate).getTime() : null
    if (status?.kind === 'retry' && (!callbackAt || callbackAt <= Date.now())) {
      setError('Choisissez une date de relance dans le futur.')
      return
    }
    setWorkingLead(lead.id)
    setError('')
    try {
      await requestJson(`/api/leads/${lead.id}/calls/${call.id}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({
          statusCode,
          callbackAt,
          substatus: String(form.get('substatus') ?? ''),
          comment: String(form.get('comment') ?? ''),
        }),
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’enregistrer le résultat.')
    } finally {
      setWorkingLead('')
    }
  }

  async function cancelCall(leadId: string, callId: string) {
    setWorkingLead(leadId)
    setError('')
    try {
      await requestJson(`/api/leads/${leadId}/calls/${callId}/cancel`, {
        method: 'POST',
        headers: csrfHeaders,
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’interrompre l’appel.')
    } finally {
      setWorkingLead('')
    }
  }

  async function addNote(event: FormEvent<HTMLFormElement>, leadId: string) {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    setWorkingLead(leadId)
    setError('')
    try {
      await requestJson(`/api/leads/${leadId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({ body: String(form.get('body') ?? '') }),
      })
      formElement.reset()
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’enregistrer la note.')
    } finally {
      setWorkingLead('')
    }
  }

  return (
    <section className="workspace">
      {isManager && overview && (
        <div className="overview-grid" aria-label="Résumé des leads">
          <article className="overview-card card"><span>Leads</span><strong>{overview.total}</strong></article>
          <article className="overview-card card"><span>À attribuer</span><strong>{overview.unassigned}</strong></article>
          <article className="overview-card card"><span>Relances dues</span><strong>{overview.callbacksDue}</strong></article>
          <article className="overview-card card"><span>Appels consignés</span><strong>{overview.calls}</strong></article>
          <article className="overview-card card"><span>Appels décroches</span><strong>{overview.connectedCalls}</strong></article>
          <article className="overview-card card"><span>Durée totale</span><strong>{formatDuration(overview.callDurationSeconds)}</strong></article>
        </div>
      )}

      {isManager && overview && (
        <section className="exploitation-panel card">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Exploitation</p>
              <h2>Performance des agents</h2>
            </div>
          </div>
          <div className="exploitation-table-wrap">
            <table className="exploitation-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Assignés</th>
                  <th>En cours</th>
                  <th>Appels</th>
                  <th>Décrochés</th>
                  <th>Durée</th>
                  <th>Ventes</th>
                </tr>
              </thead>
              <tbody>
                {overview.agents.map((agent) => (
                  <tr key={agent.id}>
                    <td>{agent.name}</td>
                    <td>{agent.assigned}</td>
                    <td>{agent.open}</td>
                    <td>{agent.calls}</td>
                    <td>{agent.connected}</td>
                    <td>{formatDuration(agent.durationSeconds)}</td>
                    <td>{agent.sales}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {isManager && (
        <section className="import-panel card">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Responsable</p>
              <h2>Importer des leads</h2>
            </div>
            {importRows.length > 0 && <span className="account-count">{importRows.length} ligne(s)</span>}
          </div>
          <p className="panel-help">Fichier CSV UTF-8 avec les colonnes Nom et Téléphone; E-mail, Agent et Date sont facultatives.</p>
          <div className="import-actions">
            <label className="file-picker">
              <span>{importFileName || 'Choisir un fichier CSV'}</span>
              <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" onChange={(event) => void onFileChange(event)} />
            </label>
            <button className="primary-button" onClick={() => void importLeads()} disabled={!importRows.length || importPending}>
              {importPending ? 'Import…' : `Importer ${importRows.length || ''}`}
            </button>
            <button className="secondary-button" onClick={() => void distributeLeads()} disabled={!overview?.unassigned || !agents.length}>
              Répartir les leads libres
            </button>
          </div>
          {importError && <p className="form-message" role="alert">{importError}</p>}
          {importMessage && <p className="success-message" role="status">{importMessage}</p>}
        </section>
      )}

      {error && <p className="form-message workspace-message" role="alert">{error}</p>}

      <div className="lead-list-heading">
        <div>
          <p className="eyebrow">{isManager ? 'Équipe' : 'Votre portefeuille'}</p>
          <h2>{isManager ? 'Tous les leads' : 'Mes leads'}</h2>
        </div>
        <button className="secondary-button" onClick={() => void refresh()} disabled={loading}>
          Actualiser
        </button>
      </div>

      {loading && <p className="empty-state">Chargement des leads…</p>}
      {!loading && leads.length === 0 && (
        <div className="empty-leads card">
          <strong>Aucun lead pour le moment.</strong>
          <span>{isManager ? 'Importez un fichier CSV pour commencer.' : 'Votre responsable vous attribuera des leads.'}</span>
        </div>
      )}

      <div className="lead-list">
        {leads.map((lead) => {
          const openCall = lead.calls.find(
            (call) => !call.finishedAt && !call.cancelled && call.actorId === user.id,
          )
          return (
            <article className="lead-card card" key={lead.id}>
              <div className="lead-main">
                <div className="lead-summary">
                  <div className="lead-name-line">
                    <h3>{lead.name || 'Sans nom'}</h3>
                    {lead.statusLabel && (
                      <span className="lead-status" style={{ backgroundColor: lead.statusColor }}>
                        {lead.statusLabel}
                      </span>
                    )}
                  </div>
                  <a className="lead-phone" href={`tel:${lead.phone}`}>{lead.phone}</a>
                  {lead.email && <span className="lead-email">{lead.email}</span>}
                  {lead.callbackAt > 0 && <span className="callback-date">Relance · {formatDate(lead.callbackAt)}</span>}
                </div>
                {isManager && (
                  <label className="assign-control">
                    Attribué à
                    <select
                      value={lead.assignedTo}
                      disabled={workingLead === lead.id}
                      onChange={(event) => void assignLead(lead.id, event.target.value)}
                    >
                      <option value="">Non attribué</option>
                      {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                    </select>
                  </label>
                )}
              </div>

              {!isManager && (
                <div className="agent-actions">
                  {!openCall ? (
                    <button className="primary-button" onClick={() => void startCall(lead.id)} disabled={workingLead === lead.id}>
                      {workingLead === lead.id ? 'Démarrage…' : 'Démarrer un appel'}
                    </button>
                  ) : (
                    <div className="call-panel">
                      <div className="call-active">
                        <span className="live-dot" /> Appel démarré à {formatDate(openCall.startedAt)}
                        <button className="text-button" onClick={() => void cancelCall(lead.id, openCall.id)} disabled={workingLead === lead.id}>
                          Interrompre
                        </button>
                      </div>
                      <form className="call-result-form" onSubmit={(event) => void finishCall(event, lead, openCall)}>
                        <label>
                          Résultat de l’appel
                          <select name="statusCode" defaultValue={statuses.find((status) => status.code === 'no_answer')?.code ?? statuses[0]?.code} required>
                            {statuses.map((status) => <option key={status.code} value={status.code}>{status.label}</option>)}
                          </select>
                        </label>
                        <label>
                          Date de relance
                          <input name="callbackAt" type="datetime-local" min={toLocalDateTime(Date.now() + 60_000)} />
                        </label>
                        <label>
                          Commentaire
                          <textarea name="comment" rows={2} maxLength={2000} placeholder="Résultat ou informations utiles…" />
                        </label>
                        <button className="primary-button" disabled={workingLead === lead.id}>
                          {workingLead === lead.id ? 'Enregistrement…' : 'Enregistrer le résultat'}
                        </button>
                      </form>
                    </div>
                  )}
                  <form className="note-form" onSubmit={(event) => void addNote(event, lead.id)}>
                    <input name="body" aria-label="Ajouter une note" maxLength={2000} placeholder="Ajouter un commentaire…" required />
                    <button className="secondary-button" disabled={workingLead === lead.id}>Ajouter</button>
                  </form>
                </div>
              )}

              <details className="lead-history">
                <summary>Historique · {lead.calls.length} appel(s), {lead.notes.length} note(s)</summary>
                <div className="history-content">
                  {lead.calls.map((call) => (
                    <div className="history-entry" key={call.id}>
                      <strong>{call.statusLabel}</strong>
                      <span>
                        {formatDate(call.startedAt)} · {call.actorName}
                        {call.durationSeconds > 0 && ` · Durée ${formatDuration(call.durationSeconds)}`}
                      </span>
                      {call.answeredAt > 0 && <p>Décroché à {formatDate(call.answeredAt)}</p>}
                      {call.provider && <p>Provider · {call.provider}{call.technicalResult ? ` · ${call.technicalResult}` : ''}</p>}
                      {call.substatus && <p>Sous-motif · {call.substatus}</p>}
                      {call.comment && <p>{call.comment}</p>}
                    </div>
                  ))}
                  {lead.notes.map((note) => (
                    <div className="history-entry" key={note.id}>
                      <strong>Commentaire · {note.actorName}</strong>
                      <span>{formatDate(note.createdAt)}</span>
                      <p>{note.body}</p>
                    </div>
                  ))}
                  {!lead.calls.length && !lead.notes.length && <p className="empty-state">Pas encore d’historique.</p>}
                </div>
              </details>
            </article>
          )
        })}
      </div>
    </section>
  )
}

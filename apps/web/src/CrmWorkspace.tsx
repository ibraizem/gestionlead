import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import * as XLSX from 'xlsx'
import { refreshActiveCsrf } from './lib/security'
import {
  Archive,
  BarChart3,
  Building2,
  Copy,
  FileSpreadsheet,
  Pause,
  Play,
  Plus,
  Settings,
  Square,
  Users,
  X,
} from 'lucide-react'

type Role = 'admin' | 'manager' | 'agent'
type Page = 'campaigns' | 'statistics' | 'accounts' | 'settings' | 'dnc'

type Account = { id: string; name: string; email: string; role: Role }
type Agent = { id: string; name: string; email: string }
type Campaign = {
  id: string
  name: string
  description: string
  script: string
  status: 'draft' | 'active' | 'paused' | 'stopped' | 'archived'
  manager_id: string | null
  manager_name: string | null
  agents_count: number
  leads_count: number
}
type Overview = {
  total: number
  unassigned: number
  callbacksDue: number
  calls: number
  connectedCalls: number
  callDurationSeconds: number
  agents: Array<{ id: string; name: string; assigned: number; calls: number; connected: number; durationSeconds: number; sales: number }>
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  let payload = await response.json().catch(() => null)
  if (response.status === 403 && payload && typeof payload === 'object' && 'message' in payload && String(payload.message).includes('Jeton de sécurité')) {
    const csrf = await refreshActiveCsrf()
    const retryHeaders = new Headers(init?.headers)
    retryHeaders.set('X-CSRF-Token', csrf)
    const retry = await fetch(path, { ...init, headers: retryHeaders })
    payload = await retry.json().catch(() => null)
    if (!retry.ok) {
      const message = payload && typeof payload === 'object' && 'message' in payload
        ? String(payload.message)
        : 'La requête a échoué.'
      throw new Error(message)
    }
    return payload as T
  }
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'message' in payload
      ? String(payload.message)
      : 'La requête a échoué.'
    throw new Error(message)
  }
  return payload as T
}

const statusLabels: Record<Campaign['status'], string> = {
  draft: 'Brouillon', active: 'Active', paused: 'En pause', stopped: 'Arrêtée', archived: 'Archivée',
}

export default function CrmWorkspace({ csrf }: { csrf: string }) {
  const [page, setPage] = useState<Page>('campaigns')
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [managers, setManagers] = useState<Account[]>([])
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [importPending, setImportPending] = useState(false)
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [dncNumbers, setDncNumbers] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('gestionlead-dnc') || '[]') as string[] } catch { return [] }
  })
  const [settings, setSettings] = useState(() => {
    try { return JSON.parse(localStorage.getItem('gestionlead-settings') || '{}') as Record<string, string | boolean> } catch { return {} as Record<string, string | boolean> }
  })
  const csrfHeaders = useMemo(() => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }), [csrf])

  const refreshCampaigns = useCallback(async () => {
    setCampaigns(await requestJson<Campaign[]>('/api/campaigns'))
  }, [])

  const refresh = useCallback(async () => {
    await Promise.all([
      refreshCampaigns(),
      requestJson<Overview>('/api/overview').then(setOverview).catch(() => setOverview(null)),
      requestJson<Account[]>('/api/users').then(setAccounts).catch(() => setAccounts([])),
      requestJson<Agent[]>('/api/agents').then(setAgents).catch(() => setAgents([])),
    ])
  }, [refreshCampaigns])

  useEffect(() => {
    void refresh().catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Chargement impossible.'))
  }, [refresh])

  useEffect(() => {
    setManagers(accounts.filter((account) => account.role === 'manager' || account.role === 'admin'))
  }, [accounts])

  async function saveCampaign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const agentIds = form.getAll('agentIds').map(String)
    setPending(true)
    setMessage('')
    try {
      const body = {
        name: String(form.get('name') ?? ''),
        description: String(form.get('description') ?? ''),
        script: String(form.get('script') ?? ''),
        status: String(form.get('status') ?? 'draft'),
        managerId: String(form.get('managerId') ?? '') || null,
        agentIds,
      }
      if (selectedCampaign) {
        await requestJson(`/api/campaigns/${selectedCampaign.id}`, { method: 'PATCH', headers: csrfHeaders, body: JSON.stringify(body) })
      } else {
        await requestJson('/api/campaigns', { method: 'POST', headers: csrfHeaders, body: JSON.stringify(body) })
      }
      setEditorOpen(false)
      setSelectedCampaign(null)
      await refreshCampaigns()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Enregistrement impossible.')
    } finally {
      setPending(false)
    }
  }

  async function changeStatus(campaign: Campaign, status: Campaign['status']) {
    setPending(true)
    try {
      await requestJson(`/api/campaigns/${campaign.id}`, { method: 'PATCH', headers: csrfHeaders, body: JSON.stringify({ status }) })
      await refreshCampaigns()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Modification impossible.')
    } finally {
      setPending(false)
    }
  }

  async function copyCampaign(campaign: Campaign) {
    setPending(true)
    try {
      await requestJson(`/api/campaigns/${campaign.id}/copy`, { method: 'POST', headers: csrfHeaders })
      await refreshCampaigns()
    } finally {
      setPending(false)
    }
  }

  async function archiveCampaign(campaign: Campaign) {
    setPending(true)
    try {
      await requestJson(`/api/campaigns/${campaign.id}`, { method: 'DELETE', headers: csrfHeaders })
      await refreshCampaigns()
    } finally {
      setPending(false)
    }
  }

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setPending(true)
    setMessage('')
    setTemporaryPassword('')
    try {
      const result = await requestJson<{ temporaryPassword: string }>('/api/users', {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({
          name: String(form.get('name') ?? ''),
          email: String(form.get('email') ?? ''),
          role: String(form.get('role') ?? 'agent'),
        }),
      })
      setTemporaryPassword(result.temporaryPassword)
      await refresh()
      event.currentTarget.reset()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Création impossible.')
    } finally {
      setPending(false)
    }
  }

  function saveSettings(next: Record<string, string | boolean>) {
    const merged = { ...settings, ...next }
    setSettings(merged)
    localStorage.setItem('gestionlead-settings', JSON.stringify(merged))
    setMessage('Paramètres enregistrés sur cet appareil.')
  }

  async function importCampaignFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file || !selectedCampaign) return
    setImportPending(true)
    setMessage('')
    try {
      const rows: Record<string, unknown>[] = []
      const lowerName = file.name.toLowerCase()
      if (lowerName.endsWith('.xls') || lowerName.endsWith('.xlsx')) {
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
        const sheet = workbook.Sheets[workbook.SheetNames[0]]
        const parsed = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
        rows.push(...parsed)
      } else {
        const text = await file.text()
        const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
        const delimiter = [';', '\t', ','].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0]
        const headers = lines[0].split(delimiter).map((header) => header.trim())
        for (const line of lines.slice(1)) {
          const values = line.split(delimiter)
          rows.push(Object.fromEntries(headers.map((header, index) => [header, values[index]?.trim() ?? ''])))
        }
      }
      const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\s_-]+/g, '')
      const leads = rows.map((row) => {
        const entries = Object.entries(row)
        const find = (...names: string[]) => entries.find(([key]) => names.includes(normalize(key)))?.[1]
        return { name: String(find('nom', 'name', 'prospect') ?? ''), phone: String(find('telephone', 'tel', 'phone', 'gsm') ?? ''), email: String(find('email', 'mail', 'courriel') ?? '') }
      }).filter((lead) => lead.name && lead.phone)
      if (!leads.length) throw new Error('Fichier vide ou colonnes Nom/Téléphone introuvables.')
      const result = await requestJson<{ imported: number }>(`/api/campaigns/${selectedCampaign.id}/leads/import`, { method: 'POST', headers: csrfHeaders, body: JSON.stringify({ leads }) })
      setMessage(`${result.imported} lead(s) ajouté(s) à la campagne.`)
      setImportOpen(false)
      await refreshCampaigns()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Import impossible.')
    } finally {
      setImportPending(false)
      event.target.value = ''
    }
  }

  const nav = [
    { id: 'campaigns' as Page, label: 'Campagnes', icon: Building2 },
    { id: 'statistics' as Page, label: 'Statistiques', icon: BarChart3 },
    { id: 'accounts' as Page, label: 'Comptes', icon: Users },
    { id: 'dnc' as Page, label: 'DNCM', icon: FileSpreadsheet },
    { id: 'settings' as Page, label: 'Paramètres', icon: Settings },
  ]

  return (
    <div className="crm-shell">
      <aside className="crm-sidebar">
        <div className="crm-brand"><strong>Gestion Leads</strong><span>CRM Téléphonie</span></div>
        <nav>
          {nav.map((item) => {
            const Icon = item.icon
            return <button key={item.id} type="button" className={page === item.id ? 'active' : ''} onClick={() => setPage(item.id)}><Icon className="size-4" />{item.label}</button>
          })}
        </nav>
      </aside>

      <main className="crm-main">
        <header className="crm-page-header">
          <div><p>Administration</p><h1>{nav.find((item) => item.id === page)?.label}</h1></div>
          {page === 'campaigns' && <button className="crm-primary" onClick={() => { setSelectedCampaign(null); setEditorOpen(true) }}><Plus className="size-4" />Nouvelle campagne</button>}
        </header>

        {message && <div className="crm-message" role="status">{message}</div>}

        {page === 'campaigns' && (
          <section className="crm-page">
            <div className="crm-campaign-toolbar"><span>{campaigns.length} campagne{campaigns.length === 1 ? '' : 's'}</span></div>
            <div className="crm-campaign-table">
              {campaigns.map((campaign) => (
                <article className="crm-campaign-row" key={campaign.id}>
                  <div className="crm-campaign-name"><strong>{campaign.name}</strong><span>{campaign.description || 'Sans description'}</span></div>
                  <div className="crm-campaign-meta"><span>{campaign.leads_count} leads</span><span>{campaign.agents_count} agents</span><span>{campaign.manager_name || 'Sans responsable'}</span></div>
                  <span className={`crm-status crm-status-${campaign.status}`}>{statusLabels[campaign.status]}</span>
                  <div className="crm-row-actions">
                    {campaign.status !== 'active' && <button title="Activer" onClick={() => void changeStatus(campaign, 'active')}><Play className="size-4" /></button>}
                    {campaign.status === 'active' && <button title="Mettre en pause" onClick={() => void changeStatus(campaign, 'paused')}><Pause className="size-4" /></button>}
                    {campaign.status !== 'stopped' && <button title="Arrêter" onClick={() => void changeStatus(campaign, 'stopped')}><Square className="size-4" /></button>}
                    <button title="Modifier" onClick={() => { setSelectedCampaign(campaign); setEditorOpen(true) }}><Settings className="size-4" /></button>
                    <button title="Copier" onClick={() => void copyCampaign(campaign)}><Copy className="size-4" /></button>
                    <button title="Importer des leads" onClick={() => { setSelectedCampaign(campaign); setImportOpen(true) }}><FileSpreadsheet className="size-4" /></button>
                    <button title="Archiver" onClick={() => void archiveCampaign(campaign)}><Archive className="size-4" /></button>
                  </div>
                </article>
              ))}
              {!campaigns.length && <div className="crm-empty">Aucune campagne. Créez votre première campagne.</div>}
            </div>
          </section>
        )}

        {page === 'statistics' && overview && (
          <section className="crm-page">
            <div className="crm-kpi-grid">
              <article><span>Leads</span><strong>{overview.total}</strong></article>
              <article><span>Appels</span><strong>{overview.calls}</strong></article>
              <article><span>Décrochés</span><strong>{overview.connectedCalls}</strong></article>
              <article><span>À attribuer</span><strong>{overview.unassigned}</strong></article>
            </div>
            <div className="crm-table-card">
              <h2>Performance agents</h2>
              <table><thead><tr><th>Agent</th><th>Assignés</th><th>Appels</th><th>Décrochés</th><th>Ventes</th></tr></thead><tbody>{overview.agents.map((agent) => <tr key={agent.id}><td>{agent.name}</td><td>{agent.assigned}</td><td>{agent.calls}</td><td>{agent.connected}</td><td>{agent.sales}</td></tr>)}</tbody></table>
            </div>
          </section>
        )}

        {page === 'accounts' && (
          <section className="crm-page">
            <form className="crm-account-form crm-table-card" onSubmit={createAccount}>
              <h2>Créer un compte</h2>
              <div className="crm-modal-grid">
                <label>Nom<input name="name" required maxLength={100} /></label>
                <label>E-mail<input name="email" type="email" required maxLength={254} /></label>
              </div>
              <label>Rôle<select name="role" defaultValue="agent"><option value="agent">Agent</option><option value="manager">Responsable</option><option value="admin">Administrateur</option></select></label>
              <button className="crm-primary" disabled={pending}>{pending ? 'Création…' : 'Créer le compte'}</button>
              {temporaryPassword && <p className="crm-temp-password">Mot de passe temporaire : <strong>{temporaryPassword}</strong></p>}
            </form>
            <div className="crm-table-card"><h2>Comptes d’équipe</h2><table><thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th></tr></thead><tbody>{accounts.map((account) => <tr key={account.id}><td>{account.name}</td><td>{account.email}</td><td>{account.role}</td></tr>)}</tbody></table></div>
          </section>
        )}

        {page === 'dnc' && (
          <section className="crm-page"><div className="crm-table-card"><h2>DNCM / Ne pas appeler</h2><form className="crm-dnc-form" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); const number = String(form.get('number') ?? '').replace(/[^0-9+]/g, ''); if (!number) return; const next = [...new Set([number, ...dncNumbers])]; setDncNumbers(next); localStorage.setItem('gestionlead-dnc', JSON.stringify(next)); event.currentTarget.reset(); }}><input name="number" placeholder="Numéro à bloquer" required /><button className="crm-primary">Ajouter</button></form><div className="crm-dnc-list">{dncNumbers.map((number) => <span key={number}>{number}<button type="button" onClick={() => { const next = dncNumbers.filter((item) => item !== number); setDncNumbers(next); localStorage.setItem('gestionlead-dnc', JSON.stringify(next)); }}>×</button></span>)}</div>{!dncNumbers.length && <p>Aucun numéro bloqué localement.</p>}</div></section>
        )}
        {page === 'settings' && (
          <section className="crm-page"><div className="crm-settings-grid">
            <article><h2>Horaires</h2><label>Début<input type="time" defaultValue={String(settings.startTime || '09:00')} onBlur={(event) => saveSettings({ startTime: event.target.value })} /></label><label>Fin<input type="time" defaultValue={String(settings.endTime || '20:00')} onBlur={(event) => saveSettings({ endTime: event.target.value })} /></label></article>
            <article><h2>Téléphonie</h2><label>Domaine SIP<input defaultValue={String(settings.sipDomain || '13.39.202.14')} onBlur={(event) => saveSettings({ sipDomain: event.target.value })} /></label><label>Port<input defaultValue={String(settings.sipPort || '5060')} onBlur={(event) => saveSettings({ sipPort: event.target.value })} /></label></article>
            <article><h2>Règles de relance</h2><label>Tentatives maximum<input type="number" min="1" defaultValue={String(settings.maxAttempts || '5')} onBlur={(event) => saveSettings({ maxAttempts: event.target.value })} /></label><label>Délai NRP (minutes)<input type="number" min="1" defaultValue={String(settings.noAnswerMinutes || '120')} onBlur={(event) => saveSettings({ noAnswerMinutes: event.target.value })} /></label></article>
            <article><h2>Conservation</h2><label><input type="checkbox" defaultChecked={Boolean(settings.recordingEnabled)} onChange={(event) => saveSettings({ recordingEnabled: event.target.checked })} /> Enregistrement autorisé</label><label><input type="checkbox" defaultChecked={settings.consentRequired !== false} onChange={(event) => saveSettings({ consentRequired: event.target.checked })} /> Consentement requis</label></article>
          </div></section>
        )}
      </main>

      {editorOpen && (
        <div className="crm-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setEditorOpen(false)}>
          <form className="crm-modal" onSubmit={saveCampaign}>
            <div className="crm-modal-header"><h2>{selectedCampaign ? 'Modifier la campagne' : 'Nouvelle campagne'}</h2><button type="button" onClick={() => setEditorOpen(false)}><X className="size-4" /></button></div>
            <label>Nom<input name="name" defaultValue={selectedCampaign?.name ?? ''} required /></label>
            <label>Description<textarea name="description" defaultValue={selectedCampaign?.description ?? ''} rows={3} /></label>
            <label>Script d’appel<textarea name="script" defaultValue={selectedCampaign?.script ?? ''} rows={5} /></label>
            <div className="crm-modal-grid"><label>Statut<select name="status" defaultValue={selectedCampaign?.status ?? 'draft'}><option value="draft">Brouillon</option><option value="active">Active</option><option value="paused">En pause</option><option value="stopped">Arrêtée</option><option value="archived">Archivée</option></select></label><label>Responsable<select name="managerId" defaultValue={selectedCampaign?.manager_id ?? ''}><option value="">Non attribué</option>{managers.map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}</select></label></div>
            <fieldset><legend>Agents affectés</legend><div className="crm-agent-grid">{agents.map((agent) => <label key={agent.id}><input type="checkbox" name="agentIds" value={agent.id} />{agent.name}</label>)}</div></fieldset>
            <div className="crm-modal-actions"><button type="button" onClick={() => setEditorOpen(false)}>Annuler</button><button className="crm-primary" disabled={pending}>{pending ? 'Enregistrement…' : 'Enregistrer'}</button></div>
          </form>
        </div>
      )}

      {importOpen && selectedCampaign && (
        <div className="crm-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setImportOpen(false)}>
          <div className="crm-modal crm-import-modal">
            <div className="crm-modal-header"><h2>Importer des leads</h2><button type="button" disabled={importPending} onClick={() => setImportOpen(false)}><X className="size-4" /></button></div>
            <p>{selectedCampaign.name}</p>
            <label className="crm-file-picker"><FileSpreadsheet className="size-5" /><span>{importPending ? 'Import en cours…' : 'Choisir CSV, XLS ou XLSX'}</span><input type="file" accept=".csv,.tsv,.txt,.xls,.xlsx,text/csv" disabled={importPending} onChange={(event) => void importCampaignFile(event)} /></label>
            <div className="crm-modal-actions"><button type="button" disabled={importPending} onClick={() => setImportOpen(false)}>Fermer</button></div>
          </div>
        </div>
      )}
    </div>
  )
}

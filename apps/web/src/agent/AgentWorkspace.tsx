import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import {
  CalendarClock,
  Check,
  Clock3,
  Copy,
  History,
  LogOut,
  Mail,
  MessageSquare,
  Mic,
  Moon,
  Pause,
  Pencil,
  Phone,
  PhoneOff,
  Play,
  Search,
  Send,
  ShieldAlert,
  SkipForward,
  Sun,
  Timer,
  UserRound,
  X,
} from 'lucide-react'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { cn } from '../lib/cn'
import { useAgentWorkspaceStore } from './agent-workspace.store'

type Role = 'admin' | 'manager' | 'agent'

type AgentUser = {
  id: string
  name: string
  email: string
  role: Role
}

type LeadStatus = {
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
  substatus: string
  comment: string
  actorName: string
  connected: boolean
  provider: string
  providerCallId: string
  technicalResult: string
  answeredAt: number
  endedAt: number
  durationSeconds: number
}

type LeadNote = {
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
  statusConnected: boolean
  callbackAt: number
  assignedTo: string
  agentName: string
  receivedAt: number
  data: Record<string, unknown>
  calls: Call[]
  notes: LeadNote[]
}

type CallbackReminder = {
  id: string
  leadId: string
  agentId: string | null
  scope: 'personal' | 'global'
  scheduledAt: number
  name: string
  phone: string
  dueToday: boolean
}

type StartCallResult = {
  id: string
  startedAt: number
  telephony?: {
    callId: string
    provider: string
    manualConfirmationRequired: boolean
    dialUri?: string
  }
}

type AgentStatePayload = {
  agentId: string
  agentName: string
  state: 'OFFLINE' | 'AVAILABLE' | 'DIALING' | 'RINGING' | 'IN_CALL' | 'WRAP_UP' | 'PAUSE'
  reason: string
  changedAt: number
}

type Props = {
  user: AgentUser
  csrf: string
  onLogout: () => void
  logoutPending: boolean
}

const horsCibleMotifs = [
  'Techniquement impossible',
  'Déjà client',
  'Âge',
  'Autres langues',
  'Gestion employeur',
  'Dette',
  'Full Proximus',
  'Administrateur de biens',
  'Non décisionnaire',
  'Quitte la Belgique',
]

const EMPTY_LEADS: Lead[] = []
const EMPTY_STATUSES: LeadStatus[] = []
const EMPTY_CALLBACKS: CallbackReminder[] = []

const fieldLabels: Record<string, string> = {
  postalcode: 'Code postal',
  zip: 'Code postal',
  currentprovider: 'Fournisseur actuel',
  fournisseuractuel: 'Fournisseur actuel',
  housing: 'Habitation',
  habitation: 'Habitation',
  fiberinterest: 'Intérêt fibre',
  interetfibre: 'Intérêt fibre',
  fibereligibility: 'Éligibilité fibre',
  eligibilitefibre: 'Éligibilité fibre',
  age: 'Âge',
  address: 'Adresse',
  adresse: 'Adresse',
  receiveddate: 'Réception du lead',
  date: 'Réception du lead',
  assignedagent: 'Agent assigné',
  commentaire: 'Commentaire',
}

function normalizedKey(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\s_-]+/g, '')
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function formatDate(timestamp: number): string {
  if (!timestamp) return '—'
  return new Intl.DateTimeFormat('fr-BE', { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safe / 60).toString().padStart(2, '0')
  const remainder = (safe % 60).toString().padStart(2, '0')
  return `${minutes}:${remainder}`
}

function toLocalDateTime(timestamp: number): string {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function readError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback
  const message = (payload as { message?: unknown }).message
  if (typeof message === 'string') return message
  if (Array.isArray(message) && message.every((entry) => typeof entry === 'string')) return message.join(' ')
  return fallback
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) throw new Error(readError(payload, 'La requête a échoué.'))
  return payload as T
}

function dueFirst(left: Lead, right: Lead, now: number): number {
  const leftDue = left.callbackAt > 0 && left.callbackAt <= now
  const rightDue = right.callbackAt > 0 && right.callbackAt <= now
  if (leftDue !== rightDue) return leftDue ? -1 : 1
  if (leftDue && rightDue) return left.callbackAt - right.callbackAt
  return right.receivedAt - left.receivedAt
}

function LeadFields({ lead }: { lead: Lead }) {
  const values = new Map<string, { label: string; value: string }>()
  const data = lead.data ?? {}
  for (const [key, raw] of Object.entries(data)) {
    const value = displayValue(raw)
    if (!value) continue
    const normalized = normalizedKey(key)
    const label = fieldLabels[normalized] ?? key
    values.set(label, { label, value })
  }
  if (lead.email) values.set('E-mail', { label: 'E-mail', value: lead.email })
  if (lead.agentName) values.set('Agent assigné', { label: 'Agent assigné', value: lead.agentName })

  if (!values.size) {
    return <p className="text-sm text-slate-500 dark:text-slate-400">Aucune donnée complémentaire.</p>
  }

  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {[...values.values()].map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</dt>
          <dd className="mt-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export default function AgentWorkspace({ user, csrf, onLogout, logoutPending }: Props) {
  const queryClient = useQueryClient()
  const selectedLeadId = useAgentWorkspaceStore((state) => state.selectedLeadId)
  const selectLead = useAgentWorkspaceStore((state) => state.selectLead)
  const localAgentState = useAgentWorkspaceStore((state) => state.state)
  const localPauseReason = useAgentWorkspaceStore((state) => state.pauseReason)
  const setAgentState = useAgentWorkspaceStore((state) => state.setState)
  const theme = useAgentWorkspaceStore((state) => state.theme)
  const toggleTheme = useAgentWorkspaceStore((state) => state.toggleTheme)
  const [search, setSearch] = useState('')
  const [statusCode, setStatusCode] = useState('')
  const [message, setMessage] = useState('')
  const [toast, setToast] = useState('')
  const [callbackOpen, setCallbackOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [localStateSince, setLocalStateSince] = useState(0)
  const [wrapUpUntil, setWrapUpUntil] = useState(0)
  const [noteText, setNoteText] = useState('')
  const [saleProduct, setSaleProduct] = useState('')
  const [saleDate, setSaleDate] = useState('')
  const qualificationForm = useRef<HTMLFormElement>(null)
  const csrfHeaders = useMemo(() => ({ 'X-CSRF-Token': csrf }), [csrf])

  const leadsQuery = useQuery({
    queryKey: ['agent-leads', user.id],
    queryFn: () => requestJson<Lead[]>('/api/leads'),
    refetchInterval: 4_000,
  })
  const statusesQuery = useQuery({
    queryKey: ['lead-statuses', user.id],
    queryFn: () => requestJson<LeadStatus[]>('/api/statuses'),
  })
  const callbacksQuery = useQuery({
    queryKey: ['callbacks-today', user.id],
    queryFn: () => requestJson<CallbackReminder[]>('/api/callbacks/today'),
    refetchInterval: 20_000,
  })
  const agentStateQuery = useQuery({
    queryKey: ['agent-state', user.id],
    queryFn: () => requestJson<AgentStatePayload>('/api/agents/me/state'),
  })
  const remoteAgentState = agentStateQuery.data
  const agentState = remoteAgentState?.state ?? localAgentState
  const pauseReason = remoteAgentState?.state === 'PAUSE'
    ? remoteAgentState.reason
    : localPauseReason
  const stateSince = Math.max(remoteAgentState?.changedAt ?? 0, localStateSince) || now

  const leads = leadsQuery.data ?? EMPTY_LEADS
  const statuses = statusesQuery.data ?? EMPTY_STATUSES
  const openLeads = useMemo(
    () => leads.filter((lead) => lead.statusKind !== 'final'),
    [leads],
  )
  const orderedQueue = useMemo(
    () => [...openLeads].sort((left, right) => dueFirst(left, right, now)),
    [now, openLeads],
  )
  const filteredQueue = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('fr-BE')
    if (!query) return orderedQueue
    return orderedQueue.filter((lead) =>
      `${lead.name} ${lead.phone} ${lead.email}`.toLocaleLowerCase('fr-BE').includes(query),
    )
  }, [orderedQueue, search])
  const selectedLead = leads.find((lead) => lead.id === selectedLeadId) ?? null
  const activeCall = selectedLead?.calls.find(
    (call) => !call.finishedAt && !call.cancelled && call.actorId === user.id,
  )
  const selectedStatus = statuses.find((status) => status.code === statusCode)
  const dueCallbacks = callbacksQuery.data ?? EMPTY_CALLBACKS
  const dueLeadCount = orderedQueue.filter((lead) => lead.callbackAt > 0 && lead.callbackAt <= now).length

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!selectedLeadId && orderedQueue.length) selectLead(orderedQueue[0].id)
    if (selectedLeadId && !leads.some((lead) => lead.id === selectedLeadId) && orderedQueue.length) {
      selectLead(orderedQueue[0].id)
    }
  }, [leads, orderedQueue, selectLead, selectedLeadId])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3_500)
    return () => window.clearTimeout(timer)
  }, [toast])

  const refreshAgentData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['agent-leads', user.id] }),
      queryClient.invalidateQueries({ queryKey: ['callbacks-today', user.id] }),
    ])
  }, [queryClient, user.id])

  useEffect(() => {
    const socket = io(window.location.origin, { withCredentials: true })
    socket.on('telephony.call', () => {
      void refreshAgentData()
    })
    socket.on('agent.state.changed', (payload: AgentStatePayload) => {
      if (payload.agentId !== user.id) return
      queryClient.setQueryData(['agent-state', user.id], payload)
      if (payload.state === 'OFFLINE' || payload.state === 'AVAILABLE' || payload.state === 'PAUSE') {
        setAgentState(payload.state, payload.reason)
        setLocalStateSince(payload.changedAt)
      }
    })
    return () => {
      socket.disconnect()
    }
  }, [queryClient, refreshAgentData, setAgentState, user.id])

  const agentStateMutation = useMutation({
    mutationFn: (input: { state: 'OFFLINE' | 'AVAILABLE' | 'PAUSE'; reason?: string }) =>
      requestJson<AgentStatePayload>('/api/agents/me/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify(input),
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['agent-state', user.id], result)
      setAgentState(
        result.state === 'OFFLINE' || result.state === 'PAUSE' ? result.state : 'AVAILABLE',
        result.reason,
      )
      setLocalStateSince(result.changedAt || Date.now())
      setMessage('')
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const startCallMutation = useMutation({
    mutationFn: (lead: Lead) =>
      requestJson<StartCallResult>(`/api/leads/${lead.id}/calls/start`, {
        method: 'POST',
        headers: csrfHeaders,
      }),
    onSuccess: async (result, lead) => {
      setMessage('')
      setLocalStateSince(Date.now())
      setWrapUpUntil(0)
      setToast(
        result.telephony?.manualConfirmationRequired
          ? 'Appel préparé : confirmez le décroché dans microSIP.'
          : result.telephony?.provider === 'mock'
            ? 'Simulation d’appel démarrée.'
            : 'Appel démarré.',
      )
      if (result.telephony?.dialUri) window.location.assign(result.telephony.dialUri)
      selectLead(lead.id)
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const finishCallMutation = useMutation({
    mutationFn: (input: {
      lead: Lead
      call: Call
      statusCode: string
      callbackAt: number | null
      callbackScope: 'personal' | 'global'
      substatus: string
      comment: string
    }) =>
      requestJson(`/api/leads/${input.lead.id}/calls/${input.call.id}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({
          statusCode: input.statusCode,
          callbackAt: input.callbackAt,
          callbackScope: input.callbackScope,
          substatus: input.substatus,
          comment: input.comment,
        }),
      }),
    onSuccess: async (_result, variables) => {
      setMessage('')
      setWrapUpUntil(Date.now() + 30_000)
      setLocalStateSince(Date.now())
      const currentIndex = orderedQueue.findIndex((lead) => lead.id === variables.lead.id)
      const nextLead = orderedQueue.slice(currentIndex + 1).find((lead) => lead.id !== variables.lead.id)
      if (nextLead) selectLead(nextLead.id)
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const confirmAnsweredMutation = useMutation({
    mutationFn: (input: { lead: Lead; call: Call }) =>
      requestJson(`/api/leads/${input.lead.id}/calls/${input.call.id}/telephony/answered`, {
        method: 'POST',
        headers: csrfHeaders,
      }),
    onSuccess: async () => {
      setToast('Appel confirmé comme décroché.')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const confirmEndedMutation = useMutation({
    mutationFn: (input: { lead: Lead; call: Call }) =>
      requestJson(`/api/leads/${input.lead.id}/calls/${input.call.id}/telephony/ended`, {
        method: 'POST',
        headers: csrfHeaders,
      }),
    onSuccess: async () => {
      setToast('Appel terminé. Consignez maintenant le résultat.')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const hangupMutation = useMutation({
    mutationFn: (input: { lead: Lead; call: Call }) =>
      requestJson(`/api/leads/${input.lead.id}/calls/${input.call.id}/hangup`, {
        method: 'POST',
        headers: csrfHeaders,
      }),
    onSuccess: async () => {
      setToast('Appel terminé. Consignez maintenant le résultat.')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const noteMutation = useMutation({
    mutationFn: (input: { leadId: string; body: string }) =>
      requestJson(`/api/leads/${input.leadId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({ body: input.body }),
      }),
    onSuccess: async () => {
      setNoteText('')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const callbackMutation = useMutation({
    mutationFn: (input: { leadId: string; scheduledAt: number; scope: 'personal' | 'global' }) =>
      requestJson(`/api/leads/${input.leadId}/callbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify({ scheduledAt: input.scheduledAt, scope: input.scope }),
      }),
    onSuccess: async () => {
      setCallbackOpen(false)
      setToast('Rappel planifié.')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const editLeadMutation = useMutation({
    mutationFn: (input: {
      leadId: string
      name: string
      phone: string
      email: string
      data: Record<string, unknown>
    }) =>
      requestJson(`/api/leads/${input.leadId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders },
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      setEditOpen(false)
      setToast('Fiche mise à jour.')
      await refreshAgentData()
    },
    onError: (error: Error) => setMessage(error.message),
  })

  const callsToday = leads.flatMap((lead) => lead.calls).filter((call) => {
    const date = new Date(call.startedAt)
    const today = new Date(now)
    return date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth() &&
      date.getDate() === today.getDate()
  })
  const connectedToday = callsToday.filter((call) => call.connected || call.answeredAt > 0).length
  const salesToday = callsToday.filter((call) => call.statusCode === 'sale').length
  const remainingWrap = Math.max(0, Math.ceil((wrapUpUntil - now) / 1_000))
  const stateLabel = activeCall
    ? activeCall.technicalResult === 'answered' ? 'En appel' : 'Appel en cours'
    : remainingWrap > 0 ? 'Post-appel'
      : agentState === 'PAUSE' ? 'Pause'
        : agentState === 'OFFLINE' ? 'Hors ligne' : 'Disponible'
  const stateElapsed = Math.floor((now - stateSince) / 1_000)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target
      const isEditing = target instanceof HTMLElement &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      if (isEditing || event.altKey || event.ctrlKey || event.metaKey) return
      if (/^[1-9]$/.test(event.key)) {
        const status = statuses[Number(event.key) - 1]
        if (status) {
          setStatusCode(status.code)
          setToast(`Statut sélectionné : ${status.label}`)
        }
      } else if (event.key === 'Enter' && activeCall) {
        event.preventDefault()
        qualificationForm.current?.requestSubmit()
      } else if (event.code === 'Space' && activeCall) {
        event.preventDefault()
        setToast('Le microphone se contrôle dans microSIP avec ce mode téléphonique.')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeCall, statuses])

  function chooseNextLead() {
    if (!orderedQueue.length) return
    const currentIndex = orderedQueue.findIndex((lead) => lead.id === selectedLeadId)
    const next = orderedQueue[(currentIndex + 1) % orderedQueue.length]
    selectLead(next.id)
    setStatusCode('')
    setMessage('')
  }

  function submitQualification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedLead || !activeCall) return
    const form = new FormData(event.currentTarget)
    const chosenStatus = String(form.get('statusCode') ?? statusCode)
    const status = statuses.find((item) => item.code === chosenStatus)
    const callbackDate = String(form.get('callbackAt') ?? '')
    const callbackAt = callbackDate ? new Date(callbackDate).getTime() : null
    if (!status) {
      setMessage('Choisissez un résultat d’appel.')
      return
    }
    if (status.kind === 'retry' && (!callbackAt || callbackAt <= Date.now())) {
      setMessage('Choisissez une date de rappel dans le futur.')
      return
    }

    const saleData = status.code === 'sale'
      ? [
          saleProduct ? `Produit : ${saleProduct}` : '',
          saleDate ? `Date souhaitée : ${saleDate}` : '',
        ].filter(Boolean).join(' · ')
      : ''
    const comment = [saleData, String(form.get('comment') ?? '').trim()].filter(Boolean).join('\n')
    finishCallMutation.mutate({
      lead: selectedLead,
      call: activeCall,
      statusCode: chosenStatus,
      callbackAt,
      callbackScope: form.get('callbackScope') === 'global' ? 'global' : 'personal',
      substatus: String(form.get('substatus') ?? ''),
      comment,
    })
  }

  function submitNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedLead || !noteText.trim()) return
    noteMutation.mutate({ leadId: selectedLead.id, body: noteText.trim() })
  }

  function submitCallback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedLead) return
    const form = new FormData(event.currentTarget)
    const scheduledAt = new Date(String(form.get('scheduledAt') ?? '')).getTime()
    if (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now()) {
      setMessage('Choisissez une date de rappel située dans le futur.')
      return
    }
    callbackMutation.mutate({
      leadId: selectedLead.id,
      scheduledAt,
      scope: form.get('scope') === 'global' ? 'global' : 'personal',
    })
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedLead) return
    const form = new FormData(event.currentTarget)
    const data = {
      ...selectedLead.data,
      postalCode: String(form.get('postalCode') ?? ''),
      currentProvider: String(form.get('currentProvider') ?? ''),
      housing: String(form.get('housing') ?? ''),
      fiberInterest: String(form.get('fiberInterest') ?? ''),
      fiberEligibility: String(form.get('fiberEligibility') ?? ''),
      age: String(form.get('age') ?? ''),
      address: String(form.get('address') ?? ''),
    }
    editLeadMutation.mutate({
      leadId: selectedLead.id,
      name: String(form.get('name') ?? ''),
      phone: String(form.get('phone') ?? ''),
      email: String(form.get('email') ?? ''),
      data,
    })
  }

  async function copyPhone() {
    if (!selectedLead) return
    try {
      await navigator.clipboard.writeText(selectedLead.phone)
      setToast('Numéro copié.')
    } catch {
      setMessage('Impossible de copier le numéro depuis ce navigateur.')
    }
  }

  function getCurrentValue(key: string): string {
    if (!selectedLead) return ''
    return displayValue(selectedLead.data?.[key])
  }

  const refreshError = leadsQuery.error ?? statusesQuery.error ?? callbacksQuery.error ?? agentStateQuery.error

  return (
    <div className={cn(theme === 'dark' && 'dark')}>
      <section className="agent-workspace min-h-[calc(100vh-125px)] rounded-2xl bg-slate-50 p-3 text-slate-900 dark:bg-slate-950 dark:text-slate-100 sm:p-5">
        <div className="sticky top-2 z-20 mb-4 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className={cn(
                'size-2.5 rounded-full',
                activeCall ? 'animate-pulse bg-emerald-500' : agentState === 'PAUSE' ? 'bg-amber-500' : agentState === 'OFFLINE' ? 'bg-slate-400' : 'bg-blue-500',
              )} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-sm">{stateLabel}</strong>
                  {agentState === 'PAUSE' && pauseReason && (
                    <Badge className="bg-amber-100 text-amber-800">{pauseReason}</Badge>
                  )}
                  {remainingWrap > 0 && (
                    <Badge className="bg-violet-100 text-violet-800">Reprise dans {formatClock(remainingWrap)}</Badge>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  État depuis {formatClock(activeCall ? Math.floor((now - activeCall.startedAt) / 1_000) : stateElapsed)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="hidden items-center gap-4 pr-2 text-xs sm:flex">
                <span><b className="text-slate-900 dark:text-white">{callsToday.length}</b> appels</span>
                <span><b className="text-slate-900 dark:text-white">{connectedToday}</b> décrochés</span>
                <span><b className="text-emerald-700 dark:text-emerald-400">{salesToday}</b> ventes</span>
              </div>
              {agentState === 'OFFLINE' ? (
                <Button
                  size="sm"
                  disabled={agentStateMutation.isPending || agentStateQuery.isLoading}
                  onClick={() => agentStateMutation.mutate({ state: 'AVAILABLE' })}
                >
                  <Play className="size-4" /> Prendre poste
                </Button>
              ) : agentState === 'PAUSE' ? (
                <Button variant="outline" size="sm" onClick={() => {
                  agentStateMutation.mutate({ state: 'AVAILABLE' })
                }} disabled={agentStateMutation.isPending}>
                  <Play className="size-4" /> Reprendre
                </Button>
              ) : (
                <>
                <label className="flex items-center gap-1">
                  <span className="sr-only">Motif de pause</span>
                  <select
                    className="h-8 max-w-28 rounded-md border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                    aria-label="Motif de pause"
                    value={pauseReason}
                    onChange={(event) => {
                      if (event.target.value) {
                        agentStateMutation.mutate({ state: 'PAUSE', reason: event.target.value })
                      }
                    }}
                  >
                    <option value="">Pause…</option>
                    <option value="Pause">Pause</option>
                    <option value="Repas">Repas</option>
                    <option value="Formation">Formation</option>
                    <option value="Technique">Problème technique</option>
                  </select>
                  <Pause className="hidden size-4 text-slate-500 sm:block" />
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={agentStateMutation.isPending || !!activeCall}
                  onClick={() => agentStateMutation.mutate({ state: 'OFFLINE' })}
                >
                  Hors ligne
                </Button>
                </>
              )}
              <Button variant="ghost" size="icon" aria-label={theme === 'light' ? 'Activer le thème sombre' : 'Activer le thème clair'} onClick={toggleTheme}>
                {theme === 'light' ? <Moon className="size-4" /> : <Sun className="size-4" />}
              </Button>
              <Button variant="ghost" size="sm" onClick={onLogout} disabled={logoutPending}>
                <LogOut className="size-4" /> <span className="hidden sm:inline">Quitter</span>
              </Button>
            </div>
          </div>
        </div>

        {message && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" />
            <span className="flex-1">{message}</span>
            <button type="button" aria-label="Fermer le message" onClick={() => setMessage('')}><X className="size-4" /></button>
          </div>
        )}
        {refreshError && (
          <div className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
            {refreshError instanceof Error ? refreshError.message : 'Impossible de charger l’espace agent.'}
            <Button className="ml-2" size="sm" variant="outline" onClick={() => void refreshAgentData()}>Réessayer</Button>
          </div>
        )}
        {toast && <div className="mb-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800" role="status">{toast}</div>}

        <div className="grid items-start gap-4 xl:grid-cols-[260px_minmax(360px,1fr)_340px]">
          <Card className="overflow-hidden dark:border-slate-800 dark:bg-slate-900">
            <CardHeader className="border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>File de campagne</CardTitle>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{openLeads.length} à traiter</p>
                </div>
                <Badge className="bg-blue-50 text-blue-700">{dueLeadCount} rappels dus</Badge>
              </div>
              <div className="relative mt-3">
                <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
                <Input
                  className="pl-9"
                  aria-label="Rechercher dans ma file"
                  placeholder="Nom, téléphone…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </CardHeader>
            <div className="max-h-[70vh] overflow-y-auto p-2" aria-label="Leads à traiter">
              {leadsQuery.isLoading && <p className="p-3 text-sm text-slate-500">Chargement…</p>}
              {!leadsQuery.isLoading && filteredQueue.map((lead) => (
                <button
                  type="button"
                  key={lead.id}
                  onClick={() => {
                    selectLead(lead.id)
                    setStatusCode('')
                    setMessage('')
                  }}
                  className={cn(
                    'mb-1 w-full rounded-lg border p-3 text-left transition-colors',
                    selectedLeadId === lead.id
                      ? 'border-blue-300 bg-blue-50 dark:border-blue-700 dark:bg-blue-950/60'
                      : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800',
                  )}
                  aria-current={selectedLeadId === lead.id ? 'true' : undefined}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{lead.name || 'Sans nom'}</span>
                    {lead.callbackAt > 0 && lead.callbackAt <= now && (
                      <CalendarClock className="size-4 shrink-0 text-amber-600" aria-label="Rappel dû" />
                    )}
                  </span>
                  <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{lead.phone}</span>
                  <span className="mt-2 flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] text-slate-500">
                      {lead.callbackAt > 0 ? `Rappel · ${formatDate(lead.callbackAt)}` : `Reçu · ${formatDate(lead.receivedAt)}`}
                    </span>
                    <Badge className="shrink-0 bg-slate-100 text-slate-600">{lead.calls.length} essai{lead.calls.length === 1 ? '' : 's'}</Badge>
                  </span>
                </button>
              ))}
              {!leadsQuery.isLoading && filteredQueue.length === 0 && (
                <p className="p-4 text-sm text-slate-500">
                  {openLeads.length ? 'Aucun résultat pour cette recherche.' : 'Votre file est vide pour le moment.'}
                </p>
              )}
            </div>
            <CardContent className="border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <CardTitle>Mes rappels du jour</CardTitle>
                <span className="text-xs text-slate-500">{dueCallbacks.length}</span>
              </div>
              <div className="mt-2 space-y-2">
                {dueCallbacks.slice(0, 4).map((callback) => (
                  <button
                    type="button"
                    key={callback.id}
                    className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                    onClick={() => {
                      selectLead(callback.leadId)
                      setMessage('')
                    }}
                  >
                    <Clock3 className="size-4 shrink-0 text-amber-600" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{callback.name}</span>
                      <span className="block text-[11px] text-slate-500">{formatDate(callback.scheduledAt)}</span>
                    </span>
                    {callback.scope === 'global' && <Badge className="bg-violet-50 text-violet-700">Équipe</Badge>}
                  </button>
                ))}
                {!dueCallbacks.length && <p className="text-xs text-slate-500">Aucun rappel programmé aujourd’hui.</p>}
              </div>
            </CardContent>
          </Card>

          <div className="min-w-0 space-y-4">
            {!selectedLead && (
              <Card className="p-8 text-center dark:border-slate-800 dark:bg-slate-900">
                <UserRound className="mx-auto size-8 text-slate-400" />
                <h2 className="mt-3 font-semibold">Sélectionnez un lead dans la file</h2>
                <p className="mt-1 text-sm text-slate-500">Les rappels dus apparaissent en tête.</p>
              </Card>
            )}
            {selectedLead && (
              <>
                <Card className="dark:border-slate-800 dark:bg-slate-900">
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-xl font-bold tracking-tight">{selectedLead.name || 'Sans nom'}</h2>
                          {selectedLead.statusLabel && (
                            <Badge style={{ backgroundColor: selectedLead.statusColor, color: '#fff' }}>
                              {selectedLead.statusLabel}
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">Lead reçu le {formatDate(selectedLead.receivedAt)}</p>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                          <Pencil className="size-4" /> Modifier
                        </Button>
                        <Button variant="outline" size="sm" onClick={chooseNextLead} disabled={orderedQueue.length < 2}>
                          <SkipForward className="size-4" /> Passer
                        </Button>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm font-bold text-slate-900 dark:bg-slate-800 dark:text-white">
                        <Phone className="size-4 text-emerald-600" /> {selectedLead.phone}
                      </span>
                      <Button variant="ghost" size="sm" aria-label="Copier le numéro" onClick={() => void copyPhone()}>
                        <Copy className="size-4" /> Copier
                      </Button>
                      <Badge className="bg-slate-100 text-slate-700">{selectedLead.calls.length} tentative{selectedLead.calls.length === 1 ? '' : 's'}</Badge>
                      {selectedLead.callbackAt > 0 && <Badge className="bg-amber-50 text-amber-800"><CalendarClock className="mr-1 size-3" />{formatDate(selectedLead.callbackAt)}</Badge>}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        onClick={() => startCallMutation.mutate(selectedLead)}
                        disabled={!!activeCall || startCallMutation.isPending || agentState !== 'AVAILABLE' || selectedLead.statusKind === 'final'}
                      >
                        <Phone className="size-4" />
                        {startCallMutation.isPending ? 'Connexion…' : 'Appeler avec microSIP'}
                      </Button>
                      <Button variant="outline" onClick={() => setCallbackOpen(true)}>
                        <CalendarClock className="size-4" /> Rappeler plus tard
                      </Button>
                      <a
                        className={cn(
                          'inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
                          !selectedLead.phone && 'pointer-events-none opacity-50',
                        )}
                        href={`sms:${selectedLead.phone}?body=${encodeURIComponent(`Bonjour ${selectedLead.name}, je vous contacte au sujet de votre demande.`)}`}
                      >
                        <MessageSquare className="size-4" /> SMS
                      </a>
                      {selectedLead.email && (
                        <a
                          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          href={`mailto:${selectedLead.email}?subject=${encodeURIComponent('Votre demande fibre')}&body=${encodeURIComponent(`Bonjour ${selectedLead.name},\n\nJe reviens vers vous au sujet de votre demande.`)}`}
                        >
                          <Mail className="size-4" /> E-mail
                        </a>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="border-t border-slate-100 dark:border-slate-800">
                    <LeadFields lead={selectedLead} />
                    <div className="mt-4 flex flex-wrap gap-2">
                      {displayValue(selectedLead.data.fiberInterest) && <Badge className="bg-cyan-50 text-cyan-800">Intérêt fibre · {displayValue(selectedLead.data.fiberInterest)}</Badge>}
                      {displayValue(selectedLead.data.fiberEligibility) && <Badge className="bg-emerald-50 text-emerald-800">Éligibilité · {displayValue(selectedLead.data.fiberEligibility)}</Badge>}
                    </div>
                  </CardContent>
                </Card>

                {activeCall && (
                  <Card className="border-emerald-200 dark:border-emerald-900 dark:bg-slate-900">
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div className="flex items-center gap-3">
                        <span className="relative flex size-3">
                          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex size-3 rounded-full bg-emerald-500" />
                        </span>
                        <div>
                          <p className="text-sm font-bold">{activeCall.technicalResult === 'answered' ? 'Appel décroché' : activeCall.technicalResult === 'ringing' ? 'Sonnerie…' : 'Appel en cours'}</p>
                          <p className="text-xs text-slate-500">{activeCall.provider || 'preview'} · {activeCall.technicalResult || 'initialisation'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1.5 font-mono text-sm dark:bg-slate-800" aria-label="Chronomètre d’appel">
                          <Timer className="size-4" /> {formatClock(Math.floor((now - activeCall.startedAt) / 1_000))}
                        </span>
                        <Button variant="outline" size="sm" disabled title="Le microphone se contrôle dans microSIP avec le provider actuel.">
                          <Mic className="size-4" /> Muet
                        </Button>
                        {activeCall.provider === 'uri' ? (
                          <>
                            {activeCall.technicalResult !== 'answered' && activeCall.technicalResult !== 'ended' && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={confirmAnsweredMutation.isPending}
                                onClick={() => confirmAnsweredMutation.mutate({ lead: selectedLead, call: activeCall })}
                              >
                                <Mic className="size-4" /> Décroché
                              </Button>
                            )}
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={confirmEndedMutation.isPending || !!activeCall.endedAt}
                              onClick={() => confirmEndedMutation.mutate({ lead: selectedLead, call: activeCall })}
                            >
                              <PhoneOff className="size-4" /> Fin de l’appel
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={hangupMutation.isPending || !!activeCall.endedAt}
                            onClick={() => hangupMutation.mutate({ lead: selectedLead, call: activeCall })}
                          >
                            <PhoneOff className="size-4" /> Raccrocher
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )}

                <Card className="dark:border-slate-800 dark:bg-slate-900">
                  <CardHeader className="flex-row items-center justify-between">
                    <div>
                      <CardTitle>Qualification de l’appel</CardTitle>
                      <p className="text-xs text-slate-500">Sélectionnez le résultat puis enregistrez.</p>
                    </div>
                    <span className="text-xs text-slate-500">Touches 1–9 · Entrée</span>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {statuses.map((status, index) => (
                        <button
                          type="button"
                          key={status.code}
                          onClick={() => setStatusCode(status.code)}
                          aria-pressed={statusCode === status.code}
                          className={cn(
                            'flex min-h-10 items-center justify-between gap-1 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold transition',
                            statusCode === status.code
                              ? 'ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-slate-900'
                              : 'border-slate-200 hover:border-slate-300 dark:border-slate-700',
                          )}
                          style={{
                            backgroundColor: statusCode === status.code ? status.color : `${status.color}12`,
                            color: statusCode === status.code ? '#fff' : status.color,
                          }}
                        >
                          <span className="min-w-0">{status.label}</span>
                          <span className="shrink-0 opacity-70">{index + 1}</span>
                        </button>
                      ))}
                    </div>

                    <form ref={qualificationForm} className="mt-4 space-y-3" onSubmit={submitQualification}>
                      {selectedStatus?.code === 'bad_target' && (
                        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                          Sous-motif
                          <select name="substatus" className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-800" required>
                            <option value="">Choisir un motif…</option>
                            {horsCibleMotifs.map((motif) => <option key={motif}>{motif}</option>)}
                          </select>
                        </label>
                      )}
                      {selectedStatus?.code === 'sale' && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                            Produit vendu
                            <Input className="mt-1" name="product" value={saleProduct} onChange={(event) => setSaleProduct(event.target.value)} placeholder="Offre fibre…" />
                          </label>
                          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                            Date souhaitée
                            <Input className="mt-1" name="saleDate" type="date" value={saleDate} onChange={(event) => setSaleDate(event.target.value)} />
                          </label>
                        </div>
                      )}
                      {selectedStatus?.kind === 'retry' && (
                        <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
                          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                            Date et heure du rappel
                            <Input className="mt-1" name="callbackAt" type="datetime-local" min={toLocalDateTime(now + 60_000)} required />
                          </label>
                          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                            Rappel pour
                            <select name="callbackScope" defaultValue="personal" className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-800">
                              <option value="personal">Moi</option>
                              <option value="global">Toute l’équipe</option>
                            </select>
                          </label>
                        </div>
                      )}
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                        Commentaire
                        <textarea name="comment" rows={3} maxLength={2000} placeholder="Résumé de l’échange, besoin ou objection…" className="mt-1 w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                      </label>
                      <div className="flex justify-end">
                        <Button type="submit" disabled={!activeCall || !statusCode || finishCallMutation.isPending}>
                          <Check className="size-4" /> {finishCallMutation.isPending ? 'Enregistrement…' : 'Valider et suivant'}
                        </Button>
                      </div>
                    </form>
                  </CardContent>
                </Card>

                <Card className="dark:border-slate-800 dark:bg-slate-900">
                  <CardHeader>
                    <CardTitle>Commentaires</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form className="flex gap-2" onSubmit={submitNote}>
                      <Input aria-label="Ajouter un commentaire" value={noteText} onChange={(event) => setNoteText(event.target.value)} maxLength={2000} placeholder="Ajouter une note au dossier…" />
                      <Button type="submit" aria-label="Enregistrer le commentaire" disabled={!noteText.trim() || noteMutation.isPending}>
                        <Send className="size-4" />
                      </Button>
                    </form>
                    {selectedLead.notes.slice(0, 3).map((note) => (
                      <div key={note.id} className="mt-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                        <p className="whitespace-pre-wrap text-sm">{note.body}</p>
                        <p className="mt-1 text-[11px] text-slate-500">{note.actorName} · {formatDate(note.createdAt)}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </>
            )}
          </div>

          <aside className="min-w-0 space-y-4">
            <Card className="dark:border-slate-800 dark:bg-slate-900">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Script de campagne</CardTitle>
                  <Badge className="bg-blue-50 text-blue-700">Preview</Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="rounded-lg bg-blue-50/70 p-4 text-sm leading-6 text-slate-700 dark:bg-blue-950/40 dark:text-slate-200">
                  <p className="font-bold">Introduction</p>
                  <p className="mt-1">Bonjour, je vous appelle au sujet des solutions internet disponibles à votre adresse.</p>
                  <p className="mt-3 font-bold">Découverte</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    <li>Quel est votre fournisseur actuel ?</li>
                    <li>Êtes-vous propriétaire ou locataire ?</li>
                    <li>Quelle importance accordez-vous à la fibre ?</li>
                  </ul>
                  <p className="mt-3 font-bold">Conclusion</p>
                  <p className="mt-1">Récapitulez l’offre, vérifiez l’accord et consignez le résultat.</p>
                </div>
                <p className="mt-3 text-[11px] text-slate-500">Le script éditable par campagne sera connecté dans l’étape Campagnes.</p>
              </CardContent>
            </Card>

            <Card className="dark:border-slate-800 dark:bg-slate-900">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Historique du lead</CardTitle>
                  <History className="size-4 text-slate-400" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="max-h-[55vh] space-y-3 overflow-y-auto">
                  {selectedLead?.calls.map((call) => (
                    <div key={call.id} className="relative border-l-2 border-slate-200 pl-3 dark:border-slate-700">
                      <span className={cn(
                        'absolute -left-[5px] top-1 size-2 rounded-full',
                        call.statusCode === 'sale' ? 'bg-emerald-500' : 'bg-blue-500',
                      )} />
                      <p className="text-xs font-bold">{call.statusLabel || (call.cancelled ? 'Appel annulé' : 'Appel en cours')}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">{formatDate(call.startedAt)} · {call.actorName}</p>
                      {call.technicalResult && <p className="mt-1 text-[11px] text-slate-500">Téléphonie · {call.technicalResult}</p>}
                      {call.durationSeconds > 0 && <p className="text-[11px] text-slate-500">Durée · {formatClock(call.durationSeconds)}</p>}
                      {call.substatus && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{call.substatus}</p>}
                      {call.comment && <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-300">{call.comment}</p>}
                    </div>
                  ))}
                  {selectedLead?.notes.map((note) => (
                    <div key={note.id} className="relative border-l-2 border-violet-200 pl-3 dark:border-violet-900">
                      <span className="absolute -left-[5px] top-1 size-2 rounded-full bg-violet-500" />
                      <p className="text-xs font-bold">Note · {note.actorName}</p>
                      <p className="text-[11px] text-slate-500">{formatDate(note.createdAt)}</p>
                      <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-300">{note.body}</p>
                    </div>
                  ))}
                  {!selectedLead?.calls.length && !selectedLead?.notes.length && (
                    <p className="text-sm text-slate-500">Pas encore d’historique pour ce lead.</p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card className="dark:border-slate-800 dark:bg-slate-900">
              <CardHeader>
                <CardTitle>Raccourcis</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs text-slate-500 dark:text-slate-400">
                <p><kbd className="rounded border px-1.5 py-0.5">1–9</kbd> sélectionner un statut</p>
                <p><kbd className="rounded border px-1.5 py-0.5">Entrée</kbd> valider et passer au suivant</p>
                <p><kbd className="rounded border px-1.5 py-0.5">Espace</kbd> rappel du contrôle micro dans microSIP</p>
              </CardContent>
            </Card>
          </aside>
        </div>

        {callbackOpen && selectedLead && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCallbackOpen(false)
          }}>
            <Card className="w-full max-w-md dark:border-slate-700 dark:bg-slate-900" role="dialog" aria-modal="true" aria-labelledby="callback-title">
              <CardHeader className="flex-row items-center justify-between">
                <div>
                  <CardTitle id="callback-title">Planifier un rappel</CardTitle>
                  <p className="text-xs text-slate-500">{selectedLead.name} · {selectedLead.phone}</p>
                </div>
                <Button variant="ghost" size="icon" aria-label="Fermer" onClick={() => setCallbackOpen(false)}><X className="size-4" /></Button>
              </CardHeader>
              <CardContent>
                <form className="space-y-4" onSubmit={submitCallback}>
                  <label className="block text-sm font-medium">
                    Date et heure
                    <Input className="mt-1" name="scheduledAt" type="datetime-local" min={toLocalDateTime(now + 60_000)} defaultValue={toLocalDateTime(now + 3_600_000)} required />
                  </label>
                  <label className="block text-sm font-medium">
                    Rappel
                    <select className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-800" name="scope" defaultValue="personal">
                      <option value="personal">Pour moi</option>
                      <option value="global">Pour toute l’équipe</option>
                    </select>
                  </label>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setCallbackOpen(false)}>Annuler</Button>
                    <Button type="submit" disabled={callbackMutation.isPending}>
                      <CalendarClock className="size-4" /> Planifier
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>
        )}

        {editOpen && selectedLead && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4">
            <Card className="max-h-[90vh] w-full max-w-xl overflow-y-auto dark:border-slate-700 dark:bg-slate-900" role="dialog" aria-modal="true" aria-labelledby="edit-lead-title">
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle id="edit-lead-title">Modifier la fiche</CardTitle>
                <Button variant="ghost" size="icon" aria-label="Fermer" onClick={() => setEditOpen(false)}><X className="size-4" /></Button>
              </CardHeader>
              <CardContent>
                <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitEdit}>
                  <label className="text-xs font-medium">Nom<Input className="mt-1" name="name" defaultValue={selectedLead.name} required /></label>
                  <label className="text-xs font-medium">Téléphone<Input className="mt-1" name="phone" defaultValue={selectedLead.phone} required /></label>
                  <label className="text-xs font-medium">E-mail<Input className="mt-1" name="email" type="email" defaultValue={selectedLead.email} /></label>
                  <label className="text-xs font-medium">Code postal<Input className="mt-1" name="postalCode" defaultValue={getCurrentValue('postalCode')} /></label>
                  <label className="text-xs font-medium">Fournisseur actuel<Input className="mt-1" name="currentProvider" defaultValue={getCurrentValue('currentProvider')} /></label>
                  <label className="text-xs font-medium">Habitation<Input className="mt-1" name="housing" defaultValue={getCurrentValue('housing')} /></label>
                  <label className="text-xs font-medium">Intérêt fibre<Input className="mt-1" name="fiberInterest" defaultValue={getCurrentValue('fiberInterest')} /></label>
                  <label className="text-xs font-medium">Éligibilité fibre<Input className="mt-1" name="fiberEligibility" defaultValue={getCurrentValue('fiberEligibility')} /></label>
                  <label className="text-xs font-medium">Âge<Input className="mt-1" name="age" inputMode="numeric" defaultValue={getCurrentValue('age')} /></label>
                  <label className="text-xs font-medium sm:col-span-2">Adresse<Input className="mt-1" name="address" defaultValue={getCurrentValue('address')} /></label>
                  <div className="flex justify-end gap-2 sm:col-span-2">
                    <Button variant="outline" onClick={() => setEditOpen(false)}>Annuler</Button>
                    <Button type="submit" disabled={editLeadMutation.isPending}>
                      <Check className="size-4" /> Enregistrer
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>
        )}
      </section>
    </div>
  )
}

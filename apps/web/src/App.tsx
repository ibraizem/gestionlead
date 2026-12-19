import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import LeadsWorkspace from './LeadsWorkspace'
import AgentWorkspace from './agent/AgentWorkspace'
import './App.css'

type Role = 'admin' | 'manager' | 'agent'

type User = {
  id: string
  email: string
  name: string
  role: Role
  mustChangePassword: boolean
}

type SessionReply = {
  setupRequired: boolean
  user: User | null
  csrf: string
}

type AppState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'setup' }
  | { kind: 'login' }
  | { kind: 'authenticated'; user: User; csrf: string }

const roleLabels: Record<Role, string> = {
  admin: 'Administrateur',
  manager: 'Responsable',
  agent: 'Agent',
}

function messageFrom(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback
  const data = payload as { message?: unknown; error?: unknown }
  if (typeof data.message === 'string') return data.message
  if (Array.isArray(data.message) && data.message.every((item) => typeof item === 'string')) {
    return data.message.join(' ')
  }
  if (typeof data.error === 'string') return data.error
  return fallback
}

async function responseJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

function App() {
  const [state, setState] = useState<AppState>({ kind: 'loading' })

  const loadSession = useCallback(async () => {
    setState({ kind: 'loading' })
    try {
      const response = await fetch('/api/auth/session')
      const payload = await responseJson(response)
      if (!response.ok) throw new Error(messageFrom(payload, 'Impossible de vérifier la session.'))
      const session = payload as SessionReply
      if (session.user) {
        setState({ kind: 'authenticated', user: session.user, csrf: session.csrf })
      } else {
        setState(session.setupRequired ? { kind: 'setup' } : { kind: 'login' })
      }
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Impossible de joindre l’API.',
      })
    }
  }, [])

  useEffect(() => {
    void loadSession()
  }, [loadSession])

  async function submitAuth(
    event: FormEvent<HTMLFormElement>,
    endpoint: '/api/auth/setup' | '/api/auth/login',
  ) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    const body =
      endpoint === '/api/auth/setup'
        ? {
            name: String(form.get('name') ?? ''),
            email: String(form.get('email') ?? ''),
            password,
          }
        : {
            email: String(form.get('email') ?? ''),
            password,
          }

    const confirmPassword = form.get('confirmPassword')
    if (typeof confirmPassword === 'string' && password !== confirmPassword) {
      setFormMessage('Les deux mots de passe ne correspondent pas.')
      return
    }

    setFormMessage('')
    setFormPending(true)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await responseJson(response)
      if (!response.ok) throw new Error(messageFrom(payload, 'La demande a échoué.'))
      const result = payload as { user: User; csrf: string }
      setState({ kind: 'authenticated', user: result.user, csrf: result.csrf })
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : 'Une erreur est survenue.')
    } finally {
      setFormPending(false)
    }
  }

  const [formMessage, setFormMessage] = useState('')
  const [formPending, setFormPending] = useState(false)

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (state.kind !== 'authenticated') return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    const confirmPassword = String(form.get('confirmPassword') ?? '')
    if (password !== confirmPassword) {
      setFormMessage('Les deux mots de passe ne correspondent pas.')
      return
    }

    setFormMessage('')
    setFormPending(true)
    try {
      const response = await fetch('/api/auth/password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': state.csrf,
        },
        body: JSON.stringify({
          currentPassword: String(form.get('currentPassword') ?? ''),
          password,
        }),
      })
      const payload = await responseJson(response)
      if (!response.ok) throw new Error(messageFrom(payload, 'Le changement de mot de passe a échoué.'))
      const result = payload as { user: User }
      setState({ ...state, user: result.user })
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : 'Une erreur est survenue.')
    } finally {
      setFormPending(false)
    }
  }

  async function logout() {
    if (state.kind !== 'authenticated') return
    setFormMessage('')
    setFormPending(true)
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': state.csrf },
      })
      const payload = await responseJson(response)
      if (!response.ok) throw new Error(messageFrom(payload, 'La déconnexion a échoué.'))
      setState({ kind: 'login' })
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : 'Une erreur est survenue.')
    } finally {
      setFormPending(false)
    }
  }

  return (
    <main className={state.kind === 'authenticated' && state.user.role === 'agent' ? 'shell shell-agent' : 'shell'}>
      <header className="topbar">
        <div>
          <p className="eyebrow">The Wave · Pilotage & appels</p>
          <h1>Gestion des leads</h1>
        </div>
        {state.kind === 'authenticated' && (
          <div className="user-chip">
            <span>{roleLabels[state.user.role]}</span>
            <strong>{state.user.name}</strong>
          </div>
        )}
      </header>

      {state.kind === 'loading' && (
        <section className="auth-card card" role="status">Vérification de la session…</section>
      )}

      {state.kind === 'error' && (
        <section className="auth-card card">
          <p className="eyebrow">Connexion au serveur</p>
          <h2>Le service est momentanément indisponible.</h2>
          <p className="form-message" role="alert">{state.message}</p>
          <button className="primary-button" onClick={() => void loadSession()}>Réessayer</button>
        </section>
      )}

      {(state.kind === 'setup' || state.kind === 'login') && (
        <section className="auth-card card">
          <p className="eyebrow">{state.kind === 'setup' ? 'Première utilisation' : 'Espace sécurisé'}</p>
          <h2>{state.kind === 'setup' ? 'Créez le compte administrateur' : 'Heureux de vous revoir.'}</h2>
          <p className="auth-intro">
            {state.kind === 'setup'
              ? 'Ce compte administrateur sera le premier accès à votre espace. Choisissez son mot de passe maintenant.'
              : 'Connectez-vous avec les identifiants fournis par votre administrateur.'}
          </p>
          <form
            className="auth-form"
            onSubmit={(event) =>
              void submitAuth(
                event,
                state.kind === 'setup' ? '/api/auth/setup' : '/api/auth/login',
              )
            }
          >
            {state.kind === 'setup' && (
              <label>
                Nom complet
                <input name="name" autoComplete="name" maxLength={100} required />
              </label>
            )}
            <label>
              Adresse e-mail
              <input
                name="email"
                type="email"
                autoComplete="username"
                maxLength={254}
                required
              />
            </label>
            <label>
              Mot de passe
              <input
                name="password"
                type="password"
                autoComplete={state.kind === 'setup' ? 'new-password' : 'current-password'}
                minLength={8}
                maxLength={128}
                required
              />
              {state.kind === 'setup' && <small>8 à 128 caractères.</small>}
            </label>
            {state.kind === 'setup' && (
              <label>
                Confirmer le mot de passe
                <input
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                />
              </label>
            )}
            {formMessage && <p className="form-message" role="alert">{formMessage}</p>}
            <button className="primary-button" disabled={formPending}>
              {formPending
                ? 'Veuillez patienter…'
                : state.kind === 'setup'
                  ? 'Créer le compte'
                  : 'Se connecter'}
            </button>
          </form>
        </section>
      )}

      {state.kind === 'authenticated' && state.user.mustChangePassword && (
        <section className="auth-card card">
          <p className="eyebrow">Sécurisation du compte</p>
          <h2>Choisissez votre mot de passe personnel.</h2>
          <p className="auth-intro">
            Ce mot de passe temporaire ne sera plus valable après cette étape.
          </p>
          <form className="auth-form" onSubmit={(event) => void changePassword(event)}>
            <label>
              Nouveau mot de passe
              <input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required />
            </label>
            <label>
              Confirmer le mot de passe
              <input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} maxLength={128} required />
            </label>
            {formMessage && <p className="form-message" role="alert">{formMessage}</p>}
            <button className="primary-button" disabled={formPending}>
              {formPending ? 'Enregistrement…' : 'Enregistrer mon mot de passe'}
            </button>
          </form>
        </section>
      )}

      {state.kind === 'authenticated' && !state.user.mustChangePassword && (
        <>
          <section className="welcome card">
            <div className="welcome-copy">
              <p className="eyebrow">Bienvenue, {state.user.name}</p>
              <h2>Votre espace de travail est prêt.</h2>
              <p>
                Votre session sécurisée vous donne accès aux fonctionnalités de votre rôle :
                {` ${roleLabels[state.user.role].toLowerCase()}.`}
              </p>
            </div>
            <button className="secondary-button" onClick={() => void logout()} disabled={formPending}>
              Se déconnecter
            </button>
          </section>
          {formMessage && <p className="form-message global-message" role="alert">{formMessage}</p>}
          {state.user.role === 'agent' ? (
            <AgentWorkspace
              user={state.user}
              csrf={state.csrf}
              onLogout={() => void logout()}
              logoutPending={formPending}
            />
          ) : (
            <>
              <LeadsWorkspace user={state.user} csrf={state.csrf} />
              {state.user.role === 'admin' && <AdminUsersPanel csrf={state.csrf} />}
            </>
          )}
        </>
      )}
    </main>
  )
}

type Account = Pick<User, 'id' | 'name' | 'email' | 'role'> & {
  active: boolean
  createdAt: number
}

function AdminUsersPanel({ csrf }: { csrf: string }) {
  const [users, setUsers] = useState<Account[]>([])
  const [message, setMessage] = useState('')
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [pending, setPending] = useState(false)

  const refreshUsers = useCallback(async () => {
    const response = await fetch('/api/users')
    const payload = await responseJson(response)
    if (!response.ok) throw new Error(messageFrom(payload, 'Impossible de charger les comptes.'))
    setUsers(payload as Account[])
  }, [])

  useEffect(() => {
    void refreshUsers().catch((error: unknown) => {
      setMessage(error instanceof Error ? error.message : 'Impossible de charger les comptes.')
    })
  }, [refreshUsers])

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    setMessage('')
    setTemporaryPassword('')
    setPending(true)
    try {
      const response = await fetch('/api/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({
          name: String(form.get('name') ?? ''),
          email: String(form.get('email') ?? ''),
          role: String(form.get('role') ?? ''),
        }),
      })
      const payload = await responseJson(response)
      if (!response.ok) throw new Error(messageFrom(payload, 'La création du compte a échoué.'))
      const created = payload as { temporaryPassword: string }
      setTemporaryPassword(created.temporaryPassword)
      formElement.reset()
      await refreshUsers()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Une erreur est survenue.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="accounts-panel card">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h2>Comptes d’équipe</h2>
        </div>
        <span className="account-count">{users.length} compte{users.length === 1 ? '' : 's'}</span>
      </div>
      <form className="account-form" onSubmit={(event) => void createAccount(event)}>
        <label>
          Nom
          <input name="name" autoComplete="name" maxLength={100} required />
        </label>
        <label>
          E-mail
          <input name="email" type="email" autoComplete="off" maxLength={254} required />
        </label>
        <label>
          Rôle
          <select name="role" defaultValue="agent">
            <option value="agent">Agent</option>
            <option value="manager">Responsable</option>
            <option value="admin">Administrateur</option>
          </select>
        </label>
        <button className="primary-button" disabled={pending}>
          {pending ? 'Création…' : 'Créer le compte'}
        </button>
      </form>
      {message && <p className="form-message" role="alert">{message}</p>}
      {temporaryPassword && (
        <p className="temporary-password" role="status">
          Mot de passe temporaire à communiquer une seule fois : <strong>{temporaryPassword}</strong>
          <span>Le membre devra en choisir un personnel à sa première connexion.</span>
        </p>
      )}
      <div className="account-list">
        {users.map((user) => (
          <div className="account-row" key={user.id}>
            <div><strong>{user.name}</strong><span>{user.email}</span></div>
            <span className="account-role">{roleLabels[user.role]}</span>
          </div>
        ))}
        {users.length === 0 && !message && <p className="empty-state">Chargement des comptes…</p>}
      </div>
    </section>
  )
}

export default App

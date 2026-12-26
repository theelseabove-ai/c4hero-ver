import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { neonClient, getCloudSession, listCloudWorkspaces, saveWorkspaceToCloud, setActiveCloudWorkspace, renameCloudWorkspace, deleteCloudWorkspace, duplicateCloudWorkspace, listCloudWorkspaceVersions, restoreCloudWorkspaceVersion, type CloudWorkspaceSummary, type CloudWorkspaceVersion } from '@/lib/cloudStorage'
import { createBlankWorkspace } from '@/lib/templates'
import { useWorkspaceStore } from '@/store/workspace'

interface Props {
  onOpen: (workspace: CloudWorkspaceSummary) => void
}

export default function CloudAccountPanel({ onOpen }: Props) {
  const navigate = useNavigate()
  const [user, setUser] = useState<{ email?: string; name?: string } | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [signUp, setSignUp] = useState(false)
  const [items, setItems] = useState<CloudWorkspaceSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [historyId, setHistoryId] = useState<string | null>(null)
  const [versions, setVersions] = useState<CloudWorkspaceVersion[]>([])

  const refresh = useCallback(async () => {
    if (!neonClient) { setLoading(false); return }
    setLoading(true)
    try {
      const { data } = await neonClient.auth.getSession()
      const current = data?.session && data?.user ? data.user : null
      setUser(current ? { email: current.email, name: current.name } : null)
      if (current) setItems(await listCloudWorkspaces())
      else setItems([])
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect to cloud storage.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!neonClient) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = signUp
        ? await neonClient.auth.signUp.email({ name: name.trim() || email.split('@')[0], email: email.trim(), password })
        : await neonClient.auth.signIn.email({ email: email.trim(), password })
      if (result.error) throw result.error
      await refresh()
      const session = await getCloudSession()
      if (!signUp && !session) {
        throw new Error('Sign-in did not create a session. Check your email and password, then try again.')
      }
      window.dispatchEvent(new Event('c4hero:cloud-auth-changed'))
      if (signUp && !session) {
        setNotice('Account created. Check your email for a verification link, then sign in to access cloud storage.')
      }
      setPassword('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.')
    } finally {
      setBusy(false)
    }
  }

  async function createCloudWorkspace() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const session = await getCloudSession()
      if (!session) throw new Error('Your cloud session expired. Sign in again to create a workspace.')
      const workspace = createBlankWorkspace()
      workspace.name = 'Untitled workspace'
      const id = crypto.randomUUID()
      setActiveCloudWorkspace(id, workspace.name, session.user.id)
      await saveWorkspaceToCloud(workspace)
      const store = useWorkspaceStore.getState()
      store.loadWorkspace(workspace)
      store.setActiveWorkspaceFilename(null)
      await refresh()
      const slug = workspace.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace'
      navigate(`/collection/cloud/${slug}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create a cloud workspace.')
    } finally {
      setBusy(false)
    }
  }

  function beginRename(item: CloudWorkspaceSummary) {
    setEditingId(item.id)
    setEditingName(item.name)
    setError(null)
  }

  async function saveRename(id: string) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await renameCloudWorkspace(id, editingName)
      setEditingId(null)
      setEditingName('')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename workspace.')
    } finally {
      setBusy(false)
    }
  }

  async function duplicateWorkspace(item: CloudWorkspaceSummary) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const copy = await duplicateCloudWorkspace(item.id)
      await refresh()
      // Open the new copy immediately so the user can continue editing it.
      onOpen(copy)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not duplicate workspace.')
    } finally {
      setBusy(false)
    }
  }

  async function removeWorkspace(item: CloudWorkspaceSummary) {
    if (busy || !window.confirm(`Delete “${item.name}” from C4Hero Cloud? This cannot be undone.`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteCloudWorkspace(item.id)
      if (editingId === item.id) setEditingId(null)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete workspace.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleHistory(item: CloudWorkspaceSummary) {
    if (historyId === item.id) { setHistoryId(null); setVersions([]); return }
    setBusy(true)
    setError(null)
    try {
      setVersions(await listCloudWorkspaceVersions(item.id))
      setHistoryId(item.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load version history.')
    } finally {
      setBusy(false)
    }
  }

  async function restoreVersion(item: CloudWorkspaceSummary, version: CloudWorkspaceVersion) {
    if (busy || !window.confirm(`Restore “${item.name}” to the version from ${new Date(version.created_at).toLocaleString()}? The current version will be kept in history.`)) return
    setBusy(true)
    setError(null)
    try {
      await restoreCloudWorkspaceVersion(version.id, item.id)
      setHistoryId(null)
      setVersions([])
      await refresh()
      onOpen(item)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore this version.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!neonClient) return
    setBusy(true)
    try {
      await neonClient.auth.signOut()
      setUser(null)
      setItems([])
      window.dispatchEvent(new Event('c4hero:cloud-auth-changed'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign out.')
    } finally {
      setBusy(false)
    }
  }

  if (!neonClient) return null

  return (
    <section aria-label="C4Hero cloud storage" style={{ width: 'min(100%, 760px)', margin: '0 auto 22px', padding: '16px 18px', border: '1px solid var(--color-border)', borderRadius: 14, background: 'var(--color-bg-secondary, var(--color-bg-primary))' }}>
      {loading ? (
        <p style={{ margin: 0, color: 'var(--color-text-muted)', fontSize: 13 }}>Connecting to C4Hero Cloud…</p>
      ) : user ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 650, fontSize: 14 }}>C4Hero Cloud</div>
              <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>{user.email} · Private account storage</div>
            </div>
            <button type="button" onClick={signOut} disabled={busy} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>Sign out</button>
          </div>
          <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13 }}>Your cloud workspaces</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button type="button" onClick={() => void refresh()} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>Refresh</button>
              <button type="button" onClick={createCloudWorkspace} disabled={busy} style={{ border: 0, borderRadius: 8, padding: '7px 11px', background: 'var(--color-accent)', color: 'white', fontSize: 12, fontWeight: 650, cursor: 'pointer' }}>New cloud workspace</button>
            </div>
          </div>
          {items.length ? (
            <div style={{ display: 'grid', gap: 7, marginTop: 8 }}>
              {items.map(item => (
                <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '9px 11px', borderRadius: 9, border: '1px solid var(--color-border)', background: 'var(--color-bg-primary)' }}>
                  <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                    {editingId === item.id ? (
                      <input aria-label={`Rename ${item.name}`} autoFocus value={editingName} onChange={e => setEditingName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void saveRename(item.id); if (e.key === 'Escape') setEditingId(null) }} maxLength={120} style={fieldStyle} />
                    ) : (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 550, overflowWrap: 'anywhere' }}>{item.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>Updated {new Date(item.updated_at).toLocaleString()}</div>
                      </>
                    )}
                  </div>
                  {editingId === item.id ? (
                    <>
                      <button type="button" disabled={busy || !editingName.trim()} onClick={() => void saveRename(item.id)} className="text-xs underline" style={{ color: 'var(--color-accent)' }}>Save</button>
                      <button type="button" disabled={busy} onClick={() => { setEditingId(null); setEditingName('') }} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button type="button" disabled={busy} onClick={() => onOpen(item)} className="text-xs underline" style={{ color: 'var(--color-accent)' }}>Open</button>
                      <button type="button" disabled={busy} onClick={() => void toggleHistory(item)} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>{historyId === item.id ? 'Hide history' : 'History'}</button>
                      <button type="button" disabled={busy} onClick={() => void duplicateWorkspace(item)} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>Duplicate</button>
                      <button type="button" disabled={busy} onClick={() => beginRename(item)} className="text-xs underline" style={{ color: 'var(--color-text-muted)' }}>Rename</button>
                      <button type="button" disabled={busy} onClick={() => void removeWorkspace(item)} className="text-xs underline" style={{ color: 'var(--color-error)' }}>Delete</button>
                    </>
                  )}
                  {historyId === item.id && (
                    <div style={{ flex: '1 0 100%', borderTop: '1px solid var(--color-border)', paddingTop: 8, marginTop: 2 }}>
                      <div style={{ fontSize: 11, fontWeight: 650, marginBottom: 6 }}>Recent versions</div>
                      {versions.length ? versions.map(version => (
                        <div key={version.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '5px 0', fontSize: 11 }}>
                          <span>{new Date(version.created_at).toLocaleString()}</span>
                          <button type="button" disabled={busy} onClick={() => void restoreVersion(item, version)} className="underline" style={{ color: 'var(--color-accent)' }}>Restore</button>
                        </div>
                      )) : <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>No previous versions yet. Versions are created when diagram content changes.</div>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p style={{ margin: '8px 0 0', color: 'var(--color-text-muted)', fontSize: 12 }}>No cloud workspaces yet. Open or create a diagram and it will be saved here automatically.</p>
          )}
        </>
      ) : (
        <>
          <div style={{ fontWeight: 650, fontSize: 14 }}>Save your diagrams to C4Hero Cloud</div>
          <p style={{ margin: '4px 0 12px', color: 'var(--color-text-muted)', fontSize: 12 }}>Sign in to keep private diagrams in sync across your devices.</p>
          <form onSubmit={submit} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
            {signUp && <input aria-label="Name" autoComplete="name" placeholder="Your name" value={name} onChange={e => setName(e.target.value)} required style={fieldStyle} />}
            <input aria-label="Email" type="email" autoComplete="email" placeholder="Email address" value={email} onChange={e => setEmail(e.target.value)} required style={fieldStyle} />
            <input aria-label="Password" type="password" autoComplete={signUp ? 'new-password' : 'current-password'} placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} minLength={8} required style={fieldStyle} />
            <button type="submit" disabled={busy} style={{ border: 0, borderRadius: 8, padding: '9px 13px', background: 'var(--color-accent)', color: 'white', fontSize: 12, fontWeight: 650, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>{busy ? 'Please wait…' : signUp ? 'Create account' : 'Sign in'}</button>
          </form>
          <button type="button" onClick={() => { setSignUp(v => !v); setError(null); setNotice(null) }} className="text-xs underline" style={{ marginTop: 10, color: 'var(--color-text-muted)' }}>{signUp ? 'Already have an account? Sign in' : 'New to C4Hero Cloud? Create an account'}</button>
        </>
      )}
      {error && <p role="alert" style={{ margin: '10px 0 0', color: 'var(--color-error)', fontSize: 12 }}>{error}</p>}
      {notice && <p role="status" style={{ margin: '10px 0 0', color: 'var(--color-text-muted)', fontSize: 12 }}>{notice}</p>}
    </section>
  )
}

const fieldStyle: CSSProperties = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  padding: '9px 10px',
  background: 'var(--color-bg-primary)',
  color: 'var(--color-text-primary)',
  fontSize: 12,
}

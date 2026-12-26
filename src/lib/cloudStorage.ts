import { createClient } from '@neon/neon-js'
import type { Workspace } from '@/types/model'
import { serializeDSL } from '@/lib/dsl'
import { extractSidecar } from '@/lib/sidecar'

const authUrl = import.meta.env.VITE_NEON_AUTH_URL as string | undefined
const dataApiUrl = import.meta.env.VITE_NEON_DATA_API_URL as string | undefined
const databaseUrl = import.meta.env.VITE_NEON_DATABASE_URL as string | undefined

/**
 * Neon Auth + Data API client. All browser-visible URLs are public endpoints;
 * PostgreSQL row access is enforced by the authenticated JWT and RLS policies.
 *
 * Prefer explicit endpoint URLs in hosted builds. The database URL fallback
 * keeps local development compatible with Neon's URL-derivation shorthand.
 */
export const neonClient = authUrl && dataApiUrl
  ? createClient({
      auth: { url: authUrl },
      dataApi: { url: dataApiUrl },
    })
  : databaseUrl
    ? createClient(databaseUrl)
    : null

export interface CloudWorkspaceSummary {
  id: string
  name: string
  updated_at: string
}

export interface CloudWorkspaceRecord extends CloudWorkspaceSummary {
  dsl: string
  sidecar: Record<string, unknown> | null
}

export interface CloudWorkspaceVersion {
  id: number
  workspace_id: string
  name: string
  created_at: string
}

let activeCloudWorkspace: { id: string; name: string; ownerId: string } | null = null

function storageKey(name: string, ownerId: string): string {
  return `c4hero:cloud-workspace:${ownerId}:${name.trim().toLowerCase()}`
}

export function setActiveCloudWorkspace(id: string, name: string, ownerId: string): void {
  activeCloudWorkspace = { id, name, ownerId }
  try { localStorage.setItem(storageKey(name, ownerId), id) } catch { /* storage may be unavailable */ }
}

function removeCloudWorkspaceIdMappings(id: string): void {
  try {
    const prefix = 'c4hero:cloud-workspace:'
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(prefix) && localStorage.getItem(key) === id) {
        localStorage.removeItem(key)
      }
    }
  } catch { /* storage may be unavailable */ }
}

function getCloudWorkspaceId(name: string, ownerId: string): string {
  if (activeCloudWorkspace?.ownerId === ownerId && activeCloudWorkspace.name === name) return activeCloudWorkspace.id
  try {
    const saved = localStorage.getItem(storageKey(name, ownerId))
    if (saved) return saved
  } catch { /* storage may be unavailable */ }
  const id = crypto.randomUUID()
  setActiveCloudWorkspace(id, name, ownerId)
  return id
}

export async function getCloudSession() {
  if (!neonClient) return null
  const { data } = await neonClient.auth.getSession()
  return data?.session && data?.user ? { session: data.session, user: data.user } : null
}

export async function listCloudWorkspaces(): Promise<CloudWorkspaceSummary[]> {
  if (!neonClient) return []
  const { data, error } = await neonClient
    .from('c4hero_workspaces')
    .select('id,name,updated_at')
    .order('updated_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as CloudWorkspaceSummary[]
}

export async function getCloudWorkspace(id: string): Promise<CloudWorkspaceRecord> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const { data, error } = await neonClient
    .from('c4hero_workspaces')
    .select('id,name,dsl,sidecar,updated_at')
    .eq('id', id)
    .single()
  if (error) throw error
  return data as CloudWorkspaceRecord
}

export async function listCloudWorkspaceVersions(workspaceId: string): Promise<CloudWorkspaceVersion[]> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const { error, data } = await neonClient
    .from('c4hero_workspace_versions')
    .select('id,workspace_id,name,created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(20)
  if (error) throw error
  return (data ?? []) as CloudWorkspaceVersion[]
}

export async function restoreCloudWorkspaceVersion(versionId: number, workspaceId: string): Promise<CloudWorkspaceRecord> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const signedIn = await getCloudSession()
  if (!signedIn) throw new Error('Your cloud session expired. Sign in again.')
  const { data: version, error: readError } = await neonClient
    .from('c4hero_workspace_versions')
    .select('workspace_id,name,dsl,sidecar')
    .eq('id', versionId)
    .eq('workspace_id', workspaceId)
    .single()
  if (readError) throw readError
  const { error: updateError } = await neonClient
    .from('c4hero_workspaces')
    .update({ name: version.name, dsl: version.dsl, sidecar: version.sidecar })
    .eq('id', workspaceId)
  if (updateError) throw updateError
  return getCloudWorkspace(workspaceId)
}

export async function duplicateCloudWorkspace(id: string): Promise<CloudWorkspaceSummary> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const signedIn = await getCloudSession()
  if (!signedIn) throw new Error('Your cloud session expired. Sign in again.')
  const source = await getCloudWorkspace(id)
  const copyName = `${source.name.trim() || 'Untitled workspace'} (copy)`
  const copyId = crypto.randomUUID()
  const { data, error } = await neonClient
    .from('c4hero_workspaces')
    .insert({
      id: copyId,
      name: copyName,
      dsl: source.dsl,
      sidecar: source.sidecar ?? {},
    })
    .select('id,name,updated_at')
    .single()
  if (error) throw error
  return data as CloudWorkspaceSummary
}

export async function renameCloudWorkspace(id: string, name: string): Promise<void> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const signedIn = await getCloudSession()
  if (!signedIn) throw new Error('Your cloud session expired. Sign in again.')
  const cleanName = name.trim()
  if (!cleanName) throw new Error('Workspace name cannot be empty.')
  const { error } = await neonClient
    .from('c4hero_workspaces')
    .update({ name: cleanName })
    .eq('id', id)
  if (error) throw error
  removeCloudWorkspaceIdMappings(id)
  if (activeCloudWorkspace?.id === id) setActiveCloudWorkspace(id, cleanName, activeCloudWorkspace.ownerId)
}

export async function deleteCloudWorkspace(id: string): Promise<void> {
  if (!neonClient) throw new Error('Cloud storage is not configured.')
  const signedIn = await getCloudSession()
  if (!signedIn) throw new Error('Your cloud session expired. Sign in again.')
  const { error } = await neonClient
    .from('c4hero_workspaces')
    .delete()
    .eq('id', id)
  if (error) throw error
  removeCloudWorkspaceIdMappings(id)
  if (activeCloudWorkspace?.id === id) activeCloudWorkspace = null
}

// Serialize cloud writes so a slower earlier request can never overwrite a
// newer edit when multiple autosaves overlap.
let cloudSaveQueue: Promise<void> = Promise.resolve()

export function saveWorkspaceToCloud(workspace: Workspace): Promise<void> {
  const saveOperation = cloudSaveQueue.catch(() => undefined).then(async () => {
    if (!neonClient) return
    const signedIn = await getCloudSession()
    if (!signedIn) return

    const workspaceName = workspace.name?.trim() || 'Untitled workspace'
    const ownerId = signedIn.user.id
    const id = getCloudWorkspaceId(workspaceName, ownerId)
    // A cloud rename can happen while the canvas is still mounted. Keep the
    // renamed server-side label when this workspace's next debounced autosave
    // arrives with the older in-memory name.
    const name = activeCloudWorkspace?.id === id && activeCloudWorkspace.ownerId === ownerId ? activeCloudWorkspace.name : workspaceName
    const sidecar = extractSidecar(workspace) ?? { version: 1, views: {} }
    const { error } = await neonClient
      .from('c4hero_workspaces')
      .upsert({
        id,
        name,
        dsl: serializeDSL(workspace),
        sidecar,
      }, { onConflict: 'id' })
    if (error) throw error
  })
  cloudSaveQueue = saveOperation
  return saveOperation
}

export function notifyCloudAuthChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('c4hero:cloud-auth-changed'))
}

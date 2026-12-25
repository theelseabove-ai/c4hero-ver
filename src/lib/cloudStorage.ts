import { createClient } from '@neon/neon-js'
import type { Workspace } from '@/types/model'
import { serializeDSL } from '@/lib/dsl'
import { extractSidecar } from '@/lib/sidecar'

const databaseUrl = import.meta.env.VITE_NEON_DATABASE_URL as string | undefined

/** Neon Auth + Data API client. The URL is public; row access is enforced by PostgreSQL RLS. */
export const neonClient = databaseUrl ? createClient(databaseUrl) : null

export interface CloudWorkspaceSummary {
  id: string
  name: string
  updated_at: string
}

export interface CloudWorkspaceRecord extends CloudWorkspaceSummary {
  dsl: string
  sidecar: Record<string, unknown> | null
}

let activeCloudWorkspace: { id: string; name: string } | null = null

function storageKey(name: string): string {
  return `c4hero:cloud-workspace:${name.trim().toLowerCase()}`
}

export function setActiveCloudWorkspace(id: string, name: string): void {
  activeCloudWorkspace = { id, name }
  try { localStorage.setItem(storageKey(name), id) } catch { /* storage may be unavailable */ }
}

function getCloudWorkspaceId(name: string): string {
  if (activeCloudWorkspace?.name === name) return activeCloudWorkspace.id
  try {
    const saved = localStorage.getItem(storageKey(name))
    if (saved) return saved
  } catch { /* storage may be unavailable */ }
  const id = crypto.randomUUID()
  setActiveCloudWorkspace(id, name)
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

export async function saveWorkspaceToCloud(workspace: Workspace): Promise<void> {
  if (!neonClient) return
  const signedIn = await getCloudSession()
  if (!signedIn) return

  const name = workspace.name?.trim() || 'Untitled workspace'
  const id = getCloudWorkspaceId(name)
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
}

export function notifyCloudAuthChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('c4hero:cloud-auth-changed'))
}

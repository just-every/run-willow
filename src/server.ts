import { expireReplayCalls } from './modules/agent-door/index.ts'
import { runWebhookScheduler } from './willow/webhooks'
import { runPurgeScheduler } from './willow/retention/purge'
import { runLeaveScheduler } from './willow/leave-policy'
import { runReportScheduler } from './willow/reporting/schedule'
import { withDemo } from './modules/demo/index.mjs'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { authResponse, runtimeBindings, type Bindings } from './auth.server'
import { importDoorResponse } from './willow/movein/door'
import { willowResponse } from './willow/http'
import { runWorkScheduler } from './willow/work-scheduler'
import { agentDocs } from './willow/agent-door/docs'
import { willowAgentDoor } from './willow/agent-door'
import { businessSettings } from './willow/business-settings'
import { willowFrame } from './willow/frame'
import { WillowError } from './willow/core'
import { expirePasskeySessions } from './willow/passkeys/access'
import { passkeyRedirect } from './willow/passkeys/http'

import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { identity } from './identity'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'

const documentResponse = (response: Response): Response => {
  if (!response.headers.get('content-type')?.includes('text/html')) return response
  const headers = new Headers(response.headers)
  const cache = headers.get('cache-control')
  headers.set('cache-control', cache ? `${cache}, no-transform` : 'no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

export default withDemo({
  async scheduled(event, env) {
    await expirePasskeySessions(env, event.scheduledTime)
    await expireReplayCalls({options:{db:env.DB},now:()=>event.scheduledTime})
    await runLeaveScheduler(runtimeBindings(env), event.scheduledTime)
    await runReportScheduler(runtimeBindings(env), event.scheduledTime)
    await runWorkScheduler(runtimeBindings(env), event.scheduledTime)
    await runPurgeScheduler(runtimeBindings(env), event.scheduledTime)
    await runWebhookScheduler(runtimeBindings(env),event.scheduledTime)
  },
  async fetch(request, env, execution) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return documentResponse(asset)
    env = runtimeBindings(env)
    const docs=agentDocs(env,request)
    if(docs)return documentResponse(docs)
    const settings = await businessSettings(env).handle(request)
    if(settings)return settings
    const agent = await willowAgentDoor(env).handle(request).catch(error => {
      if (!(error instanceof WillowError) || error.code !== 'passkey_required') throw error
      const { pathname, search } = new URL(request.url)
      return pathname.startsWith('/agents/api/')
        ? Response.json({ error: error.code }, { status: error.status, headers: { 'cache-control': 'no-store' } })
        : passkeyRedirect(pathname + search)
    })
    if(agent)return documentResponse(agent)
    const lobby = await lobbyResponse(request, env, identity)
    if (lobby) return documentResponse(lobby)
    const state = await setupStateResponse(request, env)
    if (state) return state
    const imported = await importDoorResponse(request, env)
    if (imported) return imported
    const auth = await authResponse(request, env)
    if (auth) return documentResponse(await willowFrame(auth))
    const willow = await willowResponse(request, env)
    if (willow) return documentResponse(willow)
    return documentResponse(await dispatch(request, () => api.fetch(request, env, execution), () => start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>, { seed: seedDemo })

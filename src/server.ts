import { expireReplayCalls } from './modules/agent-door/index.ts'
import { runWebhookScheduler } from './willow/webhooks'
import { runPurgeScheduler } from './willow/retention/purge'
import { runLeaveScheduler } from './willow/leave-policy'
import { runReportScheduler } from './willow/reporting/schedule'
import { doorKey } from './willow/movein/authority'
import { OWNER_CLAIM_STATUS_PATH, OWNER_CLAIM_DOOR_HEADER, ownerClaimStatusResponse } from './modules/demo/owner-claim-status.mjs'
import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { authResponse, operatorAuth, runtimeBindings, type Bindings } from './auth.server'
import { importDoorResponse } from './willow/movein/door'
import { willowResponse } from './willow/http'
import { runWorkScheduler } from './willow/work-scheduler'
import { agentDocs } from './willow/agent-door/docs'
import { willowAgentDoor } from './willow/agent-door'
import { businessSettings } from './willow/business-settings'
import { willowFrame } from './willow/frame'
import { applyFirstRun, companyFirstRun } from './willow/first-run'

import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { identity } from './identity'
import { branding, brandStylesheet, brandTheme } from './branding'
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

const worker = {
  async scheduled(event, env) {
    await expireReplayCalls({options:{db:env.DB},now:()=>event.scheduledTime})
    await runLeaveScheduler(runtimeBindings(env), event.scheduledTime)
    await runReportScheduler(runtimeBindings(env), event.scheduledTime)
    await runWorkScheduler(runtimeBindings(env), event.scheduledTime)
    await runPurgeScheduler(runtimeBindings(env), event.scheduledTime)
    await runWebhookScheduler(runtimeBindings(env),event.scheduledTime)
  },
  async fetch(request, env, execution) {
    // Resolve Willow’s durable import key before claim or session initialization.
    // Mark this as the seed response so withDemo leaves the scoped decision intact.
    if (new URL(request.url).pathname === OWNER_CLAIM_STATUS_PATH) {
      try {
        const key = await doorKey(env)
        const response = await ownerClaimStatusResponse(request, env, { importDoor: () => ({ key }) })
        response.headers.set(OWNER_CLAIM_DOOR_HEADER, 'seed')
        return response
      } catch {
        return Response.json({ error: 'owner_verification_unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
      }
    }
    const styles = brandStylesheet(request)
    if (styles) return styles
    const asset = await staticAssetResponse(request, env)
    if (asset) return documentResponse(asset)
    env = runtimeBindings(env)
    const docs=agentDocs(env,request)
    if(docs)return documentResponse(docs)
    const settings = await businessSettings(env).handle(request)
    if(settings)return settings
    const agent = await willowAgentDoor(env).handle(request)
    if(agent)return documentResponse(agent)
    const lobby = await lobbyResponse(request, env, { ...identity, theme: brandTheme }, undefined, req => operatorAuth(env).getSession(req))
    if (lobby) {
      const branded = branding.name !== identity.product && lobby.body && lobby.headers.get('content-type')?.includes('text/html')
        ? new HTMLRewriter().on('[data-rer-name]', { element: element => { element.setInnerContent(branding.name) } }).transform(lobby)
        : lobby
      return documentResponse(branded)
    }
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
} satisfies ExportedHandler<Bindings>

export default withDemo(withFirstRun(worker, { content: companyFirstRun, apply: applyFirstRun }), { seed: seedDemo })

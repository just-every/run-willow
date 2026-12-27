import { leaveImpactPage } from './ui/leave-impact'
import { proposalInstructionsPage } from './ui/proposal-instructions'
import { texasNewHirePage, texasNewHiresPage } from './ui/texas-new-hires'
import { confirmation, consumeConfirmation } from './flash'
import { signatureTemplateSettings } from './ui/signature-templates'
import { signaturePayloadFile } from './sign/payloads'
import { signaturesPage,signaturePage,signaturePreviewPage,signatureConsentPage } from './ui/signatures'
import { signatureFile,signatureCsv,signatureReviewFile } from './sign/requests'
import { POLICY_ESCALATION_PATH } from './ai-policy-escalations'
import { aiWorkflowApprovalPage } from './ui/ai-workflows'
import { policyAssistantPage } from './ui/ai-policy'
import { policyAnswer } from './ai-policy'
import { oauthConsentPage } from './ui/oauth-consent'
import { oauthTokenResponse } from './api-credentials/oauth'
import { webhooksPage } from './ui/webhooks'
import { versionedRead, versionedWrite } from './api'
import { apiDescription } from './api-description'
import { builtinReportsPage,builtinReportPage } from './ui/builtin-reports'
import { builtinReportFile } from './reporting/builtin-files'
import { credentialActor, isCredentialActor } from './api-credentials'
import { credentialResponse } from './api-credentials/authenticate'
import { credentialRead } from './api-credentials/response'
import type { CredentialMetadata } from './api-credentials/store'
import { credentialsPage } from './ui/api-credentials'
import { redirectIssuedCredential } from './api-credentials/disclosure'
import { settingAreaPage } from './ui/settings-areas'
import { invitationResponse } from './invitation-http'
import { preboardingPage, preboardingReviewPage, applicantRecordsPage } from './ui/preboarding'
import { packetRecord } from './preboarding'
import { applicantRecord } from './eeo-applicants'
import { invitationRecordPage } from './ui/eeo-invitations'
import { hiringPage, hiringOpeningPage, hiringApplicationPage } from './ui/hiring'
import { timePage, timesheetPage } from './ui/time'
import { trainingPage } from './ui/training'
import { benefitsPage } from './ui/benefits'
import { reconcileRecipients } from './performance/store'
import { performancePage, reviewPage, goalsPage } from './ui/performance'
import { performanceFile } from './performance/views'
import { surveyPlanPage } from './ui/survey-plan'
import { surveyCsv } from './surveys/export'
import { surveysPage, surveyPage, surveyResultsPage } from './ui/surveys'
import { compensationPage, cyclePage, equityPage } from './ui/compensation'
import { companyPage } from './ui/company'
import { companyFile } from './company/files'
import { protectedListPage, protectedDetailPage } from './ui/protected-leave'
import { protectedCertification } from './protected-leave/records'
import { customReportsPage, customReportPage } from './ui/custom-reports'
import { customReportFile } from './reporting/files'
import { eeoSelf, diversityReport, eeoPerson, eeoPeople, mappingsView, runs, eeoRunReport, runPeople, runAggregate } from './eeo'
import { eeoSelfPage, diversityReportPage, eeoPersonPage, eeoPeoplePage } from './ui/eeo'
import { retentionPage, erasurePage, receiptPage, retainedPage, retentionReviewPage } from './ui/retention'
import { reviewList } from './retention/review'
import { erasureReceipt, retainedRecords } from './retention/view'
import { eeoAggregatePage, eeoMappingsPage, eeoRunPage, eeoRunPeoplePage, eeoRunsPage } from './ui/eeo-report'
import { selfChangesPage, selfChangePage } from './ui/self-service'
import { importForm } from './movein/forms'
// Willow's public doors: /app pages, /app/do/ACTION form posts, /api/willow
// JSON, and access-checked downloads. Every request resolves the signed-in
// member first; private data is never served to a signed-out request.
import { runtimeBindings, type Bindings } from '../auth.server'
import { AuthError, safeReturnTo } from '../modules/operator-auth/index.mjs'
import { notifyAction } from './notices'
import { actions } from './actions'
import { currentActor, type Actor } from './actor'
import { WillowError } from './core'
import { documentFile } from './documents'
import { employeeExport } from './employee-export'
import { employeeBundle } from './employee-bundle'
import { employer } from './employer'
import { Input } from './input'
import { retainedW4File, w4File } from './tax-forms/store'
import { w4DetailPage, w4FormsPage } from './ui/tax-forms'
import { batchFile } from './payroll'
import { summary, summaryCsv } from './reports'
import { tableReportCsv } from './record-tables/report'
import { h, page } from './ui/html'
import { describeError, formErrorCode } from './ui/errors'
import { casePage, homePage, tasksPage } from './ui/home'
import { DEFAULT_LOCALE } from './locales'
import { displayText } from './ui/spanish'
import { leavePage, requestPage } from './ui/leave'
import { importPage, previewPage } from './ui/movein'
import { importErrorPage } from './ui/movein-error'
import { directoryPage, personPage } from './ui/people'
import { accessPage, customFieldsPage, employerPage, settingsPage } from './ui/settings'
import { auditPage, batchPage, payrollPage, proposalPage, proposalsPage, reportsPage } from './ui/work'
import { PAGE_DOORS, INVITATION_DOORS, PUBLIC_API_DOORS, CAREERS_DOORS, match } from './doors'
import { careersPage, careersOpeningPage, careersReceiptPage } from './ui/careers'
import { applyForOpening } from './hiring'
import { AuthStore } from '../modules/operator-auth/accounts/store.mjs'
import { hashToken } from '../modules/operator-auth/crypto.mjs'
import { readInput } from '../modules/operator-auth/input.mjs'
import { rejectedResponse } from '../base/rejected-response'
import { route } from './views'
import { connectionsPage } from './ui/connections'
import { progressPage } from './ui/progress'
import { changeRequestPage, changeRequestsPage } from './ui/change-requests'
import { changeAttachment } from './change-requests/view'
import { datesPage } from './ui/date-alerts'
import { refusedForm } from './ui/refused-form'
import { one } from './core'

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })

function failure(error: unknown): { code: string; status: number; detail?: unknown } {
  if (error instanceof WillowError) return { code: error.code, status: error.status, detail: error.detail }
  if (error instanceof AuthError) return { code: error.code, status: error.status }
  const code = error instanceof Error ? error.message : ''
  if (/^(IMPORT_|PROVENANCE_|TARGET_|NATIVE_EDIT_CONFLICT|REVERSAL_|UNDO_|CREDENTIAL_IN_DURABLE_DATA|SOURCE_|DUPLICATE_)/.test(code)) return { code: code.split(/[:\s]/)[0].toLowerCase(), status: 409 }
  console.error('willow_internal_error', error)
  return { code: 'internal_error', status: 500 }
}

export async function willowResponse(request: Request, original: Bindings): Promise<Response | null> {
  const env = runtimeBindings(original)
  const url = new URL(request.url)
  const career = match(CAREERS_DOORS, url.pathname)
  if (career) return careersResponse(env, request, career)
  if(url.pathname==='/api/willow/oauth/token')return oauthTokenResponse(env,request)
  const api = url.pathname.startsWith('/api/willow/')
  if (!request.headers.has('authorization')) {
    const invitation = await invitationResponse(env,request,url)
    if (invitation) return invitation
  }
  if (!api && url.pathname !== '/app' && !url.pathname.startsWith('/app/') && !match(INVITATION_DOORS,url.pathname)) return null
  if(match(PUBLIC_API_DOORS,url.pathname)&&request.method==='GET'&&!request.headers.has('authorization'))return json(apiDescription)
  let actor: Actor | null = null
  try {
    // Any Authorization header belongs to this boundary, including invalid credentials.
    // It must never fall through to a cookie session or a form action.
    actor = await credentialActor(env, request)
    if (actor) {
      const result=url.pathname.startsWith('/api/willow/v1/')?(request.method==='POST'?await versionedWrite(env,actor,request,url):await versionedRead(env,actor,request,url)):await credentialRead(env,actor,request,url)
      return credentialResponse(request,result instanceof Response?result:json(result))
    }
    if (request.method === 'POST' && request.headers.get('origin') !== env.AUTH_ORIGIN) return api ? json({ error: 'invalid_origin' }, 403) : new Response('Forbidden', { status: 403 })
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
    actor = await currentActor(env, request)
    if (!actor) return api ? json({ error: 'authentication_required' }, 401) : Response.redirect(`${env.AUTH_ORIGIN}/signin?returnTo=${encodeURIComponent(url.pathname)}`, 303)
    if(url.pathname==='/app/oauth/authorize')return await oauthConsentPage(env,actor,request,url)
    if(url.pathname.startsWith('/api/willow/v1/'))throw new WillowError('credential_required',401)
    if (api) return await apiResponse(env, actor, request, url)
    const expired = consumeConfirmation(request, url)
    const response = await pageResponse(env, actor, request, url)
    if (!expired) return response
    const headers = new Headers(response.headers)
    headers.append('set-cookie', expired)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  } catch (error) {
    const { code, status, detail } = failure(error)
    if (api || request.headers.has('authorization') || actor&&isCredentialActor(actor)) {
      const response=json({ error: code, ...(url.pathname === '/api/willow/policy.answer' && status !== 401 ? { limitation: 'No policy answer is available. Ask HR before relying on an entitlement or taking action.', needsHr: true, escalation: POLICY_ESCALATION_PATH } : {}), ...(detail === undefined ? {} : { detail }) }, status)
      return request.headers.has('authorization')?credentialResponse(request,response):response
    }
    if (url.pathname.startsWith('/app/import')) return importErrorPage(actor,{code,status,detail})
    const leaveDoor = match(PAGE_DOORS, url.pathname)
    const locale = (leaveDoor?.name === 'leave' || leaveDoor?.name === 'request') ? actor?.locale ?? DEFAULT_LOCALE : DEFAULT_LOCALE
    const text = (label: string) => displayText(locale, label)
    const back = h`<p><a href="/app">${text('Back to Willow')}</a></p>`
    if (status === 404) return page(text('Not found'), actor, h`<h1>${text('Not found')}</h1><p>${text('There is nothing here you can open.')}</p>${back}`, { status, locale })
    return page(text('Something went wrong'), actor, h`<h1>${text('That did not work')}</h1><p>${describeError(code, null, locale)}</p>${back}`, { status, locale })
  }
}

async function careersResponse(env: Bindings, request: Request, door: { name: string; id: string }) {
  const opening = door.name === 'careersOpening'
  if (request.method === 'GET' || request.method === 'HEAD') {
    if (opening) return careersOpeningPage(env, door.id)
    return door.name === 'careersReceipt' ? careersReceiptPage(env) : careersPage(env)
  }
  if (!opening || request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: opening ? 'GET, HEAD, POST' : 'GET, HEAD' } })
  }
  if (new URL(request.url).origin !== env.AUTH_ORIGIN || request.headers.get('origin') !== env.AUTH_ORIGIN) {
    return rejectedResponse(request, new Response('Forbidden', { status: 403 }))
  }
  let fields: Record<string, unknown> | undefined
  try {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      throw new WillowError('unsupported_content_type', 415)
    }
    // Share Base's bounded reader and installation-local, keyed rate counters.
    const ip = request.headers.get('CF-Connecting-IP') || 'unavailable'
    const key = await hashToken(env.SESSION_SECRET, 'careers-rate', ip)
    const at = Date.now(), window = 60_000
    const [attempts] = await new AuthStore(env.DB).limits([key], at, window)
    if (attempts > 30) {
      const retryAfter = String(Math.ceil((window - at % window) / 1000))
      return rejectedResponse(request, new Response('Too many applications. Please try again in a minute.', {
        status: 429, headers: { 'retry-after': retryAfter, 'cache-control': 'no-store' },
      }))
    }
    fields = await readInput(request)
    await applyForOpening(env, door.id, Input.of(fields))
    return new Response(null, { status: 303, headers: { location: '/careers/application-received', 'cache-control': 'no-store' } })
  } catch (error) {
    const { code, status } = failure(error)
    return rejectedResponse(request, await careersOpeningPage(env, door.id, { code, status, fields }))
  }
}

async function apiResponse(env: Bindings, actor: Actor, request: Request, url: URL) {
  const path = url.pathname.slice('/api/willow/'.length)
  if (request.method === 'POST') {
    const action = Object.hasOwn(actions, path) ? actions[path] : undefined
    if (!action) throw new WillowError('not_found', 404)
    const result = await action(env, actor, await Input.from(request), request)
    if (path === 'policy.preview') return json(result)
    if (path === 'apiKey.issue' || path === 'apiKey.rotate' || path === 'oauth.authorize') return json(result)
    await reconcileRecipients(env,actor.today)
    const notices = await notifyAction(env, path, result)
    return json(notices ? { ...(result as any), notices } : result)
  }
  const { view, id } = route(path)
  return json(await view(env, actor, request, id, url))
}

async function pageResponse(env: Bindings, actor: Actor, request: Request, url: URL): Promise<Response> {
  const path = url.pathname
  if (request.method === 'POST') {
    if (path === '/app/import/preview') return await previewPage(env, actor, await Input.from(request), url, request)
    if (path === '/app/import/execute') {
      const input=await Input.from(request), result=await importForm(env,actor,request,input)
      await reconcileRecipients(env,actor.today)
      if(input.text('action')==='reconcile') return page('Import reconciliation',actor,h`<p class="back"><a href="/app/import">← Move in</a></p><h1>Import reconciliation</h1><section class="card"><p>${result.ok?'The imported records agree with the reviewed source.':'Some records differ from the reviewed source.'}</p><dl><dt>Source records</dt><dd>${result.counts.sourceRecords}</dd><dt>Present</dt><dd>${result.counts.present}</dd><dt>Explained omissions</dt><dd>${result.counts.explained}</dd><dt>Native records</dt><dd>${result.counts.nativeTargets}</dd></dl></section>`,{current:'/app/import',url})
      return redirect(env,'/app/import','notice','Import updated. Review its status below.')
    }
    const name = path.match(/^\/app\/do\/([\w.]+)$/)?.[1]
    const action = name && Object.hasOwn(actions, name) ? actions[name] : undefined
    if (!action) throw new WillowError('not_found', 404)
    const input = await Input.from(request)
    const returnTo = safeReturnTo(input.text('returnTo', { optional: true, max: 300 }) || '/app', '/app')
    const policyUrl = new URL('/app/policy-assistant',url)
    if (name === 'policy.answer') policyUrl.searchParams.set('person',input.text('person',{optional:true}) || 'me')
    try {
      const result = await action(env, actor, input, request) as { id?: string; notice?: string } | null
      if (name === 'policy.preview') return redirect(env, returnTo.replace('{id}', encodeURIComponent(result?.id ?? '')), 'notice', 'PTO impact reviewed.')
      if (name === 'signature.prepare') return signatureConsentPage(actor,result,url)
      if (name === 'signature.preview' || name === 'task.signature.preview') return signaturePreviewPage(actor,result,url)
      if (name === 'policy.answer') return policyAssistantPage(env,actor,policyUrl,result as unknown as Awaited<ReturnType<typeof policyAnswer>>)
      if (name === 'apiKey.issue' || name === 'apiKey.rotate') return redirectIssuedCredential(env,actor,result as CredentialMetadata&{token:string})
      await reconcileRecipients(env,actor.today)
      const notices = await notifyAction(env, name!, result)
      const failed = notices?.failure || notices?.deliveries?.some(item => ['failed','refused'].includes(item.status))
      return redirect(env, returnTo.replace('{id}', encodeURIComponent(result?.id ?? '')), 'notice', failed ? 'Saved. Email notice delivery failed; continue the work in Willow.' : result?.notice ?? 'Saved.')
    } catch (error) {
      const { code, status, detail } = failure(error)
      if (name === 'policy.answer' && error instanceof WillowError) return policyAssistantPage(env,actor,policyUrl,{status:'unavailable',claims:[],withheld:[],needsHr:true,escalation:POLICY_ESCALATION_PATH,message:'No supported policy answer is available. HR must resolve the source or provider limitation before you rely on an entitlement or take action.'})
      if (status >= 500) throw error
      if (name === 'policy.preview') return redirect(env, '/app/settings', 'error', code)
      if (name === 'leave.request' && returnTo === '/app/leave/{id}') {
        const response = await leavePage(env, actor, new URL('/app/leave', url), { input, code, status })
        return refusedForm(response, name, input)
      }
      if (name === 'leave.correct' && returnTo === '/app/leave/{id}' && [
        'invalid_leave_time', 'leave_time_order', 'leave_time_one_day', 'leave_outside_workday', 'leave_workday_mismatch',
        'overlaps_existing_leave', 'no_scheduled_hours', 'end_before_start', 'insufficient_balance',
      ].includes(code)) {
        const id = input.formValues().get('request')?.[0]
        if (id) {
          const response = await requestPage(env, actor, id, new URL(`/app/leave/${encodeURIComponent(id)}`, url), { code, status })
          return refusedForm(response, name, input)
        }
      }
      if (['joiner.start', 'mover.schedule', 'compensation.pay', 'payroll.layout'].includes(name!)) {
        const person = name === 'joiner.start' || name === 'compensation.pay'
          ? input.text('person', { optional: true })
          : name === 'mover.schedule' ? (await one(env, 'SELECT person_id FROM wl_periods WHERE id=?', input.text('period')))?.person_id : null
        const destination = name === 'payroll.layout' ? '/app/payroll' : person ? `/app/people/${encodeURIComponent(person)}` : '/app/people'
        const failedUrl = new URL(destination, url)
        const conflict = (detail as { name?: string } | undefined)?.name
        failedUrl.searchParams.set('error', formErrorCode(code, name!))
        if (conflict && (code === 'work_email_taken' || code === 'employee_number_taken')) failedUrl.searchParams.set('errorName', conflict)
        failedUrl.searchParams.set('failedForm', name!)
        const response = name === 'payroll.layout' ? await payrollPage(env, actor, failedUrl)
          : person ? await personPage(env, actor, person, failedUrl) : await directoryPage(env, actor, failedUrl)
        return refusedForm(response, name!, input)
      }
      return redirect(env, returnTo.replace('/{id}', ''), 'error', formErrorCode(code, name!))
    }
  }
  // The owner sets up the employer before anything else.
  if (!await employer(env)) {
    if (actor.owner) return path === '/app/employer' ? employerPage(env, actor, url) : Response.redirect(`${env.AUTH_ORIGIN}/app/employer`, 303)
    return page('Not ready', actor, h`<div class="first-run"><h1>Willow is not set up yet</h1><p>The owner needs to set up the employer first.</p></div>`)
  }
  const found = match(PAGE_DOORS, path)
  if (!found) throw new WillowError('not_found', 404)
  return await pages[found.name](env, actor, request, url, found.id)
}

type Page = (env: Bindings, actor: Actor, request: Request, url: URL, id: string) => Promise<Response>
const csv = (body: string, filename: string) => new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })

const pages: Record<string, Page> = {
  time: (env, actor, _request, url) => timePage(env, actor, url),
  timesheet: (env, actor, _request, url, id) => timesheetPage(env, actor, id, url),
  proposalInstructions: (_env, actor, _request, url) => proposalInstructionsPage(actor, url),
  webhooks:(env,actor,_request,url)=>webhooksPage(env,actor,url),
  apiCredentials:(env,actor,request,url)=>credentialsPage(env,actor,url,request),
  settingLocations:(env,actor,_request,url)=>settingAreaPage(env,actor,'locations',url),
  settingSchedules:(env,actor,_request,url)=>settingAreaPage(env,actor,'schedules',url),
  settingCategories:(env,actor,_request,url)=>settingAreaPage(env,actor,'document-categories',url),
  settingPayroll:(env,actor,_request,url)=>settingAreaPage(env,actor,'payroll-connections',url),
  settingSecurity:(env,actor,_request,url)=>settingAreaPage(env,actor,'sign-in',url),
  settingRetention:(env,actor,_request,url)=>settingAreaPage(env,actor,'retention',url),
  preboarding: (env,actor,_request,url)=>preboardingPage(env,actor,url),
  preboardingReview: (env, actor, _request, url, id) => preboardingReviewPage(env, actor, url, id),
  eeoPreboarding: async (env,actor,_request,url,id)=>{const data=await packetRecord(env,actor,id);return invitationRecordPage(actor,`Preboarding EEO record: ${data.packet.name}`,data,url)},
  eeoApplicants: (env,actor,_request,url)=>applicantRecordsPage(env,actor,url),
  eeoApplicant: async (env,actor,_request,url,id)=>{const data=await applicantRecord(env,actor,id);return invitationRecordPage(actor,`Applicant EEO record: ${data.application.name}`,data,url)},
  hiring: (env,actor,request,url)=>hiringPage(env,actor,request,url),
  hiringOpening: (env,actor,request,url,id)=>hiringOpeningPage(env,actor,request,url,id),
  hiringApplication: (env,actor,_request,url,id)=>hiringApplicationPage(env,actor,url,id),
  training: (env,actor,_request,url)=>trainingPage(env,actor,url),
  benefits: (env,actor,_request,url)=>benefitsPage(env,actor,url),
  performance: (env,actor,_request,url)=>performancePage(env,actor,url),
  performanceCycle: (env,actor,_request,url,id)=>reviewPage(env,actor,id,url),
  performanceFile: (env,actor,_request,_url,id)=>performanceFile(env,actor,id),
  goals: (env,actor,_request,url)=>goalsPage(env,actor,url),
  surveyPlan: (env,actor,_request,url,id)=>surveyPlanPage(env,actor,id,url),
  surveyCsv: (env,actor,_request,_url,id)=>surveyCsv(env,actor,id),
  surveys: (env,actor,_request,url)=>surveysPage(env,actor,url),
  survey: (env,actor,_request,url,id)=>surveyPage(env,actor,id,url),
  surveyResults: (env,actor,_request,url,id)=>surveyResultsPage(env,actor,id,url),
  compensation: (env,actor,_request,url)=>compensationPage(env,actor,url),
  compensationCycle: (env,actor,_request,url,id)=>cyclePage(env,actor,id,url),
  compensationEquity: (env,actor,_request,url)=>equityPage(env,actor,url),
  signatureTemplateSettings,
  signaturePayloadFile:(env,actor,_request,_url,id)=>signaturePayloadFile(env,actor,id),
  signatureReviewFile:(env,actor,_request,url,id)=>signatureReviewFile(env,actor,id,url),
  signatures:(env,actor,_request,url)=>signaturesPage(env,actor,url), signatureRequest:(env,actor,_request,url,id)=>signaturePage(env,actor,id,url), signatureFile:(env,actor,_request,_url,id)=>signatureFile(env,actor,id),signatureCsv,
  company: (env,actor,_request,url)=>companyPage(env,actor,url),
  companyFile: (env,actor,_request,_url,id)=>companyFile(env,actor,id,true),
  protectedList: (env,actor,_request,url) => protectedListPage(env,actor,url),
  protectedDetail: (env,actor,_request,url,id) => url.searchParams.has('certificate') ? protectedCertification(env,actor,id,url.searchParams.get('certificate')==='1'?undefined:url.searchParams.get('certificate')!) : protectedDetailPage(env,actor,id,url),
  builtinReports:(env,actor,_request,url)=>builtinReportsPage(env,actor,url),
  builtinReport:(env,actor,_request,url,id)=>builtinReportPage(env,actor,id,url),
  builtinReportCsv:(env,actor,_request,url,id)=>builtinReportFile(env,actor,id,'csv',url),
  builtinReportXlsx:(env,actor,_request,url,id)=>builtinReportFile(env,actor,id,'xlsx',url),
  customReports: (env,actor,_request,url) => customReportsPage(env,actor,url),
  customReport: (env,actor,_request,url,id) => customReportPage(env,actor,id,url),
  customReportCsv: (env,actor,_request,url,id) => customReportFile(env,actor,id,'csv',url.searchParams),
  customReportXlsx: (env,actor,_request,url,id) => customReportFile(env,actor,id,'xlsx',url.searchParams),
  eeoSelf: async (env,actor,_request,url) => {if(url.searchParams.has('person')) throw new WillowError('eeo_filters_not_allowed');return eeoSelfPage(actor,await eeoSelf(env,actor),url)},
  eeoPerson: async (env,actor,_request,url,id) => eeoPersonPage(actor,await eeoPerson(env,actor,id),url),
  eeoPeople: async (env,actor,_request,url) => eeoPeoplePage(actor,await eeoPeople(env,actor),url),
  eeoMappings: async (env,actor,_request,url) => eeoMappingsPage(actor,await mappingsView(env,actor),url),
  eeoRuns: async (env,actor,_request,url) => eeoRunsPage(actor,await runs(env,actor),url),
  eeoRun: async (env,actor,_request,url,id) => eeoRunPage(actor,await eeoRunReport(env,actor,id),url),
  eeoRunPeople: async (env,actor,_request,url,id) => eeoRunPeoplePage(actor,await runPeople(env,actor,id,url.searchParams),url),
  eeoRunAggregate: async (env,actor,_request,url,id) => eeoAggregatePage(actor,await runAggregate(env,actor,id),url),
  eeoReport: async (env,actor,_request,url) => diversityReportPage(actor,await diversityReport(env,actor,Object.fromEntries([...url.searchParams].filter(([k])=>!['notice','error'].includes(k)).length?url.searchParams:[['asOf',actor.today]]) as {asOf:string}),url),
  retention: (env,actor,_request,url) => retentionPage(env,actor,url),
  erasure: (env,actor,_request,url) => erasurePage(env,actor,url),
  erasureReceipt: async (env,actor,_request,url,id) => receiptPage(actor,await erasureReceipt(env,actor,id),url),
  retained: async (env,actor,_request,url) => retainedPage(actor,await retainedRecords(env,actor),url),
  retainedW4File: (env, actor, _request, _url, id) => retainedW4File(env, actor, id),
  retentionReview: async (env,actor,_request,url) => retentionReviewPage(actor,await reviewList(env,actor),url),
  selfChanges: (env,actor,_request,url) => selfChangesPage(env,actor,url),
  selfChange: (env,actor,_request,url,id) => selfChangePage(env,actor,id,url),
  customFields: (env, actor, _request, url) => customFieldsPage(env, actor, url),
  employeeBundle: (env, actor, request, url) => employeeBundle(env, actor, url, request),
  employeeCsv: (env, actor, _request, url) => employeeExport(env, actor, url, 'csv'),
  employeeXlsx: (env, actor, _request, url) => employeeExport(env, actor, url, 'xlsx'),
  dates: (env, actor, _request, url) => datesPage(env, actor, url),
  changes: (env, actor, _request, url) => changeRequestsPage(env, actor, url),
  change: (env, actor, _request, url, id) => url.searchParams.has('attachment') ? changeAttachment(env, actor, id, url.searchParams.get('attachment')!) : changeRequestPage(env, actor, id, url),
  workflowApprovals:(env,actor,_request,url)=>aiWorkflowApprovalPage(env,actor,url),
  policyAssistant: (env,actor,_request,url)=>policyAssistantPage(env,actor,url),
  connections: (env, actor, _request, url) => connectionsPage(env, actor, url),
  home: (env, actor, _request, url) => homePage(env, actor, url),
  progress: (env, actor, _request, url) => progressPage(env, actor, url),
  employer: (env, actor, _request, url) => employerPage(env, actor, url),
  tasks: (env, actor, _request, url) => tasksPage(env, actor, url),
  people: (env, actor, _request, url) => directoryPage(env, actor, url),
  person: (env, actor, _request, url, id) => personPage(env, actor, id, url),
  case: (env, actor, _request, url, id) => casePage(env, actor, id, url),
  leave: (env, actor, _request, url) => leavePage(env, actor, url),
  request: (env, actor, _request, url, id) => requestPage(env, actor, id, url),
  leaveImpact: (env, actor, _request, url, id) => leaveImpactPage(env, actor, url, id),
  settings: (env, actor, _request, url) => settingsPage(env, actor, url),
  texasNewHires: (env, actor, _request, url) => texasNewHiresPage(env, actor, url),
  texasNewHire: (env, actor, _request, url, id) => texasNewHirePage(env, actor, id, url),
  access: (env, actor, request, url) => accessPage(env, actor, request, url),
  w4Forms: (env, actor, _request, url) => w4FormsPage(env, actor, url),
  w4Detail: (env, actor, _request, url, id) => w4DetailPage(env, actor, id, url),
  w4File: (env, actor, _request, _url, id) => w4File(env, actor, id),
  payroll: (env, actor, _request, url) => payrollPage(env, actor, url),
  batchFile: (env, actor, _request, _url, id) => batchFile(env, actor, id),
  batch: (env, actor, _request, url, id) => batchPage(env, actor, id, url),
  reports: (env, actor, _request, url) => reportsPage(env, actor, url),
  recordReportFile: async (env, actor, _request, url, id) => csv(await tableReportCsv(env, actor, id, url.searchParams.get('asOf') ?? actor.today), `willow-${id}.csv`),
  reportsFile: async (env, actor, _request, url) => csv(summaryCsv(await summary(env, actor, url)), 'willow-summary.csv'),
  proposals: (env, actor, _request, url) => proposalsPage(env, actor, url),
  proposal: (env, actor, _request, url, id) => proposalPage(env, actor, id, url),
  import: (env, actor, _request, url) => importPage(env, actor, url),
  audit: (env, actor, _request, url) => auditPage(env, actor, url),
  document: (env, actor, _request, url, id) => documentFile(env, actor, id, url.searchParams.has('download')),
}

function redirect(env: Bindings, target: string, key: 'notice' | 'error', value: string) {
  const location = new URL(target, env.AUTH_ORIGIN)
  location.searchParams.delete('notice')
  location.searchParams.delete('error')
  location.searchParams.delete('confirmation')
  location.searchParams.set(key, value)
  const headers = new Headers({ 'cache-control': 'no-store' })
  if (key === 'notice') headers.set('set-cookie', confirmation(location))
  headers.set('location', location.pathname + location.search)
  return new Response(null, { status: 303, headers })
}

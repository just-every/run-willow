// Native forms use the same guarded actions as the hiring API.
import type { Bindings } from '../../auth.server'
import { can, employerZone, type Actor } from '../actor'
import { hiringOpenings, hiringOpening, hiringApplication, hiringResume } from '../hiring'
import { hiringEmailTemplates, HIRING_EMAIL_KINDS, type EmailKind, type EmailStatus } from '../hiring-email'
import { members } from '../members'
import { describeError } from './errors'
import { h, page, form, field, hidden, select, area, checks, table, when, tag, fileField } from './html'
import { postingPay } from './careers'
const root = '/app/hiring'
const EMAIL_STATUS: Record<EmailStatus, string> = {
 pending: 'No outcome recorded',
 accepted: 'Accepted by mail provider',
 development: 'Suppressed in local mode',
 refused: 'Delivery refused',
 failed: 'Mail failed',
 unconfirmed: 'Delivery unconfirmed',
}
const EMAIL_FAILURE: Record<string, string> = {
 mail_off: 'Outbound mail is turned off.',
 mail_unavailable: 'Outbound mail needs configuration.',
 access_changed: 'Application access changed before dispatch.',
}
const teamOptions = async (env: Bindings, actor: Actor, request: Request) =>
 (await members(env, actor, request)).filter(m => m.status === 'active' && m.signIn === 'active').map(m => ({ value: m.id, label: m.name }))

export async function hiringPage(env: Bindings, actor: Actor, request: Request, url: URL) {
 const openings = await hiringOpenings(env, actor)
 const options = can(actor, 'people.manage') ? await teamOptions(env, actor, request) : null
 const templates = options ? await hiringEmailTemplates(env, actor) : null
 return page('Hiring', actor, h`<h1>Hiring</h1><p><a href="/careers">Public careers page</a></p>
 ${openings.length ? table(['Opening', 'Posting', 'Stages'], openings.map(o => [h`<a href="${root}/openings/${o.id}">${o.name}</a>`, tag(o.posting_status), o.stages.join(' → ')])) : h`<p>No hiring reviews are available to you.</p>`}
 ${options ? h`<section class="card"><h2>Create an internal review</h2>${form('hiring.opening', root, [field('Opening name', 'name'),
 h`<fieldset><legend>Stages in order</legend>${Array.from({length:6}, (_, i) => field(`Stage ${i + 1}`, 'stages', {value:['New','Screen','Interview','Offer','Hired','Rejected'][i],required:i<2}))}</fieldset>`,
 checks('Hiring team', 'members', options)], 'Create review')}</section>` : ''}
 ${templates ? h`<section class="card"><h2>Candidate email templates</h2>
 <p>Use <code>{{candidate_name}}</code> and <code>{{opening_name}}</code> in the subject or message. The hiring team reviews the filled-in email before sending.</p>
 ${templates.map(template => h`<details><summary>${HIRING_EMAIL_KINDS[template.kind]} template</summary>
 ${form('hiring.email.template.save', root, [hidden('kind', template.kind), hidden('revision', template.revision),
 field('Subject', 'subject', {value: template.subject}), area('Message', 'body', template.body)], 'Save template')}</details>`)}</section>` : ''}`, {current:root, url})
}

export async function hiringOpeningPage(env: Bindings, actor: Actor, request: Request, url: URL, id: string) {
 const opening = await hiringOpening(env, actor, id)
 const options = can(actor, 'people.manage') ? await teamOptions(env, actor, request) : null
 const here = `${root}/openings/${id}`
 const postingFields = [hidden('opening', id), hidden('revision', opening.revision)]
 const status = opening.posting_status
 return page(opening.name, actor, h`<p class="back"><a href="${root}">← Hiring</a></p><h1>${opening.name}</h1>
 <p>${opening.stages.join(' → ')}</p>
 <section class="card"><h2>Careers posting</h2><p>${tag(status)}</p>
 ${opening.posting_description && h`<p>${opening.posting_description}</p>
 <p>${opening.posting_location} · ${postingPay(opening.posting_pay_min!, opening.posting_pay_max!, opening.posting_pay_period!)}</p>`}
 ${status === 'published' && h`<p><a href="/careers/${id}">View public posting</a></p>`}
 ${options && status === 'draft' && form('hiring.posting.approve', here, [...postingFields,
  field('Posting location', 'location'), area('Public job description', 'description'),
  field('Minimum pay (whole USD)', 'payMin', {type:'number'}), field('Maximum pay (whole USD)', 'payMax', {type:'number'}),
  select('Pay period', 'payPeriod', [{value:'year',label:'Per year'}, {value:'hour',label:'Per hour'}])], 'Approve posting')}
 ${options && status === 'approved' && form('hiring.posting.publish', here, postingFields, 'Publish opening')}
 ${options && status === 'published' && form('hiring.posting.close', here, postingFields, 'Close opening')}
 </section>
 ${table(['Candidate', 'Stage', 'Source'], opening.candidates.map(c => [h`<a href="${root}/applications/${c.id}">${c.name}</a>`, tag(c.stage), c.source]))}
 ${status !== 'closed' && h`<section class="card"><h2>Add a candidate</h2><p>A contact email is not verified identity. Applications stay separate, including repeat email addresses.</p>
 ${form('hiring.candidate', here, [hidden('opening', id),field('Candidate name','name'),field('Contact email','contactEmail',{type:'email'}),field('Source','source')], 'Add candidate')}</section>`}
 ${options ? h`<section class="card"><h2>Hiring team</h2><p>Only HR and this opening’s current team may read its candidates and interviewer evidence.</p>
 ${form('hiring.team', here, [hidden('opening', id),hidden('revision', opening.revision),checks('Team members','members',options, opening.team.map(m=>String(m.member_id)))], 'Save team')}</section>` : ''}`, {current:root,url})
}

export async function hiringApplicationPage(env: Bindings, actor: Actor, url: URL, id: string) {
 if (url.searchParams.has('resume')) return hiringResume(env, actor, id, url.searchParams.get('resume')!)
 const candidate = await hiringApplication(env, actor, id, url.searchParams.get('email'))
 const zone = await employerZone(env)
 const opening = await hiringOpening(env, actor, candidate.opening_id)
 const here = `${root}/applications/${id}`
 const closed = candidate.closure
 const preview = candidate.emailPreview
 const attempted = new Set(candidate.timeline.flatMap(event => event.kind === 'email' ? [event.email_kind] : []))
 const available = (Object.keys(HIRING_EMAIL_KINDS) as EmailKind[]).filter(kind => !attempted.has(kind))
 const own = candidate.scorecards.filter(s => s.author === actor.id).sort((a,b) => Number(b.version)-Number(a.version))[0]
 return page(candidate.name, actor, h`<p class="back"><a href="${root}/openings/${opening.id}">← ${opening.name}</a></p><h1>${candidate.name}</h1>
 <dl><dt>Contact email</dt><dd>${candidate.contact_email}</dd><dt>Source</dt><dd>${candidate.source}</dd><dt>Stage</dt><dd>${tag(candidate.stage)}</dd></dl>
 <section class="card"><h2>Resumes</h2><p>Only HR and this opening’s current team can open these files. Uploading a correction keeps earlier versions.</p>
 ${candidate.resumes.length ? table(['Version','File','Size','Uploaded'], candidate.resumes.map(r=>[r.version,h`<a href="${here}?resume=${r.id}">${r.filename}</a>`,`${r.size} bytes`,when(r.uploaded_at,zone)])) : h`<p>No resume has been uploaded.</p>`}
 ${form('hiring.resume',here,[hidden('application',id),hidden('version',candidate.resumes[0]?.version??0),fileField('Resume file','file',{required:true})], 'Upload resume', {multipart:true})}<p class="hint">Up to 10 MB. Files download as attachments.</p></section>
 ${closed ? h`<section class="card"><h2>Application closed</h2><p>${closed.outcome}</p></section>` : h`<section class="card"><h2>Move candidate</h2>${form('hiring.move',here,[hidden('application',id),hidden('revision',candidate.revision),select('Next stage','stage',opening.stages.filter(s=>s!==candidate.stage).map(value=>({value,label:value})))], 'Move candidate')}</section>`}
 ${can(actor,'people.manage') ? h`<section class="card"><h2>Private self-identification invitation</h2><p>A separate private link is sent to this application's contact email. No answers or completion status appear in the hiring review. Post-offer invitations require the Offer stage or a closed hired application.</p>
 ${!closed || closed.outcome==='hired' ? form('hiring.selfId.invite',here,[hidden('application',id),select('Invitation phase','phase',closed ? [{value:'post-offer',label:'Post-offer'}] : [{value:'pre-offer',label:'Pre-offer'},...(candidate.stage.trim().toLowerCase()==='offer' ? [{value:'post-offer',label:'Post-offer'}] : [])])],'Send private invitation') : ''}</section>
 ${!closed ? h`<section class="card"><h2>Close application</h2><p>This records the human decision and ends further stage changes.</p>${form('hiring.close',here,[hidden('application',id),hidden('revision',candidate.revision),hidden('openingRevision',opening.revision),select('Outcome','outcome',[{value:'hired',label:'Hired'},{value:'rejected',label:'Rejected'},{value:'withdrawn',label:'Withdrawn'}])],'Close application')}</section>` : ''}` : ''}
 <section class="card" id="candidate-email"><h2>Candidate email</h2>
 ${available.length ? h`<p>Each email type can be sent once per application. Stage and closure are managed separately.</p>
 <ul>${available.map(kind => h`<li><a href="${here}?email=${kind}#candidate-email">Preview ${HIRING_EMAIL_KINDS[kind].toLowerCase()} email</a></li>`)}</ul>`
 : h`<p>See the application timeline for both email attempts.</p>`}
 ${preview && !attempted.has(preview.kind) ? h`<h3>${HIRING_EMAIL_KINDS[preview.kind]} preview</h3>
 <dl><dt>To</dt><dd>${preview.to}</dd><dt>From</dt><dd>${preview.from || 'Mail sender needs configuration'}</dd><dt>Subject</dt><dd>${preview.subject}</dd></dl>
 <pre style="white-space:pre-wrap;overflow-wrap:anywhere">${preview.text}</pre>
 ${preview.blocked ? h`<p>${describeError(preview.blocked)}</p>`
 : form('hiring.email.send', here, [hidden('application', id), hidden('kind', preview.kind), hidden('digest', preview.digest)], `Send ${HIRING_EMAIL_KINDS[preview.kind].toLowerCase()} email`)}` : ''}</section>
 <section class="card"><h2>Your interviewer evidence</h2><p>Saving a correction keeps earlier versions. Evidence never advances, ranks or rejects a candidate.</p>${form('hiring.scorecard',here,[hidden('application',id),hidden('version',own?.version??0),area('Observed evidence','evidence',String(own?.evidence??''))], own?'Save correction':'Record evidence')}</section>
 <section class="card"><h2>Interviewer history</h2>${table(['Interviewer','Version','Evidence','Recorded'],candidate.scorecards.map(s=>[s.authorName,s.version,s.evidence,when(s.created_at,zone)]))}</section>
 <section class="card"><h2>Application timeline</h2>${table(['Event','Details','By','Recorded'],candidate.timeline.map(e => e.kind === 'email'
 ? [`${HIRING_EMAIL_KINDS[e.email_kind]} email`, h`${tag(EMAIL_STATUS[e.delivery_status])} ${EMAIL_FAILURE[e.delivery_failure ?? ''] ?? ''}`, '—', when(e.at,zone)]
 : [e.kind === 'created' ? 'New application' : 'Stage change', e.from_stage ? `${e.from_stage} → ${e.to_stage}` : e.to_stage, e.actorName, when(e.at,zone)]))}</section>`,{current:root,url})
}

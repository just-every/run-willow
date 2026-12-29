// Follow-up controls use Willow's established cards, forms and responsive tables.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { workList } from '../work'
import { formatDay } from '../dates'
import { area, field, form, h, hidden, select, table, tag, when } from './html'

type WorkItem = Awaited<ReturnType<typeof workList>>['items'][number]

function scheduleForm(item: WorkItem) {
 const people = item.candidates.map(({ id, name }) => ({ value: id, label: name }))
 const substitutes = people.length === 1 && people[0].value === item.owner ? [] : people
 return h`<details><summary>Schedule and cover</summary>${form('work.schedule', '/app/tasks', [
  hidden('source', item.source),
  hidden('revision', item.revision),
  people.length > 1 ? h`<p class="hint">Choose a different person for each role. To swap roles, change both selections before saving.</p>` : '',
  select('Accountable owner', 'owner', people, item.owner ?? ''),
  select('Substitute owner', 'substitute', substitutes, item.substitute ?? '', { required: false, blank: 'No substitute' }),
  field('Deadline', 'dueDate', { type: 'date', value: item.dueDate }),
  area('Next action', 'nextAction', item.nextAction),
 ], 'Save follow-up')}</details>`
}

function scheduleHistory(detail: string, candidates: WorkItem['candidates']) {
 const { before, after } = JSON.parse(detail)
 const name = (id: string | null) => id ? candidates.find(member => member.id === id)?.name ?? 'Member no longer listed' : 'None'
 const change = (from: string, to: string) => from === to ? `${to} (unchanged)` : `${from} → ${to}`
 return h`${before.owner !== after.owner ? h`<p>Accountable owner: ${name(before.owner)} → ${name(after.owner)}</p>` : ''}
${before.substitute !== after.substitute ? h`<p>Cover: ${name(before.substitute)} → ${name(after.substitute)}</p>` : ''}
<p>Deadline: ${change(before.dueDate, after.dueDate)}</p>
<p>Next action: ${change(before.nextAction, after.nextAction)}</p>`
}

export async function followupPanel(env: Bindings, actor: Actor) {
 const data=await workList(env,actor), manage=can(actor,'people.manage')
 return h`<section class="card"><h2>Work follow-up</h2><p>Accountable owners follow the next action. Assignment does not grant permission to approve or complete the underlying work.</p>
${data.policy?h`<p>Reminders: ${data.policy.offsets.join(', ')} day(s) from the deadline. Quiet hours: ${data.policy.quiet_start}:00–${data.policy.quiet_end}:00 in the employer’s time zone.</p>`:h`<p>Reminders are paused until HR approves a cadence and quiet hours.</p>`}
${manage?h`<details><summary>Approve reminder policy</summary>${form('work.policy','/app/tasks',[field('Cadence (days from deadline, comma separated)','offsets',{value:data.policy?.offsets.join(', ')??'0, 2, 5'}),field('Quiet hours start (0–23)','quietStart',{type:'number',value:data.policy?.quiet_start??20}),field('Quiet hours end (0–23; same hour means none)','quietEnd',{type:'number',value:data.policy?.quiet_end??8}),field('Default deadline (days after creation for undated approvals/receipts)','defaultDays',{type:'number',value:data.policy?.default_days??1})],'Approve cadence')}</details>`:''}
${actor.owner?form('work.run','/app/tasks',[],'Check due work now',{secondary:true}):''}
${data.items.length ? table(['Due', 'Work and next action', 'Accountable owner', 'Progress'], data.items.map(item => [
 h`${formatDay(item.dueDate, actor.today)}${item.overdue ? h` ${tag('overdue')}` : ''}`,
 h`<a href="${item.path}">${item.title}</a>${item.person ? h`<p>${item.person}</p>` : ''}<p>${item.nextAction}</p>
 ${manage && item.canSchedule ? scheduleForm(item) : ''}`,
 h`<strong>${item.ownerName}</strong>${item.substituteName ? h`<br>Cover: ${item.substituteName}` : ''}<br>${tag(item.coverage)}`,
 h`${item.progress}<details><summary>History and delivery (${item.history.length + item.deliveries.length})</summary>
 ${item.history.length ? h`<ul>${item.history.map(event => h`<li>${when(event.at, data.timezone)} · ${event.kind.replaceAll('.', ' ')}
 ${event.kind === 'schedule.changed' ? scheduleHistory(event.detail, item.candidates) : ''}</li>`)}</ul>` : ''}
 ${item.deliveries.length ? h`<ul>${item.deliveries.map(d => h`<li>Day ${d.step}: ${tag(d.status === 'claimed' ? 'uncertain' : d.status)}${d.failure ? h` · ${d.failure.replaceAll('_', ' ')}` : ''}</li>`)}</ul>` : h`<p>No delivery attempted.</p>`}</details>`
])) : h`<p>No open follow-up in your scope.</p>`}</section>`
}

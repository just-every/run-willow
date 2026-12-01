import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { formatDate } from '../dates'
import { timeHome, timesheet } from '../time/store'
import { field, form, h, hidden, page, select, table, tag, when } from './html'

const ROOT = '/app/time'
const sheetPath = (id: string) => `${ROOT}/sheets/${id}`
const dateRange = (sheet: { weekStart: string; weekEnd: string }) =>
  `${formatDate(sheet.weekStart)} – ${formatDate(sheet.weekEnd)}`

function duration(ms: number | null) {
  if (ms === null) return '—'
  const seconds = Math.floor(ms / 1000)
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ${seconds % 60}s`
}

export async function timePage(env: Bindings, actor: Actor, url: URL) {
  const { clock, mayStart, lockedWeek, own, team } = await timeHome(env, actor)
  const onBreak = clock?.shift.breaks.at(-1)?.end === null
  const punch = (kind: string, label: string) => form('time.punch', ROOT, [
    hidden('kind', kind),
    clock && [hidden('sheet', clock.sheet), hidden('revision', clock.revision)],
  ], label)
  const weekLink = (sheet: { id: string; weekStart: string; weekEnd: string }) =>
    h`<a href="${sheetPath(sheet.id)}">${dateRange(sheet)}</a>`

  return page('Time clock', actor, h`<h1>Time clock</h1>
<section class="card"><h2>Current shift</h2>
  ${clock ? h`<p>${onBreak ? 'On break' : 'Clocked in'} since ${when(onBreak ? clock.shift.breaks.at(-1)!.start : clock.shift.clockIn, clock.timezone)} (${clock.timezone}).</p>
    <div class="actions">${onBreak ? punch('end-break', 'End break') : [punch('start-break', 'Start break'), punch('clock-out', 'Clock out')]}</div>`
    : mayStart ? h`<p>Clocked out.</p>${punch('clock-in', 'Clock in')}`
    : lockedWeek ? h`<p><a href="${sheetPath(lockedWeek)}">This week’s timesheet</a> has been submitted. The clock opens again next week.</p>`
    : h`<p>The clock is available to hourly employees with active employment.</p>`}
</section>
<section class="card"><h2>Your timesheets</h2>
  ${own.length ? table(['Week', 'Status', 'Submitted work'], own.map(sheet => [weekLink(sheet), tag(sheet.status), duration(sheet.workedMs)]))
    : h`<p>Your first shift starts a weekly timesheet.</p>`}
</section>
${actor.reports.size || team.length ? h`<section class="card"><h2>Team timesheets</h2>
  ${team.length ? table(['Employee', 'Week', 'Status', 'Worked'], team.map(sheet => [sheet.name, weekLink(sheet), tag(sheet.status), duration(sheet.workedMs)]))
    : h`<p>No timesheets have been submitted by your direct reports.</p>`}
</section>` : ''}`, { current: ROOT, url })
}

export async function timesheetPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const sheet = await timesheet(env, actor, id)
  const path = sheetPath(id)
  const revision = [hidden('sheet', id), hidden('revision', sheet.revision)]
  const stamp = (at: number | null) => when(at, sheet.timezone)
  return page('Weekly timesheet', actor, h`
<p class="back"><a href="${ROOT}">← Time clock</a></p>
<h1>${sheet.name ? `${sheet.name}’s timesheet` : 'Your weekly timesheet'}</h1>
<p>${dateRange(sheet)} · ${sheet.timezone} · ${tag(sheet.status)}</p>
<section class="card"><h2>Shifts</h2>
  ${sheet.shifts.map((shift, index) => h`<section>
    <h3>Shift ${index + 1}</h3>
    ${table(['Clock in', 'Clock out', 'Breaks', 'Worked'], [[stamp(shift.clockIn), stamp(shift.clockOut),
      shift.breaks.length ? h`<ul>${shift.breaks.map(interval => h`<li>${stamp(interval.start)} – ${stamp(interval.end)}</li>`)}</ul>` : 'None',
      duration(shift.workedMs)]])}
    ${sheet.mayCorrect && shift.clockOut !== null ? h`<details><summary>Correct a punch</summary>
      ${form('time.correct', path, [revision, hidden('shift', index),
        select('Punch', 'punch', [
          { value: 'clock-in', label: 'Clock in' }, { value: 'clock-out', label: 'Clock out' },
          ...shift.breaks.flatMap((_, i) => [
            { value: `break-start-${i}`, label: `Break ${i + 1} start` },
            { value: `break-end-${i}`, label: `Break ${i + 1} end` },
          ]),
        ]),
        field('Adjustment in minutes', 'minutes', { type: 'number', hint: 'Use a negative number to move the punch earlier.' }),
      ], 'Save correction')}</details>` : ''}
  </section>`)}
</section>
<section class="card"><h2>${sheet.status === 'approved' ? 'Approved total' : 'Worked total'}</h2>
  <p><strong>${duration(sheet.workedMs)}</strong></p>
  ${sheet.submittedAt ? h`<p>Submitted ${stamp(sheet.submittedAt)}.</p>` : ''}
  ${sheet.approvedAt ? h`<p>Approved ${stamp(sheet.approvedAt)}.</p>` : ''}
  ${sheet.needsManager ? h`<p>Ask HR to assign a current manager with Willow access before you submit this timesheet.</p>` : ''}
  ${sheet.maySubmit ? h`<p>Submission locks the punches and total for review.</p>
    ${form('time.submit', path, [revision, sheet.needsFinalShiftConfirmation ? h`<p>Submitting now closes the clock for the rest of this week.</p>
      <label class="check"><input type="checkbox" name="finalShift" value="yes" required> I’ve worked my final shift this week.</label>` : ''], 'Submit to manager')}` : ''}
  ${sheet.mayApprove ? form('time.approve', path, revision, 'Approve timesheet') : ''}
</section>`, { current: ROOT, url })
}

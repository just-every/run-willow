import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { addDays, formatDate, weekday } from '../dates'
import { roster } from '../time/roster'
import { field, form, h, hidden, page, select, table, tag } from './html'

const PATH = '/app/time'
const weekLink = (week: string) => `${PATH}?week=${week}`
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const dayLabel = (date: string) => `${DAYS[weekday(date)]}, ${formatDate(date)}`

function times(shift: { start: string; end: string }) {
  const endDate = shift.end.slice(0, 10)
  return h`${shift.start.slice(11)}–${shift.end.slice(11)}${endDate !== shift.start.slice(0, 10) ? h` <small>(ends ${dayLabel(endDate)})</small>` : ''}`
}

export async function rosterPage(env: Bindings, actor: Actor, url: URL) {
  const { week, next, timezone, mine, team } = await roster(env, actor, url.searchParams.get('week') ?? undefined)
  const returnTo = weekLink(week)
  const days = DAYS.map((_, index) => {
    const value = addDays(week, index)
    return { value, label: dayLabel(value) }
  })
  const shiftFields = (date: string, start = '', end = '') => [
    select('Shift day', 'date', days, date),
    field('Start time', 'start', { type: 'time', value: start }),
    field('End time', 'end', { type: 'time', value: end, hint: 'An earlier end time means the shift ends the next day.' }),
  ]
  const names = new Map(team?.people.map(person => [person.id, person.name]))
  return page('Shift schedule', actor, h`
    <h1>Shift schedule</h1>
    <p>${formatDate(week)} – ${formatDate(addDays(next, -1))} · ${timezone}</p>
    <div class="actions">
      <a class="button secondary" href="${weekLink(addDays(week, -7))}">Previous week</a>
      <a class="button secondary" href="${weekLink(next)}">Next week</a>
      <a class="button secondary" href="${PATH}">This week</a>
    </div>
    <form class="filters" method="get" action="${PATH}">
      ${field('Date in the week', 'week', { type: 'date', value: week })}
      <button type="submit" class="secondary">Go to week</button>
    </form>
    ${team?.people.length ? h`<section class="card">
      <h2>Team roster</h2>
      ${team.shifts.length ? table(['Day', 'Employee', 'Time', 'Status', ''], team.shifts.map(shift => {
        const date = shift.start.slice(0, 10)
        const draft = shift.publishedAt === null
        const identity = [hidden('person', shift.person), hidden('shift', shift.id), hidden('revision', shift.revision)]
        return [dayLabel(date), names.get(shift.person), times(shift), tag(draft ? 'draft' : 'published'),
          draft ? h`<details><summary>Edit draft</summary>
            ${form('shift.save', returnTo, [...identity, ...shiftFields(date, shift.start.slice(11), shift.end.slice(11))], 'Save changes', { secondary: true })}
            ${form('shift.remove', returnTo, identity, 'Remove draft', { secondary: true })}
          </details>` : '']
      })) : h`<p class="muted">No team shifts for this week.</p>`}
      ${team.publication ? form('shift.publish', returnTo, [hidden('week', week), hidden('publication', team.publication)], 'Publish draft shifts') : ''}
    </section>
    <section class="card">
      <h2>Add a draft shift</h2>
      ${form('shift.save', returnTo, [
        select('Employee', 'person', team.people.map(person => ({ value: person.id, label: person.name })), '', { blank: 'Choose a direct report' }),
        ...shiftFields(actor.today >= week && actor.today < next ? actor.today : week),
      ], 'Save draft shift')}
    </section>` : ''}
    <section class="card">
      <h2>Your published shifts</h2>
      ${mine.length ? table(['Day', 'Time'], mine.map(shift => [dayLabel(shift.start.slice(0, 10)), times(shift)]))
        : h`<p class="muted">${actor.personId ? 'You have no published shifts this week.' : 'Your sign-in is not linked to an employee record.'}</p>`}
    </section>`, { current: PATH, url })
}

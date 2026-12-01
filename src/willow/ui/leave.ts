import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { WillowError } from '../core'
import { formatDate, hours } from '../dates'
import { Input } from '../input'
import { approvals, calendarRange, leaveCalendar, leaveDetail, leaveFor, quote } from '../leave'
import { describeError } from './errors'
import { DEFAULT_LOCALE, DISPLAY_LANGUAGES, type Locale } from '../locales'
import { leaveOverrides } from '../protected-leave/overrides'
import { accrualCalculations } from './accrual-calculations'
import { area, avatar, field, form, h, hidden, page, select, table, tag } from './html'
import { sentence } from './labels'
import { displayText } from './spanish'

function calculationTable(days: { date: string; minutes: number; holiday?: string }[], locale: Locale) {
  const { text, date } = leaveLabels(locale)
  return table([text('Day'), text('PTO hours'), text('Company holiday')], days.map(day => [date(day.date), hours(day.minutes), day.holiday ?? '—']))
}

function calendarTable(calendar: Awaited<ReturnType<typeof leaveCalendar>>, locale: Locale, manageAt?: string) {
  const { text, date, statusTag } = leaveLabels(locale)
  const entries = [
    ...calendar.holidays.map(holiday => ({ date: holiday.date, cells: [date(holiday.date), holiday.name, text('Company holiday'), ...(manageAt ? [form('leave.holiday.remove', manageAt, hidden('date', holiday.date), text('Remove'), { secondary: true })] : [])] })),
    ...calendar.absences.map(absence => ({ date: absence.startDate, cells: [absence.startDate === absence.endDate ? date(absence.startDate) : `${date(absence.startDate)} – ${date(absence.endDate)}`, absence.name, statusTag(absence.status), ...(manageAt ? [''] : [])] })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  return entries.length ? table([text('Dates'), text('Holiday or person'), text('Status'), ...(manageAt ? [text('Actions')] : [])], entries.map(entry => entry.cells))
    : h`<p class="muted">${text('No company holidays or visible absences in this date range.')}</p>`
}

function leaveLabels(locale: Locale) {
  const text = (label: string, values?: Record<string, string>) => {
    const translated = displayText(locale, label)
    return values ? translated.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token) : translated
  }
  return {
    text,
    date: (value: string | null | undefined) => formatDate(value, locale),
    amount: (minutes: number | undefined) => minutes === undefined ? text('Withheld') : hours(minutes),
    status: (value: string) => locale === DEFAULT_LOCALE ? value : text(sentence(value)),
    statusTag: (value: string) => tag(value, locale === DEFAULT_LOCALE ? undefined : text(sentence(value))),
  }
}

export async function leavePage(env: Bindings, actor: Actor, url: URL, refusal?: { input: Input; code: string; status: number }) {
  const { locale } = actor
  const { text, date, amount, status, statusTag } = leaveLabels(locale)
  const mine = actor.personId ? await leaveFor(env, actor, actor.personId) : null
  const usable = mine?.accounts.filter(account => account.openingStatus === 'approved') ?? []
  const params = url.searchParams
  const submitted = refusal?.input.formValues()
  const formAccount = submitted?.get('account')?.[0]
  const ownAccount = usable.find(account => account.id === formAccount)
  const quoteFields = {
    account: ownAccount?.id ?? params.get('account') ?? '',
    startDate: submitted?.get('startDate')?.[0] ?? params.get('startDate') ?? '',
    endDate: submitted?.get('endDate')?.[0] ?? params.get('endDate') ?? '',
  }
  let quoted: Awaited<ReturnType<typeof quote>> | undefined
  let quoteError: WillowError | undefined
  if (ownAccount || (quoteFields.account && (params.has('startDate') || params.has('endDate')))) {
    try {
      quoted = await quote(env, actor, Input.of(quoteFields))
    } catch (error) {
      if (!(error instanceof WillowError) || ![400, 409].includes(error.status)) throw error
      quoteError = error
    }
  }
  const calendar = await leaveCalendar(env, actor, ...calendarRange(quoteError ? new URLSearchParams() : params, actor.today))
  const manageHolidays = can(actor, 'leave.manage')
  const calendarPath = `/app/leave?${new URLSearchParams({ startDate: calendar.startDate, endDate: calendar.endDate })}#team-calendar`
  const waiting = await approvals(env, actor)
  const overrides = can(actor, 'leave.manage') ? await leaveOverrides(env, actor) : []
  const body = h`<h1>${text('Leave')}</h1><p><a href="/app/policy-assistant">${text('Ask about policy')}</a></p><p><a href="/app/protected-leave">${text('Protected leave cases and absence dates')}</a></p>
<section class="card">${form('member.locale', '/app/leave', select(text('Display language'), 'locale', [...DISPLAY_LANGUAGES], locale), text('Save language'), { secondary: true, layout: 'row-form' })}</section>
<div class="leave-layout">
<section class="card balances"><h2>${text('Your balances')}</h2>${mine?.accounts.length ? table([text('Policy'), text('Balance'), text('Opening')], mine.accounts.map(account => [
  `${account.policy?.name ?? text('Withheld')} (v${account.policy?.version ?? '—'})`,
  `${amount(account.balanceMinutes)} h`,
  account.openingStatus === 'approved' ? text('{hours} h at {date}', { hours: amount(account.openingMinutes), date: date(account.cutoverDate) }) : text('awaiting sign-off'),
])) : h`<p class="muted">${text('No leave accounts.')}</p>`}${mine?.accounts.length ? h`<p class="muted">${text('HR must sign off an opening balance before leave can be requested. Balances include only posted accrual; ask HR to post accrual from your person record through the required date.')}</p>` : ''}</section>
${usable.length ? h`<section class="card request-leave"><h2>${text('Request leave')}</h2><form method="get" action="/app/leave" class="row-form">${select(text('Leave type'), 'account', usable.map(account => ({ value: account.id, label: account.policy?.name ?? text('Leave account') })), quoteFields.account)}${field(text('First day'), 'startDate', { type: 'date', value: quoteFields.startDate })}${field(text('Last day'), 'endDate', { type: 'date', value: quoteFields.endDate })}<button type="submit" class="secondary">${text('Calculate')}</button></form>
${quoted ? h`<div class="quote"><h3>${text('{hours} PTO hours', { hours: amount(quoted.minutes) })}</h3>${calculationTable(quoted.days ?? [], locale)}<p>${text('Balance now {before} h; after this request {after} h.', { before: amount(quoted.balanceMinutes), after: amount(quoted.afterMinutes) })}${quoted.minutes === 0 ? h` ${describeError('no_scheduled_hours', null, locale)}` : quoted.allowed ? '' : h` <strong class="short">${text('The balance does not cover this request.')}</strong>`}</p>
${quoted.coverage.length ? h`<p>${text('Also away then:')}</p><ul>${quoted.coverage.map(item => h`<li>${item.name}: ${date(item.startDate)} – ${date(item.endDate)} (${status(item.status)})</li>`)}</ul>` : h`<p class="muted">${text('Nobody else in your team is away then.')}</p>`}
${quoted.allowed ? form('leave.request', '/app/leave/{id}', [
  hidden('account', quoteFields.account), hidden('startDate', quoteFields.startDate), hidden('endDate', quoteFields.endDate),
  area(text('Reason (optional, confidential: your manager does not see it)'), 'reason', '', false),
], text('Submit request')) : ''}</div>` : ''}</section>` : ''}
${mine?.requests.length ? h`<section class="card my-requests"><h2>${text('Your requests')}</h2>${table([text('Dates'), text('Policy'), text('Hours'), text('Status')], mine.requests.map(request => [h`<a href="/app/leave/${request.id}">${date(request.startDate)} – ${date(request.endDate)}</a>`, request.policy, request.hours, statusTag(request.status)]))}</section>` : ''}
${mine?.accounts.map(account => account.calculations ? accrualCalculations(account.calculations, actor.personId!) : '')}
<section class="card waiting"><h2>${text('Waiting for your decision')}</h2>${waiting.length ? h`<ul class="people-list">${waiting.map(request => h`<li>${avatar(request.name)}<a href="/app/leave/${request.id}">${request.name}: ${date(request.startDate)} – ${date(request.endDate)} (${request.hours} h, ${request.policy})</a></li>`)}</ul>` : h`<p class="muted">${text('Nothing waiting.')}</p>`}</section></div>
<section class="card" id="team-calendar"><h2>${text('Team leave calendar')}</h2>
<form method="get" action="/app/leave#team-calendar" class="row-form">${field(text('From'), 'startDate', { type: 'date', value: calendar.startDate })}${field(text('Through'), 'endDate', { type: 'date', value: calendar.endDate })}<button type="submit" class="secondary">${text('View dates')}</button></form>
${calendarTable(calendar, locale, manageHolidays ? calendarPath : undefined)}
${manageHolidays ? h`<h3>${text('Add or rename a company holiday')}</h3>${form('leave.holiday.save', calendarPath, [field(text('Holiday date'), 'date', { type: 'date' }), field(text('Holiday name'), 'name')], text('Save holiday'), { layout: 'row-form' })}` : ''}</section>
${overrides.length ? h`<section class="card" id="overrides" lang="en"><h2>Balance override approvals</h2>${table(['Person','Effective date','Hours','Reason','Outcome'],overrides.map(o=>[h`<a href="/app/people/${o.person.id}">${o.person.name}</a>`,formatDate(o.effectiveDate),hours(o.minutes),o.note,o.decision??(actor.owner?h`${form('leave.override.decide','/app/leave',[hidden('override',o.id),hidden('decision','approve')],'Approve override')}${form('leave.override.decide','/app/leave',[hidden('override',o.id),hidden('decision','decline')],'Decline',{secondary:true})}`:'Awaiting owner approval')]))}</section>` : ''}`
  return page(text('Leave'), actor, body, { current: '/app/leave', url, locale, formError: refusal?.code ?? quoteError?.code, status: refusal?.status ?? quoteError?.status })
}

export async function requestPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const { locale } = actor
  const { text, date, status, statusTag } = leaveLabels(locale)
  const request = await leaveDetail(env, actor, id)
  const { calendar, holidayDatesChanged } = request
  const body = h`<p class="back"><a href="/app/leave">← ${text('Leave')}</a></p><h1>${request.name}: ${request.policy ?? text('Leave request')}</h1>
${request.employmentConflict ? h`<section class="card"><h2>${text('Approved leave needs HR review')}</h2><p>${text('This request extends beyond the last day of employment, {date}. Cancel it or correct the dates below. Its deduction remains in the ledger until resolved.', { date: date(request.employmentConflict.lastEmploymentDay) })}</p></section>` : ''}
<section class="card"><dl class="facts"><dt>${text('Dates')}</dt><dd>${date(request.startDate)} – ${date(request.endDate)}</dd><dt>${text('Hours')}</dt><dd>${request.hours}</dd><dt>${text('Status')}</dt><dd>${statusTag(request.status)}</dd>${request.corrects ? h`<dt>${text('Corrects')}</dt><dd><a href="/app/leave/${request.corrects}">${text('earlier request')}</a></dd>` : ''}${'reason' in request ? h`<dt>${text('Reason (confidential)')}</dt><dd>${request.reason ?? '—'}</dd>` : ''}${request.decisionNote ? h`<dt>${text('Decision note')}</dt><dd>${request.decisionNote}</dd>` : ''}${request.cancelNote ? h`<dt>${text('Cancellation')}</dt><dd>${request.cancelNote}</dd>` : ''}${request.balanceMinutes === undefined ? '' : h`<dt>${text('Balance now')}</dt><dd>${hours(request.balanceMinutes)} h</dd>`}</dl>
<details><summary>${text('Calculation')}</summary>${calculationTable(request.calculation.days ?? [], locale)}</details>
<details><summary>${text('Ledger entries')}</summary>${table([text('Entry'), text('Hours'), text('Date')], request.ledger.map(entry => [text(sentence(String(entry.kind).replace(/_/g, ' '))), hours(entry.minutes), date(entry.effective_date)]))}</details></section>
${calendar ? h`<section class="card"><h2>${text('Team leave calendar')}</h2><p>${date(calendar.startDate)} – ${date(calendar.endDate)}</p>${calendarTable(calendar, locale)}</section>` : request.coverage.length ? h`<section class="card"><h2>${text('Also away')}</h2><ul>${request.coverage.map(item => h`<li>${item.name}: ${date(item.startDate)} – ${date(item.endDate)} (${status(item.status)})</li>`)}</ul></section>` : ''}
${holidayDatesChanged ? h`<section class="card"><p>${request.canWithdraw ? text('Company holiday dates have changed since this request was submitted. Withdraw the request and submit it again to use the current calculation.') : describeError('leave_holidays_changed', null, locale)}</p></section>` : ''}
${request.canDecide ? h`<section class="card"><h2>${text('Decide')}</h2>${holidayDatesChanged ? '' : form('leave.decide', `/app/leave/${id}`, [hidden('request', id), hidden('decision', 'approve'), field(text('Note'), 'note', { required: false })], text('Approve'))}${form('leave.decide', `/app/leave/${id}`, [hidden('request', id), hidden('decision', 'decline'), field(text('Note'), 'note', { required: false })], text('Decline'), { secondary: true })}</section>` : ''}
${request.canWithdraw ? h`<section class="card">${form('leave.withdraw', `/app/leave/${id}`, [hidden('request', id)], text('Withdraw request'), { secondary: true })}</section>` : ''}
${request.canCancel ? h`<section class="card"><h2>${text('Cancel approved leave')}</h2><p class="muted">${text('Canceling writes a reversing ledger entry; the history stays.')}</p>${form('leave.cancel', `/app/leave/${id}`, [hidden('request', id), field(text('Why'), 'note')], text('Cancel leave'), { secondary: true })}</section>` : ''}
${request.canCorrect ? h`<section class="card"><h2>${text('Correct the dates')}</h2>${form('leave.correct', '/app/leave/{id}', [hidden('request', id), field(text('First day'), 'startDate', { type: 'date', value: request.startDate }), field(text('Last day'), 'endDate', { type: 'date', value: request.endDate }), field(text('Why'), 'note')], text('Correct leave'), { secondary: true })}</section>` : ''}`
  return page(text('Leave request'), actor, body, { current: '/app/leave', url, locale })
}

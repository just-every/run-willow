import { formatDate } from '../dates'
import type { LeaveTime, WorkdayTime } from '../leave-time'
import { DEFAULT_LOCALE, type Locale } from '../locales'
import { field, h } from './html'
import { displayText } from './spanish'

export const timeRange = (time: LeaveTime) => `${time.startTime}–${time.endTime}`

export function leaveDates(item: { startDate: string; endDate: string } & Partial<LeaveTime>, locale: Locale = DEFAULT_LOCALE) {
  const date = formatDate(item.startDate, locale)
  if (item.startTime && item.endTime) return h`${date}<br>${item.startTime}–${item.endTime}`
  return item.startDate === item.endDate ? date : `${date} – ${formatDate(item.endDate, locale)}`
}

export function timeFields(values: Partial<WorkdayTime> = {}, locale: Locale = DEFAULT_LOCALE, timedCorrection = false) {
  const text = (label: string) => displayText(locale, label)
  const control = (label: string, name: keyof WorkdayTime) =>
    field(text(label), name, { type: 'time', value: values[name], required: timedCorrection })
  return h`<fieldset><legend>${text(timedCorrection ? 'Part of one day' : 'Part of one day (optional)')}</legend>
<p class="hint">${text('Choose the same first and last day. Enter all three times in company local time.')}${timedCorrection ? '' : h` ${text('Leave all three blank for full days.')}`}</p>
<div class="actions">${control('Workday starts', 'workdayStart')}${control('Away from', 'startTime')}${control('Back at', 'endTime')}</div></fieldset>`
}

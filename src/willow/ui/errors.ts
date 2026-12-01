import { DEFAULT_LOCALE, type Locale } from '../locales'

// Human-facing recovery guidance. API responses keep their original error codes.
const ERRORS: Record<string, string> = {
  hourly_clock_required: 'The clock is available to hourly employees with active employment.',
  shift_already_open: 'You are already clocked in. Reload the time clock to see your current shift.',
  no_open_shift: 'Clock in before you record a break or clock out.',
  break_not_open: 'Start a break before you end it.',
  break_already_open: 'End your current break before starting another one or clocking out.',
  timesheet_locked: 'This timesheet was submitted and its punches and total are locked.',
  timesheet_manager_required: 'Ask HR to assign a current manager with Willow access before you submit this timesheet.',
  timesheet_final_shift_required: 'Confirm that you have worked your final shift this week before submitting.',
  close_shift_first: 'End any open break and clock out before continuing.',
  invalid_punch_order: 'Keep punches in time order and enter a time that has already passed.',
  punch_week_changed: 'Adjust the clock-in time within this timesheet’s week.',
  w4_signature_required: 'Open the federal W-4 task and sign the form to complete it.',
  w4_workflow_requires_manual_review: 'Edit and review workflows with a federal W-4 in Settings.',
  w4_signing_closed: 'This onboarding step is closed to new signatures.',
  w4_one_step_per_joiner: 'Add at most one federal W-4 step to a joiner template.',
  w4_joiner_employee_required: 'Assign the federal W-4 step to the employee on a joiner template and leave the external system blank.',
  w4_form_changed: 'Reload this page to use the current federal W-4 form.',
  w4_declaration_required: 'Confirm the declaration before signing the form.',
  w4_printable_text: 'Use letters and punctuation supported by the federal W-4 PDF.',
  w4_signature_mismatch: 'Type your first name and middle initial, followed by your last name, exactly as entered above.',
  invalid_w4_ssn: 'Enter a nine-digit Social Security number.',
  invalid_w4_filing_status: 'Choose a filing status.',
  invalid_w4_amount: 'Enter an amount in dollars, with up to two decimal places.',
  w4_exempt_conflict: 'For an exemption, leave Steps 2–4 blank.',
  w4_version_changed: 'A different form version is current. Reload and review the latest signed form.',
  w4_already_received: 'Payroll has already recorded receipt for this version.',
  w4_effective_too_early: 'Set an effective date on or after both the employment start and the signature date.',
  dependencies_open: 'Complete the prerequisite onboarding tasks first.',
  stale: 'This record changed while you were working. Reload it, review the latest information and try again.',
  payroll_stale: 'The records or file mapping changed after this draft was prepared. Discard this draft, prepare a fresh batch and preview the new file before exporting.',
  payroll_preview_required: 'Preview this payroll file before exporting it. Review the columns and resolve any issues shown.',
  payroll_preview_changed: 'This payroll preview changed. Reload the batch and review the latest file preview before exporting.',
  payroll_source_exceptions: 'This batch has unresolved payroll exceptions. Review the exceptions, correct the source records, then discard this draft and create a fresh batch.',
  complete_column_mapping_required: 'Complete the payroll file mapping in Payroll settings. Include every required column once and give each column a unique heading before saving and previewing the file.',
  draft_exists: 'A payroll draft is already open. Finish it or discard it before creating another batch.',
  batch_not_draft: 'This payroll batch has already moved past the draft stage. Open its current status before taking another action.',
  manager_cycle: 'This manager would create a reporting loop, with someone reporting back to themselves. Choose a manager outside that reporting chain and check the effective date.',
  forbidden: 'Your current access does not allow this action. Ask the owner or an access administrator to review your access.',
  credential_inactive: 'This credential is no longer awaiting approval or available for rotation. Reload the credential list to check its status. If it expired or was revoked, issue a new credential.',
  independent_approval_required: 'This action requires an independent administrator’s approval. Ask another eligible administrator to review the pending request.',
  access_changed: 'Access changed while this action was being reviewed. Reload the page and ask an access administrator to check the current permissions before trying again.',
  access_ended: 'This person’s Willow access has ended. Review their access status and restore access through the authorized access process before changing their permissions.',
  insufficient_balance: 'The leave balance does not cover this request. Review the dates and hours, or ask your leave administrator to check the balance.',
  policy_review_required: 'Open Leave policies in Settings and preview this draft before approving it.',
  policy_review_stale: 'The reviewed policy or its source records changed. Open Leave policies in Settings and run a fresh preview.',
  invalid_policy_review_dates: 'Choose a start within the next year and an end within 366 calendar days of the start.',
  nothing_to_accrue: 'Leave has already accrued through the selected date. Check the account’s accrued-through date and choose a later date if more accrual is due.',
  request_not_approved: 'This leave request is not currently approved. Reload it to review its current status before choosing another action.',
  tasks_open: 'Finish every open task and provide its required evidence before completing this case.',
  already_handed_off: 'This change has already been handed to payroll. Record a new change to correct it.',
  period_overlap: 'This employment period overlaps another period for this person. Review the existing start and end dates before adding it.',
  required_information_missing: 'Required information is still missing. Complete the fields listed for this case before continuing.',
  invalid_requiredFields: 'Choose required fields from the available options.',
  invalid_workState: 'Enter the two-letter work state code.',
  preboarding_details_need_approval: 'Open the packet in Preboarding and approve the contact details before starting employment.',
  preboarding_details_already_approved: 'Start employment using the approved contact details from the packet. Any later changes go through the employee record.',
  preboarding_requires_new_person: 'Start a new employee record with this packet.',
  preboarding_unavailable: 'This invitation has expired, was withdrawn or has already been used.',
  packet_type_not_found: 'Choose an available role and work state from Preboarding.',
  evidence_required: 'Add evidence of what was done before completing this task.',
  opening_not_signed_off: 'A leave manager must review and sign off the opening balance before it can be used.',
  invalid_posting_transition: 'Reload the opening and review its current posting status before continuing.',
  opening_closed: 'This opening is closed to new applications.',
  invalid_payMin: 'Enter a positive minimum pay amount in whole US dollars.',
  invalid_payMax: 'Enter a maximum pay amount in whole US dollars that is at least the minimum.',
  overlaps_existing_leave: 'These dates overlap leave already requested or approved. Review the existing request and change or cancel it before submitting another.',
  no_working_schedule: 'Some requested days have no working schedule. Ask HR to record the correct schedule before requesting leave.',
  invalid_holiday_date: 'Choose a valid company holiday date.',
  no_scheduled_hours: 'There are no working hours to book on these dates. Check the work schedule and company holidays, then choose dates with working hours.',
  leave_holidays_changed: 'Company holiday dates have changed since this request was submitted. Ask the requester to withdraw it and submit a new request with the current calculation.',
  proposal_stale: 'The records changed after this proposal was prepared. Prepare a new proposal from the current information.',
  reviewed_fingerprint_changed: 'This import changed after review. Preview it again and review the new plan before applying it.',
  history_csv_required: 'Export the BambooHR job and compensation histories as separate CSV files and upload them again.',
  history_headers: 'Check the history CSV headings. Include an employee ID or number and an effective date. Job history needs a job title, and compensation history needs a pay rate and type. Include each heading once.',
  undo_blocked: 'Later changes depend on this import. Review the blockers in Move in and resolve those changes before undoing the import.',
  import_door_conflict: 'This import conflicts with current records. Open Move in, review the latest plan and any undo blockers, and resolve the listed changes before continuing.',
  invalid_audit_person: 'The person filter is invalid. Return to Audit, clear the person filter and select the person again.',
  invalid_audit_action: 'The action filter is invalid. Open Audit and choose an action from the list, or clear the filter.',
  invalid_audit_cursor: 'This audit page link is invalid. Open Audit again and use its Older or Newer links to move between pages.',
  invalid_locale: 'Choose English (US) or Spanish (US).',
  missing_locale: 'Choose a display language.',
  too_long_locale: 'Choose a supported display language.',
  invalid_startDate: 'Enter a valid start date.',
  invalid_endDate: 'Enter a valid end date.',
  missing_startDate: 'Enter the start date.',
  missing_endDate: 'Enter the end date.',
  too_long_startDate: 'Enter a valid start date.',
  too_long_endDate: 'Enter a valid end date.',
  end_before_start: 'The end date must be on or after the start date.',
  range_too_long: 'Choose a shorter date range.',
  outside_employment: 'The selected dates must be within your employment period.',
  policy_not_eligible: 'You are not eligible for this policy on one or more selected dates. Check the dates or ask HR to review the policy.',
  too_long_reason: 'Shorten the reason to 2,000 characters or fewer.',
  invalid_dates: 'The date range is invalid. Enter valid start and end dates, with the end on or after the start, then apply the filters again.',
  employer_not_configured: 'Ask the owner to finish company setup before continuing.',
  record_is_immutable: 'This record is kept as history. Use the correction or cancellation action to record a change.',
  not_your_task: 'This task is assigned to someone else. Ask the assignee to complete it or an authorized administrator to reassign it.',
  not_your_decision: 'This decision belongs to another reviewer. Ask the assigned reviewer to open it.',
  authentication_required: 'Sign in again, then reopen the page and review its current status before continuing.',
  owner_required: 'The owner must perform this action. Ask them to open this page and review it.',
  initial_terms_fixed: 'Use Schedule a pay change on the Compensation card to correct starting pay before handoff. For a job change, choose an effective date after the employment start date.',
  effective_before_start: 'The effective date must be after the employment start date.',
  proposal_pay_approval_required: 'This plan sets pay. A member with People management and Read compensation must approve it.',
  work_email_taken: 'That work email already belongs to another person.',
  employee_number_taken: 'That employee number already belongs to another person.',
  invalid_column_heading: 'Each column heading must contain 1–60 printable characters and cannot start with =, +, - or @. Symbols such as # are allowed.',
  payroll_calculation_changed: 'Payroll calculation rules changed after this draft was prepared. Discard it and prepare a fresh batch.',
  internal_error: 'Willow could not finish this request. Reload the page and check its current status before trying again. If the problem continues, contact your administrator.',
}

const SPANISH_ERRORS: Record<string, string> = {
  invalid_locale: 'Elige inglés (EE. UU.) o español (EE. UU.).',
  missing_locale: 'Elige un idioma de visualización.',
  too_long_locale: 'Elige un idioma disponible.',
  unexpected_input: 'La solicitud contiene un campo inesperado. Vuelve a cargar la página e inténtalo de nuevo.',
  invalid_startDate: 'Ingresa un primer día de permiso válido.',
  invalid_endDate: 'Ingresa un último día de permiso válido.',
  missing_startDate: 'Ingresa el primer día de permiso.',
  missing_endDate: 'Ingresa el último día de permiso.',
  too_long_startDate: 'Ingresa un primer día de permiso válido.',
  too_long_endDate: 'Ingresa un último día de permiso válido.',
  end_before_start: 'El último día debe ser igual o posterior al primer día.',
  range_too_long: 'Elige un intervalo de fechas más corto.',
  outside_employment: 'Las fechas seleccionadas deben estar dentro de tu período de empleo.',
  account_not_found: 'Selecciona una cuenta de permisos disponible.',
  missing_account: 'Selecciona una cuenta de permisos.',
  too_long_account: 'Selecciona una cuenta de permisos disponible.',
  opening_not_signed_off: 'Recursos Humanos debe aprobar el saldo inicial antes de que puedas usarlo.',
  policy_not_eligible: 'No reúnes los requisitos de esta política en alguna de las fechas seleccionadas. Revisa las fechas o pide a Recursos Humanos que revise la política.',
  no_working_schedule: 'Algunos días seleccionados no tienen un horario de trabajo registrado. Pide a Recursos Humanos que registre el horario antes de solicitar el permiso.',
  no_scheduled_hours: 'No tienes horas de trabajo programadas en estas fechas. Revisa el horario y los días festivos de la empresa, y elige fechas en las que tengas horas programadas.',
  leave_holidays_changed: 'Los días festivos de la empresa cambiaron después de enviar esta solicitud. Pide a la persona que la retire y envíe otra con el cálculo actualizado.',
  insufficient_balance: 'El saldo no cubre esta solicitud. Revisa las fechas y las horas, o pide a Recursos Humanos que revise tu saldo.',
  overlaps_existing_leave: 'Estas fechas coinciden con otro permiso solicitado o aprobado. Revisa la solicitud anterior antes de enviar otra.',
  too_long_reason: 'Reduce el motivo a un máximo de 2,000 caracteres.',
  stale: 'El registro cambió. Vuelve a cargar la página y revisa la información antes de intentarlo de nuevo.',
  access_changed: 'Tu acceso cambió. Vuelve a cargar la página o consulta al administrador.',
  leave_access_changed: 'Cambió el acceso a esta solicitud. Vuelve a cargar la página y comprueba su estado.',
  forbidden: 'Tu acceso actual no permite realizar esta acción. Pide al administrador que revise tus permisos.',
  not_your_decision: 'Tu acceso actual no te permite resolver esta solicitud.',
  missing_note: 'Ingresa el motivo del cambio.',
  too_long_note: 'Acorta la nota e inténtalo de nuevo.',
  request_not_approved: 'La solicitud no está aprobada. Vuelve a cargar la página para consultar su estado.',
}

/** Give payroll forms the recovery guidance their source and mapping fences require. */
export function formErrorCode(code: string, action: string): string {
  return code === 'stale' && ['payroll.preview', 'payroll.export'].includes(action) ? 'payroll_stale' : code
}

/** `conflict` names the person already holding a refused work email or employee number. */
export function describeError(code: string, conflict?: string | null, locale: Locale = DEFAULT_LOCALE): string {
  if (locale === 'es-US') return Object.hasOwn(SPANISH_ERRORS, code) ? SPANISH_ERRORS[code] : 'Willow no pudo completar esta acción. Revisa la información e inténtalo de nuevo. Si el problema continúa, consulta al administrador.'

  if (conflict && code === 'work_email_taken') return `That work email already belongs to ${conflict}.`
  if (conflict && code === 'employee_number_taken') return `That employee number already belongs to ${conflict}.`
  return Object.hasOwn(ERRORS, code) ? ERRORS[code] : 'Willow could not complete this action. Review the information on this page and try again. If the problem continues, ask your administrator for help.'
}

/** Import journals carry controlled reason text, including a dependency count. */
export function describeImportBlocker(reason: string): string {
  const dependencies = reason.match(/^(\d+) later record\(s\) depend on it$/)
  if (dependencies) {
    const count = Number(dependencies[1])
    return `${count} later record${count === 1 ? ' depends' : 's depend'} on this imported record. Review and reverse the dependent changes before undoing this import.`
  }
  if (/^Import custody was withdrawn by erasure receipt /.test(reason)) return 'An approved erasure removed this import’s retained source. Review erasure history before continuing.'
  if (reason === 'removed since import') return 'This imported record was removed later. Review its history before undoing this import.'
  if (reason === 'edited since import') return 'This imported record was changed later. Review and reverse that change before undoing this import.'
  return reason
}

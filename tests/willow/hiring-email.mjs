import assert from 'node:assert/strict'

// The built Worker uses its normal transport. The harness captures provider requests locally.
export async function hiringEmailJourney(h, staff, edge) {
  const hr = staff.hr.cookie
  const reviewer = staff.managera.cookie
  const teammate = staff.payroll.cookie
  const outsider = staff.managerb.cookie
  const job = await h.api('hiring.opening', hr, {
    name: 'Support engineer', stages: ['New', 'Interview', 'Rejected'],
    members: [staff.managera.member, staff.payroll.member],
  })
  const contactEmail = 'candidate-mail@example.test'
  const applicant = await h.api('hiring.candidate', reviewer, {
    opening: job.id, name: 'Avery & Co', contactEmail, source: 'Referral',
  })
  const path = `hiring/applications/${applicant.id}`
  const page = `/app/${path}`
  const preview = async (kind, cookie = reviewer) => (await h.api(`${path}?email=${kind}`, cookie)).emailPreview
  const payload = ({ kind, digest }) => ({ application: applicant.id, kind, digest })
  const messages = () => edge.messages.filter(message => message.personalizations.some(part => part.to.some(to => to.email === contactEmail)))

  const templatePath = 'hiring/email-templates'
  const before = await preview('acknowledgment')
  const templates = await h.api(templatePath, hr)
  await h.api(templatePath, reviewer, undefined, 403)
  const edit = {
    kind: before.kind, revision: before.revision,
    subject: 'Application received for {{opening_name}}',
    body: 'Hi {{candidate_name}},\n\nWe received your application. Thank you!',
  }
  assert.equal(templates.find(template => template.kind === edit.kind).revision, edit.revision)
  await h.api('hiring.email.template.save', reviewer, edit, 403)
  await h.api('hiring.email.template.save', hr, { ...edit, body: '{{private_notes}}' }, 400)
  const saved = await h.submit('hiring.email.template.save', hr, edit, '/app/hiring')
  assert.equal(saved.searchParams.has('error'), false)
  await h.api('hiring.email.template.save', hr, edit, 409)
  await h.api('hiring.email.send', reviewer, payload(before), 409)
  await h.api(`${path}?email=acknowledgment`, outsider, undefined, 404)
  assert.equal(messages().length, 0, 'Previewing or refusing a stale preview never submits mail')

  const acknowledgment = await preview('acknowledgment')
  const previewPage = await h.raw(`${page}?email=acknowledgment`, { cookie: reviewer })
  assert.equal(previewPage.status, 200)
  const html = await previewPage.text()
  assert.ok(html.includes('Hi Avery &amp; Co,') && html.includes(acknowledgment.subject) && html.includes(contactEmail))
  assert.ok(html.includes('/app/do/hiring.email.send') && html.includes(acknowledgment.digest))
  const send = payload(acknowledgment)
  const [formResult, jsonResult] = await Promise.all([
    h.submit('hiring.email.send', reviewer, send, page),
    h.api('hiring.email.send', reviewer, send),
  ])
  assert.equal(formResult.searchParams.has('error'), false)
  const replay = await h.api('hiring.email.send', teammate, send)
  assert.equal(replay.id, jsonResult.id)
  assert.equal(replay.status, 'accepted')
  assert.equal(messages().length, 1, 'Concurrent submissions and a later replay submit one acknowledgment')
  const [message] = messages()
  assert.deepEqual(message.personalizations[0].to.map(to => to.email), [acknowledgment.to])
  assert.equal(message.subject, acknowledgment.subject)
  assert.equal(message.content.find(part => part.type === 'text/plain').value, acknowledgment.text)
  assert.match(message.content.find(part => part.type === 'text/html').value, /Avery &amp; Co/)

  const rejection = await preview('rejection')
  await h.setBindings({ MAIL_PROVIDER: 'none' })
  try {
    assert.equal((await preview('rejection')).blocked, 'candidate_email_off')
    const disabled = await h.raw(`${page}?email=rejection`, { cookie: reviewer })
    const disabledHtml = await disabled.text()
    assert.match(disabledHtml, /Outbound mail is turned off/)
    assert.ok(!disabledHtml.includes('/app/do/hiring.email.send'))
    await h.api('hiring.email.send', reviewer, payload(rejection), 409)
    assert.equal((await h.api(path, reviewer)).timeline.filter(event => event.kind === 'email').length, 1)
    assert.equal(messages().length, 1, 'Turning off outbound mail does not use up the rejection attempt')
  } finally {
    await h.setBindings({ MAIL_PROVIDER: 'sendgrid' })
  }
  await h.api('hiring.team', hr, { opening: job.id, revision: job.revision, members: [staff.payroll.member] })
  await h.api('hiring.email.send', reviewer, payload(rejection), 404)
  const refused = await h.submit('hiring.email.send', reviewer, payload(rejection), page)
  assert.equal(refused.searchParams.get('error'), 'not_found')
  assert.equal((await h.raw(`${page}?email=rejection`, { cookie: reviewer })).status, 404)
  assert.equal(messages().length, 1, 'Removal blocks an unused preview in the same session')

  const sent = await h.api('hiring.email.send', teammate, payload(await preview('rejection', teammate)))
  assert.equal(sent.status, 'accepted')
  assert.equal(messages().length, 2)
  const result = await h.api(path, teammate)
  const events = result.timeline.filter(event => event.kind === 'email')
  assert.deepEqual(events.map(event => [event.email_kind, event.delivery_status]), [
    ['acknowledgment', 'accepted'], ['rejection', 'accepted'],
  ])
  assert.ok(!JSON.stringify(events).includes(contactEmail))
  assert.equal(result.stage, 'New')
  assert.equal(result.closure, null, 'Correspondence leaves the human hiring decision separate')
  assert.match(await (await h.raw(page, { cookie: teammate })).text(), /Accepted by mail provider/)

  const next = await h.api('hiring.candidate', teammate, {
    opening: job.id, name: 'Casey', contactEmail: 'failed-candidate@example.test', source: 'Referral',
  })
  const nextPath = `hiring/applications/${next.id}`
  const failure = (await h.api(`${nextPath}?email=acknowledgment`, teammate)).emailPreview
  edge.mail = 'failed'
  try {
    const request = { ...payload(failure), application: next.id }
    const attempt = await h.api('hiring.email.send', teammate, request)
    assert.equal(attempt.status, 'unconfirmed')
    assert.equal((await h.api('hiring.email.send', teammate, request)).id, attempt.id)
    assert.equal(edge.messages.filter(request => request.personalizations[0].to[0].email === failure.to).length, 1)
    const delivery = (await h.api(nextPath, teammate)).timeline.find(event => event.kind === 'email')
    assert.equal(delivery.delivery_status, 'unconfirmed')
    assert.equal(delivery.delivery_failure, 'mail_unconfirmed')
  } finally {
    edge.mail = 'accepted'
  }
}

// LOCALE-001: the same employee uses the native leave form in both languages.
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { harness } from './harness.mjs'
import { day, fixture } from './regression-fixture.mjs'

const h = await harness()
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  const { api, staff } = await fixture(h, owner)
  const employee = staff.employee
  await api('employer.configure', { name: 'Willow leave example', timezone: 'UTC', country: 'US', currency: 'USD' })
  const asEmployee = (path, body, status) => h.api(path, employee.cookie, body, status)
  const initial = await asEmployee('me')
  assert.equal(initial.locale, 'en-US')
  assert.equal((await asEmployee('member.locale', { locale: 'es' }, 400)).error, 'invalid_locale')
  assert.equal((await asEmployee('member.locale', { locale: 'es-US', member: (await api('me')).id }, 400)).error, 'unexpected_input')
  assert.equal((await h.api('member.locale', null, { locale: 'es-US' }, 401)).error, 'authentication_required')

  const startDate = day(4), endDate = startDate
  const quotePath = `quote?${new URLSearchParams({ account: employee.account, startDate, endDate })}`
  const englishQuote = await asEmployee(quotePath)
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    await context.addCookies(employee.cookie.split('; ').map(cookie => {
      const separator = cookie.indexOf('=')
      return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: h.origin }
    }))
    const page = await context.newPage()
    const visitLeave = () => page.goto(h.origin + '/app/leave')
    const fitsPhone = async () => {
      await page.evaluate(() => document.fonts.ready)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the leave page fits a 390 px viewport')
    }
    const calculate = page.locator('form[action="/app/leave"][method="get"]')
    const preference = page.locator('form[action="/app/do/member.locale"]')
    const submitRequest = async label => {
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.waitForURL(/\/app\/leave\/[\w-]+/)
      return asEmployee(new URL(page.url()).pathname.slice('/app/'.length))
    }

    await visitLeave()
    await expect(page.getByRole('heading', { name: 'Your balances' })).toBeVisible()
    await preference.getByLabel('Display language').selectOption('es-US')
    await preference.getByRole('button', { name: 'Save language' }).click()
    await expect(page.getByRole('heading', { name: 'Tus saldos' })).toBeVisible()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es-US')
    await expect(preference.getByLabel('Idioma de visualización')).toHaveValue('es-US')
    await expect(page.getByRole('heading', { name: 'Solicitar permiso' })).toBeVisible()
    await expect(page.locator('.balances')).toContainText('200.00 h')
    await fitsPhone()

    const anotherSession = await h.signIn('employee@example.com', { ip: '127.0.0.2' })
    assert.equal((await h.api('me', anotherSession)).locale, 'es-US')
    assert.equal((await api('me')).locale, 'en-US', 'another member keeps their own language')
    assert.deepEqual(await asEmployee(quotePath), englishQuote, 'the JSON calculation is independent of display language')

    const invalidDate = new URLSearchParams({ account: employee.account, startDate: '2026-02-30', endDate })
    assert.equal((await page.goto(h.origin + '/app/leave?' + invalidDate)).status(), 400)
    await expect(page.getByRole('alert')).toContainText('Ingresa un primer día de permiso válido.')
    await visitLeave()

    await calculate.getByLabel('Primer día').fill(startDate)
    await calculate.getByLabel('Último día').fill(day(3))
    await calculate.getByRole('button', { name: 'Calcular' }).click()
    await expect(page.getByRole('alert')).toContainText('El último día debe ser igual o posterior al primer día.')
    await expect(calculate.getByLabel('Primer día')).toHaveValue(startDate)
    await expect(calculate.getByLabel('Último día')).toHaveValue(day(3))
    assert.equal((await asEmployee(quotePath)).balanceMinutes, englishQuote.balanceMinutes)
    await fitsPhone()

    await calculate.getByLabel('Último día').fill(endDate)
    await calculate.getByRole('button', { name: 'Calcular' }).click()
    await expect(page.locator('.quote')).toContainText('Saldo después de esta solicitud: 192.00 h.')
    const reason = page.getByRole('textbox', { name: /^Motivo/ })
    const tooLong = 'Motivo confidencial. '.repeat(100)
    await reason.fill(tooLong)
    await page.getByRole('button', { name: 'Enviar solicitud', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Reduce el motivo a un máximo de 2,000 caracteres.')
    await expect(calculate.getByLabel('Primer día')).toHaveValue(startDate)
    await expect(calculate.getByLabel('Último día')).toHaveValue(endDate)
    await expect(reason).toHaveValue(tooLong)
    assert.equal((await asEmployee(quotePath)).balanceMinutes, englishQuote.balanceMinutes)
    await reason.fill('Motivo confidencial.')
    const spanish = await submitRequest('Enviar solicitud')
    await expect(page.locator('html')).toHaveAttribute('lang', 'es-US')
    await expect(page.locator('main')).toContainText('Pendiente')
    assert.equal(spanish.balanceMinutes, englishQuote.afterMinutes)
    assert.equal(spanish.reason, 'Motivo confidencial.')

    await page.getByRole('button', { name: 'Retirar solicitud' }).click()
    await expect(page.locator('main')).toContainText('Retirada')
    assert.equal((await asEmployee(quotePath)).balanceMinutes, englishQuote.balanceMinutes)

    await visitLeave()
    await preference.getByLabel('Idioma de visualización').selectOption('en-US')
    await preference.getByRole('button', { name: 'Guardar idioma' }).click()
    await expect(page.getByRole('heading', { name: 'Your balances' })).toBeVisible()
    await calculate.getByLabel('First day').fill(startDate)
    await calculate.getByLabel('Last day').fill(endDate)
    await calculate.getByRole('button', { name: 'Calculate' }).click()
    await expect(page.locator('.quote')).toContainText('after this request 192.00 h.')
    const english = await submitRequest('Submit request')
    assert.equal(english.minutes, spanish.minutes)
    assert.equal(english.balanceMinutes, spanish.balanceMinutes)
    for (const request of [spanish, english]) {
      assert.equal(request.minutes, englishQuote.minutes)
      assert.equal(request.ledger.find(entry => entry.kind === 'reservation').minutes, -englishQuote.minutes)
    }
  } finally {
    await browser.close()
  }
  console.log('PASS LOCALE-001 US Spanish leave preference, date validation and equal reservations at phone width')
} finally {
  await h.close()
}

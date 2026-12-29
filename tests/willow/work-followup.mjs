import { approvePolicy } from './approve-policy.mjs'
// FLOW-002: real Worker, storage, scheduler, pages and forms; mail alone is a network-edge fake.
import assert from 'node:assert/strict'
import { publishTemplate } from './publish-template.mjs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join as pathJoin } from 'node:path'
import { pathToFileURL } from 'node:url'
import { harness, file } from './harness.mjs'
import { genericColumns } from './phase2-fixtures.mjs'
import { fixture, today, day } from './regression-fixture.mjs'

const directory=await mkdtemp(pathJoin(tmpdir(),'willow-followup-'))
let h,browser,mail='accepted',model='failed'
const messages=[]
const provider=async request=>{
 if(new URL(request.url).hostname==='api.sendgrid.com') {
  const body=await request.json()
  if(body.subject==='Willow: assigned work needs attention') {messages.push(body);return new Response(null,{status:mail==='accepted'?202:503})}
  return new Response(null,{status:202})
 }
 if(new URL(request.url).hostname==='models.example.test') {
  if(model==='failed')return new Response(null,{status:503})
  const requestBody=await request.json(),context=JSON.parse(requestBody.messages[1].content)
  return Response.json({choices:[{message:{content:JSON.stringify({source:{id:context.id,version:context.version},items:context.tasks.map(t=>({position:t.position,text:'Review the required task and its evidence.'}))})}}]})
 }
 throw new Error('Unexpected network edge')
}
const at=(date,hour)=>Date.parse(`${date}T${String(hour).padStart(2,'0')}:00:00Z`)
const tick=async(date,hour=9)=>{
 const response=await h.raw(`/cdn-cgi/local/scheduled?time=${at(date,hour)}&cron=${encodeURIComponent('*/15 * * * *')}&format=json`)
 assert.equal(response.status,200,await response.text())
}
const browserProof=async(cookie,path,name,use)=>{
 if(process.env.WILLOW_WORK_BROWSER!=='1')return
 const {chromium}=await import(process.env.WILLOW_PLAYWRIGHT_PATH?pathToFileURL(process.env.WILLOW_PLAYWRIGHT_PATH).href:'@playwright/test')
 browser??=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
 const context=await browser.newContext({ignoreHTTPSErrors:true})
 await context.addCookies(cookie.split('; ').map(c=>({name:c.slice(0,c.indexOf('=')),value:c.slice(c.indexOf('=')+1),url:h.origin})))
 const output=process.env.WILLOW_EVIDENCE_DIR
 assert.ok(output,'Browser evidence lives outside the checkout')
 await mkdir(output,{recursive:true})
 try {
  const page=await context.newPage()
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:1000});await page.goto(h.origin+path)
   if(use)await use(page,width)
   await page.evaluate(()=>document.fonts.ready)
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Page fits viewport')
   await page.screenshot({path:`${output}/${name}-${width}.png`,fullPage:true})
  }
 } finally {await context.close()}
}
try {
 h=await harness({scheduled:true,persistTo:directory,provider})
 assert.equal((await h.raw('/auth/bootstrap',{body:{token:h.vars.SETUP_TOKEN,displayName:'Kai'}})).status,303)
 const owner=await h.signIn(h.vars.OWNER_EMAIL)
 await h.raw('/setup',{cookie:owner,form:new URLSearchParams({confirm:'yes'})})
 const f=await fixture(h,owner,{names:{hr:'Rowan'}}),s=f.staff
 const api=(path,body,status)=>h.api(path,owner,body,status)
 const list=(cookie=owner)=>h.api('work',cookie)
 const item=async key=>(await list()).items.find(w=>w.source===key)
 const schedule=async(key,extra={},status)=>{
  const w=await item(key)
  return api('work.schedule',{source:key,revision:w.revision,owner:s.hr.member,substitute:(await api('me')).id,dueDate:today,nextAction:'Review the checklist and record evidence',...extra},status)
 }
 const template=await publishTemplate(h, owner,{kind:'joiner',name:'New hire follow-up',requiredFields:['address'],taskTitle:['Prepare equipment return evidence'],taskAssignee:['hr'],taskDueDays:['0'],taskEvidence:['yes']})
 const person=await f.join('Avery Brooks',{template:template.id,workEmail:'avery@example.com',startDate:today})
 const task=(await api(`cases/${person.case}`)).tasks[0],key=`task:${task.id}`
 assert.ok((await list()).items.some(w=>w.source===`information:${person.case}`),'Required information has owned work')
 await schedule(key)
 const initial=await item(key)
 assert.deepEqual([initial.ownerName,initial.substituteName],['Rowan','Kai'])
 const tasks=await (await h.raw('/app/tasks',{cookie:owner})).text()
 const checklistForm=tasks.split('</form>').find(form=>form.includes(`name="source" value="${key}"`))
 const coverOptions=checklistForm?.match(/<select[^>]*name="substitute"[^>]*>(.*?)<\/select>/s)?.[1]
 assert.ok(coverOptions?.includes(`value="${initial.owner}"`),'The saved owner is available as cover in the checklist form')
 await schedule(key,{owner:initial.substitute,substitute:initial.substitute},403)
 assert.deepEqual(await item(key),initial,'The same person cannot take both roles')
 await tick(today)
 assert.equal((await item(key)).deliveries.length,0,'No unapproved reminders')
 await h.api('work.policy',s.employee.cookie,{offsets:'0, 2',quietStart:20,quietEnd:8,defaultDays:1},403)
 await api('work.policy',{offsets:'0, 2',quietStart:20,quietEnd:8,defaultDays:1})
 await api('connections.notices',{enabled:true})
 await tick(today,22)
 assert.equal((await item(key)).deliveries.length,0,'Quiet hours defer the due step')
 await tick(today)
 assert.deepEqual((await item(key)).deliveries.map(d=>[d.step,d.recipient,d.status]),[[0,s.hr.member,'accepted']])
 await tick(today)
 assert.equal((await item(key)).deliveries.length,1,'Repeated ticks do not send again')
 const vars={...h.vars},port=Number(new URL(h.origin).port)
 await h.close();h=await harness({scheduled:true,persistTo:directory,provider,port,bindings:vars})
 await tick(today)
 assert.equal((await item(key)).deliveries.length,1,'A real Worker restart retains the claim')
 // Approved absence changes the accountable owner, without changing any business-action permission.
 const hrAccount=await f.account(s.hr.period)
 const absence=await h.api('leave.request',s.hr.cookie,{account:hrAccount,startDate:day(1),endDate:day(3)})
 await api('leave.decide',{request:absence.id,decision:'approve'})
 await tick(day(2))
 const covered=await item(key)
 assert.deepEqual(covered.deliveries.map(d=>d.recipient),[s.hr.member,(await api('me')).id])
 assert.ok(covered.history.some(e=>e.kind==='coverage.escalated'))
 assert.equal((await api(`cases/${person.case}`)).tasks[0].status,'open','Reminders do not finish work')
 // Visibility is checked again after scheduling and after a member leaves.
 const employeeMember=await api('access.give',{person:person.person})
 await api('work.schedule',{source:key,revision:covered.revision,owner:employeeMember.id,dueDate:today,nextAction:'Unauthorized recipient'},403)
 await schedule(key,{substitute:employeeMember.id},403)
 const other=await f.join('Noah Williams',{workEmail:'noah@example.com'})
 const t2=(await api(`cases/${other.case}`)).tasks[0],key2=`task:${t2.id}`
 await schedule(key2,{owner:s.hr.member,substitute:'',dueDate:today})
 await api('member.permissions',{member:s.hr.member,permissions:[]})
 await tick(day(2))
 assert.equal((await item(key2)).deliveries.length,0,'Revoked recipient receives no reminder')
 await api('member.permissions',{member:s.hr.member,permissions:['people.manage','people.private','documents.private','leave.manage']})
 await api('member.permissions',{member:s.ended.member,permissions:['people.manage']})
 await schedule(key2,{owner:s.ended.member,substitute:'',dueDate:today})
 await api('access.end',{person:s.ended.person})
 await tick(day(2))
 assert.equal((await item(key2)).deliveries.length,0,'Ended recipient receives no reminder')
 assert.equal((await item(key2)).coverage,'blocked')
 // Rescheduling records history, updates the actual task date and fences stale edits.
 await schedule(key,{dueDate:day(10),substitute:''})
 const revised=await item(key),oldRevision=revised.revision
 assert.equal((await api(`cases/${person.case}`)).tasks[0].dueDate,day(10))
 await tick(day(4));assert.equal((await item(key)).deliveries.length,2,'Old deadline no longer fires')
 await schedule(key,{dueDate:today,substitute:''})
 await api('work.schedule',{source:key,revision:oldRevision,owner:s.hr.member,dueDate:today,nextAction:'Stale edit'},409)
 mail='failed'
 await tick(today)
 assert.ok((await item(key)).deliveries.some(d=>d.status==='uncertain'),'Provider uncertainty stays uncertain')
 const afterFailure=(await item(key)).deliveries.length
 mail='accepted';await tick(today)
 assert.equal((await item(key)).deliveries.length,afterFailure,'An uncertain attempt is never blindly resent')
 assert.equal((await api(`cases/${person.case}`)).tasks[0].status,'open')
 const changes=(await item(key)).history.filter(e=>e.kind==='schedule.changed').map(e=>JSON.parse(e.detail))
 assert.ok(changes.length>=3)
 assert.ok(changes.some(c=>c.before.dueDate===day(10) && c.after.dueDate===today),'Deadline before/after survives rescheduling')
 for(const m of messages) {
  const value=JSON.stringify(m)
  for(const restricted of ['Avery','PRIVATE-','Prepare equipment','81234','Review the checklist','address'])assert.ok(!value.includes(restricted),'Mail has no restricted value or free text')
 }
 // Current approval, receipt and payroll sources all participate in the same mechanism.
 await h.setBindings({MODELS_ENDPOINT:'https://models.example.test/v1/chat/completions',MODELS_KEY:'test-followup-model-key'})
 await api('connections.model',{model:'test-model'})
 const failedDraft=await api('model.draft',{template:template.id})
 assert.ok((await list()).items.some(w=>w.source===`model-failure:${failedDraft.id}`))
 model='accepted'
 const draft=await api('model.draft',{template:template.id})
 assert.ok((await list()).items.some(w=>w.source===`model:${draft.id}`))
 assert.ok(!(await list()).items.some(w=>w.source===`model-failure:${failedDraft.id}`))
 await api('model.decide',{proposal:draft.id,decision:'decline'})
 assert.ok(!(await list()).items.some(w=>w.source===`model:${draft.id}`))
 const request=await h.api('leave.request',s.employee.cookie,{account:s.employee.account,startDate:day(8),endDate:day(8)})
 assert.ok((await list()).items.some(w=>w.source===`leave:${request.id}`))
 const proposal=await api('proposal.create',{kind:'mover',summary:'Review a title change',agent:'HR assistant',plan:{period:s.employee.period,effectiveFrom:day(14),jobTitle:'Customer Support Lead',reason:'Role review'}})
 assert.ok((await list()).items.some(w=>w.source===`proposal:${proposal.id}`))
 await api('proposal.decide',{proposal:proposal.id,decision:'decline'})
 assert.ok(!(await list()).items.some(w=>w.source===`proposal:${proposal.id}`))
 const policy=await api('policy.write',{name:'Draft review',summary:'Employer-reviewed policy',accrualWeeks:'2',negativeLimitHours:'0'})
 assert.ok((await list()).items.some(w=>w.source===`policy:${policy.id}`))
 // A separately approved policy supplies a real opening-balance review.
 await approvePolicy(api, policy.id)
 const balance=await api('account.open',{period:s.managerb.period,policy:policy.policy,cutoverDate:today,openingHours:'0',note:'Cutover'})
 assert.ok((await list()).items.some(w=>w.source===`opening:${balance.id}`))
 const category=await api('category.create',{name:'Policy receipts',subjectReads:true,acknowledgement:true})
 const doc=await api('document.add',{person:s.employee.person,category:category.id,title:'Handbook receipt',file:file('handbook.txt','HAND-BOOK')})
 assert.ok((await list(s.employee.cookie)).items.some(w=>w.source===`receipt:${doc.version}`))
 const unmatched=await f.join('Mia Chen',{workEmail:'mia@example.com',payrollId:''})
 const batch=await api('payroll.draft',{periodStart:today,periodEnd:day(30)})
 assert.ok((await list()).items.some(w=>w.source===`payroll-exception:${batch.id}`))
 assert.ok(!(await list(s.managera.cookie)).items.some(w=>w.kind==='payroll-exception'))
 await api('payroll.discard',{batch:batch.id})
 await api('period.payroll',{period:unmatched.period,payrollId:'PAY-MIA'})
 await api('payroll.layout',{format:'generic',columns:genericColumns})
 const clean=await api('payroll.draft',{periodStart:today,periodEnd:day(30)})
 const preview=await api('payroll.preview',{batch:clean.id})
 await api('payroll.export',{batch:clean.id,previewRevision:preview.previewRevision})
 assert.ok((await list()).items.some(w=>w.source===`payroll-receipt:${clean.id}`))
 await api('payroll.acknowledge',{batch:clean.id,reference:'PROVIDER-RECEIPT-19'})
 assert.ok(!(await list()).items.some(w=>w.source===`payroll-receipt:${clean.id}`))
 const w4Template=await publishTemplate(h,owner,{kind:'joiner',name:'Federal forms',taskTitle:['Sign federal W-4'],taskAssignee:['employee'],taskAction:['federal_w4']})
 const w4Hire=await f.join('Cameron',{template:w4Template.id})
 await api('access.give',{person:w4Hire.person})
 const w4Employee=await h.signIn('cameron@example.com',{requested:true})
 const w4=await h.api('w4.sign',w4Employee,{case:w4Hire.case,formYear:'2026',firstName:'Cameron',lastName:'Example',address:'42 Invented Avenue',cityStateZip:'Example City, TX 75000',ssn:'900-12-3456',filingStatus:'single',signature:'Cameron Example',declare:'yes'})
 const w4Key=`w4-receipt:${w4.id}`
 assert.ok(!(await list(s.managera.cookie)).items.some(w=>w.source===w4Key))
 await schedule(w4Key,{owner:s.managera.member,dueDate:today},403)
 await schedule(w4Key,{owner:s.payroll.member,dueDate:today,nextAction:'Review signed federal withholding certificate'})
 const beforeW4Reminder=messages.length
 await tick(today)
 assert.deepEqual((await item(w4Key)).deliveries.map(d=>[d.recipient,d.status]),[[s.payroll.member,'accepted']])
 const payrollReminder=messages.slice(beforeW4Reminder).find(m=>m.personalizations.some(p=>p.to.some(recipient=>recipient.email==='payroll@example.com')))
 assert.ok(payrollReminder)
 assert.doesNotMatch(JSON.stringify(payrollReminder),/Cameron|900-12-3456|Invented Avenue|withholding certificate/)
 await h.api('w4.receive',s.payroll.cookie,{version:w4.id,effectiveOn:today})
 assert.equal(await item(w4Key),undefined)
 // Browser uses the home entry point, policy form and scheduling form at both widths.
 await browserProof(owner,'/app','FLOW-002-home',async(page,width)=>{
  await page.screenshot({path:`${process.env.WILLOW_EVIDENCE_DIR}/FLOW-002-home-entry-${width}.png`,fullPage:true})
  await page.getByRole('link',{name:'Your tasks',exact:true}).click();await page.waitForURL('**/app/tasks')
 })
 await browserProof(owner,'/app/tasks','FLOW-002-work',async(page,width)=>{
  // Start each viewport with the same covered checklist and a non-default deadline.
  await schedule(key,{dueDate:day(7)})
  await page.getByText('Approve reminder policy',{exact:true}).click()
  await page.getByLabel('Cadence (days from deadline, comma separated)',{exact:true}).fill('0, 2')
  await page.locator('form[action="/app/do/work.policy"]').screenshot({path:`${process.env.WILLOW_EVIDENCE_DIR}/FLOW-002-policy-form-${width}.png`})
  await page.getByRole('button',{name:'Approve cadence',exact:true}).click()
  const row=page.locator('tr').filter({has:page.locator(`input[name="source"][value="${key}"]`)})
  const form=row.locator('form[action="/app/do/work.schedule"]')
  const before=await item(key)
  const fields=({owner,substitute,dueDate,nextAction})=>({owner,substitute,dueDate,nextAction})
  const nextAction='Confirm the equipment handoff with its owner'
  const expected={owner:before.substitute,substitute:before.owner,dueDate:before.dueDate,nextAction}
  await row.getByText('Schedule and cover',{exact:true}).click()
  const lead=form.getByLabel('Accountable owner',{exact:true}), cover=form.getByLabel('Substitute owner',{exact:true})
  assert.equal(await lead.inputValue(),before.owner)
  assert.equal(await cover.inputValue(),before.substitute)
  assert.equal(await form.getByLabel('Deadline',{exact:true}).inputValue(),day(7))
  await lead.selectOption({label:'Kai'})
  assert.equal(await cover.getByRole('option',{name:'Rowan',exact:true}).count(),1,'The previous owner can cover')
  await cover.selectOption({label:'Rowan'})
  await form.getByLabel('Next action',{exact:true}).fill(nextAction)
  assert.deepEqual(await item(key),before,'Editing the form has not changed the schedule')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Open scheduling form fits viewport')
  await form.screenshot({path:`${process.env.WILLOW_EVIDENCE_DIR}/FLOW-002-schedule-form-${width}.png`})
  await form.getByRole('button',{name:'Save follow-up',exact:true}).click()
  const saved=await item(key)
  assert.notEqual(saved.revision,before.revision)
  assert.deepEqual(fields(saved),expected)
  assert.deepEqual(saved.history.slice(0,-1),before.history,'Exactly one history entry was appended')
  assert.equal(saved.history.at(-1).kind,'schedule.changed')
  assert.deepEqual(JSON.parse(saved.history.at(-1).detail),{before:fields(before),after:expected})
  assert.deepEqual(saved.deliveries,before.deliveries)
  const checklist=(await api(`cases/${person.case}`)).tasks.find(t=>t.id===task.id)
  assert.deepEqual([checklist.status,checklist.dueDate],['open',before.dueDate])
  const responsibilities=row.locator('td[data-label="Accountable owner"]')
  assert.match(await responsibilities.innerText(),/^Kai\s/)
  assert.match(await responsibilities.innerText(),/Cover: Rowan/)
  const currentAction=row.getByText(nextAction,{exact:true}).filter({visible:true})
  assert.ok(await currentAction.isVisible())

  const stale=await h.submit('work.schedule',owner,{source:key,revision:before.revision,...fields(before),dueDate:day(2),nextAction:'Stale checklist edit'},'/app/tasks')
  assert.equal(stale.searchParams.get('error'),'stale')
  await page.reload()
  assert.deepEqual(await item(key),saved,'A stale save and a refresh leave the handover intact')
  assert.equal(await lead.inputValue(),expected.owner)
  assert.equal(await cover.inputValue(),expected.substitute)
  await row.getByText(/^History and delivery/).click()
  const latest=row.getByText(/schedule changed/).last()
  assert.match(await latest.innerText(),/Accountable owner: Rowan → Kai/)
  assert.match(await latest.innerText(),/Cover: Kai → Rowan/)
  await row.screenshot({path:`${process.env.WILLOW_EVIDENCE_DIR}/FLOW-002-history-${width}.png`})
  assert.ok(await currentAction.isVisible())
 })
 await browserProof(s.employee.cookie,'/app/tasks','FLOW-002-employee')
 // Completion cancels all remaining cadence steps, across another restart/tick.
 await api('task.complete',{task:task.id,evidence:'Equipment checked by HR'})
 assert.equal(await item(key),undefined)
 const attemptsBefore=(await api('audit')).filter(e=>e.action==='work.reminder' && e.subject===key).length
 await tick(day(30));await tick(day(30))
 assert.equal((await api('audit')).filter(e=>e.action==='work.reminder' && e.subject===key).length,attemptsBefore,'No later reminder after completion')
 assert.equal(await item(key),undefined)
 await h.api('work.run',s.employee.cookie,{},403)
 assert.ok((await api('audit')).some(e=>e.action==='work.schedule' && e.subject===key))
 console.log('FLOW-002: PASS — cadence, quiet hours, durable restart, coverage, revocation, reschedule, delivery failures, current work sources and completion')
} finally {await browser?.close();await h?.close();await rm(directory,{recursive:true,force:true})}

// English field labels in Bob's General report column picker. Employee ID
// identifies a Bob profile, independently of the employer's Employee Number.
import { sha256 } from '../../modules/import-kit/src/provenance/identity'

export const HIBOB_COLUMNS = {
  id: ['employeeid'],
  number: ['employeenumber', 'employeeidincompany', 'companyemployeenumber'],
  first: ['firstname'],
  last: ['surname', 'lastname'],
  preferred: ['preferredfirstname', 'preferredname'],
  email: ['email', 'workemail'],
  personalEmail: ['personalemail'],
  phone: ['personalmobile', 'personalphone'],
  birth: ['dateofbirth'],
  start: ['startdate'],
  end: ['terminationdate'],
  status: ['lifecyclestatus', 'employmentstatus', 'status'],
  title: ['jobtitle'],
  department: ['department'],
  site: ['site'],
  type: ['employmenttype'],
  contract: ['employmentcontract'],
  managerId: ['managersid', 'managerid'],
  managerName: ['reportsto'],
} as const

export const hibobColumnKey = (header: string) => header.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
export const hibobPersonId = (id: string) => sha256(`willow:hibob:person:id:${id}`)

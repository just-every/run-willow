import { sha256 } from '../../modules/import-kit/src/provenance/identity'

export const IMPORT_SOURCES = {
  bamboohr: { label: 'BambooHR', version: 'bamboohr-people-1' },
  rippling: { label: 'Rippling', version: 'rippling-people-1' },
  hibob: { label: 'HiBob', version: 'hibob-people-1' },
} as const
export type ImportSource = keyof typeof IMPORT_SOURCES

export function isImportSource(value: unknown): value is ImportSource {
  return typeof value === 'string' && Object.hasOwn(IMPORT_SOURCES, value)
}

export const columnKey = (header: string) => header.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
export const importedPersonId = (source: ImportSource, key: string) => sha256(`willow:${source}:person:${key}`)

// Rippling's grid report fields. The Employee ID column is added by the
// download option, and stays distinct from the employer's employee number.
export const RIPPLING_COLUMNS: Record<string, string[]> = {
  id: ['employeeid'],
  employeeNumber: ['employeenumber'],
  legalName: ['employeelegalfullname', 'legalfullname'],
  displayName: ['employeefullname', 'employeename', 'employee'],
  firstName: ['legalfirstname', 'employeefirstname', 'firstname'],
  lastName: ['legallastname', 'employeelastname', 'lastname'],
  preferredName: ['preferredname', 'preferredfirstname'],
  workEmail: ['workemail'],
  homeEmail: ['personalemail'],
  mobilePhone: ['phonenumber', 'mobilephone', 'personalphonenumber'],
  homeAddress: ['homeaddress'],
  dateOfBirth: ['dateofbirth'],
  hireDate: ['startdate'],
  terminationDate: ['enddate', 'terminationdate', 'lastdayofwork'],
  status: ['employmentstatus', 'status'],
  employmentStatus: ['employmenttype'],
  jobTitle: ['title', 'jobtitle'],
  department: ['department'],
  location: ['worklocation', 'location'],
  managerEmail: ['managerworkemail', 'managersworkemail', 'manageremail'],
}

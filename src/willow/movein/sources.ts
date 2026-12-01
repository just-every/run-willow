import { prepareBamboohr } from './bamboohr'
import { HIBOB_MAPPING_VERSION, prepareHibob } from './hibob'

export const IMPORT_SOURCES = {
  bamboohr: { label: 'BambooHR', version: 'bamboohr-people-1', prepare: prepareBamboohr },
  hibob: { label: 'HiBob', version: HIBOB_MAPPING_VERSION, prepare: prepareHibob },
} as const
export type ImportSource = keyof typeof IMPORT_SOURCES

export function isImportSource(value: unknown): value is ImportSource {
  return typeof value === 'string' && Object.hasOwn(IMPORT_SOURCES, value)
}

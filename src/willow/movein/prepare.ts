import type { Bindings } from '../../auth.server'
import type { Input } from '../input'
import { prepareMoveIn } from './bamboohr'
import { prepareHibob } from './hibob'
import type { ImportSource } from './sources'

export function prepareSource(env: Bindings, input: Input, source: ImportSource) {
  return source === 'hibob' ? prepareHibob(env, input) : prepareMoveIn(env, input, source)
}

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { readArchive } from '@runeditrun/rer/modules/portability'

async function inspect(path) {
  let manifest, closing
  const rowIds = createHash('sha256')
  for await (const record of readArchive(Readable.toWeb(createReadStream(path)))) {
    if (record.kind === 'manifest') manifest = record
    if (record.kind === 'closing') closing = record
    if (record.kind === 'part') {
      // Base's content hash includes the values in each row. Track the
      // separate SQLite row IDs carried for tables without a primary key.
      for (const item of record.items) {
        if (item.kind === 'row' && item.rowid !== undefined) {
          rowIds.update(JSON.stringify([item.table, item.index, item.rowid]) + '\n')
        }
      }
    }
  }
  if (manifest.product !== 'people/willow') return null
  return {
    digest: closing.contentHash,
    rowIds: rowIds.digest('hex'),
    erasureHistory: JSON.stringify([manifest.sourceIdentity, manifest.epoch, manifest.journal.toSorted()]),
    tables: manifest.tables.length,
    rows: manifest.tables.reduce((count, table) => count + table.count, 0),
    objects: manifest.objects.length,
    payloads: manifest.payloads.length,
  }
}

const archives = process.argv.slice(2)
if (archives.length < 1 || archives.length > 2 || archives.includes('--help')) {
  console.error('Usage: rer run backup:check ARCHIVE [RESTORED_ARCHIVE]')
  process.exitCode = archives.length === 1 && archives[0] === '--help' ? 0 : 1
} else {
  try {
    const results = []
    for (const [index, path] of archives.entries()) {
      const result = await inspect(path)
      if (!result) throw new Error('wrong product', { cause: 'product' })
      results.push(result)
      const { tables, rows, objects, payloads } = result
      console.log(`Archive ${index + 1} verified. Tables ${tables}, rows ${rows}, stored objects ${objects}, retained payloads ${payloads}.`)
    }
    if (results.length === 2) {
      const [original, restored] = results
      if (original.digest !== restored.digest || original.rowIds !== restored.rowIds) {
        console.error('Portable content differs. Check that both exports use the matching release and that no work occurred between import and re-export.')
        process.exitCode = 1
      } else if (original.erasureHistory !== restored.erasureHistory) {
        console.error('Erasure history or source installation differs. Verify that the restore used the intended archive and journal.')
        process.exitCode = 1
      } else {
        console.log('Portable content and erasure history match, including records, stored objects and retained payloads.')
      }
    }
  } catch (error) {
    const reason = error.cause === 'product' ? 'Expected a Willow archive.' :
      error.code === 'ENOENT' ? 'Archive file not found.' :
      error.code === 'EACCES' ? 'Cannot read archive file.' :
      'Archive could not be read or failed integrity verification.'
    console.error(reason)
    process.exitCode = 1
  }
}

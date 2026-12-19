import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// Run the real schema and queries, adapting only the D1 statement interface.
export function memoryDatabase() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'))
  return {
    sqlite,
    close: () => sqlite.close(),
    prepare(sql) {
      const statement = sqlite.prepare(sql)
      return {
        bind(...values) {
          return {
            async first() { return statement.get(...values) ?? null },
            async run() { return { meta: { changes: statement.run(...values).changes } } },
          }
        },
      }
    },
  }
}

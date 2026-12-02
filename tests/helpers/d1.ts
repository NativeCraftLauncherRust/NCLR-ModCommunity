import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

export function d1For(sqlite: DatabaseSync) {
  // Use real SQLite statements and transactional batches in environments without a Worker listener.
  function prepare(sql: string, values: SQLInputValue[] = []) {
    function execute() {
      const previous = Number(sqlite.prepare('SELECT total_changes() AS total').get()?.total)
      const results = sqlite.prepare(sql).all(...values)
      const changes = Number(sqlite.prepare('SELECT total_changes() AS total').get()?.total) - previous
      return {success: true, results, meta: {changes}}
    }
    return {
      bind: (...next: SQLInputValue[]) => prepare(sql, next),
      execute,
      all: async () => execute(),
      run: async () => execute(),
      first: async (key?: string) => {
        const row = execute().results[0]
        return key === undefined ? row ?? null : row?.[key] ?? null
      },
    }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map(statement => statement.execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}


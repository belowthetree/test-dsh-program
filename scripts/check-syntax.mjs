/**
 * Parse every shipped JavaScript file without executing it.
 *
 * Modules are imported (their bodies hold no top-level side effects); the generated
 * browser artifact is compiled as a script body because it addresses `window`.
 * @module test-dsh-program/scripts/check-syntax
 */

import { readdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/**
 * Collect every JavaScript file this bundle ships.
 * @param directory - directory to walk.
 * @returns absolute file paths.
 */
async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await collect(path))
    else if (entry.name.endsWith('.js')) files.push(path)
  }
  return files
}

const moduleFiles = [
  join(root, 'index.js'),
  ...await collect(join(root, 'src')),
  ...await collect(join(root, 'scripts')).then(files => files.filter(file => file.endsWith('.mjs'))),
]
for (const file of moduleFiles) {
  await import(pathToFileURL(file).href)
  process.stdout.write(`ok ${relative(root, file).replaceAll('\\', '/')}\n`)
}

// The generated artifact addresses `window`, so it is compiled rather than imported.
const artifact = await readdir(root).then(entries => entries.filter(name => name === 'client.js'))
if (artifact.length === 0) throw new Error('client.js is missing; run `npm run build`')
const { readFile } = await import('node:fs/promises')
const code = await readFile(join(root, 'client.js'), 'utf8')
new Function(code)
process.stdout.write('ok client.js\n')

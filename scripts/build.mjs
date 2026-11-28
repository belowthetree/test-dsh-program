/**
 * Write `client.js` from the client sources.
 * @module test-dsh-program/scripts/build
 */

import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLIENT_SOURCES, renderClient } from './client-bundle.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const output = await renderClient(root)
await writeFile(join(root, 'client.js'), output)
process.stdout.write(`built client.js from ${CLIENT_SOURCES.length} sources (${Buffer.byteLength(output)} bytes)\n`)

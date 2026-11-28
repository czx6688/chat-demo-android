import { rspack } from '@rspack/core'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { pathToFileURL } from 'node:url'

const directory = await mkdtemp(join(tmpdir(), 'chat-demo-test-'))
const compiler = rspack({
  target: 'node22',
  mode: 'development',
  devtool: false,
  entry: './tests/chat-regression/regression.js',
  output: { path: directory, filename: 'test.cjs' },
  resolve: { extensionAlias: { '.js': ['.ts', '.js'] } },
  module: {
    rules: [
      {
        test: /\.ts$/,
        use: {
          loader: 'builtin:swc-loader',
          options: { jsc: { parser: { syntax: 'typescript' } } },
        },
      },
    ],
  },
  plugins: [
    new rspack.DefinePlugin({ __API_ORIGIN__: JSON.stringify('https://api.deepseek.com') }),
  ],
})
try {
  const source = await readFile('src/services/chat/store.ts', 'utf8')
  const prompt = source.match(/const SYSTEM_PROMPT\s*=\s*('.*')/u)?.[1]
  if (!prompt) throw Error('Missing fixed prompt')
  globalThis.testSystemPrompt = runInNewContext(prompt)
  const safety = source.match(/const SAFETY_CHECK\s*=\s*\{ level: '(high|low)' \}/)?.[1]
  if (safety !== 'high') throw Error('Expected HIGH content safety in the chat request')
  globalThis.testSafetyLevel = safety
  await new Promise((resolve, reject) =>
    compiler.run((error, stats) =>
      error || stats.hasErrors() ? reject(error ?? Error(stats.toString('errors-only'))) : resolve()
    )
  )
  await import(pathToFileURL(join(directory, 'test.cjs')).href)
  await globalThis.regression
} finally {
  await new Promise((resolve) => compiler.close(resolve))
  await rm(directory, { recursive: true, force: true })
}

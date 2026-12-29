import { expect } from 'chai'
import http from 'node:http'
import { AddressInfo } from 'node:net'

export const GENESIS_API_STUB_ERROR = 'Genesis API stub: request refused'

export type GenesisApiStubRequest = {
  body: Record<string, unknown>
  method: string
  path: string
}

export type GenesisApiStub = {
  close: () => Promise<void>
  requests: GenesisApiStubRequest[]
  url: string
}

// Tests that reach the Genesis API must pass `--apiUrl stub.url`. Without it the
// CLI calls the production API at https://api.metaplex.com from every test run.
// The stub records each request and refuses it the way the API refuses bad input.
export async function startGenesisApiStub(): Promise<GenesisApiStub> {
  const requests: GenesisApiStubRequest[] = []

  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        body = { raw }
      }

      requests.push({ body, method: req.method ?? '', path: req.url ?? '' })
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: GENESIS_API_STUB_ERROR, success: false }))
    })
  })

  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })

  return {
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()) }),
    requests,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  }
}

// Asserts the CLI got as far as the API, sent exactly one request to `path`,
// and reported the stub's refusal. Returns the request body for further checks.
export function expectRefusedByStub(stub: GenesisApiStub, error: unknown, path: string): Record<string, unknown> {
  expect((error as Error).message).to.contain(GENESIS_API_STUB_ERROR)
  expect(stub.requests.map((r) => `${r.method} ${r.path}`)).to.deep.equal([`POST ${path}`])
  return stub.requests[0].body
}

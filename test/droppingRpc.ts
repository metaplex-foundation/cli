import { base58, base64 } from '@metaplex-foundation/umi/serializers'
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer } from 'node:net'

import { TEST_RPC } from './runCli'

const PORT = 18_899

/**
 * A proxy in front of the local validator. While `dropping` is true it accepts
 * transactions, returns their signature and never forwards them, and reports a
 * block height past every blockhash's expiry. To the CLI this is a transaction
 * that was sent but never landed.
 */
export const startDroppingRpc = async () => {
    const state = { dropped: 0, dropping: false }

    const http = createServer(async (req, res) => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const body = Buffer.concat(chunks).toString()
        const reply = (json: string) => res.setHeader('content-type', 'application/json').end(json)

        try {
            const { id, method, params } = JSON.parse(body)
            if (state.dropping && method === 'sendTransaction') {
                state.dropped++
                const bytes = params[1]?.encoding === 'base64' ? base64.serialize(params[0]) : base58.serialize(params[0])
                // One count byte, then the fee payer's 64-byte signature.
                reply(JSON.stringify({ id, jsonrpc: '2.0', result: base58.deserialize(bytes.slice(1, 65))[0] }))
                return
            }

            if (state.dropping && method === 'getBlockHeight') {
                reply(JSON.stringify({ id, jsonrpc: '2.0', result: 1_000_000_000 }))
                return
            }

            const upstream = await fetch(TEST_RPC, { body, headers: { 'content-type': 'application/json' }, method: 'POST' })
            reply(await upstream.text())
        } catch (error) {
            res.statusCode = 502
            res.end(String(error))
        }
    })

    // web3.js opens its websocket on the RPC port + 1.
    const ws = createTcpServer((socket) => {
        const upstream = connect(8900, '127.0.0.1')
        socket.pipe(upstream).pipe(socket)
        socket.on('error', () => upstream.destroy())
        upstream.on('error', () => socket.destroy())
    })

    await new Promise<void>((resolve) => { http.listen(PORT, '127.0.0.1', resolve) })
    await new Promise<void>((resolve) => { ws.listen(PORT + 1, '127.0.0.1', resolve) })

    return {
        close() {
            http.close()
            http.closeAllConnections()
            ws.close()
        },
        state,
        url: `http://127.0.0.1:${PORT}`,
    }
}

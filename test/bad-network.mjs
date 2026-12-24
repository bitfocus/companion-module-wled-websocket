// A TCP proxy that can slow a connection down, or freeze it: it stays open, but nothing gets through any more
import net from 'node:net'
import { once } from 'node:events'

export async function badNetwork(targetPort) {
	const network = { opened: 0, latency: 0 }
	const links = new Set()
	let frozen = false
	const server = net.createServer((client) => {
		network.opened++
		const target = net.connect(targetPort, '127.0.0.1')
		// A connection opened during an outage stays dead, even once the network is back
		const link = { client, target, dead: frozen }
		links.add(link)
		const forward = (from, to) => {
			from.on('error', () => {})
			from.on('data', (data) => {
				setTimeout(() => {
					if (!link.dead && !to.destroyed) to.write(data)
				}, network.latency)
			})
			from.on('close', () => {
				if (!link.dead) to.destroy()
			})
		}
		forward(client, target)
		forward(target, client)
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	network.port = server.address().port
	network.freeze = () => {
		frozen = true
		links.forEach((link) => (link.dead = true))
	}
	network.restore = () => (frozen = false)
	network.close = () => {
		links.forEach(({ client, target }) => {
			client.destroy()
			target.destroy()
		})
		server.close()
	}
	return network
}

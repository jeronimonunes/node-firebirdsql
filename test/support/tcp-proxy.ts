import net from 'node:net';
import type {AddressInfo} from 'node:net';

/** Stands between the client and the real server, to break connections without touching the server. */
export class TcpProxy {
    refusedConnectionCount = 0;
    private isRefusing = false;
    private readonly sockets = new Set<net.Socket>();
    private readonly server = net.createServer((client) => this.forward(client));

    constructor(private readonly target: { host: string, port: number }) {
    }

    async start(): Promise<{ host: string, port: number }> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
        return { host: '127.0.0.1', port: (this.server.address() as AddressInfo).port };
    }

    async stop() {
        this.dropConnections();
        await new Promise((resolve) => this.server.close(resolve));
    }

    dropConnections() {
        for (const socket of this.sockets) socket.destroy();
    }

    refuseConnections() {
        this.isRefusing = true;
    }

    acceptConnections() {
        this.isRefusing = false;
    }

    private forward(client: net.Socket) {
        if (this.isRefusing) {
            this.refusedConnectionCount++;
            client.destroy();
            return;
        }
        const upstream = net.connect(this.target.port, this.target.host);
        for (const [socket, other] of [[client, upstream], [upstream, client]]) {
            this.sockets.add(socket);
            socket.on('error', () => other.destroy());
            socket.on('close', () => {
                this.sockets.delete(socket);
                other.destroy();
            });
            socket.pipe(other);
        }
    }
}

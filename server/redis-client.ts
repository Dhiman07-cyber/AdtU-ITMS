import * as net from 'net';
import * as tls from 'tls';
import { logger } from './structured-logger';

export interface RedisClientOptions {
    url?: string;
    connectTimeoutMs?: number;
    reconnectIntervalMs?: number;
}

export class ResilientRedisClient {
    private clientSocket: net.Socket | tls.TLSSocket | null = null;
    private subSocket: net.Socket | tls.TLSSocket | null = null;
    private isConnected = false;
    private isSubConnected = false;
    private options: RedisClientOptions;
    private pubSubHandlers = new Map<string, Set<(message: string) => void>>();
    private acknowledgedSubscriptions = new Set<string>();
    private reconnectTimer: NodeJS.Timeout | null = null;
    private subReconnectTimer: NodeJS.Timeout | null = null;
    private generation = 0;
    private subGeneration = 0;
    private host = '127.0.0.1';
    private port = 6379;
    private isTls = false;
    private username?: string;
    private password?: string;

    constructor(options?: RedisClientOptions) {
        this.options = options || {};
        this.parseUrl(process.env.REDIS_URL || this.options.url);
    }

    private parseUrl(urlStr?: string) {
        if (!urlStr) return;
        try {
            const parsed = new URL(urlStr);
            this.host = parsed.hostname || '127.0.0.1';
            this.port = parseInt(parsed.port || (parsed.protocol === 'rediss:' ? '6379' : '6379'), 10);
            this.isTls = parsed.protocol === 'rediss:';
            if (parsed.username) {
                this.username = decodeURIComponent(parsed.username);
            }
            this.password = parsed.password ? decodeURIComponent(parsed.password) : process.env.ITMS_REDIS_PASSWORD;
        } catch {
            logger.warn('redis_url_parse_failed');
        }
    }

    public async connect(): Promise<boolean> {
        if (!process.env.REDIS_URL && !this.options.url) {
            logger.info('redis_not_configured_using_memory_fallback');
            return false;
        }

        // Bump the generation before creating a new socket so callbacks from
        // any previous socket (error/close) are ignored — they must not clear
        // state or schedule reconnects for a socket we have already replaced.
        this.generation++;
        const gen = this.generation;
        if (this.clientSocket && !this.clientSocket.destroyed) this.clientSocket.destroy();

        return new Promise((resolve) => {
            let settled = false;
            const settle = (val: boolean) => {
                if (settled) return;
                settled = true;
                clearTimeout(connectTimer);
                resolve(val);
            };
            const connectTimeoutMs = this.options.connectTimeoutMs ?? 5000;
            const connectTimer = setTimeout(() => {
                if (gen !== this.generation) return;
                logger.warn('redis_client_connect_timeout', { host: this.host, port: this.port, connectTimeoutMs });
                this.isConnected = false;
                if (this.clientSocket && !this.clientSocket.destroyed) this.clientSocket.destroy();
                this.scheduleReconnect();
                settle(false);
            }, connectTimeoutMs);
            connectTimer.unref();

            let authPending = Boolean(this.password);

            try {
                const onConnect = () => {
                    if (gen !== this.generation) return;
                    this.clientSocket?.setKeepAlive(true, 30000);
                    if (this.password && this.clientSocket) {
                        const authCmd = (this.username && this.username !== 'default')
                            ? ['AUTH', this.username, this.password]
                            : ['AUTH', this.password];
                        this.sendCommand(this.clientSocket, authCmd);
                    } else {
                        this.isConnected = true;
                        logger.info('redis_client_connected', { host: this.host, port: this.port });
                        settle(true);
                    }
                };

                this.clientSocket = this.isTls
                    ? tls.connect({ host: this.host, port: this.port, servername: this.host }, onConnect)
                    : net.createConnection({ host: this.host, port: this.port }, onConnect);

                // Drain Redis PUBLISH/AUTH replies continuously so the TCP receive buffer never
                // fills up and causes Redis to disconnect the publish socket under heavy traffic.
                this.clientSocket.on('data', (chunk: Buffer) => {
                    if (gen !== this.generation) return;
                    if (authPending) {
                        const text = chunk.toString('utf8');
                        if (text.includes('+OK')) {
                            authPending = false;
                            this.isConnected = true;
                            logger.info('redis_client_connected', { host: this.host, port: this.port });
                            settle(true);
                            return;
                        }
                        if (text.includes('-WRONGPASS') || text.includes('-NOAUTH') || text.includes('-ERR')) {
                            authPending = false;
                            this.isConnected = false;
                            logger.error('redis_client_auth_failed', { error: text.trim().slice(0, 120) });
                            this.clientSocket?.destroy();
                            this.scheduleReconnect();
                            settle(false);
                            return;
                        }
                    }
                    if (chunk.length > 0 && chunk[0] === 0x2d) {
                        const lineEnd = chunk.indexOf('\r\n');
                        const errLine = chunk.toString('utf8', 1, lineEnd > 0 ? lineEnd : Math.min(chunk.length, 200));
                        logger.warn('redis_client_protocol_error', { error: errLine });
                        if (errLine.includes('NOAUTH') || errLine.includes('WRONGPASS')) {
                            this.isConnected = false;
                            this.clientSocket?.destroy();
                        }
                    }
                });

                this.clientSocket.on('error', (err) => {
                    if (gen !== this.generation) return;
                    logger.warn('redis_client_error', { error: err.message });
                    this.isConnected = false;
                    this.scheduleReconnect();
                    settle(false);
                });

                this.clientSocket.on('close', () => {
                    if (gen !== this.generation) return;
                    this.isConnected = false;
                    this.scheduleReconnect();
                    settle(false);
                });

                this.initSubSocket();
            } catch (err) {
                if (gen !== this.generation) return;
                logger.warn('redis_connection_exception', { error: (err as Error).message });
                this.scheduleReconnect();
                settle(false);
            }
        });
    }

    private initSubSocket() {
        if (this.subReconnectTimer) clearTimeout(this.subReconnectTimer);
        this.subReconnectTimer = null;
        // Replacing an old sub socket invalidates its callbacks via subGeneration.
        this.subGeneration++;
        const gen = this.subGeneration;
        this.isSubConnected = false;
        this.acknowledgedSubscriptions.clear();
        if (this.subSocket && !this.subSocket.destroyed) this.subSocket.destroy();

        try {
            const onConnect = () => {
                if (gen !== this.subGeneration) return;
                this.isSubConnected = true;
                this.subSocket?.setKeepAlive(true, 30000);

                // W10: Pipeline AUTH + all channel SUBSCRIBEs into a single TCP write
                let pipeline = '';
                if (this.password) {
                    const authCmd = (this.username && this.username !== 'default')
                        ? ['AUTH', this.username, this.password]
                        : ['AUTH', this.password];
                    pipeline += this.encodeCommand(authCmd);
                }
                for (const channel of this.pubSubHandlers.keys()) {
                    pipeline += this.encodeCommand(['SUBSCRIBE', channel]);
                }
                if (pipeline && this.subSocket && !this.subSocket.destroyed) {
                    this.subSocket.write(pipeline);
                }
            };

            this.subSocket = this.isTls
                ? tls.connect({ host: this.host, port: this.port, servername: this.host }, onConnect)
                : net.createConnection({ host: this.host, port: this.port }, onConnect);

            let subBuffer = Buffer.alloc(0);
            this.subSocket.on('data', (chunk: Buffer) => {
                if (gen !== this.subGeneration) return;
                subBuffer = Buffer.from(Buffer.concat([subBuffer, chunk]));
                subBuffer = Buffer.from(this.parseRespMessages(subBuffer));
            });

            this.subSocket.on('error', (err) => {
                if (gen !== this.subGeneration) return;
                logger.warn('redis_sub_socket_error', { error: err.message });
                this.isSubConnected = false;
            });

            this.subSocket.on('close', () => {
                if (gen !== this.subGeneration) return;
                this.isSubConnected = false;
                this.scheduleSubscriptionReconnect();
            });
        } catch {
            this.scheduleSubscriptionReconnect();
        }
    }

    private scheduleSubscriptionReconnect() {
        if (this.subReconnectTimer) return;
        this.subReconnectTimer = setTimeout(() => {
            this.subReconnectTimer = null;
            if (this.isConnected) this.initSubSocket();
        }, 2000);
        this.subReconnectTimer.unref();
    }

    private parseRespMessages(buffer: Buffer): Buffer {
        let offset = 0;

        const parseElement = (pos: number): { value: string | number | null; nextPos: number } | null => {
            if (pos >= buffer.length) return null;
            const prefix = buffer[pos];
            const crlf = buffer.indexOf('\r\n', pos);
            if (crlf === -1) return null;

            if (prefix === 0x24) { // '$' bulk string
                const len = parseInt(buffer.toString('utf8', pos + 1, crlf), 10);
                if (len === -1) {
                    return { value: null, nextPos: crlf + 2 };
                }
                const end = crlf + 2 + len;
                if (end + 2 > buffer.length) return null;
                const str = buffer.toString('utf8', crlf + 2, end);
                return { value: str, nextPos: end + 2 };
            } else if (prefix === 0x3a) { // ':' integer
                const val = parseInt(buffer.toString('utf8', pos + 1, crlf), 10);
                return { value: val, nextPos: crlf + 2 };
            } else if (prefix === 0x2b || prefix === 0x2d) { // '+' simple string, '-' error
                const str = buffer.toString('utf8', pos + 1, crlf);
                return { value: str, nextPos: crlf + 2 };
            }
            return null;
        };

        while (offset < buffer.length) {
            if (buffer[offset] === 0x2d) { // '-' RESP error (e.g. NOAUTH / ERR)
                const errEnd = buffer.indexOf('\r\n', offset + 1);
                if (errEnd === -1) break;
                logger.warn('redis_sub_protocol_error', { error: buffer.toString('utf8', offset + 1, errEnd) });
                offset = errEnd + 2;
                continue;
            }
            if (buffer[offset] === 0x2b) { // '+' simple string (e.g. +OK from AUTH)
                const okEnd = buffer.indexOf('\r\n', offset + 1);
                if (okEnd === -1) break;
                offset = okEnd + 2;
                continue;
            }
            if (buffer[offset] !== 0x2a) { // '*'
                const nextStar = buffer.indexOf('*', offset + 1);
                if (nextStar === -1) return Buffer.alloc(0);
                offset = nextStar;
            }

            const crlf1 = buffer.indexOf('\r\n', offset);
            if (crlf1 === -1) break;

            const numElements = parseInt(buffer.toString('utf8', offset + 1, crlf1), 10);
            let curr = crlf1 + 2;

            if (numElements < 0) {
                offset = curr;
                continue;
            }

            const elem1 = parseElement(curr);
            if (!elem1) break;

            if (numElements === 3 && (elem1.value === 'message' || elem1.value === 'subscribe' || elem1.value === 'unsubscribe')) {
                const elem2 = parseElement(elem1.nextPos);
                if (!elem2) break;

                const elem3 = parseElement(elem2.nextPos);
                if (!elem3) break;

                offset = elem3.nextPos;
                const channel = String(elem2.value);
                if (elem1.value === 'subscribe') {
                    if (this.pubSubHandlers.has(channel)) this.acknowledgedSubscriptions.add(channel);
                    continue;
                }
                if (elem1.value === 'unsubscribe') {
                    this.acknowledgedSubscriptions.delete(channel);
                    continue;
                }

                const message = String(elem3.value);
                const handlers = this.pubSubHandlers.get(channel);
                if (handlers) {
                    for (const handler of handlers) {
                        try { handler(message); } catch { }
                    }
                }
            } else {
                let nextPos = elem1.nextPos;
                let incomplete = false;
                for (let i = 1; i < numElements; i++) {
                    const elem = parseElement(nextPos);
                    if (!elem) {
                        incomplete = true;
                        break;
                    }
                    nextPos = elem.nextPos;
                }
                if (incomplete) break;
                offset = nextPos;
            }
        }
        return buffer.subarray(offset);
    }

    private scheduleReconnect() {
        if (this.reconnectTimer) return;
        const jitterMs = Math.floor(Math.random() * 2000);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, 5000 + jitterMs);
        this.reconnectTimer.unref();
    }

    public disconnect(): void {
        this.generation++;
        this.subGeneration++;
        this.isConnected = false;
        this.isSubConnected = false;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.subReconnectTimer) {
            clearTimeout(this.subReconnectTimer);
            this.subReconnectTimer = null;
        }
        if (this.clientSocket && !this.clientSocket.destroyed) this.clientSocket.destroy();
        if (this.subSocket && !this.subSocket.destroyed) this.subSocket.destroy();
        this.clientSocket = null;
        this.subSocket = null;
    }

    private encodeCommand(args: string[]): string {
        let command = `*${args.length}\r\n`;
        for (const arg of args) {
            command += `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`;
        }
        return command;
    }

    private sendCommand(socket: net.Socket, args: string[]) {
        if (!socket || socket.destroyed) return;
        socket.write(this.encodeCommand(args));
    }

    public async publish(channel: string, message: string): Promise<void> {
        if (this.isConnected && this.clientSocket) {
            this.sendCommand(this.clientSocket, ['PUBLISH', channel, message]);
        }
    }

    public async subscribe(channel: string, handler: (message: string) => void): Promise<void> {
        let handlers = this.pubSubHandlers.get(channel);
        if (!handlers) {
            handlers = new Set();
            this.pubSubHandlers.set(channel, handlers);
            if (this.isSubConnected && this.subSocket) {
                this.sendCommand(this.subSocket, ['SUBSCRIBE', channel]);
            }
        }
        handlers.add(handler);
    }

    public async unsubscribe(channel: string): Promise<void> {
        this.pubSubHandlers.delete(channel);
        this.acknowledgedSubscriptions.delete(channel);
        if (this.isSubConnected && this.subSocket) {
            this.sendCommand(this.subSocket, ['UNSUBSCRIBE', channel]);
        }
    }

    public isReady(): boolean {
        return this.isConnected;
    }

    public isSubscriptionReady(): boolean {
        return this.isSubConnected && Array.from(this.pubSubHandlers.keys())
            .every(channel => this.acknowledgedSubscriptions.has(channel));
    }
}

export const redisClient = new ResilientRedisClient();

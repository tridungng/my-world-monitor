import type {FastifyReply} from "fastify";

/**
 * Represents a connected SSE client.
 * @interface SseClient
 * @property {FastifyReply} reply - The Fastify reply object for writing to the client
 * @property {number} lastPing - Unix timestamp (milliseconds) of the last heartbeat sent
 */
type SseClient = { reply: FastifyReply; lastPing: number };

const channels = new Map<string, Set<SseClient>>();

/**
 * Registers a client connection to a named SSE channel.
 *
 * Sets up the HTTP response with proper SSE headers and initiates a heartbeat mechanism
 * to keep the connection alive. The client is automatically removed from the channel when:
 * - The connection closes naturally
 * - An error occurs during write operations
 *
 * The heartbeat is sent every 20 seconds as a comment-only message (`: heartbeat\n\n`)
 * to prevent reverse proxies (nginx, etc.) from closing idle connections.
 *
 * @param {string} channel - The name of the channel to subscribe to
 * @param {FastifyReply} reply - The Fastify reply object to stream events to
 *
 * @example
 * app.get('/stream', (request, reply) => {
 *   sse.subscribe('live-events', reply);
 *   // Connection will be kept open and receive events until client disconnects
 * });
 */
export function subscribe(channel: string, reply: FastifyReply) {
    if (!channels.has(channel)) channels.set(channel, new Set());

    reply.raw.setHeader("Content-Type", "text/event-stream");
    reply.raw.setHeader("Cache-Control", "no-cache");
    reply.raw.setHeader("Connection", "keep-alive");
    reply.raw.flushHeaders();

    const client: SseClient = {reply, lastPing: Date.now()};
    channels.get(channel)!.add(client);

    // Heartbeat so proxies/nginx don't close idle connections
    const hb = setInterval(() => {
        try {
            reply.raw.write(": heartbeat\n\n");
            client.lastPing = Date.now();
        } catch {
            clearInterval(hb);
            channels.get(channel)?.delete(client);
        }
    }, 20_000);

    reply.raw.on("close", () => {
        clearInterval(hb);
        channels.get(channel)?.delete(client);
    });
}

/**
 * Broadcasts a typed event to all connected clients on a channel.
 *
 * Sends the event name and data (serialized as JSON) to every client subscribed to the channel.
 * If a client write fails, it is silently removed from the channel. Does nothing if the channel
 * has no clients.
 *
 * @template T - The type of the event data payload
 * @param {string} channel - The name of the channel to broadcast on
 * @param {string} event - The event type/name that clients listen for
 * @param {T} data - The event payload, will be JSON serialized
 *
 * @example
 * interface DisasterEvent {
 *   id: string;
 *   type: 'earthquake' | 'tsunami' | 'flood';
 *   magnitude?: number;
 *   location: { lat: number; lng: number };
 * }
 *
 * sse.broadcast<DisasterEvent>('disasters', 'new-disaster', {
 *   id: 'evt_456',
 *   type: 'earthquake',
 *   magnitude: 6.8,
 *   location: { lat: 35.6762, lng: 139.6503 }
 * });
 */
export function broadcast<T>(channel: string, event: string, data: T) {
    const clients = channels.get(channel);
    if (!clients?.size) return;

    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
        try {
            client.reply.raw.write(payload);
        } catch {
            clients.delete(client);
        }
    }
}

/**
 * Returns the number of currently connected clients on a channel.
 *
 * Useful for monitoring and debugging. Returns 0 if the channel doesn't exist or has no clients.
 *
 * @param {string} channel - The name of the channel
 * @returns {number} The count of connected clients, or 0 if none
 *
 * @example
 * const activeConnections = sse.clientCount('live-events');
 * console.log(`${activeConnections} clients listening`);
 */
export function clientCount(channel: string): number {
    return channels.get(channel)?.size ?? 0;
}
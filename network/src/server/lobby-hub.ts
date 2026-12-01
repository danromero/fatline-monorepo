import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

/**
 * The Lobby's live room (docs/NETWORK.md, Lobby): one Durable Object a network, holding a WebSocket for
 * each app with the room open, so a line reaches them in a moment instead of at their next read.
 *
 * It only ever says "new": the room changed, read it. Lines, mutes, faces and who's here all still come
 * from GET /lobby, so nothing a member may not see goes down a socket, and a removed member or ended
 * session learns nothing but that something happened, until the socket's time is up (`until`). The
 * Worker checks who's asking before it hands a socket over (lobby.ts, `live`).
 *
 * Sockets hibernate: an idle room costs nothing, and the apps' "ping" is answered without waking it.
 */
export class LobbyHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** A socket for a member the Worker let in: `fid`, kept until `until` (Unix seconds). */
  override async fetch(request: Request): Promise<Response> {
    const parameters = new URL(request.url).searchParams;
    const fid = Number(parameters.get("fid"));
    const until = Number(parameters.get("until"));
    if (!Number.isSafeInteger(fid) || !Number.isSafeInteger(until)) return new Response(null, { status: 400 });
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ fid, until } satisfies Attached);
    // The app read the room, and so counted itself here, before it asked for the socket: the others read now to see it.
    this.tell(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A line was said (lobby.ts, `say`): everyone reads. */
  async poke() {
    this.tell();
  }

  /** Apps only send "ping", which the auto-response answers; anything else is ignored. */
  override async webSocketMessage() {}

  override async webSocketClose(socket: WebSocket, code: number) {
    await this.left(socket, code);
  }

  override async webSocketError(socket: WebSocket) {
    await this.left(socket, 1006);
  }

  /**
   * An app closed the room: unless the member still has it open elsewhere, they stop counting as here at
   * once rather than a minute later, and the others read to see it. Not when the hub closed it for its
   * time (TIME_UP): the app opens a new one straight away, and blinking out and back would be wrong.
   */
  private async left(socket: WebSocket, code: number) {
    try {
      socket.close(1000, "Bye");
    } catch {
      // Already closed.
    }
    if (code === TIME_UP) return;
    const { fid } = socket.deserializeAttachment() as Attached;
    const open = this.ctx.getWebSockets().filter((other) => other !== socket && other.readyState === WebSocket.OPEN);
    if (open.some((other) => (other.deserializeAttachment() as Attached).fid === fid)) return;
    await this.env.DB.prepare("DELETE FROM lobby_here WHERE fid = ?").bind(fid).run();
    this.tell(undefined, open);
  }

  /** Says "new" to every open socket but `except`, and closes those whose time is up. */
  private tell(except?: WebSocket, sockets = this.ctx.getWebSockets()) {
    const now = Math.floor(Date.now() / 1000);
    for (const socket of sockets) {
      if (socket === except) continue;
      try {
        if ((socket.deserializeAttachment() as Attached).until <= now) socket.close(TIME_UP, "Again");
        else socket.send("new");
      } catch {
        // Closing already; its close handler tidies up.
      }
    }
  }
}

/** What each socket keeps through hibernation. */
interface Attached {
  fid: number;
  until: number;
}

/** The hub closed a socket whose time was up; the app opens another, signed in again. */
export const TIME_UP = 4001;

import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

export interface RealtimeEvent {
  type:
    | 'POST_CREATED'
    | 'COMMENT_ADDED'
    | 'NOTIFICATION_NEW'
    | 'STREAK_UPDATED'
    | 'GIFT_SENT';
  payload: unknown;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private socketUsers = new Map<WebSocket, string>();
  private userSocketCounts = new Map<string, number>();

  attach(server: Server) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { type?: string; userId?: string };
          if (msg.type === 'PRESENCE_HELLO' && typeof msg.userId === 'string' && msg.userId) {
            this.bindUser(socket, msg.userId);
          } else if (msg.type === 'PRESENCE_BYE') {
            this.unbindSocket(socket);
          }
        } catch {
          // Ignore malformed client presence frames
        }
      });
      socket.on('close', () => {
        this.unbindSocket(socket);
      });
      socket.on('error', () => {
        this.unbindSocket(socket);
      });
    });
  }

  private bindUser(socket: WebSocket, userId: string) {
    const prev = this.socketUsers.get(socket);
    if (prev === userId) return;
    if (prev) this.unbindSocket(socket);
    this.socketUsers.set(socket, userId);
    this.userSocketCounts.set(userId, (this.userSocketCounts.get(userId) ?? 0) + 1);
  }

  private unbindSocket(socket: WebSocket) {
    const prev = this.socketUsers.get(socket);
    if (!prev) return;
    this.socketUsers.delete(socket);
    const next = (this.userSocketCounts.get(prev) ?? 1) - 1;
    if (next <= 0) {
      this.userSocketCounts.delete(prev);
    } else {
      this.userSocketCounts.set(prev, next);
    }
  }

  isUserOnline(userId: string): boolean {
    return (this.userSocketCounts.get(userId) ?? 0) > 0;
  }

  broadcast(event: RealtimeEvent) {
    if (!this.wss) return;
    const data = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  sendToUser(userId: string, event: RealtimeEvent) {
    if (!this.wss || !userId) return;
    const data = JSON.stringify(event);
    for (const [client, boundUserId] of this.socketUsers.entries()) {
      if (boundUserId === userId && client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }
}

export const realtimeHub = new RealtimeHub();

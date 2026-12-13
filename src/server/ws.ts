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

  attach(server: Server) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (socket) => {
      socket.on('error', () => {
        // Ignore socket disconnect errors
      });
    });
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
}

export const realtimeHub = new RealtimeHub();

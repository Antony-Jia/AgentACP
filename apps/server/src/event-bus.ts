import { EventEmitter } from "node:events";
import type { AppEvent } from "@agent-acp/shared";

export class ProjectEventBus {
  private readonly emitter = new EventEmitter();

  publish(event: AppEvent): void {
    this.emitter.emit(event.projectId, event);
  }

  subscribe(projectId: string, listener: (event: AppEvent) => void): () => void {
    this.emitter.on(projectId, listener);
    return () => {
      this.emitter.off(projectId, listener);
    };
  }
}

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { MAIN } from "./sessions.ts";

export interface RawMessage {
  readonly id?: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { code: number; message: string; data?: unknown };
}

/** The server process driven line by line, to send what no SDK client would. */
export class RawServer {
  readonly stdout: string[] = [];
  readonly stderr: string[] = [];
  readonly exited: Promise<number | null>;
  private readonly child: ChildProcessWithoutNullStreams;
  private pendingOut = "";
  private pendingErr = "";
  private waiters: (() => void)[] = [];

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
      stdio: "pipe",
    });
    this.child.stdout.on("data", (chunk: Buffer) => {
      const lines = (this.pendingOut + chunk.toString("utf8")).split("\n");
      this.pendingOut = lines.pop() ?? "";
      this.stdout.push(...lines);
      for (const wake of this.waiters.splice(0)) wake();
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      const lines = (this.pendingErr + chunk.toString("utf8")).split("\n");
      this.pendingErr = lines.pop() ?? "";
      this.stderr.push(...lines);
    });
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => resolve(code)));
  }

  write(line: string): void {
    this.child.stdin.write(`${line}\n`);
  }

  send(message: Record<string, unknown>): void {
    this.write(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  messages(): RawMessage[] {
    return this.stdout.filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
  }

  /** The answer to request `id`, waiting up to `timeoutMs`. */
  async answer(id: number, timeoutMs = 10_000): Promise<RawMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages().find((message) => message.id === id);
      if (found) return found;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no answer to ${id}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async initialize(): Promise<RawMessage> {
    this.send({
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "0" },
      },
    });
    const answer = await this.answer(0);
    this.send({ method: "notifications/initialized" });
    return answer;
  }

  end(): Promise<number | null> {
    this.child.stdin.end();
    return this.exited;
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }
}

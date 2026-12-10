/** @xvdp
 * Language-server transports over child-process pipes, no VS Code. `Content-Length` framing on the server's output.
 * LspConnection: JSON-RPC 2.0 requests in both directions (LSP). TsConnection: tsserver protocol, one JSON request per
 * line, framed responses and events. Requests time out after `ms` (undefined answer). Server stderr: dropped.
 */
import { ChildProcess, spawn } from 'node:child_process';

export const REQUEST_MS = 30_000;

/** Calls `on` per framed message of `stream`. */
function frames(stream: NodeJS.ReadableStream, on: (msg: any) => void): void {
    let buf = Buffer.alloc(0);
    stream.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
            const head = buf.indexOf('\r\n\r\n');
            if (head < 0) return;
            const len = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, head).toString('ascii'));
            if (!len) { buf = buf.subarray(head + 4); continue; }
            const end = head + 4 + Number(len[1]);
            if (buf.length < end) return;
            const body = buf.subarray(head + 4, end).toString('utf8');
            buf = buf.subarray(end);
            try { on(JSON.parse(body)); } catch { /* malformed message dropped */ }
        }
    });
}

abstract class Connection {
    protected readonly proc: ChildProcess;
    protected seq = 0;
    protected readonly waiting = new Map<number, (v: any) => void>();
    exited = false;

    constructor(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
        this.proc = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        this.proc.on('exit', () => { this.exited = true; for (const r of this.waiting.values()) r(undefined); this.waiting.clear(); });
        this.proc.on('error', () => { this.exited = true; });
        this.proc.stdin?.on('error', () => { this.exited = true; });
        frames(this.proc.stdout!, (m) => this.receive(m));
    }

    protected abstract receive(msg: any): void;

    protected wait(id: number, ms: number): Promise<any> {
        return new Promise((res) => {
            if (this.exited) return res(undefined);
            const t = setTimeout(() => { this.waiting.delete(id); res(undefined); }, ms);
            this.waiting.set(id, (v) => { clearTimeout(t); res(v); });
        });
    }

    protected answer(id: number, value: any): void {
        const r = this.waiting.get(id);
        if (r) { this.waiting.delete(id); r(value); }
    }

    kill(): void { if (!this.exited) this.proc.kill(); }
}

export class LspConnection extends Connection {
    constructor(cmd: string, args: string[], cwd: string, private readonly onRequest: (method: string, params: any) => any = () => null) {
        super(cmd, args, cwd);
    }

    private send(msg: object): void {
        const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
        this.proc.stdin?.write(`Content-Length: ${body.length}\r\n\r\n`);
        this.proc.stdin?.write(body);
    }

    protected receive(m: any): void {
        if (m.id !== undefined && m.method) this.send({ id: m.id, result: this.onRequest(m.method, m.params) ?? null });
        else if (m.id !== undefined) this.answer(m.id, m.error ? undefined : m.result);
    }

    /** Returns the result; undefined on error, timeout or exit. */
    request(method: string, params: unknown, ms = REQUEST_MS): Promise<any> {
        const id = ++this.seq;
        const p = this.wait(id, ms);
        this.send({ id, method, params });
        return p;
    }

    notify(method: string, params: unknown): void { this.send({ method, params }); }
}

export class TsConnection extends Connection {
    protected receive(m: any): void {
        if (m.type === 'response') this.answer(m.request_seq, m.success ? (m.body ?? null) : undefined);
    }

    /** Returns the response body; undefined on failure, timeout or exit. */
    request(command: string, args: unknown, ms = REQUEST_MS): Promise<any> {
        const seq = ++this.seq;
        const p = this.wait(seq, ms);
        this.proc.stdin?.write(`${JSON.stringify({ seq, type: 'request', command, arguments: args })}\n`);
        return p;
    }
}

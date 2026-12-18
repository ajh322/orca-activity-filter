// The few Node APIs the worker uses, typed here so the plugin needs no node_modules.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number; windowsHide?: boolean; encoding: 'utf8' },
    callback: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void
  ): unknown
  export function spawn(
    command: string,
    args: readonly string[],
    options: { detached?: boolean; stdio?: 'ignore'; windowsHide?: boolean }
  ): { unref(): void; on(event: 'error', listener: (e: Error) => void): unknown }
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
}
declare module 'node:net' {
  // Used loosely in src/reveal.ts.
  export function createConnection(path: string): any
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
}
declare module 'node:http' {
  // Request and response objects are used loosely (`any`) in src/board.ts.
  export function createServer(listener: (req: any, res: any) => void): any
}
declare module 'node:crypto' {
  export function randomBytes(size: number): { toString(encoding: 'hex'): string }
  export function randomUUID(): string
}
declare const process: {
  env: Record<string, string | undefined>
  execPath: string
  platform: string
}

declare module '*/modules/operator-auth/accounts/store.mjs' {
  export class AuthStore {
    constructor(db: D1Database)
    limits(keys: string[], now: number, windowMs: number): Promise<number[]>
  }
}

declare module '*/modules/operator-auth/crypto.mjs' {
  export function hashToken(secret: string, purpose: string, token: string): Promise<string>
}

declare module '*/modules/operator-auth/input.mjs' {
  export function readInput(request: Request): Promise<Record<string, unknown>>
}

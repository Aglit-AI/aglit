/** Prevents duplicate async setup work for one logical subscription key. */
export class AsyncSubscriptionClaims {
  private readonly claims = new Map<string, symbol>();

  claim(key: string): symbol | null {
    if (this.claims.has(key)) return null;
    const claim = Symbol(key);
    this.claims.set(key, claim);
    return claim;
  }

  has(key: string): boolean {
    return this.claims.has(key);
  }

  owns(key: string, claim: symbol): boolean {
    return this.claims.get(key) === claim;
  }

  release(key: string, claim: symbol): void {
    if (this.owns(key, claim)) this.claims.delete(key);
  }

  cancel(key: string): void {
    this.claims.delete(key);
  }

  clear(): void {
    this.claims.clear();
  }
}

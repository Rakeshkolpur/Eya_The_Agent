/**
 * What is kept about the ChatGPT sign-in: one small file in Eya's data folder, encrypted by Windows for this user (safeStorage), like the
 * API keys. If Windows cannot encrypt, nothing is written and signing in is refused.
 */
export interface PlanRecord {
  /** A random name for this installation, chosen once and kept (OpenAI ties the issued client id to it). */
  readonly hostId: string;
  /** Issued by OpenAI at the first sign-in, and reused after. */
  readonly clientId?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly email?: string;
  readonly model?: string;
  /** Switched on: Eya asks ChatGPT first. */
  readonly useForAnswers: boolean;
  readonly welcomeSeen: boolean;
}

export interface PlanCrypto {
  isAvailable(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

export interface PlanFiles {
  read(path: string): Buffer | null;
  write(path: string, data: Buffer): void;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

export class PlanStore {
  constructor(
    private readonly path: string,
    private readonly crypto: PlanCrypto,
    private readonly files: PlanFiles,
  ) {}

  get canSave(): boolean {
    try {
      return this.crypto.isAvailable();
    } catch {
      return false;
    }
  }

  load(): PlanRecord | null {
    try {
      const data = this.files.read(this.path);
      if (data === null || data.length === 0) return null;
      const raw = JSON.parse(this.crypto.decrypt(data)) as Record<string, unknown>;
      const hostId = text(raw['hostId']);
      if (hostId === undefined) return null;
      const optional = {
        clientId: text(raw['clientId']),
        accessToken: text(raw['accessToken']),
        refreshToken: text(raw['refreshToken']),
        email: text(raw['email']),
        model: text(raw['model']),
        expiresAt: typeof raw['expiresAt'] === 'number' ? raw['expiresAt'] : undefined,
      };
      return {
        hostId,
        useForAnswers: raw['useForAnswers'] !== false,
        welcomeSeen: raw['welcomeSeen'] === true,
        ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)),
      };
    } catch {
      return null;
    }
  }

  save(record: PlanRecord): boolean {
    if (!this.canSave) return false;
    try {
      this.files.write(this.path, this.crypto.encrypt(JSON.stringify(record)));
      return true;
    } catch {
      return false;
    }
  }
}

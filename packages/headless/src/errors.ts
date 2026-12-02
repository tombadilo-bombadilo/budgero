/** Invalid or unusable configuration/durable file; `reason` is `config:<field>`. */
export class ConfigError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ConfigError';
  }
}
